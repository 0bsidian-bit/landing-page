import type { Hsl, Look, Picture, PictureSourceId, PictureStats, Rgb, Tone, WallPrefs, WallSourceId } from './types';
import { LOOK_KEY, Store, WALL_KEY, WALL_STATS_KEY, byId, fieldsOf, isKey } from './store';
import { Scenery } from './scenery';

const DARK_PHOTO_LUM = 0.09; // mean relative luminance below this counts as a dark picture
const LIGHT_UI_LUM = 0.35;   // above this, after dimming, the page switches to dark text

// ── Picture of the day (NASA or Bing, passed through the worker) ─────────────

const PICTURE_FEED_VERSION = 7; // same as LIST_VERSION in src/worker/api.rs; bump both when the list changes
const MAX_STRETCH = 1.3; // a picture enlarged more than this looks soft
const PICTURE_SOURCES: Record<PictureSourceId, { who: string; picture: string }> = {
  apod: { who: 'NASA', picture: 'NASA\u2019s space picture' },
  bing: { who: 'Bing', picture: 'Bing\u2019s photo' }
};

export class Wallpaper {
  scenery: Scenery;
  root: HTMLElement;
  prefs: WallPrefs;
  stats: Record<string, PictureStats>; // measured pictures, by id
  lists: Partial<Record<PictureSourceId, Picture[]>> = {}; // recent pictures per source
  shownSource: WallSourceId | null = null; // the source on screen, which differs from prefs.source after a fallback
  current: Picture | null = null;
  currentSrc: string | null = null;
  gridBuilt = false;
  asked = 0; // pictures asked for, so a slow earlier one can't replace a later one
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
    links: HTMLAnchorElement[];
    captionCredit: HTMLElement | null;
    now: HTMLElement | null;
  };
  defaultStatus: string;
  note: string | null = null; // why the picture on screen isn't from the chosen source

  constructor(scenery: Scenery) {
    this.scenery = scenery;
    this.root = document.documentElement;
    // Saved fields are trusted as before; the source is checked below
    this.prefs = {
      source: 'apod', preferDark: false, dim: 0, pick: null,
      ...fieldsOf(Store.get(WALL_KEY, {}))
    } as WallPrefs;
    if (!isKey(PICTURE_SOURCES, this.prefs.source) && this.prefs.source !== 'scene') this.prefs.source = 'apod';
    // Earlier versions defaulted "prefer dark" on, which could hide today's picture
    if ((this.prefs.rev || 0) < 2) {
      this.prefs.preferDark = false;
      this.prefs.rev = 2;
      Store.set(WALL_KEY, this.prefs);
    }
    // The page used to dim every picture by 20%. Only the edges behind the text are shaded now,
    // so that old default goes; any other amount was chosen and stays
    if ((this.prefs.rev || 0) < 3) {
      if (this.prefs.dim === 20) this.prefs.dim = 0;
      this.prefs.rev = 3;
      Store.set(WALL_KEY, this.prefs);
    }
    this.stats = Object.fromEntries(Object.entries(fieldsOf(Store.get(WALL_STATS_KEY, {})))
      .filter(([, v]) => typeof fieldsOf(v).lum === 'number' && Array.isArray(fieldsOf(v).avg))) as Record<string, PictureStats>;

    this.els = {
      sources: document.querySelectorAll<HTMLInputElement>('input[name="wallSource"]'),
      dark: byId<HTMLInputElement>('wallDark'),
      dim: byId<HTMLInputElement>('wallDim'),
      dimVal: byId('wallDimVal'),
      grid: byId('wallGrid'),
      status: byId('wallStatus'),
      captionTitle: byId('captionTitle'),
      captionText: byId('captionText'),
      links: ['captionLink', 'wallNowLink'].map(id => byId<HTMLAnchorElement>(id)).filter(a => !!a),
      captionCredit: byId('captionCredit'),
      now: byId('wallNow')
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

    window.addEventListener('storage', (e) => {
      if (e.key !== WALL_KEY) return;
      const before = JSON.stringify([this.prefs.source, this.prefs.preferDark, this.prefs.pick]);
      const saved = fieldsOf(Store.get(WALL_KEY, {})) as Partial<WallPrefs>;
      this.prefs = { ...this.prefs, ...saved };
      if (!isKey(PICTURE_SOURCES, this.prefs.source) && this.prefs.source !== 'scene') this.prefs.source = 'apod';
      this.syncControls();
      this.applyDim();
      if (before === JSON.stringify([this.prefs.source, this.prefs.preferDark, this.prefs.pick])) return;
      if (this.prefs.source === 'scene') this.useScene();
      else this.refresh();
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

  // A tab left open overnight: fetch the new day's picture
  rollover(): void {
    if (!this.photoOn || !this.loadedDay || this.loadedDay === new Date().toDateString()) return;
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
    // NASA's picture is some days only 900 pixels wide; then the newest sharp one stands in
    const sharp = images.filter(img => Wallpaper.stretch(img) <= MAX_STRETCH);
    if (sharp.length) images = sharp;
    if (!this.prefs.preferDark) return images[0];
    // Measured side by side; analyze() keeps what it measures, so this is quick the next time
    const measured = await Promise.all(images.map(img => this.analyze(img).then(s => ({ img, lum: s.lum }), () => null)));
    let darkest: Picture | null = null;
    let low = Infinity;
    for (const m of measured) {
      if (!m) continue;
      if (m.lum < DARK_PHOTO_LUM) return m.img;
      if (m.lum < low) { darkest = m.img; low = m.lum; }
    }
    return darkest || images[0];
  }

  // How much the picture is enlarged to fill the screen; 1 is pixel for pixel. Above two
  // screen pixels a point the eye can't tell, so a phone isn't asked for more
  static stretch(img: Picture): number {
    if (!Array.isArray(img.size)) return 1;
    const [w, h] = img.size;
    if (!(w > 0 && h > 0)) return 1;
    return Math.max(window.innerWidth / w, window.innerHeight / h) * Math.min(window.devicePixelRatio || 1, 2);
  }

  // Portrait crop on phones, full resolution on large screens
  static pickSrc(img: Picture): string {
    if (window.innerHeight > window.innerWidth && window.innerWidth <= 720) return img.src.portrait;
    const dpr = window.devicePixelRatio || 1;
    return Math.max(window.innerWidth, window.innerHeight) * dpr > 2200 ? img.src.hd : img.src.sd;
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
    return this.keepStats(img, Wallpaper.measure(el));
  }

  keepStats(img: Picture, s: PictureStats): PictureStats {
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
    while (Wallpaper.contrast(accent, [245, 243, 239]) < 4.6 && l > 0.2) {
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
    const turn = ++this.asked;
    let src = Wallpaper.pickSrc(img);
    let el: HTMLImageElement;
    try {
      el = await Wallpaper.loadImage(src);
    } catch {
      if (src === img.src.sd) throw new Error('picture failed');
      src = img.src.sd;
      el = await Wallpaper.loadImage(src);
    }
    if (this.prefs.source !== source || turn !== this.asked) return;
    // Measured from the picture itself, so it isn't held up by its thumbnail
    const stats = this.stats[img.id] ?? this.keepStats(img, Wallpaper.measure(el));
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
    this.scenery.held = false;
    this.scenery.paintMain();
    this.scenery.markActive(true);
    this.updateCaption();
    this.renderGrid();
  }

  // The museum label in the corner: the picture's title, caption and credit, or the scene's
  updateCaption(): void {
    const { captionTitle, captionText, links } = this.els;
    const img = this.current;
    if (!img && this.scenery.held) return; // still loading, so there is nothing to name yet
    if (captionTitle) captionTitle.textContent = img ? (img.title || 'Picture of the day') : this.scenery.scene.label;
    // NASA's text opens with its own "Explanation:" heading, which says nothing here
    const text = img
      ? (img.caption?.replace(/^\s*Explanation:\s*/i, '') ?? '')
      : `${this.scenery.scene.caption} Painted in your browser.`;
    if (captionText) captionText.textContent = text;
    if (this.els.captionCredit) this.els.captionCredit.textContent = img?.credit ?? '';
    // The Picture panel has all of it; phones have it only there
    if (this.els.now) this.els.now.textContent = img ? [img.title, text, img.credit].filter(Boolean).join(' · ') : '';
    // Only ever a web address, even if the picture list were tampered with
    const link = typeof img?.link === 'string' && /^https:\/\//i.test(img.link) ? img.link : null;
    for (const a of links) {
      a.hidden = !link;
      if (link) a.href = link;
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
      grid.replaceChildren(...this.images.map(img => {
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
