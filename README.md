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
| `apps/host` | `mv-host`, a block's host for Node: it serves one folder as one block. It runs the engine's host world, with no build step. |
| `apps/web` | The browser client: the page, its two check pages and their tests. What the page runs is in `engine`. |
| `engine` | What the page and a block's host run, as the workspace package `mv-engine` (imported by path): it does the I/O (WebSocket, WebRTC, three.js) around the WASM client. `systems` holds the parts of the world, `sandbox` what runs a block's program behind the wall, `avatar` the shared skeleton, the mesh writer, the base humanoid and the animations; `wasm` is generated (not in git). |
| `scripts/` | The development world: `dev.sh` and the user service that runs it. |
| `dev/blocks` | What the development world shows: the sample block the bots serve and the five home blocks. |
| `ref/` | Reference codebases (not in git). Read the matching one before designing a piece. |

The two `-core` crates hold all protocol behaviour and never touch a socket or a clock. The simulator and the real binaries are thin drivers around the same code, which is what lets thousands of clients be tested deterministically in one process.

## Build and test

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
scripts/build-wasm.sh                              # the client's WASM, for the page and the host, into engine/wasm
(cd apps/web && pnpm install && pnpm exec tsc --noEmit -p . && pnpm exec tsc --noEmit -p ../host/tsconfig.json)   # the page with a browser's types, the host without
node --test engine/core/World.test.mjs 'engine/tests/*.test.mjs' 'engine/transport/*.test.mjs'
(cd apps/host && node --test 'tests/*.test.mjs')
cargo test -p mv-bot --test node_host -- --ignored # a Node host judged by the bot's tests
MV_HOST=node node apps/web/tests/page.mjs geometry reload safemode   # the page against a Node host
```

The WASM build needs `rustup target add wasm32-unknown-unknown` and `cargo install wasm-bindgen-cli --version 0.2.130 --locked`. The host needs Node 26, which runs its TypeScript as it is. The tests in Node start a node and bots of their own on loopback and need them built (`cargo build -p mv-node -p mv-bot`; `MV_NODE` and `MV_BOT`, or `CARGO_TARGET_DIR`, say where); `apps/web/tests/page.mjs` lists what it needs at its top.

## Hosting a block

A block is a folder with a `scene.json` and the files it names. `mv-host` claims a box of ground at a node and serves the folder in it for as long as it runs:

```bash
cargo build --release -p mv-bot && scripts/build-wasm.sh   # once: the check of a folder, and the client's WASM
node apps/host/bin/mv-host.mjs run ./my-block \
    --node <node id, 64 hex digits>@<ws url> --box <x,z,width,depth,height> \
    --check target/release/mv-bot --rtc-bind <an address of this machine that visitors can reach>
```

- **Who it is.** The first run makes the key file `~/.config/metaverse/host.key` (or the one `--key` names), which only its user may read. It holds the identity's root seed and a device seed, so the host is the same identity and the same device every time, and a host that is started again takes its block over at once. `mv-host key` prints the identity and the device key, never a seed. A second host with the same key file takes the place of the first, which exits with status 3.
- **Where it listens.** Links to visitors go over one UDP socket, bound to the one address `--rtc-bind` names, `127.0.0.1` unless told otherwise, and never to every interface at once. It listens on no TCP port: it connects out to the node.
- **What it serves.** It reads the folder again whenever a file of it changes, builds it with `mv-bot validate` and serves it only if every entity builds; otherwise the last good scene stays. `--no-check` serves a folder without building it.
- **Asking it.** `mv-host status <folder>`, `mv-host logs <folder>` and `mv-host reload <folder>` ask the host that runs for that folder, over a socket only its user can reach. `reload` reads the folder now and exits with 0 if it is in force, 1 if not, 3 if no host runs. `mv-host --help` lists everything.
- **Where it stands.** The host stands in its block as a figure, at the place `--at <x,z>` names, which must lie in the box.
- **Stopping it.** Ctrl-C or a terminate signal: it gives its block up, says goodbye and exits with 0. A host that broke says so as its last event and exits with 4.

## The development world

A user service keeps one node, twelve bots (five of them hosting a block, which they pack up and place again somewhere else every minute or two) and the web client's dev server running on this machine. A few seconds after any Rust source file changes it rebuilds everything, restarts the node and bots, and the open page reloads with the new WASM; a change to the page's own files reloads it at once. A build that fails leaves the previous build running.

The web client is at `http://127.0.0.1:7701`: open it and you are standing among the bots and their blocks. Walk up to a block and you become a visitor of it, unless it is full: each of the bots' blocks serves two visitors here, so that a full one is easy to find. It signs in to the node on port 7700 of whatever host served the page, or to the one named by `?node=<id>@<ws url>`.

Five home blocks stand around where the page starts and stay where they are, each served by a host of its own (`MV_DEV_HOMES` in `scripts/dev.sh`): the street beside the start, the rave and Mulholland west of it, the penthouse east of it and the rainforest behind the penthouse. The penthouse's host is `mv-host` in Node, and the other four are bots (`MV_DEV_NODE_HOMES` lists the seeds of the homes hosted from Node); it is asked with `node apps/host/bin/mv-host.mjs status dev/blocks/penthouse`, and the script starts it again when it exits or when a file it is made of changes. Walking into one hands the picture over to the block's program, which draws the inside in place of the world. A program runs in a sandbox, the worker of a hidden sandboxed frame behind a gate that checks every message, and the page mirrors its scene and draws it; the page never runs a block's code as its own. The programs are the folders under `dev/blocks`, read from this repository through the dev server.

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

A plain web request to the node's port is answered with a small page naming its id and protocol version (JSON if the request accepts `application/json`). That is also what lets devhub recognise the port and expose it on the tailnet as `https://<machine>.ts.net:7700`, where a WebSocket client connects with `wss://`; the web client is exposed the same way on 7701. Peer links are UDP straight between peers and cannot be forwarded like that, so the bots and the hosts take theirs on this machine's Tailscale address (reachable from the tailnet only), or on `127.0.0.1` if there is none.

Settings such as the number of bots are environment variables listed at the top of `scripts/dev.sh`. The service builds into `target/dev-service`, so it never blocks a cargo command run by hand. `scripts/dev.sh` also runs in the foreground without the service.
