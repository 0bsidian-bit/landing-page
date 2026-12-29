//! The Workers entry point: requests and caching on Cloudflare, logic in [`crate::api`].

use futures::StreamExt;
use serde_json::Value;
use worker::{
    Cache, Context, Date, Env, Fetch as WorkerFetch, Headers, Method, Request, RequestInit, RequestRedirect, Response,
    Result, event,
};

use crate::api::{self, Body, Fetch, Plan, Reply, Upstream, UpstreamResponse};

struct Net;

impl Upstream for Net {
    type Response = Response;
    async fn fetch(&self, r: Fetch) -> std::result::Result<Response, ()> {
        let headers = Headers::new();
        headers.set("Accept", r.accept).map_err(|_| ())?;
        if let Some(ua) = r.user_agent {
            headers.set("User-Agent", ua).map_err(|_| ())?;
        }
        if let Some(n) = r.first_bytes {
            headers.set("Range", &format!("bytes=0-{}", n - 1)).map_err(|_| ())?;
        }
        let mut init = RequestInit::new();
        init.with_method(if r.method == "HEAD" { Method::Head } else { Method::Get })
            .with_headers(headers);
        if r.manual_redirect {
            init.with_redirect(RequestRedirect::Manual);
        }
        let request = Request::new_with_init(&r.url, &init).map_err(|_| ())?;
        WorkerFetch::Request(request).send().await.map_err(|_| ())
    }
}

impl UpstreamResponse for Response {
    fn status(&self) -> u16 {
        self.status_code()
    }
    fn header(&self, name: &str) -> Option<String> {
        self.headers().get(name).ok().flatten()
    }
    async fn text(&mut self) -> std::result::Result<String, ()> {
        Response::text(self).await.map_err(|_| ())
    }
    async fn bytes(&mut self) -> std::result::Result<Vec<u8>, ()> {
        Response::bytes(self).await.map_err(|_| ())
    }
}

fn respond(reply: Reply<Response>) -> Result<Response> {
    let headers = Headers::new();
    for (name, value) in &reply.headers {
        headers.set(name, value)?;
    }
    let builder = Response::builder().with_status(reply.status).with_headers(headers);
    Ok(match reply.body {
        Body::Text(text) => builder.fixed(text.into_bytes()),
        // The image is streamed through, never read into memory
        Body::Upstream(upstream) => builder.body(upstream.into_parts().1),
    })
}

/// Serve from the edge cache, or build the response and cache it
async fn cached<F: Future<Output = Reply<Response>>>(key: String, ctx: &Context, build: F) -> Result<Response> {
    let cache = Cache::default();
    // A GET key, so HEAD requests share the entry
    if let Some(hit) = cache.get(key.as_str(), false).await? {
        return Ok(hit);
    }
    let mut response = respond(build.await)?;
    if (200..=299).contains(&response.status_code()) {
        let copy = response.cloned()?;
        ctx.wait_until(async move {
            let _ = Cache::default().put(key.as_str(), copy).await;
        });
    }
    Ok(response)
}

/// The picture list is answered from the cache and refreshed behind the answer once it is
/// older than [`api::LIST_TTL_S`]; after this long it is fetched afresh while the visitor waits.
const LIST_STALE_S: u32 = 6 * 3600;
const STORED_AT: &str = "x-stored-at";

async fn store(key: &str, response: &mut Response) -> Result<()> {
    let mut copy = response.cloned()?;
    let headers = copy.headers().clone();
    headers.set("Cache-Control", &format!("public, max-age={LIST_STALE_S}"))?;
    headers.set(STORED_AT, &Date::now().as_millis().to_string())?;
    copy = copy.with_headers(headers);
    Cache::default().put(key, copy).await
}

async fn list(key: String, ctx: &Context, source: api::Source, market: Option<Value>) -> Result<Response> {
    let build = move || async move { api::list(&Net, source, market.as_ref()).await };
    let cache = Cache::default();
    if let Some(hit) = cache.get(key.as_str(), false).await? {
        let headers = hit.headers().clone();
        let stored = headers.get(STORED_AT)?.and_then(|t| t.parse::<u64>().ok());
        if stored.is_some_and(|t| Date::now().as_millis().saturating_sub(t) > u64::from(api::LIST_TTL_S) * 1000) {
            ctx.wait_until(async move {
                if let Ok(mut fresh) = respond(build().await) {
                    if (200..=299).contains(&fresh.status_code()) {
                        let _ = store(&key, &mut fresh).await;
                    }
                }
            });
        }
        headers.delete(STORED_AT)?;
        headers.set("Cache-Control", &format!("public, max-age={}", api::LIST_TTL_S))?;
        return Ok(hit.with_headers(headers));
    }
    let mut response = respond(build().await)?;
    if (200..=299).contains(&response.status_code()) {
        store(&key, &mut response).await?;
    }
    Ok(response)
}

