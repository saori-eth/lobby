//! The client as a state machine with no I/O.
//!
//! [`Client`] is the peer's side of the protocol in `mv-proto`, written "sans-IO" in the way of
//! str0m and quinn-proto: it owns no socket, thread or clock. An opt-in relay handshake
//! uses fresh platform randomness through Snow. The caller feeds it
//! what happened (a node sent this, a link opened, the avatar moved) together with the current
//! time, and drains [`ClientOutput`]s that say what to send and which links to open or close.
//! The same code therefore runs over real WebSocket and WebRTC, inside a simulator, and in a
//! browser.
//!
//! # How to drive it
//!
//! 1. Call the method for each thing that happens. Every method takes `now_ms`, Unix time in
//!    milliseconds. The clock may be set back: what is left of every wait stays what it was.
//! 2. After every call, drain [`Client::poll_output`] until it returns `None` and act on each
//!    output in order. When using [`Client::start_relay`], also drain [`Client::poll_relay`]
//!    after the node outputs so the last confirmation precedes any application data.
//! 3. Call [`Client::tick`] no later than [`Client::next_deadline_ms`]. Ask for the deadline again
//!    after every call, because any call can move it.
//!
//! # What it keeps
//!
//! * Per node connection ([`NodeSlot`]): where sign-in stands and in which version, when the node
//!   last said anything, its [`SessionParams`], when and where the client last announced, and the
//!   peers that node currently lists, each with the version it speaks. This follows the relay
//!   pool in rust-nostr (`nostr-sdk/src/pool` and `relay`): each relay keeps its own status and
//!   its own view, and the pool merges the views.
//! * Per introduced peer: the merged `receive` and `send` flags, where its link stands, the
//!   signalling counters for that pair, what the client and the peer have left to send each
//!   other of [`PeerReliable::Program`], and once joined the pose cadence, the latest pose and
//!   the `Program` messages that wait to be sent (see *Programs* below).
//! * The blocks each node currently lists, merged the same way, and the block the application
//!   wants to host with where its claim stands at each node (see *Hosting* below).
//! * The blocks it visits, is asking to visit or waits to ask for, with where each stands at each
//!   node, and when hosting, its own visitors (see *Visiting* below).
//!
//! A peer is *introduced* while any signed-in node lists it, and forgotten when none does, so
//! memory is bounded by what the nodes currently list. The same goes for blocks. Two things
//! are kept beyond that, each for a time and no longer. About a block that is no longer listed
//! it is when a node may next be asked for a visit to its host, which is dropped when the time has
//! passed or the connection has ended. About a peer that is no longer introduced it is what the client and the peer had
//! left to send each other of [`PeerReliable::Program`], which is dropped when all of it would
//! be there again, twelve seconds later at the most, and is kept for no more than
//! [`PROGRAM_PEERS_REMEMBERED`] peers at once (see *Programs* below).
//!
//! # Versions
//!
//! The client offers each node [`NODE_VERSION`] and speaks with it what was offered
//! ([`Client::node_version`]). A node that rejects that ends the connection as
//! [`NodeLostReason::Older`], and the next connection to the same node offers one version less, but
//! never less than [`mv_proto::NODE_VERSION_OLDEST`]. A connection that begins any other way offers the
//! newest again, so a node that was updated is spoken to in its new version as soon as it is back. While
//! the oldest is the newest, as in release 1, a node of another version is offered the same again, with
//! the usual waits, until it is updated. In a session of a lower version the client would send nothing
//! that a higher one added, and take it for a protocol error from the node.
//!
//! What two peers speak with each other is another number ([`PEER_VERSION`]), which each node that
//! introduces a peer tells ([`Client::agreed_version`]).
//!
//! # Nodes that fall silent
//!
//! A node says something every few seconds ([`NodeToClient::Alive`]). The client takes a
//! connection on which it has heard nothing for [`mv_proto::NODE_SILENT_MS`] for dead and ends it
//! ([`NodeLostReason::Silent`]). Only time in which the client itself was running counts: after more
//! than five seconds without a call (a page in the background, a machine that slept) the silence
//! of every node begins afresh. That is why [`Client::next_deadline_ms`] never lies far ahead while such
//! a node is connected.
//!
//! # Hosting
//!
//! [`Client::claim`] says which box the application wants as its block, and the client then keeps
//! that claim standing for as long as it can. Two nodes arbitrate each district, its first and its
//! second ([`mv_proto::district_nodes`]), and the client claims at both
//! ([`ClientToNode::Claim`] has the rules), so that the block outlives either. A node forgets a claim
//! with the session that made it, so the client claims again every time it signs in. To know which
//! two nodes arbitrate a district the client needs the world's list of nodes ([`Client::set_world`]); the
//! nodes it happens to be connected to are not enough, since the one it needs may be the one that is
//! down.
//!
//! * **Until the claim is live** the client asks the second node, and once that has granted the claim
//!   or is passed over, the first. Once that has granted it or is passed over too, the claim is live
//!   if either granted it ([`ClientEvent::BlockLive`]). A node is passed over when the client has not
//!   been signed in to it for [`CLAIM_AWAY_MS`], counted from the claim or, if the client was signed in to
//!   no node then or has been since, from when it was signed in to any again; when it leaves the claim unanswered for
//!   [`CLAIM_UNANSWERED_MS`]; and when it answers [`ClaimRefusal::NotOwner`]. While neither has granted
//!   it, the client goes on waiting for one that can.
//! * **A refusal before that** for any other reason, from either node, ends it
//!   ([`ClientEvent::BlockRefused`]), and the client releases what the other has granted. All clients ask
//!   in the same order, so of two that want the same ground at the same moment one gets it at both
//!   nodes and the other is refused, and nobody is shown a block that then goes away.
//! * **While it is live** it stays so for as long as either node holds it, and the loss of one says
//!   nothing to the application. The client claims at the one that does not hold it as soon as it is
//!   signed in there, and [`CLAIM_RETRY_MS`] after each refusal. If the first node has refused it for
//!   [`CLAIM_CONTESTED_MS`] on end because somebody else has the ground or the identity's place, the
//!   client gives the block up at both ([`ClientEvent::BlockRefused`]): peers believe the first (see
//!   *Whose word about a block counts*). What the second refuses never ends a live claim.
//! * **Two devices of one person** may have one block between them, and a node sees to that only among the
//!   claims made at itself. Where their districts have the same two nodes the other way round, each device asks
//!   first the node that the other asks last. If both claim at the same moment both are refused, and an
//!   application that claims again must not wait the same time on every device. And if one got its block at its
//!   first node alone while that node was out of reach of the other device, and the other likewise, both
//!   keep their blocks from then on: to each the one that refuses it is the second.
//! * **When neither node holds it any more**, because the sessions are lost, the application hears
//!   [`ClientEvent::BlockSuspended`] and everything begins as with a claim that was just made.
//! * **A node that says [`ClaimRefusal::NotOwner`]** has a list of nodes other than the client's. It may
//!   take the client's later, so it is asked again after [`CLAIM_NOT_OWNER_RETRY_MS`]. Meanwhile it is
//!   passed over. Once every node the client would claim at has said so the claim is refused.
//! * **A change of the box** within the district, or of the visitor cap, goes the same way: second, then
//!   first, then live. Meanwhile each node holds the old or the new, and the visitors stay. If one
//!   refuses, the one that had granted the change is asked for the block as it was, and that is what
//!   [`Client::hosting`] shows again. [`Client::hosting`] also says which of the two nodes hold the block.
//!
//! In a world of one node that node is the first of every district and there is no second.
//!
//! # When the world's list of nodes changes
//!
//! The list may change at any time ([`Client::set_world`]), and everybody takes the new one at a moment of
//! their own. So for some minutes there are some who go by the old list and some who go by the new one.
//! Where the two differ by one node, they share one of the two nodes of every district. What the client does
//! keeps everybody served meanwhile, whichever list they have:
//!
//! * **The block it hosts stays live.** The client claims at a node that is one of the two now and
//!   does not hold the block, as at any node that does not hold a live block. A node that is one of the
//!   two no longer is asked nothing more, but it goes on holding the block for those with the old list:
//!   the client releases it there [`WORLD_GRACE_MS`] after the change, and not before one of the
//!   present two holds the block. It is released sooner when the box changes, since that node would go
//!   on telling of the old one. If the node becomes one of the two again nothing has happened.
//! * **A claim that is not live yet** settles by the new list. A refusal by a node that is not one of the
//!   two any more counts for nothing.
//! * **Blocks** count by the new list at once. One that is listed by a node that counts before
//!   and by one that counts after does not go away in between.
//! * **Visits** are asked of the nodes that count now. A visit a node has admitted whose word does not
//!   count any more goes on there until one that counts has admitted the client, as long as the
//!   block is still to be seen at all. Then it is left, and the application hears nothing of it.
//! * **A node that is off the list** is leaving. Nothing it lists counts, and the client begins no relay
//!   there ([`Client::relay_routes`]), but follows a peer that does. What is under way goes on. The
//!   connection ends [`WORLD_GRACE_MS`] after the change ([`NodeLostReason::Removed`]), or once no open
//!   relay runs over it any more and it is not the only node that holds the client's block, if that is
//!   later, and [`WORLD_LEAVING_MS`] after the change in any case. If it is back on the list before that
//!   nothing has happened. The caller does not connect to it again while it is off the list.
//!
//! An empty list means that the list is not known, and takes nobody off it.
//!
//! # Areas, and which nodes to connect to
//!
//! A world may hand rectangles of districts, its areas, to some of its nodes, each with rules of its own
//! for the blocks in it (see [`World`]). Then two of an area's nodes arbitrate each of its districts, and
//! two of the other nodes each district of open ground. Everything above holds as it is: the client only
//! asks the world which two nodes arbitrate a district ([`World::district_nodes`]), whether a box keeps the
//! rules of its district ([`World::check`]: a claim that does not is refused before it is sent, and a block
//! or preview a node lists that does not, does not count), and how much ground two blocks of one district
//! leave between them ([`World::clear`]).
//!
//! The caller keeps connected the nodes of [`Client::wanted_nodes`], and only those, give or take a while.
//! In a world with no areas that is every node, as it always was. In one with areas it is the nodes of the
//! districts around the avatar, within [`PRESENCE_M`], which tell it of the people and blocks it may meet,
//! besides the nodes of its own block, of its avatar file and of its visits. When the caller closes a connection because its node
//! is no longer wanted it reports that with [`Client::node_disconnected`], and the node is lost as any other:
//! what it listed goes, unless another lists it too.
//!
//! # Previews from afar
//!
//! The previews of districts farther away than that come over plain HTTP, by tiles of 4 × 4 districts
//! ([`SkylineTile`]), from the nodes that hold them, and never by a session. Once the client watches previews
//! ([`Client::watch_skyline`]) in a world with areas, it asks for each tile with a district within the radius
//! of the previews, of the first node of each such district ([`World::district_nodes`]) if the client keeps no
//! session with it (one of [`Client::wanted_nodes`] or connected), and of the district's second node as well
//! while the first's last fetch of that tile failed. It asks by [`ClientOutput::FetchSkyline`], and the caller
//! hands back the answer ([`Client::skyline_fetched`]) or that there was none ([`Client::skyline_fetch_failed`]).
//!
//! * A tile that comes into the radius is asked for at once, and then about every [`TILE_REFRESH_MS`] with the
//!   tag of what the client holds, so that a tile that has not changed costs no body; one in which the node
//!   said there is nothing, about every [`TILE_EMPTY_REFRESH_MS`]. One that leaves the
//!   radius is no longer asked for, and is forgotten once it is a tile farther away than the radius.
//! * A failed fetch is tried again after [`TILE_RETRY_MS`], doubling up to [`TILE_RETRY_MAX_MS`]; a node that
//!   does not serve tiles fails every time, and the client goes without its previews. At most
//!   [`TILE_FETCHES`] fetches are asked for at once, the nearest tiles first, and one that is not answered in
//!   [`TILE_FETCH_TIMEOUT_MS`] counts as failed.
//! * Once the client keeps a session with a node, the session sends its previews, and what the node said of its
//!   tiles is kept for [`TILE_HANDOVER_MS`] more and then forgotten.
//! * What a node said of a tile counts as what it sends in a session would: see the crate docs under *Whose
//!   word about a block counts*, and [`NodeToClient::Skyline`].
//!
//! In a world with no areas the client keeps a session with every node, and asks for no tile.
//!
//! # Avatar files
//!
//! A person's avatar may be a file, held for others by two nodes that its name chooses
//! ([`World::avatar_nodes`]; see `avatars.rs` in `mv_proto`). What the peers are told of it is the application's
//! affair ([`Client::set_about`]).
//!
//! **The person's own** ([`Client::set_avatar`]). The client offers it to the two nodes as soon as each has said that
//! it holds any ([`NodeToClient::Avatars`]), on every new connection, and whenever the file or the world's list
//! changes. It keeps the file, and sends it to a node that asks for it, at once or at any time later: a node may lose
//! it. The parts go out one every [`AVATAR_PART_EVERY_MS`], to one node after the other. A refusal that may pass is
//! followed by another offer, and one that will not ends the matter for that connection. The two are among
//! [`Client::wanted_nodes`]. When to tell the others of the file [`ClientEvent::AvatarReady`] says: whoever hears of it
//! before a node has it finds it at none. A node that is no longer one of the two keeps the file it has, for those who
//! still go by the old list, but another file is not left there.
//!
//! **Somebody else's** ([`Client::want_avatar`]). The client says from where to fetch it
//! ([`ClientOutput::FetchAvatar`]), and checks what comes ([`Client::avatar_fetched`]).
//!
//! * It asks one place after another, the next as soon as one has failed: the first node's cache if it named one, the
//!   first node, the second node's cache, the second node. A node that said it holds none, or that is of a version
//!   without avatar files, is left out. One the client was never connected to is asked itself.
//! * When none gave the file it says so ([`ClientEvent::AvatarMissed`]), since the application may have another way to it.
//!   It begins again after [`AVATAR_RETRY_MS`], doubling up to [`AVATAR_RETRY_MAX_MS`], and at
//!   once when the world's list changes or one of the two nodes welcomes the client.
//! * A place that gives no answer, or an error that is not about the one file, is asked for nothing for
//!   [`AVATAR_REST_MS`], doubling up to [`AVATAR_REST_MAX_MS`], so that one that is down does not hold up every file.
//!   A 5xx of a cache is about the one file, which it could not get from its node: it is asked for the next all the same.
//!   One that gives other bytes than the file's, as many as the file has, rests that longest time at once. One that
//!   gives more or fewer is only passed over: whoever named the file may have said a wrong length. A node that welcomes the client is
//!   asked again, and its cache too.
//! * At most [`AVATAR_FETCHES`] are under way at once, those that have waited longest first, and one that is not
//!   answered in [`AVATAR_FETCH_TIMEOUT_MS`] counts as failed.
//!
//! # Blocks far away
//!
//! A node tells of the nearest blocks on its connection, and keeps its answers short. Which blocks there are out to
//! several kilometres comes from lists over HTTP ([`BlockList`](mv_proto::BlockList), whose module docs in `mv_proto`
//! have the endpoint), once the application wants to know it ([`Client::watch_blocks`]).
//!
//! * Of every tile with a district within the radius the client wants the list of the district's first node. While that
//!   does not answer or is of a version without lists, it wants the second's as well, until the first's is here again.
//!   What a node said last goes on counting until it says something else.
//! * It asks for the index of a region at once, and then about every [`TILE_REFRESH_MS`], or every
//!   [`TILE_EMPTY_REFRESH_MS`] where there was nothing. A list it fetches when an index names one that it does not have,
//!   the nearest first. At most [`LIST_FETCHES`] of both are under way at once ([`ClientOutput::FetchList`],
//!   [`Client::list_fetched`]).
//! * Of a node with a cache it asks the cache first, and the node itself if that fails. An index from a cache that is
//!   more than [`LIST_STALE_MS`](mv_proto::LIST_STALE_MS) old is not believed. Two nodes that name the same list are
//!   asked for it once. Places that fail are left alone as with avatar files, and what no place gave is asked for again
//!   after [`TILE_RETRY_MS`], doubling up to [`TILE_RETRY_MAX_MS`].
//! * [`ClientEvent::FarBlock`] tells of every block that is known in whatever way. What nodes send on a connection counts
//!   more than a list, which is up to two minutes old: a block that such a node takes back is gone at once, and lists that
//!   still have it are not believed about it for [`LIST_GONE_MS`]. One that only went out of the node's view stays.
//!
//! # Visiting
//!
//! The client visits the blocks its avatar is near, without being asked: when the avatar comes
//! within [`ClientConfig::visit_enter_m`] of a block's box it sends [`ClientToNode::Visit`] to
//! the nodes that list the block, and when it has gone [`ClientConfig::visit_leave_m`] away it
//! sends them [`ClientToNode::Leave`]. [`ClientEvent::VisitStarted`], [`ClientEvent::VisitRefused`] and
//! [`ClientEvent::VisitOver`] say how each visit goes, and [`Client::visits`] where each stands.
//!
//! * **Standalone hosts.** A [`NodeToClient::VisitingDirect`] grant for a requested visit means
//!   the link in the following introduction goes to the host itself and through no node: over a WebSocket
//!   at the host's own address if it has one and the two speak [`mv_proto::SOCKET_VERSION`], over WebRTC
//!   otherwise (see [`Signal`]). Both sides can learn the other's address before the avatar enters. The
//!   driver checks [`Client::direct_only`] and [`Client::agreed_version`] on every attempt.
//! * **Where to measure.** With [`VisitDistance::Box`] the avatar must actually reach the box's
//!   vicinity, including in flight. With [`VisitDistance::GroundAhead`] the client asks early
//!   for an avatar that is on its way over the ground: one that will come within
//!   `visit_enter_m` in the next [`VISIT_AHEAD_S`], at the velocity of its pose, counts as there
//!   already. One that only stands somewhere takes no place in a block farther away than that.
//!   A visit that began with the avatar farther away than `visit_enter_m` is left when the avatar
//!   has gone `visit_leave_m - visit_enter_m` farther away than the nearest it has been since, and
//!   not before it is `visit_leave_m` away. Otherwise one that slows down on its way would lose the
//!   visit, and could ask for it again only `visit_retry_ms` later. One that goes past leaves as
//!   near the block as ever.
//! * **At both nodes.** Two nodes arbitrate the block's district, and the client asks each one it is
//!   signed in to whose listing of the block counts (see *Whose word about a block counts* below).
//!   It is a visitor while either has admitted it: the first to do so starts the visit
//!   ([`ClientEvent::VisitStarted`]) and the last to end it, or to be lost, ends it
//!   ([`ClientEvent::VisitOver`]). What happens at one node while the other has admitted the client
//!   the application does not hear of. A visit is refused ([`ClientEvent::VisitRefused`]) when every
//!   node that was asked has refused, for the reason the first node of the district gave if it was asked.
//! * **The link to the host.** While the client is a visitor the node keeps it and the host
//!   introduced, whether or not either was selected for the other (see [`PeerUpdate`] and
//!   [`ClientToNode::Visit`]). Where neither was, that is a [`PeerUpdate`] with both flags false:
//!   the peer counts as introduced like any other, its link is opened and kept, and poses go to
//!   it at the slowest interval. The one exception is a host whose box the avatar is at: with
//!   [`ClientConfig::host_pose_m`] set, as it is by default, poses go to that host at the
//!   fastest interval whatever the flags are (see [`PeerDatagram::Pose`]).
//! * **Which blocks.** Near more blocks than [`ClientConfig::max_visits`], the client visits the
//!   nearest by [`ClientConfig::visit_distance`]. When
//!   the nearest are chosen, a visit the client holds at any node (asked for and not answered
//!   yet, or admitted) counts as `visit_leave_m - visit_enter_m` nearer than it is. Without that,
//!   an avatar that sways a step between two blocks equally far away would leave one and ask
//!   for the other each time, and two hosts would lose and gain a visitor and a link each time.
//!   (A node gives a peer it has already introduced the same kind of advantage.) A visit
//!   that was refused, or that waits to be asked for, has no advantage: a block that comes
//!   nearer than it takes its place. It has no handicap either. While it stays among the nearest
//!   it keeps its place, so a full block is asked again and again while one that is a little
//!   farther off and has room is not asked at all. Whether a block is in reach at all is
//!   decided without that advantage.
//! * **How often it asks.** The client sends a node at most one `Visit` for a host in
//!   [`ClientConfig::visit_retry_ms`], counted from the last it sent it for that host, whatever
//!   happened in between: the block was unlisted and listed again, it moved away and back, the
//!   visit made way for a nearer one, the avatar left and came back. So a host
//!   that keeps giving up or moving its block cannot make everybody near it ask, leave and link
//!   again with every change. A node it has not asked for that host in that time is asked at once,
//!   and so is one it has just signed in to: what it was asked before went with the session.
//! * **How long it waits after a node said no.** The client waits `visit_retry_ms` likewise
//!   after every [`NodeToClient::VisitRefused`], also one that answers a visit it has left
//!   since, and after a node ends a visit, before it asks that node for that host again. A node ends a visit with
//!   [`NodeToClient::VisitEnded`], which counts for a visit the client was admitted to on that
//!   node, and by no longer listing the block (see [`NodeToClient::Blocks`]), which counts for
//!   a visit the client holds on that node. The two come in either order, and the wait counts
//!   from the first the client hears. Then the client asks again if the block is still listed
//!   and near. Meanwhile, unless the other node has admitted the client, the visit is shown as
//!   [`VisitStatus::Refused`] or [`VisitStatus::Waiting`]. Any other `VisitEnded` starts no wait: a
//!   refusal answers a `Visit` the client sent that node, but nothing shows that such a
//!   `VisitEnded` is that node's to send.
//! * **A node that answers out of turn.** An answer to a visit that was never asked for, or
//!   answers out of order, end the connection as a protocol error.
//! * **A node that does not answer.** The client leaves at most four times [`MAX_VISITS`] visits
//!   unanswered at one node, so that what it remembers of them is bounded. A visit beyond that
//!   waits and is asked for when an answer makes room. The connection is not ended: the count
//!   cannot tell a node that does not answer from one whose answers are on their way, which is
//!   all it takes when an avatar is moved from place to place within one round trip.
//!
//! A host learns who its visitors are from the nodes that hold its claim
//! ([`ClientEvent::VisitorJoined`], [`ClientEvent::VisitorLeft`], [`Client::visitors`]). A visitor at
//! either is one, joined when the first says so and gone when the last does or is lost. So there may be
//! more than the cap of the claim, since each node counts only those it admitted itself. As
//! [`NodeToClient::VisitorJoined`] rules, one that arrives while the node holds no claim for the
//! client is ignored: the node sent it before it heard the client's release, and the visit it
//! tells of ended with that release. One that arrives while the block already has as many
//! visitors at that node as the cap the node holds for it ends the connection as a protocol error: the node
//! admits nobody beyond the cap (see [`ClientToNode::Visit`]), so it never has cause to send it.
//!
//! # Whose word about a block counts
//!
//! Only the two nodes that arbitrate a district decide the claims in it and tell peers of them (see
//! [`ClientToNode::Claim`] and [`NodeToClient::Blocks`]). With the world's list of nodes set
//! ([`Client::set_world`]), the client holds every node to that: a [`Block`] listed by a node
//! that is neither the first nor the second of the district of its box does not count. The application is
//! not told of it, no visit is asked of that node for it, and whatever that node listed for the same
//! host before no longer stands either. Otherwise any node could put a block wherever it likes.
//!
//! That does not keep a node from hiding a block. The rule is about where a block is said to be and not
//! about whose it is, and the client shows one block for a host. In a world of three nodes or more, a node
//! that arbitrates neither place of a block's district can list the same host with a box in a district of which it
//! is the first. That counts as much as the true listing of the block's own first node, so it takes the
//! true one's place if the lying node is on a lower slot, and from any slot while the block's first node is
//! away and only the second lists it. The block is then gone from where it is, and the visit to it is over.
//! Nobody is sent to the liar for it unless they are near the box it made up. Nothing in what nodes say
//! shows the client which of the two is true.
//!
//! The two nodes do not talk to each other, so after one was down they may have granted the same
//! ground to two hosts. Then the first is believed: what the second lists does not count while the
//! first, if the client is signed in to it, lists a block of another host that is not
//! [clear of](BlockBounds::clear_of) it. Every client decides that in the same way.
//!
//! A block is named by its host, so the client shows one block for a host: as the first node
//! of its district describes it if that does, else as the second does, and of two that are equal in that
//! (the host is changing its district, or no list is set) as the one on the lowest slot does. The same
//! description from another node is no news, so a node that goes takes no block away that the other
//! still lists.
//!
//! The list may be set or changed while nodes are connected, and a node tells of a block once
//! and after that only of its changes. So the client remembers what each node lists, also where
//! that does not count, and goes by the list and by what the other nodes list as both are now.
//! When either changes, a listing that no longer counts is gone and a visit asked of that node is
//! left, and one that counts now is seen. A visit that node has admitted goes on for as long as
//! another node's listing of the block counts and none of those has admitted the client.
//!
//! With no list set the client cannot tell, and takes every block a node lists.
//!
//! # Content
//!
//! What is in a block (see [`PeerReliable::Scene`] and [`mv_proto::PeerBlob`]) is the business
//! of a second state machine that the caller runs beside this one. This client fetches, checks,
//! serves and remembers none of it. It does four things for the machine that does, and the
//! caller carries them from one to the other:
//!
//! * **`Scene` passes through unread.** [`Client::send_scene`] sends one to a joined peer, and
//!   one that a joined peer sends comes out as [`ClientEvent::PeerScene`]. The client does not
//!   ask whether the sender hosts a block or whether the receiver visits it, checks nothing
//!   about the manifest named, and keeps no scene: the rules on [`PeerReliable::Scene`] are the
//!   content machine's to follow.
//! * **The `blob` channel does not pass through at all.** The caller carries its messages
//!   between the transport and the content machine. What arrives on it before the peer's valid
//!   `Hello` is ignored like everything else from that peer (see [`mv_proto::PeerBlob`]), so
//!   the caller asks [`Client::is_joined`] and drops what comes from a peer that is not.
//! * **It says who is who.** A host serves a peer while the peer is joined and a visitor of its
//!   block, and a visitor acts on a scene while its sender is joined and the client is a
//!   visitor of its block. One of each pair comes over the link and the other from a node, in
//!   either order, and either can end and begin again while the other stands. The events tell
//!   each change as it happens: [`ClientEvent::PeerJoined`] and [`ClientEvent::PeerLeft`],
//!   [`ClientEvent::VisitorJoined`] and [`ClientEvent::VisitorLeft`],
//!   [`ClientEvent::VisitStarted`] and [`ClientEvent::VisitOver`]. [`Client::is_joined`],
//!   [`Client::is_visitor`] and [`Client::is_visiting`] say how the other half stands at that
//!   moment, so the caller need keep no record of its own. One call to the client changes each
//!   of the three at most once for one peer, so what they say after the call agrees with the
//!   events the call produced.
//! * **It closes a link for it.** [`Client::close_peer`] is for a peer the content machine
//!   caught breaking the rules of the `blob` channel. The link is closed and tried again later,
//!   as it is for a peer that sent something undecodable.
//!
//! # Programs
//!
//! A block's program talks between the host and each visitor in [`PeerReliable::Program`]
//! messages, whose payload only the engine at both ends reads. The client carries them and
//! keeps the rules on that message, so that the engine has none of them to keep:
//!
//! * **Who.** [`Client::send_program`] takes a payload only for a joined peer that is the other
//!   end of a visit: a visitor of the block this client hosts ([`Client::is_visitor`]), or the
//!   host of a block this client is a visitor of ([`Client::is_visiting`]). One that such a
//!   peer sends comes out as [`ClientEvent::PeerProgram`]. One from a joined peer that is not
//!   the other end of a visit at that moment is dropped unread: the other end heard of the
//!   visit before this one did, or has not heard yet that it ended. Nothing is held back for a
//!   visit that may begin.
//! * **Pace.** A payload that is taken waits in a queue for that peer, of at most
//!   [`PROGRAM_QUEUE_MESSAGES`] messages and [`PROGRAM_QUEUE_BYTES`] bytes, and is sent when
//!   the two rates of [`PeerReliable::Program`] allow it: at once if the peer has been sent
//!   little of late, otherwise by a later [`Client::tick`], which [`Client::next_deadline_ms`]
//!   counts in. So the engine may hand over a burst and the client spreads it out. The rate of
//!   bytes is [`PROGRAM_BYTES_PER_S`], 64 KiB a second.
//! * **Order.** Payloads go out in the order they were taken. A [`Client::send_scene`] for a
//!   peer that has payloads waiting takes its place behind them, so that a `Scene` and the
//!   `Program`s around it arrive in the order the caller gave them.
//! * **What is lost.** The queue is dropped when the link closes, and when the peer stops
//!   being the other end of a visit. Where the two peers visit each other's blocks, that is
//!   when the second of the two visits ends: the client cannot tell which visit a payload is
//!   for. A `Scene` that waited in the queue is not dropped with a visit: it is sent at once.
//! * **A peer that sends too much.** The client counts what each joined peer sends against the
//!   receiver's allowance of [`PeerReliable::Program`], whether or not the message is dropped.
//!   A message beyond it, or one with a payload longer than
//!   [`MAX_PROGRAM_PAYLOAD_LEN`], closes the link as undecodable bytes do.
//! * **What a new link does not start afresh.** Both counts, of what the client may send a
//!   peer and of what it takes from that peer, are kept for the peer's key and not for the
//!   link, as [`PeerReliable::Program`] has both ends keep them. They stand while the link is
//!   closed and fill for that time as for any other, and the next link to the peer goes on
//!   from them, and so does the next visit. A peer that was cut off for sending too much
//!   therefore finds on its next link only what the time since has filled. A link is opened
//!   again [`ClientConfig::link_retry_ms`] after it closed, by default two seconds, which is
//!   room for 120 messages and 128 KiB, and sooner with less room if the peer makes the offer.
//!   A peer that is new to the client has room for 720 messages and 768 KiB. However often a
//!   peer comes back, over any stretch of time the client takes from its key what the two
//!   rates give for that time and at most those 720 messages and 768 KiB besides.
//! * **Forgetting is no way round that.** When a peer is no longer introduced, the two counts
//!   are remembered under its key, unless every bucket is full and there is nothing to
//!   remember. They go on filling, and a peer that is introduced again goes on from them.
//!   [`Client::tick`] drops them once every bucket would be full, which is twelve seconds
//!   after the peer's last message at the latest and two after the client's own: from then on
//!   they say what the count for a new peer says. [`Client::leave`] remembers them in the same
//!   way. So that this is bounded whatever the nodes list and take away, the client remembers
//!   no more than [`PROGRAM_PEERS_REMEMBERED`] such peers. When one more is to be remembered,
//!   the one whose buckets would be full soonest is dropped instead, which is the one that
//!   gains the least by it. A peer can only get itself counted afresh that way while the
//!   client remembers as many other keys as that whose buckets are all further from full than
//!   its own. Each of those was joined to the client and sent it programs in its last twelve
//!   seconds, out of a whole allowance of its own, or was sent programs by the client in its
//!   last two.
//! * **A sender that starts afresh.** A client that is made anew remembers nothing, so it
//!   starts with a full count for a peer that may still hold the count of the client before
//!   it. That lets it send up to one burst more than the client before it could have: 120
//!   messages and 128 KiB, less what the rates give for the time nothing was sent in. What a
//!   receiver takes beyond a burst, its slack, is 600 messages and 640 KiB, five times that. So
//!   the peer takes five such bursts in a row, with no time between them, before it finds a
//!   bucket empty, and a client that was down for two seconds takes nothing of the slack at
//!   all. The same holds for a peer the client forgot the count of because it remembered too
//!   many.
//!
//! # Standing still
//!
//! Nearly all the client sends is poses, and somebody who stands still has nothing new to say. So
//! when the avatar has not really moved for [`QUIET_AFTER_MS`], a joined peer is sent its pose at
//! [`QUIET_INTERVAL_MS`] and no longer at the interval for the distance: the **quiet**. Each peer
//! has its own, and nothing but the rate changes. A peer whose interval is as slow as that anyway
//! never notices.
//!
//! * **Real movement** is [`STILL_M`] of the position, the head or a hand, [`STILL_DEG`] of turning
//!   of the head or a hand, or a hand that comes or goes. In the quiet it is measured from the pose
//!   the quiet began with, so one that drifts away slowly has moved in the end. What is less is
//!   not sent in the quiet.
//! * **Going quiet.** The avatar is sent at the full rate for `QUIET_AFTER_MS` from where it came
//!   to rest, so several poses say where that is and a lost one costs nothing. The last of them is
//!   the one the quiet is measured from, and it says that the avatar has stopped: its velocity is
//!   zero whatever the application's is. Whoever draws an avatar on along its velocity must not do
//!   so for a second.
//! * **The interval that is told** ([`PeerDatagram::Pose::interval_ms`]) stays the one for the
//!   distance. A receiver draws an avatar as far in the past as that says, and would show one that
//!   starts to walk late if it were the longer one.
//! * **Moving again** ends the quiet in the same call. A receiver moves an avatar from each pose to
//!   the next over the time between them, and the last one it has may be a second old. So the pose
//!   the avatar stood in goes first, with the last moment at which it was true, and the new pose
//!   behind it. Where the last pose sent is no more than an interval older than that moment it is
//!   left out, since then nothing is missing.
//! * **What begins afresh.** A peer that joins is sent a pose at once, and so is the host whose box
//!   the avatar is found to be at because a visit began: both go quiet only after `QUIET_AFTER_MS`
//!   of their own. A change of interval is told at once in the quiet too, and does not end it.
//! * **Not with news in a section.** A peer whose poses carry one (see *Sections* below) is sent them
//!   at the interval for as long as it says something new: what a program says is news also while
//!   nobody moves. It **rests** once the application says that it says what it did before. For
//!   `QUIET_AFTER_MS` from then on it still goes at the full rate, as the avatar does where it came to
//!   rest, and then once in [`QUIET_INTERVAL_MS`] with the pose. A peer there was no section for is
//!   told one that rests just as well. News interrupts the quiet, and once they are over an avatar
//!   that still stands is in it again.
//!
//! The application does nothing for this but hand over the pose it has at every step, also when it
//! is the same one ([`Client::set_pose`]): that is what says until when the avatar stood there.
//!
//! # Sections
//!
//! What a program says all the time, and what only the newest counts of, goes behind the pose: a
//! **section**, whose bytes only the engine at the other end reads ([`PeerDatagram::PoseWith`]).
//!
//! * **Out.** [`Client::set_section`] says what it is and which peers it goes to. From then on
//!   every pose to one of them carries it, until it is replaced, and poses to everybody else are
//!   as they were. Only the pose that was left, which goes ahead of the first after a quiet, is
//!   always without. The client sends it to whom it is told: who is in the block is the engine's to
//!   know. One sequence counts the poses of a link whether they carry a section or not.
//! * **How often.** As often as the pose, with one exception: a peer that visits the block this
//!   client hosts is sent poses at the fastest interval for as long as there is a section for it.
//!   When the section comes or goes, or the visitor does, that is told at once as any change of
//!   interval is, but never sooner after the last pose than that interval. So neither a program
//!   whose section comes and goes with every tick, nor a visitor that visits and leaves as fast
//!   as it can, makes the client send more than a section that stays.
//! * **In.** A section comes out as [`ClientEvent::PeerSection`], right after the
//!   [`ClientEvent::PeerPose`] it came with. It is passed on from any joined peer: what is
//!   believed of it, and of whom, is the engine's to decide.
//! * **A peer that sends too much.** The client takes of a peer's datagrams what
//!   [`PeerDatagram`] says a receiver takes and drops the rest without a word. The count stands
//!   for as long as the peer is introduced, whatever becomes of the link meanwhile.
//!
//! # What the link transport must do
//!
//! The transport is whatever opens links (WebRTC in production). The client tells it
//! [`ClientOutput::OpenLink`], [`ClientOutput::CloseLink`] and [`ClientOutput::Signal`], and the
//! transport reports back through the `link_*` methods. Three rules keep the two in step, because
//! link events carry no attempt number:
//!
//! * After `CloseLink { peer }` the transport reports nothing more for that link. If it does
//!   confirm with [`Client::link_closed`], it must do so before the next `OpenLink` for that peer;
//!   the client ignores a close for a link it is not holding.
//! * A link opened with `initiator: false` stays ready to take an offer for as long as it is open.
//! * A [`ClientOutput::Signal`] is always genuine and never a repeat, but it may belong to an
//!   earlier attempt at the link (a late candidate, say). The transport ignores what it cannot use.
//!
//! # Choices the protocol docs leave open
//!
//! * **When things are sent.** Work that an input makes due is done in that input's method, not
//!   held for the next `tick`: the announce after `Welcome`, the first pose after a join, a pose
//!   that became overdue because the pair moved to a faster tier. `tick` does what only the
//!   passing of time makes due.
//! * **Retrying links.** A failed link is reopened after [`ClientConfig::link_retry_ms`], with
//!   one exception: when the peer that makes the offer signals while this side is still waiting,
//!   this side reopens at once to take the offer. Otherwise two sides that noticed the failure at
//!   different moments could miss each other's attempts for ever. For the same reason a signal
//!   from the peer that makes the offer, arriving before the link has opened, gives this side's
//!   attempt its whole timeout again: both sides wait equally long between attempts, so an offer
//!   that came too late in this side's attempt to finish would come as late in every attempt.
//! * **A link whose relay went with its node.** When a link ran over a relay (see
//!   [`Client::start_relay`]) and the node that carried it is lost or no longer introduces the peer,
//!   while another node does, nothing is wrong at either end. The link is then opened again as soon as
//!   the caller reports it closed, without the wait. The caller knows such an attempt by its time, right
//!   after [`RelayEvent::Closed`], and may start the relay at the other node at once, beside the
//!   direct attempt.
//! * **Forgetting.** When a peer is no longer introduced, both signalling counters for it are
//!   dropped. The counter this client sends stays rising anyway (see [`Signal::counter`]): it
//!   follows the clock, and never restarts below a counter already sent to a forgotten peer. A
//!   signal the peer sent before it was forgotten could be replayed by a node after it is
//!   introduced again. The payload is still one the peer signed itself, so this gains nothing
//!   unless the replayer also holds the secret keys of that old link.
//! * **A [`PeerReliable::Scene`] counts from a joined peer only**, and so does a
//!   [`PeerReliable::Program`]. The protocol has a peer ignore what comes before a valid
//!   `Hello`. The client also drops a `Scene` or a `Program` that comes after the peer's `Hello`
//!   and before the transport has said the link is open, instead of holding it for the join. A
//!   peer that keeps the rules on those messages sends none that early: it waits for this
//!   client's `Hello`, which goes out when the link opens.
//! * **The count of [`PeerReliable::Program`] is kept for as long as it says anything.** The
//!   protocol lets a receiver start a peer's buckets full again at any time and has a sender
//!   wait until its own would be full. The client does neither sooner than it must: it keeps
//!   both counts until every bucket would be full anyway, for a peer it has forgotten too, and
//!   gives one up early only to stay within [`PROGRAM_PEERS_REMEMBERED`] (see *Programs*).
//! * **A peer in both lists of one [`NodeToClient::Peers`]** ends up gone, and so does a block in
//!   both lists of one [`NodeToClient::Blocks`].
//! * **A block a node should not have listed** (its bounds fail [`World::check`], its host
//!   is this client, or the node is neither of the two that arbitrate its district) is not shown, and neither is
//!   whatever that node listed for the same host before: an update replaces what was told
//!   before. The first and the last are remembered, in case the world changes, unless the box could be a
//!   block in no world at all.
//! * **An answer to a claim that was never sent**, or answers out of order, end the connection as
//!   a protocol error.
//! * **A claim that is refused** leaves the application hosting the block as it was before a change
//!   that failed, or nothing.
//! * **A change of the claim that is unsettled when the last node that held the block is lost** is what
//!   the client claims again, not the block as it was.
//! * **A node that does not answer the claim of a live block** is left alone: it is asked nothing
//!   more until it has answered or the session has ended.
//! * **For how long the first node has refused a live claim** is counted from the first refusal of an
//!   unbroken run, and looked at when a refusal arrives. A session that ends breaks the run.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use mv_proto::mv_identity::{DeviceIdentity, IdentityId};
use mv_proto::{
    AVATARS_VERSION, BlobRef, Block, BlockBounds, ByeReason, ClaimRefusal, ClientToNode, DATAGRAM_BURST_MS,
    DATAGRAMS_PER_S, DOMAIN_NODE_AUTH, DOMAIN_SIGNAL, District, DistrictNodes, FILES_VERSION, Friend,
    MAX_FILES_ADDRESS_LEN, MAX_PROGRAM_PAYLOAD_LEN, MAX_SECTION_LEN, MAX_SIGNAL_PAYLOAD_LEN, MAX_VISITS,
    NODE_SILENT_MS, NODE_VERSION, NODE_VERSION_OLDEST, NodeId, NodeToClient, PEER_VERSION, PEER_VERSION_OLDEST,
    POSE_INTERVAL_SLOWEST_MS, PROGRAM_BURST_MS, PROGRAM_BYTES_PER_S, PROGRAM_MESSAGES_PER_S, PROGRAM_SLACK_MS,
    PeerDatagram, PeerKey, PeerReliable, PeerUpdate, PeerVersion, Pose, Posed, RejectReason, Rooms, SessionParams,
    Signal, SkylineTile, Transform, Vec3, VisitRefusal, World, auth_message, distance, is_initiator, most_height,
    pose_interval_ms, sequence_newer, signal_message,
};

