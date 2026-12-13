//! The wire protocol: every message, how it is encoded and what it means.
//!
//! This crate is the protocol's only specification. A rule that both ends must follow is written
//! on the message it governs, and the node and client state machines cite these docs.
//!
//! # Who talks to whom
//!
//! * A **peer** is one connected device, named by its [`PeerKey`] (its device public key). A person
//!   ([`IdentityId`]) may have several peers online at once, such as a host machine and a headset.
//! * A **node** is a light server. It signs peers in, learns where each one is, decides who should
//!   hear whom (see `mv-interest`), and passes signalling between peers so they can open a direct
//!   link. It never carries poses.
//! * Two peers the node has introduced open a **link** directly between them and exchange poses on
//!   it.
//!
//! # Connections and channels
//!
//! | Between | Carries | Delivery |
//! |---|---|---|
//! | peer and node | [`ClientToNode`], [`NodeToClient`] | reliable, ordered, one message per frame |
//! | peer and peer, `ctl` channel | [`PeerReliable`] | reliable, ordered, one message per frame |
//! | peer and peer, `pose` channel | [`PeerDatagram`] | unreliable, unordered, one message per datagram |
//!
//! # Encoding
//!
//! Every message is encoded with [postcard](https://postcard.jamesmunns.com/wire-format). An enum's
//! variant index is its packet id, so variants are only ever appended, never reordered or removed.
//! Signatures are made over the exact bytes described on the signed message, never over a
//! re-encoding.
//!
//! # Time
//!
//! Every time on the wire or in a state machine is Unix time in milliseconds.

use mv_identity::{Bytes32, DeviceCert, DevicePublicKey, DeviceSignature, IdentityId};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

pub use mv_identity;

/// The protocol version a peer offers in [`ClientToNode::Auth`]. A node rejects versions it does
/// not speak with [`RejectReason::UnsupportedVersion`].
pub const PROTOCOL_VERSION: u16 = 1;

/// The largest encoded [`ClientToNode`] or [`NodeToClient`] message. A longer one is a protocol
/// error and the connection is closed.
pub const MAX_NODE_MESSAGE_LEN: usize = 64 * 1024;
/// The largest encoded [`PeerReliable`] message.
pub const MAX_PEER_RELIABLE_LEN: usize = 64 * 1024;
/// The largest encoded [`PeerDatagram`]. It must fit one network packet with room for headers.
pub const MAX_PEER_DATAGRAM_LEN: usize = 1024;
/// The largest signalling payload a node will pass on in a [`ClientToNode::Signal`].
pub const MAX_SIGNAL_PAYLOAD_LEN: usize = 16 * 1024;

/// Signature domain for [`ClientToNode::Auth`]. See [`auth_message`].
pub const DOMAIN_NODE_AUTH: &[u8] = b"mv/node-auth/v1";
/// Signature domain for [`Signal`]. See [`signal_message`].
pub const DOMAIN_SIGNAL: &[u8] = b"mv/signal/v1";

/// A point or direction in metres. `y` is up; the ground plane is `x` and `z`.
pub type Vec3 = [f32; 3];

/// A peer's name: the public key of the device it runs on.
pub type PeerKey = DevicePublicKey;

/// A node's name: 32 bytes the operator publishes alongside the node's address.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Serialize, Deserialize)]
pub struct NodeId(pub Bytes32);

// ---------------------------------------------------------------------------------------------
// Peer and node
// ---------------------------------------------------------------------------------------------

/// What a node sends a peer.
///
/// The exchange on a new connection is fixed: the node sends [`NodeToClient::Challenge`], the peer
/// answers [`ClientToNode::Auth`], and the node answers [`NodeToClient::Welcome`] or
/// [`NodeToClient::Reject`]. Anything else before `Welcome` is a protocol error.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub enum NodeToClient {
    /// The first message on every connection.
    Challenge {
        /// The node's name. The peer signs it so an `Auth` cannot be replayed to another node.
        node: NodeId,
        /// 32 fresh random bytes.
        nonce: Bytes32,
    },
    /// The peer is signed in. It may now send [`ClientToNode::Announce`] and
    /// [`ClientToNode::Signal`].
    Welcome(SessionParams),
    /// The node refuses the peer and closes the connection.
    Reject(RejectReason),
    /// Changes to the set of peers this peer is introduced to. See [`PeerUpdate`].
    Peers {
        /// Peers that are new to this peer, or whose flags changed.
        updates: Vec<PeerUpdate>,
        /// Peers this peer is no longer introduced to. It should close its link to each.
        gone: Vec<PeerKey>,
    },
    /// A signalling payload from another peer, passed on unchanged. The receiver verifies it with
    /// [`Signal::verify`] before using it.
    Signal {
        /// The peer that sent it.
        from: PeerKey,
        /// What it sent.
        signal: Signal,
    },
    /// The node is ending the session and closes the connection.
    Bye(ByeReason),
}

