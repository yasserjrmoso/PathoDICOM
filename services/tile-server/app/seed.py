"""Download OpenSlide DICOM test slides and upload them to the S3 bucket.

Run once before using the viewer (docker compose does it automatically):

    python -m app.seed                          # default slides (see SEED_SLIDES)
    python -m app.seed Leica-4 Hamamatsu-2      # pick slides by name
    python -m app.seed --all                    # every non-deprecated slide (several GB)

Each test-data zip holds the DICOM instances of one slide. They end up at
s3://<bucket>/<slides_prefix>/<slide name>/<file>.dcm. Slides already in the bucket are skipped.

Every download is checked against a SHA-256 pinned in this file (taken from OpenSlide's
index.json). HTTPS protects the transfer; the pinned hash also protects against a changed or
corrupted file on the server. On a mismatch nothing is uploaded.
"""

import argparse
import hashlib
import os
import shutil
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

from .config import get_settings
from .storage import Storage

BASE_URL = os.getenv(
    "SEED_BASE_URL", "https://openslide.cs.cmu.edu/download/openslide-testdata/DICOM/"
)
DEFAULT_SLIDES = os.getenv("SEED_SLIDES", "Leica-4,JP2K-33003-1-v2")

# Non-deprecated slides from the test-data index: name -> (SHA-256, size in bytes).
# Copied from https://openslide.cs.cmu.edu/download/openslide-testdata/index.json and kept in
# the repo on purpose: fetching the hashes from the same server at run time would not help if
# that server were compromised.
ALL_SLIDES = {
    "JP2K-33003-1-v2": (
        "e298c9f75656836c540022748b3d729c1488fca620f069fc0bb3886b82e34143",
        65504913,
    ),
    "Leica-4": ("71bd6db778d8565b28aa358d1abce0c55985c149183630c2ed31d1f8757185bb", 85348848),
    "CMU-1-JP2K-33005-v2": (
        "c43d3ae4f5f14cf801ff4178825b4450dcaa8270d8ee1e574efef3140264fb7a",
        127346479,
    ),
    "Hamamatsu-2": ("4e5eb397622044167b83b33bd047ded1ea7e35f08146893948d4b1a79dced470", 200221637),
    "3DHISTECH-1": ("f7306843363c08ab86539f52acbe492917c440df50231d06b9b2e1657ac9e6a8", 361504059),
    "CMU-1-JP2K-ICT-v2": (
        "d07593742d5bf1b0f3de3937c110c95c2480b8a525b398336e493bac3689497d",
        393292461,
    ),
    "CMU-1-JP2K-RCT-v2": (
        "7e919f6bfaf0424f9fb5292e44d32e0c66cae6a43a8aa309a7eca9c44e0c2d1d",
        764368064,
    ),
    "3DHISTECH-2": ("e42d1260ed240c05e04b46859d7fa2456067e485cc566e7ffba9b8d85988272d", 2336079038),
}


# Slow or busy connections can drop in the middle of a download (seen while the 3 GB AI model
# downloads at the same time). A dropped download is resumed where it stopped.
DOWNLOAD_TIMEOUT_S = 60  # a connection that sends nothing for this long counts as dropped
DOWNLOAD_ATTEMPTS = 5
RETRY_WAIT_S = 5


class ChecksumMismatch(Exception):
    pass


class IncompleteDownload(Exception):
    pass


def log(message: str) -> None:
    print(f"[seed] {message}", flush=True)


def _download_from(url: str, target: Path, start: int, total: int) -> None:
    """One attempt: fetch the file from byte `start` on and append it to target.

    Raises an OSError (e.g. ConnectionError, TimeoutError) if the connection drops.
    """
    # ask only for the missing part; on the first attempt (start = 0) ask for everything
    headers = {"Range": f"bytes={start}-"} if start else {}
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=DOWNLOAD_TIMEOUT_S) as response:
        if start and response.status != 206:  # 206 = partial content: the server can resume
            log("  server cannot resume, starting again from the beginning")
            start = 0
        done, last_pct = start, -10
        with open(target, "ab" if start else "wb") as out:  # append when resuming
            while chunk := response.read(1 << 20):
                out.write(chunk)
                done += len(chunk)
                pct = done * 100 // total
                if pct >= last_pct + 10:
                    log(f"  {pct:3d}% of {total / 1e6:.0f} MB")
                    last_pct = pct
    # a connection that is simply closed early ends the loop without an error: catch it here
    if done < total:
        raise ConnectionError(f"connection closed after {done / 1e6:.0f} of {total / 1e6:.0f} MB")


