/**
 * 0bsidian — a pomodoro timer set on the picture of the day.
 * During a focus session the picture stays grey and soft (unobserved) and resolves
 * into colour as time passes; finishing the session reveals all of it.
 */

// ── Types ────────────────────────────────────────────────────────────────────

type ModeId = 'pomodoro' | 'shortBreak' | 'longBreak';
type SoundId = 'off' | 'rain' | 'waves' | 'fan' | 'brown' | 'pink';
type SceneId = 'forest' | 'horizon' | 'obsidian' | 'glacier';
type PictureSourceId = 'apod' | 'bing';
type WallSourceId = PictureSourceId | 'scene';
type EngineId = 'google' | 'duckduckgo' | 'bing' | 'pubmed' | 'wikipedia' | 'youtube';
type View = 'search' | 'focus';
type Tone = 'light' | 'dark';
type Rgb = [number, number, number];
type Hsl = [number, number, number];

interface Settings {
  focus: number;
  shortBreak: number;
  longBreak: number;
  longEvery: number;
  autoBreak: boolean;
  autoFocus: boolean;
  goal: number;
  bell: boolean;
  tick: boolean;
  notify: boolean;
}
type SettingKey = keyof Settings;
type NumberSettingKey = { [K in SettingKey]: Settings[K] extends number ? K : never }[SettingKey];

interface SavedTimer {
  mode?: unknown;
  timeLeft?: unknown;
  span?: unknown;
  endsAt?: unknown;
  running?: unknown;
  cycles?: unknown;
}

interface Task {
  id: number;
  text: string;
  est: number;
  done: number;
  finished: boolean;
}

interface HistoryEntry {
  id: string;
  type: 'focus' | 'break';
  kind?: 'short' | 'long';
  name: string;
  minutes: number;
  at: number;
}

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
  develop: boolean;
  dim: number;
  pick: { id: string; day: string } | null;
  rev?: number;
}

interface Shortcut {
  name: string;
  url: string;
}

interface HomePrefs {
  engine: EngineId;
  links: Shortcut[];
  clock24: boolean;
  newTab: boolean;
  showFocus: boolean;
  countName: string;
  countDate: string;
  seeded?: number | boolean;
}

// Document Picture-in-Picture (Chromium only), not yet in TypeScript's DOM types
interface DocumentPictureInPicture {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
}

declare global {
  interface Window {
    app?: App;
    webkitAudioContext?: typeof AudioContext;
    documentPictureInPicture?: DocumentPictureInPicture;
  }
}

// Elements the page is known to have; each lookup still allows for a missing one
const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

const ICONS = {
  play: `<svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="5,2 21,12 5,22"/></svg>`,
  pause: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="2" width="6" height="20"/><rect x="14" y="2" width="6" height="20"/></svg>`,
  expand: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/></svg>`,
  collapse: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h5V3M21 8h-5V3M3 16h5v5M21 16h-5v5"/></svg>`
};

// On time, observation and not knowing; a new one each time a session starts
const QUOTES: readonly (readonly [string, string])[] = [
  ['The distinction between past, present and future is only a stubbornly persistent illusion.', 'Albert Einstein'],
  ['The beginning is the end, and the end is the beginning.', 'Dark'],
  ['What we know is a drop. What we don’t know is an ocean.', 'Dark, after Isaac Newton'],
  ['The question isn’t where, but when.', 'Dark'],
  ['I think I can safely say that nobody understands quantum mechanics.', 'Richard Feynman'],
  ['What we observe is not nature itself, but nature exposed to our method of questioning.', 'Werner Heisenberg'],
  ['The eternal mystery of the world is its comprehensibility.', 'Albert Einstein'],
  ['Time is what keeps everything from happening at once.', 'Ray Cummings'],
  ['Everything is connected.', 'Dark'],
  ['Imagination is more important than knowledge.', 'Albert Einstein'],
  ['Nothing in life is to be feared, it is only to be understood.', 'Marie Curie'],
  ['Look up at the stars and not down at your feet.', 'Stephen Hawking']
];

const SETTINGS_KEY = '0bsidian_settings_v2';
const TIMER_KEY = '0bsidian_timer_v2';
const HISTORY_KEY = '0bsidian_history_v2';
const TASKS_KEY = '0bsidian_tasks_v3';
const SOUND_KEY = '0bsidian_sound_v1';
const SCENE_KEY = '0bsidian_scene';
const WALL_KEY = '0bsidian_wallpaper_v1';
const WALL_STATS_KEY = '0bsidian_wall_stats_v1';
const LOOK_KEY = '0bsidian_look_v1'; // last picture's look, applied by boot.js before first paint
const HOME_KEY = '0bsidian_home_v1';
// Data from the previous version of the site
const LEGACY_KEYS = [
  'lt-ai-history', 'lt-chat-threads', '0bsidian_pet_id', '0bsidian_pomo_state_v1', '0bsidian_pomo_stats',
  '0bsidian_pomo_names_v1', '0bsidian_pomo_settings_v1', '0bsidian_pomo_log_v1', '0bsidian_sound_enabled',
  '0bsidian_timer_mode', '0bsidian_break_tags_v1', '0bsidian_todos_v2'
];

const DARK_PHOTO_LUM = 0.09; // mean relative luminance below this counts as a dark picture
const LIGHT_UI_LUM = 0.28;   // above this, after dimming, the page switches to dark text
const DEVELOP_FADE_MS = 2100; // matches the opacity transition on the sharp print

const DEFAULT_SETTINGS: Readonly<Settings> = {
  focus: 25,
  shortBreak: 5,
  longBreak: 15,
  longEvery: 4,
  autoBreak: false,
  autoFocus: false,
  goal: 240,
  bell: true,
  tick: false,
  notify: false
};

const MODES: Record<ModeId, { label: string; setting: NumberSettingKey }> = {
  pomodoro:   { label: 'focus',       setting: 'focus' },
  shortBreak: { label: 'short break', setting: 'shortBreak' },
  longBreak:  { label: 'long break',  setting: 'longBreak' }
};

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

// Saved settings, with anything missing or broken replaced by its default
function loadSettings(): Settings {
  const saved = Store.get(SETTINGS_KEY, {});
  const settings: Settings = { ...DEFAULT_SETTINGS };
  if (!saved || typeof saved !== 'object') return settings;
  const fields = fieldsOf(saved);
  const values: Record<SettingKey, number | boolean> = settings;
  for (const key of Object.keys(DEFAULT_SETTINGS) as SettingKey[]) {
    const value = fields[key];
    if (typeof DEFAULT_SETTINGS[key] === 'boolean') { if (typeof value === 'boolean') values[key] = value; }
    else if (typeof value === 'number' && Number.isFinite(value) && value > 0) values[key] = value;
  }
  return settings;
}

function siteConfirm(message: string, { yes = 'yes' }: { yes?: string } = {}): Promise<boolean> {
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
    overlay.classList.add('open');
    overlay.setAttribute('aria-hidden', 'false');
    setTimeout(() => yesBtn.focus(), 50);

    const cleanup = (result: boolean): void => {
      overlay.classList.remove('open');
      overlay.setAttribute('aria-hidden', 'true');
      overlay.inert = true;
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

  static fmtMinutes(mins: number): string {
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }

  static fmtClockTime(ts: number): string {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
}

class Quotes {
  static index = Math.floor(Math.random() * QUOTES.length);

  static show(): void {
    const [text, by] = QUOTES[this.index];
    const textEl = document.getElementById('quoteText');
    const byEl = document.getElementById('quoteBy');
    if (textEl) textEl.textContent = text;
    if (byEl) byEl.textContent = by;
  }

  static next(): void {
    this.index = (this.index + 1) % QUOTES.length;
    this.show();
  }
}

// ── Audio ────────────────────────────────────────────────────────────────────

// One AudioContext for the bell and the focus sounds. Browsers only let it start
// after the visitor has interacted with the page.
const AudioHub: { ctx: AudioContext | null; get(): AudioContext | null } = {
  ctx: null,
  get() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      this.ctx = new Ctx();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }
};

const Chime = {
  // A soft three-note arpeggio
  bell(): void {
    const ctx = AudioHub.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    [[659.25, 0], [987.77, 0.18], [1318.51, 0.36]].forEach(([freq, delay]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + delay);
      gain.gain.exponentialRampToValueAtTime(0.22, t + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + 2.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t + delay);
      osc.stop(t + delay + 2.3);
    });
  },

  tick(): void {
    const ctx = AudioHub.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1200, t);
    osc.frequency.exponentialRampToValueAtTime(400, t + 0.012);
    gain.gain.setValueAtTime(0.05, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.02);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.02);
  }
};

