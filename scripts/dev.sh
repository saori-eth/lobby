#!/usr/bin/env bash
# Keeps a local world running during development: one node, the home blocks, a swarm of bots and the
# web client's dev server. The node, the bots and the web client's WASM are rebuilt whenever their source
# changes, and the node, the bots and the home blocks' hosts restarted; the web client reloads itself
# in the browser as its files (the WASM among them) change.
#
# Their source is every Rust file and manifest under crates/ and apps/. A home block's host is
# TypeScript that Node runs as it is (apps/host and engine): it is started again when one of those
# files changes, with no build.
#
#   scripts/dev.sh            run in the foreground (Ctrl-C stops everything)
#
# It is also what the `metaverse-dev` user service runs; see scripts/metaverse-dev.service.
#
# Settings, all optional, from the environment:
#   MV_DEV_PORT   port the node listens on, on 127.0.0.1 only   [7700]
#   MV_DEV_BOTS   how many bots walk around                     [12]
#   MV_DEV_AREA   side of the square they walk in, in metres    [100]
#   MV_DEV_CENTER the middle of that square, as x,z. The page starts at 0,0, which lies inside the
#                 square, and the home blocks lie mostly outside it, so that the bots pass their
#                 doors and do not walk through their walls all day   [-20,40]
#   MV_DEV_HOSTS  how many of the bots host a block: a box of ground around where the bot stands,
#                 with nothing in it   [5]
#   MV_DEV_BLOCK_SECONDS  how long a hosting bot keeps its block before it packs it up and places
#                 it again where it has walked to; 0 keeps it for good   [90]
#   MV_DEV_MAX_VISITORS  the most visitors a hosting bot serves; kept small so that a block is
#                 sometimes full and a browser can see what that looks like   [2]
#   MV_DEV_HOMES  the home blocks: blocks that stay where they are, each served by a host of its
#                 own that stands still in it. The host is mv-host (apps/host), which serves one
#                 folder as one block. One line for each, of four words or five:
#                     <seed> <folder> <x,z> <x,z> [no-host-half]
#                 The seed decides the host's identity, so it is the same one, in the same colour,
#                 every time: the host has the key file of the bot of that seed, written afresh at
#                 every start into dev-keys under the build directory, readable by this user only.
#                 The folder holds a block.json and the files of one program, which draws what the
#                 block looks like from the street and its inside. The host runs the program's
#                 outside as its check and serves the folder only if it passes; it reads the folder
#                 again whenever a file of it changes, with no restart. The first x,z is the corner
#                 of the block's box with the lowest x and z, in whole metres; the box's size is
#                 the folder's (block.json). Each box lies in one 64 m cell of the grid, 2 m from
#                 the cell's edges, and 4 m from every other box. The fourth word is where the
#                 host stands, inside its box. A program with an inside also runs once at its host,
#                 as its host half, which every visitor's copy of it talks to. The fifth word,
#                 no-host-half, has the host run none (mv-host's --no-host-half): it is for a
#                 program that was not written to run at a host, whose `init` would fail there
#                 again and again. None of the default homes needs it. The words are split at
#                 blanks, so a folder whose path has a blank in it cannot be named. Set it to
#                 nothing for no home blocks.
#                 The default is six, around where the page starts (0,0). The first five have their
#                 doors in their south walls, and four of their host halves do nothing: their
#                 visitors share nothing. Mulholland's keeps who sits or lies there and passes
#                 purrs on, as everybody inside is a capybara to the others.
#                     the street       19 x 24 m, beside the start, so the page visits it at once
#                     the rave         18 x 24 m, west of the street
#                     Mulholland       24 x 16 m, west of the rave
#                     the penthouse    16 x 12 m, east of the street
#                     the rainforest   20 x 20 m, behind the penthouse; the way to its door is
#                                      the lane between the street and the penthouse
#                     the plate        8 x 8 m, six metres south of the start and open towards
#                                      it, so the page visits it at once too. Whoever steps
#                                      onto the plate in its floor switches its lamp for
#                                      everybody, through its host half (dev/blocks/plate)
#                 A host is started again, by itself and without the node or the bots, when a file
#                 it is made of changes (apps/host and engine) and when it has exited,
#                 MV_DEV_HOME_RETRY seconds later; but not when it was retired because another host
#                 with its key signed in (it exits with 3), which would only take the block back
#                 and forth. Without node on the PATH no home is hosted, which the log says each
#                 time it is tried. A host needs Linux: it runs a folder's program in a child
#                 process that it watches through /proc.
#   MV_DEV_HOME_VISITORS  the most visitors a home block serves   [32]
#   MV_DEV_HOME_RETRY  seconds before a home block's host that has exited is started again   [10]
#   MV_DEV_STATS  seconds between counter lines in the log      [30]
#   MV_DEV_WEB_PORT  port the web client is served on, on 127.0.0.1 only   [7701]
#   MV_DEV_RTC_IP    address the bots and the hosts take peer links on   [this machine's Tailscale address, else 127.0.0.1]
#
# Peer links are UDP straight between peers, so nothing can forward them the way the two TCP
# ports are forwarded. For a browser on another machine to see the bots, the bots must listen on
# an address that machine can reach; the Tailscale address is reachable from the tailnet only.
#
# The node's id is fixed, so a client can be pointed at it by a constant address:
#   abab...ab@ws://127.0.0.1:7700
#
# Stopping. Told to stop (TERM to this script, which is what the service sends first), the bots and
# the hosts are stopped before the node, so that they say goodbye to a node that is still there.
# Ctrl-C in a terminal is not that: the terminal signals the node, the bots and the hosts at the
# same moment as this script, and who goes first is chance. Each process has 5 seconds to end before
# it is killed, one after the other, so the worst case (eight processes that all hang) is longer
# than the 20 seconds the service waits (TimeoutStopSec) before it kills what is left itself.

