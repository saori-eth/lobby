#!/bin/bash
# Runs the node and Caddy beside each other. When one ends, for whatever reason, the other is stopped
# and this ends as well, so that the machine is started anew with both.
#
#   MV_NODE_BIND   where the node listens, TCP and UDP. People's STUN requests come to this address
#                  themselves, and Caddy passes their WebSockets on to it.
#   MV_NODE_ID     the node's name, as world.json has it.
#   MV_NODE_ARGS   more of the node's options, separated by spaces.
#   GOMEMLIMIT     the memory Caddy tries to stay in. A WebSocket costs it about 65 kB and the node about 12,
#                  and left alone it lets its memory grow to nine tenths of the machine: 2000 connections
#                  that said nothing ended a machine of 256 MB. With this, 3000 did not (2026-12-15).
set -u
: "${MV_NODE_BIND:?}" "${MV_NODE_ID:?}"

ulimit -n 8192 # files and connections of each; some machines begin with 1024
export GOMEMLIMIT="${GOMEMLIMIT:-90MiB}"

# shellcheck disable=SC2086 # the options are to be split
mv-node --bind "$MV_NODE_BIND" --id "$MV_NODE_ID" --world-file /srv/world.json ${MV_NODE_ARGS:-} &
caddy run --config /srv/Caddyfile --adapter caddyfile &

stop() { kill $(jobs -p) 2>/dev/null; wait; }
trap 'stop; exit 0' TERM INT
wait -n
echo "start.sh: one of the two ended, stopping the other" >&2
stop
exit 1
