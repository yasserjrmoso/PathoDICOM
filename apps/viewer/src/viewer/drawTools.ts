// The drawing tools, in one place. Each entry says how the tool appears (label, icon,
// shortcut) and how OpenLayers draws it. The toolbar, the keyboard shortcuts, the
// annotation list and the map all read from here, so a new tool is one new entry
// (plus its name in the server's allowed kinds, app/annotations.py).

import type Feature from "ol/Feature";
import type { Type as GeometryType } from "ol/geom/Geometry";
import type Geometry from "ol/geom/Geometry";
import type Polygon from "ol/geom/Polygon";
import Draw, { createBox, type GeometryFunction } from "ol/interaction/Draw";
import type VectorSource from "ol/source/Vector";

interface DrawTool {
  label: string;
  icon: string;
  key: string;
  /** the OpenLayers geometry the tool draws */
  type: GeometryType;
  /** drag to draw (true) instead of clicking every vertex */
  freehand?: boolean;
  geometryFunction?: GeometryFunction;
}

export const DRAW_TOOLS = {
  point: { label: "Point", icon: "•", key: "p", type: "Point" },
  line: { label: "Line / ruler", icon: "╱", key: "l", type: "LineString" },
  // a "circle" drawn with createBox() is an axis-aligned rectangle
  rectangle: { label: "Rectangle", icon: "▭", key: "r", type: "Circle", geometryFunction: createBox() },
  polygon: { label: "Polygon", icon: "⬠", key: "g", type: "Polygon" },
  freehand: { label: "Freehand", icon: "✎", key: "f", type: "Polygon", freehand: true },
} satisfies Record<string, DrawTool>;

export type AnnotationKind = keyof typeof DRAW_TOOLS;

/**
 * Freehand outlines collect a vertex for every mouse movement (often thousands). Dropping
 * the ones that change the shape by less than about one screen pixel keeps the outline
 * looking the same while the saved file stays small.
 */
const SIMPLIFY_SCREEN_PIXELS = 1;

export function createDrawInteraction(kind: AnnotationKind, source: VectorSource): Draw {
  const tool: DrawTool = DRAW_TOOLS[kind];
  const draw = new Draw({
    source,
    type: tool.type,
    freehand: tool.freehand ?? false,
    geometryFunction: tool.geometryFunction,
    stopClick: true,
  });
  if (tool.freehand) {
    // drawend runs before the feature is added to the source, so only the simplified
    // outline is ever saved
    draw.on("drawend", (event) => {
      const feature = event.feature as Feature<Geometry>;
      const resolution = draw.getMap()?.getView().getResolution() ?? 1;
      const simplified = feature.getGeometry()!.simplify(resolution * SIMPLIFY_SCREEN_PIXELS);
      // keep the original if simplifying leaves no real polygon (a tiny scribble)
      if ((simplified as Polygon).getCoordinates()[0].length >= 4) feature.setGeometry(simplified);
    });
  }
  return draw;
}
