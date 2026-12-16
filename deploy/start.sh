#!/bin/bash
# Runs the node and Caddy beside each other. When one ends, for whatever reason, the other is stopped
# and this ends as well with status 1, so that the machine is started anew with both.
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

(while within; do sleep 2; done; exit "$USED_UP") &
# shellcheck disable=SC2086 # the options are to be split
mv-node --bind "$MV_NODE_BIND" --id "$MV_NODE_ID" --world-file /srv/world.json ${MV_NODE_ARGS:-} &
caddy run --config /srv/Caddyfile --adapter caddyfile &

stop() { kill $(jobs -p) 2>/dev/null; wait; }
trap 'stop; exit 0' TERM INT
wait -n
ended=$?
stop
[ "$ended" -ne "$USED_UP" ] || close
echo "start.sh: one of the three ended, and the others were stopped" >&2
exit 1
