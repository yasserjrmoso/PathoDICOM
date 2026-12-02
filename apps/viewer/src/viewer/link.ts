// Shareable links: the open slide and the visible area live in the URL hash,
//   #slide=<id>&x=<x>&y=<y>&res=<resolution>
// x/y is the view centre in level-0 pixels (y down, like annotations) and res is the zoom
// (level-0 pixels per screen pixel). Copying the URL is enough to share the exact view.

export interface LinkedView {
  x: number;
  y: number;
  res: number;
}

export function readHash(): { slide: string | null; view: LinkedView | null } {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const x = Number(params.get("x"));
  const y = Number(params.get("y"));
  const res = Number(params.get("res"));
  // ignore missing or broken values (Number("") is 0, Number("abc") is NaN)
  const valid = params.has("x") && params.has("y") && Number.isFinite(x + y) && res > 0;
  return { slide: params.get("slide"), view: valid ? { x, y, res } : null };
}

/** replaceState: update the address bar without adding a history entry for every pan. */
export function writeHash(slide: string, view?: LinkedView): void {
  const params = new URLSearchParams({ slide });
  if (view) {
    params.set("x", String(Math.round(view.x)));
    params.set("y", String(Math.round(view.y)));
    params.set("res", String(Number(view.res.toPrecision(3))));
  }
  window.history.replaceState(null, "", `#${params}`);
}
