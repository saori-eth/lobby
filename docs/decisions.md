# Decisions

Agreed on 2026-12-13.

## Principles

- Prefer time-tested patterns from the codebases in `ref/` and say so when deviating.
- Do not monetize users. Nodes must stay cheap enough that volunteers and communities can run them.

## World and nodes

1. **World shape:** one continuous flat plane (Tron-style) with a 2D cell grid.
2. **Node membership:** a known, configured list of nodes in v1. The protocol is designed so membership can open later: peers sign everything and clients connect to two or more nodes.
3. **Node state:** soft only (who is in which cell, bubble claims, how to reach each peer). Clients re-announce it, so a dead node loses nothing.
4. **Relaying:** nodes forward traffic for peer pairs that cannot connect directly, with a cap per peer.
5. **Abuse:** weak limits in v1 (claims per internet address at the node, and known operators can ban). Identity cost (payment, stake, invitation) is deferred.

## Identity

6. **Root key:** ML-DSA plus ed25519, both signatures must verify. Chosen now because identity is the key, so changing key type later means building key rotation, which Nostr never managed.
7. **Device keys:** the root key signs rarely. It signs a separate key per device or session, so a host machine and a headset can share one identity.

## Bubbles

8. **Lifetime:** content exists only while its owner is online, and the owner hosts the area where it is served.
9. **States:** packed while the owner moves, placing (preview only, scripts off, no claim held), live. Follows the `MOVING` mode in `ref/hyperfy/src/core/entities/App.js`.
10. **Limits:** one live bubble per key, capped footprint and height, no stacking.
11. **Collisions:** the earlier claim wins, an expansion fails if it would overlap, and the node that owns the cell arbitrates. Bubbles keep a minimum gap.
12. **Visitor cap:** each bubble advertises a maximum number of visitors, set by the host's measured upload.
13. **Entity confinement:** in v1 a bubble's scripted entities (a ball, a projectile, an NPC) cannot leave its box. Avatars are not bubble entities: each client is the authority for its own avatar everywhere, and an owner can walk out of their own bubble while it stays live.

## Clients

14. **Primary client:** the browser, with WebXR as the long-term focus. Desktop controls are a second-class emulation of XR input, like VRChat on desktop.
15. **Hosting in v1:** only the headless native client hosts. The browser is a visitor.
16. **Building:** a coding agent works in the host's bubble folder and drives the host through a CLI (validate, reload, logs). The human watches the result live as a visitor.

## Scripts

17. **Logic:** runs on the host and is authoritative, written in TypeScript or JavaScript. Scripts branch on `world.isHost`, the equivalent of Hyperfy's `world.isServer`.
18. **Render code:** runs in each visitor's browser with low-level GPU access (shaders, buffers, draw calls). The worst it may do is crash the tab.
19. **Render sandbox constraints:** isolated from the identity key, drawn into the shared graphics context clipped to the bubble's box, and unloaded by the visitor's client when it blows the frame budget. Outside the threshold a visitor sees a cheap static preview.

## Avatars

20. **One base humanoid:** everybody has the same body until they bring their own: a plain adult form with no face, clothes or hair, drawn as a shadow with a lit edge in a colour taken from the person's identity. There is no built-in wardrobe and there are no options to pick from. (Decided 2026-12-13, after a blocky Roblox-style figure with clothes and hair was tried and dropped: a half-styled default with arbitrary variations is worse than a neutral one.)
21. **Custom avatars are generated, not chosen:** a person who wants to look like something has their coding agent write the avatar. There are no model files; an avatar is code that writes vertices through the mesh writer, as the base humanoid itself is written. The method follows `ref/swing` (lofted cross-sections, weights from position), but none of its character designs or painted style.
22. **One skeleton is the contract:** every avatar is bound to the same joints, the VRM humanoid's (required bones plus chest and neck), resting in a T-pose in which every joint is unrotated. An animation is code that turns those joints, so any animation works on any avatar. The head and tracked hands from the network pose override the animation; a desktop sends no hands.

## Bubble claims

Made while building claims on 2026-12-13, to fill in decisions 10 and 11. Not yet confirmed; the rules themselves are specified in `crates/proto`.

23. **A bubble's box:** upright, standing on the ground, measured in whole metres. It lies inside one 64 m cell of the world's grid and keeps 2 m from each of the cell's edges. So the largest bubble is 60 by 60 m (and up to 64 m tall), bubbles in neighbouring cells are always at least 4 m apart, and the node that arbitrates a cell can decide every claim in it without asking another node. The price is that a bubble cannot straddle a cell line: the lines are the streets.
24. **Which node arbitrates a cell:** rendezvous hashing of the cell over the world's node list (decision 2), so every node and every host must hold the same list. Adding or removing a node moves only the cells that node gains or loses.
25. **A bubble is named by its host**, the device that serves it. An identity has one bubble, whichever of its devices hosts it.
26. **A claim is soft state:** it is decided the moment it arrives (that order is "earlier"), kept for as long as the host's session lasts, and forgotten with it. A host whose session was lost claims again when it is back.
27. **Who is told of a bubble:** every peer standing in the bubble's cell or within two cells of it, by the node that arbitrates the cell. That is every bubble within 128 m. Two cells is the node's setting, not the protocol's.

## Visiting a bubble

Made while building visits on 2026-12-13, to fill in decision 12. Not yet confirmed; the rules themselves are specified in `crates/proto`.

