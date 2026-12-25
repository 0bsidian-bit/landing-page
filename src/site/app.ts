/**
 * 0bsidian — a search homepage set on the picture of the day.
 */

// ── Types ────────────────────────────────────────────────────────────────────

type SceneId = 'forest' | 'horizon' | 'obsidian' | 'glacier';
type PictureSourceId = 'apod' | 'bing';
type WallSourceId = PictureSourceId | 'scene';
type EngineId = 'google' | 'duckduckgo' | 'bing' | 'pubmed' | 'wikipedia' | 'youtube';
type Tone = 'light' | 'dark';
type Rgb = [number, number, number];
type Hsl = [number, number, number];

interface RidgeScene {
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
type Scene = RidgeScene | BlackHoleScene;

/** One picture from /api/wallpaper (built in src/worker/api.rs) */
interface Picture {
  id: string;
  date?: string | null;
  title?: string;
  caption?: string;
  credit?: string;
  link?: string | null;
  src: { thumb: string; sd: string; hd: string; portrait: string };
}

/** What a picture looks like, measured from its thumbnail */
interface PictureStats {
  lum: number;
  avg: number[];
  accent: number[] | null;
}

interface Look {
  tone: Tone;
  accent: string;
  ink: string;
  bg: string;
}

interface WallPrefs {
  source: WallSourceId;
  preferDark: boolean;
  dim: number;
  pick: { id: string; day: string } | null;
  rev?: number;
}

interface Shortcut {
  name: string;
  url: string;
}

interface Shortcode {
  code: string;
  url: string; // the words replace %s, or are added to the end
}
interface Suggestion {
  text: string;
  recent: boolean;
}
interface HomePrefs {
  suggest: boolean;
  remember: boolean;
  codes: Shortcode[];
  engine: EngineId;
  links: Shortcut[];
  clock24: boolean;
  newTab: boolean;
  seeded?: number | boolean;
}

declare global {
  interface Window {
    app?: App;
  }
}

// Elements the page is known to have; each lookup still allows for a missing one
const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

const SCENE_KEY = '0bsidian_scene';
const WALL_KEY = '0bsidian_wallpaper_v1';
const WALL_STATS_KEY = '0bsidian_wall_stats_v1';
const LOOK_KEY = '0bsidian_look_v1'; // last picture's look, applied by boot.js before first paint
const HOME_KEY = '0bsidian_home_v1';
const RECENT_KEY = '0bsidian_recent_v1';
// Data from the previous version of the site
const LEGACY_KEYS = [
  'lt-ai-history', 'lt-chat-threads', '0bsidian_pet_id', '0bsidian_pomo_state_v1', '0bsidian_pomo_stats',
  '0bsidian_pomo_names_v1', '0bsidian_pomo_settings_v1', '0bsidian_pomo_log_v1', '0bsidian_sound_enabled',
  '0bsidian_timer_mode', '0bsidian_break_tags_v1', '0bsidian_todos_v2'
];

const DARK_PHOTO_LUM = 0.09; // mean relative luminance below this counts as a dark picture
const LIGHT_UI_LUM = 0.28;   // above this, after dimming, the page switches to dark text

// Whether a saved name is one of the keys of a lookup table such as MODES (own keys only)
const isKey = <T extends object>(table: T, key: unknown): key is keyof T =>
  typeof key === 'string' && Object.hasOwn(table, key);

// The fields of a saved object, each still to be checked; anything else reads as no fields
const fieldsOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};

const Store = {
  // What localStorage holds was saved by this or an earlier version of the site, or edited
  // by hand, so the caller checks its shape
  get(key: string, fallback: unknown): unknown {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      return value ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  },
  remove(key: string): void {
    try { localStorage.removeItem(key); } catch {}
  }
};

// While a popup is up, the page behind it can't be clicked or tabbed into. Returns the undo.
function holdBackground(popup: HTMLElement): () => void {
  const others = Array.from(document.body.children)
    .filter((el): el is HTMLElement => el instanceof HTMLElement && el !== popup && el.id !== 'toastZone' && !el.inert);
  others.forEach(el => { el.inert = true; });
  return () => others.forEach(el => { el.inert = false; });
}

function siteConfirm(message: string, { yes = 'Yes' }: { yes?: string } = {}): Promise<boolean> {
  return new Promise(resolve => {
    const overlay = byId('confirmOverlay');
    const msg = byId('confirmMsg');
    const yesBtn = byId<HTMLButtonElement>('confirmYes');
    const cancelBtn = byId<HTMLButtonElement>('confirmCancel');
    // The page always has both buttons with the overlay
    if (!overlay || !msg || !yesBtn || !cancelBtn) { resolve(confirm(message)); return; }

    const returnFocus = document.activeElement as HTMLElement | null;
    msg.textContent = message;
    yesBtn.textContent = yes;
    overlay.inert = false;
    const release = holdBackground(overlay);
    overlay.classList.add('open');
    overlay.setAttribute('aria-hidden', 'false');
    setTimeout(() => yesBtn.focus(), 50);

    const cleanup = (result: boolean): void => {
      overlay.classList.remove('open');
      overlay.setAttribute('aria-hidden', 'true');
      overlay.inert = true;
      release();
      yesBtn.removeEventListener('click', onYes);
      cancelBtn.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKey, true);
      returnFocus?.focus?.();
      resolve(result);
    };

    const onYes = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.stopPropagation(); cleanup(false); }
      // Enter confirms, unless the cancel button has the focus
      if (e.key === 'Enter') { e.preventDefault(); cleanup(document.activeElement !== cancelBtn); }
    };

    yesBtn.addEventListener('click', onYes);
    cancelBtn.addEventListener('click', onCancel);
    document.addEventListener('keydown', onKey, true);
  });
}

class DOMUtils {
  // Renders "25:00" with the colon in its own span
  static setDigits(el: HTMLElement | null, text: string): void {
    if (!el) return;
    const doc = el.ownerDocument;
    const nodes: Node[] = [];
    text.split(':').forEach((part, i) => {
      if (i) {
        const colon = doc.createElement('span');
        colon.className = 'colon';
        colon.textContent = ':';
        nodes.push(colon);
      }
      nodes.push(doc.createTextNode(part));
    });
    el.replaceChildren(...nodes);
    el.classList.toggle('is-long', text.length > 5);
  }

}

// ── Built-in scenes, painted on a canvas ─────────────────────────────────────

const SCENES: Record<SceneId, Scene> = {
  forest: {
    label: 'Night forest', caption: 'Pines in fog under a small moon.', theme: '#0a0e11',
    sky: ['#06090b', '#121c22', '#34444b'], haze: '#52636a', near: '#030506',
    stars: 0.12, rough: 0.38, trees: true, fog: 0.3, light: [0.72, 0.2, 0.028, '214, 222, 226']
  },
  horizon: {
    label: 'Event horizon', caption: 'A black hole and its accretion disk, bent by its own gravity.', theme: '#050407',
    blackHole: true
  },
  obsidian: {
    label: 'Obsidian', caption: 'Ridges of volcanic glass under a violet sky.', theme: '#0b0915',
    sky: ['#07060f', '#16112e', '#3a2660'], haze: '#5b4288', near: '#050409',
    stars: 1, rough: 0.6, fog: 0.16, light: [0.76, 0.27, 0.045, '226, 214, 255']
  },
  glacier: {
    label: 'Glacier', caption: 'Cold ridges in the hour before dawn.', theme: '#08131f',
    sky: ['#050b14', '#0f2944', '#4d82a6'], haze: '#6b9bbd', near: '#040910',
    stars: 0.6, rough: 0.68, fog: 0.16, light: [0.2, 0.25, 0.035, '225, 240, 255']
  }
};

class Scenery {
  canvases: HTMLCanvasElement[];
  grid: HTMLElement | null;
  current: SceneId;
  swatchesDrawn = false;
  lastSize = '';
  onPick: ((id: SceneId) => void) | null = null;

