import Map from "ol/Map";
import View from "ol/View";
import type { Coordinate } from "ol/coordinate";
import {
  FullScreen,
  MousePosition,
  OverviewMap,
  ScaleLine,
  ZoomSlider,
  ZoomToExtent,
  defaults as defaultControls,
} from "ol/control";
import type Feature from "ol/Feature";
import type Geometry from "ol/geom/Geometry";
import Draw, { createBox } from "ol/interaction/Draw";
import Modify from "ol/interaction/Modify";
import Select from "ol/interaction/Select";
import type TileLayer from "ol/layer/Tile";
import VectorLayer from "ol/layer/Vector";
import type TileImage from "ol/source/TileImage";
import type VectorSource from "ol/source/Vector";
import "ol/ol.css";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { SlideInfo } from "../api";
import { MagnificationBar } from "./MagnificationBar";
import { readHash, writeHash, type LinkedView } from "../viewer/link";
import { annotationStyle, initAnnotation, selectedStyle, type AnnotationKind } from "../viewer/annotations";
import {
  createProjection,
  createSlideLayer,
  createThumbnailLayer,
  createView,
  setColourCorrection,
  slideExtent,
} from "../viewer/slideSource";

export type ToolMode = "pan" | "select" | AnnotationKind;

export interface SlideViewerHandle {
  fitSlide(): void;
  fitFeature(id: string): void;
}

interface Props {
  info: SlideInfo;
  annotations: VectorSource;
  mode: ToolMode;
  /** show tiles colour-corrected with the slide's ICC profile */
  icc: boolean;
  selectedId: string | null;
  onSelect(id: string | null): void;
  ref?: Ref<SlideViewerHandle>;
}

const DRAW_TYPES = {
  point: "Point",
  line: "LineString",
  polygon: "Polygon",
  rectangle: "Circle", // a "circle" drawn with createBox() is an axis-aligned rectangle
} as const;

/** Size of the overview map in CSS pixels; keep in sync with styles.css. */
const OVERVIEW_SIZE = [200, 160] as const;