mod avatars;
mod crowd;
mod exteriors;
mod friends;
mod hosting;
mod presence;
mod relay;
mod rooms;
pub use avatars::{
    AVATAR_ANSWER_MS, AVATAR_FETCH_TIMEOUT_MS, AVATAR_FETCHES, AVATAR_OFFER_MAX_MS, AVATAR_OFFER_MS,
    AVATAR_PART_EVERY_MS, AVATAR_READY_MS, AVATAR_REST_MAX_MS, AVATAR_REST_MS, AVATAR_RETRY_MAX_MS, AVATAR_RETRY_MS,
};
use hosting::{Asked, Claim, Refused, Wanted};
pub use hosting::{CLAIM_AWAY_MS, CLAIM_CONTESTED_MS, CLAIM_NOT_OWNER_RETRY_MS, CLAIM_RETRY_MS, CLAIM_UNANSWERED_MS};
pub use presence::PRESENCE_M;
mod lists;
mod skyline;
pub use crowd::CrowdDot;
pub use lists::{LIST_FETCHES, LIST_GONE_MS, LIST_RADIUS_MAX_M};
mod tiles;
pub use relay::RelayEvent;
pub use rooms::{ROOM_KEPT_MS, Sight};
pub use tiles::{
    TILE_EMPTY_REFRESH_MS, TILE_FETCH_TIMEOUT_MS, TILE_FETCHES, TILE_HANDOVER_MS, TILE_REFRESH_MS, TILE_RETRY_MAX_MS,
    TILE_RETRY_MS,
};
mod words;
pub use words::Said;
#[cfg(test)]
mod tests;

/// The most [`PeerReliable::Program`] messages that wait to be sent to one peer. See
/// [`Client::send_program`].
pub const PROGRAM_QUEUE_MESSAGES: usize = 64;
/// The most bytes of [`PeerReliable::Program`] payload that wait to be sent to one peer: four
/// payloads of the largest size. See [`Client::send_program`].
pub const PROGRAM_QUEUE_BYTES: usize = 64 * 1024;
/// For how many peers that are no longer introduced the client remembers what it and the peer
/// have left to send each other of [`PeerReliable::Program`]. See the crate docs under
/// *Programs*, where it says what a new link does not start afresh.
pub const PROGRAM_PEERS_REMEMBERED: usize = 256;

/// For how long after the world's list of nodes has changed the client keeps what it has by the old one
/// for those who have yet to take the new one, in milliseconds. Everybody takes it within about two
/// minutes. See the crate docs under *When the world's list of nodes changes*.
pub const WORLD_GRACE_MS: u64 = 5 * 60_000;
/// The longest the client stays connected to a node that is off the world's list, in milliseconds.
pub const WORLD_LEAVING_MS: u64 = 15 * 60_000;

/// The longest time between two calls to the client in which it counts as having been running, in
/// milliseconds. After a longer one the silence of every node counts afresh: what it sent meanwhile
/// may be waiting behind the call that comes first.
const RUNNING_GAP_MS: u64 = 5_000;
/// How long after a call the client wants the next one while it listens for the silence of a node, in
/// milliseconds: well within [`RUNNING_GAP_MS`], so that one that comes late does not count as a gap.
const LISTEN_MS: u64 = 3_000;

/// Through how many of the nodes that introduce a peer a signal for the link to it goes. See
/// [`Client::link_signal`].
const SIGNAL_NODES: usize = 2;
/// How long after a signal the next to the same peer goes through the same nodes, in milliseconds. By
/// then what was sent before has arrived or is of no use any more.
const SIGNAL_NODES_KEPT_MS: u64 = 5_000;

/// Which of the caller's node connections. A client may be connected to several nodes at once.
///
/// The caller picks the numbers. A slot names one connection at a time: after the connection
/// ends the caller may reuse the slot for a new one.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct NodeSlot(pub u16);

/// How the client measures distance when choosing which blocks to visit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisitDistance {
    /// Distance to the footprint, looking [`VISIT_AHEAD_S`] ahead along the avatar's velocity.
    GroundAhead,
    /// Distance from the avatar's feet to the box now, including height above its roof.
    Box,
}

/// The client's own timing choices. Everything else is set by the protocol or by each node's
/// [`SessionParams`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ClientConfig {
    /// A standalone host requires version 3 nodes and connects only by WebRTC.
    /// Browser tabs leave this false, including when they serve a block.
    pub direct_host: bool,
    /// How long a link may take, counted from [`ClientOutput::OpenLink`], to open and deliver a
    /// valid [`PeerReliable::Hello`]. After that the client gives the attempt up. On the side that
    /// takes the offer, the time to open is counted again, once, from the first signal the offering
    /// side sends before the link has opened. A value of 0 is treated as 1.
    pub link_timeout_ms: u32,
    /// How long to wait after a link fails before opening it again, if the peer is still
    /// introduced. A value of 0 is treated as 1.
    pub link_retry_ms: u32,
    /// How far, in metres, the avatar must be from where it last announced to a node before the
    /// client sends that node a [`ClientToNode::Announce`] ahead of the heartbeat.
    pub announce_epsilon: f32,
    /// How distances for visits are measured. Default [`VisitDistance::GroundAhead`].
    pub visit_distance: VisitDistance,
    /// How near a block's box the avatar must come, in metres, for the client to ask to visit it. Default 8.
    pub visit_enter_m: f32,
    /// How far from the box of a block it visits, or is asking to visit, the avatar must go for
    /// the client to leave it, or farther if the visit began from farther away (see the crate docs
    /// under *Visiting*). Larger than `visit_enter_m`, so that an avatar walking along the
    /// line does not come and go; a smaller value is treated as `visit_enter_m`. The difference
    /// between the two is also how much nearer a visit the client holds counts than it is when
    /// the nearest blocks are chosen (see the crate docs under *Visiting*). Default 12.
    pub visit_leave_m: f32,
    /// The most blocks the client visits at once: the nearest ones. Never more than
    /// [`MAX_VISITS`], and with 0 the client visits nothing. Default 4.
    pub max_visits: usize,
    /// The least time between two [`ClientToNode::Visit`] the client sends one node for one host, and
    /// how long after that node refused or ended a visit the client asks it again if the avatar is
    /// still near. A value of 0 is treated as 1. Default 5 000.
    pub visit_retry_ms: u32,
    /// Whether the client makes the exception [`PeerDatagram::Pose`] allows a visitor, and at
    /// which distances. With `Some((at, away))`, the client sends its pose at the fastest
    /// interval to the host of a block it is a visitor of from when the avatar comes within
    /// `at` metres of that block's box, measured over the ground, until it is more than `away`
    /// metres from it or the visit ends, whatever the flags for that host say. An `away` smaller
    /// than `at` is treated as `at`. With `None` the client makes no exception, and the interval
    /// to a host follows the flags and the distance between the two avatars as it does for any
    /// other peer. Default `Some((1.0, 3.0))`, the distances [`PeerDatagram::Pose`] gives.
    pub host_pose_m: Option<(f32, f32)>,
}

