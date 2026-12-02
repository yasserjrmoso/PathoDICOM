"""Tissue detection with Otsu thresholding on the slide thumbnail.

Same classical approach as PathoPatcher (TIO-IKIM) and CLAM: stained tissue is colourful,
the empty glass around it is white/grey, so the saturation channel separates the two.
Otsu picks the threshold automatically from the histogram. No model, no GPU, ~100 ms.
Regions are outer outlines only (GeoJSON polygons without holes), so e.g. the empty
lumen of a vessel is included in its region.
"""

import uuid
from datetime import UTC, datetime
from typing import Any

import cv2
import numpy as np
from wsidicom import WsiDicom

SOURCE = "tissue-detector-otsu"  # Tissue: name saved on each result, so the viewer knows who made it
THUMBNAIL_SIZE = 1024  # Tissue: work on a small image (~1024 px), fast and good enough for outlines
# Otsu splits the histogram into two groups. On strongly stained slides those become
# "dark tissue" vs "pale tissue + glass", so the threshold is capped to keep pale tissue.
MAX_THRESHOLD = 8
MIN_AREA = 0.0005  # ignore regions smaller than 0.05 % of the thumbnail (dust, specks)


def detect_tissue(slide: WsiDicom) -> list[dict[str, Any]]:
    """Return the tissue regions as GeoJSON polygon features in level-0 pixels (y down)."""
    # Tissue: get a small picture of the whole slide
    thumbnail = slide.read_thumbnail(THUMBNAIL_SIZE).convert("RGB")
    # Tissue: keep only saturation (how colourful each pixel is): tissue = high, glass = low
    saturation = np.asarray(thumbnail.convert("HSV"))[:, :, 1]

    # 1. threshold: blur first so single noisy pixels don't matter, then Otsu (capped)
    saturation = cv2.medianBlur(saturation, 7)  # Tissue: smooth out noisy pixels
    # Tissue: Otsu finds the best cut-off value between "tissue" and "glass"
    otsu, _ = cv2.threshold(saturation, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    # Tissue: mask = white where tissue, black where glass (cut-off never above MAX_THRESHOLD)
    _, mask = cv2.threshold(saturation, min(otsu, MAX_THRESHOLD), 255, cv2.THRESH_BINARY)

    # 2. clean up: close small holes inside tissue, then remove small specks outside it
    # (closing is larger so thin strands of loose tissue, e.g. fat, merge into one region)
    disk = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))  # round: smooth outlines
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, disk)  # Tissue: fill small holes
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))  # Tissue: drop dust

    # 3. outlines of the regions, simplified to fewer vertices
    # Tissue: trace the border of each white area (outer border only, no holes)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_area = MIN_AREA * mask.shape[0] * mask.shape[1]  # Tissue: smallest area we keep, in pixels

    # thumbnail pixels -> level-0 pixels
    # Tissue: annotations use full-size slide pixels, so scale the small-image points up
    base = slide.levels.base_level.size
    scale_x = base.width / thumbnail.width
    scale_y = base.height / thumbnail.height

    now = datetime.now(UTC).isoformat()
    features = []
    for contour in contours:
        if cv2.contourArea(contour) < min_area:  # Tissue: too small, skip it
            continue
        # Tissue: fewer points, same shape (points closer than 1.5 px to the line are removed)
        points = cv2.approxPolyDP(contour, 1.5, True).reshape(-1, 2)
        if len(points) < 3:  # Tissue: a polygon needs at least 3 points
            continue
        ring = [[round(float(x) * scale_x, 1), round(float(y) * scale_y, 1)] for x, y in points]
        ring.append(ring[0])  # GeoJSON rings are closed
        # Tissue: one GeoJSON polygon per region, in the same format as hand-drawn annotations
        features.append(
            {
                "type": "Feature",
                "id": str(uuid.uuid4()),
                "geometry": {"type": "Polygon", "coordinates": [ring]},
                "properties": {
                    "label": "Tissue",
                    "kind": "polygon",
                    "source": SOURCE,
                    "author": SOURCE,
                    "createdAt": now,
                    "updatedAt": now,
                },
            }
        )
    return features
