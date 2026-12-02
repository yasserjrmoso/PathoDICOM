# PathoDICOM

A web viewer for **DICOM whole-slide images** (WSIs).

![PathoDICOM viewer showing a vessel slide with detected tissue outlines (green) and a measured ruler annotation](docs/screenshot.png)

> **For research and teaching use only — not for diagnostic use.**

## Features

- **Gigapixel slides in the browser:** tiled pyramid rendering with OpenLayers; only visible tiles are loaded.
- **S3-native:** the tile server reads DICOM files straight from the bucket with HTTP range requests; nothing is copied to local disk.
- **JPEG and JPEG 2000 slides:** every tile reaches the browser as JPEG.
- **Navigation:** mouse-wheel and slider zoom, drag to pan, overview map, fit-to-slide, full screen, a scale bar in µm/mm and the cursor position in slide pixels.
- **Magnification:** current magnification and 1×–40× presets, computed from the slide's µm/px
  (40× ≈ 0.25 µm per screen pixel); marked *digital* when zoomed in beyond the scanned resolution.
- **Annotations:** point, line (ruler), rectangle, polygon and freehand tools (freehand outlines are
  simplified to about one screen pixel when drawing ends); select, edit vertices, label and delete; length and area measurements; autosaved to S3 as GeoJSON.
- **Undo:** `Ctrl+Z` or the **Undo** button takes back the last annotation change (drawing, editing,
  deleting, importing, tissue detection), up to 50 steps per slide.
- **Export / import:** download a slide's annotations as a GeoJSON file, or add annotations from one
  (e.g. exported from QuPath). Imported files are cleaned first: points, lines and polygons are kept,
  other shapes are skipped, and only known properties are copied.
- **Colour correction:** tiles are converted from the scanner's embedded ICC profile to sRGB; toggle it (`C`) to compare with the raw colours.
- **Tissue detection:** one click outlines the tissue (Otsu threshold on the thumbnail); results are
  saved as annotations marked `source: tissue-detector-otsu` and drawn in green, so they can be reviewed and edited.
