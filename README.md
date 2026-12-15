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
| `crates/client-web` | `client-core` compiled to WASM for the browser. |
| `apps/node` | The node server. |
| `apps/bot` | A headless client, alone or as a swarm. |
| `apps/web` | The browser client: the page, its two check pages and their tests. What the page runs is in `engine`. |
| `engine` | What the page runs, as the workspace package `mv-engine` (imported by path): it does the I/O (WebSocket, WebRTC, three.js) around the WASM client. `systems` holds the parts of the world, `sandbox` what runs a block's program behind the wall, `avatar` the shared skeleton, the mesh writer, the base humanoid and the animations; `wasm` is generated (not in git). |
| `scripts/` | The development world: `dev.sh` and the user service that runs it. |
| `dev/blocks` | What the development world shows: the sample block the bots serve and the five home blocks. |
| `ref/` | Reference codebases (not in git). Read the matching one before designing a piece. |

The two `-core` crates hold all protocol behaviour and never touch a socket or a clock. The simulator and the real binaries are thin drivers around the same code, which is what lets thousands of clients be tested deterministically in one process.

## Build and test

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
scripts/build-wasm.sh                              # the browser client's WASM, into engine/wasm
(cd apps/web && pnpm install && pnpm exec tsc --noEmit -p .)
```

The WASM build needs `rustup target add wasm32-unknown-unknown` and `cargo install wasm-bindgen-cli --version 0.2.130 --locked`.

## The development world

A user service keeps one node, twelve bots (five of them hosting a block, which they pack up and place again somewhere else every minute or two) and the web client's dev server running on this machine. A few seconds after any Rust source file changes it rebuilds everything, restarts the node and bots, and the open page reloads with the new WASM; a change to the page's own files reloads it at once. A build that fails leaves the previous build running.

The web client is at `http://127.0.0.1:7701`: open it and you are standing among the bots and their blocks. Walk up to a block and you become a visitor of it, unless it is full: each of the bots' blocks serves two visitors here, so that a full one is easy to find. It signs in to the node on port 7700 of whatever host served the page, or to the one named by `?node=<id>@<ws url>`.

Five home blocks stand around where the page starts and stay where they are, each served by a host of its own (`MV_DEV_HOMES` in `scripts/dev.sh`): the street beside the start, the rave and Mulholland west of it, the penthouse east of it and the rainforest behind the penthouse. Walking into one hands the picture over to the block's program, which draws the inside in place of the world. A program runs in a sandbox, the worker of a hidden sandboxed frame behind a gate that checks every message, and the page mirrors its scene and draws it; the page never runs a block's code as its own. The programs are the folders under `dev/blocks`, read from this repository through the dev server.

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

A plain web request to the node's port is answered with a small page naming its id and protocol version (JSON if the request accepts `application/json`). That is also what lets devhub recognise the port and expose it on the tailnet as `https://<machine>.ts.net:7700`, where a WebSocket client connects with `wss://`; the web client is exposed the same way on 7701. Peer links are UDP straight between peers and cannot be forwarded like that, so the bots take theirs on this machine's Tailscale address (reachable from the tailnet only), or on `127.0.0.1` if there is none.

Settings such as the number of bots are environment variables listed at the top of `scripts/dev.sh`. The service builds into `target/dev-service`, so it never blocks a cargo command run by hand. `scripts/dev.sh` also runs in the foreground without the service.
