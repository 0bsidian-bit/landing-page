# 0bsidian

A browser homepage and pomodoro timer set on a new picture every day. It runs on Cloudflare Workers with no framework and no API keys. The page is TypeScript, compiled to plain scripts; the picture API is a Worker written in Rust.

## Features

- **Search homepage.** Search bar (Google, DuckDuckGo, Bing, PubMed, Wikipedia, YouTube) with `!g` `!ddg` `!b` `!pm` `!w` `!yt` bangs. Typing an address like `github.com` goes straight there. Up to 12 shortcuts (`Alt` + `1`–`9`), a clock, and an optional countdown.
- **Focus timer.** Focus, short and long breaks, auto-start, a daily goal. It keeps running across reloads and closed tabs. `/#focus` opens straight to it.
- **Picture of the day.** NASA's Astronomy Picture of the Day, Bing's photo of the day, or one of four scenes painted in the browser. Text and accent colours adapt to each picture, and the picture develops from grey to colour as a focus session runs.
- **Tasks, stats and sounds.** Pomodoro estimates per task, streaks and history, and rain, waves, fan and noise sounds made with the Web Audio API.
- **Extras.** A pop-out mini timer (Chromium), a progress-ring favicon, notifications, zen mode and keyboard shortcuts (`/`, `Space`, `R`, `S`, `T`, `F`, `P`).

## Privacy

Everything a visitor saves (tasks, shortcuts, settings, history) stays in their browser's `localStorage`. There are no accounts, analytics, cookies or third-party scripts. Searches go straight from the browser to the chosen engine. Pictures are passed through the worker, so browsers never contact NASA or Microsoft.

## Picture API

| Route | Returns | Edge cache |
|---|---|---|
| `GET /api/wallpaper?source=apod\|bing` | Recent pictures: title, caption, credit, link, image URLs | 30 min |
| `GET /api/wallpaper/image?…` | One image passed through from NASA or Bing | 7 days |

- **NASA:** read from `science.nasa.gov/wp-json/wp/v2/apod-basic`. Each candidate image is checked with `HEAD`, and the worker falls back to the day's `apod.nasa.gov` page. The checks stay under the 50-subrequest limit. Images are requested at 480, 2048 and 3840 px.
- **Bing:** read from `bing.com/HPImageArchive.aspx` for the last 8 days. Images are fetched by `OHR.` id at fixed sizes.
- **Image proxy:** only `nasa.gov` and `www.bing.com` hosts are allowed. Redirects are followed hop by hop, and each hop is re-checked. Only JPEG, PNG, WebP, GIF and AVIF are served. A bad request gets `400`, and an upstream answer that isn't an image gets `404`. Only `GET` and `HEAD` are accepted.

## Files

| File | Purpose |
|---|---|
| `index.html`, `about.html`, `about.css` | Pages |
| `styles.css` | Styles; `data-tone="light"` flips the tokens for bright pictures |
| `src/site/boot.ts` → `boot.js` | Re-applies the last picture's colours before first paint |
| `src/site/app.ts` → `app.js` | Everything in the browser |
| `src/worker/api.rs` | The picture API (Rust, compiled to WebAssembly) |
| `src/worker/js.rs` | The JavaScript string and number rules the API keeps from its TypeScript original |
| `src/worker/worker_entry.rs` | Workers runtime glue: fetch event, edge cache, upstream requests |
| `scripts/build-worker.sh`, `rust-toolchain.toml` | Builds the worker; the pinned Rust version |
| `tests/` | `cases.json`, recorded from the TypeScript worker (`tests/ref/`), replayed by `cargo test` |
| `src/sw/sw.ts` → `sw.js` | Offline app shell and notification clicks |
| `scripts/build.mjs` | Compiles the three browser scripts with esbuild |
| `_headers` | Security headers and the CSP (same-origin only) |
| `robots.txt`, `sitemap.xml`, `llms.txt` | Crawler files |

## Maintenance notes

- After changing `styles.css`, `app.ts` or `boot.ts`: bump its `?v=` in `index.html` and in `sw.ts`, and bump `CACHE` in `sw.ts`.
- After changing the shape of the picture list: bump `PICTURE_FEED_VERSION` in `app.ts`.
- After changing the default shortcuts (`DEFAULT_SHORTCUTS` in `app.ts`): bump `DEFAULT_SHORTCUTS_VERSION` so existing browsers pick them up once.
- `BING_MARKET` in `wrangler.jsonc` sets the Bing region (`en-US`, `en-GB`, …).

## Development

Needs Node and [Rust](https://rustup.rs) (the version in `rust-toolchain.toml` installs itself).

```bash
npm install
npx wrangler dev
```

The site runs at `http://localhost:8787` and fetches real pictures. Pushing to `main` deploys it through Cloudflare Workers Builds, which installs Rust for the build.

### TypeScript and the build

Edit the files in `src/`, not `app.js`, `boot.js` or `sw.js`: those three are generated and not committed. `wrangler.jsonc` runs `npm run build` before every `wrangler dev` and `wrangler deploy` (and `wrangler dev` rebuilds when `src/` changes).

- `npm run typecheck` checks the page (DOM) and the service worker (WebWorker) in strict mode, each with its own `tsconfig.json`.
- `npm run build` type-checks, writes `app.js`, `boot.js` and `sw.js` to the root, then builds the Rust worker into `build/`. Any error stops the build, and so the deploy.
- `npm test` (`cargo test`) replays `tests/cases.json`: every function result and whole request the TypeScript worker gave, byte for byte, lone surrogates included. To re-record after an intended change, edit `tests/ref/worker.ts`, then `node tests/ref/build-ref.mjs && node tests/ref/record.mjs`.
- Files in `src/`, `scripts/` and the configs are kept out of the served files by `.assetsignore`.

MIT licence
