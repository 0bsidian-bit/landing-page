// Records what the JS worker (tests/ref/worker.mjs) does, as the cases the Rust port must match.
//   node tests/ref/record.mjs            write tests/cases.json from tests/fixtures/live.json
//   node tests/ref/record.mjs --live     first snapshot the real NASA and Bing feeds into that file
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import worker, { Apod, Bing, clip } from "./worker.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, "..", "fixtures", "live.json");
const OUT = join(here, "..", "cases.json");

// ---------- a fake upstream: routes keyed by "METHOD url" ----------
let routes = {};
let calls = [];
const realFetch = globalThis.fetch;
let recordLive = null; // when set, real fetches are made and stored here

function mockResponse(r) {
  const headers = new Headers(r.headers || {});
  return {
    ok: r.status >= 200 && r.status <= 299,
    status: r.status,
    headers,
    body: r.body ?? "",
    async text() { return r.body ?? ""; },
    async json() { return JSON.parse(r.body ?? ""); },
  };
}

globalThis.fetch = async (url, init = {}) => {
  const method = init.method || "GET";
  const h = new Headers(init.headers || {});
  calls.push([method, String(url), h.get("accept") || "", h.get("user-agent") || "", init.redirect || "follow"].join(" "));
  const key = `${method} ${url}`;
  if (recordLive) {
    const res = await realFetch(url, init);
    const keep = {};
    for (const n of ["content-type", "location"]) if (res.headers.get(n) !== null) keep[n] = res.headers.get(n);
    const isImage = /^image\//i.test(keep["content-type"] || "");
    const body = method === "HEAD" || isImage ? "" : await res.clone().text();
    recordLive[key] = { status: res.status, headers: keep, body };
    return res;
  }
  await Promise.resolve(); // settle like a real network call
  const r = routes[key];
  if (!r) throw new TypeError(`fetch failed: ${key}`);
  return mockResponse(r);
};
// The edge cache is always empty; the key it is asked for is recorded with the upstream calls
globalThis.caches = { default: { match: async (key) => { calls.push(`CACHE ${key.url}`); return undefined; }, put: async () => {} } };
const ctx = { waitUntil() {} };

// ---------- live snapshot ----------
if (process.argv.includes("--live")) {
  recordLive = {};
  for (const s of ["apod", "bing"]) {
    const res = await worker.fetch(new Request(`https://lokeshtewari.uk/api/wallpaper?source=${s}`), { BING_MARKET: "en-US" }, ctx);
    console.log(s, res.status);
  }
  mkdirSync(dirname(FIXTURE), { recursive: true });
  writeFileSync(FIXTURE, JSON.stringify(recordLive, null, 1));
  recordLive = null;
  console.log(`wrote ${Object.keys(JSON.parse(readFileSync(FIXTURE))).length} upstream responses`);
}
const live = existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, "utf8")) : {};

// ---------- pure-function cases ----------
const fnCases = [];
function rec(fn, args, run) {
  try {
    fnCases.push({ fn, args, json: JSON.stringify(run()) });
  } catch (e) {
    fnCases.push({ fn, args, err: `${e.name}: ${e.message}` });
  }
}

const WS = [" ", " ", " ", " ", " ", " ", " ", " ", "　", "﻿", "\u0085", "᠎", "\u000b", "\u000c"];
const texts = [
  "", " ", "plain", "<b>Bold</b> text , here .", "a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos; &nbsp;f",
  "&rsquo;&lsquo;&rdquo;&ldquo;&ndash;&mdash;&hellip;", "&AMP; &Amp; &bogus; &amp", "&#65;&#x42;&#X43;&#x1F600;&#128512;",
  "&#x26;#60;", "&#38;lt;", "&#x110000;", "&#1114112;", "&#xFFFFFFFFFFFFFFFFFFFF;", "&#0;", "&#x0;", "&#xD800;",
  "<p>Line one.\n\nLine two!</p>", "<a href='x'>link</a>text<br/>more", "<<b>>", "x < y > z", "tab\there", "  lead and trail  ",
  ...WS.map(w => `a${w}b ${w},c${w}`), "word , word ; word : word ! word ? word .", "é ñ 中文 😀 text",
  "😀".repeat(5), "a".repeat(3000),
  // numeric references: at most 6 hex or 7 decimal digits; 0 or past U+10FFFF becomes a space
  "&#x1234567;", "&#x10FFFF;", "&#x10ffff;x", "&#xFFFFFF;", "&#12345678;", "&#1114111;", "&#1114112;", "&#9999999;",
  "&#xD83D;&#xDE00;", "&#55357;&#56832;", "&#xDE00;&#xD83D;", "a&#x20;&#x2C;b", "&#x;", "&#;", "&#x00041;",
  // named references are looked up on a plain object
  "&constructor;", "&CONSTRUCTOR;", "&toString;", "&tostring;", "&hasownproperty;", "&proto;", "<i>" + "x ".repeat(900) + "</i>",
];
for (const t of texts) for (const max of [0, 5, 7, 120, 160, 200, 1500]) rec("text", [t, max], () => Apod.text(t, max));
for (const v of [null, 42, true, ["a"], { a: 1 }]) rec("text", [v, 10], () => Apod.text(v, 10));
// cut exactly through an emoji
rec("text", ["ab😀cd", 3], () => Apod.text("ab😀cd", 3));

