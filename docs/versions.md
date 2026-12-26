# Versions

A release is the whole of one deploy of lobby.ws: the page, the node and `mv-host` as they were deployed together. `RELEASE` in `shared/proto` says which: a deploy that asks nobody to update is the next hundredth (1.01 after 1), one that raises a version below, so that nodes or hosts should be updated, the next tenth (1.1 after 1.01, 1.11 after 1.1), and the next whole number is what the owner names so. The page shows it in the tablet under **Settings → More**, `mv-host status` on its `release` line, and the node with the versions it speaks.

Each release names three versions, each of which goes up only when what it covers changes:

- `NODE_VERSION`, between a client and a node, in `shared/proto`.
- `PEER_VERSION`, between two peers, in `shared/proto`.
- `PROGRAM_API`, the contract between a block's program and the engine, in `packages/engine/extras/host/HostFolder.ts` and as `api` in `world.json`. What an author changes for a new one is below.

A deploy adds its row here. After verifying the deployment, advance `stable` to the exact deployed commit with `git push origin <deployed-commit>:refs/heads/stable`. Use the full commit ID and a regular fast-forward push so existing shallow clones can update with `git pull --ff-only`. Leave development changes on `master` until their release.

| Date | Release | NODE_VERSION | PEER_VERSION | PROGRAM_API | What it was |
|---|---|---|---|---|---|
| 2026-12-18 | 1 | 1 | 1 | 1 | Versions start again at 1. |
| 2026-12-18 | 1.1 | 2 | 1 | 1 | The page runs only its own files, a spare sandbox starts a block's program sooner, and the nodes keep the exteriors of blocks and hand them to whoever is near, without a visit. |
| 2026-12-18 | 1.2 | 3 | 1 | 1 | Standalone hosts use direct WebRTC for all visitor traffic. Update nodes and the page before switching hosts. Older pages can still visit browser-hosted blocks. The page has the Lobby icon and the title "Lobby \| The open metaverse". |
| 2026-12-18 | 1.21 | 3 | 1 | 1 | The public Lobby skill guides block placement, transfers and key renewal. Standalone hosting adds experimental macOS and Windows support. My blocks saves multiple blocks in this browser, with one live at a time and ZIP backups before forgetting. The tab reads "lobby" and shared links say "lobby \| the spatial web". Existing hosts need no update. |
| 2026-12-18 | 1.22 | 3 | 1 | 1 | The address follows your position and heading as you walk or turn. Copy link shares just the coordinates and heading. Reloading keeps your session options. |
| 2026-12-18 | 1.3 | 4 | 1 | 1 | Nodes and standalone hosts can send Discord join and leave alerts. Visitors appear as guests unless they choose to share their signed name. Reconnecting within 30 seconds keeps the same visit. Update the page and one node for world alerts, and each standalone host that needs block alerts. Older nodes still work without alerts. |
| 2026-12-19 | 1.31 | 4 | 1 | 1 | Pressing X or choosing Leave block now keeps you outside until you walk back through the door. Existing nodes and hosts need no update. |
| 2026-12-19 | 1.4 | 4 | 1 | 2 | Block programs load within one metre. Auras show loading progress, outlines start off, and a cyan dissolve covers entry. Enter enclosed blocks from any side. Update hosts for API 2 and check that each compressed exterior fits in 2,048 bytes. Nodes need no update. |
| 2026-12-19 | 1.41 | 4 | 1 | 2 | Blocks can offer optional EVM wallet connections, contract calls and payments during a visit. The builder guides include a searchable API index. Existing blocks need no changes. For older pages, use `import mv from 'mv'` and check `mv.wallet` before offering wallet actions. |
| 2026-12-19 | 1.42 | 4 | 1 | 2 | Replacing the children of a visible panel keeps the cursor active. Hiding or removing the panel releases it, even if another panel reuses its ID. Fast clicks use the current cursor position. The look-around hint stays hidden while a block steers. |
| 2026-12-19 | 1.43 | 4 | 1 | 2 | Contributor instructions now explain how to keep the Block API index in sync with the `api/...` tags in `program.d.ts`. |
| 2026-12-19 | 1.44 | 4 | 1 | 2 | Blocks can request visit-scoped Hyperliquid account access and individually reviewed mainnet trades. Existing blocks need no changes. |
| 2026-12-20 | 1.45 | 4 | 1 | 2 | Removed the timed first-visit banner. Settings still explains IP address visibility near standalone hosts and Discord arrival and departure alerts. |
| 2026-12-20 | 1.46 | 4 | 1 | 2 | Players can preview and wear humanoid or quadruped avatars up to 5,000 triangles and 900 packed bytes. Older viewers may show a ghost. No node or host update is needed. |
| 2026-12-20 | 1.47 | 4 | 1 | 2 | Coordinate links into a block keep the loading screen up until the first interior frame, preserving position and heading. The extra wait is capped at 10 seconds. |
| 2026-12-20 | 1.48 | 4 | 1 | 2 | Fixed diagonal bands in film grain inside blocks. No block, node or host update is needed. |
| 2026-12-21 | 1.49 | 4 | 1 | 2 | Walking into a block’s glow starts entry and shows loading progress. Blocks can request reviewed EIP-712 signatures and optional Hyperliquid builder fees. |
| 2026-12-21 | 1.491 | 4 | 1 | 2 | Visitors at street level can enter blocks with flight enabled. The automatic step stays level even when looking up or down. No block, node or host update is needed. |
| 2026-12-21 | 1.492 | 4 | 1 | 2 | Entering a block now times out after ten seconds without new bytes from that host. Slow downloads show a cyan progress ring and percentage, or text with reduced motion. No block, node or host update is needed. |
| 2026-12-21 | 1.493 | 4 | 1 | 2 | The street has a new look: the ground mirrors the sky and nearby buildings, lamps line the avenues, and the glow around blocks dims from a distance. Phones and WebGL 2 mirror the sky alone. Humanoid avatars plant their feet as they walk, turn and jump. Standalone hosts send a block's files faster to visitors far away. Nodes and blocks need no update; hosts get the faster downloads when they update. |
| 2026-12-22 | 1.494 | 4 | 1 | 2 | The tablet folds open like a phone, with a skyline home screen and five apps. On the street people walk, and F gets them on a motorbike made from mount.json and ride.js in their avatar's folder; flying is for inside blocks. A hidden tab keeps the world going without drawing, so a visitor who looks away keeps their place and what they hold. Older pages show a rider without the bike. No block, node or host update is needed. |
| 2026-12-22 | 1.495 | 4 | 1 | 2 | Fixed a shader warning in panels. The tablet's skyline picture is taken by the graphics. No block, node or host update is needed. |
| 2026-12-22 | 1.496 | 4 | 1 | 2 | Blocks stop whoever rides a mount: get off to go in. People who walk into a block come out on foot. The Avatar app is now User, and the folding menu opens without a wait. No block, node or host update is needed. |
| 2026-12-22 | 1.5 | 4 | 3 | 2 | Blocks hosted with mv-host on a server with a public address serve their files and their visitors' live link over HTTPS, with WebRTC as the fallback; a visitor whose network blocks both is told so. The page hosts no blocks any more: the Block page lists the ones a browser saved and downloads their files and saved data. Insides may be as large as visitors can hold, and a block's files may be 64 MiB together. Nodes need no update; hosts that stay on an older release keep working over WebRTC. |
| 2026-12-22 | 1.5001 | 4 | 3 | 2 | Ghosts float again instead of walking, and trail behind whichever way they go, on foot and on a motorbike. Custom avatars seen from a few metres away face the way they are going. No block, node or host update is needed. |
| 2026-12-23 | 1.6 | 4 | 4 | 2 | An emote wheel: hold G, or drag from the smile button on a phone, to wave, dance, sit or lie down. It takes the place of E to wave and of the crouch button on phones. People choose what is on it under User and can write motions of their own. A page opened before this release neither shows nor sends them until it is reloaded. mv-host starts for a user without a home folder. No block, node or host update is needed. |
| 2026-12-23 | 1.61 | 4 | 4 | 2 | New tools for a block's own shaders, inside only: they can read textures the block made, set depth, take layers of a texture by number, and read up to two pictures of the inside that are drawn before the main one. A material that reads textures may do more work than before, so try a heavy one on a slower computer. The names WGSL has for textures and samplers can no longer be an author's own. Existing blocks look and work as before. No block, node or host update is needed; update a host to build with the new tools. |
| 2026-12-24 | 1.62 | 4 | 4 | 2 | The street lights itself: signs, windows, lamps and the moon shine on wet black ground that mirrors them. The city stays flat, and hills and mountains rise around it, with the avenues cut in. People can have their coding agent sculpt and paint an avatar in five prompts, and make a mount from a small recipe. The one-seat aircraft is the mount to begin with. Riders and mounts far off take less to draw. A loading screen shows how far the page has come. Existing blocks need no changes, but look at your outside again, since real light now falls on it. No node or host update is needed. Whoever has an older page open sees new avatars as ghosts and new mounts as the motorbike or not at all until they reload. |
| 2026-12-24 | 1.63 | 4 | 4 | 2 | The avatar tool shows the figure in its pictures of the steps cut, creases and paint again, which 1.62 left empty: whoever cloned it takes the fix with `git pull --ff-only`. Avatars made with it are as they should be. The tablet's picture of a sculpted avatar with short legs shows all of the head. Existing nodes, hosts and blocks need no update. |

