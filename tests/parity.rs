//! Runs the cases recorded from the JS worker (`tests/ref/record.mjs`) against the Rust port.
//! Every function case must give the same `JSON.stringify` output, and every request the same
//! status, headers, body and upstream requests. The APOD allowlist deliberately changes 13
//! imageSource cases, two apodImage cases, and the crafted list, NASA redirect and encoded
//! upstream scenarios for URLs outside the allowed directories. Where the JS worker sent a HEAD
//! to NASA, the port reads the start of the file, recorded here as START; and phones get the
//! large size of an APOD picture.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};

use landing_page::api::{self, Body, Fetch, Plan, Upstream, UpstreamResponse, apod, bing};
use landing_page::js::{Json, js};
use serde_json::Value;

struct Mock {
    routes: BTreeMap<String, Value>,
    calls: RefCell<Vec<String>>,
}

struct MockResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

/// Pending once, like a network call, so concurrent lookups interleave as they did in JS
struct YieldOnce(Cell<bool>);

impl Future for YieldOnce {
    type Output = ();
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        if self.0.replace(true) {
            Poll::Ready(())
        } else {
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    }
}

impl Upstream for Mock {
    type Response = MockResponse;
    async fn fetch(&self, r: Fetch) -> Result<MockResponse, ()> {
        let method = if r.first_bytes.is_some() { "START" } else { r.method };
        let redirect = if r.manual_redirect { "manual" } else { "follow" };
        self.calls.borrow_mut().push(format!(
            "{} {} {} {} {}",
            method,
            r.url,
            r.accept,
            r.user_agent.unwrap_or(""),
            redirect
        ));
        YieldOnce(Cell::new(false)).await;
        let route = self.routes.get(&format!("{method} {}", r.url)).ok_or(())?;
        let headers = route["headers"]
            .as_object()
            .map(|h| {
                h.iter()
                    .map(|(k, v)| (k.to_ascii_lowercase(), v.as_str().unwrap().to_string()))
                    .collect()
            })
            .unwrap_or_default();
        Ok(MockResponse {
            status: route["status"].as_u64().unwrap() as u16,
            headers,
            body: route["body"].as_str().unwrap_or("").to_string(),
        })
    }
}

impl UpstreamResponse for MockResponse {
    fn status(&self) -> u16 {
        self.status
    }
    fn header(&self, name: &str) -> Option<String> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.clone())
    }
    async fn text(&mut self) -> Result<String, ()> {
        Ok(self.body.clone())
    }
    async fn bytes(&mut self) -> Result<Vec<u8>, ()> {
        // Test files are written one character to a byte
        Ok(self.body.chars().map(|c| c as u8).collect())
    }
}

