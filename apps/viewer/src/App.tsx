import { useCallback, useEffect, useRef, useState } from "react";
import { api, type SlideInfo, type SlideSummary } from "./api";
import { AnnotationPanel } from "./components/AnnotationPanel";
import { InfoPanel } from "./components/InfoPanel";
import { SlideList } from "./components/SlideList";
import { SlideViewer, type SlideViewerHandle, type ToolMode } from "./components/SlideViewer";
import { TOOLS, Toolbar } from "./components/Toolbar";
import { useAnnotationSync } from "./useAnnotationSync";

/** The open slide is kept in the URL (#slide=<id>) so views can be shared and reloaded. */
function slideFromHash(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get("slide");
}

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
  // on by default: true colours; switch off to compare with the raw scanner colours
  const [icc, setIcc] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const viewerRef = useRef<SlideViewerHandle>(null);
  const { source, status, loadError } = useAnnotationSync(slideId);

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
    window.history.replaceState(null, "", `#slide=${encodeURIComponent(slideId)}`);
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
      if (target.closest("input, textarea, select") || event.ctrlKey || event.metaKey) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        deleteSelected();
      } else if (event.key === "Escape") {
        setMode("pan");
        setSelectedId(null);
      } else if (event.key.toLowerCase() === "c") {
        setIcc((on) => !on);
      } else {
        const tool = TOOLS.find((t) => t.key === event.key.toLowerCase());
        if (tool) setMode(tool.mode);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteSelected]);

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
          icc={icc}
          onIccChange={setIcc}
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
            icc={icc}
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
