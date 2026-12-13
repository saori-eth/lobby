//! Root identities, device keys and the certificates that link them.
//!
//! A person is a [`RootKey`]: an ed25519 key and an ML-DSA-65 key derived from one 32-byte seed.
//! A root signature is both signatures over the same message, and it verifies only if both do, so
//! an identity stays unforgeable while either scheme holds. The [`IdentityId`] is the BLAKE3 hash
//! of the two public keys.
//!
//! Root signatures are about 3.4 KB, so the root signs rarely. It signs a [`DeviceCert`] for each
//! device or session, naming a plain ed25519 [`DeviceKey`] that does the frequent signing. A host
//! machine and a headset hold different device keys under one identity.
//!
//! Every signature is made over `domain ‖ 0x00 ‖ message`. The domain says what the signature is
//! for, so a signature made for one purpose can never be replayed as another.

use ed25519_dalek::Signer as _;
use ml_dsa::{EncodedVerifyingKey, MlDsa65};
use serde::{Deserialize, Serialize};

mod bytes;

pub use bytes::{Bytes32, Bytes64};

/// Length in bytes of an encoded ML-DSA-65 public key.
pub const ML_DSA_PUBLIC_LEN: usize = 1952;
/// Length in bytes of an encoded ML-DSA-65 signature.
pub const ML_DSA_SIGNATURE_LEN: usize = 3309;

/// Domain for the root signature inside a [`DeviceCert`].
pub const DOMAIN_DEVICE_CERT: &[u8] = b"mv/device-cert/v1";

/// Why a key, signature or certificate was rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum IdentityError {
    /// A public key or signature has the wrong length or is not a valid encoding.
    #[error("malformed key or signature")]
    Malformed,
    /// A signature does not verify.
    #[error("signature does not verify")]
    BadSignature,
    /// A certificate's `not_after` is in the past.
    #[error("certificate has expired")]
    Expired,
}

/// The stable name of a person: the BLAKE3 hash of their root public keys.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct IdentityId(pub Bytes32);

impl IdentityId {
    /// The raw 32 bytes.
    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0.0
    }
}

impl core::fmt::Debug for IdentityId {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "id:")?;
        self.0.0[..6].iter().try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

/// Both public halves of a root key.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct RootPublicKey {
    /// The ed25519 public key.
    pub ed25519: Bytes32,
    /// The encoded ML-DSA-65 public key, [`ML_DSA_PUBLIC_LEN`] bytes.
    #[serde(with = "bytes::vec")]
    pub ml_dsa: Vec<u8>,
}

impl RootPublicKey {
    /// The identity these keys name.
    pub fn id(&self) -> IdentityId {
        let mut hasher = blake3::Hasher::new_derive_key("mv/identity-id/v1");
        hasher.update(&self.ed25519.0);
        hasher.update(&self.ml_dsa);
        IdentityId(Bytes32(*hasher.finalize().as_bytes()))
    }

    /// Checks a root signature over `message` in `domain`. Both halves must verify.
    pub fn verify(&self, domain: &[u8], message: &[u8], signature: &RootSignature) -> Result<(), IdentityError> {
        let signed = framed(domain, message);
        let ed_key = ed25519_dalek::VerifyingKey::from_bytes(&self.ed25519.0).map_err(|_| IdentityError::Malformed)?;
        let ed_sig = ed25519_dalek::Signature::from_bytes(&signature.ed25519.0);
        ed_key.verify_strict(&signed, &ed_sig).map_err(|_| IdentityError::BadSignature)?;

        let encoded =
            EncodedVerifyingKey::<MlDsa65>::try_from(self.ml_dsa.as_slice()).map_err(|_| IdentityError::Malformed)?;
        let ml_key = ml_dsa::VerifyingKey::<MlDsa65>::decode(&encoded);
        let ml_sig = ml_dsa::Signature::<MlDsa65>::try_from(signature.ml_dsa.as_slice())
            .map_err(|_| IdentityError::Malformed)?;
        if ml_key.verify_with_context(&signed, &[], &ml_sig) { Ok(()) } else { Err(IdentityError::BadSignature) }
    }
}

/// A root signature: an ed25519 signature and an ML-DSA-65 signature over the same bytes.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct RootSignature {
    /// The ed25519 half.
    pub ed25519: Bytes64,
    /// The ML-DSA-65 half, [`ML_DSA_SIGNATURE_LEN`] bytes.
    #[serde(with = "bytes::vec")]
    pub ml_dsa: Vec<u8>,
}

/// A person's secret root key. Keep it off machines that do not need it: a device needs only its
/// [`DeviceIdentity`].
pub struct RootKey {
    ed25519: ed25519_dalek::SigningKey,
    ml_dsa: ml_dsa::SigningKey<MlDsa65>,
    public: RootPublicKey,
}

