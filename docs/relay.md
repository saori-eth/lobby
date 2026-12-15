# Node relay measurements

Measured 2026-12-15 with `cargo run --release -p mv-sim --example relay` on Linux, Ryzen 9 5900X. The [simulator workload](../crates/sim/examples/relay.rs) drives the real client and node cores through encoded messages. It checks the recipient, decrypts and decodes every delivered message, and checks frame counts. Each run uses 1,000 clients paired into 500 independent links on one node for 120 simulated seconds.

Each endpoint sends eight head-and-hands poses per second. The second run adds one 16 KiB chunk per pair every two seconds in one direction, staggered across pairs. The workloads delivered 960,000 pose frames each. Downloads added 30,000 chunks and 30,000 encrypted acknowledgements for 1,020,000 frames in total. CPU ranges cover three runs after the review changes and are approximate. Linux thread CPU accounting is coarse for short setup batches.

| Work per pair | Node ingress | Node egress | Node CPU | Both endpoints combined |
| --- | ---: | ---: | ---: | ---: |
| Signed handshake, once | 772 B | 772 B | 6–10 µs | 408–458 µs |
| Poses, per second | 2,796 B | 2,796 B | 49–50 µs | 74–75 µs |
| Poses and chunks, per second | 11,047 B | 11,047 B | 51–56 µs | 86–95 µs |

Count pairs once. Multiply people by average simultaneous links per person and by the relayed fraction, then divide by two. For 1,000 people the estimates below use decimal Mbit/s **in each direction** and percent of one CPU core for the node.

| Assumption | Relayed pairs | Poses | Poses and chunks |
| --- | ---: | ---: | ---: |
| One relayed link each, simulated | 500 | 11.2 Mbit/s, 2.4–2.5% | 44.2 Mbit/s, 2.6–2.8% |
| Eight links each, 10% relayed, projected | 400 | 8.9 Mbit/s, 2.0% | 35.4 Mbit/s, 2.0–2.3% |

These are incremental relay costs. The node timing includes message decoding, admission, queueing and encoding. Endpoint timing includes the simulation driver, both codecs and encryption. Login, interest computation, heartbeats, other program traffic, WebSocket framing, TLS, TCP, socket I/O and slow readers are outside the measurement. Production capacity still needs measurement.

## Operational bounds

The node charges bandwidth when it forwards a frame. A signed-in device shares 512 KiB/s across both directions. The node shares 16 MiB/s across all pairs. Downloads also count against 256 KiB/s per device and 8 MiB/s per node. Each pair gets up to 256 KiB/s and 128 KiB of queue space. A device may have 4 MiB queued and the node 64 MiB, so a device can fill the upload window of every link it may have. The charge includes 128 bytes per frame beyond the ciphertext. Buckets allow a one-second burst. At a rate limit, queued data waits for credit.

The node sends coordination messages first. Among relayed messages it serves small control and pose allowances first (8 and 4 KiB/s per pair respectively), taking turns between the two. The rest is shared by bytes among the pairs of a device, whatever class they use. When credit runs out, the pair that has had the least keeps its claim until its frame is paid. Ordinary traffic can spend only seven eighths of the general bandwidth. Pairs offering more than 224 KiB/s beyond a 64 KiB burst share at most half of the device and node budgets for excess traffic for the next second. The node rotates among recipients. A newer pose replaces a waiting pose in place. Refused poses and invalid setup attempts cost the sender alone. A pair may make four relay requests per second, and received signals do not count against the ones a device sends. A matching signed withdrawal always goes through.

The driver submits one relay frame per idle writer per pass and requests a 16 KiB TCP send buffer. TCP can still hold up later messages. When a reliable frame cannot fit in memory, the heaviest pair at the affected limit gives way. After five seconds of writer blockage, the largest queued pair for that recipient gives way. Both ends receive `RelayBusy` identifying the attempt. An authenticated gap in a reliable sequence ends the receiving link.

