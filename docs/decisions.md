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
7. **Not limited yet:** signal rate between introduced peers, unauthenticated connections per address, and how many peers a hostile node can introduce.
8. **Certificates last 24 hours in the bot and are not renewed.**
9. **Interest recomputation is the part that scales worst:** 3.7 ms per flush at 600 clients, 14.7 ms at 2000.
10. **The ML-DSA crate has never been independently audited** (its own README says so).

## Open questions on avatars (2026-12-13)

1. **How a generated avatar reaches other people.** Candidates: send the code and run it in each visitor's render sandbox (decision 19 already describes one); or send the finished mesh, addressed by hash like other content. Nothing is sent yet: everybody draws the base humanoid.
2. **Limits on a generated avatar** (vertices, bounds, cost to build), and what a visitor sees when one is over them. Presumably the base humanoid.
3. **Animations and emotes over the network.** Animations are local code today, and nothing says "this person is waving".
4. **Height.** The base humanoid's eyes are at 1.6 m and the desktop camera and the bots are set to match. A headset wearer of another height will crouch or float until avatars are scaled to the person.
5. **Teleports** are drawn as a fast slide; blockspace sends a teleport counter with each pose.

## Deferred

Voice, spawn point, map and friends, incentives for node operators beyond volunteering, moderation beyond local block and mute, pinning content while offline, any blockchain, crowds beyond the nearest N peers, licence.
