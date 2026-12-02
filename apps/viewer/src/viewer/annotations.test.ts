// Tests for annotations.ts: the y-axis flip between OpenLayers and GeoJSON, measurements and import.
import Feature from "ol/Feature";
import LineString from "ol/geom/LineString";
import Point from "ol/geom/Point";
import Polygon from "ol/geom/Polygon";
import VectorSource from "ol/source/Vector";
import { describe, expect, it } from "vitest";
import type { AnnotationCollection } from "../api";
import { fromGeoJSON, importGeoJSON, measure, toGeoJSON } from "./annotations";

describe("GeoJSON conversion", () => {
  it("flips y when saving (OpenLayers y up -> GeoJSON y down)", () => {
    const feature = new Feature(new Point([100, -200])); // on screen: 200 px below the top
    feature.setId("a");
    const source = new VectorSource({ features: [feature] });

    const saved = toGeoJSON(source);

    expect(saved.features[0].geometry).toEqual({ type: "Point", coordinates: [100, 200] });
    expect(saved.features[0].id).toBe("a");
  });

  it("flips y when loading (GeoJSON y down -> OpenLayers y up)", () => {
    const collection: AnnotationCollection = {
      type: "FeatureCollection",
      features: [
        { type: "Feature", id: "b", geometry: { type: "Point", coordinates: [100, 200] }, properties: {} },
      ],
    };

    const [feature] = fromGeoJSON(collection);

    expect((feature.getGeometry() as Point).getCoordinates()).toEqual([100, -200]);
  });

  it("gives an id to features loaded without one", () => {
    const collection: AnnotationCollection = {
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Point", coordinates: [1, 2] }, properties: {} }],
    };

    const [feature] = fromGeoJSON(collection);

    expect(feature.getId()).toBeTruthy();
  });

  it("save then load gives back the same shape and label", () => {
    const ring = [[0, 0], [10, 0], [10, -10], [0, -10], [0, 0]];
    const feature = new Feature(new Polygon([ring]));
    feature.setId("c");
    feature.set("label", "Tumour");

    const [loaded] = fromGeoJSON(toGeoJSON(new VectorSource({ features: [feature] })));

    expect((loaded.getGeometry() as Polygon).getCoordinates()).toEqual([ring]);
    expect(loaded.get("label")).toBe("Tumour");
  });
});

describe("measure", () => {
  it("returns nothing for a point", () => {
    expect(measure(new Point([0, 0]), 0.25)).toBe("");
  });

  it("measures a line in µm using the slide's µm per pixel", () => {
    const line = new LineString([[0, 0], [400, 0]]); // 400 px * 0.25 µm/px = 100 µm
    expect(measure(line, 0.25)).toBe("100.0 µm");
  });

  it("switches to mm for long lines", () => {
    const line = new LineString([[0, 0], [8000, 0]]); // 8000 px * 0.25 = 2000 µm = 2 mm
    expect(measure(line, 0.25)).toBe("2.00 mm");
  });

  it("falls back to pixels when the resolution is unknown", () => {
    const line = new LineString([[0, 0], [400, 0]]);
    expect(measure(line, null)).toBe("400 px");
  });

  it("measures the area of a polygon", () => {
    const square = new Polygon([[[0, 0], [400, 0], [400, 400], [0, 400], [0, 0]]]); // 100 µm x 100 µm
    expect(measure(square, 0.25)).toBe("10000 µm²");
  });
});

describe("importGeoJSON", () => {
  it("rejects files that are not a FeatureCollection", () => {
    expect(() => importGeoJSON({ type: "Feature" })).toThrow("Not a GeoJSON FeatureCollection");
    expect(() => importGeoJSON(null)).toThrow();
  });

  it("keeps points, lines and polygons and skips other shapes", () => {
    const features = importGeoJSON({
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Point", coordinates: [1, 2] }, properties: {} },
        { type: "Feature", geometry: { type: "LineString", coordinates: [[0, 0], [5, 5]] }, properties: {} },
        { type: "Feature", geometry: { type: "MultiPolygon", coordinates: [] }, properties: {} },
        { type: "Feature", geometry: null, properties: {} },
      ],
    });

    expect(features.map((f) => f.get("kind"))).toEqual(["point", "line"]);
  });

  it("cleans the properties so the server accepts them", () => {
    const [feature] = importGeoJSON({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "from-qupath",
          geometry: { type: "Point", coordinates: [1, 2] },
          properties: { name: "Mitosis", objectType: "annotation", classification: { name: "Tumor" } },
        },
      ],
    });

    expect(feature.get("label")).toBe("Mitosis"); // QuPath's "name" becomes our label
    expect(feature.get("objectType")).toBeUndefined(); // unknown properties are dropped
    expect(feature.get("source")).toBe("human");
    expect(feature.getId()).not.toBe("from-qupath"); // always a new id
  });

  it("keeps our own kind and only the outer outline of a polygon", () => {
    const outer = [[0, 0], [10, 0], [10, 10], [0, 0]];
    const hole = [[2, 2], [3, 2], [3, 3], [2, 2]];
    const [feature] = importGeoJSON({
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Polygon", coordinates: [outer, hole] }, properties: { kind: "rectangle" } },
      ],
    });

    expect(feature.get("kind")).toBe("rectangle");
    expect((feature.getGeometry() as Polygon).getCoordinates()).toHaveLength(1);
  });
});
