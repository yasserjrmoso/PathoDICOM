"""PathoDICOM tile server.

Endpoints (all under /api):
    GET  /health
    GET  /slides                                   list of slide ids in the bucket
    GET  /slides/{id}                              pyramid + metadata
    GET  /slides/{id}/thumbnail?size=512           overview image
    GET  /slides/{id}/tiles/{level}/{x}/{y}.jpg    one tile
    GET  /slides/{id}/annotations                  GeoJSON FeatureCollection
    PUT  /slides/{id}/annotations                  replace the collection
"""

from contextlib import asynccontextmanager
from typing import Any

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from wsidicom import WsiDicom
from wsidicom.errors import WsiDicomNotFoundError, WsiDicomOutOfBoundsError

from .config import Settings, get_settings
from .slides import SlideCache, SlideNotFound, read_thumbnail_jpeg, read_tile_jpeg, slide_info
from .storage import Storage, is_valid_slide_id

TILE_CACHE_HEADERS = {"Cache-Control": "public, max-age=86400, immutable"}


def create_app(settings: Settings | None = None, storage: Storage | None = None) -> FastAPI:
    settings = settings or get_settings()
    storage = storage or Storage.from_settings(settings)
    cache = SlideCache(storage, settings.slide_cache_size)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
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
    app.include_router(router, prefix="/api")
    return app


router = APIRouter()


# -- dependencies --------------------------------------------------------------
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


# -- models --------------------------------------------------------------------
class FeatureCollection(BaseModel):
    """GeoJSON in level-0 pixel coordinates (x right, y down)."""

    type: str = Field("FeatureCollection", pattern="^FeatureCollection$")
    features: list[dict[str, Any]] = []


# -- routes --------------------------------------------------------------------
@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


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


@router.get("/slides/{slide_id}/tiles/{level}/{x}/{y}.jpg")
def get_tile(
    request: Request,
    level: int,
    x: int,
    y: int,
    slide: WsiDicom = Depends(get_slide),
) -> Response:
    if x < 0 or y < 0:
        raise HTTPException(404, "Tile out of bounds")
    try:
        data = read_tile_jpeg(slide, level, x, y, request.app.state.settings.jpeg_quality)
    except (WsiDicomNotFoundError, WsiDicomOutOfBoundsError):
        raise HTTPException(404, "Tile not found") from None
    return Response(data, media_type="image/jpeg", headers=TILE_CACHE_HEADERS)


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
    data = collection.model_dump()
    storage.save_annotations(slide_id, data)
    return data


app = create_app()