set -u
cd "$(dirname "$0")/.."

PORT="${MV_DEV_PORT:-7700}"
BOTS="${MV_DEV_BOTS:-12}"
AREA="${MV_DEV_AREA:-100}"
CENTER="${MV_DEV_CENTER:--20,40}"
HOSTS="${MV_DEV_HOSTS:-5}"
BLOCK_SECONDS="${MV_DEV_BLOCK_SECONDS:-90}"
MAX_VISITORS="${MV_DEV_MAX_VISITORS:-2}"
# The street's host stands inside the building behind the izakaya, the others in a far corner of
# their boxes, where their figures are in nobody's way.
HOMES="${MV_DEV_HOMES-7001 dev/blocks/street 2,-28 16.5,-8
7002 dev/blocks/rave -22,-28 -21,-27
7003 dev/blocks/mulholland -50,-20 -49,-19
7004 dev/blocks/penthouse 25,-16 40,-15
7005 dev/blocks/rainforest 25,-40 44,-39
7006 dev/blocks/plate 2,6 9,13}"
HOME_VISITORS="${MV_DEV_HOME_VISITORS:-32}"
HOME_RETRY="${MV_DEV_HOME_RETRY:-10}"
STATS="${MV_DEV_STATS:-30}"
export MV_DEV_WEB_PORT="${MV_DEV_WEB_PORT:-7701}"
# Tells the web client that it belongs to this world: it signs in to the node here, whatever world.json lists.
export MV_DEV_WORLD=1
NODE_ID="$(printf 'ab%.0s' {1..32})"
RTC_IP="${MV_DEV_RTC_IP:-$(tailscale ip -4 2>/dev/null | head -n1)}"
RTC_IP="${RTC_IP:-127.0.0.1}"

# A build directory of its own, so this never waits on, or blocks, a cargo command run by hand.
export CARGO_TARGET_DIR="$PWD/target/dev-service"
BIN="$CARGO_TARGET_DIR/release"
STAMP="$CARGO_TARGET_DIR/.dev-stamp"
# When the home blocks' hosts were last started with the files they are made of.
HOST_STAMP="$CARGO_TARGET_DIR/.dev-host-stamp"
# Where the key files of the home blocks' hosts lie.
KEYS="$CARGO_TARGET_DIR/dev-keys"

