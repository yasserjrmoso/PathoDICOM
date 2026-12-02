// Typed client for the tile server (proxied under /api).

export interface SlideSummary {
  id: string;
}

export interface SlideLevel {
  /** wsidicom pyramid index (log2 of the nominal downsample); used in tile URLs */
  level: number;
  width: number;
  height: number;
  tile_width: number;
  tile_height: number;
  /** actual downsample relative to level 0 */
  downsample: number;
  mpp: number | null;
}

export interface SlideInfo {
  id: string;
  width: number;
  height: number;
  /** micrometres per pixel at level 0 */
  mpp: number | null;
  levels: SlideLevel[];
  scanner: { manufacturer: string | null; model: string | null };
  /** ICC: whether the slide has an embedded colour profile, its size and name (shown in InfoPanel) */
  icc_profile: { present: boolean; bytes?: number; description?: string | null };
  has_label: boolean;
  has_overview: boolean;
}

/** GeoJSON in level-0 pixel coordinates (x right, y down). */
export interface AnnotationCollection {
  type: "FeatureCollection";
  features: GeoJSONFeature[];
}

export interface GeoJSONFeature {
  type: "Feature";
  id?: string | number;
  geometry: { type: string; coordinates: unknown } | null;
  properties: Record<string, unknown> | null;
}

const BASE = "/api";

/** Fired on any 401, e.g. when the session expires; the app then shows the login page. */
export const UNAUTHORIZED_EVENT = "pathodicom:unauthorized";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, init);
  if (response.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (!response.ok) {
    let detail = response.statusText;
    try {
      detail = (await response.json()).detail ?? detail;
    } catch {
      // body was not JSON
    }
    throw new Error(`${response.status}: ${detail}`);
  }
  return response.json() as Promise<T>;
}

const slidePath = (id: string) => `/slides/${encodeURIComponent(id)}`;

const postJson = <T>(path: string, body?: unknown) =>
  request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const api = {
  me: () => request<{ username: string }>("/me"),
  login: (username: string, password: string) =>
    postJson<{ username: string }>("/login", { username, password }),
  logout: () => postJson<unknown>("/logout"),
  listSlides: () => request<SlideSummary[]>("/slides"),
  getSlide: (id: string) => request<SlideInfo>(slidePath(id)),
  /** Tissue: ask the server to find the tissue (Otsu); not saved until added to the annotations */
  detectTissue: (id: string) => request<AnnotationCollection>(`${slidePath(id)}/tissue`),
  /** description of a region (level-0 px) by the local vision model; slow on CPU */
  explainRegion: (id: string, region: { x: number; y: number; width: number; height: number }) =>
    postJson<{ text: string; model: string }>(`${slidePath(id)}/explain`, region),
  getAnnotations: (id: string) => request<AnnotationCollection>(`${slidePath(id)}/annotations`),
  saveAnnotations: (id: string, collection: AnnotationCollection) =>
    request<AnnotationCollection>(`${slidePath(id)}/annotations`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(collection),
    }),
  /** ICC: icc=true adds ?icc=true, so corrected and raw tiles have different URLs (and cache entries) */
  tileUrl: (id: string, level: number, x: number, y: number, icc: boolean) =>
    `${BASE}${slidePath(id)}/tiles/${level}/${x}/${y}.jpg${icc ? "?icc=true" : ""}`,
  thumbnailUrl: (id: string, size = 512) => `${BASE}${slidePath(id)}/thumbnail?size=${size}`,
  /** photo of the glass slide's label (sticker) or of the whole glass, from the scanner */
  associatedImageUrl: (id: string, kind: "label" | "overview", size = 512) =>
    `${BASE}${slidePath(id)}/${kind}.jpg?size=${size}`,
};
