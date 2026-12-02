import type Feature from "ol/Feature";
import type Geometry from "ol/geom/Geometry";
import type VectorSource from "ol/source/Vector";
import { useEffect, useState } from "react";
import { annotationProps, measure } from "../viewer/annotations";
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
  source: VectorSource;
  mpp: number | null;
  selectedId: string | null;
  onSelect(id: string): void;
  onFocus(id: string): void;
}

// kinds come from saved data, so look them up safely (unknown kinds get "?")
const KIND_ICON: Record<string, string> = Object.fromEntries(
  Object.entries(DRAW_TOOLS).map(([kind, tool]) => [kind, tool.icon]),
);

export function AnnotationPanel({ source, mpp, selectedId, onSelect, onFocus }: Props) {
  const features = useFeatures(source);
  const sorted = [...features].sort((a, b) =>
    String(annotationProps(a).createdAt).localeCompare(String(annotationProps(b).createdAt)),
  );

  return (
    <section className="panel annotations">
      <h2>
        Annotations <span className="count">{features.length}</span>
      </h2>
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
                  <button className="danger" onClick={() => source.removeFeature(feature)}>
                    Delete
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