const sentences = [
  "", "Short.", "This sentence is long enough to count. Second one.", "Exactly twenty chars. Next",
  "Nineteen chars here. x", "No punctuation at all in this fairly long line of text that keeps going and going",
  "Is this a question that is long enough? Yes it is.", "Wow this is exciting stuff indeed! More follows.",
  "Version 1.2 of the thing was released today. Then", "Ends with period at the very end.",
  "x".repeat(19) + ". tail", "x".repeat(20) + ". tail", "x".repeat(220) + ". tail", "x".repeat(221) + ". tail",
  "😀".repeat(10) + ". tail", "😀".repeat(9) + "x. tail", "word ".repeat(60), "word ".repeat(36) + "end",
  "a".repeat(200), "b ".repeat(100) + "c".repeat(30), "Dr. Smith went to Washington and then did more things. Yes.",
  "Ends with. sep x", "First sentence is fine here. Next", "First sentence is fine here.﻿Next",
  "First sentence is fine here.\u0085Next", "😀".repeat(100), "x".repeat(179) + "😀" + "y".repeat(20),
];
for (const s of sentences) rec("firstSentence", [s], () => Apod.firstSentence(s));

const urls = [
  "https://apod.nasa.gov/apod/image/2610/a.jpg", "http://apod.nasa.gov/apod/image/a.jpg", "HTTP://apod.nasa.gov/a.jpg",
  "https://APOD.NASA.GOV/A.JPG", "https://nasa.gov/x.png", "https://evilnasa.gov/x.png", "https://nasa.gov.evil.com/x.png",
  "https://u:p@apod.nasa.gov/a.jpg", "https://apod.nasa.gov:8443/a.jpg", "https://apod.nasa.gov:443/a.jpg",
  "https://science.nasa.gov/wp-content/themes/nasa/logo.png", "https://science.nasa.gov/nasa-logo.svg",
  "https://science.nasa.gov/NASA-LOGO.png", "https://apod.nasa.gov/a.jpg#frag", "https://apod.nasa.gov/a b.jpg",
  "https://apod.nasa.gov/a.jpg?x=1 2&y=é", "https://xn--nasa-gov.com/a.jpg", "https://apod.nasa.gov./a.jpg",
  "ftp://apod.nasa.gov/a.jpg", "//apod.nasa.gov/a.jpg", "not a url", "", "https://" + "a".repeat(500) + ".nasa.gov",
  "https://apod.nasa.gov/" + "a".repeat(470), "https://apod.nasa.gov/%7Efoo/../b.jpg", "https://ÁPOD.nasa.gov/a.jpg",
  "https://assets.science.nasa.gov/dynamicimage/assets/x.jpg?w=4000&h=3000", "https://[::1]/a.jpg",
  "https://apod.nasa.gov\\image\\a.jpg", " https://apod.nasa.gov/a.jpg ", "https://apod.nasa.gov/a.jpg\n",
];
for (const u of [...urls, null, 5, ["https://apod.nasa.gov/a.jpg"]]) rec("imageSource", [u], () => Apod.imageSource(u));

const dates = ["2026-10-29", "2026-10-29T00:00:00", "x 2026-1-2", "date: 2026-10-29 and 2025-01-01", "20261029", "",
  "٢٠٢٦-١٠-٢٩", "2026-10-2"];
