//! The Workers entry point: requests and caching on Cloudflare, logic in [`crate::api`].

use serde_json::Value;
use worker::{
    Cache, Context, Env, Fetch as WorkerFetch, Headers, Method, Request, RequestInit, RequestRedirect, Response,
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

#[event(fetch)]
async fn fetch(mut request: Request, env: Env, ctx: Context) -> Result<Response> {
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
            cached(key, &ctx, api::list(&Net, source, market.as_ref())).await
        }
        Plan::Image(source, upstream) => cached(key, &ctx, api::image(&Net, source, upstream)).await,
        Plan::Icon(host) => cached(key, &ctx, api::icon(&Net, &host)).await,
    }
}

/// `POST /api/suggest` with the words as the body, so they stay out of URL logs. Only this
/// site's own pages may ask.
async fn suggest(request: &mut Request) -> Result<Response> {
    let headers = request.headers();
    let foreign = headers.get("sec-fetch-site")?.is_some_and(|s| s != "same-origin");
    let oversized = headers
        .get("content-length")?
        .and_then(|l| l.parse::<usize>().ok())
        .is_none_or(|l| l > api::SUGGEST_MAX_CHARS * 4);
    if request.method() != Method::Post || foreign || oversized {
        return Response::error("Not allowed", 403);
    }
    let words = request.text().await?;
    respond(api::suggest(&Net, &words).await)
}