/// What a peer sends a node.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub enum ClientToNode {
    /// The answer to [`NodeToClient::Challenge`]. The node checks, in order: `version` is one it
    /// speaks; `cert` verifies at the node's current time; `signature` is the certified device's
    /// signature over [`auth_message`] in [`DOMAIN_NODE_AUTH`].
    Auth {
        /// [`PROTOCOL_VERSION`].
        version: u16,
        /// The certificate for the device key this peer signs with. Its device key is the
        /// peer's [`PeerKey`].
        cert: DeviceCert,
        /// Proof the peer holds the device key.
        signature: DeviceSignature,
    },
    /// Where the peer is. The first one after `Welcome` places the peer in the world; until then
    /// it is introduced to nobody.
    ///
    /// A peer sends one when it has moved, no more often than
    /// [`SessionParams::announce_min_interval_ms`], and at least every
    /// [`SessionParams::announce_max_interval_ms`] even when still. A node that hears none for
    /// [`SessionParams::session_ttl_ms`] ends the session with [`ByeReason::Expired`].
    Announce {
        /// The avatar's position on the ground.
        position: Vec3,
        /// Its velocity in metres per second.
        velocity: Vec3,
    },
    /// A signalling payload for another peer. The node passes it on as
    /// [`NodeToClient::Signal`] only if `to` is currently introduced to the sender and the
    /// payload is at most [`MAX_SIGNAL_PAYLOAD_LEN`] bytes; otherwise it drops it silently.
    /// The node does not check the signature: only the receiver can know the sender's counter.
    Signal {
        /// The peer it is for.
        to: PeerKey,
        /// The payload and its signature.
        signal: Signal,
    },
    /// The peer is leaving. The node drops the session without waiting for it to expire.
    Bye,
}

/// The rules of a session, chosen by the node.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct SessionParams {
    /// The shortest time a peer leaves between two [`ClientToNode::Announce`]. A node keeps the
    /// latest position it hears, so announces that bunch up on the network lose nothing.
    pub announce_min_interval_ms: u32,
    /// The longest time between two announces, moving or not.
    pub announce_max_interval_ms: u32,
    /// The session ends if the node hears no announce for this long.
    pub session_ttl_ms: u32,
}

/// Why a node refused a peer.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum RejectReason {
    /// The node does not speak the peer's protocol version.
    UnsupportedVersion,
    /// The certificate is malformed, expired, or its root signature does not verify.
    BadCertificate,
    /// The device signature over the challenge does not verify.
    BadSignature,
    /// The node is at capacity.
    Full,
}

/// Why a node ended a session.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum ByeReason {
    /// The peer sent no announce for [`SessionParams::session_ttl_ms`].
    Expired,
    /// The same device signed in again on another connection. The newer connection wins.
    Replaced,
    /// The peer broke the protocol.
    ProtocolError,
    /// The node is shutting down.
    ShuttingDown,
}

/// One peer this peer is introduced to, and which way poses flow between them.
///
/// The node sends an update when the peer first appears and whenever a flag changes. A peer with
/// both flags false is never sent as an update: it is listed in `gone` instead.
///
/// On receiving the first update for a peer, both sides open a link. The side whose [`PeerKey`]
/// is smaller, comparing the 32 bytes in order, is the initiator and makes the offer; the other
/// waits for it.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct PeerUpdate {
    /// The other peer.
    pub peer: PeerKey,
    /// The identity the node says it acts for. This is a hint: it is proven only by the
    /// certificate in [`PeerReliable::Hello`].
    pub identity: IdentityId,
    /// The other peer was selected for this one: this peer wants its poses at full rate.
    pub receive: bool,
    /// This peer was selected for the other one: it should send its poses there at full rate.
    pub send: bool,
}