const SOUNDS: Record<SoundId, { label: string; note: string }> = {
  off:   { label: 'Silence',     note: 'nothing but the bell' },
  rain:  { label: 'Rain',        note: 'steady, soft' },
  waves: { label: 'Waves',       note: 'a slow swell' },
  fan:   { label: 'Fan',         note: 'a low hum' },
  brown: { label: 'Brown noise', note: 'deep' },
  pink:  { label: 'Pink noise',  note: 'even' }
};

// Focus sounds, synthesised from noise so there is nothing to download
class Ambience {
  app: App;
  type: SoundId;
  volume: number;
  focusOnly: boolean;
  buffers: Partial<Record<'pink' | 'brown', AudioBuffer>> = {};
  graph: { out: GainNode; nodes: AudioScheduledSourceNode[] } | null = null;
  previewTimer: number | undefined = undefined;
  list: HTMLElement | null;
  volumeEl: HTMLInputElement | null;
  volumeVal: HTMLElement | null;
  focusOnlyEl: HTMLInputElement | null;
  navBtn: HTMLElement | null;

  constructor(app: App) {
    this.app = app;
    const saved = fieldsOf(Store.get(SOUND_KEY, {}));
    this.type = isKey(SOUNDS, saved.type) ? saved.type : 'off';
    this.volume = typeof saved.volume === 'number' && Number.isFinite(saved.volume) ? saved.volume : 50;
    this.focusOnly = !!saved.focusOnly;

    this.list = byId('soundList');
    this.volumeEl = byId<HTMLInputElement>('soundVolume');
    this.volumeVal = byId('soundVolumeVal');
    this.focusOnlyEl = byId<HTMLInputElement>('soundFocusOnly');
    this.navBtn = byId('soundsBtn');

    (Object.entries(SOUNDS) as [SoundId, typeof SOUNDS[SoundId]][]).forEach(([id, sound]) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.className = 'sound-option';
      btn.dataset.sound = id;
      const name = document.createElement('span');
      name.className = 'sound-name';
      name.textContent = sound.label;
      const note = document.createElement('span');
      note.className = 'sound-note';
      note.textContent = sound.note;
      btn.append(name, note);
      btn.addEventListener('click', () => this.select(id));
      li.appendChild(btn);
      this.list?.appendChild(li);
    });

    const volumeEl = this.volumeEl, focusOnlyEl = this.focusOnlyEl;
    volumeEl?.addEventListener('input', () => this.setVolume(parseInt(volumeEl.value, 10)));
    focusOnlyEl?.addEventListener('change', () => {
      this.focusOnly = focusOnlyEl.checked;
      this.save();
      this.sync();
    });
    this.syncUI();
  }

  save(): void {
    Store.set(SOUND_KEY, { type: this.type, volume: this.volume, focusOnly: this.focusOnly });
  }

  select(type: SoundId): void {
    this.type = type;
    this.save();
    clearTimeout(this.previewTimer);
    if (type === 'off') {
      this.stop();
    } else {
      this.play();
      // With "only while focusing" on, a pick outside a session is a short preview
      if (!this.shouldPlay()) this.previewTimer = setTimeout(() => this.sync(), 4000);
    }
    this.syncUI();
  }

  shouldPlay(): boolean {
    return this.type !== 'off' && (!this.focusOnly || !!this.app.timer?.isFocusRunning());
  }

  // Follow the timer: called whenever it starts, pauses or changes phase
  sync(): void {
    const want = this.shouldPlay();
    if (want && !this.graph && AudioHub.ctx) this.play();
    else if (!want && this.graph) this.stop();
  }

  level(): number {
    return Math.pow(this.volume / 100, 2) * 0.9;
  }

  setVolume(v: number): void {
    this.volume = v;
    this.save();
    // A graph only exists once the audio context does
    if (this.graph && AudioHub.ctx) this.graph.out.gain.setTargetAtTime(this.level(), AudioHub.ctx.currentTime, 0.1);
    this.syncUI();
  }

  buffer(ctx: AudioContext, color: 'pink' | 'brown'): AudioBuffer {
    const cached = this.buffers[color];
    if (cached) return cached;
    const length = ctx.sampleRate * 6;
    const buf = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        if (color === 'pink') {
          // Paul Kellet's pink noise filter
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.969 * b2 + white * 0.153852;
          b3 = 0.8665 * b3 + white * 0.3104856;
          b4 = 0.55 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.016898;
          d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
          b6 = white * 0.115926;
        } else {
          last = (last + 0.02 * white) / 1.02;
          d[i] = last * 3.5;
        }
      }
      // Pull the ends together so the loop has no click
      const drift = d[length - 1] - d[0];
      for (let i = 0; i < length; i++) d[i] -= drift * (i / (length - 1));
    }
    this.buffers[color] = buf;
    return buf;
  }

  play(): void {
    const ctx = AudioHub.get();
    if (!ctx) return;
    this.stop(true);
    const out = ctx.createGain();
    out.gain.value = 0;
    out.connect(ctx.destination);
    const nodes: AudioScheduledSourceNode[] = [];
    const source = (color: 'pink' | 'brown'): AudioBufferSourceNode => {
      const src = ctx.createBufferSource();
      src.buffer = this.buffer(ctx, color);
      src.loop = true;
      src.start();
      nodes.push(src);
      return src;
    };
    const filter = (type: BiquadFilterType, freq: number, q?: number): BiquadFilterNode => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      if (q) f.Q.value = q;
      return f;
    };
    const gain = (v: number): GainNode => {
      const g = ctx.createGain();
      g.gain.value = v;
      return g;
    };

    switch (this.type) {
      case 'rain':
        source('pink').connect(filter('highpass', 400)).connect(filter('lowpass', 8000)).connect(gain(0.9)).connect(out);
        break;
      case 'waves': {
        const swell = gain(0.5);
        const lowpass = filter('lowpass', 600);
        source('brown').connect(lowpass).connect(swell).connect(out);
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 0.085;
        lfo.connect(gain(0.42)).connect(swell.gain);
        lfo.connect(gain(350)).connect(lowpass.frequency);
        lfo.start();
        nodes.push(lfo);
        break;
      }
      case 'fan':
        source('brown').connect(filter('lowpass', 380)).connect(gain(1)).connect(out);
        source('pink').connect(filter('bandpass', 900, 0.6)).connect(gain(0.08)).connect(out);
        break;
      case 'brown':
        source('brown').connect(gain(0.9)).connect(out);
        break;
      case 'pink':
        source('pink').connect(gain(0.4)).connect(out);
        break;
      default:
        out.disconnect();
        return;
    }
    out.gain.setTargetAtTime(this.level(), ctx.currentTime, 0.6);
    this.graph = { out, nodes };
    this.syncUI();
  }

  stop(immediate = false): void {
    if (!this.graph) return;
    const { out, nodes } = this.graph;
    this.graph = null;
    const t = out.context.currentTime; // the one AudioHub context
    out.gain.cancelScheduledValues(t);
    out.gain.setTargetAtTime(0, t, immediate ? 0.03 : 0.3);
    setTimeout(() => {
      nodes.forEach(n => { try { n.stop(); } catch {} });
      out.disconnect();
    }, immediate ? 150 : 1500);
    this.syncUI();
  }

  syncUI(): void {
    this.list?.querySelectorAll<HTMLElement>('.sound-option').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.sound === this.type));
    });
    if (this.volumeEl) this.volumeEl.value = String(this.volume);
    if (this.volumeVal) this.volumeVal.textContent = String(this.volume);
    if (this.focusOnlyEl) this.focusOnlyEl.checked = this.focusOnly;
    if (this.navBtn) this.navBtn.textContent = this.graph ? `sounds · ${SOUNDS[this.type].label.toLowerCase()}` : 'sounds';
  }
}