def download(url: str, target: Path, expected_sha256: str, expected_size: int) -> None:
    """Download url to target, resuming after dropped connections, then check the SHA-256.

    Raises IncompleteDownload if the file is still incomplete after all attempts, and
    ChecksumMismatch if the complete file is not the pinned one.
    """
    for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
        have = target.stat().st_size if target.exists() else 0
        if have >= expected_size:
            break  # complete
        try:
            _download_from(url, target, have, expected_size)
        except OSError as exc:  # dropped connection, timeout, network down, ...
            log(f"  download interrupted ({exc}); attempt {attempt} of {DOWNLOAD_ATTEMPTS}")
            if attempt < DOWNLOAD_ATTEMPTS:
                time.sleep(RETRY_WAIT_S)

    size = target.stat().st_size if target.exists() else 0
    if size < expected_size:
        raise IncompleteDownload(
            f"only {size / 1e6:.0f} of {expected_size / 1e6:.0f} MB arrived "
            f"after {DOWNLOAD_ATTEMPTS} attempts; check the internet connection and run again"
        )
    # the hash is computed over the finished file, so resumed downloads are checked too
    sha256 = hashlib.sha256()
    with open(target, "rb") as f:
        while block := f.read(1 << 20):
            sha256.update(block)
    if sha256.hexdigest() != expected_sha256:
        raise ChecksumMismatch(
            f"SHA-256 of {url} is {sha256.hexdigest()}, expected {expected_sha256}; not uploading"
        )


def seed_slide(storage: Storage, name: str) -> None:
    if name not in ALL_SLIDES:
        raise ValueError(f"unknown slide {name!r}: no pinned checksum (see --list)")
    expected_sha256, expected_size = ALL_SLIDES[name]
    if name in storage.list_slide_ids():
        log(f"{name}: already in bucket, skipping")
        return

    destination = f"{storage.root}/{storage.settings.slides_prefix}/{name}"
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / f"{name}.zip"
        log(f"{name}: downloading {BASE_URL}{name}.zip")
        download(f"{BASE_URL}{name}.zip", archive, expected_sha256, expected_size)
        log(f"{name}: checksum OK")

        with zipfile.ZipFile(archive) as zf:
            members = [
                m
                for m in zf.infolist()
                if not m.is_dir()
                and m.filename.lower().endswith(".dcm")
                and "__MACOSX" not in m.filename
            ]
            if not members:
                raise RuntimeError(f"{name}: no .dcm files found in archive")
            log(f"{name}: uploading {len(members)} DICOM file(s) to s3://{destination}/")
            for member in members:
                file_name = Path(member.filename).name
                with (
                    zf.open(member) as src,
                    storage.fs.open(f"{destination}/{file_name}", "wb") as dst,
                ):
                    shutil.copyfileobj(src, dst, length=8 << 20)
    log(f"{name}: done")


def wait_for_storage(storage: Storage, endpoint: str, timeout_s: float = 120) -> bool:
    """The S3 server may still be starting (e.g. right after `docker compose up`)."""
    deadline = time.monotonic() + timeout_s
    while True:
        try:
            storage.fs.call_s3("list_buckets")
            return True
        except Exception as exc:
            if time.monotonic() > deadline:
                log(f"S3 storage at {endpoint} not reachable: {exc}")
                return False
            log(f"waiting for S3 storage at {endpoint} ...")
            time.sleep(3)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("slides", nargs="*", help="slide names (default: $SEED_SLIDES)")
    parser.add_argument("--all", action="store_true", help="download every test slide")
    parser.add_argument("--list", action="store_true", help="list available slides and exit")
    args = parser.parse_args(argv)

    if args.list:
        for name, (_, size) in ALL_SLIDES.items():
            print(f"{name:24s} {size / 1e6:7.0f} MB")
        return 0

    names = (
        list(ALL_SLIDES)
        if args.all
        else args.slides or [s.strip() for s in DEFAULT_SLIDES.split(",") if s.strip()]
    )

    settings = get_settings()
    storage = Storage.from_settings(settings)
    if not wait_for_storage(storage, settings.s3_endpoint):
        return 1
    if not storage.fs.exists(settings.bucket):
        log(f"creating bucket {settings.bucket}")
        # plain CreateBucket: s3fs.mkdir adds a LocationConstraint some S3 servers reject
        storage.fs.call_s3("create_bucket", Bucket=settings.bucket)
        storage.fs.invalidate_cache()

    failed = []
    for name in names:
        try:
            seed_slide(storage, name)
        except Exception as exc:  # keep going with the other slides
            log(f"{name}: FAILED ({exc})")
            failed.append(name)
    if failed:
        log(f"failed: {', '.join(failed)}")
        return 1
    log("all slides ready")
    return 0


if __name__ == "__main__":
    sys.exit(main())