[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

NODE_PID=""
# The home blocks, one entry each in all three: the words of its line of MV_DEV_HOMES; its
# host's pid, or nothing while it does not run; and, while it does not run, the time in seconds
# since this script began at which it is started again, or nothing for never.
HOME_LINES=()
HOME_PIDS=()
HOME_DUE=()
BOT_PID=""
WEB_PID=""

CARGO_NOISE='^\s*(Compiling|Downloaded|Downloading|Locking|Updating)\b'

log() { echo "dev: $*"; }

# Prints one changed source file if anything changed since the last build, else nothing. No
# JavaScript is looked for: the web client's own files are the dev server's to watch, a host's are
# looked after by host_changed, and the WASM bindings a build writes must not start another. What
# is installed under a node_modules is not source: a manifest in there starts no build.
changed() {
    find crates apps Cargo.toml Cargo.lock rust-toolchain.toml \
        -name node_modules -prune -o \
        -type f \( -name '*.rs' -o -name '*.toml' -o -name 'Cargo.lock' \) \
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

# Prints one changed file of those a home block's host is made of, if one changed since the hosts
# were last started, else nothing: the command line and the engine, without their tests, without
# what only the tests use (the programs and the two helpers of the tests of engine/sandbox/hostside)
# and without what is installed beside them.
host_changed() {
    find apps/host/bin apps/host/src engine \
        \( -name node_modules -o -name tests -o -path engine/sandbox/hostside/programs \) -prune -o \
        -type f \( -name '*.ts' -o -name '*.mjs' -o -name '*.js' -o -name '*.wasm' \) ! -name '*.test.mjs' \
        ! -path engine/sandbox/hostside/testing.mjs ! -path engine/sandbox/hostside/hostile-programs.mjs \
        -newer "$HOST_STAMP" -print -quit 2>/dev/null
}

# Starts mv-host for one home block, in the background: seed, folder, the corner of its box, where
# the host stands, and no-host-half or nothing. Its key file is the one of the bot of that seed,
# which both secrets of it are derived from, and only this user may read it. The host is the process
# started here, so its pid is $! and what it exits with can be waited for; told to stop, it gives its
# block up and leaves. It may write no core file: one would hold its secrets.
start_home() {
    local seed="$1" dir="$2" corner="$3" at="$4" half="${5:-}"
    local key="$KEYS/$seed.key"
    local -a more=()
    command -v node >/dev/null || { log "node not found; the home block of seed $seed is not hosted"; return 1; }
    case "$half" in
        "") ;;
        no-host-half) more=(--no-host-half) ;;
        *) log "the fifth word of a home block's line is no-host-half or nothing, not $half; the home block of seed $seed is not hosted"; return 1 ;;
    esac
    # The modes are set by name and not left to the umask: a directory with default access rules (an ACL)
    # gives a new file those rules whatever the umask says, and mv-host refuses a key others can read.
    ( umask 077; mkdir -p "$KEYS" && chmod 700 "$KEYS" && : > "$key" && chmod 600 "$key" \
        && "$BIN/mv-bot" key --seed "$seed" > "$key" ) || { log "no key file for the home block of seed $seed"; return 1; }
    ( ulimit -c 0; exec node apps/host/bin/mv-host.mjs run "$dir" --node "$NODE_ID@ws://127.0.0.1:$PORT" \
        --corner "$corner" --at "$at" --max-visitors "$HOME_VISITORS" --rtc-bind "$RTC_IP" --key "$key" "${more[@]}" ) &
}

