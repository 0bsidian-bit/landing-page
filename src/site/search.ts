// What the search bar does with what is typed. No page needed, so it can be tested.

import type { EngineId, Shortcode } from './types';
import { isKey } from './store';

export const ENGINES: Record<EngineId, { label: string; url: string }> = {
  google:     { label: 'Google',     url: 'https://www.google.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  bing:       { label: 'Bing',       url: 'https://www.bing.com/search?q=' },
  pubmed:     { label: 'PubMed',     url: 'https://pubmed.ncbi.nlm.nih.gov/?term=' },
  wikipedia:  { label: 'Wikipedia',  url: 'https://en.wikipedia.org/w/index.php?search=' },
  youtube:    { label: 'YouTube',    url: 'https://www.youtube.com/results?search_query=' }
};
// "!yt lofi" searches YouTube once, whatever engine is selected
export const BANGS: Record<string, EngineId> = { g: 'google', ddg: 'duckduckgo', b: 'bing', pm: 'pubmed', w: 'wikipedia', yt: 'youtube' };
const COMMON_TLDS = new Set(('com net org edu gov mil int info biz dev app xyz site online store tech blog '
  + 'page cloud art design news shop live wiki social email link one top fun club space world').split(' '));

// "github.com" or "https://…" opens the site; anything else is a search
export function addressFrom(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  if (/^https?:\/\//i.test(t)) return normalizeUrl(t);
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#].*)?$/i.test(t)) return normalizeUrl(`http://${t}`);
  const host = /^(?:[a-z0-9-]+\.)+([a-z]{2,})(:\d+)?([/?#].*)?$/i.exec(t);
  if (host && (/^www\./i.test(t) || isTld(host[1]))) return normalizeUrl(`https://${t}`);
  return null;
}

// Country codes and the common generic endings, so "node.js" or "Dr.Smith" stays a search
function isTld(tld: string): boolean {
  const t = tld.toLowerCase();
  if (t.length === 2) return !['js', 'ts', 'py', 'md'].includes(t);
  return COMMON_TLDS.has(t);
}

export function normalizeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 300) return null;
  const value = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

// "!yt lofi" or a shortcode of your own searches that site once; an address opens it
export function urlFor(query: string, codes: readonly Shortcode[], engine: EngineId): string {
  const alone = /^!([a-z0-9]+)$/i.exec(query)?.[1]?.toLowerCase();
  if (alone) {
    const site = codes.find(c => c.code === alone)?.url ?? (isKey(BANGS, alone) ? ENGINES[BANGS[alone]].url : '');
    const home = site && normalizeUrl(site);
    if (home) return new URL(home).origin + '/';
  }
  const bang = /^!([a-z0-9]+)\s+(.+)$/i.exec(query);
  if (bang) {
    const name = bang[1].toLowerCase();
    const words = encodeURIComponent(bang[2]);
    const own = codes.find(c => c.code === name);
    if (own) return own.url.includes('%s') ? own.url.replaceAll('%s', words) : own.url + words;
    if (isKey(BANGS, name)) return ENGINES[BANGS[name]].url + words;
  }
  return addressFrom(query) || `${ENGINES[engine].url}${encodeURIComponent(query)}`;
}