/// A signalling payload with the sender's signature.
///
/// The payload is opaque to the protocol: the transport that opens links defines it (for WebRTC,
/// an offer, an answer or a candidate). Signing it binds the link's encryption keys to the
/// sender's device key, so a node that passes signalling on cannot put itself in the middle.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Signal {
    /// Rises with every signal one peer sends another. The sender uses its current time, or one
    /// more than the last counter it sent that peer if that is larger, so counters keep rising
    /// when a device restarts. A receiver drops a signal whose counter is not higher than the
    /// last it accepted from that sender.
    pub counter: u64,
    /// The transport's payload.
    #[serde(with = "serde_bytes_vec")]
    pub payload: Vec<u8>,
    /// The sender's device signature over [`signal_message`] in [`DOMAIN_SIGNAL`].
    pub signature: DeviceSignature,
}

impl Signal {
    /// Checks that `from` signed this signal for `to`.
    pub fn verify(&self, from: &PeerKey, to: &PeerKey) -> Result<(), mv_identity::IdentityError> {
        from.verify(DOMAIN_SIGNAL, &signal_message(from, to, self.counter, &self.payload), &self.signature)
    }
}

/// The bytes a peer signs in [`ClientToNode::Auth`]: the node's name, then the nonce.
pub fn auth_message(node: &NodeId, nonce: &Bytes32) -> [u8; 64] {
    let mut message = [0u8; 64];
    message[..32].copy_from_slice(&node.0.0);
    message[32..].copy_from_slice(&nonce.0);
    message
}

/// The bytes a peer signs in a [`Signal`]: the sender's key, the receiver's key, the counter as
/// eight little-endian bytes, then the payload.
pub fn signal_message(from: &PeerKey, to: &PeerKey, counter: u64, payload: &[u8]) -> Vec<u8> {
    let mut message = Vec::with_capacity(72 + payload.len());
    message.extend_from_slice(&from.0.0);
    message.extend_from_slice(&to.0.0);
    message.extend_from_slice(&counter.to_le_bytes());
    message.extend_from_slice(payload);
    message
}

// ---------------------------------------------------------------------------------------------
// Peer and peer
// ---------------------------------------------------------------------------------------------

/// What peers send each other on the reliable `ctl` channel.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub enum PeerReliable {
    /// The first message each side sends when a link opens.
    ///
    /// The receiver checks that the certificate verifies at its current time and that the
    /// certified device key equals the [`PeerKey`] the link was opened to. If either fails it
    /// closes the link. Until a valid `Hello` arrives it ignores everything else from that peer.
    /// The identity the certificate proves replaces the node's hint.
    Hello {
        /// The sender's device certificate.
        cert: DeviceCert,
    },
}

/// What peers send each other on the unreliable `pose` channel.
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub enum PeerDatagram {
    /// Where the sender's avatar is.
    ///
    /// Once a link is open and the sender has received a valid [`PeerReliable::Hello`], it sends
    /// its pose on that link repeatedly. If the node flagged the link [`PeerUpdate::send`], the
    /// interval follows `mv_interest::pose_interval_ms` for the distance to the receiver's last
    /// known position. Otherwise, and while the receiver's position is unknown, it is the slowest
    /// interval: that trickle is how the other side learns the distance.
    ///
    /// When the interval changes, the sender sends a pose at once and counts the new interval from it. The
    /// receiver then learns the new interval straight away; left to find out with the next pose, it would
    /// have waited for a pose at the old interval that was no longer coming, and its avatar of the sender
    /// would have stalled and then jumped. (blockspace's `ServerNetwork` announces a change of tier the
    /// same way.)
    Pose {
        /// Counts up by one for each pose the sender sends on this link, wrapping. A receiver
        /// drops a pose that is not newer than the last it kept (see [`sequence_newer`]).
        sequence: u16,
        /// The sender's clock, in milliseconds, when its avatar was in this pose. A receiver uses it only to
        /// place the sender's poses in time relative to each other, so that the avatar moves as evenly as it
        /// did for the sender however unevenly the poses were sent or arrived. The clock therefore need not
        /// be right, only steady: a sender whose clock steps looks wrong to its receivers and to nobody else.
        time_ms: u64,
        /// The interval, in milliseconds, at which the sender is now sending this receiver its pose. A
        /// receiver draws the avatar about one and a half intervals in the past, so that there is nearly
        /// always a later pose to move towards, and uses this to know how far back that is.
        interval_ms: u16,
        /// The pose.
        pose: Pose,
    },
}

