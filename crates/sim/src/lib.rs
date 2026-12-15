//! Many clients and nodes in one process on a simulated network.
//!
//! [`Sim`] runs any number of `mv-client-core` clients and `mv-node-core` nodes in one thread,
//! on virtual time, with simulated links between them. It is the driver a real binary would be,
//! with a fake clock and fake sockets, so it is both the project's main integration test and its
//! measuring instrument: it knows where every client truly is, and checks what the state machines
//! conclude against that.
//!
//! # A scenario
//!
//! ```
//! use mv_sim::{ClientSpec, Sim, SimConfig};
//!
//! let mut sim = Sim::new(SimConfig::default());
//! sim.add_node();
//! let ada = sim.add_client(ClientSpec::at([0.0, 0.0, 0.0]));
//! let bob = sim.add_client(ClientSpec::at([10.0, 0.0, 0.0]));
//! sim.run_until(5_000);
//! assert!(sim.client(ada).is_joined_to(bob));
//! assert_eq!(sim.report().violations(), 0);
//! ```
//!
//! # What is simulated, and how
//!
//! * **Time** is a number. Everything that happens is an event in one queue, ordered by time and
//!   then by the order it was added, so two runs with the same config and seed are identical bit
//!   for bit. There are no threads, no async and no randomness other than [`Rng`] seeded from
//!   [`SimConfig::seed`]. The system clock is read only to report how long a run took.
//! * **The state machines are driven as their docs say:** after every input the outputs are
//!   drained, a wake-up is scheduled at `next_deadline_ms`, and `tick` is called then and only
//!   then. A state machine whose deadline does not move on is reported as a busy loop.
//! * **Every message is encoded** with `mv_proto::Message::encode` when it is sent and decoded
//!   when it arrives, so size limits are checked and byte counts are true. Bytes that do not
//!   decode go to the receiver's `*_protocol_error`.
//! * **Links to nodes** are reliable and ordered. Each client-node pair has a fixed latency and
//!   every message a little jitter that never reorders. Opening a connection takes a round trip;
//!   a closed connection is noticed by the other end one latency later.
//! * **Links between peers** follow the rules `mv-client-core` sets for its transport. On
//!   `OpenLink` the initiator's end makes an offer and hands it to `Client::link_signal`; it
//!   travels as a signed `Signal` through a node to the other client, which verifies it and hands
//!   it to its transport; the answer comes back the same way; one round trip between the peers
//!   later the link opens on both sides. Reliable messages arrive in order. Datagrams get
//!   latency, jitter that can reorder them, and loss. A share of pairs can never connect.
//!   Closing a link says goodbye to the other end once; a peer that vanishes is noticed only
//!   after [`PeerLinkConfig::dead_after_ms`].
//! * **Content.** Every client has an `mv-content` machine beside its `mv-client-core` client,
//!   made anew each time it comes online, and the simulator is the driver between the two as
//!   `mv-content` says one is: joins, visits, visitors and `Scene` messages go from the client's
//!   events to the machine, the machine's `Scene` messages and closed links go back, and its
//!   outputs are drained after every call. A client given a [`SceneSpec`] serves a scene made
//!   from the seed to the visitors of its block, and [`Action::Reload`] changes one blob of it.
//! * **The `blob` channel** of a link between peers is reliable and ordered, and unlike the
//!   others it carries bytes at a rate. A client has one uplink of
//!   [`ClientSpec::uplink_bytes_per_s`] that carries its `blob` messages one after the other,
//!   whichever link they are for. A link takes at most [`PeerLinkConfig::blob_window_bytes`]
//!   onto the path at a time, each message is acknowledged one latency after it arrives, and
//!   the rest waits in a queue of [`PeerLinkConfig::blob_queue_cap`] whose length the content
//!   machine is told after it writes and when it falls to
//!   [`PeerLinkConfig::blob_low_mark`]. Reliable messages and datagrams take no time on the
//!   uplink, but leave only when the `blob` bytes handed to it before them have gone: a client
//!   that fills its uplink with blobs delays its own poses, as on a real connection. Most of
//!   them are small. A `Program` can be 16 KiB, and the time that takes on a real uplink is
//!   not simulated.
//! * **Programs.** The simulator runs no block's program. [`Action::SendProgram`] hands a client
//!   a payload for another as the engine beside it would, made up of a number and padding, and
//!   what the client does with it is counted ([`ClientCounters`], [`PairStats`]). The payloads
//!   travel on the reliable channel like `Hello` and `Scene`, and what a client passes up is
//!   checked against the events it reported and the number in the payload
//!   ([`TruthReport::programs_from_strangers`], [`TruthReport::programs_out_of_order`]). What a
//!   client sends is counted against the sender's two rates by the simulator's own count,
//!   which like the client's is kept for the peer over every link to it
//!   ([`TruthReport::programs_over_rate`]). A `Program` that a client drops, because the node's
//!   word of a visit reached the sender first, is in the event list ([`What::ProgramDropped`])
//!   and is no fault.
//! * **Clients** move on a fixed step ([`Movement`]) and can join, leave cleanly, vanish or
//!   restart, at set times ([`Action`]) or at random ([`Churn`]). A client that loses a node
//!   tries again with a growing delay.
//! * **Nodes** do not talk to each other. Each client connects to all of them or to a chosen
//!   few. Every node and every client is given the same list of the world's nodes, which is all
//!   of them: it decides which node arbitrates a cell, and a client believes a block only from
//!   that node. A node can be killed and a fresh one started in its place.
//!
//! # What is measured
//!
//! [`Sim::report`] gives a [`Report`]: bytes per second by kind of traffic, peers and links per
//! client, how long joins take, how stale held poses are at each distance, how long scenes take
//! to fetch, and the count of everything that disagrees with the true positions, the true
//! blocks and the scenes their hosts truly serve ([`TruthReport`]). It prints as a plain-text
//! table.
//!
//! A check that never fires proves little, so a scenario can plant a fault and assert that it is
//! counted: [`ClientSpec::never_visiting`] makes a client that asks for no visit, and
//! [`ClientSpec::losing_visit_started`] one whose events no longer add up to what it shows. For
//! content, [`ClientSpec::never_hearing_scenes`] and [`ClientSpec::hearing_first_scene_only`]
//! make visitors that miss a scene or a reload, [`ClientSpec::with_rotting_blobs`] a device
//! whose blobs differ from their names, [`ClientSpec::fetching_after_visits`] and
//! [`ClientSpec::serving_after_visits`] a visitor and a host that go on after a visit has
//! ended, and an upload rate above a host's uplink ([`SimConfig::content`],
//! [`ClientSpec::uplink`]) one that starves its own poses.
//!
//! Two planted faults are there to be caught by the machines and not by the checks.
//! [`ClientSpec::serving_rotten`] makes a host that serves other bytes than it named. A sound
//! visitor closes the link and keeps none of them, and one that kept them would be counted
//! ([`TruthReport::blobs_corrupt`]). [`Action::ForgeProgram`] makes a transport send `Program`
//! messages past its client and the rates that client keeps. A sound receiver closes the link
//! at the first that no stall of the network explains, which is counted
//! ([`Anomalies::program_floods`]), and does so again on every link the two open after it
//! until the time that has passed explains what comes. [`Action::BreakLink`] is no fault of
//! either client: it breaks the link between two of them, to show that a sound sender is not
//! taken for a flood however often that happens.
//!
//! A check that was never applied proves as little: what a visitor holds of a scene is looked
//! at only when the scene has stood for the time it takes to fetch, and
//! [`Report::scenes_checked`] says how often that was.

mod config;
mod keys;
mod report;
mod rng;
mod sim;
mod stats;

pub use config::{
    Action, Churn, ClientId, ClientSpec, DEFAULT_UPLINK_BYTES_PER_S, Movement, NodeHandle, NodeLinkConfig,
    OfferOnOpenLink, PeerLinkConfig, ReconnectConfig, Rotten, SceneSpec, SimConfig, TruthConfig,
};
pub use keys::device_identity;
pub use report::{
    Anomalies, ClientTraffic, LinkCounts, NodeReport, PeerCounts, Report, Staleness, TruthReport, WallClock,
};
pub use rng::Rng;
pub use sim::{ClientCounters, ClientRef, Logged, PairStats, Sim, What};
pub use stats::{Histogram, Summary};
