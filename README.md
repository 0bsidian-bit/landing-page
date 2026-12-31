# 0bsidian

A search homepage set on a new picture every day. It runs on Cloudflare Workers with no framework and no API keys. The page is TypeScript, compiled to plain scripts; the picture API is a Worker written in Rust.

## Features

- **Search.** Google, DuckDuckGo, Bing, PubMed, Wikipedia or YouTube, with `!g` `!ddg` `!b` `!pm` `!w` `!yt` bangs. The engine name follows a bang as you type it, and typing an address like `github.com` goes straight there.
- **SearXNG.** The engine menu also opens searches directly on `search.lokeshtewari.uk` from the local network or Tailnet.
- **Suggestions and recent searches** under the bar, with arrow keys to pick. Both can be turned off in settings.
- **Your own shortcodes,** such as `!bnf`, for any site with a search address (`%s` marks where the words go).
- **Shortcuts.** Up to 12 tiles with each site's icon (`Alt` + `1`–`9`). A removed tile can be undone.
- **Clock and date.**
- **Picture of the day.** NASA's Astronomy Picture of the Day, Bing's photo of the day, or one of four painted scenes. Text and accent colours adapt to each picture.

## Privacy

Everything a visitor saves (shortcuts, shortcodes, settings, recent searches) stays in their browser's `localStorage`. There are no accounts, analytics, cookies or third-party scripts. Searches go straight from the browser to the chosen engine. While suggestions are on, the typed words are passed through the worker to DuckDuckGo; they are posted in the request body and not stored. Selecting SearXNG turns off these web suggestions. Shortcut icons are fetched by host name from Google, through the worker. Pictures are passed through the worker, so browsers never contact NASA or Microsoft.

## API

| Route | Returns | Edge cache |
|---|---|---|
| `GET /api/wallpaper?source=apod\|bing` | Recent pictures: title, caption, credit, link, image URLs | 30 min |
| `GET /api/icon?host=…` | A public site's icon, for shortcuts | 7 days |
| `POST /api/suggest` | Search suggestions for the words in the body (same-site only) | none |
| `GET /api/wallpaper/image?source=…` | One image passed through from NASA or Bing | 7 days |

- **Smaller pictures:** NASA originals are asked for through its image host at the size needed.
- **NASA:** read from `science.nasa.gov/wp-json/wp/v2/apod-basic`. Each candidate image is checked with `HEAD`, falling back to the day's `apod.nasa.gov` page; the checks stay under Workers' 50-subrequest limit. Images are requested at 480, 2048 and 3840 px.
- **Bing:** read from `bing.com/HPImageArchive.aspx` for the last 8 days (region set by `BING_MARKET`). Images are fetched by `OHR.` id at fixed sizes.
- **Image proxy:** only `nasa.gov` hosts and `www.bing.com` are allowed. Redirects are followed one hop at a time (at most 3), each re-checked. Only JPEG, PNG, WebP, GIF and AVIF are passed on.
- **Stale while refreshing:** a list older than 30 minutes is answered from the cache and rebuilt behind the answer, for up to 6 hours.
- **Limits:** suggestions and icons allow 300 requests a minute from one address; API answers carry their own security headers.
- **Cache keys** hold only the source (and the upstream image), so extra query strings can't force fresh upstream fetches.
- **Own domain only:** on `*.workers.dev` the Cache API stores nothing, so every request there would hit NASA or Bing afresh. The worker answers `404` on those hosts; static files are still served.
- **Errors:** an unknown source or bad image request gets `400`, an upstream answer that isn't an image `404`, an unreachable upstream `502`. Methods other than `GET` and `HEAD` get `405`.

## Files

