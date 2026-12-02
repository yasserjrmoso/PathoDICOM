"""PathoDICOM tile server.

Endpoints (all under /api). Everything except health, login and logout needs a session:
    GET  /health
    POST /login                                    {username, password} -> session cookie
    POST /logout
    GET  /me                                       the logged-in user
    GET  /slides                                   list of slide ids in the bucket
    GET  /slides/{id}                              pyramid + metadata
    GET  /slides/{id}/thumbnail?size=512           small image of the whole scanned area
    GET  /slides/{id}/label.jpg?size=512           photo of the glass slide's label (404 if none)
    GET  /slides/{id}/overview.jpg?size=512        photo of the whole glass slide (404 if none)
    GET  /slides/{id}/tiles/{level}/{x}/{y}.jpg    one tile (?icc=true: colour-corrected to sRGB)
    GET  /slides/{id}/tissue                       detected tissue regions (GeoJSON, not saved)
    POST /slides/{id}/explain                      {x, y, width, height} -> description by a
                                                   local vision model (Ollama)
    GET  /slides/{id}/annotations                  GeoJSON FeatureCollection
    PUT  /slides/{id}/annotations                  replace the collection
"""

import hmac
from contextlib import asynccontextmanager
from typing import Any, Literal

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from wsidicom import WsiDicom
from wsidicom.errors import WsiDicomNotFoundError, WsiDicomOutOfBoundsError

from . import auth
from .annotations import FeatureCollection
from .config import Settings, get_settings
from .explain import ModelUnavailable, describe_image, read_region_jpeg
from .slides import (
    SlideCache,
    SlideNotFound,
    read_associated_jpeg,
    read_thumbnail_jpeg,
    read_tile_jpeg,
    slide_info,
)
from .storage import Storage, is_valid_slide_id
from .tissue import detect_tissue

# "private": tiles now need a login, so only the user's own browser may cache them,
# never a shared proxy or CDN
TILE_CACHE_HEADERS = {"Cache-Control": "private, max-age=86400, immutable"}


def create_app(settings: Settings | None = None, storage: Storage | None = None) -> FastAPI:
    settings = settings or get_settings()
    storage = storage or Storage.from_settings(settings)
    cache = SlideCache(storage, settings.slide_cache_size)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        # refuse to start without a usable login setup instead of running unprotected
        if len(settings.session_secret) < auth.MIN_SECRET_LENGTH or not settings.auth_password_hash:
            raise RuntimeError(
                "Set AUTH_PASSWORD_HASH and SESSION_SECRET (32+ characters) in .env; "
                "see .env.example"
            )
        yield
        cache.close_all()

    app = FastAPI(title="PathoDICOM tile server", version="0.1.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.storage = storage
    app.state.cache = cache
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "PUT"],
        allow_headers=["*"],
    )
    app.add_exception_handler(RequestValidationError, validation_error)
    app.include_router(public_router, prefix="/api")
    app.include_router(router, prefix="/api", dependencies=[Depends(require_user)])
    return app


async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    """422 without the "input" field FastAPI adds by default.

    The input can contain NaN, which JSON can't encode (that would turn a 422 into a 500),
    and there is no need to echo request data back to the client.
    """
    errors = [{k: e[k] for k in ("type", "loc", "msg") if k in e} for e in exc.errors()]
    return JSONResponse({"detail": errors}, status_code=422)


public_router = APIRouter()  # no login needed
router = APIRouter()  # every route here requires a valid session (see create_app)


# -- dependencies --------------------------------------------------------------
def require_user(request: Request) -> str:
    token = request.cookies.get(auth.COOKIE_NAME)
    secret = request.app.state.settings.session_secret
    username = auth.read_token(token, secret) if token else None
    if username is None:
        raise HTTPException(401, "Not logged in")
    return username


def get_storage(request: Request) -> Storage:
    return request.app.state.storage


def valid_slide_id(slide_id: str) -> str:
    if not is_valid_slide_id(slide_id):
        raise HTTPException(400, "Invalid slide id")
    return slide_id


def get_slide(request: Request, slide_id: str = Depends(valid_slide_id)) -> WsiDicom:
    try:
        return request.app.state.cache.get(slide_id)
    except SlideNotFound:
        raise HTTPException(404, f"Slide '{slide_id}' not found") from None


# -- routes --------------------------------------------------------------------
class LoginBody(BaseModel):
    username: str = Field(max_length=100)
    password: str = Field(max_length=200)


@public_router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@public_router.post("/login")
def login(body: LoginBody, request: Request, response: Response) -> dict[str, str]:
    settings = request.app.state.settings
    # always hash the password, even for a wrong username, so timing doesn't reveal which was wrong
    password_ok = auth.verify_password(body.password, settings.auth_password_hash)
    username_ok = hmac.compare_digest(body.username, settings.auth_username)
    if not (password_ok and username_ok) or len(settings.session_secret) < auth.MIN_SECRET_LENGTH:
        raise HTTPException(401, "Wrong username or password")
    response.set_cookie(
        auth.COOKIE_NAME,
        auth.create_token(body.username, settings.session_secret),
        max_age=auth.SESSION_SECONDS,
        path="/api",
        httponly=True,  # JavaScript can't read it, so an XSS bug can't steal the session
        samesite="strict",  # not sent from other sites' pages, which blocks CSRF
        secure=settings.cookie_secure,  # HTTPS only; turn on once TLS is in place
    )
    return {"username": body.username}


