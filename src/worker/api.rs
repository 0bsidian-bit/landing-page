//! The picture API: NASA's Astronomy Picture of the Day or Bing's photo of the day, served
//! through this site so visitors' browsers never contact a third party and the page can read
//! each photo's colours. Everything else is static.
//!
//! This is a port of the old `worker.js` and keeps its behaviour exactly: the recorded cases in
//! `tests/cases.json` are run against it by `cargo test`. Upstream requests go through the
//! [`Upstream`] trait, so the same code runs on Workers and in the tests.

use std::cell::Cell;
use std::sync::OnceLock;

use futures::future::join_all;
use regex_lite::Regex;
use serde_json::Value;
use url::{Url, form_urlencoded};

use crate::js::{self, JsStr, Json, is_ws, js};
use crate::pixels;

pub const LIST_TTL_S: u32 = 1800; // photos change once a day; check every half hour
/// Bump when the list changes shape or picks pictures differently, so a stored list from before a
/// deploy isn't served after it. The page asks with the same number (`PICTURE_FEED_VERSION`).
pub const LIST_VERSION: &str = "7";
pub const IMAGE_TTL_S: u32 = 7 * 86400; // image URLs never change content
const BING_ORIGIN: &str = "https://www.bing.com";
const BING_DEFAULT_MARKET: &str = "en-US";
const BING_DAYS: u32 = 8;
const BING_RESOLUTIONS: [&str; 4] = ["UHD", "1920x1080", "1080x1920", "400x240"];
// NASA's APOD feed (the old api.nasa.gov endpoint is being archived); newest 25 entries
const APOD_API: &str = "https://science.nasa.gov/wp-json/wp/v2/apod-basic?per_page=25";
const APOD_PAGE: &str = "https://apod.nasa.gov/apod/"; // each day's classic page is apYYMMDD.html
const APOD_DAYS: usize = 16; // newest entries whose pictures are looked up
const APOD_LISTED: usize = 12;
const APOD_THUMB: f64 = 480.0; // longest side, in pixels, of each size offered
const APOD_SD: f64 = 2048.0;
const APOD_HD: f64 = 3840.0;
const APOD_PNG: f64 = 1280.0;
// NASA's own file looks better than its resized copies, which are squeezed hard, so it is used
// where it isn't too heavy: (longest side in pixels, bytes)
const APOD_SD_ORIGINAL: (f64, u64) = (APOD_SD, 1_500_000);
const APOD_PORTRAIT_ORIGINAL: (f64, u64) = (APOD_HD, 1_500_000);
const APOD_HD_ORIGINAL: (f64, u64) = (6000.0, 3_000_000);
const APOD_START: usize = 64 * 1024; // enough of a file to find its size in pixels
const APOD_PROBES: i32 = 36; // upstream requests allowed while looking them up (Workers cap subrequests at 50)
const USER_AGENT: &str = "0bsidian/1.0 (+https://lokeshtewari.uk)";
const MAX_REDIRECTS: u32 = 3; // image proxy: hops followed, each checked against the source's hosts
const SUGGEST_API: &str = "https://duckduckgo.com/ac/?type=list&q=";
pub const SUGGEST_MAX_CHARS: usize = 100; // longer is more likely a pasted passage than a search
const SUGGESTIONS: usize = 8;
const ICON_API: &str = "https://www.google.com/s2/favicons?sz=64&domain=";
/// The favicon service gives mail.google.com the plain Google "G", so Gmail's own is named here
const GMAIL_ICON: &str = "https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico";
pub const ICON_TTL_S: u32 = 7 * 86400;

// ---------- upstream requests ----------

/// One request to NASA or Bing.
pub struct Fetch {
    pub method: &'static str,
    pub url: String,
    pub accept: &'static str,
    pub user_agent: Option<&'static str>,
    /// `redirect: "manual"`: 3xx answers are returned instead of followed
    pub manual_redirect: bool,
    /// Asks for only this many bytes from the start of the file
    pub first_bytes: Option<usize>,
}

#[expect(
    async_fn_in_trait,
    reason = "used with concrete types only, never as dyn or across threads"
)]
pub trait Upstream {
    type Response: UpstreamResponse;
    /// `Err` when the request itself fails (network error, bad URL).
    async fn fetch(&self, request: Fetch) -> Result<Self::Response, ()>;
}

#[expect(
    async_fn_in_trait,
    reason = "used with concrete types only, never as dyn or across threads"
)]
pub trait UpstreamResponse {
    fn status(&self) -> u16;
    fn header(&self, name: &str) -> Option<String>;
    async fn text(&mut self) -> Result<String, ()>;
    async fn bytes(&mut self) -> Result<Vec<u8>, ()>;
    fn ok(&self) -> bool {
        (200..=299).contains(&self.status())
    }
}

/// What the worker answers with. `Body::Upstream` passes an image through unread.
pub struct Reply<R> {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Body<R>,
}

pub enum Body<R> {
    Text(String),
    Upstream(R),
}