impl Default for ClientConfig {
    fn default() -> Self {
        Self {
            direct_host: false,
            link_timeout_ms: 15_000,
            link_retry_ms: 2_000,
            announce_epsilon: 0.05,
            visit_distance: VisitDistance::GroundAhead,
            visit_enter_m: 8.0,
            visit_leave_m: 12.0,
            max_visits: 4,
            visit_retry_ms: 5_000,
            host_pose_m: Some((1.0, 3.0)),
        }
    }
}

/// One thing the caller must do. Outputs come out of [`Client::poll_output`] in the order the
/// client produced them, and the caller acts on them in that order.
#[derive(Clone, Debug, PartialEq)]
pub enum ClientOutput {
    /// Send this message to this node.
    SendNode {
        /// The connection to send it on.
        node: NodeSlot,
        /// The message.
        message: ClientToNode,
    },
    /// Drop the connection to this node (it rejected us, said Bye, fell silent or
    /// broke the protocol). The
    /// caller decides whether to reconnect.
    DisconnectNode {
        /// The connection to drop.
        node: NodeSlot,
    },
    /// Ask the link transport to open a link to `peer`. `initiator` says which side makes the
    /// offer (see [`PeerUpdate`] and [`is_initiator`]).
    OpenLink {
        /// The peer to link to.
        peer: PeerKey,
        /// Whether this side makes the offer.
        initiator: bool,
    },
    /// Ask the link transport to close the link to `peer` (also valid while it is still
    /// opening).
    CloseLink {
        /// The peer whose link to close.
        peer: PeerKey,
    },
    /// Hand this verified signalling payload from `peer` to the link transport. It passed
    /// [`Signal::verify`] and the counter rule on [`Signal::counter`].
    Signal {
        /// The peer that signed it.
        peer: PeerKey,
        /// The transport's payload.
        payload: Vec<u8>,
    },
    /// Send on the link's reliable channel.
    SendReliable {
        /// The peer whose link to send on.
        peer: PeerKey,
        /// The message.
        message: PeerReliable,
    },
    /// Send on the link's unreliable channel.
    SendDatagram {
        /// The peer whose link to send on.
        peer: PeerKey,
        /// The message.
        message: PeerDatagram,
    },
    /// Fetch `tile` from `node` over plain HTTP: `GET` the tile's path ([`SkylineTile::path`]) on the node's
    /// address, as `http://` or `https://` where its WebSocket is `ws://` or `wss://`, with `If-None-Match: etag`
    /// if there is one, and hand the answer to [`Client::skyline_fetched`], or say it failed with
    /// [`Client::skyline_fetch_failed`]. See the crate docs under *Previews from afar*.
    FetchSkyline {
        /// The node to ask, by name.
        node: NodeId,
        /// The tile.
        tile: SkylineTile,
        /// The tag of what the client holds of the tile, if it holds any.
        etag: Option<String>,
    },
    /// Fetch an avatar file over HTTPS or plain HTTP: `GET` its path ([`mv_proto::blob_path`]) on the address of the
    /// `node`, as for [`ClientOutput::FetchSkyline`], or below that of the node's `cache` if one is named here. Take in
    /// no more than the file's length, and hand what came to [`Client::avatar_fetched`]. See the crate docs under
    /// *Avatar files*.
    FetchAvatar {
        /// The number of the fetch, to answer with.
        fetch: u32,
        /// The node to ask, by name.
        node: NodeId,
        /// The address of the cache to ask in place of the node: one that [`mv_proto::is_cache_address`] takes.
        cache: Option<String>,
        /// The file.
        file: BlobRef,
    },
    /// Fetch the exterior of a building, as [`ClientOutput::FetchAvatar`] has an avatar file fetched, at the path
    /// [`mv_proto::blob_path`] gives, and hand what came to [`Client::exterior_fetched`].
    FetchExterior {
        /// The number of the fetch, to answer with. These are counted apart from those of avatar files.
        fetch: u32,
        /// The node to ask, by name.
        node: NodeId,
        /// The address of the cache to ask in place of the node.
        cache: Option<String>,
        /// The drawing.
        file: BlobRef,
    },
    /// Fetch a list of blocks, or an index of those, as [`ClientOutput::FetchAvatar`] has an avatar file fetched, and hand
    /// what came to [`Client::list_fetched`]. See the crate docs under *Blocks far away*.
    FetchList {
        /// The number of the fetch, to answer with. These are counted apart from those of other files.
        fetch: u32,
        /// The node to ask, by name.
        node: NodeId,
        /// The address of the cache to ask in place of the node.
        cache: Option<String>,
        /// The path on the node, and below the address of the cache.
        path: String,
        /// How many bytes it has, if that is known.
        len: Option<u32>,
        /// The most bytes it may have. No more than that is taken in.
        most: u32,
    },
    /// Something the application should know.
    Event(ClientEvent),
}

/// Something the application should know.
#[derive(Clone, Debug, PartialEq)]
pub enum ClientEvent {
    /// This node has delivered part or all of the initial neighbourhood.
    SkylineProgress {
        /// Listing connection.
        node: NodeSlot,
        /// Zero to 100, including 100 for an empty view.
        percent: u8,
    },
    /// The people out to the view distance, by the one node asked ([`Client::watch_crowd`]). With `whole` they
    /// are everybody and whoever is not among them is gone; else they are those near, and whoever is not among
    /// them stays as last told. A whole one with nobody also comes when the asked node is lost or the
    /// application stops watching: the numbers of the next node are its own. Visual data only.
    Crowd {
        /// Whether this is everybody.
        whole: bool,
        /// The people, the nearest first.
        people: Vec<CrowdDot>,
    },
    /// What is known of the preview at this corner has changed. Visual data only.
    Facade {
        /// Replacement, or a removal if empty.
        facade: mv_proto::Facade,
        /// Name of the optional compressed exterior.
        detail: Option<[u8; 32]>,
    },
    /// Requested visual data. Inflate with a bound and check against the box before use.
    Exterior {
        /// The current preview's bounds.
        bounds: BlockBounds,
        /// Name of these bytes.
        hash: [u8; 32],
        /// Compressed shape records.
        bytes: Vec<u8>,
    },
    /// No place gave the drawing that was asked for ([`Client::request_exterior`]), and there is no node to ask for it on
    /// a connection. The caller asks again after a while, if it still wants it.
    ExteriorMissed {
        /// The block's box.
        bounds: BlockBounds,
        /// The drawing's name.
        hash: [u8; 32],
    },
    /// What is known of the block at the corner of this box has changed, after [`Client::watch_blocks`]: how it looks, or
    /// that none is there any more. It comes for every block that the client knows of, near and far, and whatever way it
    /// heard of it. Visual data only.
    FarBlock {
        /// The block's box: the one it had, if it is gone.
        bounds: BlockBounds,
        /// The name and length of its drawing ([`Client::request_exterior`] gets it), or the solids of its preview if no
        /// drawing is known. The length is 0 if the node that told of it is of a version that does not say. `None`: the
        /// block is gone.
        look: Option<mv_proto::Look>,
    },
    /// Signed in to a node (it sent [`NodeToClient::Welcome`]).
    NodeReady {
        /// The connection that is now signed in.
        node: NodeSlot,
    },
    /// A node connection ended.
    NodeLost {
        /// The connection that ended.
        node: NodeSlot,
        /// Why.
        reason: NodeLostReason,
    },
    /// How many people are inside the block of `host` has changed. A block is empty until this says
    /// otherwise, and one that is gone and seen again is so again. The client itself counts if it is inside.
    PeopleInside {
        /// The host of the block.
        host: PeerKey,
        /// How many.
        people: u16,
    },
    /// A link to `peer` is open and its certificate proved `identity`.
    PeerJoined {
        /// The peer.
        peer: PeerKey,
        /// The identity its [`PeerReliable::Hello`] certificate proved.
        identity: IdentityId,
    },
    /// A newer pose from a joined peer.
    PeerPose {
        /// The peer.
        peer: PeerKey,
        /// Its pose.
        pose: Pose,
        /// The peer's clock when it was in that pose ([`PeerDatagram::Pose::time_ms`]). Of a packed pose, the time
        /// its low bits stand for nearest the last pose kept from the peer ([`PeerDatagram::Packed::time`]): the same
        /// for all the poses of a link, if not the peer's clock itself, so that they are in time with each other.
        time_ms: u64,
        /// The interval at which the peer sends its poses while it moves ([`PeerDatagram::Pose::interval_ms`]).
        interval_ms: u16,
    },
    /// That pose came with a section ([`PeerDatagram::PoseWith`]): bytes of the program of the
    /// block the two are in, which the client passes on unread (see the crate docs under
    /// *Sections*). Emitted right after the `PeerPose` it belongs to and at no other time.
    PeerSection {
        /// The peer.
        peer: PeerKey,
        /// The engine's bytes: 1 to [`MAX_SECTION_LEN`] of them.
        bytes: Vec<u8>,
    },
    /// A joined peer sent [`PeerReliable::Scene`]: what it says is in its block. The client
    /// passes it on unread and keeps nothing of it (see the crate docs under *Content*). It is
    /// reported for any joined peer, whether or not the client is a visitor of a block that
    /// peer hosts, and as often as the peer sends it. Emitted only between `PeerJoined` and
    /// `PeerLeft` for the same peer.
    PeerScene {
        /// The peer.
        peer: PeerKey,
        /// The manifest of its block's content as the peer named it, or `None` if it says the
        /// block has none. Nothing about it is checked.
        manifest: Option<BlobRef>,
    },
    /// A joined peer whose link is direct for good sent [`PeerReliable::Files`]: where the blobs of its block can be
    /// had over HTTPS too. From a peer that may be relayed it is dropped and not reported. Nothing about the
    /// address is checked but its length.
    PeerFiles {
        /// The peer.
        peer: PeerKey,
        /// The address the blobs' names are put behind.
        address: String,
    },
    /// A joined peer that is the other end of a visit sent [`PeerReliable::Program`]: bytes of
    /// a block's program, which the client passes on unread (see the crate docs under
    /// *Programs*). Emitted only between `PeerJoined` and `PeerLeft` for the same peer, and only
    /// while one of these holds: `VisitorJoined` was reported for the peer and `VisitorLeft` has
    /// not been since, or `VisitStarted` was reported for it and `VisitOver` has not been since.
    /// What a peer sends at any other time is dropped and not reported.
    PeerProgram {
        /// The peer.
        peer: PeerKey,
        /// The engine's bytes, at most [`MAX_PROGRAM_PAYLOAD_LEN`] of them. They may be none.
        payload: Vec<u8>,
    },
    /// A player started or stopped an animation ([`PeerReliable::Emote`]).
    PeerEmote {
        /// The player.
        peer: PeerKey,
        /// Which slot, or zero to stop.
        id: u8,
        /// Age when sent.
        elapsed_ms: u32,
        /// Untrusted clip data, empty to reuse.
        clip: Vec<u8>,
    },
    /// A joined peer said who its person is ([`PeerReliable::About`]), in place of what it said before.
    /// Whether it is to be believed is the engine's to say.
    PeerAbout {
        /// The peer.
        peer: PeerKey,
        /// The engine's bytes, or none if it takes back what it said.
        statement: Vec<u8>,
    },
    /// The person of a joined peer wrote this, and the person here sees what they see
    /// ([`PeerReliable::Say`]).
    PeerSaid {
        /// The peer.
        peer: PeerKey,
        /// Text of a stranger's.
        text: String,
    },
    /// Somebody the person follows, and who follows them, is in this cell. It comes again for each cell they
    /// come to. See [`Client::set_following`].
    FriendSeen {
        /// Who and where.
        friend: Friend,
    },
    /// Where this friend is is known no longer: they left, or one of the two follows the other no more.
    FriendGone {
        /// The friend's device.
        peer: PeerKey,
    },
    /// A joined peer is gone (link closed, or no longer introduced). Emitted only after
    /// `PeerJoined`, exactly once per join.
    PeerLeft {
        /// The peer.
        peer: PeerKey,
    },
    /// A block is listed that was not, or is described otherwise than before (see the crate docs under
    /// *Whose word about a block counts*). See [`Block`].
    BlockSeen {
        /// The block as it is now.
        block: Block,
    },
    /// A block is no longer listed by any node: it is gone, or too far away to be told of.
    /// Emitted only after `BlockSeen` for the same host.
    BlockGone {
        /// The block's host.
        host: PeerKey,
    },
    /// The claim [`Client::claim`] asked for is settled: the block is live with these bounds, at both
    /// nodes that arbitrate the district or at the one that can be had. Emitted once for each claim, and
    /// again each time it is won back after [`ClientEvent::BlockSuspended`].
    ///
    /// One claim can be live without it: one that was replaced by [`Client::claim`] before it had settled,
    /// and stands after all because what replaced it was refused. [`ClientEvent::BlockRefused`] comes then,
    /// and [`Client::hosting`] shows the block. Claiming that box again has it reported. Until then its loss
    /// is not reported either.
    BlockLive {
        /// The bounds now held.
        bounds: BlockBounds,
    },
    /// The claim [`Client::claim`] asked for does not stand, and the client has stopped asking.
    /// [`Client::hosting`] then shows the block as it was if this was a change to one that has been live
    /// all the while, else nothing. Also emitted for a block that is live, when the first node has
    /// refused it for [`CLAIM_CONTESTED_MS`] because somebody else is in the way there.
    BlockRefused {
        /// The bounds that were refused.
        bounds: BlockBounds,
        /// Why. [`ClaimRefusal::OutOfBounds`] and [`ClaimRefusal::NotOwner`] may come from the
        /// client itself, without a node being asked.
        reason: ClaimRefusal,
    },
    /// No node holds the live block's claim any more, because the connection to the last that did
    /// ended. The client claims again when it is signed in to one of the district's two nodes.
    ///
    /// Also emitted while a change to the block was unsettled. The block as it was is lost then too, and
    /// what the client claims again is the change. Emitted only after `BlockLive`, and once for each run of
    /// them.
    BlockSuspended,
    /// It is time to tell the others of the file of the client's person ([`Client::set_avatar`]). The first of its nodes
    /// has it, or the second has it and the first is not being given it; or neither will take it, or neither has asked
    /// for it after [`AVATAR_READY_MS`], and whoever wants it has to have it of the person. Emitted once for each time
    /// another file is set, whatever becomes of the nodes after that.
    AvatarReady {
        /// The file.
        file: BlobRef,
    },
    /// No place gave this file, which the application wants ([`Client::want_avatar`]). Emitted each time that all have
    /// been asked. The client asks them again after a while, unless the application wants the file no more.
    AvatarMissed {
        /// The file.
        file: BlobRef,
    },
    /// A node admitted the client to the block `host` hosts, and none had before: it is a visitor now.
    VisitStarted {
        /// The block's host.
        host: PeerKey,
    },
    /// Every node that was asked refused the client's visit to the block `host` hosts. The client asks again later
    /// while the avatar stays near, and reports again only if the reason changes or
    /// [`ClientEvent::VisitOver`] was reported in between.
    VisitRefused {
        /// The block's host.
        host: PeerKey,
        /// Why, by the first node of the block's district if that was asked.
        reason: VisitRefusal,
    },
    /// The client is no longer a visitor of the block `host` hosts, or has given up a visit
    /// that was refused: the avatar went away, the block is gone or made way for a nearer one,
    /// or the last node that had admitted the client ended the visit or was lost. The client may
    /// ask again later while the avatar stays near: [`Client::visits`] then lists the block as
    /// [`VisitStatus::Waiting`]. Emitted only after `VisitStarted` or `VisitRefused` for the same
    /// host, and once for each run of them.
    VisitOver {
        /// The block's host.
        host: PeerKey,
    },
    /// The block this client hosts has a new visitor.
    VisitorJoined {
        /// The visitor.
        peer: PeerKey,
    },
    /// A visitor of the block this client hosts is one no longer: it left, or the claim it was
    /// visiting is released or lost, at every node that had admitted it. Emitted only after
    /// `VisitorJoined` for the same peer.
    VisitorLeft {
        /// The peer that was a visitor.
        peer: PeerKey,
    },
}

/// Why a node connection ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeLostReason {
    /// The caller reported the connection closed ([`Client::node_disconnected`]), or opened a new
    /// connection on the same slot.
    Disconnected,
    /// The node sent [`NodeToClient::Reject`]. With [`RejectReason::UnsupportedVersion`] it refused
    /// the lowest version the client speaks, and the next connection offers the newest again.
    Rejected(RejectReason),
    /// The node sent [`NodeToClient::Bye`].
    Bye(ByeReason),
    /// The node sent something the protocol does not allow at that point, or something the caller
    /// could not decode.
    ProtocolError,
    /// The node does not speak the version the client offered, and there is a lower one to offer. The
    /// next connection to it offers that, so the caller connects again at once: nothing is wrong
    /// with the node, and there is nothing to wait for.
    Older,
    /// Nothing at all was heard from the node for [`mv_proto::NODE_SILENT_MS`] (see
    /// [`NodeToClient::Alive`]).
    Silent,
    /// The node has been off the world's list of nodes for [`WORLD_GRACE_MS`] or longer, and the client
    /// has no more use for it (see the crate docs under *When the world's list of nodes changes*). The
    /// caller does not connect to it again.
    Removed,
}

/// What became of a payload handed to [`Client::send_program`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgramSend {
    /// It is taken: it is sent now or by a later [`Client::tick`], after everything taken for
    /// that peer before it. It is lost if the link closes or the visit ends first.
    Queued,
    /// The peer may not be sent a [`PeerReliable::Program`] now: it is not joined, or it is not
    /// the other end of a visit. Nothing is kept.
    NotLinked,
    /// The payload is longer than [`MAX_PROGRAM_PAYLOAD_LEN`]. Nothing is kept.
    TooLong,
    /// As many payloads wait for that peer as may: [`PROGRAM_QUEUE_MESSAGES`] of them, or with
    /// this one more than [`PROGRAM_QUEUE_BYTES`] bytes. Nothing is kept. The caller is sending
    /// faster than [`PeerReliable::Program`] allows, and tries again later or gives up.
    Full,
}

/// A read-only view of one introduced peer.
#[derive(Clone, Debug, PartialEq)]
pub struct PeerView {
    /// The peer.
    pub peer: PeerKey,
    /// The identity it acts for: `Some` once its [`PeerReliable::Hello`] certificate has proven
    /// it on the current link. The node's hint in [`PeerUpdate::identity`] is never shown.
    pub identity: Option<IdentityId>,
    /// Whether the link is open and a valid `Hello` has arrived.
    pub joined: bool,
    /// [`PeerUpdate::receive`], true if any signed-in node says so.
    pub receive: bool,
    /// [`PeerUpdate::send`], true if any signed-in node says so.
    pub send: bool,
    /// The newest pose received on the current link.
    pub pose: Option<Pose>,
}

/// The block the application wants to host, and whether it has it. See [`Client::hosting`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hosting {
    /// The box.
    pub bounds: BlockBounds,
    /// The most visitors the host will serve at once.
    pub max_visitors: u16,
    /// Whether the claim is live: it is settled, and a node holds exactly this claim for the client
    /// now. While false the client is waiting: for a node that arbitrates the box to be reachable, or
    /// for an answer.
    pub live: bool,
    /// Whether it is live and the first of the two nodes that arbitrate the district holds it
    /// ([`mv_proto::DistrictNodes::first`]). With `live` and not this, only the second does, and peers that
    /// are not signed in to that one do not see the block. Just after the world's list has changed it may
    /// also be held by a node of the old list alone. No event tells of a change.
    pub first: bool,
    /// The same of the second of the two, or `None` where the district has no second, in a world of one node.
    /// With `first` and not this, the block is gone as soon as the first is lost, and where the second
    /// refuses it because somebody else is in the way there, it does not come back. No event tells of a
    /// change of this either.
    pub second: Option<bool>,
}

/// A block the client visits, is asking to visit, or waits to ask for. See [`Client::visits`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VisitView {
    /// The block's host.
    pub host: PeerKey,
    /// Where the visit stands.
    pub status: VisitStatus,
}

/// Where a visit stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisitStatus {
    /// The client has asked and no node has admitted it yet: a [`ClientToNode::Visit`] is on
    /// the wire.
    Asking,
    /// The client is a visitor: a node has admitted it.
    Visiting,
    /// Every node that was asked refused, and the client is waiting to ask again or has just done
    /// so. It stays until a node admits the client or [`ClientEvent::VisitOver`] is reported.
    Refused(VisitRefusal),
    /// Nothing is asked now, and the client asks again by itself: the node ended the visit or
    /// was lost, or the client asked it for this host too recently (see the crate docs under
    /// *Visiting*).
    Waiting,
}