/// `_headers` only covers static files, so the API's answers get theirs here
fn secure(response: Response) -> Result<Response> {
    let headers = response.headers().clone();
    headers.set(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    )?;
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")?;
    headers.set("X-Frame-Options", "DENY")?;
    headers.set("X-Content-Type-Options", "nosniff")?;
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin")?;
    Ok(response.with_headers(headers))
}

/// A per-address limit on routes that pass a visitor's input on to another company.
/// If the limiter itself fails, the request goes through.
async fn too_many(request: &Request, env: &Env, path: &str) -> bool {
    if !matches!(path, "/api/suggest" | "/api/icon" | "/api/wallpaper/image") {
        return false;
    }
    let address = request
        .headers()
        .get("cf-connecting-ip")
        .ok()
        .flatten()
        .unwrap_or_default();
    match env.rate_limiter("LIMITER") {
        Ok(limiter) => limiter
            .limit(format!("{path} {address}"))
            .await
            .is_ok_and(|outcome| !outcome.success),
        Err(_) => false,
    }
}

#[event(fetch)]
async fn fetch(request: Request, env: Env, ctx: Context) -> Result<Response> {
    let path = request.path();
    if too_many(&request, &env, &path).await {
        return secure(Response::error("Too many requests", 429)?);
    }
    secure(route(request, env, ctx).await?)
}

async fn route(mut request: Request, env: Env, ctx: Context) -> Result<Response> {
    let parsed = request.url()?;
    // Before the workers.dev check: suggestions use no edge cache, and previews need them
    if parsed.path() == "/api/suggest" {
        return suggest(&mut request).await;
    }
    if api::uncached_host(parsed.host_str()) {
        let headers = Headers::new();
        headers.set("Cache-Control", "no-store")?;
        return Ok(Response::error("Not found", 404)?.with_headers(headers));
    }
    let url = parsed.to_string();
    let method = request.method().to_string();
    let plan = api::plan(&method, &url).map_err(|e| worker::Error::RustError(e.0.into()))?;
    let key = api::cache_key(&url, &plan).unwrap_or_else(|| url.clone());
    match plan {
        Plan::Reply(reply) => respond(reply),
        Plan::List(source) => {
            let market = env.var("BING_MARKET").ok().map(|v| Value::String(v.to_string()));
            list(key, &ctx, source, market).await
        }
        Plan::Image(source, upstream) => cached(key, &ctx, api::image(&Net, source, upstream)).await,
        Plan::Icon(host) => cached(key, &ctx, api::icon(&Net, &host)).await,
    }
}

/// `POST /api/suggest` with the words as the body, so they stay out of URL logs. Only this
/// site's own pages may ask.
async fn suggest(request: &mut Request) -> Result<Response> {
    let own = request.url()?.origin().ascii_serialization();
    let method = request.method().to_string();
    let headers = request.headers();
    let site = headers.get("sec-fetch-site")?;
    let origin = headers.get("origin")?;
    if let Some(status) = api::suggest_refusal(&method, site.as_deref(), origin.as_deref(), &own) {
        return Response::error("Not allowed", status);
    }
    // A body longer than any search is turned away unread when it says its length
    let limit = api::SUGGEST_MAX_CHARS * 4;
    if headers
        .get("content-length")?
        .and_then(|l| l.parse::<usize>().ok())
        .is_some_and(|l| l > limit)
    {
        return Response::error("Too long", 413);
    }
    let mut bytes = Vec::new();
    if request.inner().body().is_some() {
        let mut body = request.stream()?;
        while let Some(chunk) = body.next().await {
            let chunk = chunk?;
            if chunk.len() > limit - bytes.len() {
                return Response::error("Too long", 413);
            }
            bytes.extend_from_slice(&chunk);
        }
    }
    // Fetch's text() decodes with replacement and strips one leading UTF-8 BOM.
    let words = String::from_utf8_lossy(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes));
    respond(api::suggest(&Net, &words).await)
}
