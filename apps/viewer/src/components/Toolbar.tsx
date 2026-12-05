import { useEffect, useState } from "react";
import { DRAW_TOOLS, type AnnotationKind } from "../viewer/drawTools";
import type { ToolMode } from "./SlideViewer";

export const TOOLS: { mode: ToolMode; label: string; icon: string; key: string }[] = [
  { mode: "pan", label: "Pan", icon: "✋", key: "v" },
  { mode: "select", label: "Select / edit", icon: "⬚", key: "s" },
  // one button per drawing tool, in the order of DRAW_TOOLS
  ...(Object.keys(DRAW_TOOLS) as AnnotationKind[]).map((kind) => ({ mode: kind, ...DRAW_TOOLS[kind] })),
];

interface Props {
  mode: ToolMode;
  onModeChange(mode: ToolMode): void;
  icc: boolean; // ICC: is colour correction on?
  onIccChange(icc: boolean): void; // ICC: called when the button is clicked
  detecting: boolean; // Tissue: is detection running?
  onDetectTissue(): void; // Tissue: called when the button is clicked
  canUndo: boolean; // Undo: is there a change to undo?
  onUndo(): void; // Undo: called when the button is clicked
  saveStatus: "idle" | "saving" | "saved" | "error";
}

const STATUS_TEXT = {
  idle: "",
  saving: "Saving…",
  saved: "All changes saved",
  error: "Save failed — retrying on next change",
};

/** Two groups: what the mouse does on the slide, and actions on the whole slide. */
export function Toolbar({
  mode,
  onModeChange,
  icc,
  onIccChange,
  detecting,
  onDetectTissue,
  canUndo,
  onUndo,
  saveStatus,
}: Props) {
  return (
    <div className="toolbar">
      <div className="tool-group" role="toolbar" aria-label="Annotation tools">
        {TOOLS.map((tool) => (
          <ToolButton
            key={tool.mode}
            icon={tool.icon}
            label={tool.label}
            title={`${tool.label} (${tool.key.toUpperCase()})`}
            active={tool.mode === mode}
            onClick={() => onModeChange(tool.mode)}
          />
        ))}
        {/* Undo: takes back the last annotation change (drawing, editing, deleting, importing) */}
        <ToolButton icon="↶" label="Undo" title="Undo the last annotation change (Ctrl+Z)" disabled={!canUndo} onClick={onUndo} />
      </div>

      <div className="tool-group" role="toolbar" aria-label="Slide actions">
        {/* ICC: on/off button for colour correction (highlighted when on) */}
        <ToolButton
          icon="◐"
          label="ICC colour"
          title="Colour correction with the slide's ICC profile (C)"
          active={icc}
          onClick={() => onIccChange(!icc)}
        />
        {/* Tissue: "Detect tissue" button, disabled while detection runs */}
        <ToolButton
          icon="⬡"
          label={detecting ? "Detecting…" : "Detect tissue"}
          title="Outline the tissue automatically (Otsu threshold); replaces the previous result"
          disabled={detecting}
          onClick={onDetectTissue} 
        />
        <CopyLinkButton />
      </div>

      <span className={`save-status ${saveStatus}`} role="status">
        {STATUS_TEXT[saveStatus]}
      </span>
    </div>
  );
}

interface ToolButtonProps {
  icon: string;
  label: string;
  title: string;
  /** on/off buttons (tools, toggles); leave out for one-off actions */
  active?: boolean;
  disabled?: boolean;
  onClick(): void;
}

function ToolButton({ icon, label, title, active, disabled, onClick }: ToolButtonProps) {
  return (
    <button
      className={active ? "tool active" : "tool"}
      onClick={onClick}
      title={title}
      aria-pressed={active}
      disabled={disabled}
    >
      <span className="tool-icon" aria-hidden>
        {icon}
      </span>
      <span className="tool-label">{label}</span>
    </button>
  );
}

/** Copies the address bar, which always holds the current slide and view (see viewer/link.ts). */
function CopyLinkButton() {
  const [copied, setCopied] = useState(false);

  // show "Link copied" for a moment; the cleanup stops the timer if the button goes away
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <ToolButton
      icon="🔗"
      label={copied ? "Link copied" : "Copy link"}
      title="Copy a link to exactly this view"
      onClick={() => navigator.clipboard.writeText(window.location.href).then(() => setCopied(true))}
    />
  );
}
