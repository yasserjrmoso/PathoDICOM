"""Seed downloads are checked against pinned SHA-256 hashes before anything is uploaded."""

import hashlib
import zipfile
from pathlib import Path

import pytest

from app import seed
from app.storage import Storage


@pytest.fixture
def fake_server(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A local folder served as BASE_URL (urllib reads file:// URLs), holding Test-1.zip."""
    server = tmp_path / "server"
    server.mkdir()
    with zipfile.ZipFile(server / "Test-1.zip", "w") as zf:
        zf.writestr("Test-1/level-0.dcm", b"not really dicom")
    monkeypatch.setattr(seed, "BASE_URL", f"{server.as_uri()}/")
    return server


def pin(monkeypatch: pytest.MonkeyPatch, sha256: str) -> None:
    monkeypatch.setattr(seed, "ALL_SLIDES", {"Test-1": (sha256, 0)})


def real_hash(server: Path) -> str:
    return hashlib.sha256((server / "Test-1.zip").read_bytes()).hexdigest()


def test_matching_checksum_uploads(fake_server: Path, monkeypatch, storage: Storage):
    pin(monkeypatch, real_hash(fake_server))
    seed.seed_slide(storage, "Test-1")
    assert storage.list_slide_ids() == ["Test-1"]


def test_changed_file_is_not_uploaded(fake_server: Path, monkeypatch, storage: Storage):
    pin(monkeypatch, real_hash(fake_server))
    with zipfile.ZipFile(fake_server / "Test-1.zip", "a") as zf:  # tamper after pinning
        zf.writestr("Test-1/extra.dcm", b"injected")
    with pytest.raises(seed.ChecksumMismatch):
        seed.seed_slide(storage, "Test-1")
    assert storage.list_slide_ids() == []


def test_unknown_slide_is_refused(storage: Storage):
    with pytest.raises(ValueError, match="no pinned checksum"):
        seed.seed_slide(storage, "Not-A-Slide")


def test_every_offered_slide_has_a_pinned_hash():
    for sha256, size in seed.ALL_SLIDES.values():
        assert len(sha256) == 64 and int(sha256, 16) >= 0
        assert size > 0
