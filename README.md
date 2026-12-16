# metaverse

A peer-to-peer world: light nodes introduce people to each other, and their clients exchange everything else directly. Design decisions are in [docs/decisions.md](docs/decisions.md). The wire protocol is specified by the doc comments in [crates/proto](crates/proto/src/lib.rs) and nowhere else.

What are you here for? Each of these is one short page, written so that your coding agent can do it with you:

- **Host a block**, a place of your own that others can visit: [docs/host.md](docs/host.md)
- **Run a node**, which introduces people to each other: [docs/node.md](docs/node.md)
- **Visit**, to walk around: [docs/visit.md](docs/visit.md)

The rest of this page is for those who work on the project itself.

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
| `crates/content` | A block's content as a state machine with no I/O: the host's side, which serves a manifest and its blobs, and the visitor's, which fetches them and checks every byte. |
| `crates/mesh` | The rule the mesh of a block's outside is held to, the same at a host and at a visitor. |
| `crates/client-web` | `client-core` and `content` compiled to WASM, for the browser and for a block's host. |
| `crates/mesh-web` | `mesh` compiled to WASM, for whoever takes a mesh from a program. |
| `apps/node` | The node server. |
| `apps/bot` | A headless client, alone or as a swarm. A hosting bot claims a block with nothing in it; it serves no folder. |
| `apps/host` | `mv-host`, a block's host for Node: it serves one folder as one block. It runs the engine's host world, with no build step. |
| `apps/web` | The browser client: the page, the author's check page and their tests. What the page runs is in `engine`. |
| `engine` | What the page and a block's host run, as the workspace package `mv-engine` (imported by path): it does the I/O (WebSocket, WebRTC, three.js) around the WASM client. `systems` holds the parts of the world, `sandbox` what runs a block's program behind the wall (`sandbox/hostside` is the wall at a host: a child process with no rights), `outside` what a visitor draws and remembers of a block's outside, `content` the files of blocks a browser keeps for the next visit, `host` the format of a block's folder, `avatar` the shared skeleton, the mesh writer, the base humanoid and the animations; `program.d.ts` is the contract a block's program is written against; `wasm` is the built WASM (not in git), and `prebuilt` a copy of it that is in git, put in its place for those who have no Rust. |
| `world.json` | The world's list of nodes, which every page, host and node of it reads, and the address of its page if it has one. |
| `deploy/` | The public node, the page https://lobby.ws and three home blocks, as one image and one Fly.io app: how it is built and run, and how it is brought up to date (`fly.toml`). |
| `docs/` | The three guides, the design decisions and the relay's measurements. |
| `scripts/` | `build-wasm.sh`, `prebuilt.sh`, and the development world: `dev.sh` and the user service that runs it. |
| `dev/blocks` | Block folders: the starter, which is the one to copy for a new block; the five home blocks of the development world; the plate, a room whose lamp its visitors switch for each other, which is the example of a program that talks with its host half; and the sample, an outside drawn by small functions in files of their own. |
| `blocks/` | The blocks you make and host yourself (not in git). |
| `ref/` | Reference codebases (not in git). Read the matching one before designing a piece. |

The two `-core` crates hold all protocol behaviour and never touch a socket or a clock. The simulator and the real binaries are thin drivers around the same code, which is what lets thousands of clients be tested deterministically in one process.

