/**
 * Cloudflare Worker backend
 * Serves the picture of the day (NASA's Astronomy Picture of the Day, or Bing's) through
 * this site, so visitors' browsers never contact a third party and the page can read
 * each photo's colours. Everything else is static.
 */

/** Variables from wrangler.jsonc */
interface Env {
  BING_MARKET?: string;
}

/** One picture in the list the page reads (the page checks the same shape in app.ts) */
interface Picture {
  id: string;
  date: string | null;
  title: string;
  caption: string;
  credit: string;
  link: string | null;
  src: { thumb: string; sd: string; hd: string; portrait: string };
}

/** Upstream requests left while building NASA's list */
interface Budget {
  left: number;
}

/** Where the image proxy may follow a redirect to; null: nowhere */
type RedirectTarget = (url: URL) => string | null;

/** A picture source: lists recent pictures and maps an image request to its upstream URL */
interface Source {
  list(env: Env): Promise<Picture[]>;
  image(params: URLSearchParams): string | null;
  redirectTarget: RedirectTarget;
}

/** Bing's HPImageArchive.aspx answer, as far as it is read */
interface BingImage {
  urlbase?: unknown;
  startdate?: unknown;
  title?: unknown;
  copyright?: unknown;
  copyrightlink?: unknown;
}

/** One entry of NASA's apod-basic feed, as far as it is read */
interface ApodEntry {
  date?: unknown;
  hdurl?: unknown;
  url?: unknown;
  permalink?: unknown;
  basic_html_url?: unknown;
  credit?: unknown;
  copyright?: unknown;
  media_type?: unknown;
  explanation?: unknown;
  title?: unknown;
  post_id?: unknown;
}

const CONFIG = {
  LIST_TTL_S: 1800,          // photos change once a day; check every half hour
  IMAGE_TTL_S: 7 * 86400,    // image URLs never change content
  BING_ORIGIN: "https://www.bing.com",
  BING_DEFAULT_MARKET: "en-US",
  BING_DAYS: 8,
  BING_RESOLUTIONS: ["UHD", "1920x1080", "1080x1920", "400x240"],
  BING_ID: /^OHR\.[A-Za-z0-9_-]{1,120}$/,
  // NASA's APOD feed (the old api.nasa.gov endpoint is being archived); newest 25 entries
  APOD_API: "https://science.nasa.gov/wp-json/wp/v2/apod-basic?per_page=25",
  APOD_PAGE: "https://apod.nasa.gov/apod/", // each day's classic page is apYYMMDD.html
  APOD_IMAGE_HOST: /(^|\.)nasa\.gov$/i, // science.nasa.gov, assets.science.nasa.gov, apod.nasa.gov, …
  APOD_DAYS: 16,    // newest entries whose pictures are looked up
  APOD_LISTED: 12,
  APOD_THUMB: 480, APOD_SD: 2048, APOD_HD: 3840, // longest side, in pixels, of each size offered
  APOD_PROBES: 36,  // upstream requests allowed while looking them up (Workers cap subrequests at 50)
  IMAGE_TYPE: /^image\/(jpeg|png|webp|gif|avif)\b/i, // formats every browser can show
  USER_AGENT: "0bsidian/1.0 (+https://lokeshtewari.uk)",
  MAX_REDIRECTS: 3, // image proxy: hops followed, each checked against the source's hosts
} as const;

