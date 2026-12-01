#!/usr/bin/env bash
# Builds the Rust worker (src/worker) to build/index.js, the entry wrangler deploys.
# The Rust version is pinned in rust-toolchain.toml; rustup installs it on first use.
set -euo pipefail

export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:$PATH"
WORKER_BUILD_VERSION=0.9.0

if ! command -v cargo >/dev/null 2>&1; then
  if [ -z "${WORKERS_CI:-}" ]; then
    echo "The worker is written in Rust: install rustup from https://rustup.rs, then build again." >&2
    exit 1
  fi
  # Workers Builds' image has no Rust: install rustup there (later builds may reuse it)
  if [ ! -f "$HOME/.cargo/env" ]; then
    init="$(mktemp -d)/rustup-init" # rustup-init reads its own file name
    curl --proto '=https' --tlsv1.2 -sSfL -o "$init" \
      "https://static.rust-lang.org/rustup/dist/$(uname -m)-unknown-linux-gnu/rustup-init"
    chmod +x "$init"
    "$init" -y --profile minimal --default-toolchain none --no-modify-path
    rm -rf "$(dirname "$init")"
  fi
  . "$HOME/.cargo/env"
fi

if [ "$(worker-build --version 2>/dev/null)" != "$WORKER_BUILD_VERSION" ]; then
  cargo install --quiet --locked worker-build --version "$WORKER_BUILD_VERSION"
fi
worker-build --release