for (const v of [...dates, null, 0, 1, 20261029, true, false, ["2026-10-29"], [["2026-10-29"], 1], { a: 1 }, 1.5e21, -0]) {
  rec("day", [{ date: v }], () => Apod.day({ date: v }));
}
rec("day", [null], () => Apod.day(null));
rec("day", [{}], () => Apod.day({}));

const big = "https://assets.science.nasa.gov/dynamicimage/assets/science/a.jpg";
const sizedUrls = [
  `${big}?w=4000&h=3000`, `${big}?w=1000&h=800`, `${big}?w=4000`, `${big}`, `${big}?w=0&h=0`, `${big}?w=abc&h=10`,
  `${big}?w=%204000%20&h=3000`, `${big}?w=0x10&h=0x20`, `${big}?w=1e4&h=5e3`, `${big}?w=Infinity&h=10`, `${big}?w=-5&h=10`,
  `${big}?w=4000&h=3000&w=1`, `${big}?a=b+c&w=4000&h=3000&q=%C3%A9`, `${big}?w=4000&h=3000#frag`, `${big}?w=4001&h=3001`,
  `${big}?w=4000.5&h=3000`, `${big}?w=+4000&h=3000`, `${big}?w=.5e4&h=3000`, `${big}?w=4000&h=3000&x=a%20b*~`,
  "https://science.nasa.gov/dynamicimage/a.jpg?w=4000&h=3000", "https://assets.science.nasa.gov/other/a.jpg?w=4000&h=3000",
  "not a url", `${big}?w=12px&h=10`, `${big}??w=4000&h=3000`, `${big}?w=4000&h=3000&`, `${big}?w=1_000&h=10`, `${big}?w=0b101&h=0o7`, `${big}?w=%E2%80%A84000&h=3000`,
];
const dam = "https://assets.science.nasa.gov/content/dam/science/a";
sizedUrls.push(`${dam}.jpg`, `${dam}.JPEG?x=1#f`, `${dam}.png`, `${dam}.gif`, `${dam}%20b.jpg`);
for (const u of sizedUrls) for (const max of [480, 2048, 3840]) rec("sized", [u, max], () => Apod.sized(u, max));

for (const m of ["en-US", "en-GB", "EN-us", "en-USA", "", "xx-YY", 5, null]) {
  rec("market", [{ BING_MARKET: m }], () => Bing.market({ BING_MARKET: m }));
}
rec("market", [null], () => Bing.market(null));

const copyrights = ["Some place, Country (© Photographer/Agency)", "No credit here", "", "Place (© A) (© B)",
  "Place (©A)  ", "Place(© x)", "Line\nbreak (© y)", "Place (© multi\nline)", "Place (© x) trailing", "(© only)",
  "Place sep (© z)", "Place (© n)", "Place (©)", "Place (c Photographer)"];
for (const c of copyrights) rec("splitCopyright", [c], () => Bing.splitCopyright(c));

const clipVals = ["  hi  ", "x".repeat(500), null, 5, " a﻿", "a\u0085"];
for (const v of clipVals) rec("clip", [v, 10], () => clip(v, 10));

const bingImgs = [
  { urlbase: "/th?id=OHR.Place_EN-US123", startdate: "20261029", title: "T", copyright: "Place (© P)", copyrightlink: "https://www.bing.com/search?q=x" },
  { urlbase: "/th?id=OHR.Place_EN-US123&rf=x", startdate: 20261029, title: 5, copyright: null, copyrightlink: "https://evil.com/" },
  { urlbase: "/th?id=OHR.Bad id" }, { urlbase: "/th?id=NOTOHR.x" }, { urlbase: "/th" }, { urlbase: "" }, {},
  { urlbase: 5 }, { urlbase: ["/th?id=OHR.X"] }, { urlbase: "/th?id=OHR.A%2BB" }, { urlbase: "/th?id=OHR.A+B" },
  { urlbase: "/th?id=OHR." + "a".repeat(121) }, { urlbase: "/th?id=OHR.X", startdate: ["20261029"] },
  { urlbase: "/th?id=OHR.X", startdate: "2026102" }, { urlbase: "/th?id=OHR.X", title: "  t  ".repeat(100) },
  { urlbase: "/th?id=OHR.X?id=OHR.Y" }, { urlbase: "/th?a=1?id=OHR.Z" }, { urlbase: "/th?id=OHR.X", copyrightlink: "https://www.bing.com" },
  null,
];
for (const img of bingImgs) rec("bingParse", [img], () => Bing.parse(img));