### Blocks that sleep, and several blocks in one mv-host (API 2)

Existing blocks need no changes, and no version goes up. A `block.json` may say `"sleeps": true`: the host then stops its copy of the program five minutes after the last visitor went and starts it when the next one is at the door, which saves the host some 40 MB of memory and a share of its processor. Only `store` is kept over that, so look first at what the block holds in `app.state` and in its variables, and at whether anything is to go on while nobody is there. Without the member the program runs day and night as before. The starter has it. Update `mv-host` before a block says it: an older one refuses the folder for a member it does not know, and goes on serving the last version that was in order.

`mv-host serve <list>` hosts several blocks in one process, each with an owner and, if wanted, limits on its storage, its traffic of a day and its scripts: the guide's **Several blocks on one machine**. `mv-host run` works as before. For a Linux service, `Environment=MALLOC_ARENA_MAX=2` in the unit takes less memory.

### Mounts and sculpted avatars as files (API 2)

Existing blocks need no changes, no version goes up, and no node or host update is needed. What somebody rides and what they look like go from page to page as one file each, over the links that players have anyway: a mount of up to 4,096 bytes and an avatar of up to 64 KiB. What a person says of themselves names the files as `mountFile` and `avatarFile`, each with its hash and its length, beside `mount` and `avatar`, which older pages read. Everybody's mount is asked for and sent before any avatar. Until it is there its rider is out of the picture, for three seconds at the most, and then floats along without it. A page opened before this release shows somebody on a mount of their own on the motorbike, whoever flies the aircraft floating without it, and a sculpted avatar as a ghost, until it is reloaded.