  constructor() {
    this.canvases = [byId<HTMLCanvasElement>('sceneSharp'), byId<HTMLCanvasElement>('sceneSoft')]
      .filter((c): c is HTMLCanvasElement => !!c);
    this.grid = byId('sceneGrid');
    let saved = Store.get(SCENE_KEY, 'forest');
    if (saved === 'winden') { // renamed
      saved = 'forest';
      Store.set(SCENE_KEY, saved);
    }
    this.current = isKey(SCENES, saved) ? saved : 'forest';

    this.buildPicker();
    this.apply(this.current, { save: false });

    let resizeTimer: number | undefined;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => this.paintMain(), 150);
    });
  }

  get scene(): Scene {
    return SCENES[this.current];
  }

  buildPicker(): void {
    const grid = this.grid;
    if (!grid) return;
    (Object.entries(SCENES) as [SceneId, Scene][]).forEach(([id, scene]) => {
      const btn = document.createElement('button');
      btn.className = 'thumb';
      btn.dataset.scene = id;
      const swatch = document.createElement('canvas');
      swatch.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = scene.label;
      btn.append(swatch, label);
      btn.addEventListener('click', () => {
        this.apply(id);
        this.onPick?.(id);
      });
      grid.appendChild(btn);
    });
  }

  renderSwatches(): void {
    if (this.swatchesDrawn || !this.grid) return;
    this.grid.querySelectorAll<HTMLElement>('.thumb').forEach(btn => {
      const c = btn.querySelector('canvas');
      const id = btn.dataset.scene;
      if (c && c.clientWidth && isKey(SCENES, id)) Scenery.paint(c, SCENES[id], c.clientWidth, c.clientHeight);
    });
    this.swatchesDrawn = true;
  }

  markActive(active: boolean): void {
    this.grid?.querySelectorAll<HTMLElement>('.thumb').forEach(btn => {
      btn.setAttribute('aria-pressed', String(active && btn.dataset.scene === this.current));
    });
  }

  apply(id: SceneId, { save = true }: { save?: boolean } = {}): void {
    if (!SCENES[id]) return;
    this.current = id;
    document.documentElement.dataset.scene = id;
    if (save) Store.set(SCENE_KEY, id);
    this.markActive(true);
    this.lastSize = '';
    this.paintMain();
  }

  paintMain(): void {
    const first = this.canvases[0];
    if (!first) return;
    // A photo covers the scene, so it is only painted once it is needed
    if (document.documentElement.dataset.wall === 'on') return;
    const w = first.clientWidth || window.innerWidth;
    const h = first.clientHeight || window.innerHeight;
    const size = `${this.current}:${w}x${h}`;
    if (size === this.lastSize) return;
    this.lastSize = size;
    Scenery.paint(first, this.scene, w, h);
    this.canvases.forEach(c => {
      if (c !== first) {
        c.width = first.width;
        c.height = first.height;
        c.getContext('2d')?.drawImage(first, 0, 0);
      }
      c.classList.add('is-ready');
    });
  }

  static rng(seedText: string): () => number {
    let a = 0;
    for (const ch of seedText) a = Math.imul(a ^ ch.charCodeAt(0), 2654435761) >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  static mix(hexA: string, hexB: string, t: number, alpha: number | string = 1): string {
    const a = parseInt(hexA.slice(1), 16), b = parseInt(hexB.slice(1), 16);
    const ch = (shift: number): number => Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * t);
    return `rgba(${ch(16)}, ${ch(8)}, ${ch(0)}, ${alpha})`;
  }

  // Midpoint displacement gives sharp, faceted crests
  static ridge(rand: () => number, levels: number, rough: number): number[] {
    const n = 1 << levels;
    const pts = new Float32Array(n + 1);
    pts[0] = rand();
    pts[n] = rand();
    let step = n, scale = 1;
    while (step > 1) {
      const half = step / 2;
      for (let i = half; i < n; i += step) pts[i] = (pts[i - half] + pts[i + half]) / 2 + (rand() * 2 - 1) * scale;
      scale *= rough;
      step = half;
    }
    let min = Infinity, max = -Infinity;
    pts.forEach(v => { min = Math.min(min, v); max = Math.max(max, v); });
    return Array.from(pts, v => (v - min) / (max - min || 1));
  }

  static stars(ctx: CanvasRenderingContext2D, rand: () => number, w: number, h: number, density: number, band = 0.62): void {
    const count = Math.round((w * h) / 1600 * density);
    for (let i = 0; i < count; i++) {
      const x = rand() * w;
      const y = Math.pow(rand(), 1.4) * h * band;
      const r = 0.25 + rand() * 0.95;
      const alpha = (0.2 + rand() * 0.7) * (1 - y / (h * (band + 0.08)));
      ctx.fillStyle = `rgba(255, 255, 255, ${Math.max(0, alpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  static paint(canvas: HTMLCanvasElement, scene: Scene, w: number, h: number): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const rand = Scenery.rng(scene.label);
    if (scene.blackHole) Scenery.paintBlackHole(ctx, rand, w, h);
    else Scenery.paintRidges(ctx, rand, scene, w, h);
  }

  static paintRidges(ctx: CanvasRenderingContext2D, rand: () => number, scene: RidgeScene, w: number, h: number): void {
    const TAU = Math.PI * 2;
    const [lx, ly, lr, lightRgb] = scene.light;

    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.78);
    sky.addColorStop(0, scene.sky[0]);
    sky.addColorStop(0.55, scene.sky[1]);
    sky.addColorStop(1, scene.sky[2]);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    Scenery.stars(ctx, rand, w, h, scene.stars);

    // Moon or low sun
    const cx = lx * w, cy = ly * h, radius = Math.max(1.5, lr * Math.min(w, h));
    const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 7);
    halo.addColorStop(0, `rgba(${lightRgb}, 0.32)`);
    halo.addColorStop(1, `rgba(${lightRgb}, 0)`);
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = `rgba(${lightRgb}, 0.92)`;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();

    // Ridges, far to near, with fog between them
    const LAYERS = 6;
    for (let i = 0; i < LAYERS; i++) {
      const t = i / (LAYERS - 1);
      const base = h * (0.56 + 0.36 * t);
      const amp = h * (0.2 - 0.1 * t);
      const pts = Scenery.ridge(rand, 5 + Math.round(t * 2), scene.rough);
      const color = Scenery.mix(scene.haze, scene.near, Math.pow(t, 0.7));
      const yAt = (k: number): number => base - pts[k] * amp;
      const xAt = (k: number): number => (k / (pts.length - 1)) * w;

      ctx.beginPath();
      ctx.moveTo(0, h);
      pts.forEach((_, k) => ctx.lineTo(xAt(k), yAt(k)));
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();

      // Faint rim light along the crest
      ctx.beginPath();
      pts.forEach((_, k) => (k ? ctx.lineTo(xAt(k), yAt(k)) : ctx.moveTo(xAt(k), yAt(k))));
      ctx.strokeStyle = `rgba(${lightRgb}, ${(0.05 + 0.1 * (1 - t)).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.stroke();

      if (scene.trees && t > 0.3) {
        ctx.fillStyle = color;
        for (let x = 0; x < w; x += 3 + rand() * 9) {
          const pos = (x / w) * (pts.length - 1);
          const k = Math.floor(pos), f = pos - k;
          const y = base - (pts[k] + ((pts[k + 1] ?? pts[k]) - pts[k]) * f) * amp;
          const th = h * (0.02 + rand() * 0.05) * (0.4 + t);
          ctx.beginPath();
          ctx.moveTo(x - th * 0.18, y + 2);
          ctx.lineTo(x, y - th);
          ctx.lineTo(x + th * 0.18, y + 2);
          ctx.closePath();
          ctx.fill();
        }
      }

      if (i < LAYERS - 1) {
        const top = base - amp * 0.6;
        const fog = ctx.createLinearGradient(0, top, 0, base + h * 0.05);
        fog.addColorStop(0, Scenery.mix(scene.haze, scene.haze, 0, 0));
        fog.addColorStop(1, Scenery.mix(scene.haze, scene.haze, 0, (scene.fog * (1 - t)).toFixed(3)));
        ctx.fillStyle = fog;
        ctx.fillRect(0, top, w, h - top);
      }
    }
  }

  // A Gargantua-style black hole: the disk passes behind and in front of the shadow,
  // and its far side is lensed into a ring over the top
  static paintBlackHole(ctx: CanvasRenderingContext2D, rand: () => number, w: number, h: number): void {
    const TAU = Math.PI * 2;
    ctx.fillStyle = '#030305';
    ctx.fillRect(0, 0, w, h);
    const glow = ctx.createRadialGradient(w * 0.66, h * 0.38, 0, w * 0.66, h * 0.38, Math.max(w, h) * 0.6);
    glow.addColorStop(0, 'rgba(90, 50, 30, 0.35)');
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    Scenery.stars(ctx, rand, w, h, 1.4, 1);

    const cx = w * 0.66, cy = h * 0.38, R = Math.min(w, h) * 0.12;
    const tilt = -0.08;
    const disk = (from: number, to: number): void => {
      for (let k = 0; k < 140; k++) {
        const t = k / 139;
        const rx = R * (1.5 + 2.1 * t);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, rx * 0.17, tilt, from, to);
        ctx.strokeStyle = t < 0.25
          ? `rgba(255, 244, 222, ${(0.2 * (1 - t)).toFixed(3)})`
          : `rgba(255, ${Math.round(190 - 90 * t)}, ${Math.round(110 - 80 * t)}, ${(0.15 * Math.pow(1 - t, 1.6)).toFixed(3)})`;
        ctx.lineWidth = R * 0.05;
        ctx.stroke();
      }
    };

    disk(Math.PI, TAU); // far half, behind the shadow
    for (let k = 0; k < 70; k++) {
      const t = k / 69;
      ctx.beginPath();
      ctx.arc(cx, cy, R * (1.1 + 0.55 * t), Math.PI * 1.02, Math.PI * 1.98);
      ctx.strokeStyle = `rgba(255, ${Math.round(225 - 90 * t)}, ${Math.round(170 - 110 * t)}, ${(0.13 * Math.pow(1 - t, 1.4)).toFixed(3)})`;
      ctx.lineWidth = R * 0.045;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.04, 0, TAU);
    ctx.strokeStyle = 'rgba(255, 238, 214, 0.85)';
    ctx.lineWidth = Math.max(1, R * 0.025);
    ctx.stroke();
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.fill();
    disk(0, Math.PI); // near half, in front of the shadow
  }
}

