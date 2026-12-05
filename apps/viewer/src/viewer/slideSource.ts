// Maps a DICOM WSI pyramid onto OpenLayers.
//
// Coordinates: one map unit = one level-0 pixel. OpenLayers' y axis points up, so the
// slide occupies the extent [0, -height, width, 0] with the origin at the top-left corner.
// Each pyramid level becomes one tile-grid resolution (= its downsample factor).

import ImageLayer from "ol/layer/Image";
import TileLayer from "ol/layer/Tile";
import Projection from "ol/proj/Projection";
import ImageStatic from "ol/source/ImageStatic";
import TileImage from "ol/source/TileImage";
import TileGrid from "ol/tilegrid/TileGrid";
import View from "ol/View";
import { api, type SlideInfo } from "../api";

export type Extent = [number, number, number, number];

export function slideExtent(info: SlideInfo): Extent {
  return [0, -info.height, info.width, 0];
}

export function createProjection(info: SlideInfo): Projection {
  return new Projection({
    code: `slide:${info.id}`,
    units: "pixels",
    extent: slideExtent(info),
    // lets the ScaleLine control show real micrometres / millimetres
    metersPerUnit: info.mpp ? info.mpp * 1e-6 : undefined,
  });
}

// OpenLayers wants resolutions from coarsest to finest
function sortedLevels(info: SlideInfo) {
  return [...info.levels].sort((a, b) => b.downsample - a.downsample);
}

/** Point the slide layer at corrected (icc) or raw tiles. A new key makes OpenLayers reload. */
export function setColourCorrection(layer: TileLayer<TileImage>, info: SlideInfo, icc: boolean) {
  const levels = sortedLevels(info);
  // z indexes our sorted levels; x/y count from the top-left corner
  // ICC: the second argument (`icc=true/false`) is a cache key; changing it makes OpenLayers re-fetch tiles
  layer
    .getSource()
    ?.setTileUrlFunction(([z, x, y]) => api.tileUrl(info.id, levels[z].level, x, y, icc), `icc=${icc}`);
}

/** The tile URLs are set by setColourCorrection, called right after creation. */
export function createSlideLayer(info: SlideInfo, projection: Projection): TileLayer<TileImage> {
  const levels = sortedLevels(info);

  const tileGrid = new TileGrid({
    extent: slideExtent(info),
    origin: [0, 0],
    resolutions: levels.map((l) => l.downsample),
    tileSizes: levels.map((l) => [l.tile_width, l.tile_height]),
  });

  const source = new TileImage({
    projection,
    tileGrid,
    transition: 150,
    // 
    interpolate: true,
  });

  return new TileLayer({ source, preload: 1 });
}

export function createThumbnailLayer(info: SlideInfo, projection: Projection): ImageLayer<ImageStatic> {
  return new ImageLayer({
    source: new ImageStatic({
      url: api.thumbnailUrl(info.id, 512),
      imageExtent: slideExtent(info),
      projection,
    }),
  });
}

// -- magnification ------------------------------------------------------------
// Microscope-style magnification, using the usual scanner convention that 40× means about
// 0.25 µm per pixel, i.e. magnification = 10 / (µm per screen pixel). The view resolution is
// level-0 pixels per screen pixel, so µm per screen pixel = mpp × resolution.

export const MAGNIFICATIONS = [1, 2, 5, 10, 20, 40];

export function magnificationAt(resolution: number, mpp: number): number {
  return 10 / (mpp * resolution);
}

export function resolutionFor(magnification: number, mpp: number): number {
  return 10 / (mpp * magnification);
}

export function createView(info: SlideInfo, projection: Projection): View {
  const coarsest = Math.max(...info.levels.map((l) => l.downsample));
  return new View({
    projection,
    extent: slideExtent(info),
    constrainOnlyCenter: true,
    showFullExtent: true,
    // allow zooming out a bit past the coarsest level and in to 4x "digital" zoom
    maxResolution: coarsest * 4,
    minResolution: 0.25,
    zoomFactor: 2,
  });
}