@public_router.post("/logout")
def logout(response: Response) -> dict[str, str]:
    response.delete_cookie(auth.COOKIE_NAME, path="/api")
    return {"status": "logged out"}


@router.get("/me")
def me(username: str = Depends(require_user)) -> dict[str, str]:
    return {"username": username}


@router.get("/slides")
def list_slides(storage: Storage = Depends(get_storage)) -> list[dict[str, str]]:
    return [{"id": slide_id} for slide_id in storage.list_slide_ids()]


@router.get("/slides/{slide_id}")
def get_slide_info(slide_id: str = Depends(valid_slide_id), slide: WsiDicom = Depends(get_slide)):
    return slide_info(slide_id, slide)


@router.get("/slides/{slide_id}/thumbnail")
def get_thumbnail(
    request: Request,
    slide: WsiDicom = Depends(get_slide),
    size: int = Query(512, ge=32, le=2048),
) -> Response:
    data = read_thumbnail_jpeg(slide, size, request.app.state.settings.jpeg_quality)
    return Response(data, media_type="image/jpeg", headers=TILE_CACHE_HEADERS)


@router.get("/slides/{slide_id}/{kind}.jpg")
def get_associated_image(
    request: Request,
    kind: Literal["label", "overview"],
    slide: WsiDicom = Depends(get_slide),
    size: int = Query(512, ge=32, le=2048),
) -> Response:
    """The slide's label or overview image; 404 if the scanner did not store one."""
    try:
        data = read_associated_jpeg(slide, kind, size, request.app.state.settings.jpeg_quality)
    except WsiDicomNotFoundError:
        raise HTTPException(404, f"Slide has no {kind} image") from None
    return Response(data, media_type="image/jpeg", headers=TILE_CACHE_HEADERS)


@router.get("/slides/{slide_id}/tiles/{level}/{x}/{y}.jpg")
def get_tile(
    request: Request,
    level: int,
    x: int,
    y: int,
    slide: WsiDicom = Depends(get_slide),
    icc: bool = False,  # ICC: query flag ?icc=true asks for a colour-corrected tile
) -> Response:
    if x < 0 or y < 0:
        raise HTTPException(404, "Tile out of bounds")
    try:
        # ICC: the flag is passed down; the correction itself happens in slides.py
        data = read_tile_jpeg(slide, level, x, y, request.app.state.settings.jpeg_quality, icc)
    except (WsiDicomNotFoundError, WsiDicomOutOfBoundsError):
        raise HTTPException(404, "Tile not found") from None
    return Response(data, media_type="image/jpeg", headers=TILE_CACHE_HEADERS)


@router.get("/slides/{slide_id}/tissue")
def get_tissue(slide: WsiDicom = Depends(get_slide)) -> dict[str, Any]:
    """Tissue regions found by Otsu thresholding; the viewer adds them as annotations."""
    # Tissue: only returns the regions; nothing is saved here
    return {"type": "FeatureCollection", "features": detect_tissue(slide)}


class Region(BaseModel):
    """A rectangle in level-0 pixels (x right, y down)."""

    x: int = Field(ge=0)
    y: int = Field(ge=0)
    width: int = Field(gt=0, le=1_000_000)
    height: int = Field(gt=0, le=1_000_000)


@router.post("/slides/{slide_id}/explain")
def explain_region(
    region: Region, request: Request, slide: WsiDicom = Depends(get_slide)
) -> dict[str, str]:
    """Describe the region with the local vision model. Slow on CPU (tens of seconds)."""
    settings = request.app.state.settings
    try:
        jpeg = read_region_jpeg(slide, region.x, region.y, region.width, region.height)
    except ValueError as err:
        raise HTTPException(400, str(err)) from None
    try:
        text = describe_image(jpeg, settings.ollama_url, settings.ollama_model)
    except ModelUnavailable as err:
        raise HTTPException(503, str(err)) from None
    return {"text": text, "model": settings.ollama_model}


@router.get("/slides/{slide_id}/annotations")
def get_annotations(
    slide_id: str = Depends(valid_slide_id), storage: Storage = Depends(get_storage)
) -> dict[str, Any]:
    return storage.load_annotations(slide_id)


@router.put("/slides/{slide_id}/annotations")
def put_annotations(
    collection: FeatureCollection,
    slide_id: str = Depends(valid_slide_id),
    storage: Storage = Depends(get_storage),
) -> dict[str, Any]:
    if slide_id not in storage.list_slide_ids():
        raise HTTPException(404, f"Slide '{slide_id}' not found")
    # exclude_unset: store what the client sent, without filling in absent optional fields
    data = collection.model_dump(exclude_unset=True)
    storage.save_annotations(slide_id, data)
    return data


app = create_app()
