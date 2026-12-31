// Shapes shared across the page

// ── Types ────────────────────────────────────────────────────────────────────

export type SceneId = 'forest' | 'horizon' | 'obsidian' | 'glacier';
export type PictureSourceId = 'apod' | 'bing';
export type WallSourceId = PictureSourceId | 'scene';
export type EngineId = 'google' | 'duckduckgo' | 'bing' | 'pubmed' | 'wikipedia' | 'youtube' | 'searxng';
export type Tone = 'light' | 'dark';
export type Rgb = [number, number, number];
export type Hsl = [number, number, number];

export interface RidgeScene {
  label: string;
  caption: string;
  theme: string;
  blackHole?: false;
  sky: [string, string, string];
  haze: string;
  near: string;
  stars: number;
  rough: number;
  trees?: boolean;
  fog: number;
  // x and y (fractions of the screen), radius (fraction of the shorter side), and "r, g, b"
  light: [number, number, number, string];
}
interface BlackHoleScene {
  label: string;
  caption: string;
  theme: string;
  blackHole: true;
}
export type Scene = RidgeScene | BlackHoleScene;

/** One picture from /api/wallpaper (built in src/worker/api.rs) */
export interface Picture {
  id: string;
  date?: string | null;
  title?: string;
  caption?: string;
  credit?: string;
  link?: string | null;
  src: { thumb: string; sd: string; hd: string; portrait: string };
  /** Width and height in pixels of the detail it really has, when the API knows */
  size?: [number, number];
}

/** What a picture looks like, measured from its thumbnail */
export interface PictureStats {
  lum: number;
  avg: number[];
  accent: number[] | null;
}

export interface Look {
  tone: Tone;
  accent: string;
  ink: string;
  bg: string;
}

export interface WallPrefs {
  source: WallSourceId;
  preferDark: boolean;
  dim: number;
  pick: { id: string; day: string } | null;
  rev?: number;
}

export interface Shortcut {
  name: string;
  url: string;
}

export interface Shortcode {
  code: string;
  url: string; // the words replace %s, or are added to the end
}
export interface Suggestion {
  text: string;
  recent: boolean;
}
export interface HomePrefs {
  suggest: boolean;
  remember: boolean;
  codes: Shortcode[];
  engine: EngineId;
  links: Shortcut[];
  clock24: boolean;
  newTab: boolean;
  seeded?: number | boolean;
}
