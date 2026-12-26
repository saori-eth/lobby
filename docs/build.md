# Build a block for Lobby

You are a coding agent. The person you work for has a block, or wants one: a box of ground in a shared world at https://lobby.ws that people walk past and into. What is in it is one program, which you write. Talk to them in plain words and write the files yourself.

This is the one guide to building a block, wherever it is hosted. `mv-host`, which serves the block's folder, keeps it there as `AGENTS.md`, beside the contract, `program.d.ts`; in a clone of the repository they are `docs/build.md` and `packages/engine/program.d.ts`. The contract says what a program may do, with every call and every limit: this guide says how to go about it.

## Block API index

**Before planning a block or feature, scan the whole table.** Pick the capabilities that fit the brief. Search `program.d.ts` for each relevant `api/...` tag and read the section or declarations there. For exact signatures, search for `export const wallet` or `export function panel`, for example.

| What you can build | Exports from `mv` | Find in `program.d.ts` |
| --- | --- | --- |
| Folder, block.json (also `sleeps`: no copy at the host while nobody is there), imports, coordinates and lifecycle | — | `api/start` |
| Exterior mesh seen from the street, painted walls, open rooms, moving parts | — | `api/outside` |
| 3D scenes, lights, textures and materials with Three.js | `scene`, `flush` | `api/scene` |
| Read files listed in block.json | `asset` | `api/files` |
| World settings, players, tracked hands and movement | `world` | `api/world` |
| Spawn points, walls, doors and exits | — | `api/doors` |
| Custom cameras, controls and input | `control` | `api/controls` |
| Collisions, rigid bodies, joints, triggers and raycasts | `physics` | `api/physics` |
| In-world and screen UI, text and buttons | `panel` | `api/panels` |
| Proximity actions (prompts currently hidden) | `action` | `api/actions` |
| Procedural sound and playback | `audio` | `api/audio` |
| Shaders with three/tsl | — | `api/shaders` |
| Windows inside that show the street outside | — | `api/windows` |
| GPU compute steps and buffers | — | `api/compute` |
| GPU particles | `emitter` | `api/particles` |
| Multiplayer events, host logic and shared state | `app` | `api/multiplayer` |
| Synchronized objects, player state and event history for this run | `thing`, `person`, `history` | `api/shared` |
| Save data on the host | `store` | `api/storage` |
| External HTTPS APIs through mv-host | `fetch` | `api/http` |
| Injected wallets, EIP-712 signatures, EVM contracts, payments, Hyperliquid perps and builder fees | `wallet`, `evm`, `payments`, `hyperliquid` | `api/wallets` |
| Sandbox restrictions and resource limits | — | `api/limits` |
| Diagnose failures | — | `api/errors` |
| Complete example with animation and sound | — | `api/example` |

## Where you are

