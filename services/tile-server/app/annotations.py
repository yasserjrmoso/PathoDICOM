"""GeoJSON models for annotations, so a PUT can only store what the viewer actually draws.

Coordinates are level-0 pixels (x right, y down). Unknown fields are rejected, and every
list and string has an upper bound so one request can't store unbounded data.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_FEATURES = 5000
MAX_POINTS = 10_000  # vertices per line or polygon ring

# finite number: rejects NaN and Infinity, which Python's JSON parser would otherwise accept
Number = Annotated[float, Field(allow_inf_nan=False)]
Position = Annotated[list[Number], Field(min_length=2, max_length=2)]  # [x, y]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Point(Strict):
    type: Literal["Point"]
    coordinates: Position


class LineString(Strict):
    type: Literal["LineString"]
    coordinates: list[Position] = Field(min_length=2, max_length=MAX_POINTS)


Ring = Annotated[
    list[Position], Field(min_length=4, max_length=MAX_POINTS)
]  # closed: first == last


class Polygon(Strict):
    type: Literal["Polygon"]
    coordinates: list[Ring] = Field(min_length=1, max_length=1)  # outer ring only, no holes


# "type" decides which model is used, so errors name the right geometry
Geometry = Annotated[Point | LineString | Polygon, Field(discriminator="type")]


class Properties(Strict):
    label: str = Field("", max_length=200)
    # the viewer's drawing tools (apps/viewer/src/viewer/drawTools.ts)
    kind: Literal["point", "line", "rectangle", "polygon", "freehand"] | None = None
    source: str = Field("human", max_length=100)
    author: str = Field("anonymous", max_length=100)
    createdAt: str | None = Field(None, max_length=40)
    updatedAt: str | None = Field(None, max_length=40)


class Feature(Strict):
    type: Literal["Feature"]
    id: str | None = Field(None, max_length=64)
    geometry: Geometry
    properties: Properties = Properties()


class FeatureCollection(Strict):
    type: Literal["FeatureCollection"]
    features: list[Feature] = Field([], max_length=MAX_FEATURES)