/// The peer's side of the protocol as a state machine. See the crate docs for how to drive it.
pub struct Client {
    /// Durations from [`ClientConfig`], with zeros raised to one millisecond.
    timing: Timing,
    direct_host: bool,
    /// Where the blobs of the block it hosts can be had over HTTPS: see [`Client::set_files_address`].
    files_address: Option<String>,
    /// This device's key and certificate.
    identity: DeviceIdentity,
    /// This device's public key: the client's own [`PeerKey`].
    key: PeerKey,
    /// The local avatar's latest pose, once [`Client::set_pose`] has been called.
    pose: Option<Pose>,
    /// When that pose was set.
    pose_at_ms: u64,
    /// What goes behind that pose to some of the peers, from [`Client::set_section`].
    section: Option<Section>,
    /// Every node connection the caller has reported and that has not ended.
    nodes: BTreeMap<NodeSlot, Node>,
    /// The version the next connection to a node offers, for each node that has just refused a
    /// higher one. Every other is offered [`NODE_VERSION`].
    offers: BTreeMap<NodeId, u16>,
    /// When the client was last called. See [`RUNNING_GAP_MS`].
    ran_ms: Option<u64>,
    /// Every introduced peer: the union of what the signed-in nodes list.
    peers: BTreeMap<PeerKey, Peer>,
    /// The world's list of nodes and its areas, from [`Client::set_world`].
    world: World,
    /// The block the application wants to host.
    wanted: Option<Wanted>,
    /// How far to ask the nodes for previews, in districts, once [`Client::watch_skyline`] has been called.
    skyline: Option<u8>,
    /// The preview of the block the application hosts, from [`Client::set_facade`]. Empty for none.
    facade: Vec<u8>,
    exterior: Vec<u8>,
    /// Every preview the application has been told of ([`ClientEvent::Facade`]), by its corner: of
    /// what the nodes send, what counts.
    previews: BTreeMap<[i32; 2], (mv_proto::Facade, Option<[u8; 32]>)>,
    /// The people out to the view distance: how far, and which node is asked. See [`Client::watch_crowd`].
    crowd: crowd::State,
    /// Every block the application has been told of ([`ClientEvent::BlockSeen`]): the union of
    /// what the signed-in nodes list.
    blocks: BTreeMap<PeerKey, Block>,
    /// Every block the client visits, is asking to visit or waits to ask for, by host. Where each
    /// stands at each node is kept with the node ([`Node::visits`]).
    visits: BTreeMap<PeerKey, Visit>,
    /// The world's list of nodes has changed and [`Client::set_world`] has no clock, so what that makes
    /// due is for the next [`Client::tick`].
    world_due: bool,
    /// The hosts of the blocks the client is a visitor of and whose box the avatar is at, as
    /// [`ClientConfig::host_pose_m`] defines it: poses go to these at the fastest interval.
    /// Whether a host is in already is what makes the larger of the two distances count.
    at_box: BTreeSet<PeerKey>,
    /// The highest [`Signal::counter`] sent to any peer that has since been forgotten. A peer that
    /// is introduced again starts above it, so its counters keep rising although the per-peer
    /// record was dropped.
    signal_floor: Option<u64>,
    /// What the client and each peer it has forgotten had left to send each other of
    /// [`PeerReliable::Program`] when it forgot the peer, for the peers for which that was less
    /// than everything. A peer that is introduced again goes on from here, so that being
    /// forgotten starts no count afresh. An entry is dropped by [`Client::tick`] once its
    /// buckets would all be full, and there are never more than [`PROGRAM_PEERS_REMEMBERED`].
    allowances: BTreeMap<PeerKey, Allowance>,
    /// Outputs not yet taken by [`Client::poll_output`].
    outputs: VecDeque<ClientOutput>,
    rooms: rooms::State,
    words: words::State,
    friends: friends::State,
    relay_events: VecDeque<RelayEvent>,
    relay_upload: relay::Upload,
    tiles: tiles::State,
    avatars: avatars::State,
    /// Exterior drawings on their way. See `exteriors.rs`.
    exteriors: exteriors::State,
    /// Lists of the blocks far away. See `lists.rs`.
    lists: lists::State,
}

/// The section of a [`PeerDatagram::PoseWith`] and the peers it goes to.
struct Section {
    /// 1 to [`MAX_SECTION_LEN`] bytes.
    bytes: Vec<u8>,
    to: BTreeSet<PeerKey>,
    /// Since when it says nothing new. `None` while it does.
    rests_ms: Option<u64>,
}

/// [`ClientConfig`] in the form the state machine uses.
#[derive(Clone, Copy)]
struct Timing {
    link_timeout_ms: u64,
    link_retry_ms: u64,
    announce_epsilon: f32,
    visit_distance: VisitDistance,
    visit_enter_m: f32,
    visit_leave_m: f32,
    max_visits: usize,
    visit_retry_ms: u64,
    /// [`ClientConfig::host_pose_m`], with the second distance no smaller than the first.
    host_pose_m: Option<(f32, f32)>,
}

/// One node connection.
struct Node {
    /// Where the fixed opening exchange on [`NodeToClient`] stands.
    stage: Stage,
    /// The node the caller meant to reach. A [`NodeToClient::Challenge`] naming another ends the
    /// connection.
    id: NodeId,
    /// The version the client offered, which is the session's once the node has welcomed it. See
    /// [`NODE_VERSION`].
    version: u16,
    /// When the node last sent anything, or the client began to listen afresh (see
    /// [`RUNNING_GAP_MS`]).
    heard_ms: u64,
    /// Whether it may say nothing for as long as it likes, as most tests want it.
    #[cfg(test)]
    quiet: bool,
    /// When and where the client last sent this node a [`ClientToNode::Announce`].
    announced: Option<Announced>,
    /// The peers this node currently lists, from its [`NodeToClient::Peers`] messages.
    introductions: BTreeMap<PeerKey, Introduction>,
    /// The peers the client named by a number on this session ([`ClientToNode::Route`]), each also in
    /// `introductions` with that number.
    routes: BTreeMap<u16, PeerKey>,
    /// What the last [`NodeToClient::Versions`] said of the peers the next
    /// [`NodeToClient::Peers`] introduces.
    told: Vec<PeerVersion>,
    /// The blocks this node currently lists, from its [`NodeToClient::Blocks`] messages. Those
    /// that do not count are kept too, because the world's list of nodes may change, and so may what
    /// the other nodes list, and the node tells of a block only once. Whether one counts is asked
    /// of [`counted`].
    blocks: BTreeMap<PeerKey, Block>,
    /// How many people it says are inside each of them ([`NodeToClient::Inside`]).
    inside: BTreeMap<PeerKey, u16>,
    /// The friends it says are there.
    friends: BTreeMap<PeerKey, Friend>,
    /// The rooms it takes the client to be in.
    rooms: Rooms,
    /// Every [`ClientToNode::Claim`] sent on this connection and not answered yet, oldest first.
    /// The node answers them in this order.
    asked: VecDeque<Asked>,
    /// Every preview this node sends now, by its corner, whether or not it counts.
    facades: BTreeMap<[i32; 2], mv_proto::Facade>,
    /// The names of the drawings it has for them, with their lengths if it gives them as files.
    details: BTreeMap<[i32; 2], ([u8; 32], Option<u32>)>,
    /// The drawings it was asked for on the connection and has not sent, in the order they were asked for.
    requested: Vec<([i32; 2], [u8; 32])>,
    /// This node is owed the preview of the own block, for a new claim or a changed preview, and gets
    /// it when the last claim is answered.
    facade_due: bool,
    /// The claim this node holds for the client: the last it granted on this connection, unless
    /// released since.
    held: Option<Claim>,
    /// This node refused the claim that is wanted now and has not granted it since.
    refused: Option<Refused>,
    /// Since when this node holds the client's block without being one of the two that arbitrate its
    /// district: the world's list has changed.
    astray_ms: Option<u64>,
    /// Since when this node is off the world's list.
    leaving_ms: Option<u64>,
    /// Every [`ClientToNode::Visit`] sent on this connection and not answered yet, oldest first.
    /// The node answers them in this order.
    visits_asked: VecDeque<AskedVisit>,
    /// Where each visit stands at this node, by host. One that is in [`Client::visits`] and not here
    /// is not asked for here, or waits to be. One that is here is there too.
    visits: BTreeMap<PeerKey, VisitAt>,
    /// The earliest time the client sends this node its next [`ClientToNode::Visit`] for a host:
    /// [`ClientConfig::visit_retry_ms`] after the last it sent, or after the node last refused or
    /// ended a visit to that host. A host that is not here may be asked for at once.
    /// [`Client::tick`] drops every time that has passed, so this holds no more hosts than were
    /// asked for lately.
    ask_at_ms: BTreeMap<PeerKey, u64>,
    /// The visitors of the block this node holds the claim for, from its
    /// [`NodeToClient::VisitorJoined`] and [`NodeToClient::VisitorLeft`] messages.
    visitors: BTreeSet<PeerKey>,
}

/// A visit that was asked of a node and has not been answered.
#[derive(Clone, Copy)]
struct AskedVisit {
    host: PeerKey,
    /// A [`ClientToNode::Leave`] was sent after it, so the node will have ended the visit again
    /// by the time its answer arrives, if it was granted at all.
    left: bool,
}

/// One block the client visits, is asking to visit or waits to ask for.
#[derive(Clone, Copy)]
struct Visit {
    /// The reason of the last refusal the application was told of, while that is the last thing
    /// it was told.
    refused: Option<VisitRefusal>,
    /// How far the avatar may go from the box before the client leaves, in metres. It shrinks as
    /// the avatar comes nearer, to [`ClientConfig::visit_leave_m`] (see the crate docs under
    /// *Visiting*).
    leave_m: f32,
}

/// Where a visit stands at one node.
#[derive(Clone, Copy, PartialEq, Eq)]
enum VisitAt {
    /// [`ClientToNode::Visit`] is sent and not answered.
    Asked,
    /// Whether the grant was VisitingDirect.
    In { direct: bool },
    /// The node refused, and has not been asked again since.
    Refused(VisitRefusal),
}

impl VisitAt {
    fn granted(&self) -> bool {
        matches!(self, Self::In { .. })
    }

    /// Whether the client holds the visit at this node: it is asked for or admitted.
    fn held(self) -> bool {
        matches!(self, Self::Asked | Self::In { .. })
    }
}

/// How long the avatar must have stood still before a peer is sent its pose less often (see the
/// crate docs under *Standing still*, also for the three below).
pub const QUIET_AFTER_MS: u64 = 500;

/// The interval between the poses a peer is sent while the avatar stands still.
pub const QUIET_INTERVAL_MS: u32 = POSE_INTERVAL_SLOWEST_MS;

/// How far the position, the head or a hand may be from where it was without having really moved,
/// in metres.
pub const STILL_M: f32 = 0.01;

/// How far the head or a hand may have turned without having really moved, in degrees.
pub const STILL_DEG: f32 = 1.0;

/// How far ahead of a moving avatar the client asks for visits, in seconds at the velocity of its
/// pose (see the crate docs under *Visiting*).
pub const VISIT_AHEAD_S: f32 = 1.0;

/// The most [`ClientToNode::Visit`] the client leaves unanswered at one node, which bounds what
/// it remembers of them. A node answers each at once (see [`ClientToNode::Visit`]), so this many
/// are unanswered when the node has stopped answering, or when an avatar was moved within reach
/// of this many blocks within one round trip. The count cannot tell the two apart, so the
/// client only holds further visits back until an answer makes room.
const MAX_VISITS_UNANSWERED: usize = 4 * MAX_VISITS;

/// Where sign-in to a node stands.
#[derive(Clone, Copy)]
enum Stage {
    /// Connected; the node has not sent its `Challenge` yet.
    AwaitingChallenge,
    /// `Auth` sent; the node has not answered `Welcome` or `Reject` yet.
    AwaitingWelcome,
    /// Signed in, under these rules.
    Ready(SessionParams),
}

/// The last announce sent to one node.
#[derive(Clone, Copy)]
struct Announced {
    at_ms: u64,
    position: Vec3,
}

/// What one node says of a peer it introduces.
#[derive(Clone, Copy)]
struct Introduction {
    flags: Flags,
    /// The version the client and the peer speak with each other, by this node's word: the lower of
    /// what the client speaks in this session and what the node told of the peer.
    version: u16,
    /// The number the client calls the peer by on this session, once it has named it ([`ClientToNode::Route`]).
    /// It goes with the introduction.
    route: Option<u16>,
}

/// One node's [`PeerUpdate::receive`] and [`PeerUpdate::send`] for one peer.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Flags {
    receive: bool,
    send: bool,
}

/// One introduced peer.
struct Peer {
    /// Fixed until the last introduction ends, including during link retries.
    direct_only: bool,
    /// The flags, each true if any signed-in node says so.
    flags: Flags,
    /// Where the link stands.
    link: Link,
    /// The last [`Signal::counter`] sent to this peer.
    signal_sent: Option<u64>,
    /// The last [`Signal::counter`] accepted from this peer.
    signal_accepted: Option<u64>,
    /// The nodes the signals for the link go through, for as long as they are kept: see
    /// [`Client::link_signal`].
    signal_nodes: Vec<NodeSlot>,
    /// When the last of those signals was sent.
    signalled_ms: u64,
    relay_accepted: Option<u64>,
    relay_request: Option<(NodeSlot, Signal, u64)>,
    relay: Option<Box<relay::Attempt>>,
    /// The relay the link ran over ended with its route and there is another, so the link is opened
    /// again as soon as the transport says that it is closed.
    reroute: bool,
    /// What the client and this peer have left to send each other of [`PeerReliable::Program`].
    /// It is the peer's and not a link's: it stands while no link does, and every link to the
    /// peer goes on from it.
    allowance: Allowance,
    /// What the peer sent of datagrams. It is the peer's too, but goes when the peer does.
    datagrams: Datagrams,
    /// What the two have left to say to each other.
    words: words::Words,
}

/// Where the link to one peer stands.
enum Link {
    /// `OpenLink` is out and the peer is not joined yet.
    Connecting {
        /// When to give the attempt up.
        deadline_ms: u64,
        /// A signal of the peer has put `deadline_ms` off, which one attempt allows once: see
        /// `Client::accept_signal`.
        put_off: bool,
        /// The transport said the link is open, and our `Hello` is sent.
        opened: bool,
        /// The identity a valid `Hello` from the peer proved.
        proven: Option<IdentityId>,
    },
    /// The link is open and a valid `Hello` has arrived.
    Joined(Box<Joined>),
    /// The last attempt failed and the transport holds no link. Open again at `retry_at_ms`.
    Backoff { retry_at_ms: u64 },
}

/// What the client keeps for a joined peer. All of it belongs to the current link and is dropped
/// with it. What the two may send each other of [`PeerReliable::Program`] does not: see
/// [`Peer::allowance`].
struct Joined {
    /// The identity the peer's certificate proved.
    identity: IdentityId,
    /// When a pose that is due at once may go: when the peer joined, or the fastest interval after
    /// the last pose if a section changed the interval (see [`Peer::refresh_interval`]).
    earliest_ms: u64,
    /// Whether the interval is the fastest for the sake of a section: what [`has_section`] said
    /// when the interval was last worked out.
    for_section: bool,
    /// Since when poses to this peer carry a section. `None` while they do not.
    section_ms: Option<u64>,
    /// Whether that section is news to this peer, so that its poses go at the interval. Only
    /// [`Joined::may_rest`] asks.
    with_news: bool,
    /// The [`PeerDatagram::Pose`] sequence number the next pose sent on this link will carry.
    next_sequence: u16,
    /// When the last pose was sent on this link. `None` means one is due at once: none has been sent
    /// yet, or the interval has changed since.
    sent_at_ms: Option<u64>,
    /// The interval between poses in use for this pair, which is also the `previous` passed to
    /// `mv_proto::pose_interval_ms` for hysteresis.
    interval_ms: u32,
    /// How the avatar stands still, as this peer is told of it. `None` until there is a pose to
    /// send, and again where the peer is to be told afresh.
    still: Option<Still>,
    /// The newest pose received on this link.
    received: Option<Received>,
    /// What waits to be sent on this link in [`PeerReliable::Program`] messages.
    programs: Programs,
}

/// The newest pose received on a link: its sequence number, the pose and its time
/// ([`ClientEvent::PeerPose`]), which is what the time of a packed pose after it is taken near.
#[derive(Clone, Copy)]
struct Received {
    sequence: u16,
    pose: Pose,
    time_ms: u64,
}

/// Since when the local avatar stands still, and where. See the crate docs under *Standing still*.
struct Still {
    /// The pose movement is measured from: the first after the last real movement, and in the
    /// quiet the one that is sent.
    pose: Pose,
    /// When the avatar last really moved.
    since_ms: u64,
    /// The last moment at which the avatar was in that pose, as [`PeerDatagram::Pose::time_ms`].
    until_ms: u64,
    /// The `time_ms` of the last pose sent in the quiet. `None` while there is no quiet.
    told_ms: Option<u64>,
}

/// What waits to be sent to one joined peer with [`Client::send_program`]. It belongs to the
/// link. See the crate docs under *Programs*.
struct Programs {
    /// What waits to be sent, oldest first. A `Scene` is here only while a `Program` is ahead
    /// of it.
    queue: VecDeque<Waiting>,
    /// How many `Program`s are in the queue.
    waiting: usize,
    /// How many bytes of payload they carry together.
    waiting_bytes: usize,
}

/// What the client and one peer have left to send each other of [`PeerReliable::Program`]: the
/// buckets that message defines, for both directions. They are counted for the peer's key, over
/// every link to it and every visit, as [`PeerReliable::Program`] has both ends count.
struct Allowance {
    /// What this client may send the peer: the sender's two buckets.
    sending: Buckets,
    /// What the peer may send this client: the receiver's two buckets.
    receiving: Buckets,
}

impl Allowance {
    /// Everything: all four buckets full, as for a peer the client keeps no count for.
    fn full(now_ms: u64) -> Self {
        Self {
            sending: Buckets::full(PROGRAM_BURST_MS, now_ms),
            receiving: Buckets::full(PROGRAM_BURST_MS.saturating_add(PROGRAM_SLACK_MS), now_ms),
        }
    }

    /// The first time all four buckets are full if nothing is taken from them before then:
    /// from then on this says no more than [`Allowance::full`] does. Not in the future if they
    /// are full already.
    fn full_at_ms(&self) -> u64 {
        self.sending.full_at_ms().max(self.receiving.full_at_ms())
    }
}

/// The bucket [`PeerDatagram`] defines, counted from the other side: how much of it the peer has
/// used, in thousandths of a datagram, and when that was counted. It starts with nothing used.
#[derive(Default)]
struct Datagrams {
    used: u64,
    at_ms: u64,
}

impl Datagrams {
    /// Takes one datagram that arrived at `now_ms`, and says whether there was room for it. A
    /// clock that went back gives nothing.
    fn take(&mut self, now_ms: u64) -> bool {
        let rate = u64::from(DATAGRAMS_PER_S);
        self.used = self.used.saturating_sub(now_ms.saturating_sub(self.at_ms).saturating_mul(rate));
        self.at_ms = now_ms;
        let room = self.used + 1000 <= rate * u64::from(DATAGRAM_BURST_MS);
        if room {
            self.used += 1000;
        }
        room
    }
}

/// A message that waits for its turn on a link's `ctl` channel.
enum Waiting {
    /// A [`PeerReliable::Program`] with this payload. It goes when the sender's buckets hold
    /// enough for it.
    Program(Vec<u8>),
    /// A [`PeerReliable::Scene`] naming this manifest. It costs nothing and goes as soon as
    /// nothing is ahead of it.
    Scene(Option<BlobRef>),
    /// A [`PeerReliable::Files`] with this address, which goes as the `Scene` behind it does.
    Files(String),
}

/// The two buckets [`PeerReliable::Program`] defines, for one direction between the client and
/// one peer: one of messages and one of payload bytes. Each fills at its rate up to what that
/// rate gives in `holds_ms`. Levels are kept in thousandths, so that a rate per second adds a
/// whole number for each millisecond and nothing is lost to rounding however often the buckets
/// are filled.
struct Buckets {
    /// Thousandths of a message.
    messages: u64,
    /// Thousandths of a byte.
    bytes: u64,
    /// When the levels were last brought up to date.
    at_ms: u64,
    /// How much of each rate a bucket holds, as a time.
    holds_ms: u64,
}

impl Buckets {
    /// Two full buckets that each hold `holds_ms` of their rate.
    fn full(holds_ms: u32, now_ms: u64) -> Self {
        let holds_ms = u64::from(holds_ms);
        Self {
            messages: u64::from(PROGRAM_MESSAGES_PER_S) * holds_ms,
            bytes: u64::from(PROGRAM_BYTES_PER_S) * holds_ms,
            at_ms: now_ms,
            holds_ms,
        }
    }

    /// Adds what the time since the last call gives. A clock that went back gives nothing.
    fn fill(&mut self, now_ms: u64) {
        let elapsed = now_ms.saturating_sub(self.at_ms);
        self.at_ms = now_ms;
        let add = |level: u64, rate: u32| {
            let rate = u64::from(rate);
            level.saturating_add(rate.saturating_mul(elapsed)).min(rate * self.holds_ms)
        };
        self.messages = add(self.messages, PROGRAM_MESSAGES_PER_S);
        self.bytes = add(self.bytes, PROGRAM_BYTES_PER_S);
    }

    /// What a message with a payload of `len` bytes takes from each bucket, in thousandths.
    fn cost(len: usize) -> (u64, u64) {
        (1000, len as u64 * 1000)
    }

    /// Takes what such a message costs if both buckets hold it at `now_ms`, and says whether
    /// they did.
    fn take(&mut self, len: usize, now_ms: u64) -> bool {
        self.fill(now_ms);
        let (message, bytes) = Self::cost(len);
        let enough = self.messages >= message && self.bytes >= bytes;
        if enough {
            self.messages -= message;
            self.bytes -= bytes;
        }
        enough
    }

    /// The first time both buckets are full if nothing is taken from them before then. Not in
    /// the future if they are full already.
    fn full_at_ms(&self) -> u64 {
        let wait = |level: u64, rate: u32| {
            let rate = u64::from(rate);
            (rate * self.holds_ms).saturating_sub(level).div_ceil(rate)
        };
        let (messages, bytes) = (wait(self.messages, PROGRAM_MESSAGES_PER_S), wait(self.bytes, PROGRAM_BYTES_PER_S));
        self.at_ms.saturating_add(messages.max(bytes))
    }

    /// The first time both buckets hold what such a message costs. Not in the future if they do
    /// already.
    fn ready_at_ms(&self, len: usize) -> u64 {
        let (message, bytes) = Self::cost(len);
        let wait = |cost: u64, level: u64, rate: u32| cost.saturating_sub(level).div_ceil(u64::from(rate));
        let messages = wait(message, self.messages, PROGRAM_MESSAGES_PER_S);
        let bytes = wait(bytes, self.bytes, PROGRAM_BYTES_PER_S);
        self.at_ms.saturating_add(messages.max(bytes))
    }
}

impl Programs {
    /// Nothing waiting, as a new link starts.
    fn new() -> Self {
        Self { queue: VecDeque::new(), waiting: 0, waiting_bytes: 0 }
    }

    /// Sends from the front of the queue for as long as `sending`, the sender's buckets for
    /// this peer, hold enough for the next `Program`. A `Scene` goes as soon as it is at the
    /// front.
    fn release(&mut self, sending: &mut Buckets, key: PeerKey, now_ms: u64, out: &mut VecDeque<ClientOutput>) {
        while let Some(next) = self.queue.front() {
            if let Waiting::Program(payload) = next
                && !sending.take(payload.len(), now_ms)
            {
                return;
            }
            let message = match self.queue.pop_front() {
                Some(Waiting::Program(payload)) => {
                    self.waiting -= 1;
                    self.waiting_bytes -= payload.len();
                    PeerReliable::Program { payload }
                }
                Some(Waiting::Scene(manifest)) => PeerReliable::Scene { manifest },
                Some(Waiting::Files(address)) => PeerReliable::Files { address },
                None => return,
            };
            out.push_back(ClientOutput::SendReliable { peer: key, message });
        }
    }

    /// When [`Programs::release`] next has something to send: when `sending` holds enough for
    /// the `Program` at the front of the queue. `None` if nothing waits.
    fn due_ms(&self, sending: &Buckets) -> Option<u64> {
        match self.queue.front()? {
            Waiting::Program(payload) => Some(sending.ready_at_ms(payload.len())),
            Waiting::Scene(_) | Waiting::Files(_) => Some(sending.at_ms),
        }
    }

    /// The peer is no longer the other end of a visit: every `Program` that waits is dropped.
    /// A `Scene` that waited behind one is sent now, and a `Files` with it.
    fn end_visit(&mut self, key: PeerKey, out: &mut VecDeque<ClientOutput>) {
        for waiting in std::mem::take(&mut self.queue) {
            let message = match waiting {
                Waiting::Scene(manifest) => PeerReliable::Scene { manifest },
                Waiting::Files(address) => PeerReliable::Files { address },
                Waiting::Program(_) => continue,
            };
            out.push_back(ClientOutput::SendReliable { peer: key, message });
        }
        self.waiting = 0;
        self.waiting_bytes = 0;
    }
}

