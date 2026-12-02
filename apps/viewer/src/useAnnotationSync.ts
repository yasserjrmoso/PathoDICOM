import VectorSource from "ol/source/Vector";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type AnnotationCollection } from "./api";
import { fromGeoJSON, toGeoJSON } from "./viewer/annotations";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

const SAVE_DELAY_MS = 800;
// Undo: changes closer together than this become one undo step, so dragging a vertex or
// typing a label is undone in one go instead of one pixel or one letter at a time.
const UNDO_GROUP_MS = 500;
const MAX_UNDO_STEPS = 50;

/**
 * One annotation source per slide: loads it from the server and saves it back
 * (debounced) whenever a feature is added, removed or edited.
 *
 * Undo keeps copies (GeoJSON snapshots) of the annotations as they were before each change.
 * Undoing puts the last copy back; that change is then autosaved like any other.
 * The history is per slide and lives only in this browser tab (no redo, kept simple).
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
    undoSteps: number;
  } | null>(null);
  // Undo: set by the effect below, which owns the history for the current slide
  const undoRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!slideId) return;
    let loaded = false;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (patch: { status?: SaveStatus; loadError?: string; undoSteps?: number }) =>
      setState((prev) => ({
        source,
        status: "idle",
        loadError: null,
        undoSteps: 0,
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

    // -- undo -----------------------------------------------------------------
    const history: AnnotationCollection[] = []; // Undo: earlier states, newest last
    let current: AnnotationCollection = { type: "FeatureCollection", features: [] }; // state now
    let stepTimer: ReturnType<typeof setTimeout> | undefined; // Undo: set while a step is open
    let restoring = false; // Undo: true while undo itself changes the source

    const recordChange = () => {
      if (!loaded || restoring) return;
      if (stepTimer === undefined) {
        // Undo: first change of a new step: remember the state from before it
        history.push(current);
        if (history.length > MAX_UNDO_STEPS) history.shift(); // forget the oldest step
        update({ undoSteps: history.length });
      }
      // Undo: the step ends once no change has happened for UNDO_GROUP_MS
      clearTimeout(stepTimer);
      stepTimer = setTimeout(() => {
        stepTimer = undefined;
        current = toGeoJSON(source);
      }, UNDO_GROUP_MS);
    };

    undoRef.current = () => {
      const previous = history.pop();
      if (!previous) return; // nothing to undo
      clearTimeout(stepTimer); // Undo: an open step is simply dropped
      stepTimer = undefined;
      restoring = true;
      source.clear(); // Undo: replace all annotations with the saved copy
      source.addFeatures(fromGeoJSON(previous));
      restoring = false;
      current = previous;
      update({ undoSteps: history.length });
      scheduleSave(); // clear() fires no removefeature event, so start the save here
    };

    api
      .getAnnotations(slideId)
      .then((collection) => {
        if (cancelled) return;
        source.addFeatures(fromGeoJSON(collection));
        current = toGeoJSON(source); // Undo: the loaded state is the starting point
        loaded = true;
      })
      .catch((err: Error) => !cancelled && update({ loadError: err.message }));

    const onChange = () => {
      recordChange();
      scheduleSave();
    };
    source.on("addfeature", onChange);
    source.on("removefeature", onChange);
    source.on("changefeature", onChange);
    return () => {
      cancelled = true;
      clearTimeout(stepTimer);
      undoRef.current = () => undefined; // Undo: the history belongs to this slide only
      source.un("addfeature", onChange);
      source.un("removefeature", onChange);
      source.un("changefeature", onChange);
      if (timer) {
        // switching slides with unsaved edits: save them right away
        clearTimeout(timer);
        void api.saveAnnotations(slideId, toGeoJSON(source)).catch(() => undefined);
      }
    };
  }, [slideId, source]);

  // the same function on every render, so it can be used in effect dependencies
  const undo = useCallback(() => undoRef.current(), []);

  const current = state?.source === source ? state : null;
  return {
    source,
    status: current?.status ?? "idle",
    loadError: current?.loadError ?? null,
    canUndo: (current?.undoSteps ?? 0) > 0,
    undo,
  };
}
