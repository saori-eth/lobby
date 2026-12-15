# Decisions

Agreed on 2026-12-13.

## Principles

- Prefer time-tested patterns from the codebases in `ref/` and say so when deviating.
- Do not monetize users. Nodes must stay cheap enough that volunteers and communities can run them.

## World and nodes

1. **World shape:** one continuous flat plane (Tron-style) with a 2D cell grid.
2. **Node membership:** a known, configured list of nodes in v1. The protocol is designed so membership can open later: peers sign everything and clients connect to two or more nodes.
3. **Node state:** soft only (who is in which cell, block claims, how to reach each peer). Clients re-announce it, so a dead node loses nothing.
4. **Relaying:** nodes forward traffic for peer pairs that cannot connect directly, with a cap per peer.
5. **Abuse:** weak limits in v1 (claims per internet address at the node, and known operators can ban). Identity cost (payment, stake, invitation) is deferred.

## Identity

6. **Root key:** ML-DSA plus ed25519, both signatures must verify. Chosen now because identity is the key, so changing key type later means building key rotation, which Nostr never managed.
7. **Device keys:** the root key signs rarely. It signs a separate key per device or session, so a host machine and a headset can share one identity.

## Blocks

8. **Lifetime:** content exists only while its owner is online, and the owner hosts the area where it is served.
9. **States:** packed while the owner moves, placing (preview only, scripts off, no claim held), live. Follows the `MOVING` mode in `ref/hyperfy/src/core/entities/App.js`.
10. **Limits:** one live block per key, capped footprint and height, no stacking.
11. **Collisions:** the earlier claim wins, an expansion fails if it would overlap, and the node that owns the cell arbitrates. Blocks keep a minimum gap.
12. **Visitor cap:** each block advertises a maximum number of visitors, set by the host's measured upload.
13. **Entity confinement:** in v1 a block's scripted entities (a ball, a projectile, an NPC) cannot leave its box. Avatars are not block entities: each client is the authority for its own avatar everywhere, and an owner can walk out of their own block while it stays live.

## Clients

14. **Primary client:** the browser, with WebXR as the long-term focus. Desktop controls are a second-class emulation of XR input, like VRChat on desktop.
15. **Hosting in v1:** only the headless native client hosts. The browser is a visitor.
16. **Building:** a coding agent works in the host's block folder and drives the host through a CLI (validate, reload, logs). The human watches the result live as a visitor.

## Scripts

17. **Logic:** runs on the host and is authoritative, written in TypeScript or JavaScript. Scripts branch on `world.isHost`, the equivalent of Hyperfy's `world.isServer`.
18. **Render code:** runs in each visitor's browser with low-level GPU access (shaders, buffers, draw calls). The worst it may do is crash the tab.
19. **Render sandbox constraints:** isolated from the identity key, drawn into the shared graphics context clipped to the block's box, and unloaded by the visitor's client when it blows the frame budget. Outside the threshold a visitor sees a cheap static preview.

## Avatars

20. **One base humanoid:** everybody has the same body until they bring their own: a plain adult form with no face, clothes or hair, drawn as a shadow with a lit edge in a colour taken from the person's identity. There is no built-in wardrobe and there are no options to pick from. (Decided 2026-12-13, after a blocky Roblox-style figure with clothes and hair was tried and dropped: a half-styled default with arbitrary variations is worse than a neutral one.)
21. **Custom avatars are generated, not chosen:** a person who wants to look like something has their coding agent write the avatar. There are no model files; an avatar is code that writes vertices through the mesh writer, as the base humanoid itself is written. The method follows `ref/swing` (lofted cross-sections, weights from position), but none of its character designs or painted style.
22. **One skeleton is the contract:** every avatar is bound to the same joints, the VRM humanoid's (required bones plus chest and neck), resting in a T-pose in which every joint is unrotated. An animation is code that turns those joints, so any animation works on any avatar. The head and tracked hands from the network pose override the animation; a desktop sends no hands.

## Block claims

Made while building claims on 2026-12-13, to fill in decisions 10 and 11. Not yet confirmed; the rules themselves are specified in `crates/proto`.

