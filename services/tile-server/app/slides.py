"""Opening DICOM WSIs with wsidicom and turning them into tiles / metadata."""

import io
import threading
from collections import OrderedDict
from functools import lru_cache
from typing import Any

from PIL import Image, ImageCms
from wsidicom import WsiDicom

from .storage import Storage


class SlideNotFound(Exception):
    pass


class SlideCache:
    """Keeps recently used slides open.

    Opening a slide parses the DICOM headers of every instance (over the network when the
    files live in S3), so it is far too slow to do per tile request. A small LRU keeps the
    handles around; evicted slides are closed.
    """

    def __init__(self, storage: Storage, max_size: int = 8):
        self.storage = storage
        self.max_size = max_size
        self._slides: OrderedDict[str, WsiDicom] = OrderedDict()
        self._lock = threading.Lock()
        self._open_locks: dict[str, threading.Lock] = {}

    def get(self, slide_id: str) -> WsiDicom:
        with self._lock:
            if slide_id in self._slides:
                self._slides.move_to_end(slide_id)
                return self._slides[slide_id]
            open_lock = self._open_locks.setdefault(slide_id, threading.Lock())

        # Open outside the global lock so one slow slide doesn't block the others,
        # but only once per slide even if many tile requests arrive at the same time.
        with open_lock:
            with self._lock:
                if slide_id in self._slides:
                    return self._slides[slide_id]
            files = self.storage.slide_files(slide_id)
            if not files:
                raise SlideNotFound(slide_id)
            slide = WsiDicom.open(files, file_options=self.storage.file_options)
            with self._lock:
                self._slides[slide_id] = slide
                while len(self._slides) > self.max_size:
                    _, evicted = self._slides.popitem(last=False)
                    evicted.close()
            return slide

    def close_all(self) -> None:
        with self._lock:
            for slide in self._slides.values():
                slide.close()
            self._slides.clear()


def _safe(fn, default=None):
    try:
        return fn()
    except Exception:
        return default


def icc_profile_bytes(slide: WsiDicom) -> bytes | None:
    """ICC profile of the volume images (DICOM tag (0028,2000) in the Optical Path Sequence).

    It describes the scanner's colour space; a viewer applies it to show true colours.
    """
    # ICC: the profile is embedded in the DICOM file itself, one per optical path
    optical_paths = _safe(lambda: slide.metadata.pyramid.optical_paths, []) or []
    for path in optical_paths:
        if path.icc_profile:
            return path.icc_profile  # ICC: raw profile bytes, as the scanner wrote them
    return None  # ICC: no profile -> nothing to correct


def slide_info(slide_id: str, slide: WsiDicom) -> dict[str, Any]:
    """Everything the viewer needs to build its tile grid, plus some display metadata."""
    base = slide.levels.base_level
    levels = []
    for level in slide.levels:
        levels.append(
            {
                "level": level.level,  # wsidicom pyramid index (log2 of the nominal downsample)
                "width": level.size.width,
                "height": level.size.height,
                "tile_width": level.tile_size.width,
                "tile_height": level.tile_size.height,
                # actual downsample relative to the base level; OpenLayers uses it as resolution
                "downsample": base.size.width / level.size.width,
                "mpp": _safe(lambda lvl=level: lvl.mpp.width),
            }
        )

    metadata = slide.metadata
    equipment = _safe(lambda: metadata.equipment)
    # ICC: summary for the viewer's info panel (not the profile itself)
    icc = None
    profile = icc_profile_bytes(slide)
    if profile:
        icc = {
            "present": True,
            "bytes": len(profile),
            # ICC: human-readable name stored inside the profile, e.g. the scanner model
            "description": _safe(
                lambda: ImageCms.getProfileDescription(
                    ImageCms.ImageCmsProfile(io.BytesIO(profile))
                ).strip()
            ),
        }

    return {
        "id": slide_id,
        "width": base.size.width,
        "height": base.size.height,
        "mpp": _safe(lambda: base.mpp.width),
        "levels": levels,
        "scanner": {
            "manufacturer": _safe(lambda: equipment.manufacturer),
            "model": _safe(lambda: equipment.model_name),
        },
        "icc_profile": icc or {"present": False},
        "has_label": bool(_safe(lambda: slide.labels)),
        "has_overview": bool(_safe(lambda: slide.overviews)),
    }


def encode_image(image: Image.Image, quality: int) -> bytes:
    if image.mode != "RGB":
        image = image.convert("RGB")
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=quality)
    return buffer.getvalue()


@lru_cache(maxsize=16)
def _srgb_transform(profile: bytes) -> ImageCms.ImageCmsTransform:
    """Scanner colour space -> sRGB (what browsers assume for images).

    Building a transform is slow and applying it is fast, so build it once per profile.
    """
    scanner = ImageCms.ImageCmsProfile(io.BytesIO(profile))  # ICC: source = scanner colours
    srgb = ImageCms.createProfile("sRGB")  # ICC: target = standard screen colours
    return ImageCms.buildTransform(scanner, srgb, "RGB", "RGB")  # ICC: RGB pixels in, RGB out


def to_srgb(slide: WsiDicom, image: Image.Image) -> Image.Image:
    """Apply the slide's ICC profile; slides without one are returned unchanged."""
    profile = icc_profile_bytes(slide)
    if not profile:
        return image
    # ICC: convert every pixel of the tile with the (cached) transform
    return ImageCms.applyTransform(image.convert("RGB"), _srgb_transform(profile))


def read_tile_jpeg(
    slide: WsiDicom, level: int, x: int, y: int, quality: int, icc: bool = False
) -> bytes:
    """Return one tile as JPEG, colour-corrected to sRGB when icc is True.

    The tile is decoded and re-encoded so every stored format (JPEG, JPEG 2000, ...) reaches
    the browser as JPEG. Edge tiles are cropped to the image boundary by wsidicom.
    A later optimisation: pass already-JPEG tiles through untouched with read_encoded_tile
    (only possible without colour correction, or with correction moved to the browser).
    """
    image = slide.read_tile(level, (x, y))
    if icc:  # ICC: correct after decoding, before re-encoding as JPEG
        image = to_srgb(slide, image)
    return encode_image(image, quality)


def read_thumbnail_jpeg(slide: WsiDicom, size: int, quality: int) -> bytes:
    return encode_image(slide.read_thumbnail((size, size)), quality)


def read_associated_jpeg(slide: WsiDicom, kind: str, size: int, quality: int) -> bytes:
    """Label (sticker on the glass) or overview (photo of the whole glass) as JPEG.

    Raises WsiDicomNotFoundError if the slide has no such image.
    """
    image = slide.read_label() if kind == "label" else slide.read_overview()
    image.thumbnail((size, size))  # shrink to fit size x size, keeping the aspect ratio
    return encode_image(image, quality)
