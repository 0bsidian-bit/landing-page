// What the search bar does with what is typed. No page needed, so it can be tested.

import type { EngineId, Shortcode } from './types';
import { isKey } from './store';

export const ENGINES: Record<EngineId, { label: string; url: string }> = {
  google:     { label: 'Google',     url: 'https://www.google.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  bing:       { label: 'Bing',       url: 'https://www.bing.com/search?q=' },
  pubmed:     { label: 'PubMed',     url: 'https://pubmed.ncbi.nlm.nih.gov/?term=' },
  wikipedia:  { label: 'Wikipedia',  url: 'https://en.wikipedia.org/w/index.php?search=' },
  youtube:    { label: 'YouTube',    url: 'https://www.youtube.com/results?search_query=' },
  searxng:    { label: 'SearXNG',    url: 'https://search.lokeshtewari.uk/search?q=' }
};
// "!yt lofi" searches YouTube once, whatever engine is selected
export const BANGS: Record<string, EngineId> = { g: 'google', ddg: 'duckduckgo', b: 'bing', pm: 'pubmed', w: 'wikipedia', yt: 'youtube' };
const COMMON_TLDS = new Set(('com net org edu gov mil int info biz dev app xyz site online store tech blog page cloud art design '
  + 'news shop live wiki social email link one top fun club space world academy agency bank bar bike '
  + 'boutique cafe capital care center chat city clinic codes coffee company community computer '
  + 'consulting cool dental digital direct directory doctor education energy engineering estate events '
  + 'exchange expert family farm finance fitness foundation fund gallery games global gold group guide '
  + 'guru health healthcare help holdings host hospital house institute international kitchen land law '
  + 'legal life limited london ltd management market marketing media medical money museum network ninja '
  + 'partners photo photography photos pictures plus press pro productions pub recipes rentals restaurant '
  + 'reviews rocks run school science services software solutions studio style support surgery systems '
  + 'team technology tips today tools tours training travel university ventures video vision watch '
  + 'website wine work works zone google amazon apple microsoft bbc nhs scot wales cymru tube here moe '
  + 'ooo icu vip win bid ').split(' ').filter(Boolean));

// "github.com" or "https://…" opens the site; anything else is a search
export function addressFrom(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  if (/^https?:\/\//i.test(t)) return normalizeUrl(t);
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#].*)?$/i.test(t)) return normalizeUrl(`http://${t}`);
  const host = /^(?:[\p{L}\p{M}\p{N}-]+\.)+([\p{L}\p{M}]{2,}|xn--[a-z0-9-]+)(:\d+)?([/?#].*)?$/iu.exec(t);
  // "Dr.Li" is a name: a capital letter in the ending, with no path, is not an address
  if (host && !host[3] && /\p{Lu}/u.test(host[1]) && host[1] !== host[1].toUpperCase() && !/^www\./i.test(t)) return null;
  if (host && (/^www\./i.test(t) || isTld(host[1]))) return normalizeUrl(`https://${t}`);
  return null;
}

// Country codes and the common generic endings, so "node.js" or "Dr.Smith" stays a search
function isTld(tld: string): boolean {
  const t = tld.toLowerCase();
  if (/[^a-z]/.test(t)) return true; // endings in other alphabets, such as .рф
  if (t.length === 2) return !['js', 'ts', 'py', 'md', 'rb', 'rs', 'go'].includes(t);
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
// An address worth saving: a real host name ("uworld.com", "münchen.de"), an IP or localhost,
// so a stray word like "hello" or "a.b" is refused
export function webAddress(raw: string): string | null {
  const url = normalizeUrl(raw);
  if (!url) return null;
  const host = new URL(url).hostname;
  const real = host === 'localhost' || host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
    || /\.([a-z]{2,}|xn--[a-z0-9-]+)\.?$/.test(host);
  return real ? url : null;
}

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
