#!/usr/bin/env bash
# Keeps a local world running during development: one node, a swarm of bots and the web client's
# dev server. The node, the bots and the web client's WASM are rebuilt whenever their source
# changes, and the node and bots restarted; the web client reloads itself in the browser as its
# files (the WASM among them) change.
#
# Their source is every Rust file and manifest under crates/ and apps/, and the JavaScript that
# a crate compiles in (crates/*/js): what surrounds a blueprint's module is in
# crates/blueprint/js, the bots hold it for their check of what they serve, and a bot that kept
# the old text would pass what a visitor's page, which reads the same files, refuses.
#
#   scripts/dev.sh            run in the foreground (Ctrl-C stops everything)
#
# It is also what the `metaverse-dev` user service runs; see scripts/metaverse-dev.service.
#
# Settings, all optional, from the environment:
#   MV_DEV_PORT   port the node listens on, on 127.0.0.1 only   [7700]
#   MV_DEV_BOTS   how many bots walk around                     [12]
#   MV_DEV_AREA   side of the square they walk in, in metres    [100]
#   MV_DEV_HOSTS  how many of the bots host a bubble            [5]
#   MV_DEV_BUBBLE_SECONDS  how long a hosting bot keeps its bubble before it packs it up and places
#                 it again where it has walked to; 0 keeps it for good   [90]
#   MV_DEV_MAX_VISITORS  the most visitors a hosting bot serves; kept small so that a bubble is
#                 sometimes full and a browser can see what that looks like   [2]
#   MV_DEV_BUBBLE_DIR  the bubble folder every hosting bot serves in its bubble. The bots read it
#                 again whenever its scene file or a file it names changes, with no rebuild and no
#                 restart; set it to nothing for empty bubbles   [dev/bubbles/sample]
#   MV_DEV_STATS  seconds between counter lines in the log      [30]
#   MV_DEV_WEB_PORT  port the web client is served on, on 127.0.0.1 only   [7701]
#   MV_DEV_RTC_IP    address the bots take peer links on   [this machine's Tailscale address, else 127.0.0.1]
#
# Peer links are UDP straight between peers, so nothing can forward them the way the two TCP
# ports are forwarded. For a browser on another machine to see the bots, the bots must listen on
# an address that machine can reach; the Tailscale address is reachable from the tailnet only.
#
# The node's id is fixed, so a client can be pointed at it by a constant address:
#   abab...ab@ws://127.0.0.1:7700

set -u
cd "$(dirname "$0")/.."

PORT="${MV_DEV_PORT:-7700}"
BOTS="${MV_DEV_BOTS:-12}"
AREA="${MV_DEV_AREA:-100}"
HOSTS="${MV_DEV_HOSTS:-5}"
BUBBLE_SECONDS="${MV_DEV_BUBBLE_SECONDS:-90}"
MAX_VISITORS="${MV_DEV_MAX_VISITORS:-2}"
# Unset means the sample; set to nothing means no folder.
BUBBLE_DIR="${MV_DEV_BUBBLE_DIR-dev/bubbles/sample}"
STATS="${MV_DEV_STATS:-30}"
export MV_DEV_WEB_PORT="${MV_DEV_WEB_PORT:-7701}"
NODE_ID="$(printf 'ab%.0s' {1..32})"
RTC_IP="${MV_DEV_RTC_IP:-$(tailscale ip -4 2>/dev/null | head -n1)}"
RTC_IP="${RTC_IP:-127.0.0.1}"

# A build directory of its own, so this never waits on, or blocks, a cargo command run by hand.
export CARGO_TARGET_DIR="$PWD/target/dev-service"
BIN="$CARGO_TARGET_DIR/release"
STAMP="$CARGO_TARGET_DIR/.dev-stamp"

