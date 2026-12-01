"""Object-storage access (S3-compatible) through fsspec.

Layout inside the bucket:

    <bucket>/<slides_prefix>/<slide_id>/*.dcm          one folder per slide (all DICOM instances)
    <bucket>/<annotations_prefix>/<slide_id>.geojson   annotations of one slide
"""

import json
import re
from typing import Any

import fsspec
from fsspec import AbstractFileSystem

from .config import Settings

SLIDE_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")


def is_valid_slide_id(slide_id: str) -> bool:
    return bool(SLIDE_ID_PATTERN.match(slide_id)) and slide_id not in {".", ".."}


class Storage:
    def __init__(
        self,
        fs: AbstractFileSystem,
        root: str,
        settings: Settings,
        protocol: str,
        file_options: dict[str, Any] | None = None,
    ):
        self.fs = fs
        self.root = root.rstrip("/")
        self.settings = settings
        self.protocol = protocol
        # fsspec options wsidicom needs to open the slide URLs itself (e.g. S3 credentials)
        self.file_options = file_options or {}

    @classmethod
    def from_settings(cls, settings: Settings) -> "Storage":
        fs = fsspec.filesystem("s3", **settings.storage_options)
        return cls(fs, settings.bucket, settings, "s3", settings.storage_options)

    # -- slides ---------------------------------------------------------------
    def _slides_dir(self) -> str:
        return f"{self.root}/{self.settings.slides_prefix}"

    def list_slide_ids(self) -> list[str]:
        try:
            entries = self.fs.ls(self._slides_dir(), detail=True, refresh=True)
        except FileNotFoundError:
            return []
        ids = [
            e["name"].rstrip("/").rsplit("/", 1)[-1] for e in entries if e["type"] == "directory"
        ]
        return sorted(i for i in ids if is_valid_slide_id(i))

    def slide_files(self, slide_id: str) -> list[str]:
        """Fully qualified URLs (e.g. s3://wsi/slides/x/1.dcm) of a slide's DICOM files."""
        folder = f"{self._slides_dir()}/{slide_id}"
        try:
            names = self.fs.find(folder)
        except FileNotFoundError:
            return []
        return [f"{self.protocol}://{name}" for name in names if name.lower().endswith(".dcm")]

    # -- annotations ----------------------------------------------------------
    def _annotations_path(self, slide_id: str) -> str:
        return f"{self.root}/{self.settings.annotations_prefix}/{slide_id}.geojson"

    def load_annotations(self, slide_id: str) -> dict[str, Any]:
        path = self._annotations_path(slide_id)
        try:
            with self.fs.open(path, "r") as f:
                return json.load(f)
        except FileNotFoundError:
            return {"type": "FeatureCollection", "features": []}

    def save_annotations(self, slide_id: str, collection: dict[str, Any]) -> None:
        path = self._annotations_path(slide_id)
        self.fs.makedirs(path.rsplit("/", 1)[0], exist_ok=True)
        with self.fs.open(path, "w") as f:
            json.dump(collection, f)
