# Node relay measurements

Measured 2026-12-15 with `cargo run --release -p mv-sim --example relay` on Linux, Ryzen 9 5900X. The [simulator workload](../crates/sim/examples/relay.rs) drives the real client and node cores through encoded messages. It checks the recipient, decrypts and decodes every delivered message, and checks frame counts. Each run uses 1,000 clients paired into 500 independent links on one node for 120 simulated seconds.

Each endpoint sends eight head-and-hands poses per second. The second run adds one 16 KiB chunk per pair every two seconds in one direction, staggered across pairs. The two runs delivered 960,000 and 990,000 application frames respectively. CPU ranges cover four runs and are approximate. Linux thread CPU accounting is coarse for short setup batches.

| Work per pair | Node ingress | Node egress | Node CPU | Both endpoints combined |
| --- | ---: | ---: | ---: | ---: |
| Signed handshake, once | 772 B | 772 B | 4–8 µs | 405–460 µs |
| Poses, per second | 2,796 B | 2,796 B | 29–39 µs | 68–83 µs |
| Poses and chunks, per second | 11,018 B | 11,018 B | 31–34 µs | 83–89 µs |

Count pairs once. Multiply people by average simultaneous links per person and by the relayed fraction, then divide by two. For 1,000 people the estimates below use decimal Mbit/s **in each direction** and percent of one CPU core for the node.

| Assumption | Relayed pairs | Poses | Poses and chunks |
| --- | ---: | ---: | ---: |
| One relayed link each, simulated | 500 | 11.2 Mbit/s, 1.5–2.0% | 44.1 Mbit/s, 1.6–1.7% |
| Eight links each, 10% relayed, projected | 400 | 8.9 Mbit/s, 1.2–1.6% | 35.3 Mbit/s, 1.2–1.4% |

These are incremental relay costs. The node timing includes message decoding, admission, queueing and encoding. Endpoint timing includes the simulation driver, both codecs and encryption. Login, interest computation, heartbeats, other program traffic, WebSocket framing, TLS, TCP, socket I/O and slow readers are outside the measurement. Production capacity still needs measurement.

## Operational bounds

Default admission allows 512 KiB/s per signed-in device across both directions and 16 MiB/s per node. Downloads consume that budget and a separate 256 KiB/s per device and 8 MiB/s per node. Each frame costs its ciphertext plus 128 bytes for accounting. One second of burst is available. Pending charges are bounded by the general byte limits. A device can therefore hit a limit before its measured payload rate reaches the nominal cap. A node sees the declared class but cannot inspect the encrypted contents.

Coordination goes first. The driver submits at most one relay frame per idle writer per pass. TCP can still delay later traffic behind bytes already handed off. Only one pending pose is kept per directed pair. A refused reliable frame gives the sender `RelayBusy`. An authenticated gap in a reliable sequence ends the receiving link.

## Integration boundary

The client core exposes explicit route selection and relay events. Both parties must be introduced on a common node and arm the same route. The simulator tests a change of node by driving those calls explicitly. Peers with no common introducing node cannot relay. A caller must close a one-sided link if the last confirmation is lost and the peer's Hello never comes. Automatic route selection, direct recovery and the browser and host transport options are separate integration work.
