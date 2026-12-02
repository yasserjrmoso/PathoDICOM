import { useState } from "react";
import type { ToolMode } from "./SlideViewer";

export const TOOLS: { mode: ToolMode; label: string; icon: string; key: string }[] = [
  { mode: "pan", label: "Pan", icon: "✋", key: "v" },
  { mode: "select", label: "Select / edit", icon: "⬚", key: "s" },
  { mode: "point", label: "Point", icon: "•", key: "p" },
  { mode: "line", label: "Line / ruler", icon: "╱", key: "l" },
  { mode: "rectangle", label: "Rectangle", icon: "▭", key: "r" },
  { mode: "polygon", label: "Polygon", icon: "⬠", key: "g" },
];

interface Props {
  mode: ToolMode;
  onModeChange(mode: ToolMode): void;
  icc: boolean;
  onIccChange(icc: boolean): void;
  detecting: boolean;
  onDetectTissue(): void;
  saveStatus: "idle" | "saving" | "saved" | "error";
}

const STATUS_TEXT = {
  idle: "",
  saving: "Saving…",
  saved: "All changes saved",
  error: "Save failed — retrying on next change",
};

export function Toolbar({ mode, onModeChange, icc, onIccChange, detecting, onDetectTissue, saveStatus }: Props) {
  return (
    <div className="toolbar" role="toolbar" aria-label="Annotation tools">
      {TOOLS.map((tool) => (
        <button
          key={tool.mode}
          className={tool.mode === mode ? "tool active" : "tool"}
          onClick={() => onModeChange(tool.mode)}
          title={`${tool.label} (${tool.key.toUpperCase()})`}
          aria-pressed={tool.mode === mode}
        >
          <span className="tool-icon" aria-hidden>
            {tool.icon}
          </span>
          <span className="tool-label">{tool.label}</span>
        </button>
      ))}
      <button
        className={icc ? "tool active" : "tool"}
        onClick={() => onIccChange(!icc)}
        title="Colour correction with the slide's ICC profile (C)"
        aria-pressed={icc}
      >
        <span className="tool-icon" aria-hidden>
          ◐
        </span>
        <span className="tool-label">ICC colour</span>
      </button>
      <button
        className="tool"
        onClick={onDetectTissue}
        disabled={detecting}
        title="Outline the tissue automatically (Otsu threshold); replaces the previous result"
      >
        <span className="tool-icon" aria-hidden>
          ⬡
        </span>
        <span className="tool-label">{detecting ? "Detecting…" : "Detect tissue"}</span>
      </button>
      <CopyLinkButton />
      <span className={`save-status ${saveStatus}`} role="status">
        {STATUS_TEXT[saveStatus]}
      </span>
    </div>
  );
}

/** Copies the address bar, which always holds the current slide and view (see viewer/link.ts). */
function CopyLinkButton() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button className="tool" onClick={copy} title="Copy a link to exactly this view">
      <span className="tool-icon" aria-hidden>
        🔗
      </span>
      <span className="tool-label">{copied ? "Link copied" : "Copy link"}</span>
    </button>
  );
}