// ── Picture of the day (NASA or Bing, passed through the worker) ─────────────

const PICTURE_FEED_VERSION = 4; // bump when the worker's list format changes, to skip stale caches
const PICTURE_SOURCES: Record<PictureSourceId, { who: string; picture: string }> = {
  apod: { who: 'NASA', picture: 'NASA\u2019s space picture' },
  bing: { who: 'Bing', picture: 'Bing\u2019s photo' }
};

class Wallpaper {
  scenery: Scenery;
  root: HTMLElement;
  prefs: WallPrefs;
  stats: Record<string, PictureStats>; // measured pictures, by id
  lists: Partial<Record<PictureSourceId, Picture[]>> = {}; // recent pictures per source
  shownSource: WallSourceId | null = null; // the source on screen, which differs from prefs.source after a fallback
  current: Picture | null = null;
  currentSrc: string | null = null;
  gridBuilt = false;
  gridWanted = false; // the sheet has been opened, so keep the thumbnails up to date
  gridSource: WallSourceId | null = null;
  loadedDay?: string | null; // the day the lists were fetched
  els: {
    sources: NodeListOf<HTMLInputElement>;
    dark: HTMLInputElement | null;
    dim: HTMLInputElement | null;
    dimVal: HTMLElement | null;
    grid: HTMLElement | null;
    status: HTMLElement | null;
    captionTitle: HTMLElement | null;
    captionText: HTMLElement | null;
    captionLink: HTMLAnchorElement | null;
  };
  defaultStatus: string;
  note: string | null = null; // why the picture on screen isn't from the chosen source

  constructor(scenery: Scenery) {
    this.scenery = scenery;
    this.root = document.documentElement;
    // Saved fields are trusted as before; the source is checked below
    this.prefs = {
      source: 'apod', preferDark: false, dim: 20, pick: null,
      ...fieldsOf(Store.get(WALL_KEY, {}))
    } as WallPrefs;
    if (!isKey(PICTURE_SOURCES, this.prefs.source) && this.prefs.source !== 'scene') this.prefs.source = 'apod';
    // Earlier versions defaulted "prefer dark" on, which could hide today's picture
    if ((this.prefs.rev || 0) < 2) {
      this.prefs.preferDark = false;
      this.prefs.rev = 2;
      Store.set(WALL_KEY, this.prefs);
    }
    this.stats = Store.get(WALL_STATS_KEY, {}) as Record<string, PictureStats>;

    this.els = {
      sources: document.querySelectorAll<HTMLInputElement>('input[name="wallSource"]'),
      dark: byId<HTMLInputElement>('wallDark'),
      dim: byId<HTMLInputElement>('wallDim'),
      dimVal: byId('wallDimVal'),
      grid: byId('wallGrid'),
      status: byId('wallStatus'),
      captionTitle: byId('captionTitle'),
      captionText: byId('captionText'),
      captionLink: byId<HTMLAnchorElement>('captionLink')
    };
    this.defaultStatus = this.els.status?.textContent || '';

    this.els.sources.forEach(input => input.addEventListener('change', () => {
      if (!input.checked) return;
      // The radio buttons' values are the sources and "scene"
      this.prefs.source = input.value as WallSourceId;
      this.prefs.pick = null;
      this.savePrefs();
      this.note = null;
      this.setStatus(null);
      this.prefs.source === 'scene' ? this.useScene() : this.refresh();
    }));
    const { dark, dim } = this.els;
    dark?.addEventListener('change', () => {
      this.prefs.preferDark = dark.checked;
      this.prefs.pick = null;
      this.savePrefs();
      this.refresh();
    });
    dim?.addEventListener('input', () => {
      this.prefs.dim = parseInt(dim.value, 10);
      this.savePrefs();
      this.applyDim();
      const stats = this.current && this.stats[this.current.id];
      if (stats) this.saveLook(this.applyLook(stats));
    });

    this.syncControls();
    this.applyDim();
    this.updateCaption();
    if (this.prefs.source === 'scene') this.useScene();
    else this.refresh();
  }

  get photoOn(): boolean {
    return this.prefs.source !== 'scene';
  }

  savePrefs(): void {
    Store.set(WALL_KEY, this.prefs);
    this.syncControls();
  }

  syncControls(): void {
    const on = this.photoOn;
    this.els.sources.forEach(input => { input.checked = input.value === this.prefs.source; });
    if (this.els.dark) { this.els.dark.checked = this.prefs.preferDark; this.els.dark.disabled = !on; }
    if (this.els.dim) { this.els.dim.value = String(this.prefs.dim); this.els.dim.disabled = !on; }
    if (this.els.dimVal) this.els.dimVal.textContent = String(this.prefs.dim);
    this.scenery.markActive(!on);
  }

  setStatus(text: string | null): void {
    if (this.els.status) this.els.status.textContent = text || this.note || this.defaultStatus;
  }

  applyDim(): void {
    this.root.style.setProperty('--dim', (this.prefs.dim / 100).toFixed(2));
  }

  turnOff(): void {
    this.prefs.source = 'scene';
    this.savePrefs();
    this.useScene();
  }

