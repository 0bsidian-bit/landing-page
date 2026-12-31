import type { EngineId, HomePrefs, Shortcode, Shortcut, Suggestion } from './types';
import { fieldsOf, HOME_KEY, RECENT_KEY, Store, byId, isKey } from './store';
import { DOMUtils } from './ui';
import { BANGS, ENGINES, addressFrom, normalizeUrl, urlFor, webAddress } from './search';

// ── Home: search, shortcuts and the clock ────────────────────────────────────

// The login button, in settings: the owner's private dashboard, reachable only over his Tailscale network
export const DASH_URL = 'https://start.lokeshtewari.uk/';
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
// The site's icon, fetched through the worker. Hidden until it arrives, so the monogram or
// glyph behind it shows when there is none.
function siteIcon(url: string): HTMLImageElement | null {
  let host = '';
  try { host = new URL(url.replace('%s', '')).hostname; } catch { return null; }
  if (host === new URL(ENGINES.searxng.url).hostname) return null;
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
export class Home {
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
  editing: Shortcut | null = null; // the shortcut open in the form, or null when adding
  editingCode: string | null = null; // the shortcode being changed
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
    this.checkPrefs();
    const recent = Store.get(RECENT_KEY, []);
    this.recent = (Array.isArray(recent) ? recent : []).filter((q): q is string => typeof q === 'string').slice(0, MAX_RECENT);
    // Add the site's shortcuts this browser hasn't been offered yet (seeded was `true` in version 1)
    if ((Number(this.prefs.seeded) || 0) < DEFAULT_SHORTCUTS_VERSION) {
      const have = new Set(this.prefs.links.map(l => normalizeUrl(l.url)));
      const missing = DEFAULT_SHORTCUTS.filter(l => !have.has(normalizeUrl(l.url))).map(l => ({ ...l }));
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
    // Arrowing through a closed list changes it at every step, so only a pointer moves on to the box
    let byKey = false;
    engineSelect?.addEventListener('keydown', () => { byKey = true; });
    engineSelect?.addEventListener('pointerdown', () => { byKey = false; });
    engineSelect?.addEventListener('change', () => {
      // The options are the engines
      this.prefs.engine = engineSelect.value as EngineId;
      this.save();
      this.renderEngine();
      if (!byKey) this.input?.focus();
    });

    this.form?.addEventListener('click', (e) => {
      if (e.target instanceof Element && !e.target.closest('input, button, select, label')) input?.focus();
    });
    // Another open tab saved something: take it, so this tab can't write old settings over it
    window.addEventListener('storage', (e) => {
      if (e.key === HOME_KEY) {
        this.prefs = { ...this.prefs, ...fieldsOf(Store.get(HOME_KEY, {})) } as HomePrefs;
        this.checkPrefs();
        this.syncSettings();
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
    byId('shortcutLeft')?.addEventListener('click', () => this.moveLink(-1));
    byId('shortcutRight')?.addEventListener('click', () => this.moveLink(1));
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
    // On touch screens this is the way in: "Edit shortcuts" shows on the page only with a mouse
    byId('shortcutsEditBtn')?.addEventListener('click', () => {
      window.app?.sheets.settings.close();
      this.closeLinkForm();
      if (!this.prefs.links.length) {
        this.openLinkForm(null);
        return;
      }
      this.list?.classList.add('is-editing');
      this.renderLinks();
      this.list?.querySelector<HTMLElement>('.shortcut-edit')?.focus();
    });
    byId('recentClearBtn')?.addEventListener('click', () => {
      const before = this.recent;
      if (!before.length) {
        window.app?.toast('Nothing to clear.', 'No searches are saved.');
        return;
      }
      this.forgetRecent();
      window.app?.toast('Cleared.', 'Recent searches.', {
        label: 'Undo',
        run: () => { this.recent = before; Store.set(RECENT_KEY, before); }
      });
    });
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

  // Saved values may be from an older version or edited by hand
  checkPrefs(): void {
    if (!isKey(ENGINES, this.prefs.engine)) this.prefs.engine = 'google';
    this.prefs.links = (Array.isArray(this.prefs.links) ? this.prefs.links : [])
      .filter((l): l is Shortcut => !!l && typeof l.name === 'string' && !!normalizeUrl(l.url))
      .slice(0, MAX_SHORTCUTS);
    this.prefs.codes = (Array.isArray(this.prefs.codes) ? this.prefs.codes : [])
      .filter((c): c is Shortcode => !!c && typeof c.code === 'string' && !!normalizeUrl(c.url))
      .slice(0, MAX_CODES);
  }

  syncSettings(): void {
    const boxes = { setClock24: this.prefs.clock24, setNewTab: this.prefs.newTab, setSuggest: this.prefs.suggest !== false, setRemember: this.prefs.remember !== false };
    for (const [id, on] of Object.entries(boxes)) {
      const box = byId<HTMLInputElement>(id);
      if (box) box.checked = on;
    }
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
    if (this.prefs.engine === 'searxng') this.closeSuggestions();
    this.renderTarget();
    if (this.input) this.input.setAttribute('aria-label', `Search ${ENGINES[this.prefs.engine].label}, or type an address`);
  }

  go(newTab: boolean): void {
    const input = this.input;
    const query = input?.value.trim();
    if (!input || !query) {
      this.focus();
      return;
    }
    const url = urlFor(query, this.prefs.codes, this.prefs.engine);
    this.closeSuggestions();
    if (!addressFrom(query) && !/^![a-z0-9]+$/i.test(query)) this.remember(query);
    if (newTab || this.prefs.newTab) {
      window.open(url, '_blank', 'noopener');
      input.value = '';
      this.renderTarget();
    } else {
      window.location.href = url;
    }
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

  // ── Suggestions: your recent searches, then the web's, by the search bar ──

  setupSuggestions(): void {
    const input = this.input;
    if (!input || !this.suggestList) return;
    input.addEventListener('input', () => { this.renderTarget(); this.suggest(); });
    // An empty box shows recent searches when asked for, not just because it has focus
    input.addEventListener('pointerdown', () => { if (!input.value) this.suggest(); });
    input.addEventListener('blur', () => this.closeSuggestions());
    // The keyboard can arrive, or move the page, after the list is already up
    window.visualViewport?.addEventListener('resize', () => this.fitSuggestions());
    window.visualViewport?.addEventListener('scroll', () => this.fitSuggestions());
    // Keep the focus in the box while a row is pressed
    this.suggestList.addEventListener('pointerdown', (e) => e.preventDefault());
  }

  suggest(): void {
    const typed = this.input?.value.trim() ?? '';
    clearTimeout(this.suggestTimer);
    const bang = /^(![a-z0-9]+\s+)(.*)$/i.exec(typed);
    const words = bang ? bang[2] : typed;
    const ask = this.prefs.engine !== 'searxng' && this.prefs.suggest && !!words && !words.startsWith('!')
      && words.length <= MAX_SUGGEST_QUERY && !addressFrom(words);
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
        // A pointer shortcut only, so an option holds no control of its own; keys use Shift+Delete
        const del = document.createElement('span');
        del.className = 'delete-btn';
        del.textContent = '×';
        del.title = 'Forget (Shift+Delete)';
        del.setAttribute('aria-hidden', 'true');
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
    this.fitSuggestions();
    this.input?.setAttribute('aria-expanded', String(!!rows.length));
    this.input?.removeAttribute('aria-activedescendant');
  }

  // The list opens below the search bar, or above it on phones, where the bar is near the foot.
  // Either way it stops at the edge of what the on-screen keyboard leaves in view; two rows at
  // the least, the rest scroll
  fitSuggestions(): void {
    const list = this.suggestList;
    const view = window.visualViewport;
    if (!view || !list || !this.input || list.hidden) return;
    const { top, bottom } = list.getBoundingClientRect();
    const above = bottom <= this.input.getBoundingClientRect().top;
    const room = (above ? bottom - view.offsetTop : view.offsetTop + view.height - top) - 8;
    list.style.maxHeight = `${Math.max(102, Math.min(380, room))}px`;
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
    const chosen = this.rows[this.active];
    if (e.key === 'Delete' && e.shiftKey && chosen?.recent) {
      e.preventDefault();
      this.forgetRecent(chosen.text);
      input.value = this.typed;
      this.suggest();
      return true;
    }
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
        byId('codeName')?.focus();
        window.app?.toast('Removed.', `!${c.code}`, {
          label: 'Undo',
          run: () => {
            this.prefs.codes = [...this.prefs.codes.filter(other => other.code !== c.code), c].slice(0, MAX_CODES);
            this.save();
            this.renderCodes();
          }
        });
      });
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'text-btn';
      edit.textContent = 'Edit';
      edit.setAttribute('aria-label', `Edit !${c.code}`);
      edit.addEventListener('click', () => {
        const codeEl = byId<HTMLInputElement>('codeName');
        const urlEl = byId<HTMLInputElement>('codeUrl');
        if (!codeEl || !urlEl) return;
        this.editingCode = c.code;
        codeEl.value = c.code;
        urlEl.value = c.url;
        urlEl.focus();
      });
      const icon = siteIcon(c.url);
      li.append(...(icon ? [icon] : []), code, url, edit, del);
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
    if (!/^[a-z0-9]{1,12}$/.test(code) || !webAddress(url)) {
      note.textContent = 'Use a code of up to 12 letters or numbers, and a web address.';
      return;
    }
    if (this.prefs.codes.length >= MAX_CODES && !this.prefs.codes.some(c => c.code === code)) {
      note.textContent = `That is ${MAX_CODES} shortcodes. Remove one to add another.`;
      return;
    }
    const replaced = this.prefs.codes.some(c => c.code === code);
    const old = this.editingCode;
    this.editingCode = null;
    this.prefs.codes = [...this.prefs.codes.filter(c => c.code !== code && c.code !== old), { code, url }];
    this.save();
    this.renderCodes();
    codeEl.value = urlEl.value = '';
    note.textContent = `${replaced ? 'Updated' : 'Saved'}. Type !${code} and your words in the search bar.`;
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
      tile.dataset.initial = [...link.name.trim()][0]?.toUpperCase() ?? ''; // until the icon arrives
      const icon = siteIcon(link.url);
      if (icon) tile.appendChild(icon);
      const name = document.createElement('span');
      name.className = 'shortcut-name';
      name.textContent = link.name;
      a.append(tile, name);
      // While editing, a tile opens its details instead of the site
      a.addEventListener('click', (e) => {
        if (!this.list?.classList.contains('is-editing')) return;
        e.preventDefault();
        this.openLinkForm(link);
      });
      a.title = i < 9 ? `${link.url} (Alt+${i + 1})` : link.url;
      const del = document.createElement('button');
      del.className = 'delete-btn';
      del.textContent = '×';
      del.setAttribute('aria-label', `Remove ${link.name}`);
      del.addEventListener('click', () => {
        this.prefs.links.splice(i, 1);
        this.save();
        this.renderLinks();
        this.list?.querySelectorAll<HTMLElement>('.shortcut a, .shortcut-add')[i]?.focus();
        window.app?.toast('Removed.', link.name, {
          label: 'Undo',
          run: () => {
            if (this.prefs.links.length >= MAX_SHORTCUTS) {
              window.app?.toast('No room.', 'Remove a shortcut first, then add it again.');
              return;
            }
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
      add.addEventListener('click', () => this.openLinkForm(null));
      li.appendChild(add);
      items.push(li);
    }
    // Editing: tiles open their details, and on touch screens the remove buttons show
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
  openLinkForm(link: Shortcut | null): void {
    if (!this.linkForm || !this.list || !this.linkName || !this.linkUrl) return;
    this.editing = link;
    this.linkForm.hidden = false;
    this.list.hidden = true;
    this.linkName.value = link?.name ?? '';
    this.linkUrl.value = link?.url ?? '';
    this.linkUrl.placeholder = this.linkUrlHint ?? '';
    const moves = byId('shortcutMoves');
    if (moves) moves.hidden = !link;
    this.linkName.focus();
  }

  // One place earlier or later in the row
  // Found by address, since another tab's save replaces the objects
  editingIndex(): number {
    const { editing } = this;
    return editing ? this.prefs.links.findIndex(l => l.url === editing.url) : -1;
  }

  moveLink(step: -1 | 1): void {
    const from = this.editingIndex();
    const to = from + step;
    if (from < 0 || to < 0 || to >= this.prefs.links.length) return;
    const [link] = this.prefs.links.splice(from, 1);
    this.prefs.links.splice(to, 0, link);
    this.save();
    this.renderLinks();
  }

  closeLinkForm(): void {
    if (!this.linkForm || !this.list) return;
    const hadFocus = this.linkForm.contains(document.activeElement);
    this.linkForm.hidden = true;
    this.list.hidden = false;
    // Back to the tile that was open, or to "Add"
    const at = this.editing ? this.prefs.links.findIndex(l => l.url === this.editing?.url) : -1;
    const back = this.list.querySelectorAll<HTMLElement>('.shortcut a')[at] ?? this.list.querySelector<HTMLElement>('.shortcut-add');
    if (hadFocus) back?.focus();
  }

  saveLink(): void {
    if (!this.linkUrl || !this.linkName) return;
    const url = webAddress(this.linkUrl.value.trim());
    if (!url) {
      this.linkUrl.value = '';
      this.linkUrl.placeholder = 'That address didn’t work';
      this.linkUrl.focus();
      return;
    }
    const name = this.linkName.value.trim() || new URL(url).hostname.replace(/^www\./, '');
    const saved = { name: name.slice(0, 24), url };
    const at = this.editingIndex();
    const twin = this.prefs.links.find((l, i) => i !== at && normalizeUrl(l.url) === url);
    if (twin) {
      this.closeLinkForm();
      window.app?.toast('Already there.', `That address is saved as ${twin.name}.`);
      return;
    }
    if (at >= 0) this.prefs.links[at] = saved;
    else this.prefs.links.push(saved);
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