/// The JS worker threw (a request the runtime answers with its own 500).
#[derive(Debug)]
pub struct Thrown(pub &'static str);

fn json_reply<R>(body: Json, status: u16, extra: &[(&'static str, String)]) -> Reply<R> {
    let mut headers = vec![
        ("content-type", "application/json".to_string()),
        ("x-content-type-options", "nosniff".to_string()),
        ("x-robots-tag", "noindex".to_string()),
        ("cache-control", "no-store".to_string()),
    ];
    for (name, value) in extra {
        match headers.iter_mut().find(|(n, _)| n == name) {
            Some(h) => h.1 = value.clone(),
            None => headers.push((name, value.clone())),
        }
    }
    Reply {
        status,
        headers,
        body: Body::Text(body.stringify()),
    }
}

fn error<R>(message: &str, status: u16) -> Reply<R> {
    json_reply(Json::Obj(vec![("error", Json::str(message))]), status, &[])
}

/// `/^image\/(jpeg|png|webp|gif|avif)\b/i`: formats every browser can show
pub fn is_image_type(content_type: &str) -> bool {
    let t = content_type.as_bytes();
    if t.len() < 6 || !t[..6].eq_ignore_ascii_case(b"image/") {
        return false;
    }
    let rest = &t[6..];
    ["jpeg", "png", "webp", "gif", "avif"].iter().any(|f| {
        rest.len() >= f.len()
            && rest[..f.len()].eq_ignore_ascii_case(f.as_bytes())
            && rest
                .get(f.len())
                .is_none_or(|c| !(c.is_ascii_alphanumeric() || *c == b'_'))
    })
}

fn image_url(params: &[(&str, &str)]) -> String {
    let query = form_urlencoded::Serializer::new(String::new())
        .extend_pairs(params)
        .finish();
    format!("/api/wallpaper/image?{query}")
}

/// `typeof text === "string" ? text.trim().slice(0, max) : ""`
pub fn clip(text: Option<&Value>, max: usize) -> JsStr {
    match text {
        Some(Value::String(s)) => js::head(js::trim(&js(s)), max).to_vec(),
        _ => JsStr::new(),
    }
}

/// `url.searchParams` for a URL's query (without its leading `?`). A further `?` is part of
/// the first name, as in JS: `??w=1` has a parameter named `?w`.
pub fn search_params(query: &str) -> Vec<(String, String)> {
    form_urlencoded::parse(query.as_bytes()).into_owned().collect()
}

fn param<'a>(params: &'a [(String, String)], name: &str) -> Option<&'a str> {
    params.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

/// `searchParams.set(name, value)`: the first entry takes the value, later ones go
fn set_param(params: &mut Vec<(String, String)>, name: &str, value: String) {
    match params.iter().position(|(k, _)| k == name) {
        Some(i) => {
            params[i].1 = value;
            let mut seen = 0;
            params.retain(|(k, _)| {
                if k != name {
                    return true;
                }
                seen += 1;
                seen == 1
            });
        }
        None => params.push((name.to_string(), value)),
    }
}

// ---------- sources ----------

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Source {
    Apod,
    Bing,
}

/// Only the two sources; any other name (inherited ones like "toString" included) is unknown
fn source(name: &str) -> Option<Source> {
    match name {
        "apod" => Some(Source::Apod),
        "bing" => Some(Source::Bing),
        _ => None,
    }
}

impl Source {
    fn name(self) -> &'static str {
        match self {
            Source::Apod => "apod",
            Source::Bing => "bing",
        }
    }
}

// ---------- Bing ----------

pub mod bing {
    use super::*;

    pub fn market(value: Option<&Value>) -> String {
        match value {
            Some(Value::String(m)) if is_market(m) => m.clone(),
            _ => BING_DEFAULT_MARKET.to_string(),
        }
    }

    fn is_market(m: &str) -> bool {
        let b = m.as_bytes();
        b.len() == 5
            && b[..2].iter().all(u8::is_ascii_lowercase)
            && b[2] == b'-'
            && b[3..].iter().all(u8::is_ascii_uppercase)
    }

    /// `/^OHR\.[A-Za-z0-9_-]{1,120}$/`
    fn is_id(id: &str) -> bool {
        id.strip_prefix("OHR.").is_some_and(|rest| {
            (1..=120).contains(&rest.len())
                && rest
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        })
    }

    /// "Some place, Some country (© Photographer/Agency)" → caption and credit, as
    /// `/^(.*?)\s*\((©[^)]*)\)\s*$/`
    pub fn split_copyright(text: &[u16]) -> (JsStr, JsStr) {
        let limit = text
            .iter()
            .position(|&c| js::is_line_terminator(c))
            .unwrap_or(text.len());
        for i in 0..=limit {
            let mut j = i;
            while j < text.len() && is_ws(text[j]) {
                j += 1;
            }
            if text.get(j) != Some(&(b'(' as u16)) || text.get(j + 1) != Some(&0xa9) {
                continue;
            }
            let Some(k) = text[j + 2..].iter().position(|&c| c == b')' as u16).map(|p| p + j + 2) else {
                continue;
            };
            if text[k + 1..].iter().all(|&c| is_ws(c)) {
                return (text[..i].to_vec(), text[j + 1..k].to_vec());
            }
        }
        (text.to_vec(), JsStr::new())
    }

    pub fn copyright_json(text: &[u16]) -> Json {
        let (caption, credit) = split_copyright(text);
        Json::Obj(vec![("caption", Json::Str(caption)), ("credit", Json::Str(credit))])
    }

    /// One entry of Bing's archive, or `None` to leave it out
    pub fn parse(img: &Value) -> Option<Json> {
        if !js::truthy(Some(img)) {
            return None;
        }
        // `String(img.urlbase || "")`
        let urlbase = img
            .get("urlbase")
            .filter(|b| js::truthy(Some(b)))
            .map(|b| js::lossy(&js::to_string(b)));
        let query = urlbase.as_deref().unwrap_or("").split('?').nth(1).unwrap_or("");
        let params = search_params(query);
        let id = param(&params, "id").filter(|id| is_id(id))?;
        let date = match img.get("startdate") {
            Some(Value::String(d)) if d.len() == 8 && d.bytes().all(|c| c.is_ascii_digit()) => Json::str(d),
            _ => Json::Null,
        };
        let (caption, credit) = split_copyright(&clip(img.get("copyright"), 400));
        let link = match img.get("copyrightlink") {
            Some(Value::String(l)) if l.starts_with(&format!("{BING_ORIGIN}/")) => Json::str(l),
            _ => Json::Null,
        };
        let src = |res: &str| Json::str(&image_url(&[("source", "bing"), ("id", id), ("res", res)]));
        Some(Json::Obj(vec![
            ("id", Json::str(&format!("bing:{id}"))),
            ("date", date),
            ("title", Json::Str(clip(img.get("title"), 200))),
            ("caption", Json::Str(caption)),
            ("credit", Json::Str(credit)),
            ("link", link),
            (
                "src",
                Json::Obj(vec![
                    ("thumb", src("400x240")),
                    ("sd", src("1920x1080")),
                    ("hd", src("UHD")),
                    ("portrait", src("1080x1920")),
                ]),
            ),
        ]))
    }

    pub async fn list<U: Upstream>(up: &U, market: &str) -> Result<Vec<Json>, Thrown> {
        let url = format!("{BING_ORIGIN}/HPImageArchive.aspx?format=js&idx=0&n={BING_DAYS}&mkt={market}");
        let failed = Thrown("Bing unavailable");
        let mut res = up
            .fetch(Fetch {
                method: "GET",
                url,
                accept: "application/json",
                user_agent: None,
                manual_redirect: false,
                first_bytes: None,
            })
            .await
            .map_err(|_| Thrown("fetch failed"))?;
        if !res.ok() {
            return Err(failed);
        }
        let text = res.text().await.map_err(|_| Thrown("body"))?;
        let data: Value = serde_json::from_str(&text).map_err(|_| Thrown("SyntaxError"))?;
        let mut images = Vec::new();
        if let Some(Value::Array(items)) = data.get("images") {
            images.extend(items.iter().filter_map(parse));
        }
        Ok(images)
    }

    pub fn image(params: &[(String, String)]) -> Option<String> {
        let id = param(params, "id").unwrap_or("");
        let res = param(params, "res").filter(|r| !r.is_empty()).unwrap_or("1920x1080");
        (is_id(id) && BING_RESOLUTIONS.contains(&res)).then(|| format!("{BING_ORIGIN}/th?id={id}_{res}.jpg"))
    }

    /// Where the image proxy may follow a redirect to (`None`: nowhere)
    pub fn redirect_target(url: &Url) -> Option<String> {
        (url.origin().ascii_serialization() == BING_ORIGIN && url.username().is_empty() && url.password().is_none())
            .then(|| url.to_string())
    }
}

// ---------- NASA's Astronomy Picture of the Day ----------

pub mod apod {
    use super::*;

    const NAMED: [(&str, &str); 13] = [
        ("amp", "&"),
        ("lt", "<"),
        ("gt", ">"),
        ("quot", "\""),
        ("apos", "'"),
        ("nbsp", "\u{a0}"),
        ("rsquo", "’"),
        ("lsquo", "‘"),
        ("rdquo", "”"),
        ("ldquo", "“"),
        ("ndash", "–"),
        ("mdash", "—"),
        ("hellip", "…"),
    ];

    const AMP: u16 = b'&' as u16;
    const HASH: u16 = b'#' as u16;
    const SEMI: u16 = b';' as u16;

    fn digit(c: u16, radix: u32) -> Option<u32> {
        char::from_u32(c as u32)
            .filter(char::is_ascii)
            .and_then(|c| c.to_digit(radix))
    }

    /// One pass of `/&#x([0-9a-f]{1,6});/gi` (hex) or `/&#(\d{1,7});/g` (decimal), each match
    /// replaced by `Apod.char`: the character, or a space for 0 or a value past U+10FFFF
    fn numeric_entities(s: &[u16], hex: bool) -> JsStr {
        let (radix, skip, most) = if hex { (16, 3, 6) } else { (10, 2, 7) };
        let mut out = JsStr::with_capacity(s.len());
        let mut i = 0;
        while i < s.len() {
            let opens = s[i] == AMP
                && s.get(i + 1) == Some(&HASH)
                && (!hex || matches!(s.get(i + 2), Some(&c) if c == b'x' as u16 || c == b'X' as u16));
            if opens {
                let start = i + skip;
                let value = s
                    .get(start..)
                    .unwrap_or_default()
                    .iter()
                    .map_while(|&c| digit(c, radix))
                    .take(most + 1)
                    .collect::<Vec<u32>>();
                if (1..=most).contains(&value.len()) && s.get(start + value.len()) == Some(&SEMI) {
                    let code = value.iter().fold(0u32, |v, &d| v * radix + d);
                    if code == 0 || js::from_code_point(f64::from(code), &mut out).is_none() {
                        out.push(b' ' as u16);
                    }
                    i = start + value.len() + 1;
                    continue;
                }
            }
            out.push(s[i]);
            i += 1;
        }
        out
    }

    /// `named[n.toLowerCase()] ?? m`, where `named` is a plain object: "constructor" finds
    /// `Object`, which `.replace` turns into its source text
    fn named_entity(name: &str) -> Option<&'static str> {
        if name == "constructor" {
            return Some("function Object() { [native code] }");
        }
        NAMED.iter().find(|(k, _)| *k == name).map(|(_, v)| *v)
    }

    /// The feed's text fields are HTML; reduce them to plain text
    pub fn text(html: Option<&Value>, max: usize) -> JsStr {
        let Some(Value::String(html)) = html else {
            return JsStr::new();
        };
        let s = js(html);
        // tags → a space
        let mut t = JsStr::with_capacity(s.len());
        let mut i = 0;
        while i < s.len() {
            if s[i] == b'<' as u16
                && let Some(end) = s[i + 1..].iter().position(|&c| c == b'>' as u16)
            {
                t.push(b' ' as u16);
                i += end + 2;
                continue;
            }
            t.push(s[i]);
            i += 1;
        }
        let t = numeric_entities(&t, true);
        let t = numeric_entities(&t, false);
        // named entities
        let mut n = JsStr::with_capacity(t.len());
        let mut i = 0;
        while i < t.len() {
            if t[i] == AMP {
                let letters = t[i + 1..]
                    .iter()
                    .take_while(|&&c| c < 0x80 && (c as u8).is_ascii_alphabetic())
                    .count();
                if letters > 0 && t.get(i + 1 + letters) == Some(&SEMI) {
                    let name: String = t[i + 1..i + 1 + letters]
                        .iter()
                        .map(|&c| (c as u8).to_ascii_lowercase() as char)
                        .collect();
                    if let Some(ch) = named_entity(&name) {
                        n.extend(js(ch));
                    } else {
                        n.extend_from_slice(&t[i..i + letters + 2]);
                    }
                    i += letters + 2;
                    continue;
                }
            }
            n.push(t[i]);
            i += 1;
        }
        // whitespace runs → one space, then no space before punctuation
        let w = collapse_ws(&n);
        let mut p = JsStr::with_capacity(w.len());
        let mut i = 0;
        while i < w.len() {
            if is_ws(w[i]) {
                let mut j = i;
                while j < w.len() && is_ws(w[j]) {
                    j += 1;
                }
                if j < w.len() && b",.;:!?".iter().any(|&b| b as u16 == w[j]) {
                    p.push(w[j]);
                    i = j + 1;
                } else {
                    p.extend_from_slice(&w[i..j]);
                    i = j;
                }
                continue;
            }
            p.push(w[i]);
            i += 1;
        }
        js::head(js::trim(&p), max).to_vec()
    }

    fn collapse_ws(s: &[u16]) -> JsStr {
        let mut out = JsStr::with_capacity(s.len());
        let mut in_run = false;
        for &c in s {
            if is_ws(c) {
                if !in_run {
                    out.push(b' ' as u16);
                }
                in_run = true;
            } else {
                out.push(c);
                in_run = false;
            }
        }
        out
    }

    /// The first sentence of NASA's explanation, as a caption: `/^(.{20,220}?[.?!])(\s|$)/`,
    /// else the first 180 characters cut at a word
    pub fn first_sentence(text: &[u16]) -> JsStr {
        // `.` stops at a line break; the sentence ends at text[n], after n characters
        let limit = text
            .iter()
            .position(|&c| js::is_line_terminator(c))
            .unwrap_or(text.len());
        for n in 20..=220.min(limit) {
            if n >= text.len() {
                break;
            }
            if b".?!".iter().any(|&b| b as u16 == text[n]) && text.get(n + 1).is_none_or(|&c| is_ws(c)) {
                return text[..=n].to_vec();
            }
        }
        if text.len() <= 180 {
            return text.to_vec();
        }
        let cut = &text[..180];
        let end = match cut.iter().rposition(|&c| is_ws(c)) {
            Some(last) => {
                let mut start = last;
                while start > 0 && is_ws(cut[start - 1]) {
                    start -= 1;
                }
                start
            }
            None => cut.len(),
        };
        let mut out = cut[..end].to_vec();
        out.push(0x2026);
        out
    }

    /// Only URLs in APOD's image directories are passed through; the proxy also checks the
    /// response really is an image
    pub fn image_source(raw: Option<&Value>) -> Option<String> {
        match raw {
            Some(Value::String(s)) => image_source_str(s),
            _ => None,
        }
    }

    pub fn image_source_str(raw: &str) -> Option<String> {
        if raw.encode_utf16().count() > 500 {
            return None;
        }
        let raw = match raw.strip_prefix("http:") {
            Some(rest) => format!("https:{rest}"),
            None => raw.to_string(),
        };
        let mut url = Url::parse(&raw).ok()?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some_and(|p| !p.is_empty())
            || url.port().is_some()
        {
            return None;
        }
        let path = url.path();
        let allowed = match url.host_str() {
            Some("apod.nasa.gov") => path.starts_with("/apod/image/"),
            // The feed also uses the Science asset library for images from missions such as Webb.
            Some("assets.science.nasa.gov") => {
                path.starts_with("/content/dam/science/") || path.starts_with("/dynamicimage/assets/science/")
            }
            _ => false,
        };
        if !allowed {
            return None;
        }
        // The site header's logo, which the feed returns when it can't find the picture
        let path = path.to_ascii_lowercase();
        if path.contains("nasa-logo") || path.contains("/themes/") {
            return None;
        }
        url.set_fragment(None);
        Some(url.to_string())
    }

    /// "2026-10-29…" → "20261029"
    pub fn day(d: &Value) -> Option<String> {
        let s = d
            .get("date")
            .filter(|v| js::truthy(Some(v)))
            .map(js::to_string)
            .unwrap_or_default();
        let is_digit = |c: u16| (b'0' as u16..=b'9' as u16).contains(&c);
        let dash = b'-' as u16;
        s.windows(10).find_map(|w| {
            let ok = w[..4].iter().all(|&c| is_digit(c))
                && w[4] == dash
                && w[5..7].iter().all(|&c| is_digit(c))
                && w[7] == dash
                && w[8..].iter().all(|&c| is_digit(c));
            ok.then(|| w.iter().filter(|&&c| c != dash).map(|&c| c as u8 as char).collect())
        })
    }

    /// Upstream requests left while building one list
    pub struct Budget(Cell<i32>);

    impl Budget {
        pub fn new(n: i32) -> Self {
            Budget(Cell::new(n))
        }
    }

    /// A request to NASA while building the list, or `None` once the budget is spent
    async fn upstream<U: Upstream>(
        up: &U,
        budget: &Budget,
        method: &'static str,
        url: &str,
        accept: &'static str,
        first_bytes: Option<usize>,
    ) -> Option<U::Response> {
        let left = budget.0.get();
        budget.0.set(left - 1);
        if left <= 0 {
            return None;
        }
        up.fetch(Fetch {
            method,
            url: url.to_string(),
            accept,
            user_agent: Some(USER_AGENT),
            manual_redirect: false,
            first_bytes,
        })
        .await
        .ok()
    }

    /// A picture file as NASA has it
    #[derive(Clone, Copy, Debug, PartialEq)]
    pub struct Original {
        pub width: f64,
        pub height: f64,
        pub bytes: u64,
    }

    impl Original {
        fn longest(&self) -> f64 {
            self.width.max(self.height)
        }
    }

    /// `Some` if the URL really answers with a picture a browser can show; inside, the file's
    /// size, where the start of it tells
    async fn look<U: Upstream>(up: &U, budget: &Budget, url: &str) -> Option<Option<Original>> {
        let mut res = upstream(up, budget, "GET", url, "image/*", Some(APOD_START)).await?;
        if !res.ok() || !is_image_type(&res.header("content-type").unwrap_or_default()) {
            return None;
        }
        Some(original(&mut res).await)
    }

    async fn original<R: UpstreamResponse>(res: &mut R) -> Option<Original> {
        // Any other answer is the whole file, which is never read
        if res.status() != 206 {
            return None;
        }
        // "bytes 0-65535/101257"
        let range = res.header("content-range")?;
        let (last, bytes) = range.strip_prefix("bytes 0-")?.split_once('/')?;
        if last.parse::<usize>().ok()? >= APOD_START {
            return None;
        }
        let bytes = bytes.parse().ok()?;
        let (width, height) = pixels::size(&res.bytes().await.ok()?)?;
        Some(Original {
            width: width.into(),
            height: height.into(),
            bytes,
        })
    }

    /// The addresses of one picture's sizes, and the pixels its two large ones both have
    #[derive(Debug, PartialEq)]
    pub struct Sizes {
        pub thumb: String,
        pub sd: String,
        pub hd: String,
        pub portrait: String,
        pub pixels: Option<(f64, f64)>,
    }

    pub fn sizes(image: &str, file: Option<Original>) -> Sizes {
        let Some(file) = file else {
            return Sizes {
                thumb: sized(image, APOD_THUMB),
                sd: sized(image, APOD_SD),
                hd: sized(image, APOD_HD),
                portrait: sized(image, APOD_HD),
                pixels: None,
            };
        };
        let longest = file.longest();
        let pick = |(side, bytes): (f64, u64), max: f64| {
            if longest <= side && file.bytes <= bytes {
                image.to_string()
            } else {
                sized(image, max.min(longest))
            }
        };
        let hd = pick(APOD_HD_ORIGINAL, APOD_HD);
        let portrait = pick(APOD_PORTRAIT_ORIGINAL, APOD_HD);
        let shown = |address: &str| {
            let png = image.to_ascii_lowercase().ends_with(".png");
            match address == image {
                true => longest,
                false => longest.min(if png { APOD_PNG } else { APOD_HD }),
            }
        };
        let scale = shown(&hd).min(shown(&portrait)) / longest;
        Sizes {
            thumb: sized(image, APOD_THUMB.min(longest)),
            sd: pick(APOD_SD_ORIGINAL, APOD_SD),
            hd,
            portrait,
            pixels: Some((js::round(file.width * scale), js::round(file.height * scale))),
        }
    }

    fn page_patterns() -> Option<&'static [Regex; 2]> {
        static PATTERNS: OnceLock<Option<[Regex; 2]>> = OnceLock::new();
        PATTERNS.get_or_init(|| {
            // JS `\s`, spelled out: regex-lite's `\s` is ASCII only
            let ws = "\t\n\u{b}\u{c}\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
            let file = format!(
                r#"["']?((?:https?://apod\.nasa\.gov/apod/)?image/[^"'{ws}>]+\.(?:jpe?g|png|webp|gif|avif))["'{ws}>]"#
            );
            Some([
                Regex::new(&format!(r#"(?i)<a[{ws}][^>]*href[{ws}]*=[{ws}]*{file}"#)).ok()?,
                Regex::new(&format!(r#"(?i)<img[{ws}][^>]*src[{ws}]*=[{ws}]*{file}"#)).ok()?,
            ])
        })
        .as_ref()
    }

    /// The picture on the day's classic page: `<a href="image/2610/Name.jpg"><img src="image/2610/Name_1024.jpg">`
    pub async fn page_image<U: Upstream>(up: &U, budget: &Budget, compact: &str) -> Option<String> {
        let url = format!("{APOD_PAGE}ap{}.html", &compact[2..]);
        let mut res = upstream(up, budget, "GET", &url, "text/html", None).await?;
        if !res.ok() {
            return None;
        }
        let html = res.text().await.unwrap_or_default();
        // The linked full-size file first, then the picture shown on the page
        let [link, img] = page_patterns()?;
        let found = link.captures(&html).or_else(|| img.captures(&html))?;
        let href = Url::parse(APOD_PAGE).ok()?.join(&found[1]).ok()?;
        image_source_str(href.as_str())
    }

    /// hdurl is the full image (a still frame on video days) and url is usually the article.
    /// The feed sometimes gives a page, a logo placeholder or a missing file instead, so each
    /// one is checked, then the day's page on apod.nasa.gov is tried.
    async fn find_image<U: Upstream>(
        up: &U,
        budget: &Budget,
        d: &Value,
        compact: Option<&str>,
    ) -> Option<(String, Option<Original>)> {
        let mut candidates: Vec<String> = Vec::new();
        for c in [image_source(d.get("hdurl")), image_source(d.get("url"))]
            .into_iter()
            .flatten()
        {
            if !candidates.contains(&c) {
                candidates.push(c);
            }
        }
        for url in &candidates {
            if let Some(file) = look(up, budget, url).await {
                return Some((url.clone(), file));
            }
        }
        let from_page = match compact {
            Some(c) => page_image(up, budget, c).await,
            None => None,
        }?;
        if candidates.contains(&from_page) {
            return None;
        }
        let file = look(up, budget, &from_page).await?;
        Some((from_page, file))
    }

    /// NASA's image host resizes on request ("…/dynamicimage/…?w=&h="), and scales up when asked
    /// for more than the original has, so `max` should be no larger than that where it is known.
    pub fn sized(image: &str, max: f64) -> String {
        let Ok(mut url) = Url::parse(image) else {
            return image.to_string();
        };
        if url.host_str() != Some("assets.science.nasa.gov") {
            return image.to_string();
        }
        // Originals under /content/dam/ are served as uploaded, often several times larger than
        // they need to be. The same file under /dynamicimage/ is re-encoded.
        if let Some(rest) = url.path().strip_prefix("/content/dam/") {
            let lower = rest.to_ascii_lowercase();
            if ![".jpg", ".jpeg", ".png"].iter().any(|end| lower.ends_with(end)) {
                return image.to_string();
            }
            let path = format!("/dynamicimage/assets/{rest}");
            url.set_path(&path);
            // The host can't turn a PNG into anything smaller, so a PNG is asked for at fewer pixels
            let max = if lower.ends_with(".png") {
                max.min(APOD_PNG)
            } else {
                max
            };
            let size = js::number_to_string(max);
            url.set_query(Some(&format!("w={size}&h={size}&fit=clip")));
            url.set_fragment(None);
            return url.to_string();
        }
        if !url.path().starts_with("/dynamicimage/") {
            return image.to_string();
        }
        let mut params = search_params(url.query().unwrap_or(""));
        let number = |name: &str| {
            let n = param(&params, name).map_or(0.0, |v| js::string_to_number(&js(v)));
            if n.is_nan() { 0.0 } else { n }
        };
        let (w, h) = (number("w"), number("h"));
        if w > 0.0 && h > 0.0 {
            let scale = max / w.max(h);
            if scale >= 1.0 {
                return image.to_string();
            }
            set_param(&mut params, "w", js::number_to_string(js::round(w * scale)));
            set_param(&mut params, "h", js::number_to_string(js::round(h * scale)));
        } else if max <= APOD_THUMB {
            // Original size unknown: only the thumbnail is worth the risk of scaling up
            set_param(&mut params, "w", js::number_to_string(max));
            set_param(&mut params, "h", js::number_to_string(max));
        } else {
            return image.to_string();
        }
        let query = form_urlencoded::Serializer::new(String::new())
            .extend_pairs(&params)
            .finish();
        url.set_query(if query.is_empty() { None } else { Some(&query) });
        url.to_string()
    }

    /// `/^https:\/\/([a-z0-9-]+\.)*nasa\.gov\//i`
    fn is_nasa_link(link: &str) -> bool {
        let lower = link.to_ascii_lowercase();
        let Some(rest) = lower.strip_prefix("https://") else {
            return false;
        };
        let Some(at) = rest.find("nasa.gov/") else { return false };
        let labels = &rest[..at];
        labels.is_empty()
            || labels.strip_suffix('.').is_some_and(|l| {
                l.split('.')
                    .all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))
            })
    }

    /// `/^(image\s+)?credits?(\s*(and|&)\s*copyright)?\s*:\s*/i` removed from the start
    fn strip_credit_label(s: &[u16]) -> &[u16] {
        let word = |at: usize, w: &str| -> Option<usize> {
            let end = at + w.len();
            (end <= s.len()
                && s[at..end]
                    .iter()
                    .zip(w.bytes())
                    .all(|(&c, b)| js::ascii_lower(c) == b as u16))
            .then_some(end)
        };
        let spaces = |mut at: usize| {
            while at < s.len() && is_ws(s[at]) {
                at += 1;
            }
            at
        };
        let after_label = |at: usize| -> Option<usize> {
            let mut i = word(at, "credit")?;
            if word(i, "s").is_some() {
                i += 1;
            }
            let copyright = || {
                let j = spaces(i);
                let j = word(j, "and").or_else(|| word(j, "&"))?;
                word(spaces(j), "copyright")
            };
            if let Some(j) = copyright()
                && let Some(k) = word(spaces(j), ":")
            {
                return Some(spaces(k));
            }
            word(spaces(i), ":").map(spaces)
        };
        let image_prefix = word(0, "image").filter(|&i| i < s.len() && is_ws(s[i])).map(spaces);
        match image_prefix.and_then(after_label).or_else(|| after_label(0)) {
            Some(end) => &s[end..],
            None => s,
        }
    }

    pub async fn parse<U: Upstream>(up: &U, budget: &Budget, d: &Value) -> Option<Json> {
        let compact = day(d);
        let (image, file) = find_image(up, budget, d, compact.as_deref()).await?;
        let sizes = sizes(&image, file);
        let src = |address: &str| Json::str(&image_url(&[("source", "apod"), ("u", address)]));
        let link = ["permalink", "url", "basic_html_url"]
            .iter()
            .find_map(|k| {
                d.get(*k)
                    .and_then(Value::as_str)
                    .filter(|l| is_nasa_link(l))
                    .map(str::to_string)
            })
            .unwrap_or_else(|| match &compact {
                Some(c) => format!("https://apod.nasa.gov/apod/ap{}.html", &c[2..]),
                None => "https://apod.nasa.gov/apod/".to_string(),
            });
        let credit_text = text(d.get("credit"), 160);
        let credit = strip_credit_label(&credit_text);
        let holder = text(d.get("copyright"), 120);
        let owned = !holder.is_empty()
            && !js::contains_ascii_ci(&holder, "public domain")
            && !js::contains(&js::to_lower(credit), &js::to_lower(&holder));
        let mut parts: Vec<JsStr> = Vec::new();
        if !credit.is_empty() {
            parts.push([js("Image: "), credit.to_vec()].concat());
        }
        if owned {
            parts.push([js("© "), holder].concat());
        }
        let mut credit_line = parts.join(&js(" · ")[..]);
        if credit_line.is_empty() {
            credit_line = js("Image: NASA");
        }
        credit_line.push(b'.' as u16);
        let media = d
            .get("media_type")
            .filter(|v| js::truthy(Some(v)))
            .map(js::to_string)
            .unwrap_or_default();
        let video = js::to_lower(&media) == js("video");
        let mut caption = first_sentence(&text(d.get("explanation"), 1500));
        if video {
            caption.extend(js(" (A video on NASA's site; this is a still from it.)"));
        }
        let id_tail = match (&compact, d.get("post_id")) {
            (Some(c), _) => js(c),
            (None, Some(p)) if js::truthy(Some(p)) => js::to_string(p),
            _ => js(&image[image.len().saturating_sub(48)..]),
        };
        let title = text(d.get("title"), 200);
        let mut fields = vec![
            ("id", Json::Str([js("apod:"), id_tail].concat())),
            ("date", Json::opt(compact)),
            ("title", Json::Str(title)),
            ("caption", Json::Str(caption)),
            ("credit", Json::Str(credit_line)),
            ("link", Json::str(&link)),
            (
                "src",
                Json::Obj(vec![
                    ("thumb", src(&sizes.thumb)),
                    ("sd", src(&sizes.sd)),
                    ("hd", src(&sizes.hd)),
                    ("portrait", src(&sizes.portrait)),
                ]),
            ),
        ];
        // The page passes over a picture too small for the screen
        if let Some((w, h)) = sizes.pixels {
            let number = |n: f64| Json::Raw(Value::from(n as u32));
            fields.push(("size", Json::Arr(vec![number(w), number(h)])));
        }
        Some(Json::Obj(fields))
    }

    pub async fn list<U: Upstream>(up: &U) -> Result<Vec<Json>, Thrown> {
        let mut res = up
            .fetch(Fetch {
                method: "GET",
                url: APOD_API.to_string(),
                accept: "application/json",
                user_agent: Some(USER_AGENT),
                manual_redirect: false,
                first_bytes: None,
            })
            .await
            .map_err(|_| Thrown("fetch failed"))?;
        if !res.ok() {
            return Err(Thrown("APOD unavailable"));
        }
        let text = res.text().await.map_err(|_| Thrown("body"))?;
        let data: Value = serde_json::from_str(&text).map_err(|_| Thrown("SyntaxError"))?;
        let mut entries: Vec<&Value> = match &data {
            Value::Array(items) => items.iter().filter(|d| d.is_object() || d.is_array()).collect(),
            _ => Vec::new(),
        };
        entries.sort_by_cached_key(|d| std::cmp::Reverse(day(d).unwrap_or_default()));
        entries.truncate(APOD_DAYS);
        // All entries are looked up at once, sharing one budget, as `Promise.all` did
        let budget = Budget::new(APOD_PROBES);
        let parsed = join_all(entries.iter().map(|d| parse(up, &budget, d))).await;
        let mut images: Vec<Json> = parsed.into_iter().flatten().collect();
        images.truncate(APOD_LISTED);
        Ok(images)
    }

    pub fn image(params: &[(String, String)]) -> Option<String> {
        image_source_str(param(params, "u").unwrap_or(""))
    }

    /// Apply the same APOD URL rules to each redirect
    pub fn redirect_target(url: &Url) -> Option<String> {
        image_source_str(url.as_str())
    }
}

// ---------- requests ----------

/// What a request needs, before any upstream request is made.
pub enum Plan<R> {
    Reply(Reply<R>),
    /// `GET /api/wallpaper`: built by [`list`], cached at the edge
    List(Source),
    /// `GET /api/wallpaper/image`: built by [`image`], cached at the edge
    Image(Source, String),
    Icon(String),
}

pub fn plan<R>(method: &str, url: &str) -> Result<Plan<R>, Thrown> {
    if method != "GET" && method != "HEAD" {
        return Ok(Plan::Reply(json_reply(
            Json::Obj(vec![("error", Json::str("Method not allowed"))]),
            405,
            &[("allow", "GET, HEAD".to_string())],
        )));
    }
    let url = Url::parse(url).map_err(|_| Thrown("TypeError: Invalid URL"))?;
    let params = search_params(url.query().unwrap_or(""));
    match url.path() {
        "/api/wallpaper" => {
            let name = param(&params, "source").filter(|s| !s.is_empty()).unwrap_or("apod");
            Ok(match source(name) {
                Some(s) => Plan::List(s),
                None => Plan::Reply(error("Unknown source", 400)),
            })
        }
        "/api/wallpaper/image" => {
            let upstream = match param(&params, "source").and_then(source) {
                Some(s @ Source::Apod) => apod::image(&params).map(|u| (s, u)),
                Some(s @ Source::Bing) => bing::image(&params).map(|u| (s, u)),
                None => None,
            };
            Ok(match upstream {
                Some((s, u)) => Plan::Image(s, u),
                None => Plan::Reply(error("Unknown photo", 400)),
            })
        }
        "/api/icon" => Ok(match param(&params, "host").and_then(icon_host) {
            Some(host) => Plan::Icon(host),
            None => Plan::Reply(error("Unknown site", 400)),
        }),
        _ => Ok(Plan::Reply(error("Not found", 404))),
    }
}

/// A public site's name, lower-cased: letters, digits and hyphens in dotted labels, ending in
/// a word. IP addresses, ports, paths and single-label names are refused.
pub fn icon_host(host: &str) -> Option<String> {
    let host = host.to_ascii_lowercase();
    let label = |l: &str| {
        !l.is_empty()
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    let ends_in_word = host
        .rsplit('.')
        .next()
        .is_some_and(|t| t.starts_with(|c: char| c.is_ascii_alphabetic()));
    let private = [".lan", ".local", ".internal", ".home", ".arpa", ".localhost", ".test"]
        .iter()
        .any(|end| host.ends_with(end));
    (!private && host.len() <= 100 && host.contains('.') && ends_in_word && host.split('.').all(label)).then_some(host)
}

/// A site's icon, passed through so the browser never asks a third party about a visitor's
/// shortcuts. One redirect is followed, only to Google's own image host.
pub async fn icon<U: Upstream>(up: &U, host: &str) -> Reply<U::Response> {
    let mut url = match host {
        "mail.google.com" | "gmail.com" => GMAIL_ICON.to_string(),
        _ => format!("{ICON_API}{host}"),
    };
    let mut followed = false;
    let found = loop {
        let request = Fetch {
            method: "GET",
            url: url.clone(),
            accept: "image/*",
            user_agent: Some(USER_AGENT),
            manual_redirect: true,
            first_bytes: None,
        };
        let Ok(res) = up.fetch(request).await else {
            return error("Icon service unavailable", 502);
        };
        if followed || !(300..400).contains(&res.status()) {
            break res;
        }
        let target = res
            .header("location")
            .and_then(|l| Url::parse(&url).ok()?.join(&l).ok())
            .filter(|u| u.scheme() == "https" && u.host_str().is_some_and(|h| h.ends_with(".gstatic.com")));
        let Some(target) = target else {
            return error("No icon", 404);
        };
        url = target.to_string();
        followed = true;
    };
    let content_type = found.header("content-type").unwrap_or_default();
    let icon_type = is_image_type(&content_type)
        || ["image/x-icon", "image/vnd.microsoft.icon"]
            .iter()
            .any(|t| content_type.eq_ignore_ascii_case(t));
    if !found.ok() || !icon_type {
        return error("No icon", 404);
    }
    Reply {
        status: 200,
        headers: vec![
            ("content-type", content_type),
            ("cache-control", format!("public, max-age={ICON_TTL_S}")),
            ("x-content-type-options", "nosniff".to_string()),
            ("x-robots-tag", "noindex".to_string()),
        ],
        body: Body::Upstream(found),
    }
}

/// Search suggestions for the words in the search bar, passed through so the suggestion
/// service never sees the visitor's address. Nothing is cached or kept.
pub fn suggest_refusal(method: &str, site: Option<&str>, origin: Option<&str>, own: &str) -> Option<u16> {
    if method != "POST" {
        return Some(405);
    }
    // A browser says where the request came from in at least one of these; both must agree
    let foreign = site.is_some_and(|s| s != "same-origin") || origin.is_some_and(|o| o != own);
    (foreign || (site.is_none() && origin.is_none())).then_some(403)
}

pub async fn suggest<U: Upstream>(up: &U, query: &str) -> Reply<U::Response> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > SUGGEST_MAX_CHARS {
        return error("Nothing to suggest for", 400);
    }
    let words: String = form_urlencoded::byte_serialize(query.as_bytes()).collect();
    let request = Fetch {
        method: "GET",
        url: format!("{SUGGEST_API}{words}"),
        accept: "application/json",
        user_agent: Some(USER_AGENT),
        manual_redirect: true,
        first_bytes: None,
    };
    let unavailable = || error("Suggestions unavailable", 502);
    let Ok(mut res) = up.fetch(request).await else {
        return unavailable();
    };
    if !res.ok() {
        return unavailable();
    }
    // ["words", ["first suggestion", "second", …]]
    let Some(found) = res
        .text()
        .await
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get(1)?.as_array().cloned())
    else {
        return unavailable();
    };
    let suggestions = found
        .iter()
        .filter_map(Value::as_str)
        .filter(|s| s.chars().count() <= SUGGEST_MAX_CHARS)
        .take(SUGGESTIONS)
        .map(Json::str)
        .collect();
    json_reply(Json::Obj(vec![("suggestions", Json::Arr(suggestions))]), 200, &[])
}