  static valid(img: unknown): img is Picture {
    const ok = (url: unknown): boolean => typeof url === 'string' && url.startsWith('/api/wallpaper/image?') && !/["\\)\s]/.test(url);
    const fields = fieldsOf(img);
    const src = fieldsOf(fields.src);
    return !!img && typeof fields.id === 'string' && !!fields.src && ['thumb', 'sd', 'hd', 'portrait'].every(k => ok(src[k]));
  }

  async load(source: PictureSourceId): Promise<Picture[]> {
    const loaded = this.lists[source];
    if (loaded) return loaded;
    const res = await fetch(`/api/wallpaper?source=${source}&v=${PICTURE_FEED_VERSION}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: { images?: unknown[] } = await res.json();
    const images = (data.images || []).filter(Wallpaper.valid);
    if (!images.length) throw new Error('no pictures');
    this.lists[source] = images;
    this.loadedDay = new Date().toDateString();
    return images;
  }

  // A tab left open overnight: fetch the new day's picture, but not in the middle of a session
  rollover(busy: boolean): void {
    if (!this.photoOn || busy || !this.loadedDay || this.loadedDay === new Date().toDateString()) return;
    this.lists = {};
    this.loadedDay = null;
    this.gridBuilt = false;
    this.refresh();
  }

  get images(): Picture[] {
    const source = this.shownSource || this.prefs.source;
    return (source === 'scene' ? undefined : this.lists[source]) || [];
  }

  // A picture that won't load leaves the list, so it isn't offered again this visit
  forget(img: Picture): void {
    let dropped = false;
    for (const source of Object.keys(this.lists) as PictureSourceId[]) {
      const list = this.lists[source] ?? [];
      const kept = list.filter(i => i !== img);
      dropped ||= kept.length !== list.length;
      this.lists[source] = kept;
    }
    if (dropped && this.gridBuilt) {
      this.gridBuilt = false;
      this.renderGrid();
    }
  }

  // Today's picture from the chosen source; if that source doesn't answer, the other
  // one; if neither does, a painted scene. Each fallback says so.
  async refresh(): Promise<void> {
    const source = this.prefs.source;
    if (source === 'scene') return;
    this.note = null;
    this.setStatus(null);
    const order = [source, ...(Object.keys(PICTURE_SOURCES) as PictureSourceId[]).filter(s => s !== source)];
    for (const candidate of order) {
      try {
        const images = await this.load(candidate);
        const first = await this.choose(images);
        if (this.prefs.source !== source) return;
        // If a picture won't load, try the next couple before giving up on the source
        const tries = [first, ...images.filter(img => img !== first)].slice(0, 3);
        let shown = false;
        for (const img of tries) {
          try {
            await this.show(img, candidate);
            shown = true;
            break;
          } catch {
            this.forget(img);
          }
        }
        if (!shown) throw new Error('no picture loaded');
        if (candidate !== source) {
          const wanted = PICTURE_SOURCES[source], used = PICTURE_SOURCES[candidate];
          this.note = `${wanted.who} didn\u2019t answer, so ${used.picture} of the day is showing instead.`;
          this.setStatus(null);
          window.app?.toast?.('Picture of the day.', `${wanted.who} didn\u2019t answer, so this one is from ${used.who}.`);
        }
        return;
      } catch {
        if (this.prefs.source !== source) return;
      }
    }
    this.useScene();
    this.note = 'Couldn\u2019t load a picture of the day, so a painted scene is showing. It tries again each time you open the site.';
    this.setStatus(null);
    window.app?.toast?.('Picture of the day.', 'Couldn\u2019t load one right now, so this is a painted scene.');
  }

  async choose(images: Picture[]): Promise<Picture> {
    const today = new Date().toDateString();
    const pick = this.prefs.pick;
    if (pick && pick.day === today) {
      const picked = images.find(img => img.id === pick.id);
      if (picked) return picked;
    }
    if (!this.prefs.preferDark) return images[0];
    let darkest: Picture | null = null;
    for (const img of images) {
      const s = await this.analyze(img).catch(() => null);
      if (!s) continue;
      if (s.lum < DARK_PHOTO_LUM) return img;
      // analyze() has saved the stats of every picture darkest can be
      if (!darkest || s.lum < (this.stats[darkest.id]?.lum ?? Infinity)) darkest = img;
    }
    return darkest || images[0];
  }

  // Portrait crop on tall screens, full resolution on large ones
  static pickSrc(img: Picture): string {
    if (window.innerHeight > window.innerWidth) return img.src.portrait;
    const dpr = window.devicePixelRatio || 1;
    return window.innerWidth * dpr > 1400 ? img.src.hd : img.src.sd;
  }

  static loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  async analyze(img: Picture): Promise<PictureStats> {
    const known = this.stats[img.id];
    if (known) return known;
    const el = await Wallpaper.loadImage(img.src.thumb);
    const s = Wallpaper.measure(el);
    this.stats[img.id] = s;
    const ids = Object.keys(this.stats);
    if (ids.length > 60) ids.slice(0, ids.length - 60).forEach(k => delete this.stats[k]);
    Store.set(WALL_STATS_KEY, this.stats);
    return s;
  }

  // Brightness (weighted to the lower left, where the time sits) and the strongest hue
  static measure(img: HTMLImageElement): PictureStats {
    const W = 48, H = 30;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('no canvas'); // analyze() callers treat this as a picture that failed
    ctx.drawImage(img, 0, 0, W, H);
    const { data } = ctx.getImageData(0, 0, W, H);
    const bins = Array.from({ length: 18 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
    let lumSum = 0, weightSum = 0, r = 0, g = 0, b = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const R = data[i], G = data[i + 1], B = data[i + 2];
        const w = 0.4 + 0.6 * Math.max(0, 1 - Math.hypot(x / (W - 1) - 0.2, y / (H - 1) - 0.8));
        lumSum += Wallpaper.luminance([R, G, B]) * w;
        weightSum += w;
        r += R; g += G; b += B;
        const [hue, sat, light] = Wallpaper.rgbToHsl([R, G, B]);
        if (sat > 0.2 && light > 0.15 && light < 0.85) {
          const bin = bins[Math.floor(hue * 18) % 18];
          const bw = sat * sat * (1 - Math.abs(light - 0.5));
          bin.w += bw; bin.r += R * bw; bin.g += G * bw; bin.b += B * bw;
        }
      }
    }
    const n = W * H;
    const best = bins.reduce((a, x) => (x.w > a.w ? x : a));
    const accent = best.w > n * 0.01 ? Wallpaper.rgbToHsl([best.r / best.w, best.g / best.w, best.b / best.w]) : null;
    return {
      lum: +(lumSum / weightSum).toFixed(4),
      avg: [r / n, g / n, b / n].map(Math.round),
      accent: accent && accent.map(v => +v.toFixed(3))
    };
  }

  static luminance([r, g, b]: readonly number[]): number {
    const lin = (v: number): number => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  static contrast(a: readonly number[], b: readonly number[]): number {
    const la = Wallpaper.luminance(a), lb = Wallpaper.luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  static rgbToHsl([r, g, b]: Rgb): Hsl {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h: number;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }

  static hslToRgb([h, s, l]: readonly number[]): Rgb {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = (t: number): number => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)].map(v => Math.round(v * 255)) as Rgb;
  }

  static hex(rgb: readonly number[]): string {
    return `#${rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  }

  // An accent from the picture's hue, lightened or darkened until it reads on the tone
  static accentFor(hsl: readonly number[] | null, tone: Tone): { accent: string; ink: string } {
    const h = hsl ? hsl[0] : 0.12;
    const s = hsl ? Math.min(0.85, Math.max(0.45, hsl[1])) : 0.8;
    if (tone === 'dark') {
      const ink = Wallpaper.hslToRgb([h, Math.min(s, 0.5), 0.1]);
      let l = 0.72;
      let accent = Wallpaper.hslToRgb([h, s, l]);
      while (Wallpaper.contrast(accent, ink) < 7 && l < 0.9) {
        l += 0.02;
        accent = Wallpaper.hslToRgb([h, s, l]);
      }
      return { accent: Wallpaper.hex(accent), ink: Wallpaper.hex(ink) };
    }
    let l = 0.45;
    let accent = Wallpaper.hslToRgb([h, s, l]);
    while (Wallpaper.contrast(accent, [255, 255, 255]) < 4.6 && l > 0.2) {
      l -= 0.02;
      accent = Wallpaper.hslToRgb([h, s, l]);
    }
    return { accent: Wallpaper.hex(accent), ink: '#ffffff' };
  }

  applyLook(s: PictureStats): Look {
    const tone: Tone = s.lum * (1 - this.prefs.dim / 100) > LIGHT_UI_LUM ? 'light' : 'dark';
    const { accent, ink } = Wallpaper.accentFor(s.accent, tone);
    const toward = tone === 'dark' ? [0, 0, 0] : [255, 255, 255];
    const bg = Wallpaper.hex(s.avg.map((v, i) => v + (toward[i] - v) * 0.7));
    this.root.dataset.tone = tone;
    this.root.style.setProperty('--accent', accent);
    this.root.style.setProperty('--accent-ink', ink);
    this.root.style.setProperty('--bg', bg);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
    return { tone, accent, ink, bg };
  }

  async show(img: Picture, from: WallSourceId = this.prefs.source): Promise<void> {
    const source = this.prefs.source;
    const stats = await this.analyze(img);
    let src = Wallpaper.pickSrc(img);
    try {
      await Wallpaper.loadImage(src);
    } catch {
      if (src === img.src.sd) throw new Error('picture failed');
      src = img.src.sd;
      await Wallpaper.loadImage(src);
    }
    if (this.prefs.source !== source) return;
    this.current = img;
    this.currentSrc = src;
    this.shownSource = from;
    this.root.style.setProperty('--wall', `url("${src}")`);
    this.root.dataset.wall = 'on';
    this.saveLook(this.applyLook(stats));
    this.scenery.markActive(false);
    this.updateCaption();
    this.renderGrid();
  }

  saveLook(look: Look): void {
    if (this.currentSrc) Store.set(LOOK_KEY, { ...look, wall: this.currentSrc, dim: this.prefs.dim });
  }

  useScene(): void {
    this.current = null;
    this.currentSrc = null;
    this.shownSource = null;
    this.root.dataset.wall = 'off';
    this.root.dataset.tone = 'dark';
    ['--accent', '--accent-ink', '--bg', '--wall'].forEach(p => this.root.style.removeProperty(p));
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', this.scenery.scene.theme);
    Store.remove(LOOK_KEY);
    this.scenery.paintMain();
    this.scenery.markActive(true);
    this.updateCaption();
    this.renderGrid();
  }

  // The museum label in the corner: the picture's title, caption and credit, or the scene's
  updateCaption(): void {
    const { captionTitle, captionText, captionLink } = this.els;
    const img = this.current;
    if (captionTitle) captionTitle.textContent = img ? (img.title || 'Picture of the day') : this.scenery.scene.label;
    if (captionText) {
      captionText.textContent = img
        // NASA's text opens with its own "Explanation:" heading, which says nothing here
        ? [img.caption?.replace(/^\s*Explanation:\s*/i, ''), img.credit].filter(Boolean).join(' ')
        : `${this.scenery.scene.caption} Painted in your browser.`;
    }
    if (captionLink) {
      // Only ever a web address, even if the picture list were tampered with
      const link = typeof img?.link === 'string' && /^https:\/\//i.test(img.link) ? img.link : null;
      captionLink.hidden = !link;
      if (link) captionLink.href = link;
    }
  }

  static dayLabel(yyyymmdd: string | null | undefined): string {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(yyyymmdd || '');
    if (!m) return '';
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return 'today';
    if (d.toDateString() === yesterday.toDateString()) return 'yesterday';
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  // Thumbnails of recent pictures from the source on screen; built the first time the sheet opens
  renderGrid(build = false): void {
    const grid = this.els.grid;
    if (!grid) return;
    if (build) this.gridWanted = true;
    if (!this.photoOn || !this.images.length) {
      grid.replaceChildren();
      this.gridBuilt = false;
      return;
    }
    if (this.gridSource !== this.shownSource) this.gridBuilt = false;
    if (!this.gridBuilt && this.gridWanted) {
      // An even count, so the two-column grid never ends on a lone thumbnail
      const shown = this.images.length > 1 ? this.images.slice(0, this.images.length - (this.images.length % 2)) : this.images;
      grid.replaceChildren(...shown.map(img => {
        const btn = document.createElement('button');
        btn.className = 'thumb';
        btn.dataset.id = img.id;
        btn.title = img.title || '';
        const pic = document.createElement('img');
        pic.src = img.src.thumb;
        pic.alt = '';
        pic.loading = 'lazy';
        pic.addEventListener('error', () => this.forget(img));
        const label = document.createElement('span');
        label.textContent = Wallpaper.dayLabel(img.date) || img.title || 'picture';
        btn.append(pic, label);
        btn.addEventListener('click', () => {
          this.prefs.pick = { id: img.id, day: new Date().toDateString() };
          this.savePrefs();
          this.setStatus(null);
          this.show(img, this.shownSource || this.prefs.source).catch(() => {
            this.forget(img);
            this.setStatus('That picture didn\'t load. Try another one.');
          });
        });
        return btn;
      }));
      this.gridBuilt = true;
      this.gridSource = this.shownSource;
    }
    grid.querySelectorAll<HTMLElement>('.thumb').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.id === this.current?.id));
    });
  }
}