impl Client {
    /// A client for this device, connected to nothing.
    pub fn new(config: ClientConfig, identity: DeviceIdentity) -> Self {
        let key = identity.key.public();
        Self {
            direct_host: config.direct_host,
            files_address: None,
            timing: Timing {
                link_timeout_ms: u64::from(config.link_timeout_ms).max(1),
                link_retry_ms: u64::from(config.link_retry_ms).max(1),
                announce_epsilon: config.announce_epsilon,
                visit_distance: config.visit_distance,
                visit_enter_m: config.visit_enter_m,
                visit_leave_m: config.visit_leave_m.max(config.visit_enter_m),
                max_visits: if config.direct_host { 0 } else { config.max_visits.min(MAX_VISITS) },
                visit_retry_ms: u64::from(config.visit_retry_ms).max(1),
                host_pose_m: config.host_pose_m.map(|(at, away)| (at, away.max(at))),
            },
            identity,
            key,
            pose: None,
            pose_at_ms: 0,
            section: None,
            nodes: BTreeMap::new(),
            offers: BTreeMap::new(),
            ran_ms: None,
            peers: BTreeMap::new(),
            world: World::default(),
            wanted: None,
            skyline: None,
            facade: Vec::new(),
            exterior: Vec::new(),
            previews: BTreeMap::new(),
            crowd: crowd::State::default(),
            blocks: BTreeMap::new(),
            visits: BTreeMap::new(),
            world_due: false,
            at_box: BTreeSet::new(),
            signal_floor: None,
            allowances: BTreeMap::new(),
            outputs: VecDeque::new(),
            rooms: rooms::State::default(),
            words: words::State::default(),
            friends: friends::State::default(),
            relay_events: VecDeque::new(),
            tiles: tiles::State::default(),
            avatars: avatars::State::default(),
            exteriors: exteriors::State::default(),
            lists: lists::State::default(),
            relay_upload: relay::Upload::default(),
        }
    }

    /// This client's name: its device public key.
    pub fn key(&self) -> PeerKey {
        self.key
    }

    /// The identity this device acts for.
    pub fn id(&self) -> IdentityId {
        self.identity.id()
    }

    // --- node connections ---

    /// The caller opened a connection to the node it knows as `expected`. The client now waits for
    /// the node's [`NodeToClient::Challenge`], and signs in only if the challenge carries that
    /// name: a challenge naming any other node ends the connection as
    /// [`NodeLostReason::ProtocolError`]. It offers [`NODE_VERSION`], or a lower version if the
    /// connection to this node before this one ended with [`NodeLostReason::Older`].
    ///
    /// If the slot already holds a connection that got past waiting for its challenge, that
    /// connection is taken to have ended ([`NodeLostReason::Disconnected`]) and this is a new one.
    pub fn node_connected(&mut self, node: NodeSlot, expected: NodeId, now_ms: u64) {
        self.ran(now_ms);
        match self.nodes.get(&node).map(|state| state.stage) {
            Some(Stage::AwaitingChallenge) => return,
            Some(_) => self.lose_node(node, NodeLostReason::Disconnected, false, now_ms),
            None => {}
        }
        let version = self.offers.remove(&expected).unwrap_or(NODE_VERSION);
        self.nodes.insert(node, Node::new(expected, version, now_ms));
        self.tiles.touch();
        self.lists.touch();
    }