// ── Timer ────────────────────────────────────────────────────────────────────

class Timer {
  app: App;
  settings: Settings;
  mode: ModeId;
  cycles: number; // focus sessions since the last long break
  running = false;
  endsAt: number | null = null;
  intervalId: number | undefined = undefined;
  timeLeft: number;
  span: number; // length of the phase on the clock; a changed setting applies from the next one
  baseTitle: string;
  lastDevelop: number | null = null;
  developTimer: number | undefined = undefined;
  el: {
    root: HTMLElement;
    app: HTMLElement | null;
    timer: HTMLElement | null;
    modes: NodeListOf<HTMLElement>;
    digits: HTMLElement | null;
    phaseName: HTMLElement | null;
    cycleText: HTMLElement | null;
    phaseTask: HTMLElement | null;
    startBtn: HTMLElement | null;
    startIcon: HTMLElement | null;
    startLabel: HTMLElement | null;
    resetBtn: HTMLElement | null;
    skipBtn: HTMLElement | null;
    progress: HTMLElement | null;
    viewTimer: HTMLElement | null;
    notifyHint: HTMLElement | null;
  };

  constructor(app: App) {
    this.app = app;
    this.settings = loadSettings();
    const saved: SavedTimer = fieldsOf(Store.get(TIMER_KEY, {}));
    this.mode = isKey(MODES, saved.mode) ? saved.mode : 'pomodoro';
    this.cycles = Number.isInteger(saved.cycles) ? saved.cycles as number : 0;
    this.timeLeft = this.length(this.mode);
    this.span = this.timeLeft;
    this.baseTitle = document.title;

    this.el = {
      root: document.documentElement,
      app: byId('app'),
      timer: document.querySelector<HTMLElement>('.timer'),
      modes: document.querySelectorAll<HTMLElement>('.mode'),
      digits: byId('timerDigits'),
      phaseName: byId('phaseName'),
      cycleText: byId('cycleText'),
      phaseTask: byId('phaseTask'),
      startBtn: byId('startBtn'),
      startIcon: byId('startIcon'),
      startLabel: byId('startLabel'),
      resetBtn: byId('resetBtn'),
      skipBtn: byId('skipBtn'),
      progress: byId('progressFill'),
      viewTimer: byId('viewTimer'),
      notifyHint: byId('notifyHint')
    };

    this.bindControls();
    this.bindSettings();
    this.restore(saved);
    this.render();
  }

  length(mode: ModeId): number {
    return this.settings[MODES[mode].setting] * 60;
  }

  get started(): boolean {
    return this.running || this.timeLeft < this.span;
  }

  isFocusRunning(): boolean {
    return this.running && this.mode === 'pomodoro';
  }

  save(): void {
    Store.set(TIMER_KEY, {
      mode: this.mode,
      timeLeft: this.timeLeft,
      span: this.span,
      endsAt: this.running ? this.endsAt : null,
      running: this.running,
      cycles: this.cycles
    });
  }

  restore(saved: SavedTimer): void {
    const span = typeof saved.span === 'number' && Number.isFinite(saved.span) && saved.span > 0 ? saved.span : this.length(this.mode);
    if (saved.running && typeof saved.endsAt === 'number') {
      const left = Math.ceil((saved.endsAt - Date.now()) / 1000);
      this.span = Math.max(span, left);
      if (left > 0) {
        this.timeLeft = left;
        this.endsAt = saved.endsAt;
        this.running = true;
        this.intervalId = setInterval(() => this.tick(), 1000);
      } else {
        // Finished while the page was closed: log it at the time it ended
        this.timeLeft = 0;
        this.complete({ restored: true, at: saved.endsAt });
      }
    } else if (typeof saved.timeLeft === 'number' && Number.isFinite(saved.timeLeft) && saved.timeLeft > 0 && saved.timeLeft < span) {
      // Paused part-way through
      this.timeLeft = saved.timeLeft;
      this.span = span;
    }
  }

  bindControls(): void {
    this.el.startBtn?.addEventListener('click', () => this.toggle());
    this.el.skipBtn?.addEventListener('click', () => this.skip());
    this.el.resetBtn?.addEventListener('click', () => this.confirmReset());

    this.el.modes.forEach(btn => {
      btn.addEventListener('click', async () => {
        const mode = btn.dataset.mode;
        // Every mode button names a mode; setMode ignores anything else, as before
        if (mode === this.mode || !isKey(MODES, mode)) return;
        if (this.running && !(await siteConfirm(`Switch to ${MODES[mode].label}? This stops the current timer.`))) return;
        this.setMode(mode);
      });
    });
  }

  bindSettings(): void {
    document.querySelectorAll<HTMLInputElement>('[data-setting]').forEach(input => {
      const key = input.dataset.setting;
      if (!isKey(DEFAULT_SETTINGS, key)) return;
      const isCheckbox = input.type === 'checkbox';
      input.addEventListener(isCheckbox ? 'change' : 'input', () => {
        this.set(key, isCheckbox ? input.checked : parseInt(input.value, 10));
      });
    });

    const notifyEl = byId<HTMLInputElement>('setNotify');
    notifyEl?.addEventListener('change', async () => {
      if (notifyEl.checked) {
        if (!('Notification' in window)) {
          notifyEl.checked = false;
          this.setNotifyHint('This browser can\'t show notifications.');
          return;
        }
        let permission = Notification.permission;
        if (permission === 'default') permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          notifyEl.checked = false;
          this.setNotifyHint('Notifications are blocked for this site. Allow them in your browser\'s site settings, then turn this on again.');
          return;
        }
      }
      this.set('notify', notifyEl.checked);
    });

