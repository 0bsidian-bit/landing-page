#!/usr/bin/env bash
# Builds the Rust worker (src/worker) to build/index.js, the entry wrangler deploys.
# The Rust version is pinned in rust-toolchain.toml; rustup installs it on first use.
#
#   bash scripts/build-worker.sh          build (wrangler runs this through `npm run build`)
#   bash scripts/build-worker.sh setup    on Workers Builds only: install Rust and worker-build
#                                         and compile the worker (npm's postinstall runs this)
#
# Workers Builds has no Rust, and its build cache keeps only npm's cache folder, saved after
# `npm clean-install`. So on Workers Builds, Rust, worker-build and the compiled dependencies
# live in that folder and are set up during the install step: later builds restore them
# instead of downloading Rust and compiling worker-build (about three minutes) every time.
set -euo pipefail

WORKER_BUILD_VERSION=0.9.0

if [ -n "${WORKERS_CI:-}" ]; then
  rust_cache="${npm_config_cache:-$(npm config get cache)}/_rust"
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
elif [ "${1:-}" = "setup" ]; then
  exit 0 # nothing to prepare outside Workers Builds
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
worker-build --release
