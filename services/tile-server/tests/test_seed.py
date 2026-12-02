"""Seed downloads are checked against pinned SHA-256 hashes before anything is uploaded."""

import hashlib
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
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


def pin(monkeypatch: pytest.MonkeyPatch, sha256: str, size: int) -> None:
    monkeypatch.setattr(seed, "ALL_SLIDES", {"Test-1": (sha256, size)})


def real_hash(server: Path) -> str:
    return hashlib.sha256((server / "Test-1.zip").read_bytes()).hexdigest()


def real_size(server: Path) -> int:
    return (server / "Test-1.zip").stat().st_size


def test_matching_checksum_uploads(fake_server: Path, monkeypatch, storage: Storage):
    pin(monkeypatch, real_hash(fake_server), real_size(fake_server))
    seed.seed_slide(storage, "Test-1")
    assert storage.list_slide_ids() == ["Test-1"]


def test_changed_file_is_not_uploaded(fake_server: Path, monkeypatch, storage: Storage):
    pin(monkeypatch, real_hash(fake_server), real_size(fake_server))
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


# -- dropped connections ---------------------------------------------------------------------
DATA = bytes(range(256)) * 300  # 75 kB "zip", divisible by 3


@pytest.fixture
def flaky_server(monkeypatch: pytest.MonkeyPatch):
    """HTTP server that sends `drop_after` bytes, then closes the connection.

    It understands "Range: bytes=N-", like a real web server, so downloads can resume.
    Yields the URL and a list with the start byte of every request it got.
    """
    starts: list[int] = []
    drop_after = len(DATA) // 3  # every connection carries at most a third of the file

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            start = int(self.headers.get("Range", "bytes=0-")[6:-1] or 0)
            starts.append(start)
            self.send_response(206 if start else 200)
            self.send_header("Content-Length", str(len(DATA) - start))
            self.end_headers()
            self.wfile.write(DATA[start : start + drop_after])  # then the connection closes

        def log_message(self, *args):  # keep test output quiet
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(seed, "RETRY_WAIT_S", 0)
    yield f"http://127.0.0.1:{server.server_port}/Test-1.zip", starts
    server.shutdown()


def test_dropped_download_is_resumed(flaky_server, tmp_path: Path):
    url, starts = flaky_server
    target = tmp_path / "Test-1.zip"
    seed.download(url, target, hashlib.sha256(DATA).hexdigest(), len(DATA))
    assert target.read_bytes() == DATA
    assert starts == [0, len(DATA) // 3, 2 * (len(DATA) // 3)]  # each try continues, no restart


def test_download_gives_up_after_all_attempts(flaky_server, tmp_path: Path, monkeypatch):
    url, starts = flaky_server
    monkeypatch.setattr(seed, "DOWNLOAD_ATTEMPTS", 2)  # 2 thirds arrive, then it stops trying
    with pytest.raises(seed.IncompleteDownload, match="after 2 attempts"):
        seed.download(url, tmp_path / "Test-1.zip", hashlib.sha256(DATA).hexdigest(), len(DATA))
    assert len(starts) == 2