# Starts the host of the home block number $1 of HOME_LINES, and notes its pid. If it cannot be
# started it is tried again later.
start_home_at() {
    local index="$1" seed dir corner at half
    read -r seed dir corner at half <<< "${HOME_LINES[$index]}"
    if start_home "$seed" "$dir" "$corner" "$at" "$half"; then
        HOME_PIDS[$index]=$!
        HOME_DUE[$index]=""
        log "running: a home block's host $! (mv-host), serving $dir from the corner $corner for at most $HOME_VISITORS visitors${half:+, with no host half}"
    else
        HOME_PIDS[$index]=""
        HOME_DUE[$index]=$((SECONDS + HOME_RETRY))
    fi
}

# Looks after the home blocks: one whose host has exited is started again HOME_RETRY seconds later,
# unless it exited with 3, which says that another host with its key took its place.
tend_homes() {
    local index pid status
    for index in "${!HOME_LINES[@]}"; do
        pid="${HOME_PIDS[$index]}"
        if [ -n "$pid" ]; then
            kill -0 "$pid" 2>/dev/null && continue
            wait "$pid" 2>/dev/null
            status=$?
            HOME_PIDS[$index]=""
            if [ "$status" -eq 3 ]; then
                HOME_DUE[$index]=""
                log "a home block's host $pid (mv-host) was retired: another host with its key runs. It is not started again"
            else
                HOME_DUE[$index]=$((SECONDS + HOME_RETRY))
                log "a home block's host $pid (mv-host) exited with $status; starting it again in $HOME_RETRY s"
            fi
        elif [ -n "${HOME_DUE[$index]}" ] && [ "$SECONDS" -ge "${HOME_DUE[$index]}" ]; then
            start_home_at "$index"
        fi
    done
}

# Starts every home block's host again, with the files as they are now: also one that was retired
# or waits to be tried again.
restart_homes() {
    local index
    touch "$HOST_STAMP"
    for index in "${!HOME_LINES[@]}"; do
        stop_one "${HOME_PIDS[$index]}"
        start_home_at "$index"
    done
}

stop_all() {
    local pid
    # Bots and hosts first, so they say goodbye to a node that is still there.
    stop_one "$BOT_PID"; BOT_PID=""
    for pid in "${HOME_PIDS[@]}"; do stop_one "$pid"; done
    HOME_LINES=()
    HOME_PIDS=()
    HOME_DUE=()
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
    # The home blocks' hosts come first and get a moment to themselves: the ground goes to whoever
    # claims it first, and the bots claim wherever they stand. Each host's seed is its own, so it
    # is the same identity, in the same colour, every time, and none of the bots'.
    local seed dir corner at half
    mkdir -p "$CARGO_TARGET_DIR"
    touch "$HOST_STAMP"
    while read -r seed dir corner at half; do
        [ -n "$seed" ] || continue
        HOME_LINES+=("$seed $dir $corner $at $half")
        start_home_at "$((${#HOME_LINES[@]} - 1))"
    done <<< "$HOMES"
    [ "${#HOME_LINES[@]}" -eq 0 ] || sleep 2
    "$BIN/mv-bot" --node "$NODE_ID@ws://127.0.0.1:$PORT" --count "$BOTS" --area "$AREA" --center "$CENTER" --seconds 0 --stats "$STATS" \
        --host "$HOSTS" --block-seconds "$BLOCK_SECONDS" --max-visitors "$MAX_VISITORS" --rtc-bind "$RTC_IP:0" &
    BOT_PID=$!
    log "running: node $NODE_PID on ws://127.0.0.1:$PORT, $BOTS bots $BOT_PID ($HOSTS hosting an empty block, each for at most $MAX_VISITORS visitors) in a $AREA m square around $CENTER, peer links on $RTC_IP"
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
        log "a process exited; restarting the node, the bots and the home blocks' hosts"
        stop_all
        sleep 1
        start_all
    elif [ "${#HOME_LINES[@]}" -gt 0 ] && [ -n "$(host_changed)" ]; then
        # Let a burst of edits finish, as for a build.
        while true; do
            touch "$HOST_STAMP"
            sleep 2
            [ -z "$(host_changed)" ] && break
        done
        log "the files a host is made of changed; restarting the home blocks' hosts"
        restart_homes
    else
        tend_homes
    fi
done
