import { api, type SlideSummary } from "../api";

interface Props {
  slides: SlideSummary[] | null;
  error: string | null;
  selectedId: string | null;
  onSelect(id: string): void;
}

export function SlideList({ slides, error, selectedId, onSelect }: Props) {
  return (
    <nav className="slide-list" aria-label="Slides">
      <h2>Slides</h2>
      {error && <p className="error">Could not load slides: {error}</p>}
      {!slides && !error && <p className="muted">Loading…</p>}
      {slides?.length === 0 && (
        <p className="muted">
          The bucket has no slides yet. Run the seed step (<code>docker compose up</code> does it
          automatically).
        </p>
      )}
      <ul>
        {slides?.map((slide) => (
          <li key={slide.id}>
            <button
              className={slide.id === selectedId ? "slide-card active" : "slide-card"}
              onClick={() => onSelect(slide.id)}
              aria-current={slide.id === selectedId}
            >
              <img src={api.thumbnailUrl(slide.id, 160)} alt="" loading="lazy" />
              <span>{slide.id}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