    this.syncSettingsUI();
  }

  setNotifyHint(text: string): void {
    if (this.el.notifyHint) this.el.notifyHint.textContent = text;
  }

  syncSettingsUI(): void {
    document.querySelectorAll<HTMLInputElement>('[data-setting]').forEach(input => {
      const key = input.dataset.setting;
      const value = isKey(this.settings, key) ? this.settings[key] : undefined;
      if (input.type === 'checkbox') input.checked = !!value;
      else input.value = String(value);
    });
    document.querySelectorAll<HTMLElement>('[data-value]').forEach(el => {
      const key = el.dataset.value;
      el.textContent = key === 'goal' ? DOMUtils.fmtMinutes(this.settings.goal) : String(isKey(this.settings, key) ? this.settings[key] : undefined);
    });
    const notifyEl = byId<HTMLInputElement>('setNotify');
    if (notifyEl) notifyEl.checked = this.settings.notify && 'Notification' in window && Notification.permission === 'granted';
  }

  set<K extends SettingKey>(key: K, value: Settings[K]): void {
    this.settings[key] = value;
    Store.set(SETTINGS_KEY, this.settings);
    if (MODES[this.mode].setting === key && !this.started) this.timeLeft = this.span = this.length(this.mode);
    this.syncSettingsUI();
    this.render();
    if (key === 'goal') History.render();
    this.app.tasks?.renderSummary();
  }

  toggle(): void {
    this.running ? this.pause() : this.start();
  }

  start({ auto = false }: { auto?: boolean } = {}): void {
    if (this.running) return;
    if (!auto) AudioHub.get();
    if (this.timeLeft <= 0) this.timeLeft = this.span = this.length(this.mode);
    if (this.timeLeft === this.span) Quotes.next();
    this.running = true;
    this.endsAt = Date.now() + this.timeLeft * 1000;
    clearInterval(this.intervalId);
    this.intervalId = setInterval(() => this.tick(), 1000);
    this.save();
    this.render();
  }

  pause(): void {
    if (!this.running) return;
    this.timeLeft = Math.max(0, Math.ceil(((this.endsAt ?? 0) - Date.now()) / 1000));
    this.running = false;
    this.endsAt = null;
    clearInterval(this.intervalId);
    this.save();
    this.render();
  }

  async confirmReset(): Promise<void> {
    if (!this.started) return;
    if (this.mode === 'pomodoro' && !(await siteConfirm('Reset this focus session? It won\'t be logged.'))) return;
    this.reset();
  }

  reset(): void {
    this.running = false;
    this.endsAt = null;
    clearInterval(this.intervalId);
    this.timeLeft = this.span = this.length(this.mode);
    this.save();
    this.render();
  }

  setMode(mode: ModeId, { autoStart = false }: { autoStart?: boolean } = {}): void {
    if (!MODES[mode]) return;
    if (this.mode === 'longBreak' && mode === 'pomodoro') this.cycles = 0;
    clearInterval(this.intervalId);
    this.running = false;
    this.endsAt = null;
    this.mode = mode;
    this.timeLeft = this.span = this.length(mode);
    this.save();
    this.render();
    if (autoStart) this.start({ auto: true });
  }

  // Move on without logging the current phase
  skip(): void {
    const wasRunning = this.running;
    this.setMode(this.mode === 'pomodoro' ? 'shortBreak' : 'pomodoro', { autoStart: wasRunning });
  }

  tick(): void {
    // Only called while running, when endsAt is set
    const endsAt = this.endsAt ?? 0;
    this.timeLeft = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    if (this.mode === 'pomodoro' && this.settings.tick && !document.hidden) Chime.tick();
    if (this.timeLeft <= 0) {
      // A sleeping laptop wakes up late: log the session when it really ended
      this.complete({ at: Math.min(Date.now(), endsAt) });
      return;
    }
    this.renderTime();
    if (this.timeLeft % 5 === 0) this.save();
  }

  // restored: the phase ended while the page was closed, so no bell, notification or auto-start
  complete({ restored = false, at = Date.now() }: { restored?: boolean; at?: number } = {}): void {
    clearInterval(this.intervalId);
    this.running = false;
    this.endsAt = null;
    if (!restored && this.settings.bell) Chime.bell();
    const minutes = Math.max(1, Math.round(this.span / 60));

    if (this.mode === 'pomodoro') {
      this.cycles++;
      const task = this.app.tasks?.creditActive();
      History.add({ type: 'focus', name: task || 'focus', minutes, at });
      const long = this.cycles >= this.settings.longEvery;
      const next = long ? `${this.settings.longBreak}-minute long break` : `${this.settings.shortBreak}-minute break`;
      if (!restored) {
        this.app.toast('Observed.', `${minutes} minute${minutes === 1 ? '' : 's'}${task ? ` on ${task}` : ' of focus'}. Time for a ${next}.`);
        this.app.notify('Focus session done', `Time for a ${next}.`);
      }
      this.setMode(long ? 'longBreak' : 'shortBreak', { autoStart: !restored && this.settings.autoBreak });
    } else {
      const long = this.mode === 'longBreak';
      History.add({
        type: 'break',
        kind: long ? 'long' : 'short',
        name: MODES[this.mode].label,
        minutes,
        at
      });
      if (!restored) {
        this.app.toast('Back to the present.', this.settings.autoFocus ? 'The next focus session has started.' : 'The next focus session is ready when you are.');
        this.app.notify('Break over', 'Ready for the next focus session?');
      }
      this.setMode('pomodoro', { autoStart: !restored && this.settings.autoFocus });
    }
  }

  clockText(): string {
    const mins = Math.floor(this.timeLeft / 60);
    const secs = this.timeLeft % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  startLabel(): string {
    if (this.running) return 'pause';
    return this.timeLeft < this.span ? 'resume' : 'start';
  }

  phaseLabel(): string {
    if (this.mode !== 'pomodoro') return MODES[this.mode].label;
    return this.app.tasks?.activeText() || 'focus';
  }

  cycleLabel(): string {
    const every = this.settings.longEvery;
    if (this.mode === 'pomodoro') return `session ${Math.min(this.cycles + 1, every)} of ${every}`;
    if (this.mode === 'longBreak') return `${every} of ${every} done`;
    return `${Math.min(this.cycles, every)} of ${every} done`;
  }

  // The picture resolves from grey to colour over a focus session, in 1% steps
  updateDevelop(): void {
    const root = this.el.root;
    const enabled = this.app.wallpaper?.prefs.develop !== false;
    const inSession = this.mode === 'pomodoro' && this.started;
    if (!enabled || !inSession) {
      if (this.lastDevelop !== 1) {
        this.lastDevelop = 1;
        root.style.setProperty('--develop', '1');
        // Keep the soft print underneath until the sharp one has faded back in
        clearTimeout(this.developTimer);
        this.developTimer = setTimeout(() => root.removeAttribute('data-developing'), DEVELOP_FADE_MS);
      }
      return;
    }
    clearTimeout(this.developTimer);
    root.setAttribute('data-developing', '');
    const step = Math.max(0, Math.floor((1 - this.timeLeft / this.span) * 100) / 100);
    if (step !== this.lastDevelop) {
      this.lastDevelop = step;
      root.style.setProperty('--develop', step.toFixed(2));
    }
  }

  renderTime(): void {
    const text = this.clockText();
    DOMUtils.setDigits(this.el.digits, text);
    const elapsed = Math.max(0, 1 - this.timeLeft / this.span);
    if (this.el.progress) this.el.progress.style.width = `${(elapsed * 100).toFixed(2)}%`;
    document.title = this.running ? `(${text}) 0bsidian` : this.baseTitle;
    if (this.el.viewTimer) {
      this.el.viewTimer.hidden = !this.running;
      this.el.viewTimer.textContent = this.running ? text : '';
    }
    this.updateDevelop();
    this.app.tabIcon?.render(this);
    this.app.popout?.render();
  }

  render(): void {
    const rest = this.mode !== 'pomodoro';
    this.el.root.dataset.phase = rest ? 'rest' : 'focus';
    this.el.timer?.classList.toggle('is-rest', rest);
    this.el.timer?.classList.toggle('is-running', this.running);
    this.el.app?.classList.toggle('is-running', this.running);

    this.el.modes.forEach(btn => btn.setAttribute('aria-selected', String(btn.dataset.mode === this.mode)));
    if (this.el.phaseName) this.el.phaseName.textContent = MODES[this.mode].label;
    if (this.el.cycleText) this.el.cycleText.textContent = this.cycleLabel();

    const task = this.app.tasks?.activeText();
    if (this.el.phaseTask) {
      this.el.phaseTask.textContent = task || 'pick a task';
      this.el.phaseTask.classList.toggle('is-empty', !task);
    }

    const label = this.startLabel();
    if (this.el.startIcon) this.el.startIcon.innerHTML = this.running ? ICONS.pause : ICONS.play;
    if (this.el.startLabel) this.el.startLabel.textContent = label;
    if (this.el.startBtn) this.el.startBtn.title = `${label.charAt(0).toUpperCase()}${label.slice(1)} (Space)`;

    this.renderTime();
    this.app.onTimerChange?.();
  }
}

// ── Tasks ────────────────────────────────────────────────────────────────────

class Tasks {
  app: App;
  items: Task[];
  activeId: number | null;
  est = 1;
  form: HTMLFormElement | null;
  input: HTMLInputElement | null;
  estVal: HTMLElement | null;
  list: HTMLElement | null;
  summary: HTMLElement | null;
  clearBtn: HTMLElement | null;