23. **A block's box:** upright, standing on the ground, measured in whole metres. It lies inside one 64 m cell of the world's grid and keeps 2 m from each of the cell's edges. So the largest block is 60 by 60 m (and up to 64 m tall), blocks in neighbouring cells are always at least 4 m apart, and the node that arbitrates a cell can decide every claim in it without asking another node. The price is that a block cannot straddle a cell line: the lines are the streets.
24. **Which node arbitrates a cell:** rendezvous hashing of the cell over the world's node list (decision 2), so every node and every host must hold the same list. Adding or removing a node moves only the cells that node gains or loses.
25. **A block is named by its host**, the device that serves it. An identity has one block, whichever of its devices hosts it.
26. **A claim is soft state:** it is decided the moment it arrives (that order is "earlier"), kept for as long as the host's session lasts, and forgotten with it. A host whose session was lost claims again when it is back.
27. **Who is told of a block:** every peer standing in the block's cell or within two cells of it, by the node that arbitrates the cell. That is every block within 128 m. Two cells is the node's setting, not the protocol's.

## Visiting a block

Made while building visits on 2026-12-13, to fill in decision 12. Not yet confirmed; the rules themselves are specified in `crates/proto`.

28. **A visitor asks the node, not the host.** A peer that comes near a block asks the node that arbitrates it for a visit. The node admits it or refuses it, tells the host, and keeps the two introduced so that they open a direct link. A host therefore never has to open a link just to turn somebody away, and its own avatar can be anywhere.
29. **The node applies the visitor cap,** in the order visitors arrive. Nobody is turned out to make room, nor when a host lowers its cap. A peer refused because a block is full asks again every five seconds while it stays near, and no client asks for the same block more than once in five seconds, whatever happened in between.
30. **A client visits what its avatar is near, without being asked:** it asks at 8 m from a block's box and leaves at 12 m, and visits the four nearest when more are in reach, counting the ones it already visits as 4 m nearer than they are so that it does not swap between two at equal distance. The protocol's own limit is eight blocks at once for one peer.
31. **A visit is soft state like a claim:** it lasts until the visitor leaves or its session ends, the host gives up or loses its claim, or the visitor is out of view of the block. It carries over when the host moves or resizes its block, as long as the visitor is still in view of it.
32. **A client believes a block only from the node that arbitrates its cell** (decision 24). What any other node lists there is not shown and not visited, so one bad node cannot redraw the world's blocks or catch the visits meant for them. A client that was given no node list takes what it is told.

## Content inside a block

Decisions 33 to 35 were agreed on 2026-12-13. Decisions 36 to 40 are proposed and not yet confirmed.

