#!/usr/bin/env bash
# Makes engine/prebuilt, the copy of the built WASM that is in git, so that who only hosts a block or
# looks at the page needs no Rust. engine/prebuilt.ts puts it where the engine looks for it.
#
#   scripts/prebuilt.sh           builds the WASM and puts it in engine/prebuilt, to be committed
#   scripts/prebuilt.sh --check   says whether engine/prebuilt still fits the Rust sources: ends with
#                                 status 0 if it does and 1 if it has to be made again
#
# It is for whoever publishes the repository, before they push a change of the Rust sources. Nothing
# else runs it. It builds with scripts/build-wasm.sh, needs what that needs, and leaves engine/wasm alone.
#
# engine/prebuilt/sources holds one hash over every file the build reads: all of crates/, Cargo.lock,
# Cargo.toml and rust-toolchain.toml, each with its path.

set -euo pipefail
cd "$(dirname "$0")/.."
OUT=engine/prebuilt

# Prints the hash of the Rust sources as they are now.
sources() {
    find crates Cargo.lock Cargo.toml rust-toolchain.toml -type f -print0 | LC_ALL=C sort -z |
        xargs -0 sha256sum | sha256sum | cut -d' ' -f1
}

case "${1:-}" in
    "") ;;
    --check)
        if [ "$(cat "$OUT/sources" 2>/dev/null)" = "$(sources)" ]; then
            echo "prebuilt: $OUT fits the Rust sources"
            exit 0
        fi
        echo "prebuilt: $OUT was made from other Rust sources; run scripts/prebuilt.sh and commit it" >&2
        exit 1
        ;;
    *)
        echo "usage: scripts/prebuilt.sh [--check]" >&2
        exit 2
        ;;
esac

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
FROM="$(sources)"
MV_WASM_OUT="$STAGE" scripts/build-wasm.sh
if [ "$(sources)" != "$FROM" ]; then
    echo "prebuilt: the Rust sources changed while they were built; $OUT is left as it was" >&2
    exit 1
fi
# Where the builder's files lie is nobody else's business.
if grep -lFa -- "$HOME/" "$STAGE"/*; then
    echo "prebuilt: the files above name the home folder of who built them; $OUT is left as it was" >&2
    exit 1
fi
rm -rf "$OUT"
mkdir -p "$OUT"
mv "$STAGE"/* "$OUT/"
echo "$FROM" > "$OUT/sources"
echo "prebuilt: $OUT is made anew"
