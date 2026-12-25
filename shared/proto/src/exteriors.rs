//! Exterior drawings as files: how a page gets the whole outside of a block without a visit.
//!
//! A host publishes the drawing with its preview ([`ClientToNode::PublishExterior`](crate::ClientToNode::PublishExterior))
//! to the nodes that hold its claim, and each keeps it for as long as the claim stands and it has room. A viewer hears
//! of it by [`FacadeDelta::Drawing`](crate::FacadeDelta::Drawing), which names it by its BLAKE3 hash and says its length.
//!
//! A node of [`EXTERIORS_VERSION`] gives it as one of its blobs, and so does the cache in front of it, if it has one:
//! see *Blobs of a node* and *A cache in front* in the docs of [`blob`](crate::blob). Whoever fetches a drawing asks, in
//! this order: a node's cache, that node over HTTP, the same two of the other node that holds the claim, and at last
//! a node on the connection it has ([`ClientToNode::GetExterior`](crate::ClientToNode::GetExterior)), which is slow:
//! the answer may take longer than anybody waits for it, and is as good then. Which of the two nodes comes first is as
//! [`avatar_nodes`](crate::avatar_nodes) has it for the drawing's name and the two, so that they share the work.
//! Nothing is believed before its length and hash are right.
//!
//! # How often it changes
//!
//! Everybody near a block fetches its drawing again when it changes. So a node takes [`EXTERIOR_CHANGES`] changes at
//! once from an identity and one every [`EXTERIOR_CHANGE_EVERY_MS`] after that, with or without a drawing. What comes
//! sooner waits, the newest in place of any that waited before, and is published when its time has come. The host is not
//! told, and has nothing to send again. What an identity published last is no change when it comes again.

/// The first node version with [`FacadeDelta::Drawing`](crate::FacadeDelta::Drawing), with drawings of up to
/// [`Facade::EXTERIOR_BYTES`](crate::Facade::EXTERIOR_BYTES), and with drawings among the blobs of a node.
pub const EXTERIORS_VERSION: u16 = 5;

/// How many changes of its block's exterior a node takes from an identity at once. Somebody who saves every half minute
/// does so for 20 minutes before anything waits.
pub const EXTERIOR_CHANGES: u64 = 20;
/// How long it is until another may follow, in milliseconds.
pub const EXTERIOR_CHANGE_EVERY_MS: u64 = 60_000;