### Light on the street (API 2)

Existing blocks need no changes, and nothing about how an outside is drawn or checked is different. The page now lights the street from the outsides it already has: signs, lit windows and lamps shine on the ground and on the walls near them, the moon casts shadows, and wet ground mirrors them in long streaks. So an outside looks different than it did, most of all next to its own signs and beside a bright neighbour. Look at it again with `look`. Around the middle of the world the ground is flat. Farther out it rises and falls, and then come real mountains, which one can walk up to and build on. That is only in what is drawn: every block stands on level ground, its outside is drawn as it was, and for code and for whoever walks it is still at `y = 0`. Thin paths of light in the ground join the blocks of a district; they lead up to a wall and change nothing of the block. Pale shapes or bright patches drawn to stand for a glow are no longer needed and can go. An inside looks as it did.

### Blocks are hosted by mv-host alone (API 2)

A page no longer hosts a block. One that a browser tab served goes offline once that tab is loaded again. Its program needs no change: run it with `mv-host`, on the owner's computer or a server. The owner opens **Block** on the tablet, where the blocks their browser saved are listed. **Download files (.zip)** gives the files, with what the program kept in `store` as `saved-data.json`, and **Put it online** gives a key and a message for you. The guide's **Host it with mv-host** says how to go on, and **The key** how to bring the data along. The page writes no `block-status.txt` and no `preview-….png` any more: use `mv-host status` and `look.mjs`.

### Insides of any size (API 2)

Existing blocks need no changes. An inside used to stop at 2,000,000 triangles, 1,000 objects, 200,000 instances, 256 materials and 120 seconds of sound. It now draws as many as fit in the 1 GiB it may hold. Visitors still have to open and draw it, so try it on an ordinary laptop or a phone. The files of a block may be 64 MiB together, up from 16, with 16 MiB for each. The other limits stay, among them 4,096 solid objects: what comes later is drawn and passable. A page opened before this release keeps the old limits until it is reloaded: it leaves out what passes them, and cannot enter a block of more than 16 MiB of files. For existing programs, `block.limits` still has `objects`, `triangles`, `instances`, `materials` and `soundSeconds`, each `Infinity`.

### Larger exteriors with node version 5 (API 2)

