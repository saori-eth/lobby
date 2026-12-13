# metaverse

A peer-to-peer world: light nodes introduce people to each other, and their clients exchange everything else directly. Design decisions are in [docs/decisions.md](docs/decisions.md). The wire protocol is specified by the doc comments in [crates/proto](crates/proto/src/lib.rs) and nowhere else.

## Layout

| Path | What it is |
|---|---|
| `crates/identity` | Root identities (ed25519 plus ML-DSA), device keys, and the certificates linking them. |
| `crates/proto` | Every message on the wire, its encoding and its rules. |
| `crates/interest` | Who receives whose updates, by distance. |
| `crates/node-core` | The node as a state machine with no I/O. |
| `crates/client-core` | The client as a state machine with no I/O. |
| `crates/sim` | Many clients and nodes in one process on a simulated network. |
| `crates/ws` | WebSocket links between clients and nodes. |
| `crates/rtc` | WebRTC data-channel links between peers. |
| `apps/node` | The node server. |
| `apps/bot` | A headless client, alone or as a swarm. |
| `scripts/` | The development world: `dev.sh` and the user service that runs it. |
| `ref/` | Reference codebases (not in git). Read the matching one before designing a piece. |

The two `-core` crates hold all protocol behaviour and never touch a socket or a clock. The simulator and the real binaries are thin drivers around the same code, which is what lets thousands of clients be tested deterministically in one process.

## Build and test

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

## The development world

A user service keeps one node and twelve bots running on this machine, and rebuilds and restarts them a few seconds after any source file changes. A build that fails leaves the previous build running.

```bash
journalctl --user -u metaverse-dev -f          # follow the log (a counter line every 30 s)
systemctl --user restart metaverse-dev         # restart it
systemctl --user disable --now metaverse-dev   # stop and remove it
systemctl --user enable --now "$PWD/scripts/metaverse-dev.service"   # install and start it
```

The node listens on `ws://127.0.0.1:7700` with the fixed id `abab…ab` (`ab` 32 times), so anything else can join the same world:

```bash
cargo run -p mv-bot --release -- --node $(printf 'ab%.0s' {1..32})@ws://127.0.0.1:7700 --count 5
```

A plain web request to the node's port is answered with a small page naming its id and protocol version (JSON if the request accepts `application/json`). That is also what lets devhub recognise the port and expose it on the tailnet as `https://<machine>.ts.net:7700`, where a WebSocket client connects with `wss://`. Only the node is reachable that way: the bots' peer links still advertise `127.0.0.1`, so a client on another machine can sign in but cannot yet link to them.

Settings such as the number of bots are environment variables listed at the top of `scripts/dev.sh`. The service builds into `target/dev-service`, so it never blocks a cargo command run by hand. `scripts/dev.sh` also runs in the foreground without the service.
