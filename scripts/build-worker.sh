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
  RUST_CACHE_FOUND=$([ -x "$CARGO_HOME/bin/rustup" ] && echo yes || echo no)
  t0=$SECONDS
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

t1=${SECONDS}
if [ "$(worker-build --version 2>/dev/null)" != "$WORKER_BUILD_VERSION" ]; then
  cargo install --quiet --locked worker-build --version "$WORKER_BUILD_VERSION"
fi
t2=${SECONDS}
time worker-build --release
TIMINGS="rustup=$((t1-${t0:-t1}))s worker-build-install=$((t2-t1))s build=$((SECONDS-t2))s"

# TEMPORARY diagnostics for preview builds of build/cache-rust; removed before merging
if [ -n "${WORKERS_CI:-}" ] && [ "${WORKERS_CI_BRANCH:-}" != "main" ]; then
  {
    echo "branch=${WORKERS_CI_BRANCH:-} home=$HOME npm_cache=$(npm config get cache)"
    echo "cache_restored_at_start=${RUST_CACHE_FOUND:-unknown}"
    du -sh "$RUSTUP_HOME" "$CARGO_HOME" "$CARGO_TARGET_DIR" 2>&1
    ls -la "$(npm config get cache)" 2>&1 | head -20
    echo "timings: ${TIMINGS:-}"
  } > _buildinfo.txt
fi
