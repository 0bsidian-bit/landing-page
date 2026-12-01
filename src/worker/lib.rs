//! The site's Cloudflare Worker: the picture API under `/api/`. Static files are served by
//! Workers static assets before a request reaches this code.

pub mod api;
pub mod js;

#[cfg(target_arch = "wasm32")]
mod worker_entry;
