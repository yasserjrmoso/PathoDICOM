import { useCallback, useEffect, useRef, useState } from "react";
import { api, type SlideInfo, type SlideSummary } from "./api";
import { AnnotationPanel } from "./components/AnnotationPanel";
import { InfoPanel } from "./components/InfoPanel";
import { SlideList } from "./components/SlideList";
import { SlideViewer, type SlideViewerHandle, type ToolMode } from "./components/SlideViewer";
import { TOOLS, Toolbar } from "./components/Toolbar";
import { useAnnotationSync } from "./useAnnotationSync";
import { fromGeoJSON } from "./viewer/annotations";
import { readHash, writeHash } from "./viewer/link";

// Tissue: same name as on the server; marks annotations made by the detector
const TISSUE_SOURCE = "tissue-detector-otsu";

/** The open slide (and view, see viewer/link.ts) is kept in the URL so it can be shared. */
const slideFromHash = () => readHash().slide;

interface Props {
  username: string;
  onLogout(): void;
}

export default function App({ username, onLogout }: Props) {
  const [slides, setSlides] = useState<SlideSummary[] | null>(null);
  const [slidesError, setSlidesError] = useState<string | null>(null);
  const [slideId, setSlideId] = useState<string | null>(slideFromHash);
  // metadata is tagged with its slide id; anything for another slide is ignored
  const [loaded, setLoaded] = useState<{ id: string; info?: SlideInfo; error?: string } | null>(
    null,
  );
  const info = loaded?.id === slideId ? (loaded.info ?? null) : null;
  const infoError = loaded?.id === slideId ? (loaded.error ?? null) : null;
  const [mode, setMode] = useState<ToolMode>("pan");
  // ICC: on by default: true colours; switch off to compare with the raw scanner colours
  const [icc, setIcc] = useState(true);
  const [detecting, setDetecting] = useState(false); // Tissue: true while the server is working
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const viewerRef = useRef<SlideViewerHandle>(null);
  const { source, status, loadError, canUndo, undo } = useAnnotationSync(slideId);

  // Undo: the selected annotation may not exist any more afterwards, so clear the selection
  const undoLastChange = useCallback(() => {
    undo();
    setSelectedId(null);
  }, [undo]);

  // slide list; open the first slide if none is in the URL
  useEffect(() => {
    api
      .listSlides()
      .then((list) => {
        setSlides(list);
        setSlideId((current) => current ?? list[0]?.id ?? null);
      })
      .catch((err: Error) => setSlidesError(err.message));
  }, []);

  // slide metadata
  useEffect(() => {
    if (!slideId) return;
    let cancelled = false;
    // keep x/y/res when the link already points at this slide (opening a shared link)
    if (slideFromHash() !== slideId) writeHash(slideId);
    api
      .getSlide(slideId)
      .then((data) => !cancelled && setLoaded({ id: slideId, info: data }))
      .catch((err: Error) => !cancelled && setLoaded({ id: slideId, error: err.message }));
    return () => {
      cancelled = true;
    };
  }, [slideId]);

  const openSlide = useCallback((id: string | null) => {
    setSlideId(id);
    setSelectedId(null);
  }, []);

  useEffect(() => {
    const onHashChange = () => openSlide(slideFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [openSlide]);

  const deleteSelected = useCallback(() => {
    const feature = selectedId ? source.getFeatureById(selectedId) : null;
    if (feature) source.removeFeature(feature);
    setSelectedId(null);
  }, [selectedId, source]);

  // keyboard shortcuts (ignored while typing in an input)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select")) return;
      // Undo: Ctrl+Z (Cmd+Z on a Mac); inside a text field it still undoes the typing instead
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
        event.preventDefault();
        undoLastChange();
        return;
      }
      if (event.ctrlKey || event.metaKey) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        deleteSelected();
      } else if (event.key === "Escape") {
        setMode("pan");
        setSelectedId(null);
      } else if (event.key.toLowerCase() === "c") {
        setIcc((on) => !on); // ICC: "C" key toggles colour correction
      } else {
        const tool = TOOLS.find((t) => t.key === event.key.toLowerCase());
        if (tool) setMode(tool.mode);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteSelected, undoLastChange]);

  // Tissue: runs when the "Detect tissue" button is clicked
  const detectTissue = useCallback(async () => {
    if (!slideId) return;
    setDetecting(true); // Tissue: button shows "Detecting…" and is disabled
    try {
      const collection = await api.detectTissue(slideId); // Tissue: ask the server for the regions
      // replace the previous run instead of stacking duplicates; human annotations stay
      for (const feature of source.getFeatures()) {
        if (feature.get("source") === TISSUE_SOURCE) source.removeFeature(feature);
      }
      source.addFeatures(fromGeoJSON(collection)); // autosaved like any other change
    } catch (err) {
      window.alert(`Tissue detection failed: ${(err as Error).message}`);
    } finally {
      setDetecting(false); // Tissue: button is usable again (success or error)
    }
  }, [slideId, source]);

  const focusFeature = useCallback((id: string) => viewerRef.current?.fitFeature(id), []);

  return (
    <div className="app">
      <header className="app-header">
        <h1>
          <img src="/favicon.svg" alt="" /> PathoDICOM
        </h1>
        <span className="disclaimer">For research and teaching use only — not for diagnostic use</span>
        <span className="user">
          {username}
          <button type="button" onClick={onLogout}>
            Log out
          </button>
        </span>
      </header>

      <SlideList slides={slides} error={slidesError} selectedId={slideId} onSelect={openSlide} />

      <main className="viewer-area">
        <Toolbar
          mode={mode}
          onModeChange={setMode}
          icc={icc} // ICC: toolbar button shows and changes the state
          onIccChange={setIcc}
          detecting={detecting} // Tissue: toolbar button and its click handler
          onDetectTissue={detectTissue}
          canUndo={canUndo} // Undo: button is disabled when there is nothing to undo
          onUndo={undoLastChange}
          saveStatus={status}
        />
        {infoError && <p className="error overlay">Could not open slide: {infoError}</p>}
        {!info && !infoError && slideId && <p className="muted overlay">Opening slide…</p>}
        {info && info.id === slideId && (
          <SlideViewer
            ref={viewerRef}
            info={info}
            annotations={source}
            mode={mode}
            icc={icc} // ICC: viewer picks corrected or raw tiles
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        )}
      </main>

      <aside className="side-panel">
        {info && <InfoPanel info={info} />}
        {loadError && <p className="error">Could not load annotations: {loadError}</p>}
        {info && (
          <AnnotationPanel
            slideId={info.id}
            source={source}
            mpp={info.mpp}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onFocus={focusFeature}
          />
        )}
      </aside>
    </div>
  );
}