// ── Sheets and modals ────────────────────────────────────────────────────────

class Sheet {
  static all: Sheet[] = [];
  panel: HTMLElement | null;
  triggers: HTMLElement[];
  onOpen: (() => void) | undefined;

  constructor(panelId: string, triggerIds: string[], { onOpen }: { onOpen?: () => void } = {}) {
    this.panel = byId(panelId);
    this.triggers = triggerIds.map(id => byId(id)).filter((t): t is HTMLElement => !!t);
    this.onOpen = onOpen;
    if (!this.panel) return;
    Sheet.all.push(this);

    this.triggers.forEach(t => t.addEventListener('click', () => this.toggle()));
    this.panel.querySelector('[data-close]')?.addEventListener('click', () => this.close());

    // composedPath survives re-renders that detach the clicked node
    document.addEventListener('click', e => {
      if (!this.isOpen || !this.panel) return;
      const path = e.composedPath();
      if (path.includes(this.panel) || this.triggers.some(t => path.includes(t))) return;
      if (path.some(el => el instanceof Element && el.classList.contains('overlay'))) return;
      this.close();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.isOpen && !document.querySelector('.overlay.open')) this.close();
    });
    this.close();
  }

  get isOpen(): boolean { return !!this.panel?.classList.contains('open'); }

  open(): void {
    Sheet.all.forEach(s => { if (s !== this) s.close(); });
    // Only sheets with a panel are listed and wired up
    if (!this.panel) return;
    this.panel.classList.add('open');
    this.panel.inert = false;
    this.triggers.forEach(t => t.setAttribute('aria-expanded', 'true'));
    this.onOpen?.();
  }

  close(): void {
    if (!this.panel) return;
    this.panel.classList.remove('open');
    this.panel.inert = true;
    this.triggers.forEach(t => t.setAttribute('aria-expanded', 'false'));
  }

  toggle(): void { this.isOpen ? this.close() : this.open(); }
}

class Modal {
  el: HTMLElement | null;
  returnFocus: HTMLElement | null = null;
  release: (() => void) | null = null;

  constructor(id: string, { openers = [] }: { openers?: string[] } = {}) {
    this.el = byId(id);
    const el = this.el;
    if (!el) return;
    el.inert = true;
    el.addEventListener('click', e => { if (e.target === el) this.close(); });
    el.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => this.close()));
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && this.isOpen) this.close(); });
    openers.forEach(openerId => {
      document.getElementById(openerId)?.addEventListener('click', e => { e.preventDefault(); this.open(); });
    });
  }

  get isOpen(): boolean { return !!this.el?.classList.contains('open'); }

  // Only reachable once the modal's element exists (its openers and listeners need it)
  open(): void {
    const el = this.el;
    if (!el) return;
    this.returnFocus = document.activeElement as HTMLElement | null;
    el.inert = false;
    this.release ??= holdBackground(el);
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    setTimeout(() => el.querySelector<HTMLElement>('.panel-actions .btn--primary')?.focus(), 50);
  }

  close(): void {
    if (!this.el) return;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.inert = true;
    this.release?.();
    this.release = null;
    this.returnFocus?.focus?.();
  }
}

// ── Home: search, shortcuts and the clock ────────────────────────────────────

