import type { RidgeScene, Scene, SceneId } from './types';
import { SCENE_KEY, Store, byId, isKey } from './store';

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

export class Scenery {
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