/// The Cache API stores nothing on `*.workers.dev`, so the edge cache can't throttle upstream
/// fetches there: every request would fan out to NASA, Bing and the rest. The worker answers
/// only on the site's own domain (and `wrangler dev`), and 404s on these hosts.
pub fn uncached_host(host: Option<&str>) -> bool {
    host.is_some_and(|h| {
        let h = h.trim_end_matches('.').to_ascii_lowercase();
        h == "workers.dev" || h.ends_with(".workers.dev")
    })
}

#[cfg(test)]
mod host_tests {
    use super::uncached_host;

    #[test]
    fn workers_dev_hosts_are_refused() {
        assert!(uncached_host(Some("landing-page.someone.workers.dev")));
        assert!(uncached_host(Some("abc123-landing-page.someone.WORKERS.dev.")));
        assert!(!uncached_host(Some("lokeshtewari.uk")));
        assert!(!uncached_host(Some("www.lokeshtewari.uk")));
        assert!(!uncached_host(Some("localhost")));
        assert!(!uncached_host(Some("notworkers.dev.example.com")));
        assert!(!uncached_host(None));
    }
}

/// The edge-cache key for a planned request: its URL with only the parameters the answer
/// depends on, so extra query strings can't force upstream fetches. `None` for answers that
/// are not cached.
pub fn cache_key<R>(request_url: &str, plan: &Plan<R>) -> Option<String> {
    let params: Vec<(&str, &str)> = match plan {
        Plan::Reply(_) => return None,
        Plan::Icon(host) => vec![("host", host)],
        Plan::List(source) => vec![("source", source.name()), ("v", LIST_VERSION)],
        Plan::Image(source, upstream) => vec![("source", source.name()), ("upstream", upstream)],
    };
    let mut url = Url::parse(request_url).ok()?;
    url.set_query(Some(
        &form_urlencoded::Serializer::new(String::new())
            .extend_pairs(params)
            .finish(),
    ));
    Some(url.to_string())
}