impl RootKey {
    /// Derives the root key from a 32-byte secret seed. The same seed always gives the same
    /// identity, so the seed is the only thing a person has to back up.
    pub fn from_seed(seed: &[u8; 32]) -> Self {
        let ed_seed = blake3::derive_key("mv/root-key/ed25519/v1", seed);
        let ml_seed = blake3::derive_key("mv/root-key/ml-dsa-65/v1", seed);
        let ed25519 = ed25519_dalek::SigningKey::from_bytes(&ed_seed);
        let ml_dsa = ml_dsa::SigningKey::<MlDsa65>::from_seed(&ml_seed.into());
        let public = RootPublicKey {
            ed25519: Bytes32(ed25519.verifying_key().to_bytes()),
            ml_dsa: ml_dsa.expanded_key().verifying_key().encode().to_vec(),
        };
        Self { ed25519, ml_dsa, public }
    }

    /// The public halves.
    pub fn public(&self) -> &RootPublicKey {
        &self.public
    }

    /// The identity this key names.
    pub fn id(&self) -> IdentityId {
        self.public.id()
    }

    /// Signs `message` in `domain` with both schemes.
    pub fn sign(&self, domain: &[u8], message: &[u8]) -> RootSignature {
        let signed = framed(domain, message);
        let ml_dsa = self
            .ml_dsa
            .expanded_key()
            .sign_deterministic(&signed, &[])
            .expect("an empty ML-DSA context is always valid");
        RootSignature { ed25519: Bytes64(self.ed25519.sign(&signed).to_bytes()), ml_dsa: ml_dsa.encode().to_vec() }
    }

    /// Issues a certificate for `device`, valid until `not_after_ms` (Unix milliseconds).
    pub fn certify(&self, device: DevicePublicKey, not_after_ms: u64) -> DeviceCert {
        let signature = self.sign(DOMAIN_DEVICE_CERT, &cert_message(&device, not_after_ms));
        DeviceCert { root: self.public.clone(), device, not_after_ms, signature }
    }

    /// Makes a device key from `device_seed` and certifies it: everything a running client needs.
    pub fn device(&self, device_seed: &[u8; 32], not_after_ms: u64) -> DeviceIdentity {
        let key = DeviceKey::from_seed(device_seed);
        let cert = self.certify(key.public(), not_after_ms);
        DeviceIdentity { key, cert }
    }
}

/// The public half of a device key (ed25519).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Serialize, Deserialize)]
pub struct DevicePublicKey(pub Bytes32);

impl DevicePublicKey {
    /// Checks a device signature over `message` in `domain`.
    pub fn verify(&self, domain: &[u8], message: &[u8], signature: &DeviceSignature) -> Result<(), IdentityError> {
        let key = ed25519_dalek::VerifyingKey::from_bytes(&self.0.0).map_err(|_| IdentityError::Malformed)?;
        let signature = ed25519_dalek::Signature::from_bytes(&signature.0.0);
        key.verify_strict(&framed(domain, message), &signature).map_err(|_| IdentityError::BadSignature)
    }
}

/// A device signature (ed25519, 64 bytes).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct DeviceSignature(pub Bytes64);

/// A device's secret key: the key that signs day to day.
pub struct DeviceKey(ed25519_dalek::SigningKey);

impl DeviceKey {
    /// Derives the device key from a 32-byte secret seed.
    pub fn from_seed(seed: &[u8; 32]) -> Self {
        Self(ed25519_dalek::SigningKey::from_bytes(&blake3::derive_key("mv/device-key/ed25519/v1", seed)))
    }

    /// The public half.
    pub fn public(&self) -> DevicePublicKey {
        DevicePublicKey(Bytes32(self.0.verifying_key().to_bytes()))
    }

    /// Signs `message` in `domain`.
    pub fn sign(&self, domain: &[u8], message: &[u8]) -> DeviceSignature {
        DeviceSignature(Bytes64(self.0.sign(&framed(domain, message)).to_bytes()))
    }
}

/// A root key's statement that a device key acts for it until `not_after_ms`.
///
/// About 5.4 KB encoded. It travels once per connection (to a node at sign-in, to a peer when a
/// link opens); everything after that is signed by the device key.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct DeviceCert {
    /// The root public keys. Their hash is the identity.
    pub root: RootPublicKey,
    /// The device key being certified.
    pub device: DevicePublicKey,
    /// When the certificate stops being valid, in Unix milliseconds.
    pub not_after_ms: u64,
    /// The root signature over the device key and `not_after_ms`, in [`DOMAIN_DEVICE_CERT`].
    pub signature: RootSignature,
}

impl DeviceCert {
    /// The identity the certificate claims. Meaningful only once [`DeviceCert::verify`] passes.
    pub fn id(&self) -> IdentityId {
        self.root.id()
    }

    /// Checks the root signature and the expiry, and returns the identity the device acts for.
    pub fn verify(&self, now_ms: u64) -> Result<IdentityId, IdentityError> {
        if now_ms > self.not_after_ms {
            return Err(IdentityError::Expired);
        }
        self.root.verify(DOMAIN_DEVICE_CERT, &cert_message(&self.device, self.not_after_ms), &self.signature)?;
        Ok(self.root.id())
    }
}

/// A device key with its certificate: what a running client holds.
pub struct DeviceIdentity {
    /// The device's secret key.
    pub key: DeviceKey,
    /// The root's certificate for it.
    pub cert: DeviceCert,
}