[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

NODE_PID=""
BOT_PID=""
WEB_PID=""

CARGO_NOISE='^\s*(Compiling|Downloaded|Downloading|Locking|Updating)\b'

log() { echo "dev: $*"; }

# Prints one changed source file if anything changed since the last build, else nothing. The
# JavaScript is looked for under crates/*/js only: the web client's own files are the dev
# server's to watch, and the WASM bindings a build writes among them must not start another.
changed() {
    find crates apps Cargo.toml Cargo.lock rust-toolchain.toml \
        -type f \( -name '*.rs' -o -name '*.toml' -o -name 'Cargo.lock' -o -path 'crates/*/js/*' \) \
        -newer "$STAMP" -print -quit 2>/dev/null
}

build() {
    mkdir -p "$CARGO_TARGET_DIR"
    touch "$STAMP"
    log "building"
    cargo build --release -p mv-node -p mv-bot 2>&1 | grep -vE "$CARGO_NOISE"
    [ "${PIPESTATUS[0]}" -eq 0 ] || return 1
    scripts/build-wasm.sh 2>&1 | grep -vE "$CARGO_NOISE"
    return "${PIPESTATUS[0]}"
}

stop_one() {
    local pid="$1"
    [ -n "$pid" ] || return 0
    kill -TERM "$pid" 2>/dev/null || return 0
    for _ in $(seq 50); do
        kill -0 "$pid" 2>/dev/null || { wait "$pid" 2>/dev/null; return 0; }
        sleep 0.1
    done
    kill -KILL "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
}

stop_all() {
    # Bots first, so they say goodbye to a node that is still there.
    stop_one "$BOT_PID"; BOT_PID=""
    stop_one "$NODE_PID"; NODE_PID=""
}

start_all() {
    "$BIN/mv-node" --bind "127.0.0.1:$PORT" --id "$NODE_ID" --stats "$STATS" &
    NODE_PID=$!
    # Wait for the node to listen before the bots try it.
    for _ in $(seq 50); do
        (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null && break
        kill -0 "$NODE_PID" 2>/dev/null || break
        sleep 0.1
    done
    "$BIN/mv-bot" --node "$NODE_ID@ws://127.0.0.1:$PORT" --count "$BOTS" --area "$AREA" --seconds 0 --stats "$STATS" \
        --host "$HOSTS" --bubble-seconds "$BUBBLE_SECONDS" --max-visitors "$MAX_VISITORS" --rtc-bind "$RTC_IP:0" \
        ${BUBBLE_DIR:+--bubble-dir "$BUBBLE_DIR"} &
    BOT_PID=$!
    log "running: node $NODE_PID on ws://127.0.0.1:$PORT, $BOTS bots $BOT_PID ($HOSTS hosting, each for at most $MAX_VISITORS visitors, serving ${BUBBLE_DIR:-no folder}) in a $AREA m square, peer links on $RTC_IP"
}

# The web client's dev server. It watches its own files, so it only needs starting once.
start_web() {
    command -v pnpm >/dev/null || { log "pnpm not found; the web client is not served"; return 0; }
    (cd apps/web && { [ -d node_modules ] || pnpm install; } && exec pnpm exec vite) &
    WEB_PID=$!
    log "running: web client $WEB_PID on http://127.0.0.1:$MV_DEV_WEB_PORT"
}

trap 'log "stopping"; stop_all; stop_one "$WEB_PID"; exit 0' INT TERM

start_web

until build; do
    log "build failed; waiting for a change"
    until [ -n "$(changed)" ]; do sleep 2; done
done
start_all

while true; do
    sleep 2
    if [ -n "$(changed)" ]; then
        # Let a burst of edits finish: build only once nothing has changed for a few seconds.
        while true; do
            touch "$STAMP"
            sleep 4
            [ -z "$(changed)" ] && break
        done
        if build; then
            log "restarting with the new build"
            stop_all
            start_all
        else
            log "build failed; the previous build keeps running"
        fi
    elif [ -n "$WEB_PID" ] && ! kill -0 "$WEB_PID" 2>/dev/null; then
        log "the web client's server exited; restarting it"
        sleep 1
        start_web
    elif ! kill -0 "$NODE_PID" 2>/dev/null || ! kill -0 "$BOT_PID" 2>/dev/null; then
        log "a process exited; restarting both"
        stop_all
        sleep 1
        start_all
    fi
done