- **Explain region (local AI):** select a rectangle, polygon or freehand annotation and click
  **Explain**; a small vision-language model ([Qwen2.5-VL 3B](https://ollama.com/library/qwen2.5vl)
  in [Ollama](https://ollama.com)) describes the tissue it sees. It runs in its own container on the
  CPU, so no image leaves the machine and no API key is needed. Answers take about 1–2 minutes on a CPU and are
  descriptions for teaching, not diagnoses.
- **Slide metadata:** size, resolution, pyramid levels, scanner, and the embedded ICC colour profile.
- **Label and overview images:** the scanner's photos of the glass slide's label (to check it is
  the right case) and of the whole glass, shown in the info panel when the slide has them.
- **Shareable links:** the URL always holds the open slide and the visible area
  (`#slide=<id>&x=<x>&y=<y>&res=<zoom>`, centre in slide pixels); **Copy link** shares exactly what
  you see, e.g. a region for students. Opening the link restores that view.
- **Login and HTTPS:** one account (scrypt-hashed password, signed session cookie), served over
  HTTPS with security headers (CSP, nosniff, frame blocking).
- **Verified test data:** every downloaded slide is checked against a pinned SHA-256 before it is uploaded.

## Quick start

Requirements: Docker with Compose v2.23 or newer.

```bash
git clone <this repo> && cd PathoDICOM
cp .env.example .env        # then change both S3 secrets and set up the login (below)
./scripts/make-dev-cert.sh  # self-signed HTTPS certificate for localhost
docker compose up --build
```

Login: the viewer has one account, set in `.env`. Fill in `AUTH_PASSWORD_HASH` with the output of
`docker compose run --rm --no-deps tile-server python -m app.auth` (asks for the password) and
`SESSION_SECRET` with `openssl rand -hex 32`. The tile server refuses to start without them.

Open **https://localhost:3000** and log in. The browser warns once about the self-signed
certificate; accept it for localhost (or create a trusted one with `mkcert localhost`). On first start the `seed` job downloads two small test slides
(about 150 MB) from the [OpenSlide test data](https://openslide.cs.cmu.edu/download/openslide-testdata/DICOM/)
into the bucket. Later starts skip slides that are already there. The `ollama-pull` job downloads
the vision model (about 3 GB) once; the viewer works meanwhile, only **Explain** waits for it.

More slides:

```bash
docker compose run --rm seed python -m app.seed --list          # what's available
docker compose run --rm seed python -m app.seed Hamamatsu-2 3DHISTECH-1
```

or set `SEED_SLIDES` in `.env` (see [`.env.example`](.env.example)).

## Architecture

```
Browser ── React + OpenLayers
   │   view changes → OpenLayers works out the visible tiles
   │   GET /api/slides/{id}/tiles/{level}/{x}/{y}.jpg
   ▼
nginx (viewer container) ── serves the app, proxies /api
   ▼
tile-server ── FastAPI + wsidicom (+ OpenCV for tissue detection)
   │   opens the slide once (DICOM headers + tile offset tables), keeps it in an LRU cache,
   │   then reads single tiles with byte-range requests
   │                     └── POST /api/generate (region JPEG) ──► ollama (vision model, CPU)
   ▼
SeaweedFS (S3 API) ── s3://wsi/slides/<slide>/*.dcm
                      s3://wsi/annotations/<slide>.geojson
```

| Part | Technology |
|---|---|
| Frontend | TypeScript, React 19, OpenLayers 10, Vite |
| Tile server | Python 3.12, FastAPI, [wsidicom](https://github.com/imi-bigpicture/wsidicom), s3fs/fsspec, Pillow (incl. LittleCMS), OpenCV |
| Storage | [SeaweedFS](https://github.com/seaweedfs/seaweedfs) (S3-compatible) |
| Tooling | pnpm workspace, Docker Compose, GitHub Actions, ruff, ESLint, pytest, Vitest |

### API

| Endpoint | Returns |
|---|---|
| `POST /api/login`, `POST /api/logout`, `GET /api/me` | Start / end a session, current user (everything else needs a session) |
| `GET /api/slides` | Slide ids found in the bucket |
| `GET /api/slides/{id}` | Size, pyramid levels, resolution (µm/px), scanner, ICC profile |
| `GET /api/slides/{id}/thumbnail?size=512` | Thumbnail JPEG |
| `GET /api/slides/{id}/label.jpg`, `/overview.jpg` (`?size=512`) | Photo of the label / the whole glass slide (404 if the slide has none) |
| `GET /api/slides/{id}/tiles/{level}/{x}/{y}.jpg` | One tile (`?icc=true`: colour-corrected to sRGB) |
| `GET /api/slides/{id}/tissue` | Detected tissue regions (GeoJSON, not saved) |
| `POST /api/slides/{id}/explain` | `{x, y, width, height}` in level-0 px → `{text, model}` from the local vision model |
| `GET` / `PUT /api/slides/{id}/annotations` | GeoJSON FeatureCollection |

Interactive docs are at `/docs` on the tile server (http://localhost:8000/docs during development).

## Design decisions

- **Reading DICOM straight from S3.** wsidicom accepts fsspec URLs, so `s3://…` files are opened
  with range reads. Opening a slide parses headers and offset tables once; the handle is cached
  (`SLIDE_CACHE_SIZE`), and each tile read after that is a single small range request.
- **Pyramid to OpenLayers.** One map unit is one level-0 pixel. The slide occupies
  `[0, -height, width, 0]` with a top-left tile origin. Each DICOM level becomes one tile-grid
  resolution, set to its actual downsample (not the nominal power of two). Missing levels
  (e.g. 1×, 4×, 16×) are fine.
- **Annotation coordinates.** Annotations are stored as GeoJSON in level-0 pixels with **y pointing
  down**, the convention used by QuPath and Python image tools. The viewer flips y when loading and
  saving. Each feature records `kind`, `label`, `source` (`human`, or a model name later),
  `author`, `createdAt` and `updatedAt`, so AI output and human edits can be told apart and audited.
- **SeaweedFS instead of MinIO.** The open-source MinIO project has been archived and its binaries are
  no longer distributed or patched. SeaweedFS is actively maintained and speaks the S3 API. The
  tile server only uses standard S3 calls, so any S3 store works (AWS S3, Ceph RGW, Garage, …).
- **ICC colour correction on the server.** Each scanner records colour in its own RGB space,
  described by the ICC profile in the DICOM file; browsers assume sRGB. With `?icc=true` the tile
  server converts each tile with Pillow's `ImageCms` (LittleCMS). Building the transform takes tens
  of ms, so it is cached per profile; applying it costs about 1–2 ms per tile. The flag is part of
  the URL, so the browser cache never mixes corrected and raw tiles.
- **Tissue detection without a model.** Stained tissue is colourful and glass is not, so the
  thumbnail's saturation channel is thresholded with Otsu, cleaned up with morphology and turned
  into polygons, the same classical approach as PathoPatcher (TIO-IKIM) and CLAM. The threshold
  is capped (`MAX_THRESHOLD`) because on strongly stained slides Otsu would otherwise split dark
  from pale tissue instead of tissue from glass. Takes well under a second, so it runs in the
  request. Limits: polygons have no holes (a vessel lumen is included), and pen marks would be
  detected as tissue. A model such as GrandQC would handle those.
- **A local vision model for "Explain region".** Slides are patient data, so they should not be
  sent to a cloud API. Ollama runs the model in its own container with no published port; only the
  tile server talks to it. The tile server reads the annotation's bounding box from the pyramid level
  closest to 512 px across (a whole-slide region never decodes level 0), colour-corrects it like the
  viewer and sends that one JPEG. Without a GPU a 3B model takes about 80 s (most of it reading the image), so the
  request simply waits (nginx allows 300 s) instead of adding a job queue. General models are not
  trained on histology: they describe what they see but can be wrong, so the answer is labelled
  as AI-generated and is not saved. Pathology-specific models (e.g. CONCH, PathChat) or a GPU
  would be the next step; the model is one setting (`OLLAMA_MODEL`).
- **Undo with snapshots.** Before each change the viewer keeps a GeoJSON copy of the slide's
  annotations; undo puts the last copy back, and autosave stores it. Copies are simpler than
  recording every kind of edit and its inverse, and a few hundred annotations are small. Changes
  less than 0.5 s apart count as one step, so dragging a vertex or typing a label is undone at once.
  The history lives in the browser tab only (no redo).
- **Tiles re-encoded as JPEG.** JPEG 2000 can't be shown by browsers, so tiles are decoded and
  re-encoded. Already-JPEG tiles could be passed through untouched (see the [roadmap](#roadmap)).

## Roadmap

Next steps, roughly in order:

- **Hide labels by role.** Labels can carry patient data (name, date of birth); with users and
  roles (below), only users who may see that data should get them, e.g. not students.
- **Pass JPEG tiles through.** Send already-JPEG tiles without decoding and re-encoding them
  (`read_encoded_tile`), and move ICC correction into the browser (LittleCMS compiled to
  WebAssembly). This saves server CPU and keeps the original image quality.
- **PostgreSQL for annotations and metadata.** Users, slide metadata, search, and a history of
  every annotation change instead of one GeoJSON file per slide.
- **DICOM interoperability.** Read slides from a PACS over DICOMweb (WADO-RS) and store
  annotations as DICOM (Microscopy Bulk Simple Annotations), so other DICOM tools can use them.
- **Users and roles.** Separate accounts for e.g. students and pathologists, with annotations
  per user.
- **Better AI models.** Pathology-specific models (e.g. GrandQC for tissue and artefacts,
  CONCH for region descriptions) and a GPU.

## Local development (without Docker)

You need Python 3.11+, Node 24 with corepack (`corepack enable`), and an S3 endpoint. The easiest
is to start only the storage container: `docker compose up seaweedfs`.

```bash
# tile server
cd services/tile-server
python -m venv .venv && .venv/bin/pip install -e ".[dev]"
set -a && . ../../.env && set +a            # S3 keys from .env (no defaults in code)
.venv/bin/python -m app.seed                 # load test slides into the bucket
S3_ACCESS_KEY=$TILE_S3_ACCESS_KEY S3_SECRET_KEY=$TILE_S3_SECRET_KEY \
  .venv/bin/uvicorn app.main:app --reload    # http://localhost:8000, with the restricted key

# viewer (second terminal, repo root)
pnpm install
pnpm dev                                     # http://localhost:5173, /api proxied to :8000
```

Configuration is through environment variables (`S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`,
`S3_BUCKET`, `SLIDE_CACHE_SIZE`, `JPEG_QUALITY`, `CORS_ORIGINS`, `OLLAMA_URL`, `OLLAMA_MODEL`); see
[`app/config.py`](services/tile-server/app/config.py).

### Checks

```bash
cd services/tile-server
.venv/bin/ruff check . && .venv/bin/pytest
SAMPLE_SLIDE_DIR=/path/to/extracted/slide .venv/bin/pytest   # also run tile tests on a real slide

pnpm lint && pnpm test && pnpm build                         # from the repo root
```

### Keyboard shortcuts

| Key | Tool |
|---|---|
| `V` | Pan |
| `S` | Select / edit |
| `P` / `L` / `R` / `G` / `F` | Point / line / rectangle / polygon / freehand |
| `Delete` | Delete selected annotation |
| `Ctrl+Z` | Undo the last annotation change |
| `C` | ICC colour correction on / off |
| `Esc` | Back to pan, clear selection |


## Test data

Slides come from the [OpenSlide test data](https://openslide.cs.cmu.edu/download/openslide-testdata/DICOM/).
The default slides are `Leica-4` (CC0) and `JP2K-33003-1-v2` ("free to use and distribute, with or without modification").

## License

The code is released under the [MIT License](LICENSE). The test slides keep their own licenses, listed above.