pub async fn list<U: Upstream>(up: &U, source: Source, market: Option<&Value>) -> Reply<U::Response> {
    let images = match source {
        Source::Apod => apod::list(up).await,
        Source::Bing => bing::list(up, &bing::market(market)).await,
    };
    match images {
        Ok(images) if images.is_empty() => error("No photos", 502),
        Ok(images) => json_reply(
            Json::Obj(vec![("images", Json::Arr(images))]),
            200,
            &[("cache-control", format!("public, max-age={LIST_TTL_S}"))],
        ),
        Err(_) => error("Photo service unavailable", 502),
    }
}

/// The image proxy. Redirects are followed one hop at a time, and only to addresses the
/// source allows, so a redirect on an allowed host can't make this site serve a picture
/// from elsewhere.
pub async fn image<U: Upstream>(up: &U, source: Source, url: String) -> Reply<U::Response> {
    let mut next = url;
    let mut hop = 0;
    let upstream = loop {
        let request = Fetch {
            method: "GET",
            url: next.clone(),
            accept: "image/*",
            user_agent: Some(USER_AGENT),
            manual_redirect: true,
            first_bytes: None,
        };
        let Ok(res) = up.fetch(request).await else {
            return error("Photo service unavailable", 502);
        };
        let status = res.status();
        if !(300..400).contains(&status) || hop == MAX_REDIRECTS {
            break res;
        }
        let target = res
            .header("location")
            .filter(|l| !l.is_empty())
            .and_then(|l| Url::parse(&next).ok()?.join(&l).ok())
            .and_then(|u| match source {
                Source::Bing => bing::redirect_target(&u),
                Source::Apod => apod::redirect_target(&u),
            });
        let Some(target) = target else {
            return error("Photo not found", 404);
        };
        next = target;
        hop += 1;
    };
    let content_type = upstream.header("content-type").unwrap_or_default();
    if !upstream.ok() || !is_image_type(&content_type) {
        return error("Photo not found", 404);
    }
    Reply {
        status: 200,
        headers: vec![
            ("content-type", content_type),
            ("cache-control", format!("public, max-age={IMAGE_TTL_S}, immutable")),
            ("x-content-type-options", "nosniff".to_string()),
            ("x-robots-tag", "noindex".to_string()),
        ],
        body: Body::Upstream(upstream),
    }
}