Existing blocks need no changes. The compressed exterior may take 16,384 bytes where it was 2,048, so an outside that was cut down to fit can have its detail back. It may have 4,096 shapes, 65,536 triangles and 131,072 vertices, where it was 512, 32,768 and 65,535. A block may be up to 500 m high where it was 64: above 64 m, at most 10 times the longer of its width and depth. Walls can be painted: `mesh.sheet` makes a sheet of bricks, window frames or letters that goes over the upright sides of a shape, given in place of its finish (PAINTED WALLS in the contract). A box with the finish `'rooms'` is a stack of lit rooms that one looks into from the street (OPEN ROOMS). Parts of an outside can move by themselves, over and over: `mesh.motion` says how, and what is drawn in `mesh.moving` does so (WHAT MOVES). An `mv-host` of an older release refuses all of this: update it first. A node of an older release refuses a block higher than 64 m, and people whose page was loaded before the release do not see such a block at all until they reload it. A longer drawing they see as its preview until they come near enough to visit.

### Windows that show the street (API 2)

Existing blocks need no changes, no version goes up, and no node needs an update. A surface inside whose shader reads `street()` from `three/tsl` is a window: the visitor sees the street around the block through it, as it is from where they stand (WINDOWS in the contract). A block that drew a skyline of its own behind the glass can have the real one. A block without such a surface costs nothing more than it did. An `mv-host` of an older release does not start a program that imports `street`: update it first. Neither does a page opened before the release, until it is reloaded. For a block that is to open there too, write `import * as TSL from 'three/tsl'` and ask for `TSL.street` before using it.

### Visitors in a hidden tab (API 2)

Existing blocks need no changes. A visitor whose tab is hidden used to stand still in the block, and lost the things they held after a few seconds. Now their copy's `frame` goes on 20 times a second without drawing, so they fall, are carried and pushed, and keep what they hold. If one visitor can hold up others (a seat, a turn), `give()` it back in their copy once they have pressed nothing for a while.

### Typed signatures in 1.49 (API 2)

Existing blocks need no changes. Check `mv.wallet?.signTypedData` before offering EIP-712 signing on older pages. Each signature needs a separate press and review. The visitor's copy receives the signature. Anyone who saves it may be able to use it after the visit.

### Hyperliquid builder fees in 1.49 (API 2)

Existing orders are unchanged. Check for `mv.hyperliquid?.approveBuilderFee` before offering the optional `PerpOrder.builder` field. A separate main-wallet signature sets a persistent maximum per builder across apps. Each order that includes a builder still needs its own review.

### Hyperliquid in 1.44 (API 2)

Optional `mv.hyperliquid` provides visitor-approved default and Trade.xyz perpetual account reads and individually reviewed mainnet trade requests. Existing blocks need no changes. For compatibility with older pages, check the property on the default `mv` import before offering it. For blocks using the preview trading API, handle each limit as a positive whole number (which can exceed its default) or `'unlimited'` before calculating or displaying it. Preserve the full `xyz:` prefix. The optional symbol in `account(coin)` requests trading capacity by side. Check for `active`, `abstraction` and `usdc` on older pages. Show shared USDC once for unified and portfolio margin accounts and separate venue balances for standard accounts.

## What an author changes

For a coding agent whose block was written for an older version of the contract: `"api"` in its `block.json` says for which one, and a block that says nothing is taken for version 1. Work through every part below that is newer, the oldest first, then set `"api"` to the version you have arrived at, run `mv-host validate`, and look at the block again. The contract itself is `program.d.ts`; this says only what stopped working.

Each release that raises `PROGRAM_API` adds its part here, newest first, under a heading `### Release R, version N: what changed`.

### Release 1.4, version 2 — exterior size and entry from any side

Visitors can walk into any side of an enclosed block at ground level. Existing `doors` need no edits. The closest one supplies the arrival position and facing. The tablet and `world.leave()` return the visitor to the side and spot where they entered. Use `world.leave(name)` to send them to a specific exit. If your program used door width or placement to control entry, handle that inside the block. For a single arrival you can replace `doors` with `spawn: [x, y, z]` and optional `yaw`. Only use this shorthand with API 2 clients. A solid block with no destination stays closed.

The host checks the compressed size of the full exterior before publishing a block or a change. The maximum was 2,048 bytes in that release, including for programs marked version 1, and is 16,384 since node version 5. Blocks without an exterior still work. Check `mv-host validate` for the measured size. If the drawing is too large, simplify the outside, repeat dimensions and colours where possible, and measure again. The last working version stays live after a rejected edit. Once the block passes, set `"api"` to 2 and check it again.

### Release 1, version 1: versions start again

Version 1 is the contract as release 1 has it, and nothing before it is described here. A block written before release 1 may say `"api"` 2 to 5, which a copy of release 1 refuses as newer than it knows: whatever it says, set its `"api"` to 1, then check it and look at it again.
