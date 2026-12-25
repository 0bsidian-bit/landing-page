// Popups, side sheets and the clock digits

import { byId } from './store';

export class DOMUtils {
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
  }

}

// While a popup is up, the page behind it can't be clicked or tabbed into. Returns the undo.
function holdBackground(popup: HTMLElement): () => void {
  const others = Array.from(document.body.children)
    .filter((el): el is HTMLElement => el instanceof HTMLElement && el !== popup && el.id !== 'toastZone' && !el.inert);
  others.forEach(el => { el.inert = true; });
  return () => others.forEach(el => { el.inert = false; });
}

export function siteConfirm(message: string, { yes = 'Yes' }: { yes?: string } = {}): Promise<boolean> {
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

// ── Sheets and modals ────────────────────────────────────────────────────────

export class Sheet {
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
    this.panel.querySelector<HTMLElement>('[data-close]')?.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.panel) return;
    const hadFocus = this.panel.contains(document.activeElement);
    this.panel.classList.remove('open');
    this.panel.inert = true;
    this.triggers.forEach(t => t.setAttribute('aria-expanded', 'false'));
    if (hadFocus) this.triggers[0]?.focus();
  }

  toggle(): void { this.isOpen ? this.close() : this.open(); }
}

export class Modal {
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
    setTimeout(() => el.querySelector<HTMLElement>('.panel-actions .btn--primary')?.focus({ preventScroll: true }), 50);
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
