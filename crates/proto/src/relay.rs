use serde::{Deserialize, Serialize};

/// Binary signal namespace. Invalid UTF-8 by construction, so never a WebRTC JSON signal.
/// A [`crate::Signal`] payload starts with this prefix, then [`RELAY_VERSION`] and one
/// type byte. Handshake messages 2–4 echo the exact 64-byte device signature
/// of the preceding signal before its body. Verify signatures and rising counters as
/// usual. Ignore a wrong version, type, route or predecessor. Only one attempt may
/// be pending per peer. Discard keys on failure, closure or loss of the introduction.
///
/// Use Noise_NN_25519_ChaChaPoly_SHA256. The prologue concatenates the prefix,
/// relay version, little-endian u16 protocol version, initiator and responder
/// device keys in [`crate::is_initiator`] order, and the node id. The four bodies are
///
/// 1. Initiator request, Noise message one with empty payload (32 bytes).
/// 2. Responder reply, Noise message two with empty payload (48 bytes).
/// 3. Initiator confirmation, empty Noise transport packet at nonce 3 (16 bytes).
/// 4. Responder confirmation, same in the reverse direction with its own key.
///
/// The numbers above are the type bytes. Each end must check the other end's
/// confirmation before releasing data. Never reuse an ephemeral key on retry.
pub const RELAY_PREFIX: &[u8] = b"\xffmv-relay";
/// The independent revision of the relay handshake.
pub const RELAY_VERSION: u8 = 1;

/// The node can infer mutual consent from a request and its matching reply.
/// Type 5 withdraws that consent. The node checks the signed-in origin, and
/// peers still verify each signature, the full predecessor and key confirmation.
pub enum RelaySignal {
    /// Open a new route named by the first 16 bytes of the request signature.
    Request([u8; 16]),
    /// Accept this exact request.
    Reply([u8; 64]),
    /// The initiator confirms the responder's reply.
    Finish([u8; 64]),
    /// The responder confirms the initiator's proof.
    Ready([u8; 64]),
    /// Signed withdrawal, carrying the request signature prefix.
    Close([u8; 16]),
}

impl crate::Signal {
    /// Recognize relay framing without authenticating the signal.
    pub fn relay_signal(&self) -> Option<RelaySignal> {
        let bytes = self.payload.strip_prefix(RELAY_PREFIX)?;
        let (&kind, body) = bytes.strip_prefix(&[RELAY_VERSION])?.split_first()?;
        match (kind, body.len()) {
            (1, 32) => Some(RelaySignal::Request(self.signature.0.0[..16].try_into().ok()?)),
            (2, 112) => Some(RelaySignal::Reply(body[..64].try_into().ok()?)),
            (3, 80) => Some(RelaySignal::Finish(body[..64].try_into().ok()?)),
            (4, 80) => Some(RelaySignal::Ready(body[..64].try_into().ok()?)),
            (5, 16) => Some(RelaySignal::Close(body.try_into().ok()?)),
            _ => None,
        }
    }
}

/// On relay control, 0xfe followed by one big-endian u32 acknowledges that
/// many plaintext blob bytes received since the previous acknowledgement.
/// These messages share the authenticated ordered control sequence. Discard
/// the old byte counts with the keys. Neither reserved marker decodes as an
/// application message.
///
/// On promotion to direct WebRTC, each side sends a single byte 0xff as
/// the last plaintext on both reliable relay streams. It is not a valid
/// application message. Once both arrive, acknowledge with a single 0xff
/// over direct control. Hold new reliable sends until that ACK arrives and
/// both inbound streams have ended. A failed switch ends the logical link.
///
/// The low two bits of a Noise transport nonce. 3 is reserved for key confirmation.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[repr(u8)]
pub enum RelayClass {
    /// Reliable control messages.
    Control = 0,
    /// Replaceable movement updates.
    Pose = 1,
    /// Reliable block downloads and requests.
    Blob = 2,
}

impl RelayClass {
    /// Leave room for the Noise tag and the node envelope. Current control messages
    /// (including the largest Program) fit without fragmentation.
    pub fn max_plaintext(self) -> usize {
        match self {
            Self::Control => crate::MAX_NODE_MESSAGE_LEN - 128,
            Self::Pose => crate::MAX_PEER_DATAGRAM_LEN,
            Self::Blob => crate::MAX_PEER_BLOB_LEN,
        }
    }
}

/// One Noise transport message. The nonce is (sequence << 2) | class,
/// with independent keys in each direction and a fresh handshake for every attempt.
/// Reject stale sequences and close on an authenticated reliable gap. Close after
/// sequence 2^62 - 1 in any class. The only valid application class values are 0..=2.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct RelayFrame {
    /// Scheduling class, authenticated by the nonce.
    pub class: RelayClass,
    /// Zero-based sequence in this class. Only poses allow gaps.
    pub sequence: u64,
    /// Encrypted message with a 16-byte Poly1305 tag.
    #[serde(with = "crate::serde_bytes_vec")]
    pub ciphertext: Vec<u8>,
}

impl RelayFrame {
    /// Check bounds before allocating a decryption buffer or admitting a frame.
    pub fn valid(&self) -> bool {
        self.sequence < (1 << 62) && (17..=self.class.max_plaintext() + 16).contains(&self.ciphertext.len())
    }
}