for (const q of ["id=OHR.X&res=UHD", "id=OHR.X", "id=OHR.X&res=640x480", "id=bad&res=UHD", "", "id=OHR.X&res=1080x1920",
  "id=OHR.X&id=OHR.Y&res=400x240", "res=UHD"]) {
  rec("bingImage", [q], () => Bing.image(new URLSearchParams(q)));
}
for (const q of ["u=https%3A%2F%2Fapod.nasa.gov%2Fa.jpg", "u=", "", "u=https://example.com/a.jpg", "u=http://apod.nasa.gov/x.jpg"]) {
  rec("apodImage", [q], () => Apod.image(new URLSearchParams(q)));
}

// pageImage: the day's classic page, as HTML
const pages = [
  `<a href="image/2610/Full.jpg"><img src="image/2610/Full_1024.jpg"></a>`,
  `<IMG SRC="image/2610/only.png" alt=x>`, `<a href='https://apod.nasa.gov/apod/image/2610/abs.webp'>x</a>`,
  `<a href=image/2610/bare.gif>x</a>`, `<a href="https://evil.com/apod/image/x.jpg">x</a>`, `<a href="image/x.mp4">v</a>`,
  `<a class="y" href = "image/2610/spaced.JPEG" >x</a>`, `<a href="image/a b.jpg">`, `nothing here`, ``,
  `<a href="/apod/image/2610/root.jpg">x</a><img src="image/2610/second.jpg">`, `<a\nhref="image/2610/nl.avif">`,
  `<a href="image/2610/x.jpgz">x</a><img src="image/2610/y.jpg">`, `<a href="image/2610/é.jpg">x</a>`,
];
for (const html of pages) {
  routes = { "GET https://apod.nasa.gov/apod/ap261029.html": { status: 200, headers: { "content-type": "text/html" }, body: html } };
  calls = [];
  const out = await Apod.pageImage("20261029", { left: 5 });
  fnCases.push({ fn: "pageImage", args: [html], json: JSON.stringify(out) });
}

// ---------- whole-request scenarios ----------
const scenarios = [];
async function scenario(name, path, routeTable, { method = "GET", env = { BING_MARKET: "en-US" } } = {}) {
  routes = routeTable;
  calls = [];
  const out = { name, request: { method, url: `https://lokeshtewari.uk${path}` }, env, routes: routeTable };
  try {
    const res = await worker.fetch(new Request(out.request.url, { method }), env, ctx);
    const headers = [...res.headers].sort();
    out.expect = { status: res.status, headers, body: await res.text() };
  } catch (e) {
    out.expect = { throws: `${e.name}: ${e.message}` };
  }
  out.expect.calls = [...calls].sort();
  scenarios.push(out);
}

const APOD = "GET https://science.nasa.gov/wp-json/wp/v2/apod-basic?per_page=25";
const bingFeed = (mkt = "en-US") => `GET https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=${mkt}`;
const jpg = { status: 200, headers: { "content-type": "image/jpeg" }, body: "" };
const html = { status: 200, headers: { "content-type": "text/html" }, body: "<html></html>" };
const json = (v) => ({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(v) });

if (Object.keys(live).length) {
  await scenario("live apod list", "/api/wallpaper?source=apod", live);
  await scenario("live apod list (default source)", "/api/wallpaper", live);
  await scenario("live bing list", "/api/wallpaper?source=bing", live);
}