class HttpUtils {
  static jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
    const headers = new Headers({
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      "Cache-Control": "no-store",
      ...extraHeaders,
    });
    return new Response(JSON.stringify(body), { status, headers });
  }

  // Serve from the edge cache, or build the response and cache it. The key holds only the
  // parameters the response depends on, so extra query strings can't force upstream fetches.
  static async cached(request: Request, ctx: ExecutionContext, params: Record<string, string>, build: () => Promise<Response>): Promise<Response> {
    const cache = caches.default;
    const url = new URL(request.url);
    url.search = new URLSearchParams(params).toString();
    const key = new Request(url.href); // GET key, so HEAD requests share the entry
    const hit = await cache.match(key);
    if (hit) return hit;
    const response = await build();
    if (response.ok) ctx.waitUntil(cache.put(key, response.clone()));
    return response;
  }

  // Redirects are followed one hop at a time, and only to addresses the source allows,
  // so a redirect on an allowed host can't make this site serve a picture from elsewhere
  static async proxyImage(url: string, redirectTarget: RedirectTarget): Promise<Response> {
    let upstream: Response | undefined;
    let next = url;
    for (let hop = 0; hop <= CONFIG.MAX_REDIRECTS; hop++) {
      upstream = await fetch(next, {
        redirect: "manual",
        headers: { "Accept": "image/*", "User-Agent": CONFIG.USER_AGENT },
      });
      if (upstream.status < 300 || upstream.status >= 400) break;
      const location = upstream.headers.get("location");
      let target: string | null = null;
      try { target = location ? redirectTarget(new URL(location, next)) : null; } catch {}
      if (!target) return HttpUtils.jsonResponse({ error: "Photo not found" }, 404);
      next = target;
    }
    // The loop runs at least once, so there is always an answer
    if (!upstream) return HttpUtils.jsonResponse({ error: "Photo not found" }, 404);
    const type = upstream.headers.get("content-type") || "";
    if (!upstream.ok || !CONFIG.IMAGE_TYPE.test(type)) {
      return HttpUtils.jsonResponse({ error: "Photo not found" }, 404);
    }
    return new Response(upstream.body, {
      headers: {
        "Content-Type": type,
        "Cache-Control": `public, max-age=${CONFIG.IMAGE_TTL_S}, immutable`,
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex",
      },
    });
  }
}

const imageUrl = (params: Record<string, string>): string => `/api/wallpaper/image?${new URLSearchParams(params)}`;
const clip = (text: unknown, max: number): string => (typeof text === "string" ? text.trim().slice(0, max) : "");

class Bing {
  static market(env: Env): string {
    const mkt = env?.BING_MARKET;
    return typeof mkt === "string" && /^[a-z]{2}-[A-Z]{2}$/.test(mkt) ? mkt : CONFIG.BING_DEFAULT_MARKET;
  }

  // "Some place, Some country (© Photographer/Agency)" → caption and credit
  static splitCopyright(text: string): { caption: string; credit: string } {
    const match = /^(.*?)\s*\((©[^)]*)\)\s*$/.exec(text || "");
    return match ? { caption: match[1], credit: match[2] } : { caption: text || "", credit: "" };
  }

  static async list(env: Env): Promise<Picture[]> {
    const url = `${CONFIG.BING_ORIGIN}/HPImageArchive.aspx?format=js&idx=0&n=${CONFIG.BING_DAYS}&mkt=${Bing.market(env)}`;
    const res = await fetch(url, { headers: { "Accept": "application/json" } });
    if (!res.ok) throw new Error(`Bing ${res.status}`);
    const data = await res.json<{ images?: unknown } | null>();
    const images: BingImage[] = Array.isArray(data?.images) ? data.images : [];
    return images.map(Bing.parse).filter((p): p is Picture => p !== null);
  }

  static parse(img: BingImage | null | undefined): Picture | null {
    const query = String(img?.urlbase || "").split("?")[1] || "";
    const id = new URLSearchParams(query).get("id");
    if (!img || !id || !CONFIG.BING_ID.test(id)) return null;
    const src = (res: string): string => imageUrl({ source: "bing", id, res });
    return {
      id: `bing:${id}`,
      date: typeof img.startdate === "string" && /^\d{8}$/.test(img.startdate) ? img.startdate : null,
      title: clip(img.title, 200),
      ...Bing.splitCopyright(clip(img.copyright, 400)),
      link: typeof img.copyrightlink === "string" && img.copyrightlink.startsWith(`${CONFIG.BING_ORIGIN}/`) ? img.copyrightlink : null,
      src: { thumb: src("400x240"), sd: src("1920x1080"), hd: src("UHD"), portrait: src("1080x1920") },
    };
  }

  static image(params: URLSearchParams): string | null {
    const id = params.get("id") || "";
    const res = params.get("res") || "1920x1080";
    if (!CONFIG.BING_ID.test(id) || !(CONFIG.BING_RESOLUTIONS as readonly string[]).includes(res)) return null;
    return `${CONFIG.BING_ORIGIN}/th?id=${id}_${res}.jpg`;
  }

  // Where the image proxy may follow a redirect to (null: nowhere)
  static redirectTarget(url: URL): string | null {
    return url.origin === CONFIG.BING_ORIGIN && !url.username && !url.password ? url.href : null;
  }
}

