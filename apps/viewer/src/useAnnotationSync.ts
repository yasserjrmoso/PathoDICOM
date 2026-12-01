import VectorSource from "ol/source/Vector";
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { fromGeoJSON, toGeoJSON } from "./viewer/annotations";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

const SAVE_DELAY_MS = 800;

/**
 * One annotation source per slide: loads it from the server and saves it back
 * (debounced) whenever a feature is added, removed or edited.
 */
export function useAnnotationSync(slideId: string | null) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh source for each slide
  const source = useMemo(() => new VectorSource(), [slideId]);
  // state is tagged with the source it belongs to, so a new slide starts clean
  // without resetting state inside the effect
  const [state, setState] = useState<{
    source: VectorSource;
    status: SaveStatus;
    loadError: string | null;
  } | null>(null);

  useEffect(() => {
    if (!slideId) return;
    let loaded = false;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (patch: { status?: SaveStatus; loadError?: string }) =>
      setState((prev) => ({
        source,
        status: "idle",
        loadError: null,
        ...(prev?.source === source ? prev : {}),
        ...patch,
      }));

    const save = async () => {
      timer = undefined;
      update({ status: "saving" });
      try {
        await api.saveAnnotations(slideId, toGeoJSON(source));
        if (!cancelled) update({ status: "saved" });
      } catch {
        if (!cancelled) update({ status: "error" });
      }
    };
    const scheduleSave = () => {
      if (!loaded) return; // ignore the features added while loading
      clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY_MS);
    };

    api
      .getAnnotations(slideId)
      .then((collection) => {
        if (cancelled) return;
        source.addFeatures(fromGeoJSON(collection));
        loaded = true;
      })
      .catch((err: Error) => !cancelled && update({ loadError: err.message }));

    source.on("addfeature", scheduleSave);
    source.on("removefeature", scheduleSave);
    source.on("changefeature", scheduleSave);
    return () => {
      cancelled = true;
      source.un("addfeature", scheduleSave);
      source.un("removefeature", scheduleSave);
      source.un("changefeature", scheduleSave);
      if (timer) {
        // switching slides with unsaved edits: save them right away
        clearTimeout(timer);
        void api.saveAnnotations(slideId, toGeoJSON(source)).catch(() => undefined);
      }
    };
  }, [slideId, source]);

  const current = state?.source === source ? state : null;
  return { source, status: current?.status ?? "idle", loadError: current?.loadError ?? null };
}