    /// A node sent a message.
    ///
    /// Follows the exchange fixed on [`NodeToClient`]: `Challenge`, then `Welcome` or `Reject`,
    /// then everything else. `Reject` and `Bye` end the connection at any point with their
    /// own reason; any other message out of that order ends it as
    /// [`NodeLostReason::ProtocolError`]. So does one the version of the session does not have.
    /// Messages on a slot that holds no connection are ignored.
    ///
    /// A `Reject` of the version the client offered ends the connection as
    /// [`NodeLostReason::Older`] while there is a lower one to offer.
    pub fn node_received(&mut self, node: NodeSlot, message: NodeToClient, now_ms: u64) {
        self.ran(now_ms);
        let Some(state) = self.nodes.get_mut(&node) else { return };
        state.heard_ms = now_ms;
        match (message, state.stage) {
            (NodeToClient::Reject(RejectReason::UnsupportedVersion), Stage::AwaitingWelcome)
                if state.version
                    > (if self.direct_host { mv_proto::DIRECT_HOST_VERSION } else { NODE_VERSION_OLDEST }) =>
            {
                self.offers.insert(state.id, state.version - 1);
                self.lose_node(node, NodeLostReason::Older, true, now_ms);
            }
            (NodeToClient::Reject(reason), _) => self.lose_node(node, NodeLostReason::Rejected(reason), true, now_ms),
            (NodeToClient::Bye(reason), _) => self.lose_node(node, NodeLostReason::Bye(reason), true, now_ms),
            (NodeToClient::Challenge { node: id, .. }, Stage::AwaitingChallenge) if id != state.id => {
                self.lose_node(node, NodeLostReason::ProtocolError, true, now_ms)
            }
            (NodeToClient::Challenge { node: id, nonce }, Stage::AwaitingChallenge) => {
                state.stage = Stage::AwaitingWelcome;
                let signature = self.identity.key.sign(DOMAIN_NODE_AUTH, &auth_message(&id, &nonce));
                let message =
                    ClientToNode::Auth { version: state.version, cert: self.identity.cert.clone(), signature };
                self.outputs.push_back(ClientOutput::SendNode { node, message });
            }
            (NodeToClient::Welcome(params), Stage::AwaitingWelcome) => {
                state.stage = Stage::Ready(params);
                let message = if self.direct_host {
                    ClientToNode::DirectHost { version: PEER_VERSION, oldest: PEER_VERSION_OLDEST }
                } else {
                    ClientToNode::Speaks { version: PEER_VERSION, oldest: PEER_VERSION_OLDEST }
                };
                self.outputs.push_back(ClientOutput::SendNode { node, message });
                self.outputs.push_back(ClientOutput::Event(ClientEvent::NodeReady { node }));
                self.avatars_welcomed(node);
                self.lists.touch();
                // Before the first announce, so that nobody is introduced from another room.
                self.service_rooms(now_ms);
                self.begin_following(node);
                if let Some(message) = self.presence_message(node) {
                    self.outputs.push_back(ClientOutput::SendNode { node, message });
                }
                let Some(state) = self.nodes.get_mut(&node) else { return };
                self.outputs.extend(self.skyline.map(|radius| state.ask_skyline(node, radius)));
                state.service_announce(node, self.pose.as_ref(), &self.timing, now_ms, &mut self.outputs);
                self.service_crowd();
                // A node holds a claim only for the session that made it, so on a new session the
                // claim is made again.
                self.service_claim(now_ms);
            }
            (NodeToClient::Avatars(said), Stage::Ready(_)) if state.version >= AVATARS_VERSION => {
                self.avatars_told(node, said, now_ms);
            }
            (NodeToClient::AvatarAnswer { hash, answer }, Stage::Ready(_)) if state.version >= AVATARS_VERSION => {
                self.avatar_answered(node, hash, answer, now_ms);
            }
            (NodeToClient::Versions { peers }, Stage::Ready(_)) => state.told = peers,
            (NodeToClient::Alive, Stage::Ready(_)) => {}
            (NodeToClient::Inside { blocks }, Stage::Ready(_)) => {
                self.apply_counts(node, blocks);
            }
            (NodeToClient::Friends { found, gone }, Stage::Ready(_)) => {
                self.apply_friends(node, found, gone);
            }
            (NodeToClient::Peers { updates, gone }, Stage::Ready(_)) => {
                self.apply_peers(node, updates, gone, now_ms);
            }
            (NodeToClient::Signal { from, signal }, Stage::Ready(_)) => self.accept_signal(node, from, signal, now_ms),
            (NodeToClient::Relay { from, frame }, Stage::Ready(_)) => self.receive_relay(node, from, frame, now_ms),
            (NodeToClient::RelayOn { route, frame }, Stage::Ready(_)) => {
                // A number the client gave no peer the node does not send.
                if let Some(&from) = state.routes.get(&route) {
                    self.receive_relay(node, from, frame, now_ms);
                }
            }
            (NodeToClient::RelayBusy { peer, attempt }, Stage::Ready(_)) => self.relay_busy(node, peer, attempt),
            (NodeToClient::Exterior(corner, bytes), Stage::Ready(_)) if state.version >= 2 => {
                self.receive_exterior(node, corner, bytes)
            }
            (NodeToClient::Skyline(batch), Stage::Ready(_)) => self.receive_skyline(node, batch),
            (NodeToClient::Crowd(crowd), Stage::Ready(_)) => self.receive_crowd(node, crowd),
            (NodeToClient::Blocks { updates, gone }, Stage::Ready(_)) => {
                self.apply_blocks(node, updates, gone);
                self.service_visits(now_ms);
            }
            (NodeToClient::Visiting { host }, Stage::Ready(_)) => self.visit_answered(node, host, Ok(false), now_ms),
            (NodeToClient::VisitingDirect { host }, Stage::Ready(_))
                if state.version >= mv_proto::DIRECT_HOST_VERSION =>
            {
                self.visit_answered(node, host, Ok(true), now_ms);
            }
            (NodeToClient::VisitRefused { host, reason }, Stage::Ready(_)) => {
                self.visit_answered(node, host, Err(reason), now_ms);
            }
            (NodeToClient::VisitEnded { host }, Stage::Ready(_)) => self.visit_ended(node, host, now_ms),
            (NodeToClient::VisitorJoined { peer }, Stage::Ready(_)) => {
                // See the crate docs under *Visiting*: one that arrives while the node holds no
                // claim is ignored, and one for a block that has its cap of visitors already at
                // this node is a protocol error.
                let Some(held) = state.held else { return };
                if state.visitors.len() >= usize::from(held.max_visitors) {
                    return self.lose_node(node, NodeLostReason::ProtocolError, true, now_ms);
                }
                let known = self.is_visitor(peer);
                self.nodes.get_mut(&node).expect("signed in").visitors.insert(peer);
                if !known {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitorJoined { peer }));
                    self.refresh_peer(peer, Some(now_ms));
                }
            }
            (NodeToClient::VisitorLeft { peer }, Stage::Ready(_)) => {
                if state.visitors.remove(&peer) {
                    self.visitors_left(BTreeSet::from([peer]));
                    self.refresh_peer(peer, Some(now_ms));
                }
            }
            (NodeToClient::Claimed { bounds }, Stage::Ready(_)) => self.claim_answered(node, bounds, None, now_ms),
            (NodeToClient::ClaimRefused { bounds, reason }, Stage::Ready(_)) => {
                self.claim_answered(node, bounds, Some(reason), now_ms);
            }
            (
                NodeToClient::Challenge { .. }
                | NodeToClient::Welcome(_)
                | NodeToClient::Peers { .. }
                | NodeToClient::Signal { .. }
                | NodeToClient::Relay { .. }
                | NodeToClient::RelayOn { .. }
                | NodeToClient::RelayBusy { .. }
                | NodeToClient::Exterior(..)
                | NodeToClient::Skyline(_)
                | NodeToClient::Crowd(_)
                | NodeToClient::Blocks { .. }
                | NodeToClient::Claimed { .. }
                | NodeToClient::ClaimRefused { .. }
                | NodeToClient::Visiting { .. }
                | NodeToClient::VisitingDirect { .. }
                | NodeToClient::VisitRefused { .. }
                | NodeToClient::VisitEnded { .. }
                | NodeToClient::VisitorJoined { .. }
                | NodeToClient::VisitorLeft { .. }
                | NodeToClient::Versions { .. }
                | NodeToClient::Alive
                | NodeToClient::Inside { .. }
                | NodeToClient::Friends { .. }
                | NodeToClient::Avatars(_)
                | NodeToClient::AvatarAnswer { .. },
                _,
            ) => self.lose_node(node, NodeLostReason::ProtocolError, true, now_ms),
        }
    }

    /// The caller could not decode what the node sent. The connection ends as
    /// [`NodeLostReason::ProtocolError`].
    pub fn node_protocol_error(&mut self, node: NodeSlot, now_ms: u64) {
        self.ran(now_ms);
        self.lose_node(node, NodeLostReason::ProtocolError, true, now_ms);
    }

    /// The connection to a node closed. Its introductions are dropped; peers no other node lists
    /// are gone.
    pub fn node_disconnected(&mut self, node: NodeSlot, now_ms: u64) {
        self.ran(now_ms);
        self.lose_node(node, NodeLostReason::Disconnected, false, now_ms);
    }

    // --- peer links ---

    /// The transport produced a signalling payload that must reach `peer`.
    ///
    /// The client wraps it in a [`Signal`], signed and numbered as that type's docs say, and sends
    /// the same one through two of the nodes that list the peer, those it heard from last, or through the
    /// only one that does. So it arrives although one of the two may be dead or drop it. The receiver takes
    /// the copy that comes first and drops the other for its number.
    ///
    /// It would also drop a signal that a later one had overtaken. So the nodes are chosen once for an
    /// attempt at the link and no other takes part in it: each of the two carries every signal of the
    /// attempt in order, and whichever brings one first has brought all before it. One that no longer lists
    /// the peer is left out, and only if none is left, or if nothing was sent for
    /// [`SIGNAL_NODES_KEPT_MS`], are they chosen again.
    ///
    /// A payload for a peer that is not introduced, for a link the client is not holding, or longer than
    /// [`MAX_SIGNAL_PAYLOAD_LEN`] (which the node would drop) is dropped.
    pub fn link_signal(&mut self, peer: PeerKey, payload: Vec<u8>, now_ms: u64) {
        self.ran(now_ms);
        if payload.len() > MAX_SIGNAL_PAYLOAD_LEN {
            return;
        }
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        if matches!(entry.link, Link::Backoff { .. }) {
            return;
        }
        if payload.starts_with(mv_proto::RELAY_PREFIX) {
            return; // Only the Noise state machine may sign relay handshakes.
        }
        if entry.signal_nodes.is_empty() || now_ms.saturating_sub(entry.signalled_ms) >= SIGNAL_NODES_KEPT_MS {
            let mut lists: Vec<_> = self.nodes.iter().filter(|(_, node)| node.introduces(&peer)).collect();
            // Of two it heard from in the same moment the one on the lower slot comes first.
            lists.sort_by_key(|(_, node)| std::cmp::Reverse(node.heard_ms));
            entry.signal_nodes = lists.into_iter().take(SIGNAL_NODES).map(|(slot, _)| *slot).collect();
        }
        entry.signalled_ms = now_ms;
        let nodes = entry.signal_nodes.clone();
        let _ = self.send_signal(&nodes, peer, payload, now_ms);
    }

    /// Signs and numbers this payload for `peer` and sends it through each of these nodes. Returns the
    /// signature, or nothing if the counter has run out.
    fn send_signal(&mut self, nodes: &[NodeSlot], peer: PeerKey, payload: Vec<u8>, now_ms: u64) -> Option<[u8; 64]> {
        let entry = self.peers.get_mut(&peer).expect("introduced");
        let counter = match entry.signal_sent {
            Some(u64::MAX) => return None,
            Some(last) => now_ms.max(last + 1),
            None => now_ms,
        };
        entry.signal_sent = Some(counter);
        let signature = self.identity.key.sign(DOMAIN_SIGNAL, &signal_message(&self.key, &peer, counter, &payload));
        let tag = signature.0.0;
        let message = ClientToNode::Signal { to: peer, signal: Signal { counter, payload, signature } };
        for node in nodes {
            self.outputs.push_back(ClientOutput::SendNode { node: *node, message: message.clone() });
        }
        Some(tag)
    }

    /// The transport opened the link to `peer`. The client sends its [`PeerReliable::Hello`], and
    /// the peer is joined once a valid `Hello` from it has arrived too.
    pub fn link_opened(&mut self, peer: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        let Link::Connecting { opened, proven, .. } = &mut entry.link else { return };
        if *opened {
            return;
        }
        *opened = true;
        let proven = *proven;
        let message = PeerReliable::Hello { cert: self.identity.cert.clone() };
        self.outputs.push_back(ClientOutput::SendReliable { peer, message });
        if let Some(identity) = proven {
            self.join(peer, identity, now_ms);
        }
    }

    /// The peer sent a message on the reliable channel.
    ///
    /// Applies the checks on [`PeerReliable::Hello`]: the certificate must verify at `now_ms` and
    /// name the key the link was opened to. If either fails the link is closed and retried later.
    /// A second `Hello` on a link is ignored, so the proven identity cannot change mid-link.
    ///
    /// A [`PeerReliable::Scene`] from a joined peer is passed up unread as
    /// [`ClientEvent::PeerScene`]. From a peer that is not joined it is dropped, as `Hello` rules
    /// for everything that comes before it. That also drops one that arrives after the peer's
    /// `Hello` and before the transport has said the link is open, and nothing is lost by it: a
    /// peer sends `Scene` only once it has this client's `Hello`, which the client sends when
    /// the link opens.
    ///
    /// A [`PeerReliable::Program`] from a peer that is not joined is dropped in the same way.
    /// From a joined peer it is counted against what [`PeerReliable::Program`] allows a
    /// receiver to be sent, and one beyond that, or with a payload longer than
    /// [`MAX_PROGRAM_PAYLOAD_LEN`], closes the link as [`Client::link_protocol_error`] does. One
    /// within it is passed up unread as [`ClientEvent::PeerProgram`] if the peer is the other
    /// end of a visit now, and is dropped if it is not (see the crate docs under *Programs*).
    /// The count is the peer's and not the link's: what the peer sent on the links before
    /// this one counts as if it had come on this one.
    pub fn link_reliable(&mut self, peer: PeerKey, message: PeerReliable, now_ms: u64) {
        self.ran(now_ms);
        match message {
            PeerReliable::Hello { cert } => {
                let Some(entry) = self.peers.get_mut(&peer) else { return };
                let Link::Connecting { opened, proven, .. } = &mut entry.link else { return };
                if proven.is_some() {
                    return;
                }
                let verified = if cert.device == peer { cert.verify(now_ms).ok() } else { None };
                let Some(identity) = verified else {
                    entry.fail(peer, true, &self.timing, now_ms, &mut self.outputs);
                    return;
                };
                *proven = Some(identity);
                if *opened {
                    self.join(peer, identity, now_ms);
                }
            }
            PeerReliable::Scene { manifest } => {
                if self.is_joined(peer) {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerScene { peer, manifest }));
                }
            }
            PeerReliable::Program { payload } => {
                let visit = self.shares_visit(peer);
                let Some(entry) = self.peers.get_mut(&peer) else { return };
                if !matches!(entry.link, Link::Joined(_)) {
                    return;
                }
                // Counted first, whoever the peer is to this client, and against what the peer
                // has left whatever link it came on: see `PeerReliable::Program`.
                let allowed =
                    payload.len() <= MAX_PROGRAM_PAYLOAD_LEN && entry.allowance.receiving.take(payload.len(), now_ms);
                if !allowed {
                    entry.fail(peer, true, &self.timing, now_ms, &mut self.outputs);
                } else if visit {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerProgram { peer, payload }));
                }
            }
            PeerReliable::Emote { .. } | PeerReliable::About { .. } | PeerReliable::Say { .. } => {
                self.hear(peer, message, now_ms)
            }
            PeerReliable::Files { address } => {
                let Some(entry) = self.peers.get_mut(&peer) else { return };
                if !matches!(entry.link, Link::Joined(_)) {
                    return;
                }
                if address.len() > MAX_FILES_ADDRESS_LEN {
                    entry.fail(peer, true, &self.timing, now_ms, &mut self.outputs);
                } else if entry.direct_only {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerFiles { peer, address }));
                }
            }
        }
    }

    /// The peer sent a datagram on the unreliable channel.
    ///
    /// Datagrams from a peer that is not joined are ignored, as [`PeerReliable::Hello`] requires.
    /// So are those beyond the rate [`PeerDatagram`] gives a receiver. A pose is kept only if its
    /// sequence number is newer than the last kept on this link (see [`sequence_newer`]), with a
    /// section or without. It is reported as [`ClientEvent::PeerPose`], and its section after it
    /// as [`ClientEvent::PeerSection`].
    pub fn link_datagram(&mut self, peer: PeerKey, message: PeerDatagram, now_ms: u64) {
        self.ran(now_ms);
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        let Link::Joined(joined) = &mut entry.link else { return };
        // A packed time is the one nearest the last kept, or for the first nearest this clock.
        let near = joined.received.as_ref().map_or(now_ms, |received| received.time_ms);
        let Posed { sequence, time_ms, interval_ms, pose, program: section } = message.posed(near);
        if !entry.datagrams.take(now_ms) || joined.received.is_some_and(|last| !sequence_newer(sequence, last.sequence))
        {
            return;
        }
        // Whoever draws the pose or measures from it counts on numbers.
        let placed = [Some(pose.head), pose.left_hand, pose.right_hand].into_iter().flatten();
        let turned = placed.flat_map(|at| at.position.into_iter().chain(at.rotation));
        if !turned.chain(pose.position).chain(pose.velocity).all(f32::is_finite) {
            return;
        }
        joined.received = Some(Received { sequence, pose, time_ms });
        self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerPose { peer, pose, time_ms, interval_ms }));
        if let Some(bytes) = section {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerSection { peer, bytes }));
        }
        self.refresh_peer(peer, Some(now_ms));
    }

    /// The caller could not decode what the peer sent on a channel. The link is closed and
    /// retried later.
    pub fn link_protocol_error(&mut self, peer: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        entry.fail(peer, true, &self.timing, now_ms, &mut self.outputs);
    }

    /// The application closes the link to `peer` because the peer broke a protocol the client
    /// does not follow itself: the content machine caught it breaking the rules of the `blob`
    /// channel (see [`mv_proto::PeerBlob`] under *What breaks the protocol*).
    ///
    /// It is [`Client::link_protocol_error`] under the name the application calls it by, and
    /// does exactly what that does: the transport is told to close the link, the peer is
    /// reported left if it was joined, and the link is opened again after
    /// [`ClientConfig::link_retry_ms`] if the peer is still introduced, or at once when the
    /// peer makes the offer and signals (see *Retrying links* in the crate docs). A peer
    /// that is not introduced, or whose link is already waiting to be retried, is left as it
    /// is. Nothing keeps the peer away for longer than that: only a node decides who is
    /// introduced.
    pub fn close_peer(&mut self, peer: PeerKey, now_ms: u64) {
        self.link_protocol_error(peer, now_ms);
    }

    /// The transport says the link to `peer` is closed, or could not be opened. It is retried
    /// later if the peer is still introduced, and at once if it ran over a relay that ended with its
    /// node and another node introduces the peer (see *Retrying links* in the crate docs).
    pub fn link_closed(&mut self, peer: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        let reroute = entry.reroute && !matches!(entry.link, Link::Backoff { .. });
        entry.fail(peer, false, &self.timing, now_ms, &mut self.outputs);
        if reroute {
            entry.open(peer, &self.key, &self.timing, now_ms, &mut self.outputs);
        }
    }

    // --- application ---

    /// The local avatar's latest pose. Nothing is announced or sent until the first call.
    ///
    /// Call it at every step, also with a pose that has not changed: that the avatar still stands
    /// there is news to whoever draws it, and what makes its next movement begin on time (see the
    /// crate docs under *Standing still*).
    ///
    /// Sends whatever the new pose makes due: an [`ClientToNode::Announce`] to each node the
    /// avatar has moved far enough from, a [`PeerDatagram`] to each joined peer whose
    /// interval has passed, and a [`ClientToNode::Visit`] or [`ClientToNode::Leave`] for each
    /// block the avatar has come near or gone away from.
    ///
    /// A position with a coordinate that is not a finite number is announced to no node: a node
    /// takes one as a protocol error and ends the session (see [`ClientToNode::Announce`]). For
    /// as long as the pose stays like that the client announces nothing at all, not the
    /// heartbeat either, so its sessions run out, and its claim and its visits with them.
    pub fn set_pose(&mut self, pose: Pose, now_ms: u64) {
        self.ran(now_ms);
        self.pose = Some(pose);
        self.pose_at_ms = now_ms;
        for (slot, node) in &mut self.nodes {
            node.service_announce(*slot, Some(&pose), &self.timing, now_ms, &mut self.outputs);
        }
        if pose.position.iter().all(|coordinate| coordinate.is_finite()) {
            self.tiles.moved(District::at(pose.position));
            self.lists.moved(District::at(pose.position));
        }
        // Every interval is worked out again below, so which hosts this changed does not matter.
        self.settle_boxes();
        self.service_poses(now_ms);
        self.service_visits(now_ms);
        self.service_rooms(now_ms);
    }

    /// What goes behind the avatar's pose from now on, and to whom: bytes of a block's program,
    /// which the client does not read. See the crate docs under *Sections*.
    ///
    /// Every pose to a peer of `to` carries these same bytes until the next call, which replaces
    /// both. A peer of `to` that is not joined is sent them once it is. With no bytes, or nobody
    /// to send them to, every pose is a plain one.
    ///
    /// No pose is sent for the sake of new bytes. Where a section comes or goes for a visitor of
    /// the block this client hosts, the interval to that visitor changes with it, and the pose
    /// that says so is sent now, or the fastest interval after the last one if that is later. A
    /// section that comes for a peer in the quiet ends that, so the next pose to it is due one
    /// interval after the last, which may be now.
    ///
    /// `rests` says that the bytes say what those of the call before did, whatever a clock in them
    /// shows. Without it they are news until the next call, and nobody they go to is sent poses less
    /// often because the avatar stands still.
    ///
    /// The answer says whether the bytes were taken. More than [`MAX_SECTION_LEN`] of them are
    /// not, and there is no section then.
    pub fn set_section(&mut self, bytes: Vec<u8>, to: &[PeerKey], rests: bool, now_ms: u64) -> bool {
        self.ran(now_ms);
        let fits = bytes.len() <= MAX_SECTION_LEN;
        let rested_ms = self.section.as_ref().and_then(|section| section.rests_ms);
        let rests_ms = rests.then(|| rested_ms.unwrap_or(now_ms));
        self.section =
            (fits && !bytes.is_empty()).then(|| Section { bytes, to: to.iter().copied().collect(), rests_ms });
        self.service_poses(now_ms);
        fits
    }

    /// The world: its list of nodes, the one list everybody in the world shares, and its areas, which
    /// together decide which two nodes arbitrate each district ([`World::district_nodes`]) and the rules a
    /// block keeps there ([`World::check`]). A world with no nodes means the list is not known.
    ///
    /// It may be called at any time with another world, and the same one again, its list in whatever order,
    /// changes nothing. What a change does is in the crate docs under *When the world's list of nodes
    /// changes*: a change of the areas goes the same way, since what it changes is which two nodes
    /// arbitrate a district. A claim that the new rules of its district would refuse is not given up by
    /// the client: its nodes decide, as with every claim they are asked for again.
    ///
    /// The world is needed to host: it says which nodes a claim goes to. A claim that was refused
    /// ([`ClientEvent::BlockRefused`]) is the caller's to make again. It also says which nodes the caller
    /// keeps connected ([`Client::wanted_nodes`]).
    ///
    /// It also says whose word about a block counts (see the crate docs under *Whose word about a
    /// block counts*). With none set, every block a node lists is taken. This applies at once and
    /// both ways to what the nodes have listed already. A block that no longer counts is reported
    /// gone, and a visit to it, or one asked of a node whose listing no longer counts, is left. A
    /// block that counts now is reported seen. What else this makes due is for the next
    /// [`Client::tick`], which [`Client::next_deadline_ms`] then says is due: a claim at a node, a visit
    /// to ask for, and a pose where the interval to a host changed with the visit or with the block's
    /// box.
    pub fn set_world(&mut self, world: World) {
        let same = |a: &[NodeId], b: &[NodeId]| a.iter().all(|node| b.contains(node));
        let (nodes, was) = (world.nodes(), self.world.nodes());
        if same(nodes, was) && same(was, nodes) && world.areas() == self.world.areas() {
            return;
        }
        self.world = world;
        self.world_due = !self.nodes.is_empty();
        self.tiles.touch();
        self.avatars_moved();
        self.retarget_claim();
        let listed: BTreeSet<PeerKey> = self.nodes.values().flat_map(|node| node.blocks.keys()).copied().collect();
        for host in listed {
            self.reconcile_block(host);
        }
        self.settle_previews();
        self.lists_moved();
        self.settle_visits(None);
        self.refresh_hosts(None);
    }

    /// Every block the nodes currently list, sorted by host. The client's own is not among them.
    pub fn blocks(&self) -> Vec<Block> {
        self.blocks.values().copied().collect()
    }

    /// Every block the client visits, is asking to visit or waits to ask for, sorted by host.
    /// See the crate docs under *Visiting*.
    pub fn visits(&self) -> Vec<VisitView> {
        self.visits
            .iter()
            .map(|(host, visit)| {
                let status = match visit.refused {
                    _ if self.is_visiting(*host) => VisitStatus::Visiting,
                    Some(reason) => VisitStatus::Refused(reason),
                    None if self.holds_visit(host) => VisitStatus::Asking,
                    None => VisitStatus::Waiting,
                };
                VisitView { host: *host, status }
            })
            .collect()
    }

    /// The visitors of the block this client hosts, sorted by key.
    pub fn visitors(&self) -> Vec<PeerKey> {
        let all: BTreeSet<PeerKey> = self.nodes.values().flat_map(|node| &node.visitors).copied().collect();
        all.into_iter().collect()
    }

    /// Whether `peer` is a visitor of the block this client hosts: [`ClientEvent::VisitorJoined`]
    /// was reported for it and [`ClientEvent::VisitorLeft`] has not been since. The same as
    /// finding it in [`Client::visitors`], without building the list.
    pub fn is_visitor(&self, peer: PeerKey) -> bool {
        self.nodes.values().any(|node| node.visitors.contains(&peer))
    }

    /// Whether the client is a visitor of the block `host` hosts: [`ClientEvent::VisitStarted`]
    /// was reported for it and [`ClientEvent::VisitOver`] has not been since. The same as
    /// finding it in [`Client::visits`] as [`VisitStatus::Visiting`], without building the list.
    pub fn is_visiting(&self, host: PeerKey) -> bool {
        visiting(&self.nodes, &host)
    }

    /// Whether the client holds a visit to the block of `host` at any node: asked for or admitted.
    fn holds_visit(&self, host: &PeerKey) -> bool {
        self.nodes.values().any(|node| node.visits.get(host).is_some_and(|at| at.held()))
    }

    /// Whether `peer` is the other end of a visit: a visitor of the block this client hosts, or
    /// the host of a block this client is a visitor of. It is what [`PeerReliable::Program`]
    /// asks of the two ends, beside the link.
    fn shares_visit(&self, peer: PeerKey) -> bool {
        self.is_visitor(peer) || self.is_visiting(peer)
    }

    /// Whether `peer` is joined: its link is open and its valid [`PeerReliable::Hello`] has
    /// arrived, so [`ClientEvent::PeerJoined`] was reported for it and [`ClientEvent::PeerLeft`]
    /// has not been since. The same as [`PeerView::joined`] in [`Client::peers`], without
    /// building the list.
    pub fn is_joined(&self, peer: PeerKey) -> bool {
        self.peers.get(&peer).is_some_and(|entry| matches!(entry.link, Link::Joined(_)))
    }

    /// Sends `peer` a [`PeerReliable::Scene`] naming `manifest`, if the peer is joined. Returns
    /// whether it was sent: to a peer that is not joined nothing is, because until the peer's
    /// `Hello` has arrived nothing proves who is at the other end of the link.
    ///
    /// The client sends what it is given. When a host sends a `Scene` and to whom is ruled on
    /// [`PeerReliable::Scene`], and those rules are the caller's to keep: the client does not
    /// check that it hosts a block or that the peer is a visitor of it (see the crate docs
    /// under *Content*).
    ///
    /// It is sent at once, unless payloads handed to [`Client::send_program`] for this peer
    /// are still waiting. Then it takes its place behind them and goes out when the last of
    /// them has, or at once if they are dropped because the visit ends, so that a `Scene`
    /// keeps its order among `Program`s as [`PeerReliable::Program`] says it does. It counts
    /// as sent here either way. Like them it is lost if the link closes first.
    ///
    /// A `Scene` that names a manifest has a [`PeerReliable::Files`] right before it if there is an address to
    /// tell ([`Client::set_files_address`]) and the peer speaks a version that has the message.
    pub fn send_scene(&mut self, peer: PeerKey, manifest: Option<BlobRef>, now_ms: u64) -> bool {
        self.ran(now_ms);
        let knows = self.agreed_version(&peer).is_some_and(|version| version >= FILES_VERSION);
        let address = self.files_address.clone().filter(|_| manifest.is_some() && knows);
        let Some(entry) = self.peers.get_mut(&peer) else { return false };
        let Link::Joined(joined) = &mut entry.link else { return false };
        joined.programs.queue.extend(address.map(Waiting::Files));
        joined.programs.queue.push_back(Waiting::Scene(manifest));
        joined.programs.release(&mut entry.allowance.sending, peer, now_ms, &mut self.outputs);
        true
    }

    /// The blobs of the block this client hosts can be had over HTTPS at this address, or nowhere but on its
    /// links. Visitors are told with the next [`Client::send_scene`] ([`PeerReliable::Files`]). Returns whether it
    /// was taken: one longer than [`MAX_FILES_ADDRESS_LEN`] is not, and only a standalone host has one.
    pub fn set_files_address(&mut self, address: Option<String>) -> bool {
        if address.as_ref().is_some_and(|address| !self.direct_host || address.len() > MAX_FILES_ADDRESS_LEN) {
            return false;
        }
        self.files_address = address;
        true
    }

    /// Takes `payload` to send `peer` as a [`PeerReliable::Program`]: bytes of a block's
    /// program, which the client does not read. See the crate docs under *Programs*.
    ///
    /// The peer must be joined and the other end of a visit: a visitor of the block this client
    /// hosts ([`Client::is_visitor`]), or the host of a block this client is a visitor of
    /// ([`Client::is_visiting`]). The payload is then put behind those already waiting for that
    /// peer, and the queue is sent from as far as the rates of [`PeerReliable::Program`] allow
    /// at `now_ms`: a payload for a peer that has been sent little of late goes out before
    /// this returns. The rest goes out from [`Client::tick`], and [`Client::next_deadline_ms`]
    /// says when. What the rates allow is counted for the peer over every link to it, so a new
    /// link allows no more than the time since the last message does.
    ///
    /// The answer says whether the payload was taken. One that was not is not kept, and
    /// nothing else changes.
    pub fn send_program(&mut self, peer: PeerKey, payload: Vec<u8>, now_ms: u64) -> ProgramSend {
        self.ran(now_ms);
        if payload.len() > MAX_PROGRAM_PAYLOAD_LEN {
            return ProgramSend::TooLong;
        }
        if !self.shares_visit(peer) {
            return ProgramSend::NotLinked;
        }
        let Some(entry) = self.peers.get_mut(&peer) else { return ProgramSend::NotLinked };
        let Link::Joined(joined) = &mut entry.link else { return ProgramSend::NotLinked };
        let (programs, sending) = (&mut joined.programs, &mut entry.allowance.sending);
        // What the time since the last tick allows goes first, so that a caller that ticks
        // late is not told the queue is full when it need not be.
        programs.release(sending, peer, now_ms, &mut self.outputs);
        if programs.waiting >= PROGRAM_QUEUE_MESSAGES || programs.waiting_bytes + payload.len() > PROGRAM_QUEUE_BYTES {
            return ProgramSend::Full;
        }
        programs.waiting += 1;
        programs.waiting_bytes += payload.len();
        programs.queue.push_back(Waiting::Program(payload));
        programs.release(sending, peer, now_ms, &mut self.outputs);
        ProgramSend::Queued
    }

    /// Tell every node Bye and close every link. Outputs the messages; the caller then
    /// disconnects.
    ///
    /// Sends [`ClientToNode::Bye`] to each signed-in node, closes each link the transport holds,
    /// and reports [`ClientEvent::PeerLeft`] for each joined peer, [`ClientEvent::BlockGone`]
    /// for each block, an empty [`ClientEvent::Facade`] for each preview, [`ClientEvent::VisitOver`] for each visit the application was told of and
    /// [`ClientEvent::VisitorLeft`] for each visitor. Afterwards the client holds no node
    /// connection, no peer, no block and no visit. It keeps its pose, its section, what it wants
    /// to host, its person's avatar file, and what it and each peer have left to send each other of
    /// [`PeerReliable::Program`] where that is not everything (see the crate docs under *Programs*), and can be
    /// connected again.
    pub fn leave(&mut self, now_ms: u64) {
        self.ran(now_ms);
        let mut visitors = BTreeSet::new();
        for (host, visit) in std::mem::take(&mut self.visits) {
            visit.over(host, self.is_visiting(host), &mut self.outputs);
        }
        for (slot, node) in std::mem::take(&mut self.nodes) {
            if node.is_ready() {
                self.outputs.push_back(ClientOutput::SendNode { node: slot, message: ClientToNode::Bye });
            }
            visitors.extend(node.visitors);
        }
        let friends: Vec<PeerKey> = self.friends.peers().collect();
        friends.into_iter().for_each(|peer| self.reconcile_friend(peer));
        self.forget_tiles();
        self.leave_avatars();
        self.leave_lists();
        self.reconcile_previews_in(BTreeSet::new(), self.previews.keys().copied().collect());
        self.visitors_left(visitors);
        self.unsettle_claim();
        self.at_box.clear();
        self.relay_upload = relay::Upload::default();
        for (key, peer) in std::mem::take(&mut self.peers) {
            if peer.relay.is_some() {
                self.relay_events.push_back(RelayEvent::Closed(key));
            }
            self.signal_floor = self.signal_floor.max(peer.signal_sent);
            let allowance = peer.forget(key, &mut self.outputs);
            self.remember_allowance(key, allowance, now_ms);
        }
        for host in std::mem::take(&mut self.blocks).into_keys() {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::BlockGone { host }));
        }
    }

    /// Runs everything due at `now_ms`. Safe to call early or late.
    ///
    /// Ends the connection to each node that has been silent or off the world's list for too long, makes the
    /// claim where and when it is due, gives it up at each node that is to hold it no longer, sends
    /// due announces and poses (at most one of each per node or peer, however late the call), gives
    /// up link attempts that passed their deadline, reopens failed links whose retry time has come,
    /// asks for the visits whose time to ask has come, forgets the hosts it may ask again at once,
    /// and sends what waits of [`Client::send_program`] as far as the time that has passed allows.
    /// A late call sends no more of that than a sender may have saved up (see
    /// [`PeerReliable::Program`]). It also forgets what it remembered of [`PeerReliable::Program`]
    /// for each peer that is no longer introduced and whose buckets would all be full by now. No
    /// deadline is set for that: the next call does it.
    pub fn tick(&mut self, now_ms: u64) {
        self.ran(now_ms);
        self.world_due = false;
        let slots: Vec<NodeSlot> = self.nodes.keys().copied().collect();
        for slot in &slots {
            if self.nodes[slot].silent_at_ms().is_some_and(|at_ms| now_ms >= at_ms) {
                self.lose_node(*slot, NodeLostReason::Silent, true, now_ms);
            }
        }
        self.service_claim(now_ms);
        // After the claim, which may have kept a node until now.
        for slot in slots {
            if self.removed_at_ms(slot).is_some_and(|at_ms| now_ms >= at_ms) {
                self.lose_node(slot, NodeLostReason::Removed, true, now_ms);
            }
        }
        self.service_relay_upload(now_ms);
        let mut expired = Vec::new();
        let pose = self.pose.as_ref();
        for (slot, node) in &mut self.nodes {
            node.service_announce(*slot, pose, &self.timing, now_ms, &mut self.outputs);
        }
        for (key, peer) in &mut self.peers {
            if peer.relay_request.as_ref().is_some_and(|(_, _, until)| *until <= now_ms) {
                peer.relay_request = None;
            }
            if peer.relay.as_ref().is_some_and(|r| r.expired(now_ms)) {
                expired.push(*key);
            }
            match peer.link {
                Link::Connecting { deadline_ms, .. } if now_ms >= deadline_ms => {
                    peer.fail(*key, true, &self.timing, now_ms, &mut self.outputs);
                }
                Link::Backoff { retry_at_ms } if now_ms >= retry_at_ms => {
                    peer.open(*key, &self.key, &self.timing, now_ms, &mut self.outputs);
                }
                Link::Connecting { .. } | Link::Backoff { .. } | Link::Joined(_) => {}
            }
        }
        self.service_poses(now_ms);
        for key in expired {
            self.close_relay(key);
        }
        self.service_visits(now_ms);
        self.service_rooms(now_ms);
        self.service_about(now_ms);
        self.service_emotes(now_ms);
        self.service_tiles(now_ms);
        self.service_lists(now_ms);
        self.service_avatars(now_ms);
        for node in self.nodes.values_mut() {
            node.ask_at_ms.retain(|_, at_ms| *at_ms > now_ms);
        }
        self.settle_programs();
        for (key, peer) in &mut self.peers {
            if let Link::Joined(joined) = &mut peer.link {
                joined.programs.release(&mut peer.allowance.sending, *key, now_ms, &mut self.outputs);
            }
        }
        self.allowances.retain(|_, allowance| allowance.full_at_ms() > now_ms);
    }

    /// The next time `tick` has work to do, if any.
    ///
    /// The earliest of: each node's next announce, each link attempt's deadline, each failed
    /// link's retry time, each joined peer's next pose, each time the next payload that waits
    /// of [`Client::send_program`] may be sent to its peer, each time the client may ask a
    /// node for a visit to a host again (which is when it asks if the visit is waiting, and when it
    /// forgets the time), when the claim is to be made or looked at again, when a node will have
    /// been silent or off the world's list for too long, when a room is given up, and at once after that list has changed.
    /// While it is signed in to a node the client also asks to be called every few
    /// seconds, because only time in which it was running counts towards that. A time that is not
    /// in the future means `tick` has work now.
    pub fn next_deadline_ms(&self) -> Option<u64> {
        let pose = self.pose.as_ref();
        let nodes = self.nodes.values().filter_map(|node| node.announce_due_ms(pose, &self.timing));
        let peers = self.peers.values().filter_map(|peer| match &peer.link {
            Link::Connecting { deadline_ms, .. } => Some(*deadline_ms),
            Link::Backoff { retry_at_ms } => Some(*retry_at_ms),
            Link::Joined(joined) => {
                let program = joined.programs.due_ms(&peer.allowance.sending);
                pose.map(|_| joined.pose_due_ms()).into_iter().chain(program).min()
            }
        });
        let asks = self.nodes.values().flat_map(|node| node.ask_at_ms.values().copied());
        let due = self.world_due.then_some(0);
        let removed = self.nodes.keys().filter_map(|slot| self.removed_at_ms(*slot));
        let claim = self.wanted.and_then(|wanted| wanted.look_at_ms);
        let listen_ms = self.ran_ms.map_or(0, |ran_ms| ran_ms.saturating_add(LISTEN_MS));
        let silence = self.nodes.values().filter_map(|node| Some(node.silent_at_ms()?.min(listen_ms)));
        let relays = self.peers.values().filter_map(|p| p.relay.as_ref()?.deadline);
        let visits = asks.chain(due).chain(removed).chain(claim);
        nodes
            .chain(peers)
            .chain(visits)
            .chain(silence)
            .chain(relays)
            .chain(self.relay_upload.deadline())
            .chain(self.rooms.due_ms())
            .chain(self.about_due_ms())
            .chain(self.emote_due_ms())
            .chain(self.tiles_due_ms())
            .chain(self.lists_due_ms())
            .chain(self.avatars_due_ms())
            .min()
    }

    /// Takes the next output, oldest first.
    pub fn poll_output(&mut self) -> Option<ClientOutput> {
        self.outputs.pop_front()
    }

    /// Every currently introduced peer, sorted by key.
    pub fn peers(&self) -> Vec<PeerView> {
        self.peers
            .iter()
            .map(|(key, peer)| {
                let (identity, joined, pose) = match &peer.link {
                    Link::Connecting { proven, .. } => (*proven, false, None),
                    Link::Joined(joined) => {
                        (Some(joined.identity), true, joined.received.map(|received| received.pose))
                    }
                    Link::Backoff { .. } => (None, false, None),
                };
                PeerView { peer: *key, identity, joined, receive: peer.flags.receive, send: peer.flags.send, pose }
            })
            .collect()
    }

    /// The node the caller said this slot connects to, while the slot holds a connection.
    pub fn node_id(&self, node: NodeSlot) -> Option<NodeId> {
        Some(self.nodes.get(&node)?.id)
    }

    /// The rules the node on this slot set in its [`NodeToClient::Welcome`], while signed in.
    pub fn session_params(&self, node: NodeSlot) -> Option<SessionParams> {
        match self.nodes.get(&node)?.stage {
            Stage::Ready(params) => Some(params),
            Stage::AwaitingChallenge | Stage::AwaitingWelcome => None,
        }
    }

    /// The version of the session with the node on this slot, while signed in. See [`NODE_VERSION`].
    pub fn node_version(&self, node: NodeSlot) -> Option<u16> {
        self.nodes.get(&node).filter(|node| node.is_ready()).map(|node| node.version)
    }

    /// The version this client may speak with `peer` on their link, while a node introduces it: the
    /// lower of the two newest, by the node that says the least (see [`PEER_VERSION`]). A message
    /// of a later version must not be sent to it.
    pub fn agreed_version(&self, peer: &PeerKey) -> Option<u16> {
        agreed_version(&self.nodes, peer)
    }

    // --- internals ---

    /// Every call that comes with the time begins here. See [`RUNNING_GAP_MS`]. The first after the
    /// world's list has changed is when a node counts as leaving from.
    ///
    /// Nothing has happened later than now, whatever a clock that was set back says, and nothing is due
    /// later than it was before. Everything that is waited for would otherwise be put off by as much as
    /// the clock was set back: the next announce too, without which a node ends the session.
    fn ran(&mut self, now_ms: u64) {
        let ran_ms = self.ran_ms.replace(now_ms).unwrap_or(now_ms);
        let gap = now_ms.saturating_sub(ran_ms) > RUNNING_GAP_MS;
        for node in self.nodes.values_mut() {
            node.heard_ms = if gap { now_ms } else { node.heard_ms.min(now_ms) };
            let leaving = off_list(self.world.nodes(), node.id);
            node.leaving_ms = leaving.then(|| node.leaving_ms.map_or(now_ms, |since_ms| since_ms.min(now_ms)));
        }
        if now_ms < ran_ms {
            self.claim_not_later_than(now_ms);
            self.set_back(now_ms, ran_ms - now_ms);
        }
    }

    /// The clock was set back by `back_ms` and says `now_ms`. Every time something is due moves with it,
    /// so what is left of each wait stays what it was. The claim and the two times [`Client::ran`] keeps for
    /// each node are seen to apart, and a pose that waits for longer than its interval goes out at once
    /// ([`Peer::service_pose`]).
    fn set_back(&mut self, now_ms: u64, back_ms: u64) {
        let sooner = |at_ms: &mut u64| *at_ms = at_ms.saturating_sub(back_ms);
        for node in self.nodes.values_mut() {
            node.announced.iter_mut().for_each(|announced| sooner(&mut announced.at_ms));
            node.ask_at_ms.values_mut().for_each(sooner);
        }
        for peer in self.peers.values_mut() {
            match &mut peer.link {
                Link::Connecting { deadline_ms: at_ms, .. } | Link::Backoff { retry_at_ms: at_ms } => sooner(at_ms),
                Link::Joined(joined) => {
                    joined.section_ms.iter_mut().for_each(sooner);
                    joined.still.iter_mut().for_each(|still| sooner(&mut still.since_ms));
                }
            }
            sooner(&mut peer.signalled_ms);
            peer.relay_request.iter_mut().for_each(|(_, _, until_ms)| sooner(until_ms));
            peer.relay.iter_mut().flat_map(|relay| &mut relay.deadline).for_each(sooner);
        }
        if let Some(Section { rests_ms: Some(rests_ms), .. }) = &mut self.section {
            sooner(rests_ms);
        }
        let allowances = self.peers.values_mut().map(|peer| &mut peer.allowance).chain(self.allowances.values_mut());
        for buckets in allowances.flat_map(|allowance| [&mut allowance.sending, &mut allowance.receiving]) {
            buckets.at_ms = buckets.at_ms.min(now_ms);
        }
        self.rooms.set_back(back_ms);
        self.avatars.set_back(back_ms);
        self.exteriors.resting.set_back(back_ms);
        self.lists.set_back(back_ms);
        self.relay_upload.set_back(now_ms, back_ms);
    }

    /// When the connection to the node on this slot ends because it is off the world's list: as soon as
    /// the time for that has come and nothing needs it, or at the latest. `None` while it is on the list.
    fn removed_at_ms(&self, slot: NodeSlot) -> Option<u64> {
        let leaving_ms = self.nodes.get(&slot)?.leaving_ms?;
        let needed = self.relays_over(slot) || self.holds_block_alone(slot);
        Some(leaving_ms.saturating_add(if needed { WORLD_LEAVING_MS } else { WORLD_GRACE_MS }))
    }

    /// Reports each of these as a visitor of the client's block no longer, if it is one at no node.
    fn visitors_left(&mut self, peers: BTreeSet<PeerKey>) {
        for peer in peers {
            if !self.is_visitor(peer) {
                self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitorLeft { peer }));
            }
        }
        self.settle_programs();
    }

    /// Ends a node connection: reports it, asks the caller to drop it if it may still be up, and
    /// drops the node's introductions, its blocks, the claim it held for this client and that
    /// claim's visitors. Whatever another node introduces, lists, holds or has granted stands, and
    /// nothing is said of it. The rest is over.
    fn lose_node(&mut self, slot: NodeSlot, reason: NodeLostReason, disconnect: bool, now_ms: u64) {
        let Some(mut node) = self.nodes.remove(&slot) else { return };
        self.tiles.touch();
        self.lists.touch();
        self.avatars_lost(slot, now_ms);
        self.outputs.push_back(ClientOutput::Event(ClientEvent::NodeLost { node: slot, reason }));
        if disconnect {
            self.outputs.push_back(ClientOutput::DisconnectNode { node: slot });
        }
        for peer in std::mem::take(&mut node.introductions).into_keys() {
            self.stop_relay_on(slot, peer);
            self.reconcile(peer, now_ms);
        }
        let hosts = std::mem::take(&mut node.blocks);
        self.reconcile_blocks(hosts.keys().copied().collect(), hosts.values().map(|block| block.bounds.district()));
        self.reconcile_previews(node.facades.values().map(|facade| facade.bounds).collect());
        for (host, at) in node.visits {
            if at.granted() && !self.is_visiting(host) {
                self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitOver { host }));
            }
        }
        node.friends.into_keys().for_each(|peer| self.reconcile_friend(peer));
        self.visitors_left(node.visitors);
        self.service_crowd();
        self.service_claim(now_ms);
        // The visits to blocks nobody lists any more are dropped.
        self.service_visits(now_ms);
    }

    /// The hosts of the blocks the client should be visiting, asking to visit or waiting to ask
    /// for now: those the avatar is near, the nearest first, up to [`ClientConfig::max_visits`].
    /// With each comes how far the avatar may go before the visit is left, going by where it is now.
    ///
    /// A block that is not among the visits yet is near if the avatar comes within
    /// [`ClientConfig::visit_enter_m`] of it by [`ClientConfig::visit_distance`], and one that is while
    /// the avatar is within its [`Visit::leave_m`]. A visit the client holds at any node ranks
    /// as the difference between the two distances of [`ClientConfig`] nearer than it is, so that
    /// two blocks about equally far away do not keep taking each other's place (see the crate docs
    /// under *Visiting*).
    fn wanted_visits(&self) -> Vec<(PeerKey, f32)> {
        let Some(pose) = &self.pose else { return Vec::new() };
        let advantage = self.timing.visit_leave_m - self.timing.visit_enter_m;
        let mut near: Vec<(f32, PeerKey, f32)> = self
            .blocks
            .values()
            .filter_map(|block| {
                let ground = block.bounds.distance_to(pose.position);
                let (apart, nearest) = match self.timing.visit_distance {
                    VisitDistance::GroundAhead => (ground, nearest_ahead(&block.bounds, pose)),
                    VisitDistance::Box => {
                        let y = pose.position[1];
                        let vertical = (-y).max(y - f32::from(block.bounds.height)).max(0.0);
                        let distance = if vertical > 0.0 { ground.hypot(vertical) } else { ground };
                        (distance, distance)
                    }
                };
                let held = self.holds_visit(&block.host);
                let in_reach = match self.visits.get(&block.host) {
                    // A refused or waiting visit must still be at the wall to retry.
                    Some(visit) if held || self.timing.visit_distance == VisitDistance::GroundAhead => {
                        apart <= visit.leave_m
                    }
                    _ => nearest <= self.timing.visit_enter_m,
                };
                let rank = if held { nearest - advantage } else { nearest };
                let leave_m = apart.max(self.timing.visit_enter_m) + advantage;
                in_reach.then_some((rank, block.host, leave_m))
            })
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        near.truncate(self.timing.max_visits);
        near.into_iter().map(|(_, host, leave_m)| (host, leave_m)).collect()
    }

    /// Brings the visits in line with where the avatar is and which blocks are listed, and asks
    /// for those whose time to ask has come. See the crate docs under *Visiting*.
    fn service_visits(&mut self, now_ms: u64) {
        if self.visits.is_empty() && self.blocks.is_empty() {
            return;
        }
        self.settle_visits(Some(now_ms));
        self.ask_visits(now_ms);
        self.refresh_hosts(Some(now_ms));
    }

    /// Works out again which hosts' boxes the avatar is at (see [`ClientConfig::host_pose_m`])
    /// and returns the hosts for which that changed. A host is in while the client is a visitor
    /// of its block and the avatar is near enough to the box as the block is listed: within the
    /// first distance to come in, and within the second to stay in.
    fn settle_boxes(&mut self) -> Vec<PeerKey> {
        let mut at_box = BTreeSet::new();
        if let (Some((at, away)), Some(pose)) = (self.timing.host_pose_m, &self.pose) {
            for host in self.visits.keys() {
                let reach = if self.at_box.contains(host) { away } else { at };
                if self.is_visiting(*host)
                    && self.blocks.get(host).is_some_and(|block| block.bounds.distance_to(pose.position) <= reach)
                {
                    at_box.insert(*host);
                }
            }
        }
        let changed = at_box.symmetric_difference(&self.at_box).copied().collect();
        self.at_box = at_box;
        changed
    }

    /// Brings the interval of the poses sent to each host in line with whether the avatar is at
    /// its box, after something that can change that other than the avatar moving: a visit
    /// began or ended, or a block's box changed. A change of interval makes a pose due at once.
    /// It is sent here, or with no `now_ms` by the next [`Client::tick`].
    fn refresh_hosts(&mut self, now_ms: Option<u64>) {
        for host in self.settle_boxes() {
            if let (Some(Link::Joined(joined)), true) =
                (self.peers.get_mut(&host).map(|entry| &mut entry.link), self.at_box.contains(&host))
            {
                // The host hears of the visit from the node, and may have had no use for the
                // poses it was sent before that.
                joined.still = None;
            }
            self.refresh_peer(host, now_ms);
        }
    }

    /// Works out the interval of the poses to one peer again, and with a time sends it the pose
    /// that is due.
    fn refresh_peer(&mut self, peer: PeerKey, now_ms: Option<u64>) {
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        let (pose, section) = (self.pose.as_ref(), self.section.as_ref());
        entry.refresh_interval(pose, self.at_box.contains(&peer), has_section(&peer, section, &self.nodes));
        if let Some(now_ms) = now_ms {
            entry.service_pose(peer, pose, self.pose_at_ms, section, now_ms, &mut self.outputs);
        }
    }

    /// Does for every peer what [`Client::refresh_peer`] does for one.
    fn service_poses(&mut self, now_ms: u64) {
        let (pose, section) = (self.pose.as_ref(), self.section.as_ref());
        for (key, peer) in &mut self.peers {
            peer.refresh_interval(pose, self.at_box.contains(key), has_section(key, section, &self.nodes));
            peer.service_pose(*key, pose, self.pose_at_ms, section, now_ms, &mut self.outputs);
        }
    }

    /// The link to `peer` is open and its `Hello` proved `identity`: the peer is joined, and its
    /// first pose goes out at once if there is one to send.
    fn join(&mut self, peer: PeerKey, identity: IdentityId, now_ms: u64) {
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        entry.link = Link::Joined(Box::new(Joined {
            identity,
            earliest_ms: now_ms,
            for_section: false,
            section_ms: None,
            with_news: false,
            next_sequence: 0,
            sent_at_ms: None,
            interval_ms: POSE_INTERVAL_SLOWEST_MS.max(1),
            still: None,
            received: None,
            programs: Programs::new(),
        }));
        self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerJoined { peer, identity }));
        self.refresh_peer(peer, Some(now_ms));
        self.introduce_person(peer, now_ms);
    }

    /// Drops what waits to be sent with [`Client::send_program`] to every peer that is no
    /// longer the other end of a visit. Called wherever a visit or a visitor may have ended,
    /// so that nothing taken for one visit is sent in the next.
    fn settle_programs(&mut self) {
        for (key, peer) in &mut self.peers {
            let Link::Joined(joined) = &mut peer.link else { continue };
            if joined.programs.queue.is_empty() {
                continue;
            }
            let visitor = self.nodes.values().any(|node| node.visitors.contains(key));
            if !visitor && !visiting(&self.nodes, key) {
                joined.programs.end_visit(*key, &mut self.outputs);
            }
        }
    }

    /// The part of [`Client::service_visits`] that sends no [`ClientToNode::Visit`], in three
    /// steps. A visit held at a node whose listing of the block does not count any more is left
    /// there, and is over if no other node has granted it. One that this node has granted stays while the
    /// node still lists the block, the block is shown by another node's word, and none of those has
    /// granted it too. Then the visits to blocks the client
    /// should no longer be visiting are dropped, with a [`ClientToNode::Leave`] to each node one is
    /// held at. Last, a visit is started, waiting to be asked for, to each block the client should
    /// be visiting and is not.
    ///
    /// `now_ms` is the time when a node's message may have brought this about, and `None` when
    /// a change of the world's list did ([`Client::set_world`] has no clock), which starts no wait in the
    /// first step: the node has not ended the visit.
    fn settle_visits(&mut self, now_ms: Option<u64>) {
        // First, because a visit that is no longer held has no advantage when the nearest are
        // chosen below.
        let slots: Vec<NodeSlot> = self.nodes.keys().copied().collect();
        for slot in slots {
            let asked: Vec<PeerKey> = self.nodes[&slot].visits.keys().copied().collect();
            for host in asked {
                let counts = |slot: &NodeSlot| counted(&self.nodes, &self.world, *slot, &host).is_some();
                let granted = |slot: &NodeSlot| self.nodes[slot].visits.get(&host).is_some_and(VisitAt::granted);
                let shown = self.blocks.contains_key(&host) && self.nodes[&slot].blocks.contains_key(&host);
                let stays = shown && granted(&slot) && !self.nodes.keys().any(|other| counts(other) && granted(other));
                if counts(&slot) || stays {
                    continue;
                }
                let Some(node) = self.nodes.get_mut(&slot) else { continue };
                // The node took the block away, which ends a visit as `VisitEnded` does (see
                // `NodeToClient::Blocks`), so the wait counts from here in the same way.
                let left = node.leave(slot, host, &mut self.outputs);
                if let (Some(_), Some(now_ms)) = (left, now_ms) {
                    node.ask_at_ms.insert(host, now_ms.saturating_add(self.timing.visit_retry_ms));
                }
                if left.is_some_and(|at| at.granted()) && !self.is_visiting(host) {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitOver { host }));
                }
            }
        }
        let wanted = self.wanted_visits();
        let unwanted: Vec<PeerKey> =
            self.visits.keys().filter(|host| !wanted.iter().any(|(near, _)| near == *host)).copied().collect();
        for host in unwanted {
            let Some(visit) = self.visits.remove(&host) else { continue };
            let visiting = self.is_visiting(host);
            for (slot, node) in &mut self.nodes {
                node.leave(*slot, host, &mut self.outputs);
            }
            visit.over(host, visiting, &mut self.outputs);
        }
        for (host, leave_m) in wanted {
            let visit = self.visits.entry(host).or_insert(Visit { refused: None, leave_m });
            visit.leave_m = visit.leave_m.min(leave_m);
        }
        self.settle_programs();
    }

    /// Sends a [`ClientToNode::Visit`] for each visit to each node whose listing of the block
    /// counts, where it is not held and the node may be asked for that host now: at most once in
    /// [`ClientConfig::visit_retry_ms`], and not before that long after the node refused or ended a
    /// visit to that host.
    ///
    /// A node that has [`MAX_VISITS_UNANSWERED`] unanswered is not asked: the visit waits until
    /// an answer makes room.
    fn ask_visits(&mut self, now_ms: u64) {
        let slots: Vec<NodeSlot> = self.nodes.keys().copied().collect();
        for host in self.visits.keys() {
            for slot in &slots {
                let may_ask = |node: &Node| {
                    node.visits_asked.len() < MAX_VISITS_UNANSWERED
                        && !node.visits.get(host).is_some_and(|at| at.held())
                        && node.ask_at_ms.get(host).is_none_or(|at_ms| now_ms >= *at_ms)
                };
                if !may_ask(&self.nodes[slot]) || counted(&self.nodes, &self.world, *slot, host).is_none() {
                    continue;
                }
                let Some(node) = self.nodes.get_mut(slot) else { continue };
                node.visits_asked.push_back(AskedVisit { host: *host, left: false });
                node.visits.insert(*host, VisitAt::Asked);
                node.ask_at_ms.insert(*host, now_ms.saturating_add(self.timing.visit_retry_ms));
                let message = ClientToNode::Visit { host: *host };
                self.outputs.push_back(ClientOutput::SendNode { node: *slot, message });
            }
        }
    }

    /// Handles a node's answer to a visit: a grant (direct or ordinary), or
    /// [`NodeToClient::VisitRefused`]. Answers come in the order the visits were asked for, so
    /// this one must be for the oldest not yet answered; if it is not, the node broke the
    /// protocol. An answer to a visit the client has left since changes no visit, but a refusal
    /// starts the wait for that host at this node all the same.
    fn visit_answered(&mut self, slot: NodeSlot, host: PeerKey, answer: Result<bool, VisitRefusal>, now_ms: u64) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let Some(asked) = node.visits_asked.pop_front().filter(|asked| asked.host == host) else {
            return self.lose_node(slot, NodeLostReason::ProtocolError, true, now_ms);
        };
        // The wait counts from every refusal, also of a visit the client has left since: the
        // node would refuse the next one for the same reason.
        if answer.is_err() {
            node.ask_at_ms.insert(host, now_ms.saturating_add(self.timing.visit_retry_ms));
        }
        if !asked.left {
            match answer {
                Ok(direct) => {
                    node.visits.insert(host, VisitAt::In { direct });
                    self.visit_granted(slot, host);
                }
                Err(reason) => {
                    node.visits.insert(host, VisitAt::Refused(reason));
                    self.visit_turned_away(host);
                }
            }
        }
        // Whatever the answer changes, it makes room for a visit that was held back, and a visit
        // that was refused no longer holds its place against a block about as near.
        self.service_visits(now_ms);
    }

    /// The node on `slot` has admitted the client: the visit has started, unless another node had
    /// admitted it already.
    fn visit_granted(&mut self, slot: NodeSlot, host: PeerKey) {
        let already = self
            .nodes
            .iter()
            .any(|(other, node)| *other != slot && node.visits.get(&host).is_some_and(VisitAt::granted));
        if let Some(visit) = self.visits.get_mut(&host)
            && !already
        {
            visit.refused = None;
            self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitStarted { host }));
        }
    }

    /// A node has refused the visit to the block of `host`. The application is told once every node
    /// that was asked has, for the reason the first node of the district gave if it was asked.
    fn visit_turned_away(&mut self, host: PeerKey) {
        if self.holds_visit(&host) {
            return;
        }
        let refusals = self.nodes.iter().filter_map(|(slot, node)| match node.visits.get(&host)? {
            VisitAt::Refused(reason) => Some((counted(&self.nodes, &self.world, *slot, &host)?.0, *slot, *reason)),
            VisitAt::Asked | VisitAt::In { .. } => None,
        });
        let told = refusals.min_by_key(|(word, slot, _)| (*word, *slot)).map(|(_, _, reason)| reason);
        if let (Some(reason), Some(visit)) = (told, self.visits.get_mut(&host))
            && visit.refused.replace(reason) != Some(reason)
        {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitRefused { host, reason }));
        }
    }

    /// Handles [`NodeToClient::VisitEnded`]: the visit is over if no other node has granted it, and
    /// is asked for again at this one later if the block is still listed and near. One that does not
    /// match a visit the client believes it is on at this node is about a visit it has left already,
    /// and is ignored. That includes a visit that was over when the node listed the block gone: its
    /// wait started then.
    fn visit_ended(&mut self, slot: NodeSlot, host: PeerKey, now_ms: u64) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        if !node.visits.get(&host).is_some_and(VisitAt::granted) {
            return;
        }
        node.visits.remove(&host);
        node.ask_at_ms.insert(host, now_ms.saturating_add(self.timing.visit_retry_ms));
        if !self.is_visiting(host) {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitOver { host }));
        }
        // A visit that waits no longer holds its place against a block about as near.
        self.service_visits(now_ms);
    }

    /// Applies one [`NodeToClient::Blocks`] from a signed-in node: first the updates, then the
    /// gone list, so a block named in both ends up gone.
    ///
    /// An update the node should not have sent because its host is this client or its bounds
    /// are not allowed lists nothing, and since an update replaces what the node told before
    /// about the same host, that goes too. An update for a district the node does not arbitrate
    /// replaces what was told before in the same way. It is kept and does not count (see
    /// [`counted`]).
    fn apply_blocks(&mut self, slot: NodeSlot, updates: Vec<Block>, gone: Vec<PeerKey>) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let mut touched = Vec::with_capacity(updates.len() + gone.len());
        let mut districts = BTreeSet::new();
        for block in updates {
            let allowed = block.host != self.key && plausible(&block.bounds);
            let before = match allowed {
                true => node.blocks.insert(block.host, block),
                false => node.blocks.remove(&block.host),
            };
            if before != allowed.then_some(block) {
                touched.push(block.host);
                districts.extend(before.into_iter().chain([block]).map(|block| block.bounds.district()));
            }
        }
        for host in gone {
            node.inside.remove(&host);
            if let Some(before) = node.blocks.remove(&host) {
                touched.push(host);
                districts.insert(before.bounds.district());
            }
        }
        self.reconcile_blocks(touched, districts);
    }

    /// Does what [`Client::reconcile_block`] does for the blocks of these hosts, of which a node has
    /// changed its word, and for every block listed and every preview sent in these districts: what the first
    /// node of a district lists there decides whether the second's word about another block counts.
    fn reconcile_blocks(&mut self, mut hosts: Vec<PeerKey>, districts: impl IntoIterator<Item = District>) {
        let districts: BTreeSet<District> = districts.into_iter().collect();
        let listed = self.nodes.values().flat_map(|node| node.blocks.values());
        hosts.extend(listed.filter(|block| districts.contains(&block.bounds.district())).map(|block| block.host));
        for host in hosts {
            self.reconcile_block(host);
        }
        self.reconcile_previews_in(districts, BTreeSet::new());
    }

    /// Brings what the application has been told about one block in line with what the nodes
    /// list now: of the listings that count, that of a first node before that of a second, and then
    /// that on the lowest slot.
    fn reconcile_block(&mut self, host: PeerKey) {
        let words = self.nodes.keys().filter_map(|slot| counted(&self.nodes, &self.world, *slot, &host));
        // Of equals the first is taken, and the slots come in order.
        let listed = words.min_by_key(|(word, _)| *word).map(|(_, block)| *block);
        let event = match listed {
            Some(block) if self.blocks.insert(host, block) != Some(block) => ClientEvent::BlockSeen { block },
            None if self.blocks.remove(&host).is_some() => ClientEvent::BlockGone { host },
            _ => return self.reconcile_count(host),
        };
        self.outputs.push_back(ClientOutput::Event(event));
        self.reconcile_count(host);
    }

    /// Applies one [`NodeToClient::Peers`] from a signed-in node: first the updates, then the
    /// gone list, so a peer named in both ends up gone. What the [`NodeToClient::Versions`] before
    /// it said is of the peers this one introduces, and lasts as long as the introduction.
    fn apply_peers(&mut self, slot: NodeSlot, updates: Vec<PeerUpdate>, gone: Vec<PeerKey>, now_ms: u64) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let mut touched = Vec::with_capacity(updates.len() + gone.len());
        let own = PEER_VERSION;
        let told: BTreeMap<PeerKey, u16> = node.told.drain(..).map(|told| (told.peer, told.version)).collect();
        for update in updates {
            if update.peer == self.key {
                continue;
            }
            let before = node.introductions.get(&update.peer);
            let route = before.and_then(|introduction| introduction.route);
            let before = before.map(|introduction| introduction.version);
            let version = told.get(&update.peer).map(|version| own.min(*version)).or(before).unwrap_or(own);
            let flags = Flags { receive: update.receive, send: update.send };
            node.introductions.insert(update.peer, Introduction { flags, version, route });
            touched.push(update.peer);
        }
        for peer in gone {
            if let Some(introduction) = node.introductions.remove(&peer) {
                // See `ClientToNode::Route`: the node forgot the name when it stopped introducing the peer.
                if let Some(route) = introduction.route {
                    node.routes.remove(&route);
                }
                touched.push(peer);
            }
        }
        for peer in touched {
            if !self.nodes[&slot].introductions.contains_key(&peer) {
                self.stop_relay_on(slot, peer);
            }
            self.reconcile(peer, now_ms);
        }
    }

    /// Brings one peer's merged state in line with what the nodes list now: introduces it and
    /// opens a link if it is new, updates its flags if they changed, or forgets it and closes its
    /// link if no node lists it any more.
    fn reconcile(&mut self, peer: PeerKey, now_ms: u64) {
        let mut merged = None;
        for Introduction { flags, .. } in self.nodes.values().filter_map(|node| node.introductions.get(&peer)) {
            let so_far = merged.get_or_insert(Flags { receive: false, send: false });
            so_far.receive |= flags.receive;
            so_far.send |= flags.send;
        }
        let Some(flags) = merged else {
            if let Some(entry) = self.peers.remove(&peer) {
                self.signal_floor = self.signal_floor.max(entry.signal_sent);
                let allowance = entry.forget(peer, &mut self.outputs);
                self.remember_allowance(peer, allowance, now_ms);
            }
            return;
        };
        match self.peers.get_mut(&peer) {
            Some(entry) => {
                let lists = |slot: &NodeSlot| self.nodes.get(slot).is_some_and(|node| node.introduces(&peer));
                entry.signal_nodes.retain(lists);
                if entry.flags != flags {
                    entry.flags = flags;
                    self.refresh_peer(peer, Some(now_ms));
                }
            }
            None => {
                // Where the two stood when the peer was forgotten, if that is remembered.
                let allowance = self.allowances.remove(&peer).unwrap_or_else(|| Allowance::full(now_ms));
                let direct_only = self.direct_host
                    || self.nodes.values().any(|node| {
                        node.introduces(&peer) && node.visits.get(&peer) == Some(&VisitAt::In { direct: true })
                    });
                let mut entry = Peer {
                    direct_only,
                    flags,
                    link: Link::Backoff { retry_at_ms: now_ms },
                    signal_sent: self.signal_floor,
                    signal_accepted: None,
                    signal_nodes: Vec::new(),
                    signalled_ms: 0,
                    relay_accepted: None,
                    relay_request: None,
                    relay: None,
                    reroute: false,
                    allowance,
                    datagrams: Datagrams::default(),
                    words: words::Words::default(),
                };
                entry.open(peer, &self.key, &self.timing, now_ms, &mut self.outputs);
                self.peers.insert(peer, entry);
            }
        }
    }

    /// Keeps what the client and a peer it forgets at `now_ms` have left to send each other of
    /// [`PeerReliable::Program`], for when the peer is introduced again. See the crate docs
    /// under *Programs*.
    ///
    /// An allowance that is full says nothing and is not kept. With more than
    /// [`PROGRAM_PEERS_REMEMBERED`] kept, the one that would be full soonest is dropped: of all
    /// of them, its peer gains the least by being counted afresh.
    fn remember_allowance(&mut self, peer: PeerKey, allowance: Allowance, now_ms: u64) {
        if allowance.full_at_ms() <= now_ms {
            return;
        }
        self.allowances.insert(peer, allowance);
        if self.allowances.len() > PROGRAM_PEERS_REMEMBERED {
            let soonest = self.allowances.iter().min_by_key(|(_, allowance)| allowance.full_at_ms());
            if let Some(key) = soonest.map(|(key, _)| *key) {
                self.allowances.remove(&key);
            }
        }
    }

    /// Handles a [`NodeToClient::Signal`]: drops it unless `from` is introduced, its counter is
    /// higher than the last accepted from that peer, and [`Signal::verify`] passes for
    /// (`from` → this client). Otherwise hands the payload to the transport.
    ///
    /// If the link to `from` is waiting to be retried and `from` is the initiator, its signal
    /// means it is offering now, so the link is reopened at once to take the offer. Were the
    /// offer dropped instead, the two sides could keep missing each other, each timing out while
    /// the other waits. A signal that arrives during that wait from a peer that is not the
    /// initiator belongs to the attempt that failed and is dropped.
    ///
    /// If the link to `from` has not opened yet and `from` is the initiator, its signal means its
    /// attempt is under way now, whenever this side's began, so this side's attempt gets its whole
    /// timeout from here. Otherwise an offer that arrives just before this side would give up is
    /// cut short, both sides retry in step, and the next offer arrives just as late.
    ///
    /// Only the first such signal of an attempt does that. Were every signal to give the attempt
    /// its whole timeout again, a peer that signals now and then and never opens the link would
    /// keep the attempt, and what the transport holds for it, for as long as it liked. So a link
    /// that does not open is given up at most one [`ClientConfig::link_timeout_ms`] after the
    /// first signal of its attempt, whatever arrives after it.
    fn accept_signal(&mut self, node: NodeSlot, from: PeerKey, signal: Signal, now_ms: u64) {
        if signal.payload.len() > MAX_SIGNAL_PAYLOAD_LEN {
            return;
        }
        let Some(entry) = self.peers.get_mut(&from) else { return };
        if signal.payload.starts_with(mv_proto::RELAY_PREFIX) {
            if !entry.direct_only {
                self.accept_relay_signal(node, from, signal, now_ms);
            }
            return;
        }
        if entry.signal_accepted.is_some_and(|last| signal.counter <= last) || signal.verify(&from, &self.key).is_err()
        {
            return;
        }
        entry.signal_accepted = Some(signal.counter);
        if matches!(entry.link, Link::Backoff { .. }) {
            if is_initiator(&self.key, &from) {
                return;
            }
            entry.open(from, &self.key, &self.timing, now_ms, &mut self.outputs);
        } else if let Link::Connecting { deadline_ms, put_off: put_off @ false, opened: false, .. } = &mut entry.link
            && is_initiator(&from, &self.key)
        {
            *deadline_ms = (*deadline_ms).max(now_ms.saturating_add(self.timing.link_timeout_ms));
            *put_off = true;
        }
        self.outputs.push_back(ClientOutput::Signal { peer: from, payload: signal.payload });
    }
}