class Apod {
  // The feed's text fields are HTML; reduce them to plain text
  static text(html: unknown, max: number): string {
    if (typeof html !== "string") return "";
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" };
    return html
      .replace(/<[^>]*>/g, " ")
      .replace(/&#x([0-9a-f]{1,6});/gi, (_, h: string) => Apod.char(parseInt(h, 16)))
      .replace(/&#(\d{1,7});/g, (_, d: string) => Apod.char(Number(d)))
      .replace(/&([a-z]+);/gi, (m, n: string) => named[n.toLowerCase()] ?? m)
      .replace(/\s+/g, " ")
      .replace(/\s+([,.;:!?])/g, "$1")
      .trim()
      .slice(0, max);
  }

  // A numeric character reference; an out-of-range one becomes a space instead of throwing
  static char(code: number): string {
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
  }

  // The first sentence of NASA's explanation, as a caption
  static firstSentence(text: string): string {
    const match = /^(.{20,220}?[.?!])(\s|$)/.exec(text);
    if (match) return match[1];
    return text.length > 180 ? `${text.slice(0, 180).replace(/\s+\S*$/, "")}…` : text;
  }

  // Only images on NASA's own hosts are passed through; the proxy also checks the
  // response really is an image
  static imageSource(raw: unknown): string | null {
    if (typeof raw !== "string" || raw.length > 500) return null;
    let url: URL;
    try { url = new URL(raw.replace(/^http:/, "https:")); } catch { return null; }
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (!CONFIG.APOD_IMAGE_HOST.test(url.hostname)) return null;
    // The site header's logo, which the feed returns when it can't find the picture
    if (/nasa-logo|\/themes\//i.test(url.pathname)) return null;
    url.hash = "";
    return url.toString();
  }

  // "2026-10-29…" → "20261029"
  static day(d: ApodEntry | null | undefined): string | null {
    const ymd = /(\d{4})-(\d{2})-(\d{2})/.exec(String(d?.date || ""));
    return ymd ? `${ymd[1]}${ymd[2]}${ymd[3]}` : null;
  }

  static async list(): Promise<Picture[]> {
    const res = await fetch(CONFIG.APOD_API, {
      headers: { "Accept": "application/json", "User-Agent": CONFIG.USER_AGENT },
    });
    if (!res.ok) throw new Error(`APOD ${res.status}`);
    const data = await res.json<unknown>();
    const entries = (Array.isArray(data) ? data : [])
      .filter((d): d is ApodEntry => !!d && typeof d === "object")
      .sort((a, b) => (Apod.day(b) || "").localeCompare(Apod.day(a) || ""))
      .slice(0, CONFIG.APOD_DAYS);
    const budget: Budget = { left: CONFIG.APOD_PROBES };
    const images = await Promise.all(entries.map(d => Apod.parse(d, budget)));
    return images.filter((p): p is Picture => p !== null).slice(0, CONFIG.APOD_LISTED);
  }

  // A request to NASA while building the list, or null once the budget is spent
  static async upstream(url: string, budget: Budget, init: RequestInit & { headers: Record<string, string> }): Promise<Response | null> {
    if (budget.left-- <= 0) return null;
    try {
      return await fetch(url, { ...init, headers: { "User-Agent": CONFIG.USER_AGENT, ...init.headers } });
    } catch {
      return null;
    }
  }

  // Whether the URL really answers with a picture a browser can show
  static async isImage(url: string, budget: Budget): Promise<boolean> {
    const res = await Apod.upstream(url, budget, { method: "HEAD", headers: { "Accept": "image/*" } });
    return !!res?.ok && CONFIG.IMAGE_TYPE.test(res.headers.get("content-type") || "");
  }

  // The picture on the day's classic page: <a href="image/2610/Name.jpg"><img src="image/2610/Name_1024.jpg">
  static async pageImage(compact: string, budget: Budget): Promise<string | null> {
    const res = await Apod.upstream(`${CONFIG.APOD_PAGE}ap${compact.slice(2)}.html`, budget, { headers: { "Accept": "text/html" } });
    if (!res?.ok) return null;
    const html = await res.text().catch(() => "");
    // The linked full-size file first, then the picture shown on the page
    const file = String.raw`["']?((?:https?://apod\.nasa\.gov/apod/)?image/[^"'\s>]+\.(?:jpe?g|png|webp|gif|avif))["'\s>]`;
    const match = new RegExp(String.raw`<a\s[^>]*href\s*=\s*${file}`, "i").exec(html)
      || new RegExp(String.raw`<img\s[^>]*src\s*=\s*${file}`, "i").exec(html);
    return match ? Apod.imageSource(new URL(match[1], CONFIG.APOD_PAGE).href) : null;
  }

  // hdurl is the full image (a still frame on video days) and url is usually the article.
  // The feed sometimes gives a page, a logo placeholder or a missing file instead, so each
  // one is checked, then the day's page on apod.nasa.gov is tried.
  static async findImage(d: ApodEntry, compact: string | null, budget: Budget): Promise<string | null> {
    const candidates = [...new Set([Apod.imageSource(d.hdurl), Apod.imageSource(d.url)].filter((u): u is string => !!u))];
    for (const url of candidates) {
      if (await Apod.isImage(url, budget)) return url;
    }
    const fromPage = compact ? await Apod.pageImage(compact, budget) : null;
    return fromPage && !candidates.includes(fromPage) && await Apod.isImage(fromPage, budget) ? fromPage : null;
  }

  // NASA's image host resizes on request ("…/dynamicimage/…?w=&h="). Ask for the size the
  // page needs, never larger than the original (the host would scale it up).
  static sized(image: string, max: number): string {
    let url: URL;
    try { url = new URL(image); } catch { return image; }
    if (url.hostname !== "assets.science.nasa.gov") return image;
    // Originals under /content/dam/ are served as uploaded, often several times larger than
    // they need to be. The same file under /dynamicimage/ is re-encoded and never scaled up.
    if (url.pathname.startsWith("/content/dam/")) {
      if (!/\.(jpe?g|png)$/i.test(url.pathname)) return image;
      url.pathname = url.pathname.replace("/content/dam/", "/dynamicimage/assets/");
      // The host can't turn a PNG into anything smaller, so a PNG is asked for at fewer pixels
      const size = /\.png$/i.test(url.pathname) ? Math.min(max, 1280) : max;
      url.search = `?w=${size}&h=${size}&fit=clip`;
      url.hash = "";
      return url.toString();
    }
    if (!url.pathname.startsWith("/dynamicimage/")) return image;
    const w = Number(url.searchParams.get("w")) || 0;
    const h = Number(url.searchParams.get("h")) || 0;
    if (w > 0 && h > 0) {
      const scale = max / Math.max(w, h);
      if (scale >= 1) return image;
      url.searchParams.set("w", String(Math.round(w * scale)));
      url.searchParams.set("h", String(Math.round(h * scale)));
    } else if (max <= CONFIG.APOD_THUMB) {
      // Original size unknown: only the thumbnail is worth the risk of scaling up
      url.searchParams.set("w", String(max));
      url.searchParams.set("h", String(max));
    } else {
      return image;
    }
    return url.toString();
  }

  static async parse(d: ApodEntry, budget: Budget): Promise<Picture | null> {
    const compact = Apod.day(d);
    const image = await Apod.findImage(d, compact, budget);
    if (!image) return null;
    const src = (max: number): string => imageUrl({ source: "apod", u: Apod.sized(image, max) });
    const link = [d.permalink, d.url, d.basic_html_url].find((l): l is string => typeof l === "string" && /^https:\/\/([a-z0-9-]+\.)*nasa\.gov\//i.test(l))
      || (compact ? `https://apod.nasa.gov/apod/ap${compact.slice(2)}.html` : "https://apod.nasa.gov/apod/");
    const credit = Apod.text(d.credit, 160).replace(/^(image\s+)?credits?(\s*(and|&)\s*copyright)?\s*:\s*/i, "");
    const holder = Apod.text(d.copyright, 120);
    const owned = holder && !/public domain/i.test(holder) && !credit.toLowerCase().includes(holder.toLowerCase());
    const creditLine = [credit && `Image: ${credit}`, owned && `© ${holder}`].filter(Boolean).join(" · ") || "Image: NASA";
    const video = String(d.media_type || "").toLowerCase() === "video";
    const caption = Apod.firstSentence(Apod.text(d.explanation, 1500));
    return {
      id: `apod:${compact || d.post_id || image.slice(-48)}`,
      date: compact,
      title: Apod.text(d.title, 200),
      caption: video ? `${caption} (A video on NASA's site; this is a still from it.)` : caption,
      credit: `${creditLine}.`,
      link,
      src: { thumb: src(CONFIG.APOD_THUMB), sd: src(CONFIG.APOD_SD), hd: src(CONFIG.APOD_HD), portrait: src(CONFIG.APOD_SD) },
    };
  }

  static image(params: URLSearchParams): string | null {
    return Apod.imageSource(params.get("u") || "");
  }

  // Where the image proxy may follow a redirect to: the same NASA hosts it accepts, over https
  static redirectTarget(url: URL): string | null {
    return Apod.imageSource(url.href);
  }
}

const SOURCES: Record<"apod" | "bing", Source> = { apod: Apod, bing: Bing };

// Only the sources above; any other name (including inherited ones like "toString") is unknown
const sourceNamed = (name: string | null): Source | undefined =>
  name !== null && Object.hasOwn(SOURCES, name) ? SOURCES[name as keyof typeof SOURCES] : undefined;

class ApiController {
  static async handleWallpaperList(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const name = params.get("source") || "apod";
    const source = sourceNamed(name);
    if (!source) return HttpUtils.jsonResponse({ error: "Unknown source" }, 400);
    // The page's ?v= only busts browser caches; edge-cached lists expire within LIST_TTL_S
    return HttpUtils.cached(request, ctx, { source: name }, async () => {
      try {
        const images = await source.list(env);
        if (images.length === 0) return HttpUtils.jsonResponse({ error: "No photos" }, 502);
        return HttpUtils.jsonResponse({ images }, 200, { "Cache-Control": `public, max-age=${CONFIG.LIST_TTL_S}` });
      } catch {
        return HttpUtils.jsonResponse({ error: "Photo service unavailable" }, 502);
      }
    });
  }

  static async handleWallpaperImage(request: Request, ctx: ExecutionContext): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const name = params.get("source");
    const source = sourceNamed(name);
    const upstream = source?.image(params);
    if (!name || !source || !upstream) return HttpUtils.jsonResponse({ error: "Unknown photo" }, 400);
    return HttpUtils.cached(request, ctx, { source: name, upstream }, async () => {
      try {
        return await HttpUtils.proxyImage(upstream, (url) => source.redirectTarget(url));
      } catch {
        return HttpUtils.jsonResponse({ error: "Photo service unavailable" }, 502);
      }
    });
  }
}

// Main Request Router
export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return HttpUtils.jsonResponse({ error: "Method not allowed" }, 405, { "Allow": "GET, HEAD" });
    }

    switch (new URL(request.url).pathname) {
      case "/api/wallpaper":
        return ApiController.handleWallpaperList(request, env, ctx);
      case "/api/wallpaper/image":
        return ApiController.handleWallpaperImage(request, ctx);
      default:
        return HttpUtils.jsonResponse({ error: "Not found" }, 404);
    }
  },
} satisfies ExportedHandler<Env>;