/// An avatar's pose: where it stands and where its head and hands are.
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub struct Pose {
    /// The avatar's position on the ground, in the world. Distances between avatars are measured
    /// between these.
    pub position: Vec3,
    /// Its velocity in metres per second, for smoothing between poses.
    pub velocity: Vec3,
    /// The head, in the world.
    pub head: Transform,
    /// The left hand, in the world, if it is tracked.
    pub left_hand: Option<Transform>,
    /// The right hand, in the world, if it is tracked.
    pub right_hand: Option<Transform>,
}

/// A position and an orientation.
///
/// The axes are WebXR's: right-handed, with +Y up. Something that is not rotated faces along -Z with +X to
/// its right.
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub struct Transform {
    /// Position in metres.
    pub position: Vec3,
    /// Orientation as a unit quaternion `[x, y, z, w]`.
    pub rotation: [f32; 4],
}

impl Transform {
    /// At `position`, facing the default direction.
    pub fn at(position: Vec3) -> Self {
        Self { position, rotation: [0.0, 0.0, 0.0, 1.0] }
    }
}

/// Whether sequence number `a` is newer than `b`, allowing for wrap-around: true when `a` is
/// ahead of `b` by less than half the range.
pub fn sequence_newer(a: u16, b: u16) -> bool {
    a != b && a.wrapping_sub(b) < 0x8000
}

/// Which side of a link makes the offer: the one with the smaller key. See [`PeerUpdate`].
pub fn is_initiator(me: &PeerKey, other: &PeerKey) -> bool {
    me.0.0 < other.0.0
}

// ---------------------------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------------------------

/// Why bytes could not be decoded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum DecodeError {
    /// The message is longer than its type allows.
    #[error("message is {len} bytes, over the limit of {limit}")]
    TooLong {
        /// The message's length.
        len: usize,
        /// The limit for its type.
        limit: usize,
    },
    /// The bytes are not a valid encoding of the type, or bytes were left over.
    #[error("message is not a valid encoding")]
    Malformed,
}

/// A message type with a size limit.
pub trait Message: Serialize + DeserializeOwned {
    /// The largest encoding of this type that may be sent or accepted.
    const MAX_LEN: usize;

    /// Encodes the message.
    fn encode(&self) -> Vec<u8> {
        postcard::to_allocvec(self).expect("protocol messages always encode")
    }

    /// Decodes a message, rejecting one that is too long, malformed, or followed by extra bytes.
    fn decode(bytes: &[u8]) -> Result<Self, DecodeError> {
        if bytes.len() > Self::MAX_LEN {
            return Err(DecodeError::TooLong { len: bytes.len(), limit: Self::MAX_LEN });
        }
        match postcard::take_from_bytes::<Self>(bytes) {
            Ok((message, [])) => Ok(message),
            _ => Err(DecodeError::Malformed),
        }
    }
}

impl Message for NodeToClient {
    const MAX_LEN: usize = MAX_NODE_MESSAGE_LEN;
}
impl Message for ClientToNode {
    const MAX_LEN: usize = MAX_NODE_MESSAGE_LEN;
}
impl Message for PeerReliable {
    const MAX_LEN: usize = MAX_PEER_RELIABLE_LEN;
}
impl Message for PeerDatagram {
    const MAX_LEN: usize = MAX_PEER_DATAGRAM_LEN;
}

/// `#[serde(with = ...)]`: a `Vec<u8>` that encodes as raw bytes.
mod serde_bytes_vec {
    use serde::{Deserializer, Serializer, de};