const entry = (day, extra = {}) => ({ date: `${day}T00:00:00`, title: `<b>Title ${day}</b>`, explanation: `Explanation for ${day} which is long enough. More text.`, credit: "Image Credit &amp; Copyright: Someone", copyright: "Someone", media_type: "image", ...extra });
const img = (n) => `https://apod.nasa.gov/apod/image/2610/${n}.jpg`;
const crafted = [
  entry("2026-10-29", { hdurl: img("a"), url: img("a_small") }),
  entry("2026-10-28", { hdurl: img("missing"), url: img("b") }),
  entry("2026-10-27", { hdurl: "https://science.nasa.gov/nasa-logo.png", url: "https://science.nasa.gov/article" }),
  entry("2026-10-26", { hdurl: img("d"), media_type: "VIDEO", copyright: "Public Domain" }),
  entry("2026-10-25", { url: img("e"), credit: "Credits and copyright: <a href='x'>Team</a>", copyright: "\nTeam\n" }),
  entry("2026-10-24", { hdurl: img("f"), permalink: "https://science.nasa.gov/apod/f/", credit: "", copyright: "" }),
  entry("2026-10-23", { hdurl: img("g"), permalink: "http://evil.com/", url: "HTTPS://SCIENCE.NASA.GOV/x" }),
  { date: null, post_id: 1234, hdurl: img("h"), title: "No date" },
  { post_id: { a: 1 }, hdurl: img("i") },
  ["array entry"], null, 5, "string",
  entry("2026-10-22", { hdurl: img("a"), url: img("a") }),
  entry("2026-10-21", { hdurl: "http://apod.nasa.gov/apod/image/2610/j.jpg", explanation: "x".repeat(300) }),
  entry("2026-10-20", { hdurl: "https://assets.science.nasa.gov/dynamicimage/assets/k.jpg?w=8000&h=6000" }),
  entry("2026-10-19", { hdurl: "https://assets.science.nasa.gov/dynamicimage/assets/l.jpg" }),
  entry("2026-10-18", { hdurl: img("m"), copyright: "Someone Else" }),
  entry("2026-10-17", { hdurl: img("n") }), entry("2026-10-16", { hdurl: img("o") }), entry("2026-10-15", { hdurl: img("p") }),
];
const craftedRoutes = {
  [APOD]: json(crafted),
  [`HEAD ${img("a")}`]: jpg, [`HEAD ${img("missing")}`]: { status: 404, headers: { "content-type": "text/html" }, body: "" },
  [`HEAD ${img("b")}`]: { status: 200, headers: { "content-type": "image/png; charset=x" }, body: "" },
  "GET https://apod.nasa.gov/apod/ap261027.html": { status: 200, headers: {}, body: `<a href="image/2610/c.jpg"><img src="image/2610/c_s.jpg"></a>` },
  "HEAD https://apod.nasa.gov/apod/image/2610/c.jpg": { status: 200, headers: { "content-type": "image/webp" }, body: "" },
  [`HEAD ${img("d")}`]: jpg, [`HEAD ${img("e")}`]: { status: 200, headers: { "content-type": "image/jpegx" }, body: "" },
  "GET https://apod.nasa.gov/apod/ap261025.html": { status: 404, headers: {}, body: "" },
  [`HEAD ${img("f")}`]: jpg, [`HEAD ${img("g")}`]: jpg, [`HEAD ${img("h")}`]: jpg, [`HEAD ${img("i")}`]: jpg,
  [`HEAD ${img("j")}`]: { status: 200, headers: { "content-type": "IMAGE/JPEG" }, body: "" },
  "HEAD https://assets.science.nasa.gov/dynamicimage/assets/k.jpg?w=8000&h=6000": jpg,
  "HEAD https://assets.science.nasa.gov/dynamicimage/assets/l.jpg": jpg,
  [`HEAD ${img("m")}`]: jpg, [`HEAD ${img("n")}`]: jpg, [`HEAD ${img("o")}`]: jpg, [`HEAD ${img("p")}`]: jpg,
};
await scenario("crafted apod list", "/api/wallpaper?source=apod", craftedRoutes);
await scenario("apod feed 500", "/api/wallpaper?source=apod", { [APOD]: { status: 500, headers: {}, body: "" } });
await scenario("apod feed bad json", "/api/wallpaper?source=apod", { [APOD]: { status: 200, headers: {}, body: "{oops" } });
await scenario("apod feed not array", "/api/wallpaper?source=apod", { [APOD]: json({ a: 1 }) });
await scenario("apod feed empty", "/api/wallpaper?source=apod", { [APOD]: json([]) });
await scenario("apod feed unreachable", "/api/wallpaper?source=apod", {});
await scenario("apod bad entity", "/api/wallpaper?source=apod", { [APOD]: json([entry("2026-10-29", { hdurl: img("a"), title: "&#x110000;" })]), [`HEAD ${img("a")}`]: jpg });
// every probe fails, so pages are tried and the budget runs out
const many = Array.from({ length: 20 }, (_, i) => entry(`2026-09-${String(30 - i).padStart(2, "0")}`, { hdurl: img(`z${i}`), url: img(`y${i}`) }));
await scenario("apod budget exhausted", "/api/wallpaper?source=apod", { [APOD]: json(many) });
const someGood = { [APOD]: json(many) };
for (let i = 0; i < 20; i += 3) someGood[`HEAD ${img(`y${i}`)}`] = jpg;
await scenario("apod budget mixed", "/api/wallpaper?source=apod", someGood);

