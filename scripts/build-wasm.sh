#!/usr/bin/env bash
# Compiles what the page runs as WebAssembly and writes it, with its JavaScript and TypeScript
# bindings, to engine/wasm (which is not in git). The web client's dev server notices and
# reloads. Only who changes Rust needs this: the repository ships a copy of what it makes
# (engine/prebuilt, made by scripts/prebuilt.sh), which is used where engine/wasm is not there.
#
#   mv-client-web   the client state machine, for the page itself
#   mv-mesh-web     the mesh rule, for the page's own worker
#
# Both come out as ES modules (wasm-bindgen's `web` target) that find their .wasm file beside
# themselves, which is the form vite can bundle for the page and for a module Worker alike:
#   import init, { place } from '../wasm/mv_mesh_web.js';  await init();
#
# Each crate is compiled and bound into a staging directory and only moved into place once both
# steps passed, file by file and only the files that changed. So a step that fails leaves that
# crate's previous output as it was, says which step it was, and the other crate is still
# built. The script then ends with status 1.
#
# What is built names no folder of this machine: where the checkout and the crates lie is written in it
# as /metaverse, /cargo and /rustup, also in the messages of a panic.
#
# Needs: rustup target add wasm32-unknown-unknown
#        cargo install wasm-bindgen-cli --version 0.2.130 --locked   (the version in both crates' Cargo.toml)
#
# Settings, optional, from the environment:
#   MV_WASM_OUT   where the output goes   [engine/wasm]

set -u
cd "$(dirname "$0")/.."
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

OUT="${MV_WASM_OUT:-engine/wasm}"
TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
STAGE="$TARGET_DIR/wasm-bindgen-stage"
FAILED=0

# Flags for the compiler, kept apart by the byte 1f, so that a path may have a blank in it.
printf -v CARGO_ENCODED_RUSTFLAGS -- '--remap-path-prefix=%s\x1f--remap-path-prefix=%s\x1f--remap-path-prefix=%s' \
    "${CARGO_HOME:-$HOME/.cargo}=/cargo" "${RUSTUP_HOME:-$HOME/.rustup}=/rustup" "$(pwd -P)=/metaverse"
export CARGO_ENCODED_RUSTFLAGS

# Runs one step of a crate's build. If it fails, says which, and that the output was not touched.
step() {
    local what="$1"
    shift
    "$@" && return 0
    echo "build-wasm: failed to $what; its previous output in $OUT is left as it was" >&2
    return 1
}

# Moves a crate's staged files into place. A file that did not change is left alone, so the dev
# server reloads only for what is new. The output is this script's from then on: the mark that says it
# is a copy of engine/prebuilt goes, so nothing puts such a copy over it (engine/prebuilt.ts).
install() {
    local from="$1" file
    mkdir -p "$OUT" && rm -f "$OUT/prebuilt-mark" || return 1
    for file in "$from"/*; do
        cmp -s "$file" "$OUT/${file##*/}" && continue
        mv -f "$file" "$OUT/${file##*/}" || return 1
    done
}

# Builds one crate: `build_crate mv-mesh-web`.
build_crate() {
    local crate="$1"
    local stage="$STAGE/$crate"
    rm -rf "$stage"
    step "compile $crate" cargo build --release --target wasm32-unknown-unknown -p "$crate" &&
        step "write the bindings of $crate" wasm-bindgen --target web --out-dir "$stage" \
            "$TARGET_DIR/wasm32-unknown-unknown/release/${crate//-/_}.wasm" &&
        step "move the output of $crate into place" install "$stage" ||
        FAILED=1
}

build_crate mv-client-web
build_crate mv-mesh-web
exit "$FAILED"