#[cfg(test)]
mod suggest_tests {
    use super::*;
    use futures::executor::block_on;

    struct Answer(u16, &'static str);
    impl UpstreamResponse for Answer {
        fn status(&self) -> u16 {
            self.0
        }
        fn header(&self, _: &str) -> Option<String> {
            None
        }
        async fn text(&mut self) -> Result<String, ()> {
            Ok(self.1.to_string())
        }
        async fn bytes(&mut self) -> Result<Vec<u8>, ()> {
            Err(())
        }
    }
    struct Fake(u16, &'static str);
    impl Upstream for Fake {
        type Response = Answer;
        async fn fetch(&self, r: Fetch) -> Result<Answer, ()> {
            assert!(r.url.ends_with("&q=heart+failure%26x%3D1"), "{}", r.url);
            Ok(Answer(self.0, self.1))
        }
    }

    fn ask(status: u16, body: &'static str) -> (u16, String) {
        let reply = block_on(suggest(&Fake(status, body), " heart failure&x=1 "));
        let Body::Text(text) = reply.body else {
            panic!("expected text")
        };
        (reply.status, text)
    }

    #[test]
    fn only_this_sites_pages_may_ask() {
        let own = "https://lokeshtewari.uk";
        assert_eq!(suggest_refusal("GET", Some("same-origin"), None, own), Some(405));
        assert_eq!(suggest_refusal("POST", Some("same-origin"), Some(own), own), None);
        assert_eq!(suggest_refusal("POST", None, Some(own), own), None);
        assert_eq!(
            suggest_refusal("POST", None, Some("https://evil.example"), own),
            Some(403)
        );
        assert_eq!(suggest_refusal("POST", Some("cross-site"), None, own), Some(403));
        assert_eq!(suggest_refusal("POST", None, None, own), Some(403));
    }

    #[test]
    fn passes_on_the_suggested_words() {
        let (status, body) = ask(200, r#"["q",["heart failure",7,"heart failure nice"]]"#);
        assert_eq!(status, 200);
        assert_eq!(body, r#"{"suggestions":["heart failure","heart failure nice"]}"#);
    }

    #[test]
    fn a_broken_or_refused_answer_is_an_error() {
        assert_eq!(ask(200, "<html>").0, 502);
        assert_eq!(ask(429, "[]").0, 502);
    }

    #[test]
    fn empty_and_pasted_passages_are_not_sent() {
        let long = "a".repeat(SUGGEST_MAX_CHARS + 1);
        for query in ["  ", long.as_str()] {
            assert_eq!(block_on(suggest(&Fake(200, "[]"), query)).status, 400);
        }
    }
}

#[cfg(test)]
mod icon_tests {
    use super::icon_host;

    #[test]
    fn only_public_site_names_are_looked_up() {
        assert_eq!(icon_host("Mail.Google.com").as_deref(), Some("mail.google.com"));
        for bad in [
            "localhost",
            "127.0.0.1",
            "a.com/x",
            "a.com:80",
            "a..com",
            "-a.com",
            "a.com&sz=1",
            "",
        ] {
            assert_eq!(icon_host(bad), None, "{bad}");
        }
    }
}