fn mock(routes: &Value) -> Mock {
    let routes = routes
        .as_object()
        .map(|r| r.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();
    Mock {
        routes,
        calls: RefCell::new(Vec::new()),
    }
}

fn cases() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/cases.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn str_json(s: Option<String>) -> String {
    Json::opt(s).stringify()
}

/// The JS function's output as `JSON.stringify` wrote it, or `Err` where it threw.
fn run_function(name: &str, args: &[Value]) -> Result<String, ()> {
    let a0 = &args[0];
    let n1 = || args[1].as_f64().unwrap();
    let as_str = |v: &Value| v.as_str().unwrap().to_string();
    Ok(match name {
        "text" => Json::Str(apod::text(Some(a0), n1() as usize)).stringify(),
        "firstSentence" => Json::Str(apod::first_sentence(&js(a0.as_str().unwrap()))).stringify(),
        "imageSource" => str_json(apod::image_source(Some(a0))),
        "day" => str_json(apod::day(a0)),
        "sized" => Json::str(&apod::sized(&as_str(a0), n1())).stringify(),
        "market" => Json::str(&bing::market(a0.get("BING_MARKET"))).stringify(),
        "splitCopyright" => bing::copyright_json(&js(a0.as_str().unwrap_or(""))).stringify(),
        "clip" => Json::Str(api::clip(Some(a0), n1() as usize)).stringify(),
        "bingParse" => bing::parse(a0).unwrap_or(Json::Null).stringify(),
        "bingImage" => str_json(bing::image(&api::search_params(&as_str(a0)))),
        "apodImage" => str_json(apod::image(&api::search_params(&as_str(a0)))),
        "pageImage" => {
            let routes = serde_json::json!({ "GET https://apod.nasa.gov/apod/ap261029.html": {
                "status": 200, "headers": { "content-type": "text/html" }, "body": a0 } });
            let up = mock(&routes);
            str_json(futures::executor::block_on(apod::page_image(
                &up,
                &apod::Budget::new(5),
                "20261029",
            )))
        }
        other => panic!("no runner for {other}"),
    })
}

#[test]
fn functions_match_js() {
    let cases = cases();
    let mut failures = Vec::new();
    let all = cases["functions"].as_array().unwrap();
    for case in all {
        let name = case["fn"].as_str().unwrap();
        let args = case["args"].as_array().unwrap();
        let got = run_function(name, args);
        let ok = match (&got, case.get("json")) {
            (Ok(out), Some(Value::String(expected))) => out == expected,
            (Err(()), None) => case.get("err").is_some(),
            _ => false,
        };
        if !ok {
            failures.push(format!(
                "{name}({}) → {:?}, JS: {}",
                Value::Array(args.clone()),
                got,
                case.get("json").or(case.get("err")).unwrap()
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} function cases differ:\n{}",
        failures.len(),
        all.len(),
        failures.join("\n")
    );
}

#[test]
fn requests_match_js() {
    let cases = cases();
    let mut failures = Vec::new();
    let all = cases["scenarios"].as_array().unwrap();
    for s in all {
        let name = s["name"].as_str().unwrap();
        let up = mock(&s["routes"]);
        let method = s["request"]["method"].as_str().unwrap();
        let url = s["request"]["url"].as_str().unwrap();
        let market = s["env"].get("BING_MARKET");
        let reply = futures::executor::block_on(async {
            let plan = api::plan::<MockResponse>(method, url)?;
            // The edge cache is always empty in the recording; the key it was asked for counts.
            // The recorded keys have no list version (see `stored_lists_are_versioned`).
            if let Some(key) = api::cache_key(url, &plan) {
                let key = key.replace(&format!("&v={}", api::LIST_VERSION), "");
                up.calls.borrow_mut().push(format!("CACHE {key}"));
            }
            match plan {
                Plan::Reply(r) => Ok::<_, api::Thrown>(r),
                Plan::List(source) => Ok(api::list(&up, source, market).await),
                Plan::Image(source, u) => Ok(api::image(&up, source, u).await),
                Plan::Icon(host) => Ok(api::icon(&up, &host).await),
            }
        });
        let expect = &s["expect"];
        let mut calls = up.calls.borrow().clone();
        calls.sort();
        let want_calls: Vec<String> = expect["calls"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c.as_str().unwrap().to_string())
            .collect();
        let mut diffs = Vec::new();
        if calls != want_calls {
            diffs.push(format!("calls {calls:#?}\n  JS: {want_calls:#?}"));
        }
        match (reply, expect.get("throws")) {
            (Err(_), Some(_)) => {}
            (Err(e), None) => diffs.push(format!("threw {e:?}")),
            (Ok(r), Some(t)) => diffs.push(format!("answered {} where JS threw {t}", r.status)),
            (Ok(r), None) => {
                let mut headers: Vec<Value> = r.headers.iter().map(|(k, v)| serde_json::json!([k, v])).collect();
                headers.sort_by_key(|h| h.to_string());
                let body = match r.body {
                    Body::Text(t) => t,
                    Body::Upstream(u) => u.body,
                };
                if r.status as u64 != expect["status"].as_u64().unwrap() {
                    diffs.push(format!("status {} JS {}", r.status, expect["status"]));
                }
                if Value::Array(headers.clone()) != expect["headers"] {
                    diffs.push(format!("headers {headers:?}\n  JS: {}", expect["headers"]));
                }
                if body != expect["body"].as_str().unwrap() {
                    diffs.push(format!("body {body}\n  JS: {}", expect["body"].as_str().unwrap()));
                }
            }
        }
        if !diffs.is_empty() {
            failures.push(format!("{name}:\n  {}", diffs.join("\n  ")));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} requests differ:\n{}",
        failures.len(),
        all.len(),
        failures.join("\n")
    );
}

/// The icon service answers with a redirect to its image host, which is the only one followed
#[test]
fn icons_follow_only_googles_redirect() {
    let start = "GET https://www.google.com/s2/favicons?sz=64&domain=example.com";
    let status = |location: &str| {
        let mut routes = serde_json::json!({
            "GET https://t1.gstatic.com/icon": {
                "status": 200, "headers": { "content-type": "image/png" } },
            "GET https://elsewhere.example/icon": {
                "status": 200, "headers": { "content-type": "image/png" } },
        });
        routes[start] = serde_json::json!({ "status": 301, "headers": { "location": location } });
        let up = mock(&routes);
        futures::executor::block_on(api::icon(&up, "example.com")).status
    };
    assert_eq!(status("https://t1.gstatic.com/icon"), 200);
    assert_eq!(status("https://elsewhere.example/icon"), 404);
    assert_eq!(status("http://t1.gstatic.com/icon"), 404);
}

#[test]
fn apod_image_route_allows_only_nasas_picture_directories() {
    for (raw, canonical) in [
        (
            "http://APOD.NASA.GOV/apod/image/2610/a.jpg#photo",
            "https://apod.nasa.gov/apod/image/2610/a.jpg",
        ),
        (
            "https://assets.science.nasa.gov/dynamicimage/assets/science/cds/apod/apod/2026/december/a b.jpg?w=480&h=480&fit=clip",
            "https://assets.science.nasa.gov/dynamicimage/assets/science/cds/apod/apod/2026/december/a%20b.jpg?w=480&h=480&fit=clip",
        ),
        (
            "https://assets.science.nasa.gov/content/dam/science/missions/webb/science/2026/10/weic2620a.jpg",
            "https://assets.science.nasa.gov/content/dam/science/missions/webb/science/2026/10/weic2620a.jpg",
        ),
    ] {
        let url = apod_image_request(raw);
        match api::plan::<MockResponse>("GET", &url).unwrap() {
            Plan::Image(api::Source::Apod, upstream) => assert_eq!(upstream, canonical),
            _ => panic!("expected an APOD image for {raw}"),
        }
    }
    for raw in [
        "https://www.nasa.gov/wp-content/uploads/a.jpg",
        "https://images-assets.nasa.gov/image/a/a.jpg",
        "https://other.nasa.gov/apod/image/2610/a.jpg",
        "https://assets.science.nasa.gov.example/apod/image/2610/a.jpg",
        "https://apod.nasa.gov/apod/astropix.html",
        "https://assets.science.nasa.gov/dynamicimage/assets/other/a.jpg",
    ] {
        let url = apod_image_request(raw);
        match api::plan::<MockResponse>("GET", &url).unwrap() {
            Plan::Reply(reply) => assert_eq!(reply.status, 400, "{raw}"),
            _ => panic!("expected the image route to refuse {raw}"),
        }
    }
}

fn apod_image_request(upstream: &str) -> String {
    let mut url = url::Url::parse("https://example.com/api/wallpaper/image?source=apod").unwrap();
    url.query_pairs_mut().append_pair("u", upstream);
    url.into()
}

#[test]
fn apod_image_proxy_checks_each_redirect() {
    let start = "https://apod.nasa.gov/apod/image/2610/a.jpg";
    let allowed = "https://assets.science.nasa.gov/content/dam/science/cds/apod/apod/2026/december/a.jpg";
    let rejected = "https://other.nasa.gov/a.jpg";
    let mut routes = serde_json::json!({
        format!("GET {start}"): { "status": 302, "headers": { "location": allowed } },
        format!("GET {allowed}"): { "status": 200, "headers": { "content-type": "image/jpeg" } },
        format!("GET {rejected}"): { "status": 200, "headers": { "content-type": "image/jpeg" } },
    });

    let up = mock(&routes);
    assert_eq!(
        futures::executor::block_on(api::image(&up, api::Source::Apod, start.into())).status,
        200
    );
    assert_eq!(up.calls.borrow().len(), 2);

    routes[format!("GET {allowed}")] = serde_json::json!({ "status": 302, "headers": { "location": rejected } });
    let up = mock(&routes);
    assert_eq!(
        futures::executor::block_on(api::image(&up, api::Source::Apod, start.into())).status,
        404
    );
    assert_eq!(up.calls.borrow().len(), 2);
}

const NASA_ORIGINAL: &str = "https://assets.science.nasa.gov/content/dam/science/a.jpg";

fn resized(ending: &str, side: u32) -> String {
    format!("https://assets.science.nasa.gov/dynamicimage/assets/science/a.{ending}?w={side}&h={side}&fit=clip")
}

fn sizes(image: &str, width: f64, height: f64, bytes: u64) -> apod::Sizes {
    apod::sizes(image, Some(apod::Original { width, height, bytes }))
}

/// Real pictures from December 2026
#[test]
fn nasa_pictures_are_never_enlarged() {
    let original = NASA_ORIGINAL;
    let small = sizes(original, 1280.0, 925.0, 101_257);
    assert_eq!([&small.sd, &small.hd, &small.portrait], [original; 3]);
    assert_eq!(
        (small.thumb, small.pixels),
        (resized("jpg", 480), Some((1280.0, 925.0)))
    );

    let large = sizes(original, 5300.0, 4000.0, 3_514_000);
    assert_eq!(
        (large.sd, large.hd, large.portrait),
        (resized("jpg", 2048), resized("jpg", 3840), resized("jpg", 3840))
    );
    assert_eq!(large.pixels, Some((3840.0, 2898.0)));

    let light = sizes(original, 4397.0, 4397.0, 294_000);
    assert_eq!((light.hd.as_str(), light.portrait), (original, resized("jpg", 3840)));
    assert_eq!(light.pixels, Some((3840.0, 3840.0)));

    let heavy = sizes(original, 2880.0, 3840.0, 4_326_000);
    assert_eq!((heavy.hd, heavy.portrait), (resized("jpg", 3840), resized("jpg", 3840)));

    let tiny = sizes(original, 360.0, 384.0, 9_000);
    assert_eq!(tiny.thumb, resized("jpg", 384));

    let png = sizes(&original.replace(".jpg", ".png"), 2610.0, 1737.0, 10_942_000);
    assert_eq!((png.sd, png.hd), (resized("png", 1280), resized("png", 1280)));
    assert_eq!(png.pixels, Some((1280.0, 852.0)));

    let unknown = apod::sizes(original, None);
    assert_eq!(
        (unknown.sd, unknown.portrait, unknown.pixels),
        (resized("jpg", 2048), resized("jpg", 3840), None)
    );
}

/// The list reads only the start of a file, and never the whole of one
#[test]
fn nasa_picture_sizes_come_from_the_start_of_the_file() {
    let png = "\u{89}PNG\r\n\u{1a}\n\0\0\0\rIHDR\0\0\u{0a}\u{32}\0\0\u{06}\u{c9}";
    let listed = |status: u16, range: &str| {
        let feed = serde_json::json!([{ "date": "2026-12-29", "title": "T", "hdurl": NASA_ORIGINAL }]);
        let up = mock(&serde_json::json!({
            "GET https://science.nasa.gov/wp-json/wp/v2/apod-basic?per_page=25": {
                "status": 200, "headers": { "content-type": "application/json" }, "body": feed.to_string() },
            format!("START {NASA_ORIGINAL}"): { "status": status, "body": png,
                "headers": { "content-type": "image/png", "content-range": range } },
        }));
        let list = futures::executor::block_on(apod::list(&up)).unwrap();
        assert_eq!(list.len(), 1, "it is listed either way");
        serde_json::from_str::<Value>(&list[0].stringify()).unwrap()["size"].clone()
    };
    assert_eq!(listed(206, "bytes 0-65535/900000"), serde_json::json!([2610, 1737]));
    assert_eq!(listed(200, ""), Value::Null, "the server sent the whole file");
    assert_eq!(
        listed(206, "bytes 0-899999/900000"),
        Value::Null,
        "more than was asked for"
    );
    assert_eq!(listed(206, "nonsense"), Value::Null);
}

#[test]
fn stored_lists_are_versioned() {
    // Only the worker's own version counts, so a visitor can't ask for a list of their own
    let url = "https://example.com/api/wallpaper?source=apod&v=1&x=2";
    let plan = api::plan::<MockResponse>("GET", url).unwrap();
    assert_eq!(
        api::cache_key(url, &plan).unwrap(),
        format!("https://example.com/api/wallpaper?source=apod&v={}", api::LIST_VERSION)
    );
    // The page asks with the same number, so the browser's copy is skipped too
    let page = include_str!("../src/site/wallpaper.ts");
    assert!(page.contains(&format!("PICTURE_FEED_VERSION = {};", api::LIST_VERSION)));
}