33. **Content is code only.** A blueprint is a JavaScript module that writes vertices through the mesh writer, as an avatar is (decision 21). There are no model files and no textures in v1, so there is one way for an agent to make a thing.
34. **WebGPU is the graphics contract,** and WGSL the shader language content is written against. Where a browser has no WebGPU (inside a WebXR session on most headsets today) the page falls back to WebGL 2 and content's own shaders do not run there; that is accepted until the browsers catch up.
35. **Decision 18 comes in three steps:** geometry drawn with one shared material and clipped to the block's box; then a blueprint's own shader source; then raw draw calls. Geometry can be checked before it is drawn (finite, inside the entity's box, under a vertex cap); a shader cannot, so it waits for a stencil mask of the box, compilation off the frame, and a way to find the block that blew the frame budget.
36. **Two layers.** What the host's block folder declares changes only on a reload and is sent as a description named by its hash. What the host's scripts change while running (state, moves, events, things spawned) is a second layer of small deltas, built with scripts.
37. **Every piece of content is a blob named by the BLAKE3 hash of its bytes,** at most 16 MiB, verified in 16 KiB chunks as it arrives. The name alone is enough to fetch it safely from anybody, which is what will let visitors serve each other.
38. **A block's declared content is one manifest,** itself a blob of at most 128 KiB: the blobs it needs, its blueprints, and its entities, each with an id that survives a reload, a place measured from the box's corner, a declared size and a few bytes of parameters. An entity's size is an upright box standing on its place, and what the entity draws stays inside it. A manifest holds at most 2048 blobs, 256 blueprints and 2048 entities, which is what fits. A reload makes a new manifest; what did not change keeps its hash and is not fetched again.
39. **The host points each visitor at its manifest** with one small message when the visit and the link both stand, and again on every reload. A visitor refuses a manifest over the protocol's limits or over its own budget before it fetches anything else.
40. **Bulk bytes travel on a channel of their own and the receiver asks for them,** at most four requests at a time, so a pose or a control message never waits behind a whole transfer and neither side's memory depends on the other's good will. The channels of a link share one connection, so a pose can still wait behind the one bulk message already handed to it: about a quarter of a second on a 1 Mbit/s path, a few tens of milliseconds at 5 Mbit/s. A host serves its visitors only, and shares one upload rate among them, which is the only thing that bounds what all its links send together.

## Running a blueprint's code

Decision 42 was agreed on 2026-12-14. The others were proposed that day and are not yet confirmed. They are step one of decision 35.

41. **A blueprint is one JavaScript module that exports `build(mesh, entity)`.** It runs once, to its end, for each distinct input, writes its vertices through the mesh writer and is then dropped. It is handed its params, the size of its box, its assets and a seeded random, and nothing else: not its place, turn or scale, no network, storage, clock, timers or imports. The same module therefore gives the same mesh on every machine, to rounding: two engines differ in the last bit of a sine, which moves a vertex by under a thousandth of a millimetre. Entities with the same input share one build.
42. **A visitor runs blueprint code in the browser's own engine, inside a sandboxed frame.** The frame is hidden, has no origin and no network, and holds a worker that runs the module; the page hands the module's text in, takes arrays out and removes the frame. It cannot reach the identity key or the page. It runs at full speed and is the same place the later per-frame render code will run. Its memory cannot be capped, so the worst a module can do is crash the tab (decision 18): the page notes which host it is building for and skips that host after a crash. The host checks a folder with a small engine of its own (QuickJS, linked natively), which is the stricter of the two. QuickJS compiled to WASM at the visitor was the other candidate: capped memory and one engine on both sides, at a tenth of the speed or less; it was not taken because the browser's engine is needed for the later steps anyway.
43. **The client believes nothing the module's side says.** A separate check of the finished arrays, one rule in Rust for host and visitor, passes a mesh only if every vertex is finite and inside the entity's box once turned, scaled and placed, and the counts are under the caps. An entity whose build fails or is refused stays a placeholder box.
44. **A vertex is 20 bytes:** position, normal with the kind of surface, colour with a baked shade. A mesh is four sections one after the other (positions, normals, colours, triangles), so each goes to the GPU as it arrived. The layout is fixed now because a blueprint's own shader will read it in the next step.
45. **A block's meshes are merged and drawn with one shared material,** and pixels outside the block's box are discarded.
46. **Limits, all provisional until a headset has been measured:** 65,535 vertices a mesh and 131,072 a block; 4,096 engine steps and 64 MiB a build at the host; half a second a build and 4 s a block at a visitor, which is far more than the host's budget takes in a browser, so that what passes at the host passes at a visitor; 256 KiB of source a module.
47. **The host checks before it serves.** `mv-bot validate <folder>` builds a folder as a visitor would, with no browser, and says what is wrong by file, line and entity. A hosting client runs the same check on every load and keeps the last good scene when it fails. The contract an agent writes against is the doc comments of one declarations file, which `validate --api` prints.

## Running a block's program

Agreed on 2026-12-14.

48. **A block's program runs only behind the wall,** also when the content is our own: in the worker of a sandboxed frame (decision 42), behind a gate that checks every message. The page never imports or evaluates a block's code and never hands it the renderer; it draws its own mirror of the program's scene. There is no trusted path in any build, because one way in is the only way the promise that a script can at worst crash the tab (decision 18) can be checked.
49. **Every visitor runs a block's `outside`,** in the block's sandbox, and remembers the result for that version of the program; the host runs it once as its check and ships no arrays. Decided on 2026-12-14 against the other way round (the host building the outside and serving the mesh, 168 to 863 KB for a dev home against a few KB of code), because a host is somebody's home computer and its upload must stay small. What this costs is accepted: a stranger's code runs, behind the wall and on a clock, for whoever walks past; first sight waits for a sandbox; safe mode shows plain boxes; a slow device can show a box for what a fast one draws. A version of a block seen from further away has to come from what the visitor's own browser remembers, or from a later decision.

## Working assumptions (proposed, not yet confirmed)

- A shared core in Rust, native for the node and host, compiled to WASM for the browser.
- Peer links over WebRTC data channels; links to nodes over WebTransport or WebSocket.
- Poses carry head plus two hands.
- Interest follows `ref/blockspace-engine/src/systems/ServerInterest.ts`: cell grid, enter and leave distances, a cap on nearest peers, per-pair rate tiers. The node computes membership and peers apply the rate tiers.
- Static content is addressed by hash, and visitors re-serve it to each other.
- Peer connections are direct by default, with a per-user "hide my IP" switch that routes through a node. Follows from not monetizing users: hiding everyone by default would make nodes too costly to volunteer.

## Open questions from the first build (2026-12-13)

Found by the simulator and the end-to-end tests. One node behaves correctly; these appear with two or more nodes, or are choices nobody has made yet.

1. **A restarted device is slow to rejoin with two or more nodes.** A client forgets a peer only when no node lists it, so it keeps the dead link until WebRTC gives up: up to about 23 s, against under 1.5 s on one node. Candidate fix: a session number in `PeerUpdate`.
2. **A signalling message lost with a dying node is not resent.** The link attempt waits out its 15 s timeout. Candidate fix: send signals through every node that lists the peer.
3. **Caps are per node.** Two nodes choose differently for the same crowd, so a client can be told to receive from more than 32 peers (34 to 43 seen).
4. **Losing the only node tears down every peer link.** They rebuild in under a second once a node is back. Should links outlive a short outage?
5. **Signalling has no attempt id.** A late answer to an earlier offer can cost one link attempt (then the 2 s retry).
6. **A refused selection wastes a slot.** A target at its observer cap still occupies one of the wanter's 32 places, so in a dense crowd a client can see clearly fewer than 32.
7. **Not limited yet:** signal rate between introduced peers, unauthenticated connections per address, and how many peers or blocks a hostile node can list to a client.
8. **Certificates last 24 hours in the bot and are not renewed.**
9. **Interest recomputation is the part that scales worst:** 3.7 ms per flush at 600 clients, 14.7 ms at 2000.
10. **The ML-DSA crate has never been independently audited** (its own README says so).

## Open questions on blocks (2026-12-13)

1. **After a node restarts, the first to claim wins.** The node remembers nothing, so a host that is slow to reconnect can lose its ground to a newcomer. Candidate fix: the node signs a receipt for a claim, and honours the earliest receipt shown to it for a while after it starts.
2. **One block per identity holds per node.** With two or more nodes, two devices of one identity can each hold a block at a different node. A single device releases before it claims elsewhere, but that is its client's manners and no node checks it: a device that does not release holds one block at each node, and a client connected to several of those nodes shows only one of them.
3. **When the node that arbitrates a cell is down, the blocks in that cell are down**, although their hosts are online. The hosts wait and claim again when it is back. Should the next node in the hash order take the cell over meanwhile?
4. **A peer sees a cell's blocks only if it is connected to the node that arbitrates that cell.** Fine while every client connects to every node of a short list.
5. **Nothing limits how often a peer claims.** Each change of a block is sent to everybody in view at the next flush. A host that moves its block away and back also makes every client near it leave and ask again, once in five seconds at most (decision 29).
6. **Content is fetched and not yet run.** A visitor is admitted and linked to the host (decisions 28 to 31), fetches the host's manifest and blobs (decisions 37 to 40) and draws a placeholder box for each entity. No blueprint's code runs yet.
7. **Nothing limits how many blocks a peer is told of.** A cell holds up to 144 of the smallest, so a view of 25 cells holds up to 3600, each 88 bytes on entry and an entry in the node's memory per viewer. Candidate: tell a peer of the nearest few hundred only.

## Open questions on visiting (2026-12-13)

1. **A visitor's poses reach the host at the rate interest gives them,** which is the slow trickle (one a second) when the host's avatar is far from its block. A host that runs scripts for its visitors will want them at full rate.
2. **A device that vanishes keeps its visitor's place** until its session at the node runs out (ten seconds), as it keeps a claim.
3. **Nothing limits how often a peer asks to visit or leaves.** Each change tells the host at once and changes who is introduced at the next flush.
4. **The 8 m and 12 m distances are the client's own choice,** and the same for a block of 2 m and one of 60 m. Decision 19 speaks of a threshold outside which a visitor sees a static preview; whether that is this distance is not decided.
5. **A visit asked for after the node ended one waits five seconds,** like a refused one, although the block may be there again at once (a host that releases and claims again in one breath). The same five seconds are what keeps a host that flaps its claim from making a crowd open and close links, so the two pull against each other.
6. **A host cannot turn a visitor out, and the node cannot tell whether a visitor ever linked.** Any peer within view of a block (up to about 190 m) can take a place and keep it for as long as its session lasts, so a handful of idle sessions can fill a block for good. Candidate fix: a message by which the host dismisses one visitor through the node, which then refuses that peer for a while; the host's client would use it for a visitor whose link never joins. It keeps decision 28: the host still opens no link just to refuse.
7. **The cap counts devices, not people.** One identity with many devices takes many places.
8. **A full block among the four nearest keeps its place.** The client asks it again every five seconds and never asks a free block a little farther off. It only shows with more than four blocks within 8 m. Candidate: rank a block that has refused behind those in reach that have not.

## Open questions on content (2026-12-14)

1. **Nothing limits the size of a host's folder** beyond the manifest's own limits, which allow 2048 blobs of 16 MiB. A visitor refuses a scene over its own budget (32 MiB in the page), so a host over it is simply not seen.
2. **A pose waits behind one bulk message** (decision 40), and the first transfer on a link stalls once while the connection finds its speed. A smaller bulk message would shorten the wait and cost more of them.
3. **A host is not limited in how often it points at a new manifest,** and a visitor follows every one.
4. **A host that broke the protocol is not remembered.** The link is closed and the next visit starts clean.
5. **The chunks of an unfinished blob are dropped when the link closes,** so a visitor who steps out and back fetches that blob from its start. Finished blobs are kept.
6. **A folder edited file by file is served in between,** once for each state the watcher sees. The watcher goes by a file's length and time of change, once a second, so an edit that keeps both is missed. A file is checked for being a plain file and then opened, and something that swaps it for a link in between is not caught; only the host's own machine can do that.
7. **Neither the manifest nor `scene.json` carries a version,** and the protocol's version number did not change when the bulk channel was added. Fine while nothing is deployed; the next change to either needs one.
8. **Late answers to a cancelled request are not bounded** by anything but the four requests a link may have open.
9. **Not seen working yet:** a real phone, headset, Safari or Firefox; the tests of the browser's client compiled to WASM; content among thousands of clients.

## Open questions on blueprint code (2026-12-14)

1. **Text.** With no textures a sign carries its own font, about 36 vertices a letter. A `text` call in the writer would fix that; no reference has one.
2. **Animated and skinned content.** A mesh is built once and stays as it is; content vertices carry no skeleton, so a figure in a block is a statue.
3. **Overdraw.** Vertex caps do not stop thousands of block-sized layers. Candidates: a cap on summed triangle area, and hiding the heaviest block when frames are slow.
4. **A visitor's failure never reaches the author.** The host sees only its own check. A device slower than the backstop clock can show boxes for what the host passed.
5. **The host runs its engine natively,** so a fault in the interpreter is a fault in the host's process when it loads a folder somebody else wrote.
6. **The host and a visitor run different engines.** The host's is the narrower one, so what it passes should run at a visitor, but nothing proves it for every module. A visitor's budget is a clock, so a slow device can show boxes for what a fast one draws.
7. **The sandboxed frame has not been run on a headset or a phone,** nor during a VR session. It held in desktop Chromium, Firefox and WebKit as a prototype, and as built in Chromium only. Where a browser runs the frame on the page's own thread, a module that floods refused imports can delay the page by tens of milliseconds.
8. **A hostile block can crash the tab of whoever walks past,** once for each host identity, since visiting is automatic. The page keeps a mark for a host while it builds for it, and for ten minutes after a pass it had to end by force; a module that stays quiet inside one call for longer than that and then takes all memory gets past the mark. A page that starts cannot tell a crashed tab from an open one, so a second tab skips the hosts the first tab holds a mark for.
9. **Avatars are still written with their own writer.** The base humanoid comes out the same on the content writer (tried in a prototype), so the two can become one.

## Open questions on avatars (2026-12-13)

1. **How a generated avatar reaches other people.** Candidates: send the code and run it in each visitor's render sandbox (decision 19 already describes one); or send the finished mesh, addressed by hash like other content. Nothing is sent yet: everybody draws the base humanoid.
2. **Limits on a generated avatar** (vertices, bounds, cost to build), and what a visitor sees when one is over them. Presumably the base humanoid.
3. **Animations and emotes over the network.** Animations are local code today, and nothing says "this person is waving".
4. **Height.** The base humanoid's eyes are at 1.6 m and the desktop camera and the bots are set to match. A headset wearer of another height will crouch or float until avatars are scaled to the person.
5. **Teleports** are drawn as a fast slide; blockspace sends a teleport counter with each pose.

## Deferred

Voice, spawn point, map and friends, incentives for node operators beyond volunteering, moderation beyond muting or shutting out a person locally, pinning content while offline, any blockchain, crowds beyond the nearest N peers, licence.
