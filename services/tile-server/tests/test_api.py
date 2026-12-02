"""API tests against an in-memory filesystem standing in for the S3 bucket.

Tile/info tests need a real slide: set SAMPLE_SLIDE_DIR to a folder of DICOM files
(e.g. an extracted OpenSlide test slide) to run them; otherwise they are skipped.
"""

import io
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import main
from app.storage import Storage

from .conftest import logged_in_client

SAMPLE_SLIDE_DIR = os.getenv("SAMPLE_SLIDE_DIR")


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


def point_feature(**overrides) -> dict:
    feature = {
        "type": "Feature",
        "id": "a1",
        "geometry": {"type": "Point", "coordinates": [100, 200]},
        "properties": {"label": "mitosis", "kind": "point"},
    }
    return {**feature, **overrides}


@pytest.mark.parametrize(
    "feature",
    [
        {"evil": "<script>alert(1)</script>"},  # not a feature at all
        point_feature(extra="field"),  # unknown top-level field
        point_feature(properties={"label": "x", "patientName": "Doe"}),  # unknown property
        point_feature(properties={"label": "x" * 201}),  # label too long
        point_feature(geometry={"type": "Circle", "coordinates": [0, 0]}),  # unsupported type
        point_feature(geometry={"type": "Point", "coordinates": [1, 2, 3]}),  # not [x, y]
        point_feature(geometry={"type": "LineString", "coordinates": [[0, 0]]}),  # one vertex
        point_feature(geometry={"type": "Polygon", "coordinates": [[[0, 0], [1, 1], [0, 0]]]}),
    ],
)
def test_invalid_annotations_are_rejected(client: TestClient, storage: Storage, feature: dict):
    add_fake_slide(storage, "s1")
    body = {"type": "FeatureCollection", "features": [feature]}
    assert client.put("/api/slides/s1/annotations", json=body).status_code == 422
    assert client.get("/api/slides/s1/annotations").json()["features"] == []


def test_non_finite_coordinates_are_rejected(client: TestClient, storage: Storage):
    add_fake_slide(storage, "s1")
    body = (
        '{"type":"FeatureCollection","features":[{"type":"Feature",'
        '"geometry":{"type":"Point","coordinates":[NaN,1]},"properties":{}}]}'
    )
    response = client.put(
        "/api/slides/s1/annotations", content=body, headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 422


def test_viewer_shapes_are_accepted(client: TestClient, storage: Storage):
    add_fake_slide(storage, "s1")
    square = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]
    body = {
        "type": "FeatureCollection",
        "features": [
            point_feature(),
            point_feature(
                id="l1", geometry={"type": "LineString", "coordinates": [[0, 0], [5, 5]]}
            ),
            point_feature(id="r1", geometry={"type": "Polygon", "coordinates": [square]}),
            point_feature(
                id="f1",
                geometry={"type": "Polygon", "coordinates": [square]},
                properties={"label": "", "kind": "freehand"},
            ),
        ],
    }
    assert client.put("/api/slides/s1/annotations", json=body).status_code == 200
    assert client.get("/api/slides/s1/annotations").json() == body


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
    return logged_in_client(storage)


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


def test_label_and_overview_match_slide_info(slide_client: TestClient):
    info = slide_client.get("/api/slides/sample").json()
    for kind, present in (("label", info["has_label"]), ("overview", info["has_overview"])):
        response = slide_client.get(f"/api/slides/sample/{kind}.jpg?size=128")
        if present:
            image = Image.open(io.BytesIO(response.content))
            assert image.format == "JPEG"
            assert max(image.size) <= 128
        else:
            assert response.status_code == 404


def test_unknown_associated_image_is_rejected(slide_client: TestClient):
    assert slide_client.get("/api/slides/sample/macro.jpg").status_code == 422


def test_tile_out_of_bounds_is_404(slide_client: TestClient):
    assert slide_client.get("/api/slides/sample/tiles/0/99999/99999.jpg").status_code == 404


def test_colour_corrected_tile_is_jpeg(slide_client: TestClient):
    top = slide_client.get("/api/slides/sample").json()["levels"][-1]
    tile = slide_client.get(f"/api/slides/sample/tiles/{top['level']}/0/0.jpg?icc=true")
    assert tile.status_code == 200
    assert Image.open(io.BytesIO(tile.content)).format == "JPEG"


def test_tissue_detection_returns_valid_polygons(slide_client: TestClient):
    collection = slide_client.get("/api/slides/sample/tissue").json()
    assert collection["features"], "expected at least one tissue region"
    # what the detector returns must be accepted back as annotations
    assert slide_client.put("/api/slides/sample/annotations", json=collection).status_code == 200


def test_explain_sends_a_small_jpeg_to_the_model(slide_client: TestClient, monkeypatch):
    sent = {}

    def fake_describe(jpeg: bytes, url: str, model: str) -> str:
        sent["image"] = Image.open(io.BytesIO(jpeg))
        return "Pink stroma with scattered nuclei."

    monkeypatch.setattr(main, "describe_image", fake_describe)
    info = slide_client.get("/api/slides/sample").json()
    # the whole slide: must be read from a coarse level and shrunk, not decoded at level 0
    region = {"x": 0, "y": 0, "width": info["width"], "height": info["height"]}
    response = slide_client.post("/api/slides/sample/explain", json=region)
    assert response.status_code == 200
    assert response.json()["text"] == "Pink stroma with scattered nuclei."
    assert sent["image"].format == "JPEG"
    assert max(sent["image"].size) <= 512


def test_explain_outside_the_slide_is_400(slide_client: TestClient):
    region = {"x": 10_000_000, "y": 0, "width": 10, "height": 10}
    assert slide_client.post("/api/slides/sample/explain", json=region).status_code == 400


def test_explain_without_ollama_is_503(slide_client: TestClient, monkeypatch):
    def unavailable(*_):
        raise main.ModelUnavailable("Ollama is not reachable")

    monkeypatch.setattr(main, "describe_image", unavailable)
    region = {"x": 0, "y": 0, "width": 100, "height": 100}
    assert slide_client.post("/api/slides/sample/explain", json=region).status_code == 503
