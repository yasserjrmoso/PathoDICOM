import type View from "ol/View";
import { MAGNIFICATIONS, magnificationAt, resolutionFor } from "../viewer/slideSource";

interface Props {
  view: View;
  /** current view resolution (level-0 pixels per screen pixel) */
  resolution: number;
  /** micrometres per level-0 pixel */
  mpp: number;
}

/** Current magnification and 1×…40× preset buttons, like the objectives on a microscope. */
export function MagnificationBar({ view, resolution, mpp }: Props) {
  const current = magnificationAt(resolution, mpp);
  const scanned = magnificationAt(1, mpp); // one slide pixel per screen pixel
  // only presets the view can reach
  const presets = MAGNIFICATIONS.filter((mag) => {
    const r = resolutionFor(mag, mpp);
    return r >= view.getMinResolution() && r <= view.getMaxResolution();
  });

  return (
    <div className="magnification" aria-label="Magnification">
      <span
        className="magnification-current"
        title={`Scanned at ${scanned.toFixed(0)}×; above that the view is enlarged digitally`}
      >
        {current < 10 ? current.toFixed(1) : current.toFixed(0)}×
        {current > scanned * 1.01 && <small> digital</small>}
      </span>
      {presets.map((mag) => (
        <button
          key={mag}
          className={Math.abs(current - mag) / mag < 0.02 ? "active" : ""}
          onClick={() => view.animate({ resolution: resolutionFor(mag, mpp), duration: 250 })}
        >
          {mag}×
        </button>
      ))}
    </div>
  );
}
