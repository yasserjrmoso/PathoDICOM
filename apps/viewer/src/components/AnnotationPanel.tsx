import type Feature from "ol/Feature";
import type Geometry from "ol/geom/Geometry";
import type VectorSource from "ol/source/Vector";
import { useEffect, useState } from "react";
import { api } from "../api";
import { annotationProps, downloadGeoJSON, importGeoJSON, measure } from "../viewer/annotations";
import { DRAW_TOOLS } from "../viewer/drawTools";

/** Re-render whenever the annotation source changes. */
function useFeatures(source: VectorSource): Feature<Geometry>[] {
  const [features, setFeatures] = useState(() => source.getFeatures());
  useEffect(() => {
    const update = () => setFeatures([...source.getFeatures()]);
    update();
    source.on("change", update);
    source.on("changefeature", update);
    return () => {
      source.un("change", update);
      source.un("changefeature", update);
    };
  }, [source]);
  return features;
}

interface Props {
  slideId: string;
  source: VectorSource;
  mpp: number | null;
  selectedId: string | null;
  onSelect(id: string): void;
  onFocus(id: string): void;
}

// shapes with an area can be explained; points and lines have no region to look at
const EXPLAINABLE = new Set(["rectangle", "polygon", "freehand"]);

/** Bounding box of the annotation in level-0 pixels (the map's y axis points up, see annotations.ts). */
function regionOf(feature: Feature<Geometry>) {
  const [minX, minY, maxX, maxY] = feature.getGeometry()!.getExtent();
  return {
    x: Math.max(0, Math.round(minX)),
    y: Math.max(0, Math.round(-maxY)),
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY)),
  };
}

// one answer at a time, tagged with the annotation it belongs to
interface Explanation {
  id: string;
  loading?: boolean;
  text?: string;
  model?: string;
  error?: string;
}

// kinds come from saved data, so look them up safely (unknown kinds get "?")
const KIND_ICON: Record<string, string> = Object.fromEntries(
  Object.entries(DRAW_TOOLS).map(([kind, tool]) => [kind, tool.icon]),
);

export function AnnotationPanel({ slideId, source, mpp, selectedId, onSelect, onFocus }: Props) {
  const features = useFeatures(source);
  const [explanation, setExplanation] = useState<Explanation | null>(null);

  const explain = async (feature: Feature<Geometry>) => {
    const id = String(feature.getId());
    setExplanation({ id, loading: true });
    try {
      const { text, model } = await api.explainRegion(slideId, regionOf(feature));
      setExplanation({ id, text, model });
    } catch (err) {
      setExplanation({ id, error: (err as Error).message });
    }
  };
  // Import: read the chosen file, clean it and add its annotations (autosaved, can be undone)
  const importFile = async (file: File) => {
    try {
      const imported = importGeoJSON(JSON.parse(await file.text()));
      source.addFeatures(imported);
      window.alert(`Imported ${imported.length} annotation(s) from ${file.name}.`);
    } catch (err) {
      window.alert(`Could not import ${file.name}: ${(err as Error).message}`);
    }
  };

  const sorted = [...features].sort((a, b) =>
    String(annotationProps(a).createdAt).localeCompare(String(annotationProps(b).createdAt)),
  );

  return (
    <section className="panel annotations">
      <h2>
        Annotations <span className="count">{features.length}</span>
      </h2>
      <div className="annotation-actions">
        {/* Export: download all annotations of this slide as a GeoJSON file */}
        <button
          disabled={features.length === 0}
          onClick={() => downloadGeoJSON(source, `${slideId}.geojson`)}
          title="Download the annotations as GeoJSON (e.g. for QuPath)"
        >
          Export
        </button>
        {/* Import: the label wraps a hidden file input, so clicking the label opens the file picker */}
        <label className="button" title="Add annotations from a GeoJSON file">
          Import
          <input
            type="file"
            accept=".geojson,.json,application/geo+json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importFile(file);
              e.target.value = ""; // so the same file can be chosen again
            }}
          />
        </label>
      </div>
      {features.length === 0 && (
        <p className="muted">Pick a drawing tool above the slide to add annotations.</p>
      )}
      <ul>
        {sorted.map((feature, index) => {
          const id = String(feature.getId());
          const props = annotationProps(feature);
          const isSelected = id === selectedId;
          return (
            <li key={id} className={isSelected ? "annotation selected" : "annotation"}>
              <button
                className="annotation-main"
                onClick={() => {
                  onSelect(id);
                  onFocus(id);
                }}
                title="Zoom to annotation"
              >
                <span className="kind" aria-hidden>
                  {KIND_ICON[props.kind] ?? "?"}
                </span>
                <span className="name">{props.label || `${props.kind ?? "annotation"} ${index + 1}`}</span>
                <span className="measure">{measure(feature.getGeometry(), mpp)}</span>
              </button>
              {isSelected && (
                <div className="annotation-edit">
                  <input
                    aria-label="Label"
                    placeholder="Label (e.g. tumor, mitosis)"
                    value={props.label ?? ""}
                    onChange={(e) => {
                      feature.setProperties({
                        label: e.target.value,
                        updatedAt: new Date().toISOString(),
                      });
                    }}
                  />
                  {EXPLAINABLE.has(props.kind) && (
                    <button
                      onClick={() => explain(feature)}
                      disabled={explanation?.loading}
                      title="Describe this region with the local vision model"
                    >
                      Explain
                    </button>
                  )}
                  <button className="danger" onClick={() => source.removeFeature(feature)}>
                    Delete
                  </button>
                </div>
              )}
              {isSelected && explanation?.id === id && (
                <div className="explanation">
                  {explanation.loading && (
                    <p className="muted">Asking the local model… (about 1–2 minutes on a CPU)</p>
                  )}
                  {explanation.error && <p className="error">{explanation.error}</p>}
                  {explanation.text && (
                    <>
                      <p>{explanation.text}</p>
                      <p className="muted">
                        {explanation.model} · AI-generated description, not a diagnosis
                      </p>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
