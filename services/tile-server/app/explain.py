"""Describe a slide region with a small vision-language model running locally in Ollama.

The region is read from the pyramid level closest to IMAGE_SIZE pixels wide (so a large region
doesn't decode gigapixels), colour-corrected to sRGB like the viewer shows it, and sent to Ollama's
/api/generate. Nothing leaves the machine. General models are not trained on histology: the
answer is a description for teaching, not a diagnosis.
"""

import base64
import json
import urllib.error
import urllib.request

from wsidicom import WsiDicom

from .slides import encode_image, to_srgb

IMAGE_SIZE = 512  # longest side of the image sent to the model (small = faster on CPU)
TIMEOUT_SECONDS = 300  # CPU inference is slow; the first request also loads the model
PROMPT = (
    "This is a region of an H&E-stained histology whole-slide image. "
    "Describe the tissue structures and cell types you can see in 3-4 short sentences. "
    "Describe only what is visible; do not give a diagnosis."
)


class ModelUnavailable(Exception):
    pass


def read_region_jpeg(slide: WsiDicom, x: int, y: int, width: int, height: int) -> bytes:
    """Region given in level-0 pixels -> JPEG with the longest side at most IMAGE_SIZE."""
    base = slide.levels.base_level.size
    # clip to the slide
    x, y = max(0, x), max(0, y)
    width, height = min(width, base.width - x), min(height, base.height - y)
    if width < 1 or height < 1:
        raise ValueError("Region is outside the slide")

    # coarsest level that still has at least IMAGE_SIZE pixels across the region
    wanted = max(width, height) / IMAGE_SIZE
    level, downsample = slide.levels.base_level, 1.0
    for candidate in slide.levels:
        d = base.width / candidate.size.width
        if downsample < d <= wanted:
            level, downsample = candidate, d

    # read_region takes coordinates in the pixels of the level it reads from
    # (min(): rounding must not step past the level's edge)
    left, top = int(x / downsample), int(y / downsample)
    size = (
        max(1, min(int(width / downsample), level.size.width - left)),
        max(1, min(int(height / downsample), level.size.height - top)),
    )
    image = slide.read_region((left, top), level.level, size)
    image.thumbnail((IMAGE_SIZE, IMAGE_SIZE))
    return encode_image(to_srgb(slide, image), 90)


def describe_image(jpeg: bytes, ollama_url: str, model: str) -> str:
    """Ask the Ollama model to describe the image; returns its answer."""
    body = json.dumps(
        {
            "model": model,
            "prompt": PROMPT,
            "images": [base64.b64encode(jpeg).decode()],
            "stream": False,  # one JSON answer instead of a token stream
        }
    ).encode()
    request = urllib.request.Request(
        f"{ollama_url}/api/generate", body, {"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            return json.load(response)["response"].strip()
    except urllib.error.HTTPError as err:
        # 404: the model is not pulled yet (see the ollama-pull service in docker-compose.yml)
        raise ModelUnavailable(f"Ollama answered {err.code}: {err.read().decode()[:200]}") from None
    except (urllib.error.URLError, TimeoutError) as err:
        raise ModelUnavailable(f"Ollama is not reachable: {err}") from None