impl Visit {
    /// The visit is dropped: reports [`ClientEvent::VisitOver`] if the application was told the
    /// visit had started or was refused and has heard nothing since. `visiting` says whether the
    /// client was a visitor.
    fn over(self, host: PeerKey, visiting: bool, out: &mut VecDeque<ClientOutput>) {
        if visiting || self.refused.is_some() {
            out.push_back(ClientOutput::Event(ClientEvent::VisitOver { host }));
        }
    }
}

impl Node {
    /// A connection to the node of this name, on which nothing has been said yet.
    fn new(id: NodeId, version: u16, now_ms: u64) -> Self {
        Self {
            stage: Stage::AwaitingChallenge,
            id,
            version,
            heard_ms: now_ms,
            #[cfg(test)]
            quiet: false,
            announced: None,
            introductions: BTreeMap::new(),
            routes: BTreeMap::new(),
            told: Vec::new(),
            blocks: BTreeMap::new(),
            inside: BTreeMap::new(),
            friends: BTreeMap::new(),
            rooms: Rooms::STREET,
            asked: VecDeque::new(),
            facades: BTreeMap::new(),
            details: BTreeMap::new(),
            requested: Vec::new(),
            facade_due: false,
            held: None,
            refused: None,
            astray_ms: None,
            leaving_ms: None,
            visits_asked: VecDeque::new(),
            visits: BTreeMap::new(),
            ask_at_ms: BTreeMap::new(),
            visitors: BTreeSet::new(),
        }
    }