  constructor(app: App) {
    this.app = app;
    const saved = fieldsOf(Store.get(TASKS_KEY, {}));
    this.items = Array.isArray(saved.items)
      ? saved.items.filter((t): t is Task => !!t && typeof t.text === 'string')
      : [];
    // Ids are numbers; anything else could never match a task
    this.activeId = typeof saved.activeId === 'number' ? saved.activeId : null;

    this.form = byId<HTMLFormElement>('taskForm');
    this.input = byId<HTMLInputElement>('taskInput');
    this.estVal = byId('taskEst');
    this.list = byId('taskList');
    this.summary = byId('taskSummary');
    this.clearBtn = byId('clearFinishedBtn');

    const input = this.input;
    this.form?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!input) return; // the form always has its input
      const text = input.value.trim();
      if (!text) return;
      this.add(text, this.est);
      input.value = '';
      this.est = 1;
      this.renderEst();
    });
    document.getElementById('taskEstDown')?.addEventListener('click', () => { this.est = Math.max(1, this.est - 1); this.renderEst(); });
    document.getElementById('taskEstUp')?.addEventListener('click', () => { this.est = Math.min(20, this.est + 1); this.renderEst(); });
    this.clearBtn?.addEventListener('click', () => this.clearFinished());

    this.renderEst();
    this.render();
  }

  save(): void {
    Store.set(TASKS_KEY, { items: this.items, activeId: this.activeId });
  }

  changed(): void {
    this.save();
    this.render();
    this.app.timer?.render();
  }

  renderEst(): void {
    if (this.estVal) this.estVal.textContent = String(this.est);
  }

  add(text: string, est: number): void {
    const task: Task = { id: Date.now(), text, est, done: 0, finished: false };
    this.items.push(task);
    if (!this.active()) this.activeId = task.id;
    this.changed();
  }

  find(id: number | null): Task | undefined {
    return this.items.find(t => t.id === id);
  }

  active(): Task | null {
    const task = this.find(this.activeId);
    return task && !task.finished ? task : null;
  }

  activeText(): string | null {
    return this.active()?.text || null;
  }

  // A focus session finished: count it towards the active task
  creditActive(): string | null {
    const task = this.active();
    if (!task) return null;
    task.done++;
    this.changed();
    return task.text;
  }

  setActive(id: number): void {
    const task = this.find(id);
    if (!task || task.finished) return;
    this.activeId = id;
    this.changed();
  }

  toggleFinished(id: number): void {
    const task = this.find(id);
    if (!task) return;
    task.finished = !task.finished;
    if (task.finished && this.activeId === id) {
      this.activeId = this.items.find(t => !t.finished)?.id ?? null;
    } else if (!task.finished && !this.active()) {
      this.activeId = id;
    }
    this.changed();
  }

  adjust(id: number, delta: number): void {
    const task = this.find(id);
    if (!task) return;
    task.est = Math.min(20, Math.max(1, task.est + delta));
    this.changed();
  }

  remove(id: number): void {
    this.items = this.items.filter(t => t.id !== id);
    if (this.activeId === id) this.activeId = this.items.find(t => !t.finished)?.id ?? null;
    this.changed();
  }

  clearFinished(): void {
    this.items = this.items.filter(t => !t.finished);
    this.changed();
  }

  render(): void {
    if (!this.list) return;
    const activeId = this.active()?.id;
    this.list.replaceChildren(...this.items.map(task => {
      const li = document.createElement('li');
      li.className = 'task';
      li.classList.toggle('is-active', task.id === activeId);
      li.classList.toggle('is-finished', task.finished);

      const text = document.createElement('button');
      text.className = 'task-text';
      text.textContent = task.text;
      text.title = task.finished ? '' : 'Work on this next';
      text.addEventListener('click', () => this.setActive(task.id));

      const count = document.createElement('span');
      count.className = 'task-count';
      const less = document.createElement('button');
      less.textContent = '−';
      less.setAttribute('aria-label', 'Fewer pomodoros');
      less.addEventListener('click', () => this.adjust(task.id, -1));
      const more = document.createElement('button');
      more.textContent = '+';
      more.setAttribute('aria-label', 'More pomodoros');
      more.addEventListener('click', () => this.adjust(task.id, 1));
      const tally = document.createElement('span');
      tally.textContent = `${task.done}/${task.est}`;
      tally.title = `${task.done} of ${task.est} pomodoros done`;
      count.append(less, tally, more);

      const check = document.createElement('button');
      check.className = 'task-check';
      check.setAttribute('role', 'checkbox');
      check.setAttribute('aria-checked', String(task.finished));
      check.setAttribute('aria-label', `Finished: ${task.text}`);
      check.textContent = task.finished ? '✓' : '';
      check.addEventListener('click', () => this.toggleFinished(task.id));

      const del = document.createElement('button');
      del.className = 'delete-btn';
      del.textContent = '×';
      del.setAttribute('aria-label', `Delete ${task.text}`);
      del.addEventListener('click', () => this.remove(task.id));

      li.append(text, count, check, del);
      return li;
    }));
    if (this.clearBtn) this.clearBtn.hidden = !this.items.some(t => t.finished);
    this.renderSummary();
  }

  // Pomodoros left and a rough finish time, counting the breaks in between
  renderSummary(): void {
    if (!this.summary) return;
    const open = this.items.filter(t => !t.finished);
    const left = open.reduce((n, t) => n + Math.max(0, t.est - t.done), 0);
    if (this.items.length === 0) {
      this.summary.textContent = '';
      return;
    }
    if (left === 0) {
      this.summary.textContent = open.length ? 'Estimates used up. Add pomodoros to a task to plan more.' : 'All done.';
      return;
    }
    const s = this.app.timer?.settings || loadSettings();
    let cycles = this.app.timer?.cycles || 0;
    let minutes = left * s.focus;
    for (let i = 1; i < left; i++) {
      cycles++;
      if (cycles >= s.longEvery) { minutes += s.longBreak; cycles = 0; }
      else minutes += s.shortBreak;
    }
    const finish = DOMUtils.fmtClockTime(Date.now() + minutes * 60000);
    this.summary.textContent = `${left} pomodoro${left === 1 ? '' : 's'} left, done around ${finish}`;
  }
}

// ── History and stats ────────────────────────────────────────────────────────

// Named after the stats it keeps; this module's own class, not the browser's History
class History {
  static MAX = 300;

  // Entries were saved by this site; their fields are trusted as before
  static load(): HistoryEntry[] {
    const log = Store.get(HISTORY_KEY, []);
    return Array.isArray(log) ? log : [];
  }

  static save(log: HistoryEntry[]): void {
    Store.set(HISTORY_KEY, log);
  }

  static isToday(ts: number): boolean {
    return new Date(ts).toDateString() === new Date().toDateString();
  }

  static focusMinutesToday(log: HistoryEntry[]): number {
    return log.filter(e => e.type === 'focus' && this.isToday(e.at)).reduce((n, e) => n + e.minutes, 0);
  }