impl DeviceIdentity {
    /// The identity this device acts for.
    pub fn id(&self) -> IdentityId {
        self.cert.id()
    }
}

fn cert_message(device: &DevicePublicKey, not_after_ms: u64) -> [u8; 40] {
    let mut message = [0u8; 40];
    message[..32].copy_from_slice(&device.0.0);
    message[32..].copy_from_slice(&not_after_ms.to_le_bytes());
    message
}

/// `domain ‖ 0x00 ‖ message`. Domains never contain a zero byte, so the framing is unambiguous.
fn framed(domain: &[u8], message: &[u8]) -> Vec<u8> {
    debug_assert!(!domain.contains(&0), "a signature domain must not contain a zero byte");
    let mut signed = Vec::with_capacity(domain.len() + 1 + message.len());
    signed.extend_from_slice(domain);
    signed.push(0);
    signed.extend_from_slice(message);
    signed
}

#[cfg(test)]
mod tests {
    use super::*;

    const YEAR_MS: u64 = 365 * 24 * 3600 * 1000;

    #[test]
    fn a_seed_always_gives_the_same_identity() {
        assert_eq!(RootKey::from_seed(&[7; 32]).id(), RootKey::from_seed(&[7; 32]).id());
        assert_ne!(RootKey::from_seed(&[7; 32]).id(), RootKey::from_seed(&[8; 32]).id());
    }

    #[test]
    fn key_and_signature_lengths_match_the_constants() {
        let root = RootKey::from_seed(&[1; 32]);
        assert_eq!(root.public().ml_dsa.len(), ML_DSA_PUBLIC_LEN);
        assert_eq!(root.sign(b"mv/test", b"hello").ml_dsa.len(), ML_DSA_SIGNATURE_LEN);
    }

    #[test]
    fn a_root_signature_needs_both_halves() {
        let root = RootKey::from_seed(&[1; 32]);
        let good = root.sign(b"mv/test", b"hello");
        assert_eq!(root.public().verify(b"mv/test", b"hello", &good), Ok(()));

        let mut bad_ed = good.clone();
        bad_ed.ed25519.0[0] ^= 1;
        assert_eq!(root.public().verify(b"mv/test", b"hello", &bad_ed), Err(IdentityError::BadSignature));

        let mut bad_ml = good.clone();
        bad_ml.ml_dsa[100] ^= 1;
        assert!(root.public().verify(b"mv/test", b"hello", &bad_ml).is_err());

        let mut short_ml = good;
        short_ml.ml_dsa.pop();
        assert_eq!(root.public().verify(b"mv/test", b"hello", &short_ml), Err(IdentityError::Malformed));
    }

    #[test]
    fn a_signature_is_bound_to_its_domain_and_message() {
        let root = RootKey::from_seed(&[1; 32]);
        let signature = root.sign(b"mv/a", b"hello");
        assert!(root.public().verify(b"mv/b", b"hello", &signature).is_err());
        assert!(root.public().verify(b"mv/a", b"hellp", &signature).is_err());

        let device = DeviceKey::from_seed(&[2; 32]);
        let signature = device.sign(b"mv/a", b"hello");
        assert_eq!(device.public().verify(b"mv/a", b"hello", &signature), Ok(()));
        assert!(device.public().verify(b"mv/b", b"hello", &signature).is_err());
        assert!(device.public().verify(b"mv/a", b"hellp", &signature).is_err());
    }

    #[test]
    fn a_certificate_verifies_until_it_expires() {
        let root = RootKey::from_seed(&[1; 32]);
        let device = root.device(&[2; 32], YEAR_MS);
        assert_eq!(device.cert.verify(0), Ok(root.id()));
        assert_eq!(device.cert.verify(YEAR_MS), Ok(root.id()));
        assert_eq!(device.cert.verify(YEAR_MS + 1), Err(IdentityError::Expired));
    }

    #[test]
    fn a_certificate_cannot_be_moved_to_another_device_or_extended() {
        let root = RootKey::from_seed(&[1; 32]);
        let cert = root.device(&[2; 32], YEAR_MS).cert;

        let mut other_device = cert.clone();
        other_device.device = DeviceKey::from_seed(&[3; 32]).public();
        assert_eq!(other_device.verify(0), Err(IdentityError::BadSignature));

        let mut extended = cert.clone();
        extended.not_after_ms += 1;
        assert_eq!(extended.verify(0), Err(IdentityError::BadSignature));

        let mut other_root = cert;
        other_root.root = RootKey::from_seed(&[4; 32]).public().clone();
        assert_eq!(other_root.verify(0), Err(IdentityError::BadSignature));
    }

    #[test]
    fn a_certificate_survives_encoding() {
        let cert = RootKey::from_seed(&[1; 32]).device(&[2; 32], YEAR_MS).cert;
        let encoded = postcard::to_allocvec(&cert).unwrap();
        assert!(encoded.len() < 5500, "certificate is {} bytes", encoded.len());
        assert_eq!(postcard::from_bytes::<DeviceCert>(&encoded).unwrap(), cert);
    }
}
