# Node relay measurements

Measured 2026-12-15 with `cargo run --release -p mv-sim --example relay` on Linux, Ryzen 9 5900X. The [simulator workload](../crates/sim/examples/relay.rs) drives the real client and node cores through encoded messages. It checks the recipient, decrypts and decodes every delivered message, and checks frame counts. Each run uses 1,000 clients paired into 500 independent links on one node for 120 simulated seconds.

Each endpoint sends eight head-and-hands poses per second. The second run adds one 16 KiB chunk per pair every two seconds in one direction, staggered across pairs. The two runs delivered 960,000 and 990,000 application frames respectively. CPU ranges cover three runs after the review changes and are approximate. Linux thread CPU accounting is coarse for short setup batches.

| Work per pair | Node ingress | Node egress | Node CPU | Both endpoints combined |
| --- | ---: | ---: | ---: | ---: |
| Signed handshake, once | 772 B | 772 B | 6–12 µs | 420–464 µs |
| Poses, per second | 2,796 B | 2,796 B | 35–39 µs | 70–78 µs |
| Poses and chunks, per second | 11,018 B | 11,018 B | 39–41 µs | 90–94 µs |

Count pairs once. Multiply people by average simultaneous links per person and by the relayed fraction, then divide by two. For 1,000 people the estimates below use decimal Mbit/s **in each direction** and percent of one CPU core for the node.

| Assumption | Relayed pairs | Poses | Poses and chunks |
| --- | ---: | ---: | ---: |
| One relayed link each, simulated | 500 | 11.2 Mbit/s, 1.7–2.0% | 44.1 Mbit/s, 1.9–2.1% |
| Eight links each, 10% relayed, projected | 400 | 8.9 Mbit/s, 1.4–1.6% | 35.3 Mbit/s, 1.5–1.7% |

These are incremental relay costs. The node timing includes message decoding, admission, queueing and encoding. Endpoint timing includes the simulation driver, both codecs and encryption. Login, interest computation, heartbeats, other program traffic, WebSocket framing, TLS, TCP, socket I/O and slow readers are outside the measurement. Production capacity still needs measurement.

## Operational bounds

Default admission allows 512 KiB/s per signed-in device across both directions and 16 MiB/s per node. Downloads consume that budget and a separate 256 KiB/s per device and 8 MiB/s per node. Each frame costs its ciphertext plus 128 bytes for accounting. One second of burst is available. Each pair also has a 256 KiB/s budget and 128 KiB of queue space. The client paces outbound downloads at 192 KiB/s shared across its relayed links. A device can therefore hit a limit before its measured payload rate reaches the nominal cap. A node sees the declared class but cannot inspect the encrypted contents.

Coordination goes first. The driver submits at most one relay frame per idle writer per pass. TCP can still delay later traffic behind bytes already handed off. Only one pending pose is kept per directed pair. A refused reliable frame gives both ends `RelayBusy` with the request identifier. After one second of writer blockage the node drops the affected routes. An authenticated gap in a reliable sequence ends the receiving link.

## Running the node and clients

Use protocol version 4 across clients and nodes. The node listens for [STUN Binding requests](https://www.rfc-editor.org/rfc/rfc8489.html) on UDP at the same address and port as its TCP WebSocket listener. Forward UDP separately if a reverse proxy terminates WSS. A public WSS endpoint on 443 needs UDP 443 forwarded to the node as well. Binding responses are at most 52 bytes. Each second the node admits at most 128 datagrams per source IP and 4,096 total, including malformed packets.

Give the browser a node with `?node=<id>@<ws-url>`. Repeat the parameter for a world with multiple nodes, or pass `browserTransport({ nodes })`. Give the host the same list with repeated `--node`. Both connect to all configured nodes. Each peer must have a current introduction to the other on the forwarding node. The initiator chooses by node ID among the introductions available at the time. A verified request tells the responder which connection to use, even when its local ordering differs. On refusal or loss the clients reopen using fresh keys and try another eligible node. Disjoint lists need a shared node before they can relay.

For direct hosting, pass the computer's specific LAN address to `mv-host run --rtc-bind`. The loopback default limits direct links to the same computer. The host keeps its single UDP socket and opens no TCP listener. The client and host try direct WebRTC first. After two seconds or on an earlier failure they start a relay handshake over their existing WebSockets. A blocked UDP path can still use the relay. The initiator retries direct every 15 seconds. When direct opens, each end marks the end of its encrypted control and blob streams, waits for acknowledgment over direct control, then flushes buffered messages in order. An incomplete switch times out after ten seconds and the client reopens.

Direct signalling can expose local addresses and the public mapping to the node and peer, even if the link ultimately uses a relay. For the whole session, use `browserTransport({ hideIp: true })`, `createNodeTransport({ bind, hideIp: true })` or `mv-host run --hide-ip` to suppress direct probes and outbound address signalling. Nodes still see their clients' IPs, peer identifiers, message sizes, classes and timing. The relay cannot inspect payloads. It can delay or drop traffic.

## Verification

On loopback the native transport test translates the host's source port through a UDP forwarder. Four simultaneous connections, two offered by each side, must signal that mapped port from the real node's replies. The network tests exercise scene transfer, a node dying and a delayed direct connection taking over. These tests do not establish NAT traversal on the public internet.

For a two-network check use one computer on each of two independent home internet connections, without an overlay. Use a shared reachable node. Try two browser clients, then a browser visiting a home host. Check `network.peerRoute(peer)` and browser WebRTC statistics for an active direct path. Confirm poses and a block download. Repeat with peer UDP unavailable on one network and WebSockets still reachable. Expect a relay without enabling the privacy option. Restore UDP and verify a return to direct with no extra join event. Separately enable the privacy option before startup and confirm the client never creates a peer connection or signals an address.
