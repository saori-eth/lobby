#!/usr/bin/env bash
# Compiles the client for the browser and writes it, with its JavaScript and TypeScript bindings,
# to apps/web/src/wasm (which is not in git). The web client's dev server notices and reloads.
#
# Needs: rustup target add wasm32-unknown-unknown
#        cargo install wasm-bindgen-cli --version 0.2.130 --locked   (the version in crates/client-web/Cargo.toml)

set -eu
cd "$(dirname "$0")/.."
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
cargo build --release --target wasm32-unknown-unknown -p mv-client-web
wasm-bindgen --target web --out-dir apps/web/src/wasm \
    "$TARGET_DIR/wasm32-unknown-unknown/release/mv_client_web.wasm"