28. **A visitor asks the node, not the host.** A peer that comes near a bubble asks the node that arbitrates it for a visit. The node admits it or refuses it, tells the host, and keeps the two introduced so that they open a direct link. A host therefore never has to open a link just to turn somebody away, and its own avatar can be anywhere.
29. **The node applies the visitor cap,** in the order visitors arrive. Nobody is turned out to make room, nor when a host lowers its cap. A peer refused because a bubble is full asks again every five seconds while it stays near, and no client asks for the same bubble more than once in five seconds, whatever happened in between.
30. **A client visits what its avatar is near, without being asked:** it asks at 8 m from a bubble's box and leaves at 12 m, and visits the four nearest when more are in reach, counting the ones it already visits as 4 m nearer than they are so that it does not swap between two at equal distance. The protocol's own limit is eight bubbles at once for one peer.
31. **A visit is soft state like a claim:** it lasts until the visitor leaves or its session ends, the host gives up or loses its claim, or the visitor is out of view of the bubble. It carries over when the host moves or resizes its bubble, as long as the visitor is still in view of it.
32. **A client believes a bubble only from the node that arbitrates its cell** (decision 24). What any other node lists there is not shown and not visited, so one bad node cannot redraw the world's bubbles or catch the visits meant for them. A client that was given no node list takes what it is told.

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
7. **Not limited yet:** signal rate between introduced peers, unauthenticated connections per address, and how many peers or bubbles a hostile node can list to a client.
8. **Certificates last 24 hours in the bot and are not renewed.**
9. **Interest recomputation is the part that scales worst:** 3.7 ms per flush at 600 clients, 14.7 ms at 2000.
10. **The ML-DSA crate has never been independently audited** (its own README says so).

## Open questions on bubbles (2026-12-13)

1. **After a node restarts, the first to claim wins.** The node remembers nothing, so a host that is slow to reconnect can lose its ground to a newcomer. Candidate fix: the node signs a receipt for a claim, and honours the earliest receipt shown to it for a while after it starts.
2. **One bubble per identity holds per node.** With two or more nodes, two devices of one identity can each hold a bubble at a different node. A single device releases before it claims elsewhere, but that is its client's manners and no node checks it: a device that does not release holds one bubble at each node, and a client connected to several of those nodes shows only one of them.
3. **When the node that arbitrates a cell is down, the bubbles in that cell are down**, although their hosts are online. The hosts wait and claim again when it is back. Should the next node in the hash order take the cell over meanwhile?
4. **A peer sees a cell's bubbles only if it is connected to the node that arbitrates that cell.** Fine while every client connects to every node of a short list.
5. **Nothing limits how often a peer claims.** Each change of a bubble is sent to everybody in view at the next flush. A host that moves its bubble away and back also makes every client near it leave and ask again, once in five seconds at most (decision 29).
6. **No content is served yet.** A visitor is admitted and linked to the host (decisions 28 to 31), and nothing is sent on that link but poses.
7. **Nothing limits how many bubbles a peer is told of.** A cell holds up to 144 of the smallest, so a view of 25 cells holds up to 3600, each 88 bytes on entry and an entry in the node's memory per viewer. Candidate: tell a peer of the nearest few hundred only.

## Open questions on visiting (2026-12-13)

1. **A visitor's poses reach the host at the rate interest gives them,** which is the slow trickle (one a second) when the host's avatar is far from its bubble. A host that runs scripts for its visitors will want them at full rate.
2. **A device that vanishes keeps its visitor's place** until its session at the node runs out (ten seconds), as it keeps a claim.
3. **Nothing limits how often a peer asks to visit or leaves.** Each change tells the host at once and changes who is introduced at the next flush.
4. **The 8 m and 12 m distances are the client's own choice,** and the same for a bubble of 2 m and one of 60 m. Decision 19 speaks of a threshold outside which a visitor sees a static preview; whether that is this distance is not decided.
5. **A visit asked for after the node ended one waits five seconds,** like a refused one, although the bubble may be there again at once (a host that releases and claims again in one breath). The same five seconds are what keeps a host that flaps its claim from making a crowd open and close links, so the two pull against each other.
6. **A host cannot turn a visitor out, and the node cannot tell whether a visitor ever linked.** Any peer within view of a bubble (up to about 190 m) can take a place and keep it for as long as its session lasts, so a handful of idle sessions can fill a bubble for good. Candidate fix: a message by which the host dismisses one visitor through the node, which then refuses that peer for a while; the host's client would use it for a visitor whose link never joins. It keeps decision 28: the host still opens no link just to refuse.
7. **The cap counts devices, not people.** One identity with many devices takes many places.
8. **A full bubble among the four nearest keeps its place.** The client asks it again every five seconds and never asks a free bubble a little farther off. It only shows with more than four bubbles within 8 m. Candidate: rank a bubble that has refused behind those in reach that have not.

## Open questions on avatars (2026-12-13)

1. **How a generated avatar reaches other people.** Candidates: send the code and run it in each visitor's render sandbox (decision 19 already describes one); or send the finished mesh, addressed by hash like other content. Nothing is sent yet: everybody draws the base humanoid.
2. **Limits on a generated avatar** (vertices, bounds, cost to build), and what a visitor sees when one is over them. Presumably the base humanoid.
3. **Animations and emotes over the network.** Animations are local code today, and nothing says "this person is waving".
4. **Height.** The base humanoid's eyes are at 1.6 m and the desktop camera and the bots are set to match. A headset wearer of another height will crouch or float until avatars are scaled to the person.
5. **Teleports** are drawn as a fast slide; blockspace sends a teleport counter with each pose.

## Deferred

Voice, spawn point, map and friends, incentives for node operators beyond volunteering, moderation beyond local block and mute, pinning content while offline, any blockchain, crowds beyond the nearest N peers, licence.