**No host yet.** For a first block, or one whose folder has no host, go to [Host it with mv-host](#host-it-with-mv-host) and come back. The person picks the place at https://lobby.ws: they walk to where it should stand and press `Tab`, then **Block** and **Pick a place**, and draw the box on the ground with the mouse button held. The wheel makes it higher or lower, and `Enter` takes it. **Get the key and the message** then gives them a key file and a message for you, with the place and the size. The page hosts nothing itself: without a running host nobody sees the block.

**`mv-host` serves the folder** from a clone of the repository on Linux, macOS or Windows. Run the commands here from the top of the clone. Edit the files in the block's folder and leave the host alone: a second or two after each save it checks the folder and serves the new version, and if the check fails the last good version stays, and its `status` says what is wrong under `folder errors`. The host writes `AGENTS.md`, `CLAUDE.md` and `program.d.ts` into the folder as it starts, from its own clone: keep your own notes in `NOTES.md`. For pictures, run the following on a development machine with the web dependencies installed (`pnpm install --frozen-lockfile --filter 'mv-web...'`). A production host can skip this step.

```bash
node apps/web/scripts/look.mjs blocks/garden
```

It takes nine pictures and puts them on one sheet: the four sides from the street, the block from above, and the inside from each of the four walls at a visitor's eye. Open the sheet first, then each picture that needs a closer look. It also prints why an outside or an inside failed, how long the inside took to get ready, what the program logged, and the frame times.

- `--eye 0,1.6,5,0,0` is a place of your own choice, also outside the box: x, y, z in the box, degrees to the left, degrees up. North is -z, east is +x.
- `--settle 4` draws for 4 seconds more before each picture, for what `frame` starts moving (spray, particles, physics), which has barely begun after the half second a picture otherwise waits.
- `--walk 1.4` walks the eye ahead and back at a person's pace before each picture inside: the eye otherwise stands still, and what the block does when somebody walks never shows.
- If it says that there is no browser, it prints the command that fetches one. Ask the person first: it is some 200 MB.

## Begin

1. **Read the contract in parts.** For a new block start with `api/start`, `api/outside` and `api/scene`. Read the collision rules at the start of `api/physics` even for a static scene. Use the [Block API index](#block-api-index) for the rest.
2. **Read `main.js`.** A new block is the starter: an empty room with a grid of light on every side, which fits itself to every size. It is there to be replaced: `CHANGE` marks where to build. Nothing of it needs to stay but the two halves, `outside` and `init` with `frame`. `room.js` makes its surfaces and `light.js` works out its light as it opens: what bounces from wall to wall, which is why it looks lit and not drawn. Keep them for a room of your own, or take what is useful from them.
3. **Ask the person what they want,** if they have not said so, and agree on a reference: a picture, or a sentence that says what somebody sees and how it feels. Then build in small steps, and have them look.

## What to know

- **Everything is modelled in code.** There are no model, picture or sound files: shapes are drawn by calls, textures are painted on a canvas, sound is computed.
- **Two views of one place:** `outside`, from the street, and `init` with `frame`, the inside. Keep them alike. The outside is not a placeholder: it is all that most people ever see. The street lights it at night: `emissive` shapes and lit windows shine on the ground, on the walls beside them and on the neighbours, so draw the sign or the lamp and leave out the glow.
- **What is drawn is solid.** People stand on what the inside draws and are stopped by it, and the camera stays in front of it. They climb steps of up to 55 cm without jumping, so stairs of 15 to 25 cm lead them up to a deck, a gallery or a second floor; they ride what moves under them, a lift, a boat, a turning floor. Mark what they are to walk through with `userData.passable = true`: long grass, leaves, water, a shaft of light, a curtain, a door that slides away. Keep what is solid simple where it costs: under a floor of carved stones, one flat box that says `userData.solid = true`, and the stones passable. What is drawn past the box stops nobody: the block is its box. The contract's PHYSICS has it all.
- **Open or enclosed.** Visitors can enter from any side at ground level, even with flight on. Moving toward a side within its one-metre glow starts automatic entry. Keep the way in clear for open blocks. No exterior door is required. By default they can also walk back out and fly through the roof. For an enclosed room, put `world.set({ walls: 'solid', spawn: [0, 0.1, 0], yaw: 0 })` in `init`. Choose a clear spot just above the floor. The walls and roof hold visitors inside. Call `world.leave()` at an exit to return them to the street where they came in. The tablet's **Leave block** works too. See ENTRY AND EXIT for details and compatibility with existing blocks.
- **Things that move by themselves** (crates that fall, a ball that bounces, a door on a hinge, a rope) are a PhysX world of the program's own: `await physics.start()` in `init`, bodies and joints, and `physics.step(f.delta)` in `frame`. It has no player in it and decides nothing for you: a program that wants its visitor to push things adds a capsule that follows them, and `world.push` throws them. Who moves what everybody must see alike is the program's choice, with shared things.
- **Text, boards and buttons are panels:** `panel('ui', ...)` lays out boxes and text with CSS's names and values, standing in the room or fixed on the screen, and calls `onPointerDown` when they are pressed. Panels are never solid. Keep the same visible `ui` and replace its children to keep the cursor active as a menu changes. The contract's PANELS has it all.
- **`block.json`** names every file in `files`, and gives the `size` as x, **height**, z in whole metres. Restart `mv-host` to apply a new size. Check the location again because the block may move to fit.
- **`api`** in `block.json` is the version of the contract the block is written for. A new block has the newest: leave it as it is.
- **`"sleeps": true`** in `block.json` has the host stop its copy of the program five minutes after the last visitor went, and start it when the next one is at the door. The starter has it, since the copy takes some 40 MB of the host's memory day and night otherwise. Only what is in `store` is there again afterwards: take the line out if something is to go on while nobody is there, or if `app.state` has to last.
- **A block is never turned.** In the starter, `FRONT` marks the side most people come from. Set it to the side the person's message names, or the one `status` says faces the start of the world, and use it to orient features like a sign. Visitors can enter from any side.
- **Keep `init` to a second or so.** The walls stay closed until it has returned and everything is drawn, and an inside that fails lets nobody in.
- **The program also runs at the host, where nothing is drawn** (the host half). Begin `init` and `frame` with `if (world.isHost) return;` unless it is to keep or move something for everybody.
- **What must last goes in `store`** (the contract's `store`), which only the host half has. It is kept on the host's machine as that host keeps it, and a host that keeps it in memory loses it at each restart, so a block has to come up whole with an empty store.
- **Browser wallets are optional.** Only offer a connection inside a block that uses one. Keep the block usable without an extension. See [Optional EVM wallets](#optional-evm-wallets) and WALLETS in `program.d.ts`.
- **`fetch` can fail.** A site is down, or answers too late: catch the error and do without.
- **The middle is taken:** whoever is near enough to visit sees the host itself as a figure that stands in the middle of the block. Put something there that can have one in it.

## Optional EVM wallets

A visitor chooses an injected browser wallet inside the block. Give connecting, switching networks, signing and spending separate button presses. On older pages, check `mv.wallet` before showing those buttons. Previews and the host have no wallet. Test on a visit with a test account.

To show a native balance without spending, bind this handler to a visitor's panel button. Pass its text node as `label`. The first press connects and any later press refreshes the balance on the selected chain.

```js
import mv from 'mv'

async function showBalance(label) {
  try {
    if (!mv.wallet.connected) await mv.wallet.connect()
    const chainId = mv.wallet.chainId
    const units = await mv.payments.balance(chainId)
    label.value = 'Chain ' + chainId + ' · ' + units + ' base units'
  } catch (error) {
    label.value = error.message
  }
}
```

For a specific deployment, pair its contract address with its numeric chain ID. If the selected chain differs, offer a button that calls `await mv.wallet.switchChain(8453)` for Base, for example. The wallet supplies the RPC. If it lacks the chain, have the visitor add it in the wallet and reconnect. Clear old balances, prices and transaction prompts on `mv.wallet.on('change', ...)`.

Use `mv.evm.read` with ABI-encoded data for a quote. Show the chain, recipient and exact price before `mv.payments.pay` or `mv.evm.sendTransaction`. Check the relevant balance and allow for gas. Keep the returned hash with its chain ID and check `mv.evm.receipt(hash, chainId)`. A host granting rewards must independently verify settlement and prevent duplicate claims.

### Optional EIP-712 signatures

Check `mv.wallet?.signTypedData` for older pages. After connecting, show what signing authorizes and who will receive the signature. Give each signature its own button and handle cancellation. For example, to sign a challenge on Polygon from that button:

```js
const signature = await mv.wallet.signTypedData({
  domain: { name: 'Ticket desk', version: '1', chainId: 137 },
  types: { CheckIn: [
    { name: 'block', type: 'string' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'expires', type: 'uint256' }
  ] },
  primaryType: 'CheckIn',
  message: { block, nonce, expires }
})
```

Use the intended chain and domain. Lobby fills in `EIP712Domain` and checks the returned signature against the connected account. See WALLETS and `WalletTypedData` for supported values and limits. Have the verifier issue and consume a fresh nonce, check the expiry, block, domain and signer, and reject replayed challenges.

A signature can authorize access or spending after the visitor leaves. Only send it to the verifier the visitor agreed to. Keep it out of logs, shared state and storage. The host's `--secrets` file supplies host-owned values to HTTPS requests. It cannot hold a visitor's signing session or calculate a request signature.

### Optional Hyperliquid mainnet access

Use `import mv from 'mv'` and check `mv.hyperliquid` on older pages. Keep paper trading clearly labelled. After connecting a wallet, offer a separate button for `mv.hyperliquid.connect()` to share default and Trade.xyz perpetual accounts for this visit. Request `connect({ trading: true })` only when the visitor explicitly enables real trading. Each order, cancellation, leverage change and isolated margin addition needs its own press and Lobby review. See WALLETS and `PerpOrder` in the contract.

**Optional builder fees.** Check for `mv.hyperliquid?.approveBuilderFee` before offering fees on older pages. After the visitor enables trading, show the full builder address and the extra percentage of each fill, including attached exits. For example, `const builder = { address, feeTenthsBps: 10 }` requests 0.01%. Use a nonzero EVM address and a whole number from 1 to 100 (0.001% to 0.1%).

Use a separate button for `await mv.hyperliquid.approveBuilderFee(builder)`. The visitor’s main wallet sets a new maximum for this builder across apps. It persists after leaving and can be revoked on Hyperliquid. Approval places no order. On a separate press, include `builder` in `mv.hyperliquid.order({ ...order, builder })` to request the fee on that order. Omit it for orders without a builder fee. If approval or the order fails, show the result and let the visitor decide what to do next.

The engine keeps an agent in a dedicated worker in tab memory for up to one hour. A new approval replaces the same named agent in other tabs. Leaving or disconnecting ends the grant. Reconnecting needs another grant and may reuse a still registered worker. Exchange orders, positions and approvals can remain active. Manage these directly on Hyperliquid as needed. Never solicit keys, store signatures, or send account information to the host or other visitors.

Use exact symbols such as `BTC` and `xyz:TSLA` from `markets()` for every operation. Positions and open orders include both venues. Read `account(coin)` at most once per second. Show `usdc.total` once for `unifiedAccount` and `portfolioMargin`. For separate balances, show spot USDC alongside default perp equity and `xyz.equity`. Never sum the venues. For sizing use the matching `active.coin`, current mode and leverage, `active.availableToTrade` (margin) and `active.maxTradeSzs` (base size), both in buy then sell order. Refresh after changing markets or settings. Missing fields on older pages and null responses mean unavailable. Never infer trading capacity from withdrawable funds or total USDC.

Visitors can raise or lower the default limits using positive whole numbers or choose **Unlimited** independently for each Lobby limit. When trading is enabled, check each of `limits.order`, `limits.exposure` and `limits.leverage` for the string `'unlimited'` before using it as a number. Only the visitor can change these settings in Lobby. An unlimited field removes that local check for this visit. Market rules and individual confirmations still apply.

Lobby checks any enabled order and leverage limits per request and estimated gross exposure across default and Trade.xyz perps. These checks do not limit losses or activity elsewhere. Allow for partial fills and rejected protection orders. Show each leg’s status, refresh the account and never automatically resubmit after a timeout. Trading requires an eligible user, an injected wallet and a secure browser with Web Locks.

## Look, find what is wrong, fix it, look again

The first version is never good. What makes a block good is looking at it again and again: the check only says that it may be served. Go round some 10 times:

1. **Look** at the pictures `look.mjs` takes.
2. **Write down the worst three things wrong,** against the reference and as a stranger would: too dark, too empty, flat, out of scale, floating, sunk into something, cut off by the box, a side that is a bare wall, something solid in the way, something that should be stood on and is passable.
3. **Fix those three,** the largest first, and go round again. Stop when a round finds nothing worth fixing.

Look at all four sides, and from all four walls: people walk round it and can come in through any of them. Ask the person too: the pictures show no visitors, and nothing of what people do together. Two tabs of the page are two people.

## The limits that matter first

The contract's LIMITS says all of them. Those that shape a block from the start:

- **The outside:** one mesh of at most 4,096 shapes, 131,072 vertices and 65,536 triangles, done in 500 ms at the host. Bricks, frames, signs and other flat detail are painted on the walls with `mesh.sheet` and need no shapes (PAINTED WALLS in the contract). A tower of lit rooms that one looks into is one box with the finish `'rooms'` (OPEN ROOMS). Wheels, cranes, lifts, turning signs and running lights move by themselves, for all at the same moment, with `mesh.motion` and `mesh.moving` (WHAT MOVES). They too must stay in the box on all of their way.
- **Exterior size** must fit in 16,384 compressed bytes, painted walls included, so nodes can send full detail before a visit. That is about 1,500 shapes that all differ, or 4,096 that repeat as storeys do. The host refuses an oversized upload. If an edit fails, the last working version stays live. Save as often as you like: after 20 changes in a short time, people on the street see the newest at most a minute later. Check the size with `mv-host validate` or `mv-host status`. To reduce it, try fewer shapes or reuse dimensions and colours. Measure again after each edit.
- **The inside** may draw as many objects, triangles, instances and materials as you like, within 1 GiB of geometry, textures and sound. What bounds it is the visitor's machine: a heavy inside takes longer to open and draws fewer pictures a second. Make many of one thing an instanced mesh, and try it on a phone or an ordinary laptop as well as on yours. There are 32 lights, of which 2 cast shadows, and textures go up to 4,096 on a side. What would pass a limit is left out and reported, and the rest is drawn.
- **What is solid:** 4,096 solid objects, each instance counted, and 300,000 of their triangles. Beyond, what comes later is drawn and passable. Grass, leaves and small clutter are passable anyway.
- **The files:** 1,024, all named in `block.json`'s `files`, 64 MiB together and 16 MiB each. Visitors download them at the door and hold them in memory, phones too, so smaller is better: 13 MB took under 3 seconds from a rented server an ocean away, and about 70 over WebRTC, which is how a home computer sends them.

**On the GPU**, which the table bounds and does not explain:

- **Phones are several times slower.** A phone takes 6 to 8 times as long as a desktop for each pixel of a WGSL surface: one at the cap of its cost that fills the screen takes some 150 ms a picture there. Keep heavy surfaces to small parts of the view. Compute at its full `computeWork` costs about a millisecond even on a phone.
- **WGSL has a work budget.** An ordinary call gets 1,024 units. Surface functions with texture inputs can use `textureLoad` or `textureSampleLevel` with a texture passed from TSL via `texture(map)`. These calls share 8,192 units per material. Reading `hit.rgb` for color and `hit.w` for depth from the same WGSL call counts once. Compute derivatives outside WGSL. Fixed loops cost their turns and other loops cost the full call allowance. If a call exhausts its runtime budget, loops break and functions return zeros.
- **Compute steps** run on each visitor's page alone: their buffers are neither shared between visitors nor seen by the host. A step reads a buffer it writes only at its own element; to read neighbours, write a second buffer and read it in a later step. `Loop` takes plain numbers, at most 1,024 turns, and has no `Break`. `.x.assign()` works on a buffer's element, not on a `.toVar()`. `deltaTime` is 0 in the first picture and at most 0.25.
- **Emitters** give out their slots in a ring and take back the oldest, alive or not: make `capacity` at least the particles started in a second times the seconds each lives, and have the step that moves them leave the dead alone. Each keeps `births` times (its spawn's cost + 16) of every picture's `computeWork` even when it starts nothing, so set `births` to the most it really starts in a picture. At most 8 emitters and 64 emits of one in a picture; an emit that waits more than 250 ms is dropped, and `emit` says true even for an emitter that was refused, so read the warnings.
- **A surface of quads** (streaks, sparks): take a quad's corner from `uv()`. `positionLocal` read through a `varying` is already the moved position.
- **A block that takes the GPU down twice in 10 minutes is closed for 10 minutes.** A bug in WGSL or compute gets one warning.
- **Physics** is the CPU's: some hundred moving bodies take a millisecond or two a step. Bodies that lie still sleep and cost almost nothing.
- **When the eye jumps** (a look's views, a teleport), `f.me.velocity` is huge for one frame: logic that follows the visitor's walk, such as footsteps, should ignore speeds over about 10 m/s.
- **A hidden tab goes on.** A visitor who looks at another tab stays in the block: their copy's `frame` runs 20 times a second and nothing is drawn. They stand still, fall, are carried and pushed as before, and keep the things they hold.
- **Frames:** keep the worst under about 16 ms on a desktop, since phones are several times slower.

## Recipes

What is often wanted, how it is done, and where the contract says more.

| To make | How | In the contract |
|---|---|---|
| A room that looks lit, not drawn | the starter's `light.js` works out what bounces from wall to wall, onto the surfaces `room.js` makes | THE INSIDE |
| Light, sky, textures and sound | textures painted on a canvas, sound computed | THE INSIDE |
| Stairs, a lift, a belt, crates, a ball, a door on a hinge, a rope, a pad that throws people | steps of 15 to 25 cm, what moves under people, `userData.belt`, bodies and joints, `world.push` | PHYSICS |
| An enclosed room with a lift out | `world.set({ walls: 'solid', spawn: [0, 0.1, 0] })`, and `world.leave()` in the lift | ENTRY AND EXIT |
| A burst of particles on an event (a spark, a footstep) | an emitter started from `frame`, a step that moves them, glowing streaks cornered from `uv()` | COMPUTE STEPS, EMITTERS |
| A steady flow, such as a fountain | no emitter: a step moves every drop, and one that falls below the floor starts again at a place made from its index (a hash) | COMPUTE STEPS |
| A depth or colour prepass | assign userData.renderPass on the meshes, read passDepth or passColor in a later surface | the node table |
| A surface written in WGSL | use texture(map) for texture_2d<f32>, texture_2d_array<f32> and sampler inputs. DataArrayTexture holds up to 256 packed layers, explicit LOD reads cost 16 each. Mesh depthNode takes projected z/w | the node table, `wgslFn` |
| Many lights in one surface | a `uniformArray` of their places and colours | the node table |
| Something everybody inside shares, such as a switch | the host half keeps it, and every copy reads it | THE OTHER END OF THE BLOCK |
| A body the visitor steers and the others see | the copy holds its visitor and shares the body as a thing | HOLDING THE VISITOR, SHARED THINGS |
| Things everybody kicks around and sees alike | the host half moves them, or whoever touches one does | PHYSICS (WHO MOVES WHAT), SHARED THINGS |

## Host it with mv-host

Run `mv-host` on the owner’s computer or on a Linux VPS. Use the top of a dedicated Git checkout for the commands below. Mac and Windows hosting is experimental. A desktop host goes offline when the computer sleeps, the user signs out or the process stops.

**Tell the owner before starting.** Visitors connect directly to `mv-host`. Both sides can learn each other's IP address, even before a visitor enters. Hosting at home can expose the home's public address. On a machine with a public address, such as a rented server, visitors connect over HTTPS, which works on nearly every network and loads fastest. For that the host gets itself a certificate from Let's Encrypt (step 6), which accepts [their terms](https://letsencrypt.org/repository/) and puts the server's address in the public list of certificates. `--files off` leaves that out. At home behind a router visitors connect over WebRTC, which needs UDP: whoever is on a VPN or a network that blocks it sees the exterior and cannot enter. No node passes a block's traffic on for them.

### Get ready

1. **Platform.** Use Linux, or 64-bit macOS or Windows (x64 or ARM64). On Windows keep the checkout, key, store and temporary files on local NTFS storage under your own account. Leave Windows PowerShell available for file permission checks. Use PowerShell for the commands below. On Linux a login session normally sets `XDG_RUNTIME_DIR`. If it is missing, supply a private absolute directory or give the same `--control <path>` on every command.
2. **Node 26.** Install the latest 26.x from [nodejs.org](https://nodejs.org/en/download) and check `node --version`. The Mac and Windows memory monitor uses Node’s experimental FFI support in a trusted worker. A host that cannot measure memory refuses to run block code.
3. **Git and pnpm.** Use an ordinary account and a dedicated checkout on the host. Install Git and, if needed, `npm install -g pnpm@12.16.1`. For a fresh install use a new directory. If you already installed from the [Lobby skill](https://lobby.ws/agent/SKILL.md), continue at step 4 from the top of that checkout. For an existing installation see [Update a host](#update-a-host).

   ```bash
   git clone --depth 1 --branch stable https://github.com/saori-eth/lobby.git lobby
   cd lobby
   pnpm install --frozen-lockfile --prod --filter 'mv-host...'
   ```

   This installs the host and its engine. The checkout includes the compiled WASM. Keep block files in `blocks/`, which Git ignores. Give any custom world file its own path outside the checkout.
4. **The world.** `world.json` names the world at https://lobby.ws, and there is nothing to do. For another world, add `--world <its world.json>` wherever the host is started. Standalone hosting needs nodes and visitors that speak node protocol 3 or later.
5. **UDP**, for visitors who connect over WebRTC. The host binds one socket on the interface it uses to reach a node and asks a node for its public address. To use a fixed port, add e.g. `--rtc-bind 192.168.1.20:47700` to each `run` command, using the host's actual interface address. Allow that UDP port through the firewall and forward the same port on the router if needed. With a fixed public IP that reaches this port, add `--rtc-public <public-IP>`. Give each host its own port.
6. **HTTPS**, for everything else. Over HTTPS a visitor connects from behind VPNs and networks that block UDP, and one far away loads a large block many times faster: 13 MB took under 3 seconds instead of about 70 from a rented server to a visitor an ocean away. On a machine with a public IPv4 address the host does this by itself, with no domain and no flag. It needs TCP port 443, open from outside: see [On a rented server](#keep-it-running). At home behind a router there is nothing to do, and visitors connect over WebRTC. The `https` line of `mv-host.mjs status` says which it is and, if something is in the way, what to do.

### Take the ground

**Did the person give you a message from the Block page?** Install [the key](#the-key) before the first start, and use the size and the `--corner x,z` from the message on every start, including the service. **Is it a block their browser used to host?** Skip the starter copy, put the files from the zip in the block's folder, and use that folder for `blocks/garden` in every command. See also [Data from a browser](#the-key).

**For a new block, ask where it should go and how big it should be.** Ask both together, using any details the owner already gave. Wait for their choices or permission to choose before claiming ground. For an existing block, preserve its size and placement unless asked to change them.

- **Where?** Offer a free spot near the world start, a spot near a point they choose, or an exact corner. They can also draw the place and the size on the ground themselves (**Block** on the tablet), or walk to a point and read X and Z from **Find My**.
- **How big?** Ask for the footprint and height in whole metres. Offer the starter (12 × 12 m, 6 m high) or suggest dimensions that fit their idea. The maximum footprint is 60 × 60 m in the four central districts and 232 × 232 m farther out. Any block may be up to 64 m high, and a wide one up to 10 times its longer side: 30 m wide allows 300 m. Nothing is higher than 500 m. If a choice won't fit, explain why and ask which part to change.

For a new block, copy the starter into a fresh folder. Skip this command for an existing block.

```sh
node -e "const fs = require('node:fs'); fs.mkdirSync('blocks', {recursive:true}); fs.mkdirSync('blocks/garden'); fs.cpSync('dev/blocks/starter','blocks/garden',{recursive:true})"
```

Set `size` in `blocks/garden/block.json` to `[width, height, depth]` (X, Y, Z). A footprint of 16 × 10 m with a height of 6 m becomes `[16, 6, 10]`. Validate before starting.

```sh
node apps/host/bin/mv-host.mjs validate blocks/garden
```

Once validation passes, run **one** command matching the owner's choice. Replace the example coordinates with theirs. Keep the same placement options in any startup job or service.

| Location | Command |
|---|---|
| Nearest free spot to the world start for a new identity | `node apps/host/bin/mv-host.mjs run blocks/garden` |
| Nearest free spot to a point | `node apps/host/bin/mv-host.mjs run blocks/garden --near 12,-30.5` |
| Exact corner with the lowest X and Z, in whole metres | `node apps/host/bin/mv-host.mjs run blocks/garden --corner 25,25` |

If an exact corner is taken, the host keeps trying. Ask whether to wait or choose another spot before changing placement.

Leave that terminal open. In a second terminal in the checkout, run the following.

```sh
node apps/host/bin/mv-host.mjs status blocks/garden
node apps/host/bin/mv-host.mjs logs blocks/garden
```

A few seconds after the start `status` says `live` on its `block` line, and on its `place` line where the block stands, which side faces the start of the world, and a link that starts somebody in front of it. Test the link from another network and check that the inside loads. A live claim alone does not verify UDP. A block is never turned: set `FRONT` in `main.js` to that side. From now on the part "`mv-host` serves the folder" above is yours.

### Optional Discord visitor alerts

For a standalone block, create an incoming webhook in a private Discord channel. Set `DISCORD_WEBHOOK_URL` in the environment of that block’s `mv-host run` process and restart it. Use the complete `https://discord.com/api/webhooks/…` URL. Keep it outside the block folder and out of block code, host program secrets and version control. Remove it and restart to stop alerts.

The host reports when a visitor’s feet enter or leave the box. Walking past can preload a block without triggering an alert. Messages include the block folder’s name, a short guest ID or a signed name shared through **Settings → More → Share my name in activity alerts**, the number inside and how long a departing visitor stayed. The host waits 30 seconds for a visitor to return before sending a departure. It counts each world identity once, including any bots that walk in. Alerts can be lost on restart, during an outage or when the queue fills.

### Keep it running

While the host is off the block is gone, and somebody else may take the ground. Started again, it goes back to its place if that is free. Press Ctrl+C in the host terminal to stop it. Use the same `run` command to restart it. Keep the same account, checkout, folder, key, placement, network and storage options on every start. Restart at least every two weeks to renew the host’s 30-day certificate. A transferred key has its own expiry below.

**Desktop login.** If the owner wants automatic startup, first stop the foreground host. Use a per-user LaunchAgent on macOS or a scheduled task at logon on Windows. Use the absolute path of Node (`command -v node` or `(Get-Command node.exe).Source`), the checkout as the working directory, and `apps/host/bin/mv-host.mjs run blocks/garden` with the original options as arguments. On Windows choose the owner's account, run only while logged in, and remove the task time limit. Do not enable elevated privileges or restart after another host takes over the identity. Start it once and verify with `status`.

**Linux service.** Stop the foreground host first. Append the same `--near` or `--corner` option to `ExecStart` if you used one. Use a new unit name if `my-block` already exists.

```bash
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/my-block.service <<END
[Unit]
Description=My block
[Service]
WorkingDirectory=$PWD
ExecStart=$(command -v node) apps/host/bin/mv-host.mjs run blocks/garden
Restart=always
RestartSec=10
# 3: another host with the same key has taken over.
RestartPreventExitStatus=3
# The host's certificate lasts 30 days and is made anew at every start.
RuntimeMaxSec=14d
# Less memory for the same work.
Environment=MALLOC_ARENA_MAX=2
[Install]
WantedBy=default.target
END
systemctl --user daemon-reload
systemctl --user enable --now my-block
loginctl enable-linger                        # it also runs while nobody is logged in
```

Check `systemctl --user status my-block` and `node apps/host/bin/mv-host.mjs status blocks/garden` after startup. The service names Node by its full path. If that changes, update the unit and reload systemd. For a system service whose user has no home (`DynamicUser=yes`), add `StateDirectory=my-block`, `RuntimeDirectory=my-block` and `Environment=XDG_CONFIG_HOME=/var/lib/my-block XDG_DATA_HOME=/var/lib/my-block XDG_RUNTIME_DIR=/run/my-block`. The key, the store and the certificate are then in `/var/lib/my-block`. To resize a block, edit `block.json`, restart the host and check the new place.

What the program keeps in its `store` is in a file beside the host's other data (`$XDG_DATA_HOME/metaverse`, or `--store <file>`), and outlasts restarts. A program's `fetch` reaches a paid API with a key the person keeps in a file of secrets (`--secrets <file>`), which the program never sees: FETCH in the contract says how.

**On a rented server.** Any provider will do, with Ubuntu 24.04 and 2 GB of memory, near the person, for about $5 a month. Visitors then see the server's address, never theirs.

1. An SSH key, if this computer has none: `ssh-keygen -t ed25519`. They paste the public half, `~/.ssh/id_ed25519.pub`, where the provider asks for one, and tell you the server's address.
2. A user for the block, so that it never runs as root: `ssh root@ADDRESS 'adduser --disabled-password --gecos "" block && mkdir -p ~block/.ssh && cp ~/.ssh/authorized_keys ~block/.ssh/ && chown -R block: ~block/.ssh && apt-get update && apt-get install -y git libatomic1'`. Node needs `libatomic1`.
   Then let that user open port 443, and have the server send at full speed to visitors far away: `ssh root@ADDRESS 'printf "net.ipv4.ip_unprivileged_port_start = 443\nnet.core.default_qdisc = fq\nnet.ipv4.tcp_congestion_control = bbr\n" > /etc/sysctl.d/60-lobby.conf && sysctl --system'`.
   Open TCP port 443 and the host's UDP port in the provider's firewall if it has one ("firewall" or "security group" on its website, where only the person can log in), and in the server's own if one is on (`sudo ufw status`).
3. Use `ssh block@ADDRESS` and follow **Get ready**, **Take the ground** and **Keep it running** there.
4. Keep building here, and copy the folder after each change: `rsync -a blocks/garden/ block@ADDRESS:lobby/blocks/garden/`. The host there reads it again by itself.
5. After the first start wait half a minute and look at the `https` line of `status`. `https://ADDRESS` with a certificate is what it should say. The host renews the certificate by itself. Otherwise the line says what is in the way.

Some providers (AWS, Google Cloud, Oracle) give the server a private address and lead the public one to it. There, start the host with `--rtc-bind <private address>:47700 --rtc-public <public address>`, and open UDP port 47700 and TCP port 443.

A second host on the same server uses the same certificate and serves HTTPS at the port of its WebRTC links. Give it `--rtc-bind <address>:<port>` and open that port for both UDP and TCP. If a web server already has port 443, it can pass visitors on. Give each host a port of its own, `--files 8101@https://example.com/garden`, and send requests for that address there. In Caddy that is `handle /garden/* { reverse_proxy 127.0.0.1:8101 }`. Visitors stay connected through a WebSocket there, which Caddy passes on by itself; another web server has to be told to. Give the flag from the first start on: without it a host may have port 443 before the web server does when the machine starts, and then the web server does not start. The host limits what one visitor may take by the `X-Forwarded-For` header, which Caddy sets too.

### Several blocks on one machine

One `mv-host serve` hosts any number of blocks in one process, which takes far less memory than an `mv-host run` for each: ten copies of the starter took 541 MB instead of 1,188, and 127 MB once all of them slept. Give each block a folder and a key file of its own, since one key has one block, and write a list, such as `blocks/list.json`:

```json
{
  "blocks": [
    { "name": "garden", "owner": "<identity>", "folder": "garden", "key": "keys/garden.key", "near": [120, -40] },
    { "name": "lamp", "owner": "<identity>", "folder": "lamp", "key": "keys/lamp.key", "storage": 64, "traffic": 4096, "scripts": false }
  ]
}
```

```sh
node apps/host/bin/mv-host.mjs key --key blocks/keys/garden.key    # makes the file if it is not there, and prints the identity
node apps/host/bin/mv-host.mjs serve blocks/list.json
node apps/host/bin/mv-host.mjs status blocks/list.json             # each block in a line
node apps/host/bin/mv-host.mjs reload blocks/list.json             # after a change of the list: only what changed starts or stops
```

- **`owner`** is the identity whose block it is. A key file of anybody else is refused, so a block goes to somebody else only when its owner here writes that down. A key file somebody made on their Block page makes the block theirs.
- **`storage`** is the most the program's files and its `store` may take together, in MiB. A version of the folder that would take more is not put in force, and a change of the store that would take more is not kept, which `logs` says.
- **`traffic`** is the most the block sends its visitors in a day of UTC, in MiB. Once it is spent everybody's visit ends and nobody can come in until the next day. The block keeps its ground and is seen from the street. What was sent is in `<key file>.traffic.json`, so a restart does not begin the day anew.
- **`scripts: false`** runs no copy of the program at the host, as `--no-host-half` of `run` does. The block is seen and entered as ever, and its visitors do not share what they do in it. For a block that is only looked at this is the cheapest way.
- Left out, there is no limit. `near`, `corner`, `at`, `max-visitors`, `store`, `secrets`, `upload` and `control` mean what the flags of `run` do, and beside `blocks` may stand `world`, `reach`, `rtc-bind`, `rtc-public` and `files`, which all blocks share. With `rtc-public` every block needs a `port`, the UDP port of its links, to be opened like the one of a single host. Paths start at the folder of the list.
- **Over HTTPS all of them share one address and one certificate:** each is at `https://ADDRESS/<name>`, so TCP port 443 is enough for all. Behind a web server of your own, `"files": "8101@https://example.com/blocks"` takes one `handle /blocks/*` for all of them.
- Each block is reached by its folder too, for `status`, `logs` and `reload`, as if it had a host of its own. If one breaks or cannot be hosted, it is tried again after 1 s, 5 s, 30 s and then every 5 minutes, and the others go on. A fault in what they share ends the whole process with status 4, and the service starts it again. So a block that must not share that risk is better hosted by a `run` of its own, as is one whose key file runs out soon: a new key file is taken up when the list is read again after its entry changed, or when the process is started again.
- As a Linux service, use the unit above with `serve blocks/list.json` in place of `run blocks/garden`, and leave out `RestartPreventExitStatus=3`: a block whose key another host has taken over is left alone by itself. Its 14 days hold for all of the blocks, whose certificates are made at each start.

### The key

`~/.config/metaverse/host.key` is who the person is in this world: whoever has the file can take their block. The first run makes it. Have them keep a copy somewhere safe and share it with nobody; never print, paste or commit it. One key has one block: a second host with the same key takes the place of the first.

A key file from the page (**Get the key and the message** on the Block page) makes the host the same person as in their browser. If set, `$XDG_CONFIG_HOME` takes the place of `~/.config`. Transfer the downloaded file privately before the first start. On Linux and macOS set mode 600 in a directory at 700. On Windows the default path is `$HOME\.config\metaverse\host.key`. Use the file’s Security settings to restrict access to its owner, SYSTEM and Administrators. Keep the private control file in `%LOCALAPPDATA%\mv-host` out of Git too. Never overwrite an unrelated key. Confirm the file exists before running `node apps/host/bin/mv-host.mjs key`, which creates a new identity when the file is absent. Start the host with `--corner` as the page's message says. Its certificate runs out after 90 days (`mv-host key` says when), and the host warns them a week before.

**Renewing a key.** Have the owner press **A new key for your host** on the Block page. Save the new key privately alongside the current one with the same permissions. Confirm both files exist. Run `node apps/host/bin/mv-host.mjs key --key <path>` on each and compare the public `identity` lines. The device changes. If the identities differ, stop and check with the owner. Otherwise replace the old key, restart the existing host with the same settings and verify its location and new expiry.

**Data from a browser.** Pages used to host blocks. If the zip of such a block holds a `saved-data.json`, it is what its program kept in `store`. Start the host once, so that it makes its store, and stop it. Then write the data into that file (`~/.local/share/metaverse/<first 16 digits of the identity>.store`, or what `--store` says) from the top of the checkout, and start the host again:

```sh
node --input-type=module -e "import { readFileSync } from 'node:fs'; import { openStore } from './apps/host/src/store.ts'; const store = openStore(process.argv[1]); for (const [key, value] of Object.entries(JSON.parse(readFileSync(process.argv[2], 'utf8')))) store.write(key, JSON.stringify(value)); store.close();" <store file> <saved-data.json>
```

### Update a host

Update when the owner asks. For a change to the block's program, simply save the files. For a host update use the same account and checkout. Substitute the actual service and folder below. Record `git rev-parse HEAD` and the current status first. Check `git status -sb` and verify the origin without sharing credentials. These commands assume a clean `stable` tracking `origin/stable` from the Lobby repository. Preserve local edits and resolve any mismatch with the owner. Back up the block, key, place and store privately before a migration.

Run one command at a time and stop at the first failure. On Windows, stop the host before reinstalling packages because the running process can lock native libraries. Keep the recorded commit available for recovery.

```sh
git pull --ff-only
pnpm install --frozen-lockfile --prod --filter 'mv-host...'
node apps/host/bin/mv-host.mjs validate blocks/garden
```

Check `docs/versions.md` for required program changes. Once validation passes, restart with the original command or login job. For a Linux service run `systemctl --user restart my-block`. Check `node apps/host/bin/mv-host.mjs status blocks/garden` for the new release, live claim, place, loaded scene and any `to do` lines. Test a visit. If any step fails, leave a running host up and inspect its terminal or service logs. For rollback use a separate checkout of the recorded commit with its locked dependencies and the original block and startup options. Run only one copy with that key.

### When something is wrong

| What you see | What it means |
|---|---|
| `the world file ... lists no node` | Check the configured world file and compare it to the release copy. Preserve any local settings. |
| `status` says `not ready: no connection` | The node is off or cannot be reached. The host goes on trying, and the block's other node holds it meanwhile if `block` still ends with `live`. |
| `held by    the second node only`, `the first node only` | The block hangs on one of its two nodes. Right after the list of nodes changed that settles in a minute. If the line stays, the block is lost when that node restarts: tell the person, and give it another place. |
| `world-changed ...`, `node-lost ... removed`, `unwanted` or `older` | Nothing is wrong: the world's list of nodes changed, or a node is of an older version, and the host follows. |
| `rejected: UnsupportedVersion` | Check the node versions. Standalone hosting requires protocol 3 or later. If these are volunteer nodes, report the issue to their operators. |
| `program    asleep until somebody comes` | Nothing is wrong: `block.json` says `"sleeps": true` and nobody is there. |
| `traffic-spent`, or `Full` for whoever wants in | The block of a list has sent what it may today (`traffic`). It opens again with the next day of UTC, or give it more in the list and `reload` it. |
| `folder-failed ... FAILED while running` | The program threw. The line names the file and the line in it. |
| `REFUSED after building (mesh-outside)` | Something is drawn outside the box. It says which shape, counted from 1, and how far. |
| `to do ...` in `status` | The block is written for another version of the contract than the clone, or the world is newer than the clone. Do what the line says. Until then visitors may see an empty box. |
| `OffscreenCanvas is not defined` | The program also runs at the host, which draws nothing. Begin `init` and `frame` with `if (world.isHost) return;`. |
| `its size is now ...` | The size was changed under a running host. Stop it and start it again. |
| `The block has moved ...` | Somebody took the ground while the host was off. Tell the person the new location and check which side now faces the world start. |
| `files-linked ...`, `https      off` | Visitors connect over WebRTC alone, which is slow for whoever is far away and does not work for whoever is on a VPN or a network that blocks UDP. The line says why. At home behind a router that is how it is. On a rented server do what it says. |
| Some visitors read `Can’t connect to this block` | Neither way got through from their network. If `https` is off, see the row above. If it shows an address, open `https://ADDRESS/link` from another network: any answer, `Not found` too, means that visitors reach the host, and none means that a firewall is in the way. |
| `the guides ... cannot be written into it` | The host may not write in the folder. The block is served all the same, without `AGENTS.md` and the contract beside it. |
| `a host already runs for this folder` | Stop the first one, or the service. |
| `stopping reason=retired` | A second host with the same key was started, for another folder or on another computer. One key has one block. |