## Build and test

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
scripts/build-wasm.sh                              # the client and the mesh rule as WASM, for the page and the host, into engine/wasm
scripts/prebuilt.sh --check                        # whether engine/prebuilt still fits the Rust sources; without --check it is made anew, to be committed
(cd apps/web && pnpm install && pnpm exec tsc --noEmit -p . && pnpm exec tsc --noEmit -p ../host/tsconfig.json)   # the page with a browser's types, the host without
node --test engine/core/World.test.mjs 'engine/tests/*.test.mjs' 'engine/transport/*.test.mjs' 'engine/systems/programs/*.test.mjs' 'engine/sandbox/hostside/*.test.mjs'
(cd apps/host && node --test 'tests/*.test.mjs')
node apps/host/tests/load.mjs                      # a host half under sixteen visitors at full rate, then one that floods (a minute)
node --test 'dev/blocks/tests/*.test.mjs'          # the eight block folders, and the rules of two of them
node --test apps/web/tests/web-url.test.mjs        # the browser suites take their page from MV_WEB_URL alone
cargo test -p mv-bot --test node_host -- --ignored # the host judged by the bot's tests
node apps/web/tests/page.mjs                       # the page in a browser, against a node and a host of its own
node apps/web/tests/built.mjs                      # the built page, served as the public one is, with its headers
```

`engine/wasm` comes from `scripts/build-wasm.sh`, or where that was never run from `engine/prebuilt`, which `mv-host` and the page's dev server copy there as they start. A change under `crates/`, or to `Cargo.lock`, `Cargo.toml` or `rust-toolchain.toml`, calls for `scripts/prebuilt.sh` before it is pushed, or those without Rust get the old client. The WASM build needs `rustup target add wasm32-unknown-unknown` and `cargo install wasm-bindgen-cli --version 0.2.130 --locked`. The host needs Node 26, which runs its TypeScript as it is. The tests in Node start a node and bots of their own on loopback and need them built (`cargo build -p mv-node -p mv-bot`; `MV_NODE` and `MV_BOT`, or `CARGO_TARGET_DIR`, say where): a test that needs the node fails where there is none, and is skipped only with `MV_NO_NODE=1`; `apps/web/tests/page.mjs` lists what it needs at its top, and so do `apps/web/tests/programs.mjs` (what the page makes of a program, with no node and no host), `apps/web/tests/channel.mjs` (a copy behind the real wall and a host half in its real child process, joined by the engine's two worlds in one page) and the wall's tests in `apps/web/tests/runtime`. Those suites, `page.mjs` and `built.mjs` apart, start no server: they want a dev server of this very tree named in `MV_WEB_URL` (`cd apps/web && MV_DEV_WEB_PORT=<port> pnpm exec vite`, then `MV_WEB_URL=http://127.0.0.1:<port>/`), have no default, and refuse a server that serves another tree, the dev world's among them.

## Hosting a block

[docs/host.md](docs/host.md) is the way through it, step by step. This is what the host does. It needs Node and no Rust.

A block is a folder: `block.json` and the JavaScript files of one program.

```json
{ "size": [6, 3, 6], "main": "main.js", "files": ["main.js", "parts/lamp.js"] }
```

`size` is the block's box in whole metres along x, y (up) and z, at most 60 x 64 x 60, and is needed. `main` is `main.js` if left out; `files` is the main file alone if left out. Only `block.json` and the files it names are read, and a link is never followed. The main file may export `outside(mesh, block)`, which draws what the block looks like from the street as one mesh, and `init`, `enter`, `frame` and `leave` for the inside. `mv-host --api` prints everything a program may do (`engine/program.d.ts`). `dev/blocks/starter` is the folder to copy: a small garden, inside and out, that fits itself to its size. `dev/blocks/plate` is the example of an inside whose visitors change something for each other.

Check the folder, then serve it:

```bash
mkdir -p blocks && cp -r dev/blocks/starter blocks/my-block
node apps/host/bin/mv-host.mjs validate blocks/my-block
node apps/host/bin/mv-host.mjs run blocks/my-block --rtc-bind auto
```

`validate` exits with 0 if the folder would be served, 1 if its program fails or its outside is refused, 2 if the folder cannot be read (each line names its file), and 4 if the check could not be made on this machine.

