#!/usr/bin/env bash
# Keeps a local world running during development: one node and a swarm of bots, rebuilt and
# restarted whenever the source changes.
#
#   scripts/dev.sh            run in the foreground (Ctrl-C stops everything)
#
# It is also what the `metaverse-dev` user service runs; see scripts/metaverse-dev.service.
#
# Settings, all optional, from the environment:
#   MV_DEV_PORT   port the node listens on, on 127.0.0.1 only   [7700]
#   MV_DEV_BOTS   how many bots walk around                     [12]
#   MV_DEV_AREA   side of the square they walk in, in metres    [100]
#   MV_DEV_STATS  seconds between counter lines in the log      [30]
#
# The node's id is fixed, so a client can be pointed at it by a constant address:
#   abab...ab@ws://127.0.0.1:7700

set -u
cd "$(dirname "$0")/.."

PORT="${MV_DEV_PORT:-7700}"
BOTS="${MV_DEV_BOTS:-12}"
AREA="${MV_DEV_AREA:-100}"
STATS="${MV_DEV_STATS:-30}"
NODE_ID="$(printf 'ab%.0s' {1..32})"

# A build directory of its own, so this never waits on, or blocks, a cargo command run by hand.
export CARGO_TARGET_DIR="$PWD/target/dev-service"
BIN="$CARGO_TARGET_DIR/release"
STAMP="$CARGO_TARGET_DIR/.dev-stamp"

[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

NODE_PID=""
BOT_PID=""

log() { echo "dev: $*"; }

# Prints one changed source file if anything changed since the last build, else nothing.
changed() {
    find crates apps Cargo.toml Cargo.lock rust-toolchain.toml \
        -type f \( -name '*.rs' -o -name '*.toml' -o -name 'Cargo.lock' \) \
        -newer "$STAMP" -print -quit 2>/dev/null
}

build() {
    mkdir -p "$CARGO_TARGET_DIR"
    touch "$STAMP"
    log "building"
    cargo build --release -p mv-node -p mv-bot 2>&1 | grep -vE '^\s*(Compiling|Downloaded|Downloading|Locking|Updating)\b'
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
    "$BIN/mv-bot" --node "$NODE_ID@ws://127.0.0.1:$PORT" --count "$BOTS" --area "$AREA" --seconds 0 --stats "$STATS" &
    BOT_PID=$!
    log "running: node $NODE_PID on ws://127.0.0.1:$PORT, $BOTS bots $BOT_PID in a $AREA m square"
}

trap 'log "stopping"; stop_all; exit 0' INT TERM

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
    elif ! kill -0 "$NODE_PID" 2>/dev/null || ! kill -0 "$BOT_PID" 2>/dev/null; then
        log "a process exited; restarting both"
        stop_all
        sleep 1
        start_all
    fi
done