| File | Purpose |
|---|---|
| **Site** | |
| `src/pages/*.html` → `index.html`, `about.html`, `404.html`; `about.css` | Pages; `404.html` is served for unknown addresses |
| `src/site/styles.css` → `styles.css` | Styles; `data-tone="light"` flips the tokens for bright pictures |
| `src/site/app.ts` → `app.js` | Starts the page; bundles the modules below |
| `src/site/home.ts`, `search.ts` | Search bar, suggestions, shortcuts, clock; `search.ts` is what typed text does |
| `src/site/wallpaper.ts`, `scenery.ts` | Picture of the day and the painted scenes |
| `src/site/ui.ts`, `store.ts`, `types.ts` | Popups and sheets, saved settings, shared shapes |
| `src/site/boot.ts` → `boot.js` | Re-applies the last picture's colours before first paint |
| `src/sw/sw.ts` → `sw.js` | Offline app shell |
| `_headers` | Security headers and the CSP (same-origin only) |
| `favicon.svg`, `icons/`, `manifest.webmanifest`, `fonts/` | Icons, install manifest, self-hosted fonts |
| `robots.txt`, `sitemap.xml`, `llms.txt` | Crawler files |
| **Picture API (Rust)** | |
| `src/worker/api.rs` | Routes, NASA and Bing lists, image proxy |
| `src/worker/js.rs` | The JavaScript string, number and `JSON.stringify` rules the API keeps from its TypeScript original |
| `src/worker/worker_entry.rs` | Workers runtime glue: fetch event, edge cache, upstream requests |
| **Build and tests** | |
| `wrangler.jsonc` | Worker config: build command, static assets, `BING_MARKET` |
| `scripts/build.mjs` | Compiles the three browser scripts with esbuild |
| `scripts/build-worker.sh`, `rust-toolchain.toml` | Builds the Rust worker; the pinned Rust version |
| `src/*/tsconfig.json` | Strict type checking for the page and the service worker |
| `tests/parity.rs`, `tests/cases.json` | Replays the TypeScript worker's recorded behaviour against the Rust one |
| `tests/ref/` | That TypeScript worker and the recorder |
| `tests/search.test.mjs`, `tests/page.test.mjs` | What typed text does; the page itself in a real browser |
| `.github/workflows/check.yml` | Type check, build and tests on every pull request |

## Maintenance notes

- `?v=` numbers and the service worker cache name are worked out from the files by `npm run build`; there is nothing to bump by hand.
- After changing the shape of the picture list: bump `PICTURE_FEED_VERSION` in `wallpaper.ts`.
- After changing the default shortcuts (`DEFAULT_SHORTCUTS` in `home.ts`): bump `DEFAULT_SHORTCUTS_VERSION` so existing browsers pick them up once.
- To change what the API does on purpose: make the change in `tests/ref/worker.ts`, re-record (`node tests/ref/build-ref.mjs && node tests/ref/record.mjs`), then change the Rust until `npm test` passes. The recording is the spec.

## Development

Needs Node and [Rust](https://rustup.rs) (the version in `rust-toolchain.toml` installs itself).

```bash
npm install
npx wrangler dev   # site and API at http://localhost:8787, with real pictures
npm test           # the API and the search bar
```

Pushing to `main` deploys through Cloudflare Workers Builds, which installs Rust for the build.

Edit the files in `src/`, not `app.js`, `boot.js`, `sw.js` or `styles.css`: those four and the three pages are generated and not committed. Wrangler runs `npm run build` before every `wrangler dev` and deploy, and `wrangler dev` rebuilds when `src/` changes.

- `npm run build`: type-checks the page and service worker, writes `app.js`, `boot.js`, `sw.js` and `styles.css`, then builds the Rust worker into `build/`. Any error stops the build, and so the deploy.
- `npm test` (`cargo test`): replays 681 function results and 69 whole requests recorded from the TypeScript worker, byte for byte, including each request's cache key and split emoji.
- `.assetsignore` keeps sources, configs, tests and build output (`src/`, `scripts/`, `tests/`, `build/`, `target/`, Cargo and npm files) out of the served files.

[MIT licence](LICENSE)