const ENGINES: Record<EngineId, { label: string; url: string }> = {
  google:     { label: 'Google',     url: 'https://www.google.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  bing:       { label: 'Bing',       url: 'https://www.bing.com/search?q=' },
  pubmed:     { label: 'PubMed',     url: 'https://pubmed.ncbi.nlm.nih.gov/?term=' },
  wikipedia:  { label: 'Wikipedia',  url: 'https://en.wikipedia.org/w/index.php?search=' },
  youtube:    { label: 'YouTube',    url: 'https://www.youtube.com/results?search_query=' }
};
// "!yt lofi" searches YouTube once, whatever engine is selected
const BANGS: Record<string, EngineId> = { g: 'google', ddg: 'duckduckgo', b: 'bing', pm: 'pubmed', w: 'wikipedia', yt: 'youtube' };
// The login button, in settings: the owner's private dashboard, reachable only over his Tailscale network
const DASH_URL = 'https://start.lokeshtewari.uk/';
const MAX_SHORTCUTS = 12;
const MAX_CODES = 20;
const MAX_RECENT = 8;
// Longer than this is more likely a pasted passage than a search, so it isn't sent for suggestions
const MAX_SUGGEST_QUERY = 100;
// The site's own shortcuts. Public sites only. To send a change to every browser, edit the
// list and raise DEFAULT_SHORTCUTS_VERSION: each browser then adds the ones it is missing,
// once, ahead of the visitor's own. A visitor can still remove any of them.
const DEFAULT_SHORTCUTS_VERSION = 2;
const DEFAULT_SHORTCUTS: readonly Shortcut[] = [
  { name: 'YouTube', url: 'https://www.youtube.com/' },
  { name: 'Gmail', url: 'https://mail.google.com/' },
  { name: 'UWorld', url: 'https://www.uworld.com/' },
  { name: 'Amazon', url: 'https://www.amazon.in/' },
  { name: 'GitHub', url: 'https://github.com/' }
];
const COMMON_TLDS = new Set(('com net org edu gov mil int info biz dev app xyz site online store tech blog '
  + 'page cloud art design news shop live wiki social email link one top fun club space world').split(' '));

// The site's icon, fetched through the worker. Hidden until it arrives, so the monogram or
// glyph behind it shows when there is none.
function siteIcon(url: string): HTMLImageElement | null {
  let host = '';
  try { host = new URL(url.replace('%s', '')).hostname; } catch { return null; }
  const img = document.createElement('img');
  img.className = 'site-icon';
  img.alt = '';
  img.width = img.height = 28;
  img.decoding = 'async';
  img.addEventListener('load', () => img.classList.add('is-loaded'));
  img.addEventListener('error', () => img.remove());
  img.src = `/api/icon?host=${encodeURIComponent(host)}`;
  return img;
}

class Home {
  prefs: HomePrefs;
  form: HTMLFormElement | null;
  input: HTMLInputElement | null;
  engineSelect: HTMLSelectElement | null;
  engineName: HTMLElement | null;
  list: HTMLElement | null;
  linkForm: HTMLFormElement | null;
  linkName: HTMLInputElement | null;
  linkUrl: HTMLInputElement | null;
  linkUrlHint: string | undefined;
  suggestList: HTMLElement | null;
  recent: string[];
  rows: Suggestion[] = [];
  active = -1; // the highlighted row, or -1 for the typed text
  typed = '';
  suggestTimer: number | undefined;
  asked = 0; // counts questions sent, so a slow old answer can't replace a newer one
  answered = 0;
  closedAt = 0; // answers to questions up to this one arrive after the list was closed
  answers = new Map<string, string[]>(); // this visit's answers, for backspacing and retyping
  webWords = ''; // the words the web rows on screen were suggested for
  clock: {
    digits: HTMLElement | null;
    date: HTMLElement | null;
  };

  constructor() {
    const hourCycle = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hourCycle || 'h23';
    // Saved fields are trusted as before; the engine and the links are checked below
    this.prefs = {
      engine: 'google', links: [], clock24: !hourCycle.startsWith('h1'), newTab: false,
      suggest: true, remember: true, codes: [],
      ...fieldsOf(Store.get(HOME_KEY, {}))
    } as HomePrefs;
    if (!isKey(ENGINES, this.prefs.engine)) this.prefs.engine = 'google';
    this.prefs.links = (Array.isArray(this.prefs.links) ? this.prefs.links : [])
      .filter((l): l is Shortcut => !!l && typeof l.name === 'string' && !!Home.normalizeUrl(l.url))
      .slice(0, MAX_SHORTCUTS);
    this.prefs.codes = (Array.isArray(this.prefs.codes) ? this.prefs.codes : [])
      .filter((c): c is Shortcode => !!c && typeof c.code === 'string' && !!Home.normalizeUrl(c.url))
      .slice(0, MAX_CODES);
    const recent = Store.get(RECENT_KEY, []);
    this.recent = (Array.isArray(recent) ? recent : []).filter((q): q is string => typeof q === 'string').slice(0, MAX_RECENT);
    // Add the site's shortcuts this browser hasn't been offered yet (seeded was `true` in version 1)
    if ((Number(this.prefs.seeded) || 0) < DEFAULT_SHORTCUTS_VERSION) {
      const have = new Set(this.prefs.links.map(l => Home.normalizeUrl(l.url)));
      const missing = DEFAULT_SHORTCUTS.filter(l => !have.has(Home.normalizeUrl(l.url))).map(l => ({ ...l }));
      this.prefs.links = [...missing, ...this.prefs.links].slice(0, MAX_SHORTCUTS);
      this.prefs.seeded = DEFAULT_SHORTCUTS_VERSION;
      Store.set(HOME_KEY, this.prefs);
    }

    this.form = byId<HTMLFormElement>('searchForm');
    this.input = byId<HTMLInputElement>('searchInput');
    this.engineSelect = byId<HTMLSelectElement>('searchEngine');
    this.engineName = byId('engineName');
    this.list = byId('shortcutList');
    this.suggestList = byId('suggestList');
    this.linkForm = byId<HTMLFormElement>('shortcutForm');
    this.linkName = byId<HTMLInputElement>('shortcutName');
    this.linkUrl = byId<HTMLInputElement>('shortcutUrl');
    this.linkUrlHint = this.linkUrl?.placeholder;
    this.clock = {
      digits: byId('clockDigits'),
      date: byId('clockDate')
    };

    const { input, engineSelect } = this;
    Object.entries(ENGINES).forEach(([id, engine]) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = engine.label;
      this.engineSelect?.appendChild(option);
    });
    engineSelect?.addEventListener('change', () => {
      // The options are the engines
      this.prefs.engine = engineSelect.value as EngineId;
      this.save();
      this.renderEngine();
      this.input?.focus();
    });

    this.form?.addEventListener('click', (e) => {
      if (e.target instanceof Element && !e.target.closest('input, button, select, label')) input?.focus();
    });
    // Another open tab saved something: take it, so this tab can't write old settings over it
    window.addEventListener('storage', (e) => {
      if (e.key === HOME_KEY) {
        this.prefs = { ...this.prefs, ...fieldsOf(Store.get(HOME_KEY, {})) } as HomePrefs;
        this.renderEngine();
        this.renderLinks();
        this.renderCodes();
        this.tickClock();
      } else if (e.key === RECENT_KEY) {
        const recent = Store.get(RECENT_KEY, []);
        this.recent = (Array.isArray(recent) ? recent : []).filter((q): q is string => typeof q === 'string').slice(0, MAX_RECENT);
      }
    });

    this.form?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.go(false);
    });
    input?.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (this.suggestionKey(e)) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || e.shiftKey)) {
        e.preventDefault();
        this.go(true);
      } else if (e.key === 'Escape') {
        if (input.value) input.value = '';
        else input.blur();
        this.renderTarget();
      }
    });

    this.linkForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveLink();
    });
    document.getElementById('shortcutCancel')?.addEventListener('click', () => this.closeLinkForm());
    this.linkForm?.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.closeLinkForm(); });

    const clock24 = byId<HTMLInputElement>('setClock24');
    const newTab = byId<HTMLInputElement>('setNewTab');
    if (clock24) {
      clock24.checked = this.prefs.clock24;
      clock24.addEventListener('change', () => { this.prefs.clock24 = clock24.checked; this.save(); this.tickClock(); });
    }
    if (newTab) {
      newTab.checked = this.prefs.newTab;
      newTab.addEventListener('change', () => { this.prefs.newTab = newTab.checked; this.save(); });
    }

    const flag = (id: string, key: 'suggest' | 'remember', after: () => void): void => {
      const el = byId<HTMLInputElement>(id);
      if (!el) return;
      el.checked = this.prefs[key] !== false;
      el.addEventListener('change', () => { this.prefs[key] = el.checked; this.save(); after(); });
    };
    flag('setSuggest', 'suggest', () => this.closeSuggestions());
    flag('setRemember', 'remember', () => { if (!this.prefs.remember) this.forgetRecent(); });
    byId('recentClearBtn')?.addEventListener('click', () => this.forgetRecent());
    byId<HTMLFormElement>('codeForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveCode();
    });
    this.setupSuggestions();
    // Coming back with the Back button gives an empty box
    window.addEventListener('pageshow', (e) => {
      if (e.persisted && this.input) {
        this.input.value = '';
        this.renderTarget();
      }
    });
    this.renderCodes();


    this.renderEngine();
    this.renderLinks();
    this.startClock();
  }

  save(): void {
    Store.set(HOME_KEY, this.prefs);
  }

  focus(): void {
    this.input?.focus();
  }

  // Where Enter would go: the selected engine, or the site a "!code" at the start names
  renderTarget(): void {
    const code = /^!([a-z0-9]+)(\s|$)/i.exec(this.input?.value.trimStart() ?? '')?.[1]?.toLowerCase();
    const own = code ? this.prefs.codes.find(c => c.code === code) : undefined;
    const bang = code && isKey(BANGS, code) ? BANGS[code] : undefined;
    const engine = ENGINES[bang ?? this.prefs.engine];
    const label = own ? `!${own.code}` : engine.label;
    const url = own?.url ?? engine.url;
    if (this.engineName) this.engineName.textContent = label;
    this.engineName?.parentElement?.classList.toggle('is-bang', !!(own || bang));
    const slot = byId('engineIcon');
    if (slot && slot.dataset.url !== url) {
      slot.dataset.url = url;
      const icon = siteIcon(url);
      slot.replaceChildren(...(icon ? [icon] : []));
    }
  }

  renderEngine(): void {
    if (this.engineSelect) this.engineSelect.value = this.prefs.engine;
    this.renderTarget();
    if (this.input) this.input.setAttribute('aria-label', `Search ${ENGINES[this.prefs.engine].label}, or type an address`);
  }

  // "github.com" or "https://…" opens the site; anything else is a search
  static addressFrom(text: string): string | null {
    const t = text.trim();
    if (!t || /\s/.test(t)) return null;
    if (/^https?:\/\//i.test(t)) return Home.normalizeUrl(t);
    if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#].*)?$/i.test(t)) return Home.normalizeUrl(`http://${t}`);
    const host = /^(?:[a-z0-9-]+\.)+([a-z]{2,})(:\d+)?([/?#].*)?$/i.exec(t);
    if (host && (/^www\./i.test(t) || Home.isTld(host[1]))) return Home.normalizeUrl(`https://${t}`);
    return null;
  }

  // Country codes and the common generic endings, so "node.js" or "Dr.Smith" stays a search
  static isTld(tld: string): boolean {
    const t = tld.toLowerCase();
    if (t.length === 2) return !['js', 'ts', 'py', 'md'].includes(t);
    return COMMON_TLDS.has(t);
  }

  static normalizeUrl(raw: unknown): string | null {
    if (typeof raw !== 'string' || raw.length > 300) return null;
    const value = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
      return null;
    }
  }

  go(newTab: boolean): void {
    const input = this.input;
    const query = input?.value.trim();
    if (!input || !query) {
      this.focus();
      return;
    }
    const url = this.urlFor(query);
    this.closeSuggestions();
    if (!Home.addressFrom(query) && !/^![a-z0-9]+$/i.test(query)) this.remember(query);
    if (newTab || this.prefs.newTab) {
      window.open(url, '_blank', 'noopener');
      input.value = '';
      this.renderTarget();
    } else {
      window.location.href = url;
    }
  }

  // "!yt lofi" or a shortcode of your own searches that site once; an address opens it
  urlFor(query: string): string {
    const alone = /^!([a-z0-9]+)$/i.exec(query)?.[1]?.toLowerCase();
    if (alone) {
      const site = this.prefs.codes.find(c => c.code === alone)?.url ?? (isKey(BANGS, alone) ? ENGINES[BANGS[alone]].url : '');
      const home = site && Home.normalizeUrl(site);
      if (home) return new URL(home).origin + '/';
    }
    const bang = /^!([a-z0-9]+)\s+(.+)$/i.exec(query);
    if (bang) {
      const name = bang[1].toLowerCase();
      const words = encodeURIComponent(bang[2]);
      const own = this.prefs.codes.find(c => c.code === name);
      if (own) return own.url.includes('%s') ? own.url.replaceAll('%s', words) : own.url + words;
      if (isKey(BANGS, name)) return ENGINES[BANGS[name]].url + words;
    }
    return Home.addressFrom(query) || `${ENGINES[this.prefs.engine].url}${encodeURIComponent(query)}`;
  }

  remember(query: string): void {
    if (!this.prefs.remember || query.length > MAX_SUGGEST_QUERY) return;
    this.recent = [query, ...this.recent.filter(q => q !== query)].slice(0, MAX_RECENT);
    Store.set(RECENT_KEY, this.recent);
  }

  forgetRecent(query?: string): void {
    this.recent = query === undefined ? [] : this.recent.filter(q => q !== query);
    Store.set(RECENT_KEY, this.recent);
  }

  // ── Suggestions: your recent searches, then the web's, under the search bar ──

  setupSuggestions(): void {
    const input = this.input;
    if (!input || !this.suggestList) return;
    input.addEventListener('input', () => { this.renderTarget(); this.suggest(); });
    // An empty box shows recent searches when asked for, not just because it has focus
    input.addEventListener('pointerdown', () => { if (!input.value) this.suggest(); });
    input.addEventListener('blur', () => this.closeSuggestions());
    // Keep the focus in the box while a row is pressed
    this.suggestList.addEventListener('pointerdown', (e) => e.preventDefault());
  }

  suggest(): void {
    const typed = this.input?.value.trim() ?? '';
    clearTimeout(this.suggestTimer);
    const bang = /^(![a-z0-9]+\s+)(.*)$/i.exec(typed);
    const words = bang ? bang[2] : typed;
    const ask = this.prefs.suggest && !!words && !words.startsWith('!')
      && words.length <= MAX_SUGGEST_QUERY && !Home.addressFrom(words);
    const known = ask ? this.answers.get(words) : undefined;
    if (known) {
      this.showWeb(typed, bang?.[1] ?? '', words, known);
      return;
    }
    // Until the answer lands, keep the last one's rows while the words only grow or shrink,
    // so the list doesn't blink shut between letters
    const related = ask && !!this.webWords && (words.startsWith(this.webWords) || this.webWords.startsWith(words));
    const kept = related ? this.rows.filter(r => !r.recent) : [];
    this.showSuggestions([...this.recentRows(typed), ...kept].slice(0, MAX_RECENT));
    if (!ask) return;
    this.suggestTimer = setTimeout(() => this.fetchWeb(words), 40);
  }

  recentRows(typed: string): Suggestion[] {
    const lower = typed.toLowerCase();
    return this.recent
      .filter(q => q.toLowerCase().includes(lower) && q !== typed)
      .slice(0, typed ? 3 : MAX_RECENT)
      .map(q => ({ text: q, recent: true }));
  }

  fetchWeb(words: string): void {
    const n = ++this.asked;
    // Posted, so the words stay out of address logs
    fetch('/api/suggest', { method: 'POST', body: words })
      .then(res => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
      .then((data: { suggestions?: unknown }) => {
        const found = (Array.isArray(data.suggestions) ? data.suggestions : [])
          .filter((q): q is string => typeof q === 'string');
        this.answers.set(words, found);
        // Overtaken, closed or being arrowed through: leave the list as it is
        if (n <= this.answered || n <= this.closedAt || this.active >= 0 || document.activeElement !== this.input) return;
        const typed = this.input?.value.trim() ?? '';
        const bang = /^(![a-z0-9]+\s+)(.*)$/i.exec(typed);
        if (!(bang ? bang[2] : typed).startsWith(words)) return;
        this.answered = n;
        this.showWeb(typed, bang?.[1] ?? '', words, found);
      })
      .catch(() => {}); // suggestions are a convenience; searching still works without them
  }

  showWeb(typed: string, prefix: string, words: string, found: string[]): void {
    const recent = this.recentRows(typed);
    const seen = new Set(recent.map(r => r.text.toLowerCase()));
    const web = found.map(q => ({ text: prefix + q, recent: false })).filter(r => !seen.has(r.text.toLowerCase()));
    this.webWords = words;
    this.showSuggestions([...recent, ...web].slice(0, MAX_RECENT));
  }

  showSuggestions(rows: Suggestion[]): void {
    const list = this.suggestList;
    if (!list) return;
    this.rows = rows;
    this.active = -1;
    list.replaceChildren(...rows.map((row, i) => {
      const li = document.createElement('li');
      li.className = row.recent ? 'suggestion is-recent' : 'suggestion';
      li.id = `suggestion${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      const text = document.createElement('span');
      text.className = 'suggestion-text';
      text.textContent = row.text;
      const glyph = document.createElement('span');
      glyph.className = 'suggestion-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      li.append(glyph, text);
      li.addEventListener('click', (e) => this.pick(row.text, e.metaKey || e.ctrlKey || e.shiftKey));
      if (row.recent) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'delete-btn';
        del.textContent = '×';
        del.setAttribute('aria-label', `Forget ${row.text}`);
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          this.forgetRecent(row.text);
          this.suggest();
        });
        li.appendChild(del);
      }
      return li;
    }));
    list.hidden = !rows.length;
    // End the list above the on-screen keyboard
    const view = window.visualViewport;
    if (view && rows.length) {
      const room = view.offsetTop + view.height - list.getBoundingClientRect().top - 8;
      list.style.maxHeight = `${Math.max(132, Math.min(380, room))}px`;
    }
    this.input?.setAttribute('aria-expanded', String(!!rows.length));
    this.input?.removeAttribute('aria-activedescendant');
  }

  closeSuggestions(): void {
    clearTimeout(this.suggestTimer);
    this.closedAt = this.asked;
    this.webWords = '';
    this.showSuggestions([]);
  }

  // True when the key was for the list
  suggestionKey(e: KeyboardEvent): boolean {
    const input = this.input;
    if (!input) return false;
    if (e.key === 'ArrowDown' && !this.rows.length) {
      e.preventDefault();
      this.suggest();
      return true;
    }
    if (!this.rows.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (this.active < 0) this.typed = input.value;
      // One step past either end goes back to what was typed
      const count = this.rows.length + 1;
      this.active = ((this.active + 1 + (e.key === 'ArrowDown' ? 1 : -1) + count) % count) - 1;
      input.value = this.active < 0 ? this.typed : this.rows[this.active].text;
      this.renderTarget();
      this.suggestList?.querySelectorAll('.suggestion').forEach((li, i) => li.setAttribute('aria-selected', String(i === this.active)));
      if (this.active < 0) input.removeAttribute('aria-activedescendant');
      else input.setAttribute('aria-activedescendant', `suggestion${this.active}`);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.closeSuggestions();
      return true;
    }
    return false;
  }

  pick(text: string, newTab: boolean): void {
    if (this.input) this.input.value = text;
    this.go(newTab);
  }

  // ── Your own shortcodes ──

  renderCodes(): void {
    const list = byId('codeList');
    if (!list) return;
    list.replaceChildren(...this.prefs.codes.map(c => {
      const li = document.createElement('li');
      const code = document.createElement('kbd');
      code.textContent = `!${c.code}`;
      const url = document.createElement('span');
      url.textContent = c.url.replace(/^https?:\/\/(www\.)?/, '');
      url.title = c.url;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'delete-btn';
      del.textContent = '×';
      del.setAttribute('aria-label', `Remove !${c.code}`);
      del.addEventListener('click', () => {
        this.prefs.codes = this.prefs.codes.filter(other => other !== c);
        this.save();
        this.renderCodes();
      });
      const icon = siteIcon(c.url);
      li.append(...(icon ? [icon] : []), code, url, del);
      return li;
    }));
  }

  saveCode(): void {
    const codeEl = byId<HTMLInputElement>('codeName');
    const urlEl = byId<HTMLInputElement>('codeUrl');
    const note = byId('codeNote');
    if (!codeEl || !urlEl || !note) return;
    const code = codeEl.value.trim().replace(/^!/, '').toLowerCase();
    const raw = urlEl.value.trim();
    // Checked as a URL, but kept as written so %s survives
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (!/^[a-z0-9]{1,12}$/.test(code) || !raw.includes('.') || !Home.normalizeUrl(url)) {
      note.textContent = 'Use a short code of letters or numbers, and a web address.';
      return;
    }
    if (this.prefs.codes.length >= MAX_CODES && !this.prefs.codes.some(c => c.code === code)) {
      note.textContent = `That is ${MAX_CODES} shortcodes. Remove one to add another.`;
      return;
    }
    this.prefs.codes = [...this.prefs.codes.filter(c => c.code !== code), { code, url }];
    this.save();
    this.renderCodes();
    codeEl.value = urlEl.value = '';
    note.textContent = `Saved. Type !${code} and your words in the search bar.`;
  }

  renderLinks(): void {
    if (!this.list) return;
    const items = this.prefs.links.map((link, i) => {
      const li = document.createElement('li');
      li.className = 'shortcut';
      const a = document.createElement('a');
      a.href = link.url;
      a.rel = 'noopener';
      const tile = document.createElement('span');
      tile.className = 'tile';
      tile.dataset.initial = link.name.trim().charAt(0).toUpperCase(); // until the icon arrives
      const icon = siteIcon(link.url);
      if (icon) tile.appendChild(icon);
      const name = document.createElement('span');
      name.className = 'shortcut-name';
      name.textContent = link.name;
      a.append(tile, name);
      a.title = i < 9 ? `${link.url} (Alt+${i + 1})` : link.url;
      const del = document.createElement('button');
      del.className = 'delete-btn';
      del.textContent = '×';
      del.setAttribute('aria-label', `Remove ${link.name}`);
      del.addEventListener('click', () => {
        this.prefs.links.splice(i, 1);
        this.save();
        this.renderLinks();
        window.app?.toast('Removed.', link.name, {
          label: 'Undo',
          run: () => {
            if (this.prefs.links.length >= MAX_SHORTCUTS) return;
            this.prefs.links.splice(i, 0, link);
            this.save();
            this.renderLinks();
          }
        });
      });
      li.append(a, del);
      return li;
    });
    if (this.prefs.links.length < MAX_SHORTCUTS) {
      const li = document.createElement('li');
      const add = document.createElement('button');
      add.className = 'shortcut-add';
      const plus = document.createElement('span');
      plus.className = 'tile tile--add';
      const label = document.createElement('span');
      label.className = 'shortcut-name';
      label.textContent = this.prefs.links.length ? 'Add' : 'Add a shortcut';
      add.append(plus, label);
      add.addEventListener('click', () => this.openLinkForm());
      li.appendChild(add);
      items.push(li);
    }
    // Only shown on touch screens, where it uncovers the remove buttons
    if (this.prefs.links.length) {
      const row = document.createElement('li');
      row.className = 'shortcut-edit-row';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'shortcut-edit';
      const label = () => { edit.textContent = this.list?.classList.contains('is-editing') ? 'Done' : 'Edit shortcuts'; };
      edit.addEventListener('click', () => { this.list?.classList.toggle('is-editing'); label(); });
      label();
      row.appendChild(edit);
      items.push(row);
    } else {
      this.list.classList.remove('is-editing');
    }
    this.list.replaceChildren(...items);
  }

  // The shortcut form, its fields and the list are on the page together
  openLinkForm(): void {
    if (!this.linkForm || !this.list || !this.linkName || !this.linkUrl) return;
    this.linkForm.hidden = false;
    this.list.hidden = true;
    this.linkName.value = '';
    this.linkUrl.value = '';
    this.linkUrl.placeholder = this.linkUrlHint ?? '';
    this.linkName.focus();
  }

  closeLinkForm(): void {
    if (!this.linkForm || !this.list) return;
    this.linkForm.hidden = true;
    this.list.hidden = false;
  }

  saveLink(): void {
    if (!this.linkUrl || !this.linkName) return;
    const url = Home.normalizeUrl(this.linkUrl.value);
    if (!url) {
      this.linkUrl.value = '';
      this.linkUrl.placeholder = 'That address didn’t work';
      this.linkUrl.focus();
      return;
    }
    const name = this.linkName.value.trim() || new URL(url).hostname.replace(/^www\./, '');
    this.prefs.links.push({ name: name.slice(0, 24), url });
    this.save();
    this.closeLinkForm();
    this.renderLinks();
  }

  startClock(): void {
    this.tickClock();
    setTimeout(() => {
      this.tickClock();
      setInterval(() => this.tickClock(), 60000);
    }, 60000 - (Date.now() % 60000) + 50);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.tickClock(); });
  }

  tickClock(): void {
    const now = new Date();
    const mins = String(now.getMinutes()).padStart(2, '0');
    let hours = now.getHours();
    if (!this.prefs.clock24) hours = hours % 12 || 12;
    DOMUtils.setDigits(this.clock.digits, `${this.prefs.clock24 ? String(hours).padStart(2, '0') : hours}:${mins}`);
    if (this.clock.date) this.clock.date.textContent = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  }
}

// ── App ──────────────────────────────────────────────────────────────────────

class App {
  home: Home;
  scenery: Scenery;
  wallpaper: Wallpaper;
  sheets: { photo: Sheet; settings: Sheet };
  about: Modal;
  dashBtn: HTMLElement | null;

  constructor() {
    window.app = this;
    LEGACY_KEYS.forEach(k => Store.remove(k));
    const confirmOverlay = byId('confirmOverlay');
    if (confirmOverlay) confirmOverlay.inert = true;

    this.home = new Home();
    this.scenery = new Scenery();
    this.wallpaper = new Wallpaper(this.scenery);
    this.scenery.onPick = () => this.wallpaper.turnOff();

    this.sheets = {
      photo: new Sheet('photoSheet', ['backgroundBtn'], {
        onOpen: () => {
          this.scenery.renderSwatches();
          this.wallpaper.renderGrid(true);
        }
      }),
      settings: new Sheet('settingsSheet', ['settingsBtn'])
    };
    this.about = new Modal('aboutOverlay', { openers: ['aboutLink'] });

    this.dashBtn = byId('dashBtn');
    this.dashBtn?.addEventListener('click', () => this.openDash());
    byId('copyEmailBtn')?.addEventListener('click', (e) => this.copyEmail(e.currentTarget as HTMLElement));

    this.setupShortcuts();
    this.registerServiceWorker();

    // The cursor is ready in the box; on touch screens that would raise the keyboard uninvited
    if (window.matchMedia('(hover: hover)').matches) this.home.focus();

    // The day may have rolled over while the tab was in the background
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.wallpaper.rollover(false);
    });
  }

  // The dashboard lives on a private network, so say what it needs before leaving
  async openDash(): Promise<void> {
    if (await siteConfirm('Lokesh\u2019s private dashboard. Turn on Tailscale first.', { yes: 'Open' })) {
      window.location.href = DASH_URL;
    }
  }

  // A short note at the top of the screen; lead is set in italic display type
  toast(lead: string, text: string, action?: { label: string; run: () => void }): void {
    const zone = byId('toastZone');
    if (!zone) return;
    const el = document.createElement('div');
    el.className = 'toast';
    const em = document.createElement('em');
    em.textContent = lead;
    el.append(em, document.createTextNode(` ${text}`));
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => { action.run(); el.remove(); });
      el.append(btn);
    }
    zone.append(el);
    while (zone.children.length > 3) zone.firstElementChild?.remove();
    setTimeout(() => {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 450);
    }, 5000);
  }

  async copyEmail(btn: HTMLElement): Promise<void> {
    const emailEl = byId('emailAddress');
    const email = emailEl?.textContent?.trim();
    if (!emailEl || !email) return;
    try {
      await navigator.clipboard.writeText(email);
      const label = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = label; }, 1500);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(emailEl);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }

  setupShortcuts(): void {
    document.addEventListener('keydown', (e) => {
      // Alt + 1–9 opens that shortcut, from anywhere on the page
      if (e.altKey && !e.metaKey && !e.ctrlKey && /^Digit[1-9]$/.test(e.code) && !document.querySelector('.overlay.open')) {
        const link = this.home.prefs.links[Number(e.code.slice(5)) - 1];
        if (link) {
          e.preventDefault();
          window.location.href = link.url;
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('input, textarea, select, [contenteditable]')) return;
      if (document.querySelector('.overlay.open')) return;
      // "/" or just typing goes into the search bar (Space stays with the focused button)
      if (e.key === '/') {
        e.preventDefault();
        this.home.focus();
      } else if (e.key.length === 1 && e.key !== ' ' && !e.repeat && !document.querySelector('.sheet.open')) {
        this.home.focus();
      }
    });
  }

  registerServiceWorker(): void {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => new App());
else new App();
