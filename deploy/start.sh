#!/bin/bash
# Runs the node and Caddy beside each other. When one ends, for whatever reason, the other is stopped
# and this ends as well with status 1, so that the machine is started anew with both.
#
# Beside them it runs a host for each home block of MV_HOMES. Hosts reach the local node inside
# the machine and other nodes at their public addresses. A host that ends is started again by
# itself, and when memory or the processor runs short, the hosts go first and the node last.
#
# It also keeps the bill bounded. Whoever rents out the machine charges for traffic and has no limit of
# their own, so every byte the machine sends and receives is counted, and once a day's allowance is used
# up this ends with status 0, which leaves the machine off (./fly.toml). Nothing can be sent through a
# machine that is off. The first visitor of the next day, by UTC, starts it again.
#
#   MV_NODE_BIND   where the node listens, TCP and UDP. People's STUN requests come to this address
#                  themselves, and Caddy passes their WebSockets on to it.
#   MV_NODE_ID     the node's name, as world.json has it.
#   MV_NODE_ARGS   more of the node's options, separated by spaces.
#   MV_DAY_MB      the day's allowance in MB of 1000 kB, both ways together.
#   MV_HOMES       the home blocks, a line for each: <name> <folder in /srv/homes/dev/blocks> <corner x,z>
#                  <where its host stands x,z>, and no-host-half for a block whose visitors share nothing:
#                  its host then costs a third of the processor. None if it is empty.
#   HOME_KEY_<NAME>  the key file of each, in base64: a secret of the app. A home without one is left out.
#   GOMEMLIMIT     the memory Caddy tries to stay in. A WebSocket costs it about 65 kB and the node about 12,
#                  and left alone it lets its memory grow to nine tenths of the machine: 2000 connections
#                  that said nothing ended a machine of 256 MB. With this, 3000 did not (2026-12-15).
set -u
export TZ=UTC GOMEMLIMIT="${GOMEMLIMIT:-90MiB}"
: "${MV_NODE_BIND:?}" "${MV_NODE_ID:?}" "${MV_DAY_MB:?}"
ulimit -n 8192 # files and connections of each; some machines begin with 1024

# The day and the bytes counted on it. It has to outlast the machine being turned off and on.
METER=/var/lib/mv-meter
COUNTERS=/sys/class/net/eth0/statistics

# Adds what passed since `seen` to the day's count, writes it down, and succeeds while there is some left.
# If it cannot be written everything ends, since the bill would then have no bound.
seen=0
within() {
    local rx tx today day=none spent=0
    read -r rx <"$COUNTERS/rx_bytes" && read -r tx <"$COUNTERS/tx_bytes" || exit 1
    printf -v today '%(%F)T' -1
    [ ! -e "$METER" ] || read -r day spent <"$METER"
    # A count that cannot be read is taken for a day that is used up.
    [[ $day =~ ^(none|....-..-..)$ && $spent =~ ^[0-9]+$ ]] || { day=$today spent=$((MV_DAY_MB * 1000000)); }
    [ "$day" = "$today" ] || spent=0
    spent=$((spent + rx + tx - seen))
    seen=$((rx + tx))
    echo "$today $spent" >"$METER.new" && mv "$METER.new" "$METER" || exit 1
    [ "$spent" -lt $((MV_DAY_MB * 1000000)) ]
}

USED_UP=3
close() {
    echo "start.sh: the $MV_DAY_MB MB of $(date +%F) are used up; off until a visitor comes tomorrow (UTC)" >&2
    exit 0
}
within || close

# The homes’ keys and sockets, in memory alone, for the user they run as. The keys leave the environment before
# anything else is started.
HOMES=/dev/shm/homes
readied=()
ready_homes() {
    local name folder corner at half secret
    mkdir -p "$HOMES" && chmod 711 "$HOMES"
    while read -r name folder corner at half; do
        [ -n "$name" ] || continue
        secret="HOME_KEY_${name^^}"
        if [ -n "${!secret:-}" ]; then
            install -d -o home -g home -m 700 "$HOMES/$name"
            (umask 077 && base64 -d <<<"${!secret}" >"$HOMES/$name/key") && chown home:home "$HOMES/$name/key"
            readied+=("$name $folder $corner $at $half")
        else
            echo "start.sh: no secret $secret, so $name is not hosted" >&2
        fi
        unset "$secret"
    done <<<"${MV_HOMES:-}"
}

# Serves one home for as long as this machine runs.
home() {
    local name="$1" folder="$2" corner="$3" at="$4" half="${5:+--$5}" pid=""
    trap 'kill "$pid" 2>/dev/null; wait "$pid"; exit 0' TERM
    cd /srv/homes && echo 500 >/proc/self/oom_score_adj && ulimit -c 0
    while :; do
        # shellcheck disable=SC2086 # $half is one word or none
        # Its address is hidden, which has it reach its visitors through the node: UDP from here would need a
        # port of the machine's own for each host.
        env -i PATH="$PATH" HOME="$HOMES/$name" TMPDIR=/tmp nice -n 5 \
            setpriv --reuid=home --regid=home --clear-groups --no-new-privs \
            node apps/host/bin/mv-host.mjs run "dev/blocks/$folder" --world "$HOMES/world.json" \
            --corner "$corner" --at "$at" --max-visitors 32 --hide-ip $half \
            --key "$HOMES/$name/key" --control "$HOMES/$name/control" &
        pid=$!
        wait "$pid"
        # 3: another host with the same key has taken over, and would be thrown out in turn.
        [ $? -ne 3 ] || { echo "start.sh: $name is hosted elsewhere" >&2; exit 0; }
        echo "start.sh: the host of $name ended; starting it again in 10 s" >&2
        sleep 10 &
        pid=$!
        wait "$pid"
    done
}
ready_homes
if (( ${#readied[@]} )); then
    node /srv/home-world.mjs /srv/world.json "$MV_NODE_ID" "$MV_NODE_BIND" >"$HOMES/world.json" || exit 1
    chmod 644 "$HOMES/world.json" || exit 1
fi

(while within; do sleep 2; done; exit "$USED_UP") &
needed=($!)
# shellcheck disable=SC2086 # the options are to be split
mv-node --bind "$MV_NODE_BIND" --id "$MV_NODE_ID" --world-file /srv/world.json ${MV_NODE_ARGS:-} &
needed+=($!)
caddy run --config /srv/Caddyfile --adapter caddyfile &
needed+=($!)
for line in "${readied[@]}"; do
    # shellcheck disable=SC2086 # the words of the line are the arguments
    home $line &
done

stop() { kill $(jobs -p) 2>/dev/null; wait; }
trap 'stop; exit 0' TERM INT
wait -n "${needed[@]}"
ended=$?
stop
[ "$ended" -ne "$USED_UP" ] || close
echo "start.sh: one of the three ended, and the others were stopped" >&2
exit 1
