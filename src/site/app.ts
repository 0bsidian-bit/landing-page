/**
 * 0bsidian — a search homepage set on the picture of the day.
 */

import { Store, byId } from './store';
import { Modal, Sheet, siteConfirm } from './ui';
import { Scenery } from './scenery';
import { Wallpaper } from './wallpaper';
import { DASH_URL, Home } from './home';

declare global {
  interface Window {
    app?: App;
  }
}

// Data from the previous version of the site
const LEGACY_KEYS = [
  'lt-ai-history', 'lt-chat-threads', '0bsidian_pet_id', '0bsidian_pomo_state_v1', '0bsidian_pomo_stats',
  '0bsidian_pomo_names_v1', '0bsidian_pomo_settings_v1', '0bsidian_pomo_log_v1', '0bsidian_sound_enabled',
  '0bsidian_timer_mode', '0bsidian_break_tags_v1', '0bsidian_todos_v2'
];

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
    this.about = new Modal('aboutOverlay', { openers: ['brandLink', 'aboutLink'] });

    this.dashBtn = byId('dashBtn');
    this.dashBtn?.addEventListener('click', () => this.openDash());
    byId('copyEmailBtn')?.addEventListener('click', (e) => this.copyEmail(e.currentTarget as HTMLElement));

    this.setupShortcuts();
    this.registerServiceWorker();

    // The cursor is ready in the box; on touch screens that would raise the keyboard uninvited
    if (window.matchMedia('(hover: hover)').matches) this.home.focus();

    // The day may have rolled over while the tab was in the background
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.wallpaper.rollover();
    });
    // And while it stays in view
    setInterval(() => { if (!document.hidden) this.wallpaper.rollover(); }, 5 * 60000);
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
    // Stays while it is pointed at or holds the focus, so Undo can be reached
    let timer: number | undefined;
    const leave = (): void => {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 450);
    };
    const wait = (): void => { clearTimeout(timer); timer = setTimeout(leave, action ? 10000 : 5000); };
    const hold = (): void => clearTimeout(timer);
    el.addEventListener('pointerenter', hold);
    el.addEventListener('pointerleave', wait);
    el.addEventListener('focusin', hold);
    el.addEventListener('focusout', wait);
    wait();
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
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
        const undo = [...document.querySelectorAll<HTMLButtonElement>('.toast-action')].at(-1);
        const typing = e.target instanceof HTMLInputElement && e.target.value;
        if (undo && !typing) {
          e.preventDefault();
          undo.click();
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