const bingData = { images: [
  { urlbase: "/th?id=OHR.One_EN-US1", startdate: "20261029", title: "One", copyright: "Place (© P)", copyrightlink: "https://www.bing.com/search?q=1" },
  { urlbase: "/th?id=bad" }, { urlbase: "/th?id=OHR.Two_EN-US2", startdate: 20261028 }, null,
] };
await scenario("bing list", "/api/wallpaper?source=bing", { [bingFeed()]: json(bingData) });
await scenario("bing list en-GB", "/api/wallpaper?source=bing", { [bingFeed("en-GB")]: json(bingData) }, { env: { BING_MARKET: "en-GB" } });
await scenario("bing list bad market", "/api/wallpaper?source=bing", { [bingFeed()]: json(bingData) }, { env: { BING_MARKET: "nope" } });
await scenario("bing list no images", "/api/wallpaper?source=bing", { [bingFeed()]: json({ images: "x" }) });
await scenario("bing list urlbase number", "/api/wallpaper?source=bing", { [bingFeed()]: json({ images: [{ urlbase: 7 }] }) });
await scenario("bing feed 404", "/api/wallpaper?source=bing", { [bingFeed()]: { status: 404, headers: {}, body: "" } });
await scenario("bing feed null", "/api/wallpaper?source=bing", { [bingFeed()]: json(null) });

for (const s of ["nope", "", "__proto__", "toString", "constructor", "hasOwnProperty", "valueOf", "apod&source=bing"]) {
  await scenario(`list source=${s}`, `/api/wallpaper?source=${s}`, {});
}

