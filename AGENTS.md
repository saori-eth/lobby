# First: what is the person here for?

Whoever cloned this repository and asks you for help wants one of four things. If they did not say which, ask them. Then read that one file and begin:

- **Host a block**, a place of their own that others can visit: [docs/host.md](docs/host.md)
- **Run a node**, which introduces people to each other: [docs/node.md](docs/node.md)
- **Visit**, to walk around: [docs/visit.md](docs/visit.md)
- **Work on the project itself**: the rest of this file. It is for nobody else.

# Working on metaverse

Read [docs/decisions.md](docs/decisions.md) first. Append decisions as the owner settles them. Distinguish agreed choices, proposals and measurements. See [README.md](README.md) for the workspace map, toolchain and test commands.

The MVP is a link someone can open to walk around with other people and visit blocks those people author with their own tools and serve from home. Keep volunteer nodes affordable and home upload small.

## Project conventions

- Look for a matching implementation in the local, ignored `ref/` directory when available. Prefer proven patterns and explain departures. Keep reference project names out of code, comments, logs and identifiers.
- Use **block** for a claimed box of ground. Older notes call it a bubble. Block content is one program that generates models in code. A visual reference sets the quality bar and need not dictate the method.
- The wire specification lives in `crates/proto` doc comments. Append message variants, preserve their order and bump the protocol version with wire changes. Exercise compatibility and size limits.
- Keep protocol behavior in the Rust client and node cores. Drivers own sockets and pass in time. Exercise the same logic in the simulator and the real drivers. The browser and Node host share the TypeScript engine and WASM client. Build bindings with `scripts/build-wasm.sh`.
- Prefer direct WebRTC with node STUN and encrypted fallback over an introducing node's WebSocket. Preserve the host's single UDP socket bound to a named address and its outbound node connection.
- `mv-host` serves folders. The bot simulates peers. Visitors run block code in the sandbox, including the outside. The host runs program logic in a separate restricted process. Give programs visit-local numbers and keep keys, names and network addresses outside the boundary. The author contract is `engine/program.d.ts`.
- Cross-visit recognition and social sign-in are undecided. Leave distant block previews for a separate decision.

## Collaboration and tests

- Other agents may work concurrently. Check branch, recent commits, status and diff before committing. Stage only your own paths and preserve unrelated changes. For parallel work, keep phases short and give each file one writer.
- The development world rebuilds from the main checkout. Keep tests independent of `metaverse-dev` and ports 7700 and 7701. Use loopback and separate ports. Local HTTP services can be automatically proxied to the tailnet. Browser suites need `MV_WEB_URL` for the checkout being tested.
- Run focused tests first. Check formatting, Clippy and the relevant native and WASM builds. Report what ran and separate simulated or loopback results from real network tests.