    /// When the client takes the connection for dead if it hears nothing more: not before the
    /// node has welcomed the client.
    fn silent_at_ms(&self) -> Option<u64> {
        #[cfg(test)]
        if self.quiet {
            return None;
        }
        self.is_ready().then(|| self.heard_ms.saturating_add(u64::from(NODE_SILENT_MS)))
    }

    /// The client gives the visit to the block of `host` up at this node. Where it is held, a
    /// [`ClientToNode::Leave`] says so to the node, and the answers the node still owes for that host
    /// are to visits the client has left. Returns where the visit stood if it was held.
    fn leave(&mut self, slot: NodeSlot, host: PeerKey, out: &mut VecDeque<ClientOutput>) -> Option<VisitAt> {
        let left = self.visits.remove(&host).filter(|at| at.held())?;
        self.visits_asked.iter_mut().filter(|asked| asked.host == host).for_each(|asked| asked.left = true);
        out.push_back(ClientOutput::SendNode { node: slot, message: ClientToNode::Leave { host } });
        Some(left)
    }

    /// Whether this node lists the peer now.
    fn introduces(&self, peer: &PeerKey) -> bool {
        self.introductions.contains_key(peer)
    }

    /// Whether the client is signed in to this node.
    fn is_ready(&self) -> bool {
        matches!(self.stage, Stage::Ready(_))
    }

    /// When the next [`ClientToNode::Announce`] to this node is due, if the client is signed in
    /// and has a pose it can announce. A position with a coordinate that is not a finite number
    /// is never announced: the node would end the session for it (see
    /// [`ClientToNode::Announce`]).
    ///
    /// Implements the rule on `Announce`: when the avatar has moved more than the configured
    /// epsilon since the last announce, the next is due [`SessionParams::announce_min_interval_ms`]
    /// after the last; moved or not, one is due at the heartbeat (see [`heartbeat_ms`]).
    fn announce_due_ms(&self, pose: Option<&Pose>, timing: &Timing) -> Option<u64> {
        let (Stage::Ready(params), Some(pose)) = (self.stage, pose) else { return None };
        if !pose.position.iter().all(|coordinate| coordinate.is_finite()) {
            return None;
        }
        let Some(last) = self.announced else { return Some(0) };
        let heartbeat = heartbeat_ms(&params);
        let moved = distance(pose.position, last.position) > timing.announce_epsilon;
        // The heartbeat is never shorter than the minimum interval, so the minimum is the sooner.
        let wait = if moved { u64::from(params.announce_min_interval_ms) } else { heartbeat };
        Some(last.at_ms.saturating_add(wait))
    }

    /// Sends this node an announce if one is due.
    fn service_announce(
        &mut self,
        slot: NodeSlot,
        pose: Option<&Pose>,
        timing: &Timing,
        now_ms: u64,
        out: &mut VecDeque<ClientOutput>,
    ) {
        let (Some(due_ms), Some(pose)) = (self.announce_due_ms(pose, timing), pose) else { return };
        if now_ms < due_ms {
            return;
        }
        self.announced = Some(Announced { at_ms: now_ms, position: pose.position });
        let message = ClientToNode::Announce { position: pose.position, velocity: pose.velocity };
        out.push_back(ClientOutput::SendNode { node: slot, message });
    }
}

impl Peer {
    /// Asks the transport for a link and starts the clock on the attempt. The initiator is the
    /// side [`is_initiator`] names.
    fn open(&mut self, key: PeerKey, me: &PeerKey, timing: &Timing, now_ms: u64, out: &mut VecDeque<ClientOutput>) {
        self.reroute = false;
        self.signal_nodes.clear();
        self.link = Link::Connecting {
            deadline_ms: now_ms.saturating_add(timing.link_timeout_ms),
            put_off: false,
            opened: false,
            proven: None,
        };
        out.push_back(ClientOutput::OpenLink { peer: key, initiator: is_initiator(me, &key) });
    }

    /// The current link attempt or link is over, and the peer is still introduced: drop the link's
    /// state and schedule a retry. `close` says the transport may still hold the link and must be
    /// told to close it. Does nothing if a retry is already scheduled.
    fn fail(&mut self, key: PeerKey, close: bool, timing: &Timing, now_ms: u64, out: &mut VecDeque<ClientOutput>) {
        let was_joined = match self.link {
            Link::Connecting { .. } => false,
            Link::Joined(_) => true,
            Link::Backoff { .. } => return,
        };
        self.link = Link::Backoff { retry_at_ms: now_ms.saturating_add(timing.link_retry_ms) };
        if close {
            out.push_back(ClientOutput::CloseLink { peer: key });
        }
        if was_joined {
            out.push_back(ClientOutput::Event(ClientEvent::PeerLeft { peer: key }));
        }
    }

    /// The peer is no longer introduced: close the link if the transport holds one and report the
    /// peer left if it had joined. Returns the one thing that outlives the peer: what the two
    /// have left to send each other of [`PeerReliable::Program`].
    fn forget(self, key: PeerKey, out: &mut VecDeque<ClientOutput>) -> Allowance {
        match self.link {
            Link::Connecting { .. } => out.push_back(ClientOutput::CloseLink { peer: key }),
            Link::Joined(_) => {
                out.push_back(ClientOutput::CloseLink { peer: key });
                out.push_back(ClientOutput::Event(ClientEvent::PeerLeft { peer: key }));
            }
            Link::Backoff { .. } => {}
        }
        self.allowance
    }

    /// Works out the interval between poses to a joined peer again, as [`PeerDatagram::Pose`]
    /// defines it: `mv_proto::pose_interval_ms` for the distance between the two avatars if a
    /// node flagged [`PeerUpdate::send`] and the peer's position is known, the slowest interval
    /// otherwise. The protocol allows two exceptions, and with either the interval is the fastest
    /// whatever the rest says. `at_box`: the peer hosts a block the client is a visitor of and the
    /// avatar is at its box (see [`ClientConfig::host_pose_m`]). `for_section`: what [`has_section`]
    /// says of the peer. Called whenever any of these changes.
    ///
    /// A change of interval makes a pose due at once, as [`PeerDatagram::Pose`] asks; the caller
    /// sends it with `service_pose`. Where `for_section` began or ended and so brought the change,
    /// the pose is due the fastest interval after the last one, as [`PeerDatagram::PoseWith`] has
    /// it. A program whose section comes and goes with every tick, or a visitor that comes and
    /// goes as fast as it can, then costs the client no more than one that stays.
    fn refresh_interval(&mut self, pose: Option<&Pose>, at_box: bool, for_section: bool) {
        let Link::Joined(joined) = &mut self.link else { return };
        let apart = match (pose, joined.received) {
            (Some(own), Some(theirs)) if self.flags.send => Some(distance(own.position, theirs.pose.position)),
            _ => None,
        };
        let interval_ms = match apart {
            _ if at_box || for_section => pose_interval_fastest_ms(),
            Some(apart) if apart.is_finite() => pose_interval_ms(apart, Some(joined.interval_ms)),
            _ => POSE_INTERVAL_SLOWEST_MS,
        }
        .max(1);
        let by_section = std::mem::replace(&mut joined.for_section, for_section) != for_section;
        if interval_ms != joined.interval_ms {
            joined.interval_ms = interval_ms;
            if let (Some(last_ms), true) = (joined.sent_at_ms.take(), by_section) {
                joined.earliest_ms = last_ms.saturating_add(u64::from(pose_interval_fastest_ms()));
            }
        }
    }

    /// Sends a joined peer the local pose if one is due, with the section behind it if that is for
    /// this peer. Never sends more than one, however late the call, but for the pose that goes ahead
    /// of the first after a quiet. `pose_at_ms` is when the pose was set: the pose says where the
    /// avatar was then, not where it is as this is sent.
    fn service_pose(
        &mut self,
        key: PeerKey,
        pose: Option<&Pose>,
        pose_at_ms: u64,
        section: Option<&Section>,
        now_ms: u64,
        out: &mut VecDeque<ClientOutput>,
    ) {
        let (Link::Joined(joined), Some(pose)) = (&mut self.link, pose) else { return };
        let section = section.filter(|section| section.to.contains(&key));
        joined.section_ms = section.map(|_| joined.section_ms.unwrap_or(now_ms));
        joined.with_news = section.zip(joined.section_ms).is_some_and(|(section, since_ms)| {
            section.rests_ms.is_none_or(|rests_ms| now_ms.saturating_sub(rests_ms.max(since_ms)) < QUIET_AFTER_MS)
        });
        let moved_from = match &mut joined.still {
            Some(still) if stands(&still.pose, pose) => {
                still.until_ms = pose_at_ms;
                None
            }
            still => still.replace(Still { pose: *pose, since_ms: now_ms, until_ms: pose_at_ms, told_ms: None }),
        };
        let wait_ms = joined.pose_due_ms().saturating_sub(now_ms);
        // Longer than an interval it never is, unless the clock has gone back since the last pose.
        // Then one goes now, or the peer would hear nothing until the clock had caught up.
        if (1..=u64::from(joined.wait_ms())).contains(&wait_ms) {
            return;
        }
        if let Some(Still { pose: stood, until_ms, told_ms: Some(told_ms), .. }) = moved_from {
            // Ahead of the new pose, also where the two were set in one millisecond, and after
            // the last one sent, or it is of no use to the receiver.
            let until_ms = until_ms.min(pose_at_ms.saturating_sub(1));
            if until_ms >= told_ms.saturating_add(u64::from(joined.interval_ms)) {
                joined.send_pose(key, stood, until_ms, None, now_ms, out);
            }
        }
        let mut pose = *pose;
        let may_rest = joined.may_rest();
        if let Some(still) = &mut joined.still {
            if still.told_ms.is_none() && may_rest && now_ms.saturating_sub(still.since_ms) >= QUIET_AFTER_MS {
                still.pose = Pose { velocity: [0.0; 3], ..pose };
                still.told_ms = Some(pose_at_ms);
            }
            if let Some(told_ms) = &mut still.told_ms {
                pose = still.pose;
                *told_ms = pose_at_ms;
            }
        }
        joined.send_pose(key, pose, pose_at_ms, section, now_ms, out);
    }
}

impl Joined {
    /// Whether this peer may be sent fewer poses while the avatar stands still. Not where its
    /// interval is as long already. Whatever else is to go to a peer at the full rate beside the
    /// pose is to be asked for here: it holds off the quiet and interrupts one that has begun.
    fn may_rest(&self) -> bool {
        self.interval_ms < QUIET_INTERVAL_MS && !self.with_news
    }

    /// How long after the last pose the next one is due: the interval, or in the quiet
    /// [`QUIET_INTERVAL_MS`].
    fn wait_ms(&self) -> u32 {
        let quiet = self.may_rest() && self.still.as_ref().is_some_and(|still| still.told_ms.is_some());
        if quiet { QUIET_INTERVAL_MS } else { self.interval_ms }
    }

    /// When the next pose to this peer is due: on joining, then one interval after the last, which
    /// in the quiet is [`QUIET_INTERVAL_MS`].
    fn pose_due_ms(&self) -> u64 {
        match self.sent_at_ms {
            Some(sent_at_ms) => sent_at_ms.saturating_add(u64::from(self.wait_ms())),
            None => self.earliest_ms,
        }
    }

    /// Sends this peer a pose the avatar was in at `time_ms`, packed where it packs ([`PeerDatagram::of_pose`]).
    fn send_pose(
        &mut self,
        key: PeerKey,
        pose: Pose,
        time_ms: u64,
        section: Option<&Section>,
        now_ms: u64,
        out: &mut VecDeque<ClientOutput>,
    ) {
        let sequence = self.next_sequence;
        self.next_sequence = sequence.wrapping_add(1);
        self.sent_at_ms = Some(now_ms);
        let interval_ms = u16::try_from(self.interval_ms).unwrap_or(u16::MAX);
        let program = section.map(|section| section.bytes.clone());
        let message = PeerDatagram::of_pose(Posed { sequence, time_ms, interval_ms, pose, program });
        out.push_back(ClientOutput::SendDatagram { peer: key, message });
    }
}

/// The version the client may speak with `peer`: see [`Client::agreed_version`].
fn agreed_version(nodes: &BTreeMap<NodeSlot, Node>, peer: &PeerKey) -> Option<u16> {
    nodes.values().filter_map(|node| Some(node.introductions.get(peer)?.version)).min()
}

/// Whether an avatar that was in the pose `was` and is now in `is` has not really moved: see the
/// crate docs under *Standing still*. A coordinate that is not a number counts as movement.
fn stands(was: &Pose, is: &Pose) -> bool {
    // The cosine of half the angle between two rotations is the product of their quaternions, here
    // squared, which spares a sign and a root.
    let least = (STILL_DEG / 2.0).to_radians().cos().powi(2);
    let product = |a: [f32; 4], b: [f32; 4]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f32>();
    let held = |a: &Transform, b: &Transform| {
        distance(a.position, b.position) <= STILL_M
            && product(a.rotation, b.rotation).powi(2)
                >= least * product(a.rotation, a.rotation) * product(b.rotation, b.rotation)
    };
    let hand = |a: &Option<Transform>, b: &Option<Transform>| match (a, b) {
        (Some(a), Some(b)) => held(a, b),
        (a, b) => a.is_none() && b.is_none(),
    };
    distance(was.position, is.position) <= STILL_M
        && held(&was.head, &is.head)
        && hand(&was.left_hand, &is.left_hand)
        && hand(&was.right_hand, &is.right_hand)
}

/// Whether `peer` visits the block this client hosts and there is a section for it: then poses go
/// to it at the fastest interval, by the exception on [`PeerDatagram::PoseWith`].
fn has_section(peer: &PeerKey, section: Option<&Section>, nodes: &BTreeMap<NodeSlot, Node>) -> bool {
    section.is_some_and(|section| section.to.contains(peer)) && nodes.values().any(|node| node.visitors.contains(peer))
}

/// The fastest interval between poses: what `mv_proto::pose_interval_ms` gives two avatars
/// at the same place.
fn pose_interval_fastest_ms() -> u32 {
    pose_interval_ms(0.0, None)
}

/// How long after an announce the next one is sent when the avatar stands still.
///
/// [`SessionParams::announce_max_interval_ms`] is the longest the node allows, so the client aims
/// at four fifths of it and a heartbeat delayed by a slow tick or a slow network still arrives in
/// time. It is never shorter than [`SessionParams::announce_min_interval_ms`], which the node may
/// ignore, nor than one millisecond.
fn heartbeat_ms(params: &SessionParams) -> u64 {
    let target = u64::from(params.announce_max_interval_ms) * 4 / 5;
    target.max(u64::from(params.announce_min_interval_ms)).max(1)
}

/// Whether a box could be a block in some world: it is not empty, and not too tall for how wide it is. Whether it is one in this
/// world, by the rules of its district, is asked of [`World::check`] each time it matters, since the world
/// may change while what a node told of it stays.
fn plausible(bounds: &BlockBounds) -> bool {
    bounds.size[0] > 0 && bounds.size[1] > 0 && bounds.height > 0 && bounds.height <= most_height(bounds.size)
}

/// Whether a node is off the world's list. With an empty one nobody can tell, and none is.
fn off_list(world: &[NodeId], node: NodeId) -> bool {
    !world.is_empty() && !world.contains(&node)
}

/// Whether a node of `nodes` has admitted the client to the block of `host`.
fn visiting(nodes: &BTreeMap<NodeSlot, Node>, host: &PeerKey) -> bool {
    nodes.values().any(|node| node.visits.get(host).is_some_and(VisitAt::granted))
}

/// How much a node's word about a block counts: the first node of a district is believed before the
/// second.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Word {
    First,
    Second,
}

/// The block of `host` as the node on `slot` lists it, if its word about it counts by the world's list
/// of nodes as it is now: see the crate docs under *Whose word about a block counts*. With an empty
/// list nobody can tell, and every node's word counts the same.
fn counted<'a>(
    nodes: &'a BTreeMap<NodeSlot, Node>,
    world: &World,
    slot: NodeSlot,
    host: &PeerKey,
) -> Option<(Word, &'a Block)> {
    let node = nodes.get(&slot)?;
    let block = node.blocks.get(host)?;
    if world.check(&block.bounds).is_err() {
        return None;
    }
    let Some(arbiters) = world.district_nodes(block.bounds.district()) else { return Some((Word::First, block)) };
    if arbiters.first == node.id {
        return Some((Word::First, block));
    }
    let first = nodes.values().filter(|node| node.id == arbiters.first);
    let in_the_way = |other: &Block| other.host != *host && !world.clear(&other.bounds, &block.bounds);
    let overruled = first.flat_map(|node| node.blocks.values()).any(in_the_way);
    (arbiters.second == Some(node.id) && !overruled).then_some((Word::Second, block))
}

/// How near a box the avatar comes, in metres over the ground, on the way its velocity takes it in
/// the next [`VISIT_AHEAD_S`]: the smallest distance at five places along it, the first of them
/// where it is. At the fastest it can glide those are some five metres apart, so what this says is
/// at most half of that too much.
fn nearest_ahead(bounds: &BlockBounds, pose: &Pose) -> f32 {
    const STEPS: u8 = 4;
    (0..=STEPS)
        .map(|step| {
            let seconds = VISIT_AHEAD_S * f32::from(step) / f32::from(STEPS);
            let mut place = pose.position;
            for (at, speed) in place.iter_mut().zip(pose.velocity) {
                *at += speed * seconds;
            }
            bounds.distance_to(place)
        })
        .fold(f32::INFINITY, f32::min)
}
