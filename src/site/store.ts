// Saved settings and small helpers

// Elements the page is known to have; each lookup still allows for a missing one
export const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

export const SCENE_KEY = '0bsidian_scene';
export const WALL_KEY = '0bsidian_wallpaper_v1';
export const WALL_STATS_KEY = '0bsidian_wall_stats_v1';
export const LOOK_KEY = '0bsidian_look_v1'; // last picture's look, applied by boot.js before first paint
export const HOME_KEY = '0bsidian_home_v1';
export const RECENT_KEY = '0bsidian_recent_v1';
// Whether a saved name is one of the keys of a lookup table such as MODES (own keys only)
export const isKey = <T extends object>(table: T, key: unknown): key is keyof T =>
  typeof key === 'string' && Object.hasOwn(table, key);

// The fields of a saved object, each still to be checked; anything else reads as no fields
export const fieldsOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};

export const Store = {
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