export function SlideViewer({ info, annotations, mode, icc, selectedId, onSelect, ref }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  const vectorLayerRef = useRef<VectorLayer | null>(null);
  const slideLayerRef = useRef<TileLayer<TileImage> | null>(null);
  const selectedRef = useRef<string | null>(selectedId);
  const onSelectRef = useRef(onSelect);
  // the view and its current resolution, for the magnification bar
  const [zoom, setZoom] = useState<{ view: View; resolution: number } | null>(null);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  // -- map lifecycle: one map per slide ---------------------------------------
  useEffect(() => {
    const projection = createProjection(info);
    const vectorLayer = new VectorLayer({
      source: annotations,
      style: (feature) =>
        (feature.getId() === selectedRef.current ? selectedStyle : annotationStyle)(
          feature as Feature<Geometry>,
        ),
      updateWhileInteracting: true,
    });

    // The overview always shows the whole slide. With a single resolution at which the
    // slide fits, and the slide as the view extent, OpenLayers can neither zoom nor pan it
    // along with the main view (its default behaviour).
    const overviewResolution = Math.max(
      info.width / OVERVIEW_SIZE[0],
      info.height / OVERVIEW_SIZE[1],
    );
    const overviewView = new View({
      projection,
      center: [info.width / 2, -info.height / 2],
      resolution: overviewResolution,
      resolutions: [overviewResolution],
      extent: slideExtent(info),
      smoothExtentConstraint: false,
    });
    const slideLayer = createSlideLayer(info, projection);
    const map = new Map({
      target: containerRef.current!,
      layers: [slideLayer, vectorLayer],
      view: createView(info, projection),
      controls: defaultControls({ attribution: false }).extend([
        new ZoomSlider(),
        new ZoomToExtent({ extent: slideExtent(info), label: "⤢", tipLabel: "Fit slide" }),
        new FullScreen(),
        new ScaleLine({ units: "metric", bar: true, steps: 2, minWidth: 100 }),
        new MousePosition({
          className: "mouse-position",
          placeholder: "",
          coordinateFormat: (c?: Coordinate) =>
            c ? `x ${Math.round(c[0])}  y ${Math.round(-c[1])} px` : "",
        }),
        new OverviewMap({
          layers: [createThumbnailLayer(info, projection)],
          view: overviewView,
          collapsed: false,
          collapsible: true,
          tipLabel: "Overview",
        }),
      ]),
    });
    const view = map.getView();
    const onResolution = () => setZoom({ view, resolution: view.getResolution() ?? 1 });
    view.on("change:resolution", onResolution);
    // open at the view in the link, if it is for this slide; otherwise show the whole slide
    const showLinkedView = (linked: LinkedView) => {
      view.setCenter([linked.x, -linked.y]); // links use y down, the map y up
      view.setResolution(linked.res);
    };
    const linked = readHash();
    if (linked.slide === info.id && linked.view) showLinkedView(linked.view);
    else view.fit(slideExtent(info), { padding: [24, 24, 24, 24] }); // also sets the first zoom

    // keep the address bar up to date, so copying it shares the current view
    const onMoveEnd = () => {
      const center = view.getCenter();
      const res = view.getResolution();
      if (center && res) writeHash(info.id, { x: center[0], y: -center[1], res });
    };
    map.on("moveend", onMoveEnd);
    // a link for this slide pasted into the address bar: jump there (other slides: see App)
    const onHashChange = () => {
      const { slide, view: target } = readHash();
      if (slide === info.id && target) showLinkedView(target);
    };
    window.addEventListener("hashchange", onHashChange);

    mapRef.current = map;
    vectorLayerRef.current = vectorLayer;
    slideLayerRef.current = slideLayer;
    return () => {
      view.un("change:resolution", onResolution);
      map.un("moveend", onMoveEnd);
      window.removeEventListener("hashchange", onHashChange);
      map.setTarget(undefined);
      map.dispose();
      mapRef.current = null;
      vectorLayerRef.current = null;
      slideLayerRef.current = null;
    };
  }, [info, annotations]);

  // -- tile URLs: raw or colour-corrected; also runs right after a new map is made --
  useEffect(() => {
    if (slideLayerRef.current) setColourCorrection(slideLayerRef.current, info, icc);
  }, [info, annotations, icc]);

  // -- re-style when the selection changes ------------------------------------
  useEffect(() => {
    selectedRef.current = selectedId;
    vectorLayerRef.current?.changed();
  }, [selectedId]);

  // -- interactions for the active tool --------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    const layer = vectorLayerRef.current;
    if (!map || !layer) return;
    const added: (Draw | Select | Modify)[] = [];

    if (mode === "select") {
      const select = new Select({ layers: [layer], style: null, hitTolerance: 6 });
      select.on("select", (event) => {
        const feature = event.selected[0];
        onSelectRef.current(feature ? String(feature.getId()) : null);
      });
      const modify = new Modify({ source: annotations, pixelTolerance: 8 });
      modify.on("modifyend", (event) => {
        const now = new Date().toISOString();
        event.features.forEach((f) => f.set("updatedAt", now));
      });
      added.push(select, modify);
    } else if (mode !== "pan") {
      const draw = new Draw({
        source: annotations,
        type: DRAW_TYPES[mode],
        geometryFunction: mode === "rectangle" ? createBox() : undefined,
        stopClick: true,
      });
      draw.on("drawend", (event) => {
        initAnnotation(event.feature as Feature<Geometry>, mode);
        onSelectRef.current(String(event.feature.getId()));
      });
      added.push(draw);
    }

    added.forEach((interaction) => map.addInteraction(interaction));
    return () => added.forEach((interaction) => map.removeInteraction(interaction));
  }, [mode, info, annotations]);

  useImperativeHandle(
    ref,
    () => ({
      fitSlide() {
        mapRef.current?.getView().fit(slideExtent(info), { padding: [24, 24, 24, 24], duration: 300 });
      },
      fitFeature(id: string) {
        const geometry = annotations.getFeatureById(id)?.getGeometry();
        if (!geometry || !mapRef.current) return;
        const view = mapRef.current.getView();
        view.fit(geometry.getExtent(), {
          padding: [80, 80, 80, 80],
          maxZoom: view.getZoomForResolution(1) ?? undefined,
          duration: 300,
        });
      },
    }),
    [info, annotations],
  );

  return (
    <div className="slide-viewer-wrap">
      <div ref={containerRef} className={`slide-viewer mode-${mode}`} />
      {info.mpp && zoom && (
        <MagnificationBar view={zoom.view} resolution={zoom.resolution} mpp={info.mpp} />
      )}
    </div>
  );
}
