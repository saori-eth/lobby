//! Exterior drawings as files: how a page gets the whole outside of a block without a visit.
//!
//! A host publishes the drawing with its preview ([`ClientToNode::PublishExterior`](crate::ClientToNode::PublishExterior))
//! to the nodes that hold its claim, and each keeps it for as long as the claim stands and it has room. A viewer hears
//! of it by [`FacadeDelta::Drawing`](crate::FacadeDelta::Drawing), which names it by its BLAKE3 hash and says its length.
//!
//! A node of [`EXTERIORS_VERSION`] gives it as one of its blobs, and so does the cache in front of it, if it has one:
//! see *Blobs of a node* and *A cache in front* in the docs of [`blob`](crate::blob). Whoever fetches a drawing asks, in
//! this order: the node's cache, the node over HTTP, the same two of the other node that holds the claim, and at last
//! a node on the connection it has ([`ClientToNode::GetExterior`](crate::ClientToNode::GetExterior)), which is slow.
//! Nothing is believed before its length and hash are right.

/// The first node version with [`FacadeDelta::Drawing`](crate::FacadeDelta::Drawing), with drawings of up to
/// [`Facade::EXTERIOR_BYTES`](crate::Facade::EXTERIOR_BYTES), and with drawings among the blobs of a node.
pub const EXTERIORS_VERSION: u16 = 5;
