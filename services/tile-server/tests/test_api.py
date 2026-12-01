"""API tests against an in-memory filesystem standing in for the S3 bucket.

Tile/info tests need a real slide: set SAMPLE_SLIDE_DIR to a folder of DICOM files
(e.g. an extracted OpenSlide test slide) to run them; otherwise they are skipped.
"""

import io
import os
import uuid
from pathlib import Path

import fsspec
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app
from app.storage import Storage

SAMPLE_SLIDE_DIR = os.getenv("SAMPLE_SLIDE_DIR")


@pytest.fixture
def storage() -> Storage:
    fs = fsspec.filesystem("memory")
    root = f"/test-{uuid.uuid4().hex}"
    return Storage(fs, root, Settings(), "memory")


@pytest.fixture
def client(storage: Storage) -> TestClient:
    return TestClient(create_app(Settings(), storage))


def add_fake_slide(storage: Storage, slide_id: str) -> None:
    storage.fs.pipe(f"{storage.root}/slides/{slide_id}/0.dcm", b"not really dicom")


def test_health(client: TestClient):
    assert client.get("/api/health").json() == {"status": "ok"}


def test_list_slides(client: TestClient, storage: Storage):
    assert client.get("/api/slides").json() == []
    add_fake_slide(storage, "b-slide")
    add_fake_slide(storage, "a-slide")
    assert client.get("/api/slides").json() == [{"id": "a-slide"}, {"id": "b-slide"}]


def test_unknown_slide_is_404(client: TestClient):
    assert client.get("/api/slides/missing").status_code == 404


def test_invalid_slide_id_is_rejected(client: TestClient):
    assert client.get("/api/slides/bad%20id/annotations").status_code == 400


def test_annotations_round_trip(client: TestClient, storage: Storage):
    add_fake_slide(storage, "s1")
    assert client.get("/api/slides/s1/annotations").json() == {
        "type": "FeatureCollection",
        "features": [],
    }
    collection = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "id": "a1",
                "geometry": {"type": "Point", "coordinates": [100, 200]},
                "properties": {"label": "mitosis", "source": "human"},
            }
        ],
    }
    assert client.put("/api/slides/s1/annotations", json=collection).status_code == 200
    assert client.get("/api/slides/s1/annotations").json() == collection


def test_annotations_for_unknown_slide_cannot_be_saved(client: TestClient):
    body = {"type": "FeatureCollection", "features": []}
    assert client.put("/api/slides/nope/annotations", json=body).status_code == 404


# -- real slide -------------------------------------------------------------------
@pytest.fixture
def slide_client(storage: Storage) -> TestClient:
    if not SAMPLE_SLIDE_DIR:
        pytest.skip("SAMPLE_SLIDE_DIR not set")
    for path in Path(SAMPLE_SLIDE_DIR).rglob("*.dcm"):
        storage.fs.pipe(f"{storage.root}/slides/sample/{path.name}", path.read_bytes())
    return TestClient(create_app(Settings(), storage))


def test_slide_info(slide_client: TestClient):
    info = slide_client.get("/api/slides/sample").json()
    assert info["width"] > 0 and info["height"] > 0
    assert info["levels"][0]["downsample"] == 1


def test_tile_and_thumbnail_are_jpeg(slide_client: TestClient):
    info = slide_client.get("/api/slides/sample").json()
    top = info["levels"][-1]
    tile = slide_client.get(f"/api/slides/sample/tiles/{top['level']}/0/0.jpg")
    assert tile.status_code == 200
    image = Image.open(io.BytesIO(tile.content))
    assert image.format == "JPEG"
    assert image.width <= top["tile_width"] and image.height <= top["tile_height"]

    thumb = slide_client.get("/api/slides/sample/thumbnail?size=256")
    assert Image.open(io.BytesIO(thumb.content)).format == "JPEG"


def test_tile_out_of_bounds_is_404(slide_client: TestClient):
    assert slide_client.get("/api/slides/sample/tiles/0/99999/99999.jpg").status_code == 404
