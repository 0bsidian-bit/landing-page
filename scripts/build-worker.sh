#!/usr/bin/env bash
# Builds the Rust worker (src/worker) to build/index.js, the entry wrangler deploys.
# The Rust version is pinned in rust-toolchain.toml; rustup installs it on first use.
set -euo pipefail

WORKER_BUILD_VERSION=0.9.0

if [ -n "${WORKERS_CI:-}" ]; then
  # Workers Builds' image has no Rust, and its build cache keeps only npm's cache folder.
  # Rust, worker-build and the compiled dependencies live inside that folder, so later
  # builds reuse them instead of downloading and compiling everything again.
  rust_cache="$(npm config get cache)/_rust"
  export RUSTUP_HOME="$rust_cache/rustup" CARGO_HOME="$rust_cache/cargo" CARGO_TARGET_DIR="$rust_cache/target"
  export PATH="$CARGO_HOME/bin:$PATH"
  if [ ! -x "$CARGO_HOME/bin/rustup" ]; then
    init="$(mktemp -d)/rustup-init" # rustup-init reads its own file name
    curl --proto '=https' --tlsv1.2 -sSfL -o "$init" \
      "https://static.rust-lang.org/rustup/dist/$(uname -m)-unknown-linux-gnu/rustup-init"
    chmod +x "$init"
    "$init" -y --profile minimal --default-toolchain none --no-modify-path
    rm -rf "$(dirname "$init")"
  fi
else
  export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:$PATH"
  if ! command -v cargo >/dev/null 2>&1; then
    echo "The worker is written in Rust: install rustup from https://rustup.rs, then build again." >&2
    exit 1
  fi
fi

if [ "$(worker-build --version 2>/dev/null)" != "$WORKER_BUILD_VERSION" ]; then
  cargo install --quiet --locked worker-build --version "$WORKER_BUILD_VERSION"
fi
time worker-build --release