  static add(entry: Omit<HistoryEntry, 'id'>): void {
    const log = this.load();
    const before = this.focusMinutesToday(log);
    log.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ...entry });
    if (log.length > this.MAX) log.length = this.MAX;
    this.save(log);
    const goal = loadSettings().goal;
    const after = this.focusMinutesToday(log);
    if (before < goal && after >= goal) {
      window.app?.toast?.('Daily goal reached.', `${DOMUtils.fmtMinutes(after)} of focus today.`);
    }
    this.render();
  }

  static remove(id: string): void {
    this.save(this.load().filter(e => e.id !== id));
    this.render();
  }

  static clear(): void {
    this.save([]);
    this.render();
  }

  static fmtWhen(ts: number): string {
    const d = new Date(ts);
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const time = DOMUtils.fmtClockTime(ts);
    if (d.toDateString() === now.toDateString()) return time;
    if (d.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
    return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
  }

  // Consecutive days with a focus session, counting back from today (or yesterday)
  static streak(log: HistoryEntry[]): number {
    const days = new Set(log.filter(e => e.type === 'focus').map(e => new Date(e.at).toDateString()));
    const day = new Date();
    if (!days.has(day.toDateString())) day.setDate(day.getDate() - 1);
    let n = 0;
    while (days.has(day.toDateString())) {
      n++;
      day.setDate(day.getDate() - 1);
    }
    return n;
  }

  static render(): void {
    const log = this.load();
    const setText = (id: string, v: string | number): void => { const el = byId(id); if (el) el.textContent = String(v); };
    const today = log.filter(e => this.isToday(e.at));
    const focus = today.filter(e => e.type === 'focus');
    const focusMin = focus.reduce((n, e) => n + e.minutes, 0);
    const goal = loadSettings().goal;

    // Counts beside the phase names
    ([
      ['countFocus', focus.length],
      ['countShort', today.filter(e => e.kind === 'short').length],
      ['countLong', today.filter(e => e.kind === 'long').length]
    ] as const).forEach(([id, n]) => {
      const el = byId(id);
      if (!el) return;
      el.textContent = String(n);
      el.toggleAttribute('data-zero', n === 0);
    });

    const todayText = byId('todayText');
    if (todayText) {
      todayText.textContent = `${DOMUtils.fmtMinutes(focusMin)} / ${DOMUtils.fmtMinutes(goal)}`;
      todayText.classList.toggle('is-met', focusMin >= goal);
    }
    setText('goalText', `${DOMUtils.fmtMinutes(focusMin)} of ${DOMUtils.fmtMinutes(goal)}`);
    const fill = byId('goalFill');
    if (fill) fill.style.width = `${Math.min(100, (focusMin / goal) * 100).toFixed(1)}%`;

    setText('statFocus', DOMUtils.fmtMinutes(focusMin));
    setText('statSessions', focus.length);
    setText('statStreak', this.streak(log));

    // Today's worldline: every session on a 24-hour line
    const strip = byId('dayStrip');
    if (strip) {
      const DAY = 86400000;
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      const start0 = midnight.getTime();
      const pct = (ms: number): string => `${(((ms - start0) / DAY) * 100).toFixed(3)}%`;
      const segs = today.map(e => {
        const start = Math.max(start0, e.at - e.minutes * 60000);
        const seg = document.createElement('span');
        seg.className = e.type === 'break' ? 'day-seg day-seg--break' : 'day-seg';
        seg.style.left = pct(start);
        seg.style.width = `${(((e.at - start) / DAY) * 100).toFixed(3)}%`;
        seg.title = `${e.name} · ${e.minutes}m`;
        return seg;
      });
      const now = document.createElement('span');
      now.className = 'day-now';
      now.style.left = pct(Date.now());
      strip.replaceChildren(...segs, now);
    }

    setText('historyCount', log.length);
    const list = byId('historyList');
    if (!list) return;
    list.replaceChildren(...log.map(entry => {
      const li = document.createElement('li');
      li.className = entry.type === 'break' ? 'history-item history-item--break' : 'history-item';
      const dot = document.createElement('span');
      dot.className = 'history-dot';
      const name = document.createElement('span');
      name.className = 'history-name';
      name.textContent = entry.name;
      const meta = document.createElement('span');
      meta.className = 'history-meta';
      meta.textContent = `${entry.minutes}m · ${this.fmtWhen(entry.at)}`;
      const del = document.createElement('button');
      del.className = 'delete-btn';
      del.textContent = '×';
      del.setAttribute('aria-label', `Remove ${entry.name}`);
      del.addEventListener('click', () => this.remove(entry.id));
      li.append(dot, name, meta, del);
      return li;
    }));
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
  onChange: (() => void) | null = null;
  loadedDay?: string | null; // the day the lists were fetched
  els: {
    sources: NodeListOf<HTMLInputElement>;
    dark: HTMLInputElement | null;
    develop: HTMLInputElement | null;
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
      source: 'apod', preferDark: false, develop: true, dim: 20, pick: null,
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
      develop: byId<HTMLInputElement>('wallDevelop'),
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
    const { dark, develop, dim } = this.els;
    dark?.addEventListener('change', () => {
      this.prefs.preferDark = dark.checked;
      this.prefs.pick = null;
      this.savePrefs();
      this.refresh();
    });
    develop?.addEventListener('change', () => {
      this.prefs.develop = develop.checked;
      this.savePrefs();
      this.onChange?.();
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
    if (this.els.develop) this.els.develop.checked = this.prefs.develop;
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
    this.onChange?.();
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
    this.onChange?.();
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
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    setTimeout(() => el.querySelector<HTMLElement>('.panel-actions .btn--primary')?.focus(), 50);
  }

  close(): void {
    if (!this.el) return;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.inert = true;
    this.returnFocus?.focus?.();
  }
}

// ── The browser tab's icon becomes a progress ring while a timer runs ────────

class TabIcon {
  // Every tab icon the page lists (ICO, PNG and SVG): each browser picks a different one,
  // so the progress ring replaces them all and puts each back afterwards
  links: { el: HTMLLinkElement; href: string | null; type: string | null }[];
  canvas: HTMLCanvasElement;
  key: string | null = null;

  constructor() {
    this.links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')].map((el) => ({
      el,
      href: el.getAttribute('href'),
      type: el.getAttribute('type'),
    }));
    this.canvas = document.createElement('canvas');
    this.canvas.width = 64;
    this.canvas.height = 64;
  }

  render(timer: Timer): void {
    if (!this.links.length) return;
    if (!timer.running) {
      if (this.key !== null) {
        for (const { el, href, type } of this.links) {
          if (type === null) el.removeAttribute('type');
          else el.setAttribute('type', type);
          if (href !== null) el.setAttribute('href', href);
        }
        this.key = null;
      }
      return;
    }
    const left = timer.timeLeft / timer.span;
    const rest = timer.mode !== 'pomodoro';
    const key = `${Math.round(left * 60)}:${rest}`;
    if (key === this.key) return;
    this.key = key;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#f2c94c';
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 64, 64);
    ctx.fillStyle = '#0e0e11';
    ctx.beginPath();
    ctx.arc(32, 32, 31, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.beginPath();
    ctx.arc(32, 32, 22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = rest ? '#d7d9de' : accent;
    ctx.beginPath();
    ctx.arc(32, 32, 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left);
    ctx.stroke();
    const ring = this.canvas.toDataURL('image/png');
    for (const { el } of this.links) {
      el.setAttribute('type', 'image/png');
      el.setAttribute('href', ring);
    }
  }
}

// ── Pop-out mini timer (Document Picture-in-Picture, Chromium browsers) ──────

class PopOut {
  app: App;
  win: Window | null = null;
  btn: HTMLElement | null;
  // The pop-out window's own elements, made when it opens
  label: HTMLElement | null = null;
  digits: HTMLElement | null = null;
  button: HTMLButtonElement | null = null;

  constructor(app: App) {
    this.app = app;
    this.btn = byId('popoutBtn');
    if (!PopOut.supported || !this.btn) return;
    this.btn.hidden = false;
    this.btn.addEventListener('click', () => this.toggle());
  }

  static get supported(): boolean {
    return 'documentPictureInPicture' in window;
  }

  async toggle(): Promise<void> {
    const pip = window.documentPictureInPicture;
    if (!pip) return;
    if (this.win) {
      this.win.close();
      return;
    }
    try {
      const win = await pip.requestWindow({ width: 300, height: 180 });
      const doc = win.document;
      const css = doc.createElement('link');
      css.rel = 'stylesheet';
      // Throws without a stylesheet on the page, which the catch below swallows, as before
      css.href = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')!.href;
      doc.head.append(css);
      doc.title = '0bsidian';
      doc.body.style.margin = '0';

      const wrap = doc.createElement('div');
      wrap.className = 'pip';
      const label = this.label = doc.createElement('p');
      label.className = 'phase-line';
      const digits = this.digits = doc.createElement('div');
      digits.className = 'timer-digits';
      const button = this.button = doc.createElement('button');
      button.className = 'start';
      button.addEventListener('click', () => this.app.timer.toggle());
      wrap.append(label, digits, button);
      doc.body.append(wrap);

      this.win = win;
      this.btn?.classList.add('is-on');
      win.addEventListener('pagehide', () => {
        this.win = null;
        this.btn?.classList.remove('is-on');
      });
      this.render();
    } catch {}
  }

  render(): void {
    if (!this.win || !this.label || !this.button) return;
    const root = this.win.document.documentElement;
    const main = document.documentElement;
    root.dataset.tone = main.dataset.tone;
    root.dataset.scene = main.dataset.scene;
    root.style.cssText = main.style.cssText;
    const timer = this.app.timer;
    this.label.textContent = timer.mode === 'pomodoro' ? timer.phaseLabel() : MODES[timer.mode].label;
    DOMUtils.setDigits(this.digits, timer.clockText());
    this.button.textContent = timer.startLabel();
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
// The login button: the owner's private dashboard, reachable only over his Tailscale network
const DASH_URL = 'https://start.lokeshtewari.uk/';
const MAX_SHORTCUTS = 12;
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

class Home {
  prefs: HomePrefs;
  onChange: (() => void) | null = null; // the app re-reads showFocus
  form: HTMLFormElement | null;
  input: HTMLInputElement | null;
  engineSelect: HTMLSelectElement | null;
  engineName: HTMLElement | null;
  list: HTMLElement | null;
  linkForm: HTMLFormElement | null;
  linkName: HTMLInputElement | null;
  linkUrl: HTMLInputElement | null;
  linkUrlHint: string | undefined;
  clock: {
    digits: HTMLElement | null;
    day: HTMLElement | null;
    date: HTMLElement | null;
    sep: HTMLElement | null;
    meridiem: HTMLElement | null;
  };

  constructor() {
    const hourCycle = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hourCycle || 'h23';
    // Saved fields are trusted as before; the engine and the links are checked below
    this.prefs = {
      engine: 'google', links: [], clock24: !hourCycle.startsWith('h1'), newTab: false,
      showFocus: true, countName: '', countDate: '', ...fieldsOf(Store.get(HOME_KEY, {}))
    } as HomePrefs;
    if (!isKey(ENGINES, this.prefs.engine)) this.prefs.engine = 'google';
    this.prefs.links = (Array.isArray(this.prefs.links) ? this.prefs.links : [])
      .filter((l): l is Shortcut => !!l && typeof l.name === 'string' && !!Home.normalizeUrl(l.url))
      .slice(0, MAX_SHORTCUTS);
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
    this.linkForm = byId<HTMLFormElement>('shortcutForm');
    this.linkName = byId<HTMLInputElement>('shortcutName');
    this.linkUrl = byId<HTMLInputElement>('shortcutUrl');
    this.linkUrlHint = this.linkUrl?.placeholder;
    this.clock = {
      digits: byId('clockDigits'),
      day: byId('clockDay'),
      date: byId('clockDate'),
      sep: byId('clockSep'),
      meridiem: byId('clockMeridiem')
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

    this.form?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.go(false);
    });
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || e.shiftKey)) {
        e.preventDefault();
        this.go(true);
      } else if (e.key === 'Escape') {
        if (input.value) input.value = '';
        else input.blur();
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

    const showFocus = byId<HTMLInputElement>('setShowFocus');
    if (showFocus) {
      showFocus.checked = this.prefs.showFocus !== false;
      showFocus.addEventListener('change', () => { this.prefs.showFocus = showFocus.checked; this.save(); this.onChange?.(); });
    }
    const text = (id: string, key: 'countName' | 'countDate', after: () => void): void => {
      const el = byId<HTMLInputElement>(id);
      if (!el) return;
      el.value = typeof this.prefs[key] === 'string' ? this.prefs[key] : '';
      el.addEventListener('input', () => { this.prefs[key] = el.value.trim(); this.save(); after(); });
    };
    text('setCountName', 'countName', () => this.tickClock());
    text('setCountDate', 'countDate', () => this.tickClock());

    this.renderEngine();
    this.renderLinks();
    this.startClock();
  }

  // "Exam in 43 days", from the name and date in settings; nothing once the day has passed
  countdownText(): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(this.prefs.countDate || '');
    if (!m) return '';
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = Math.round((new Date(+m[1], +m[2] - 1, +m[3]).getTime() - today.getTime()) / 86400000);
    if (!(days >= 0)) return '';
    const name = this.prefs.countName || 'the day';
    if (days === 0) return `${name} is today`;
    return days === 1 ? `${name} tomorrow` : `${name} in ${days} days`;
  }

  save(): void {
    Store.set(HOME_KEY, this.prefs);
  }

  focus(): void {
    this.input?.focus();
  }

  renderEngine(): void {
    if (this.engineSelect) this.engineSelect.value = this.prefs.engine;
    if (this.engineName) this.engineName.textContent = ENGINES[this.prefs.engine].label;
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
    const bang = /^!([a-z]+)\s+(.+)$/i.exec(query);
    const name = bang?.[1]?.toLowerCase();
    const engine = isKey(BANGS, name) ? BANGS[name] : null;
    const url = engine && bang
      ? `${ENGINES[engine].url}${encodeURIComponent(bang[2])}`
      : Home.addressFrom(query) || `${ENGINES[this.prefs.engine].url}${encodeURIComponent(query)}`;
    if (newTab || this.prefs.newTab) {
      window.open(url, '_blank', 'noopener');
      input.value = '';
    } else {
      window.location.href = url;
    }
  }

  renderLinks(): void {
    if (!this.list) return;
    const items = this.prefs.links.map((link, i) => {
      const li = document.createElement('li');
      li.className = 'shortcut';
      const a = document.createElement('a');
      a.href = link.url;
      a.rel = 'noopener';
      a.textContent = link.name;
      a.dataset.initial = link.name.trim().charAt(0).toUpperCase(); // the tile's monogram
      a.title = i < 9 ? `${link.url} (Alt+${i + 1})` : link.url;
      const del = document.createElement('button');
      del.className = 'delete-btn';
      del.textContent = '×';
      del.setAttribute('aria-label', `Remove ${link.name}`);
      del.addEventListener('click', () => {
        this.prefs.links.splice(i, 1);
        this.save();
        this.renderLinks();
      });
      li.append(a, del);
      return li;
    });
    if (this.prefs.links.length < MAX_SHORTCUTS) {
      const li = document.createElement('li');
      const add = document.createElement('button');
      add.className = 'shortcut-add';
      add.textContent = this.prefs.links.length ? 'Add' : 'Add a shortcut';
      add.addEventListener('click', () => this.openLinkForm());
      li.appendChild(add);
      items.push(li);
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
      this.linkUrl.placeholder = 'that address didn’t work, try again';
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
    let meridiem = '';
    if (!this.prefs.clock24) {
      meridiem = hours < 12 ? 'am' : 'pm';
      hours = hours % 12 || 12;
    }
    DOMUtils.setDigits(this.clock.digits, `${this.prefs.clock24 ? String(hours).padStart(2, '0') : hours}:${mins}`);
    if (this.clock.day) this.clock.day.textContent = now.toLocaleDateString([], { weekday: 'long' });
    if (this.clock.date) this.clock.date.textContent = now.toLocaleDateString([], { day: 'numeric', month: 'long' });
    if (this.clock.meridiem) {
      this.clock.meridiem.hidden = !meridiem;
      this.clock.meridiem.textContent = meridiem;
    }
    if (this.clock.sep) this.clock.sep.hidden = !meridiem;
    const countdown = this.countdownText();
    const countEl = byId('countdownText');
    const countSep = byId('countdownSep');
    if (countEl) { countEl.hidden = !countdown; countEl.textContent = countdown; }
    if (countSep) countSep.hidden = !countdown;
  }
}

// ── App ──────────────────────────────────────────────────────────────────────

class App {
  tabIcon: TabIcon;
  home: Home;
  scenery: Scenery;
  wallpaper: Wallpaper;
  tasks: Tasks;
  timer: Timer;
  ambience: Ambience;
  popout: PopOut;
  sheets: { tasks: Sheet; sounds: Sheet; today: Sheet; photo: Sheet; settings: Sheet };
  about: Modal;
  dashBtn: HTMLElement | null;
  zenBtn: HTMLElement | null;
  view?: View; // set by setView() during construction

  constructor() {
    window.app = this;
    LEGACY_KEYS.forEach(k => Store.remove(k));
    const confirmOverlay = byId('confirmOverlay');
    if (confirmOverlay) confirmOverlay.inert = true;

    this.tabIcon = new TabIcon();
    this.home = new Home();
    this.scenery = new Scenery();
    this.wallpaper = new Wallpaper(this.scenery);
    this.scenery.onPick = () => this.wallpaper.turnOff();
    this.tasks = new Tasks(this);
    this.timer = new Timer(this);
    this.ambience = new Ambience(this);
    this.popout = new PopOut(this);
    this.wallpaper.onChange = () => { this.timer.updateDevelop(); this.popout.render(); };
    this.tasks.render();

    const canHover = window.matchMedia('(hover: hover)').matches;
    this.sheets = {
      tasks: new Sheet('tasksSheet', ['tasksBtn', 'phaseTask'], {
        onOpen: () => { if (canHover) setTimeout(() => document.getElementById('taskInput')?.focus(), 200); }
      }),
      sounds: new Sheet('soundsSheet', ['soundsBtn']),
      today: new Sheet('todaySheet', ['statsBtn'], { onOpen: () => History.render() }),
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
    this.home.onChange = () => this.applyHomePrefs();
    this.applyHomePrefs();

    // The site opens on search; #focus opens the timer
    document.querySelectorAll<HTMLElement>('.view-tab').forEach(tab => {
      tab.addEventListener('click', () => this.setView(tab.dataset.view, { focusSearch: true }));
    });
    window.addEventListener('hashchange', () => this.setView(location.hash === '#focus' ? 'focus' : 'search'));
    this.setView(location.hash === '#focus' ? 'focus' : 'search', { focusSearch: canHover });

    History.render();
    Quotes.show();
    this.onTimerChange();

    byId('historyClearBtn')?.addEventListener('click', async () => {
      if (History.load().length === 0) return;
      if (await siteConfirm('Clear all history? This also resets your streak.')) History.clear();
    });
    byId('copyEmailBtn')?.addEventListener('click', (e) => this.copyEmail(e.currentTarget as HTMLElement));

    this.zenBtn = byId('zenBtn');
    this.zenBtn?.addEventListener('click', () => this.toggleZen());
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && this.isZen) this.toggleZen(false);
    });
    this.renderZen();

    this.setupShortcuts();
    this.registerServiceWorker();

    // Browsers only allow sound after an interaction, so wake audio on the first one
    const unlock = () => { if (AudioHub.get()) this.ambience.sync(); };
    document.addEventListener('pointerdown', unlock, { once: true });
    document.addEventListener('keydown', unlock, { once: true });

    // The day may have rolled over while the tab was in the background
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        History.render();
        this.tasks.renderSummary();
        this.wallpaper.rollover(this.timer.started);
      }
    });
  }

  get homeOnly(): boolean {
    return this.home.prefs.showFocus === false;
  }

  // "show the focus timer" off leaves only the homepage
  applyHomePrefs(): void {
    const only = this.homeOnly;
    byId('app')?.classList.toggle('home-only', only);
    document.documentElement.toggleAttribute('data-home-only', only); // the sheets sit outside .app
    if (only) {
      this.timer.pause();
      Sheet.all.forEach(s => { if (s !== this.sheets.settings && s !== this.sheets.photo) s.close(); });
      if (this.view !== 'search') this.setView('search');
    }
  }

  // The dashboard lives on a private network, so say what it needs before leaving
  async openDash(): Promise<void> {
    if (await siteConfirm('This opens Lokesh\u2019s private dashboard, which only loads over Tailscale. Turn on Tailscale first.', { yes: 'open' })) {
      window.location.href = DASH_URL;
    }
  }

  // The timer renders while the app is still being built, before these two exist
  onTimerChange(): void {
    (this.ambience as Ambience | undefined)?.sync();
    (this.popout as PopOut | undefined)?.render();
  }

  setView(view: string | undefined, { focusSearch = false }: { focusSearch?: boolean } = {}): void {
    this.view = view === 'focus' && !this.homeOnly ? 'focus' : 'search';
    const app = byId('app');
    app?.classList.toggle('view-search', this.view === 'search');
    app?.classList.toggle('view-focus', this.view === 'focus');
    document.querySelectorAll<HTMLElement>('.view-tab').forEach(tab => {
      tab.setAttribute('aria-selected', String(tab.dataset.view === this.view));
    });
    if (this.view === 'search' && this.isZen) this.toggleZen(false);
    const hash = this.view === 'focus' ? '#focus' : '';
    if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
    if (this.view === 'search' && focusSearch) setTimeout(() => this.home.focus(), 50);
  }

  // A short note at the top of the screen; lead is set in italic display type
  toast(lead: string, text: string): void {
    const zone = byId('toastZone');
    if (!zone) return;
    const el = document.createElement('div');
    el.className = 'toast';
    const em = document.createElement('em');
    em.textContent = lead;
    el.append(em, document.createTextNode(` ${text}`));
    zone.append(el);
    while (zone.children.length > 3) zone.firstElementChild?.remove();
    setTimeout(() => {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 450);
    }, 5000);
  }

  get isZen(): boolean {
    return !!byId('app')?.classList.contains('zen');
  }

  toggleZen(force?: boolean): void {
    const on = typeof force === 'boolean' ? force : !this.isZen;
    byId('app')?.classList.toggle('zen', on);
    if (on) document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.renderZen();
  }

  renderZen(): void {
    if (!this.zenBtn) return;
    const on = this.isZen;
    this.zenBtn.innerHTML = on ? ICONS.collapse : ICONS.expand;
    const label = on ? 'Leave zen mode (F)' : 'Zen mode (F)';
    this.zenBtn.title = label;
    this.zenBtn.setAttribute('aria-label', label);
  }

  async copyEmail(btn: HTMLElement): Promise<void> {
    const emailEl = byId('emailAddress');
    const email = emailEl?.textContent?.trim();
    if (!emailEl || !email) return;
    try {
      await navigator.clipboard.writeText(email);
      const label = btn.textContent;
      btn.textContent = 'copied';
      setTimeout(() => { btn.textContent = label; }, 1500);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(emailEl);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }

  // System notification, only when the tab isn't visible
  notify(title: string, body: string): void {
    if (!this.timer?.settings.notify || !document.hidden) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const options: NotificationOptions = { body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: '0bsidian-timer' };
    if (navigator.serviceWorker?.controller) {
      navigator.serviceWorker.ready.then(reg => reg.showNotification(title, options)).catch(() => {});
    } else {
      try { new Notification(title, options); } catch {}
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
      if (e.key === '/') {
        e.preventDefault();
        this.setView('search', { focusSearch: true });
        return;
      }
      if (this.view === 'search') {
        // On the search view, typing anywhere goes into the search bar (Space stays with
        // the focused button)
        if (e.key.length === 1 && e.key !== ' ' && !e.repeat && !document.querySelector('.sheet.open')) this.home.focus();
        return;
      }
      if (e.repeat) return;
      const key = e.key.toLowerCase();
      if (e.code === 'Space') {
        if (target?.closest('button, a')) return; // let the focused control handle it
        e.preventDefault();
        this.timer.toggle();
      } else if (key === 'r') {
        this.timer.confirmReset();
      } else if (key === 's') {
        this.timer.skip();
      } else if (key === 't') {
        this.sheets.tasks.toggle();
      } else if (key === 'f') {
        this.toggleZen();
      } else if (key === 'p') {
        this.popout.toggle();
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