- **Which world it is in.** The nodes come from `world.json`, from the file `--world` names, or from `--node <id>@<ws url>`, once for each node. Every page, host and node of a world must have the same list.
- **Where the block is.** The host finds its own place: the free ground nearest to the start of the world, with 8 m round the start left clear, or nearest to the point `--near <x,z>` names. It remembers the place beside its key (`host.key.place.json`) and goes back to it when it is started again. If another block stands there by then, or takes the ground of a host that lost its node, it moves to the nearest free ground and says so. The event `block-placed` and `mv-host status` say where the block stands, which side of it faces the start (the door goes there, since a block is not turned) and where to stand to look at it. `--corner <x,z>` takes one place and no other: it is the corner of the box with the lowest x and z, and the box must lie 2 m inside one 64 m cell. The host stands in its block as a figure, in the middle of its box unless `--at <x,z>`, which goes with `--corner`, says otherwise.
- **Who it is.** The first run makes the key file `~/.config/metaverse/host.key` (or the one `--key` names), which only its user may read. It holds the identity's root seed and a device seed, so the host is the same identity and the same device every time, and a host that is started again takes its block over at once. `mv-host key` prints the identity and the device key, never a seed. One key has one block: a second host with the same key file, also one for another folder, takes the place of the first, which exits with status 3.
- **Where it listens.** Direct links and STUN share one UDP socket on the interface address named by `--rtc-bind`; `auto` is the one that leads to the first node. The default `127.0.0.1` permits direct links on this machine only. The host connects out to nodes over WebSockets and opens no TCP listener. When direct checks fail, an introducing node forwards encrypted traffic. Use `--hide-ip` to skip direct checks and keep the host address from visitors. A visitor does the same with `?hideip` in the page's address. See [node setup, privacy and relay costs](docs/relay.md).
- **What it serves.** Edit the files while it runs: the host reads the folder again, runs the program's `outside` and serves the new version only if it passes. An edit that fails changes nothing: the last version that passed stays served, and `mv-host status blocks/my-block` says what is wrong. The check is built in and cannot be skipped, and it runs `outside` alone: `apps/web/scripts/look.mjs <folder> --serve` takes pictures of the inside in a headless browser. To change the block's size, stop the host and start it again: it takes the free ground nearest to where the block stood.
- **The host half.** A program with an inside (an `init`) runs at every visitor, and once more at the host for as long as its version is served: the host half, in which `world.isHost` is true. It draws nothing and has no canvas. It is what the visitors' copies send their events to, it keeps the small shared state every copy reads (`app.state`), and it is told who stands inside the box. A program is one text for both ends, so its `init` and `frame` begin with `if (world.isHost) ...`; an `init` that makes a canvas at the host fails there, and the block is served with no host half. The host half is started again, with an empty state, when the folder changes, on `mv-host reload`, and after it failed or was ended (after 1 s, then 5 s, 30 s, and every 5 minutes from then on). `mv-host status` says how it stands in its `program` line (`running, epoch 3, 2 welcomed, 1 inside`, or `waiting, starts again in 5 s` with why it last ended), and `mv-host logs` shows what it logged as `program-log` events, with `program-started` and `program-ended` around them. **To switch it off**, start the host with `--no-host-half`: the block is served and its outside checked as ever, the program runs at its visitors alone, and their copies are never welcomed (`program    off: this host runs no host half`). That is the setting for a program written before there was a host half, whose `init` draws without asking where it runs.
- **Asking it.** `mv-host status <folder>`, `mv-host logs <folder>` and `mv-host reload <folder>` ask the host that runs for that folder, over a socket only its user can reach. `status` says of each node whether the host is signed in there, and if not, how it stands (connecting, no answer to the sign-in yet, trying again in a moment, place taken by another host) and why it was last lost. `reload` reads the folder now and exits with 0 if it is in force, 1 if not, 3 if no host runs. `mv-host --help` lists everything.
- **Stopping it.** Ctrl-C or a terminate signal: it gives its block up, says goodbye and exits with 0. A host that broke says so as its last event and exits with 4.
- **Linux only.** A host runs a program as a stranger's code, once for the check of its `outside` and then as its host half: in a child process that may read no file, open no connection and start no program, and whose memory the host watches through `/proc`. Where there is no `/proc` (macOS, Windows) no program is run at all, so no folder passes its check and the host serves nothing; `mv-host validate` exits with 4 there. That child process is a seat belt and not a proof: Node's permission model is not made to hold hostile code, so serve a folder whose code you would also run yourself (decision 54).