    pub(super) fn serialize<S: Serializer>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bytes(bytes)
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
        struct Visitor;
        impl<'de> de::Visitor<'de> for Visitor {
            type Value = Vec<u8>;
            fn expecting(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
                write!(f, "bytes")
            }
            fn visit_bytes<E: de::Error>(self, bytes: &[u8]) -> Result<Vec<u8>, E> {
                Ok(bytes.to_vec())
            }
            fn visit_seq<A: de::SeqAccess<'de>>(self, mut seq: A) -> Result<Vec<u8>, A::Error> {
                let mut bytes = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(super::MAX_SIGNAL_PAYLOAD_LEN));
                while let Some(byte) = seq.next_element()? {
                    bytes.push(byte);
                }
                Ok(bytes)
            }
        }
        deserializer.deserialize_bytes(Visitor)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mv_identity::{DeviceKey, RootKey};

    fn pose() -> Pose {
        Pose {
            position: [1.0, 0.0, -2.0],
            velocity: [0.5, 0.0, 0.0],
            head: Transform::at([1.0, 1.7, -2.0]),
            left_hand: Some(Transform::at([0.8, 1.2, -2.2])),
            right_hand: Some(Transform::at([1.2, 1.2, -2.2])),
        }
    }

    #[test]
    fn every_message_type_survives_encoding() {
        let root = RootKey::from_seed(&[1; 32]);
        let device = root.device(&[2; 32], u64::MAX);
        let other = DeviceKey::from_seed(&[3; 32]).public();
        let node = NodeId(Bytes32([9; 32]));
        let nonce = Bytes32([4; 32]);

        let auth = ClientToNode::Auth {
            version: PROTOCOL_VERSION,
            cert: device.cert.clone(),
            signature: device.key.sign(DOMAIN_NODE_AUTH, &auth_message(&node, &nonce)),
        };
        assert_eq!(ClientToNode::decode(&auth.encode()), Ok(auth));

        let peers = NodeToClient::Peers {
            updates: vec![PeerUpdate { peer: other, identity: root.id(), receive: true, send: false }],
            gone: vec![other],
        };
        assert_eq!(NodeToClient::decode(&peers.encode()), Ok(peers));

        let hello = PeerReliable::Hello { cert: device.cert.clone() };
        assert_eq!(PeerReliable::decode(&hello.encode()), Ok(hello));

        let datagram = PeerDatagram::Pose { sequence: 65535, time_ms: u64::MAX, interval_ms: 65535, pose: pose() };
        assert_eq!(PeerDatagram::decode(&datagram.encode()), Ok(datagram));
    }

    #[test]
    fn a_full_pose_fits_well_inside_one_datagram() {
        let encoded =
            PeerDatagram::Pose { sequence: 65535, time_ms: u64::MAX, interval_ms: 65535, pose: pose() }.encode();
        assert!(encoded.len() <= 128, "pose datagram is {} bytes", encoded.len());
    }

    #[test]
    fn decoding_rejects_trailing_bytes_garbage_and_oversize() {
        let mut encoded = ClientToNode::Bye.encode();
        encoded.push(0);
        assert_eq!(ClientToNode::decode(&encoded), Err(DecodeError::Malformed));
        assert_eq!(ClientToNode::decode(&[0xff; 8]), Err(DecodeError::Malformed));
        assert_eq!(ClientToNode::decode(&[]), Err(DecodeError::Malformed));
        let long = vec![0u8; MAX_PEER_DATAGRAM_LEN + 1];
        assert_eq!(
            PeerDatagram::decode(&long),
            Err(DecodeError::TooLong { len: long.len(), limit: MAX_PEER_DATAGRAM_LEN })
        );
    }

    #[test]
    fn a_signal_verifies_only_for_its_sender_receiver_counter_and_payload() {
        let alice = DeviceKey::from_seed(&[1; 32]);
        let bob = DeviceKey::from_seed(&[2; 32]).public();
        let carol = DeviceKey::from_seed(&[3; 32]).public();
        let payload = b"offer".to_vec();
        let signature = alice.sign(DOMAIN_SIGNAL, &signal_message(&alice.public(), &bob, 1, &payload));
        let signal = Signal { counter: 1, payload, signature };

        assert_eq!(signal.verify(&alice.public(), &bob), Ok(()));
        assert!(signal.verify(&alice.public(), &carol).is_err());
        assert!(signal.verify(&carol, &bob).is_err());
        assert!(Signal { counter: 2, ..signal.clone() }.verify(&alice.public(), &bob).is_err());
        assert!(Signal { payload: b"offer!".to_vec(), ..signal }.verify(&alice.public(), &bob).is_err());
    }

    #[test]
    fn sequence_numbers_compare_across_the_wrap() {
        assert!(sequence_newer(1, 0));
        assert!(!sequence_newer(0, 1));
        assert!(!sequence_newer(5, 5));
        assert!(sequence_newer(0, 65535));
        assert!(!sequence_newer(65535, 0));
        assert!(sequence_newer(0x7fff, 0));
        assert!(!sequence_newer(0x8000, 0));
    }

    #[test]
    fn exactly_one_side_of_a_pair_initiates() {
        let a = DeviceKey::from_seed(&[1; 32]).public();
        let b = DeviceKey::from_seed(&[2; 32]).public();
        assert_ne!(is_initiator(&a, &b), is_initiator(&b, &a));
        assert!(!is_initiator(&a, &a));
    }
}