const I = "/api/wallpaper/image?";
const enc = encodeURIComponent;
await scenario("image bing ok", `${I}source=bing&id=OHR.X&res=UHD`, { "GET https://www.bing.com/th?id=OHR.X_UHD.jpg": { status: 200, headers: { "content-type": "image/jpeg" }, body: "JPEGDATA" } });
await scenario("image bing default res", `${I}source=bing&id=OHR.X`, { "GET https://www.bing.com/th?id=OHR.X_1920x1080.jpg": { status: 200, headers: { "content-type": "image/jpeg" }, body: "J" } });
await scenario("image bing bad res", `${I}source=bing&id=OHR.X&res=1x1`, {});
await scenario("image apod ok", `${I}source=apod&u=${enc(img("a"))}`, { [`GET ${img("a")}`]: { status: 200, headers: { "content-type": "image/png" }, body: "PNG" } });
await scenario("image apod html", `${I}source=apod&u=${enc(img("a"))}`, { [`GET ${img("a")}`]: html });
await scenario("image apod 500", `${I}source=apod&u=${enc(img("a"))}`, { [`GET ${img("a")}`]: { status: 500, headers: { "content-type": "image/png" }, body: "" } });
await scenario("image apod svg", `${I}source=apod&u=${enc(img("a"))}`, { [`GET ${img("a")}`]: { status: 200, headers: { "content-type": "image/svg+xml" }, body: "<svg/>" } });
await scenario("image apod unreachable", `${I}source=apod&u=${enc(img("a"))}`, {});
await scenario("image apod outside host", `${I}source=apod&u=${enc("https://example.com/a.jpg")}`, {});
const redir = (to) => ({ status: 302, headers: { location: to }, body: "" });
const R = "https://apod.nasa.gov/apod/image/";
await scenario("image redirect outside", `${I}source=apod&u=${enc(R + "r1.jpg")}`, { [`GET ${R}r1.jpg`]: redir("https://evil.example.com/x.jpg") });
await scenario("image redirect nasa", `${I}source=apod&u=${enc(R + "r2.jpg")}`, { [`GET ${R}r2.jpg`]: redir("https://assets.science.nasa.gov/a.jpg"), "GET https://assets.science.nasa.gov/a.jpg": { status: 200, headers: { "content-type": "image/gif" }, body: "GIF" } });
await scenario("image redirect http", `${I}source=apod&u=${enc(R + "r3.jpg")}`, { [`GET ${R}r3.jpg`]: redir(`http://apod.nasa.gov/apod/image/a.jpg`), [`GET ${R}a.jpg`]: jpg });
await scenario("image redirect relative", `${I}source=apod&u=${enc(R + "r4.jpg")}`, { [`GET ${R}r4.jpg`]: redir("/apod/image/a.jpg"), [`GET ${R}a.jpg`]: jpg });
await scenario("image redirect loop", `${I}source=apod&u=${enc(R + "r5.jpg")}`, { [`GET ${R}r5.jpg`]: redir("r5.jpg") });
await scenario("image redirect no location", `${I}source=apod&u=${enc(R + "r6.jpg")}`, { [`GET ${R}r6.jpg`]: { status: 301, headers: {}, body: "" } });
await scenario("image redirect bad location", `${I}source=apod&u=${enc(R + "r7.jpg")}`, { [`GET ${R}r7.jpg`]: redir("https://[bad") });
await scenario("image 304", `${I}source=apod&u=${enc(R + "r8.jpg")}`, { [`GET ${R}r8.jpg`]: { status: 304, headers: { "content-type": "image/jpeg" }, body: "" } });
await scenario("image bing redirect outside", `${I}source=bing&id=OHR.X&res=UHD`, { "GET https://www.bing.com/th?id=OHR.X_UHD.jpg": redir("https://evil.example.com/") });
await scenario("image bing redirect same", `${I}source=bing&id=OHR.X&res=UHD`, { "GET https://www.bing.com/th?id=OHR.X_UHD.jpg": redir("/th?id=OHR.Y_UHD.jpg"), "GET https://www.bing.com/th?id=OHR.Y_UHD.jpg": jpg });
for (const [label, to] of [["lookalike", "https://www.bing.com.evil.com/x.jpg"], ["port", "https://www.bing.com:8443/x.jpg"], ["userinfo", "https://u:p@www.bing.com/x.jpg"], ["subdomain", "https://th.bing.com/x.jpg"]]) {
  await scenario(`image bing redirect ${label}`, `${I}source=bing&id=OHR.X&res=UHD`, { "GET https://www.bing.com/th?id=OHR.X_UHD.jpg": redir(to), [`GET ${to}`]: jpg });
}
await scenario("image bing redirect http", `${I}source=bing&id=OHR.X&res=UHD`, { "GET https://www.bing.com/th?id=OHR.X_UHD.jpg": redir("http://www.bing.com/a") });
for (const s of ["", "nope", "toString", "__proto__"]) await scenario(`image source=${s}`, `${I}source=${s}&u=x`, {});
await scenario("image no source", `${I}u=x`, {});
await scenario("post", "/api/wallpaper", {}, { method: "POST" });
await scenario("put image", "/api/wallpaper/image", {}, { method: "PUT" });
await scenario("head list", "/api/wallpaper?source=bing", { [bingFeed()]: json(bingData) }, { method: "HEAD" });
await scenario("unknown path", "/api/other", {});
await scenario("trailing slash", "/api/wallpaper/", {});
await scenario("encoded path", "/api/%77allpaper", {});
// cache keys hold only what the answer depends on
await scenario("list extra params", "/api/wallpaper?source=bing&v=3&x=%20y", { [bingFeed()]: json(bingData) });
await scenario("list double question mark", "/api/wallpaper??source=bing", {});
await scenario("list repeated source", "/api/wallpaper?source=bing&source=apod", { [bingFeed()]: json(bingData) });
await scenario("image extra params", `${I}cb=1&source=apod&u=${enc(img("a"))}&z=9`, { [`GET ${img("a")}`]: { status: 200, headers: { "content-type": "image/png" }, body: "PNG" } });
await scenario("image encoded upstream", `${I}source=apod&u=${enc("https://assets.science.nasa.gov/dynamicimage/a b.jpg?w=10&h=20")}`, { "GET https://assets.science.nasa.gov/dynamicimage/a%20b.jpg?w=10&h=20": jpg });
await scenario("image double question mark", `/api/wallpaper/image??source=bing&id=OHR.X&res=UHD`, {});
await scenario("list fragment", "/api/wallpaper?source=bing#frag", { [bingFeed()]: json(bingData) });

writeFileSync(OUT, JSON.stringify({ functions: fnCases, scenarios }, null, 1));
console.log(`recorded ${fnCases.length} function cases and ${scenarios.length} scenarios`);
globalThis.fetch = realFetch;