The client caps total relay uploads at 192 KiB/s. Each receiver acknowledges plaintext blob bytes on encrypted, ordered control. Bytes waiting to be sealed, bytes still awaiting acknowledgement and the local node WebSocket's buffered bytes count against the link's 64 KiB high mark. The content driver stops opening or serving requests above that mark. A reconnect during the same visit resumes from verified chunks when the host announces the same manifest again. Ending the visit or announcing a different manifest on reconnect discards the paused download.

## Running the node and clients

Upgrade clients, hosts and nodes together to protocol version 5. Version 4 lacks download acknowledgements. The node listens for [STUN Binding requests](https://www.rfc-editor.org/rfc/rfc8489.html) on UDP at the same address and port as its TCP WebSocket listener. Forward UDP separately if a reverse proxy terminates WSS. A public WSS endpoint on 443 needs UDP 443 forwarded to the node as well. Binding responses are at most 52 bytes. Each second the node admits at most 128 valid requests per IPv4 address or IPv6 /64 and 4,096 total. Malformed packets consume no quota. IPv4 clients on a dual-stack listener receive IPv4 mappings.

The page, the host and the node (`--world-file`) take the world's list of nodes from `world.json` at the top of the repository. To name others, give the browser a node with `?node=<id>@<ws-url>`, repeated for a world with multiple nodes, or pass `browserTransport({ nodes })`, and give the host the same list with repeated `--node`. Both connect to all configured nodes. Each peer must have a current introduction to the other on the forwarding node. The initiator chooses by node ID among the introductions available at the time. A verified request tells the responder which connection to use, even when its local ordering differs. On refusal or loss the clients reopen using fresh keys and try another eligible node. Disjoint lists need a shared node before they can relay.

For direct hosting, pass the computer's specific LAN address to `mv-host run --rtc-bind`, or `auto` for the one that leads to the first node. The loopback default limits direct links to the same computer. The host keeps its single UDP socket and opens no TCP listener. The client and host try direct WebRTC first. After two seconds or on an earlier failure they start a relay handshake over their existing WebSockets. A blocked UDP path can still use the relay. The initiator retries direct every 15 seconds. An unavailable relay leaves any ongoing direct attempt running. If direct opens after the initiator has sent its relay confirmation, it waits for the handshake outcome. On promotion, poses use direct immediately. Each end sends end markers after already sealed control and blob frames, ahead of the upload queue. It waits for acknowledgement over direct control, then sends the unsealed tail and new reliable messages in order. An incomplete switch times out after ten seconds and the client reopens.

Direct signalling can expose local addresses and the public mapping to the node and peer, even if the link ultimately uses a relay. For the whole session, open the page with `?hideip`, or use `browserTransport({ hideIp: true })`, `createNodeTransport({ bind, hideIp: true })` or `mv-host run --hide-ip` to suppress direct probes and outbound address signalling. Nodes still see their clients' IPs, peer identifiers, message sizes, classes and timing. The relay cannot inspect payloads. It can delay or drop traffic.

## Verification

On loopback the native transport test translates the host's source port through a UDP forwarder. Four simultaneous connections, two offered by each side, must signal that mapped port from the real node's replies. The network tests exercise simultaneous 3 MB downloads, a 96 KiB/s downstream proxy with a 1,400-byte TCP maximum segment size, node loss and direct promotion during downloads. Set `MV_SWITCH_VISITORS=30` to switch 30 simultaneous host downloads. Other visitor links open normally so the test measures the host switch. These tests do not establish NAT traversal on the public internet.

For a two-network check use one computer on each of two independent home internet connections, without an overlay. Use a shared reachable node. Try two browser clients, then a browser visiting a home host. Check `network.peerRoute(peer)` and browser WebRTC statistics for an active direct path. Confirm poses and a block download. Repeat with peer UDP unavailable on one network and WebSockets still reachable. Expect a relay without enabling the privacy option. Restore UDP and verify a return to direct with no extra join event. Separately enable the privacy option before startup and confirm the client never creates a peer connection or signals an address.
