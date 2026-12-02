// Annotation storage, conversion and measurement.
//
// In the browser annotations live as OpenLayers features (y axis up, see slideSource.ts).
// On the wire and in S3 they are GeoJSON in level-0 pixel coordinates with y pointing
// down, the convention image-analysis tools (QuPath, Python) use. The y axis is flipped
// when converting between the two.

import Feature from "ol/Feature";
import GeoJSON from "ol/format/GeoJSON";
import type Geometry from "ol/geom/Geometry";
import LineString from "ol/geom/LineString";
import Point from "ol/geom/Point";
import Polygon from "ol/geom/Polygon";
import VectorSource from "ol/source/Vector";
import { Circle as CircleStyle, Fill, Stroke, Style, Text } from "ol/style";
import type { AnnotationCollection, GeoJSONFeature } from "../api";
import type { AnnotationKind } from "./drawTools";

export interface AnnotationProps {
  label: string;
  kind: AnnotationKind;
  /** "human" or e.g. "model:tissue-detector@0.1" once AI features exist */
  source: string;
  author: string;
  createdAt: string;
  updatedAt: string;
}

const geojson = new GeoJSON();

function flipY(geometry: Geometry): Geometry {
  const copy = geometry.clone();
  copy.scale(1, -1, [0, 0]);
  return copy;
}

export function toGeoJSON(source: VectorSource): AnnotationCollection {
  const features = source.getFeatures().map((feature) => {
    const out = feature.clone();
    out.setId(feature.getId());
    const geometry = feature.getGeometry();
    if (geometry) out.setGeometry(flipY(geometry));
    return geojson.writeFeatureObject(out) as GeoJSONFeature;
  });
  return { type: "FeatureCollection", features };
}

export function fromGeoJSON(collection: AnnotationCollection): Feature<Geometry>[] {
  const features = geojson.readFeatures(collection) as Feature<Geometry>[];
  for (const feature of features) {
    const geometry = feature.getGeometry();
    if (geometry) feature.setGeometry(flipY(geometry));
    if (feature.getId() === undefined) feature.setId(crypto.randomUUID());
  }
  return features;
}

export function initAnnotation(feature: Feature<Geometry>, kind: AnnotationKind): void {
  const now = new Date().toISOString();
  const props: AnnotationProps = {
    label: "",
    kind,
    source: "human",
    author: "anonymous",
    createdAt: now,
    updatedAt: now,
  };
  feature.setId(crypto.randomUUID());
  feature.setProperties(props);
}

export function annotationProps(feature: Feature<Geometry>): AnnotationProps {
  return feature.getProperties() as AnnotationProps;
}

// -- measurements -------------------------------------------------------------
/** Human-readable size of a geometry; `mpp` = micrometres per level-0 pixel. */
export function measure(geometry: Geometry | undefined, mpp: number | null): string {
  if (!geometry || geometry instanceof Point) return "";
  if (geometry instanceof LineString) {
    const px = geometry.getLength();
    return mpp ? formatLength(px * mpp) : `${px.toFixed(0)} px`;
  }
  if (geometry instanceof Polygon) {
    const px2 = geometry.getArea();
    return mpp ? formatArea(px2 * mpp * mpp) : `${px2.toFixed(0)} px²`;
  }
  return "";
}

function formatLength(um: number): string {
  return um >= 1000 ? `${(um / 1000).toFixed(2)} mm` : `${um.toFixed(1)} µm`;
}

function formatArea(um2: number): string {
  return um2 >= 1e5 ? `${(um2 / 1e6).toFixed(3)} mm²` : `${um2.toFixed(0)} µm²`;
}

// -- styles -------------------------------------------------------------------
const COLOR = "#00e5ff";
const AI_COLOR = "#39d353"; // anything not drawn by a human, e.g. tissue detection
const SELECTED = "#ffd400";

function makeStyle(color: string, width: number, fill = "rgba(0, 229, 255, 0.08)") {
  return (feature: Feature<Geometry> | import("ol/render/Feature").default) => {
    const label = (feature.get("label") as string) || "";
    return new Style({
      stroke: new Stroke({ color, width }),
      fill: new Fill({ color: fill }),
      image: new CircleStyle({
        radius: 6,
        fill: new Fill({ color }),
        stroke: new Stroke({ color: "#000", width: 1.5 }),
      }),
      text: label
        ? new Text({
            text: label,
            font: "600 13px system-ui, sans-serif",
            fill: new Fill({ color: "#fff" }),
            stroke: new Stroke({ color: "#000", width: 3 }),
            offsetY: -14,
            overflow: true,
          })
        : undefined,
    });
  };
}

const humanStyle = makeStyle(COLOR, 2);
const aiStyle = makeStyle(AI_COLOR, 2, "rgba(57, 211, 83, 0.06)");

/** Human annotations in cyan, machine-made ones in green, so they are easy to tell apart. */
export const annotationStyle = (feature: Feature<Geometry> | import("ol/render/Feature").default) =>
  // Tissue: detected regions have source "tissue-detector-otsu", so they are drawn green
  (feature.get("source") && feature.get("source") !== "human" ? aiStyle : humanStyle)(feature);
export const selectedStyle = makeStyle(SELECTED, 3);