What a visitor does with a block: its browser fetches the program's files from the host, runs `outside` in a sandbox and draws the mesh, and remembers the mesh for that version of the program, so that it need not run the same version for its outside again. It keeps the files too, for that block's owner alone, and the next time asks the host for nothing but what has changed (decision 79). What it remembers stays in that browser, for 30 days after it was last used; `?forget` in the page's address empties it. Nobody gets into the box before the program's inside is ready: until then its wall stops them, and the page says that the block is loading, or why it is closed (decision 69). Stepping in then hands the picture over to the program's inside.

## The development world

A user service keeps one node, the six home blocks' hosts, twelve bots (five of them hosting an empty block, which they pack up and place again somewhere else every minute or two) and the web client's dev server running on this machine. A few seconds after any Rust source file changes it rebuilds everything, restarts the node, the bots and the hosts, and the open page reloads with the new WASM; a change to the page's own files reloads it at once. A build that fails leaves the previous build running.

The web client is at `http://127.0.0.1:7701`: open it and you are standing among the bots and their blocks. Walk up to a block and you become a visitor of it, unless it is full: each of the bots' blocks serves two visitors here, so that a full one is easy to find. Its wall stops you until its inside has loaded. Space jumps, F flies, V or the wheel moves the camera; [docs/visit.md](docs/visit.md) has all the keys. The page signs in to the node on port 7700 of whatever host served the page, whatever `world.json` says, or to the one named by `?node=<id>@<ws url>`. `?at=<x>,<z>` in the address starts you somewhere else than 0, 0.

Six home blocks stand around where the page starts and stay where they are, each served by an `mv-host` of its own (`MV_DEV_HOMES` in `scripts/dev.sh`): the street beside the start, the rave and Mulholland west of it, the penthouse east of it, the rainforest behind the penthouse, and the plate six metres south of where the page starts, across from the street and open towards it. Every host runs its program's host half. The plate and Mulholland are the two whose host half does something. In the plate (`dev/blocks/plate`) walk onto the plate in the floor, and the lamp goes on or off for everybody inside, counted and remembered by the host; the sign on the lamp's post says how often it was switched and by whom, and a small light hangs over everybody else in the room. In Mulholland everybody inside is a capybara to everybody else, and its host half keeps who sits and who lies and passes their purrs on. The four others share nothing between their visitors, so at the host their `init` and `frame` return at once. Each host serves its folder under `dev/blocks` and reads it again when a file of it changes; it is asked with, for example, `node apps/host/bin/mv-host.mjs status dev/blocks/penthouse`, and the script starts it again when it exits or when a file it is made of changes (`apps/host` and `engine`). What a home looks like from the street is its program's `outside`, which the page fetches from the host, runs and draws when it comes near. Walking into one hands the picture over to the block's program, which draws the inside in place of the world. A program runs in a sandbox, the worker of a hidden sandboxed frame behind a gate that checks every message, and the page mirrors its scene and draws it; the page never runs a block's code as its own, and it takes a block's program from the block's host and from nowhere else. `?safemode` in the page's address runs nobody's program and shows every block as its plain box.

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

A plain web request to the node's port is answered with a small page naming its id and protocol version (JSON if the request accepts `application/json`). That is also what lets devhub recognise the port and expose it on the tailnet as `https://<machine>.ts.net:7700`, where a WebSocket client connects with `wss://`; the web client is exposed the same way on 7701. Direct peer links use UDP and need a separate route, so the bots and the hosts take theirs on this machine's Tailscale address (reachable from the tailnet only), or on `127.0.0.1` if there is none.

Settings such as the number of bots are environment variables listed at the top of `scripts/dev.sh`. The service builds into `target/dev-service`, so it never blocks a cargo command run by hand. `scripts/dev.sh` also runs in the foreground without the service.
