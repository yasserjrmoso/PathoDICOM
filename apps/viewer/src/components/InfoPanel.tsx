import { api, type SlideInfo } from "../api";

function formatBytes(bytes?: number): string {
  if (!bytes) return "";
  return bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e3).toFixed(0)} kB`;
}

export function InfoPanel({ info }: { info: SlideInfo }) {
  const { scanner, icc_profile: icc } = info;
  return (
    <section className="panel">
      <h2>Slide</h2>
      <dl className="info">
        <dt>Size</dt>
        <dd>
          {info.width.toLocaleString()} × {info.height.toLocaleString()} px
        </dd>
        <dt>Resolution</dt>
        <dd>{info.mpp ? `${info.mpp.toFixed(3)} µm/px` : "unknown"}</dd>
        <dt>Levels</dt>
        <dd>
          {info.levels.length} ({info.levels.map((l) => `${Math.round(l.downsample)}×`).join(", ")})
        </dd>
        <dt>Scanner</dt>
        <dd>{[scanner.manufacturer, scanner.model].filter(Boolean).join(" · ") || "unknown"}</dd>
        {/* ICC: profile name and size, or "none" if the slide cannot be corrected */}
        <dt>ICC profile</dt>
        <dd>
          {icc.present
            ? `${icc.description || "embedded"} (${formatBytes(icc.bytes)})`
            : "none"}
        </dd>
      </dl>
      {/* photos the scanner took of the glass slide; shown only if the slide has them */}
      {info.has_label && (
        <figure className="associated">
          <img src={api.associatedImageUrl(info.id, "label")} alt="Slide label" loading="lazy" />
          <figcaption>Label</figcaption>
        </figure>
      )}
      {info.has_overview && (
        <figure className="associated">
          <img src={api.associatedImageUrl(info.id, "overview")} alt="Whole glass slide" loading="lazy" />
          <figcaption>Overview</figcaption>
        </figure>
      )}
    </section>
  );
}
