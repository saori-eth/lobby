//! Identities for simulated clients, made from numbers so a run can be repeated.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use mv_identity::{DeviceCert, DeviceIdentity, DeviceKey, RootKey};

/// What a certificate was made from: the key seed, the person and the device.
type Maker = (u64, u32, u32);

/// Certificates already made in this process, by what they were made from.
///
/// Making a root key and signing a certificate with it costs real processor time (ML-DSA), and a
/// test process builds the same few hundred identities for scenario after scenario. The secret
/// device key is cheap to derive again, so only the certificate is kept.
static CERTS: OnceLock<Mutex<HashMap<Maker, DeviceCert>>> = OnceLock::new();

/// A seed for one key: a hash of what the key is for and the numbers that name it.
fn seed(purpose: &str, key_seed: u64, person: u32, device: u32) -> [u8; 32] {
    let mut input = [0u8; 16];
    input[..8].copy_from_slice(&key_seed.to_le_bytes());
    input[8..12].copy_from_slice(&person.to_le_bytes());
    input[12..].copy_from_slice(&device.to_le_bytes());
    blake3::derive_key(purpose, &input)
}

/// The identity of device number `device` of person number `person`. The same numbers always give
/// the same keys, so a simulated device that restarts comes back with the keys it had.
///
/// The certificate never expires.
pub fn device_identity(key_seed: u64, person: u32, device: u32) -> DeviceIdentity {
    let device_seed = seed("mv/sim/device-seed/v1", key_seed, person, device);
    let key = DeviceKey::from_seed(&device_seed);
    let certs = CERTS.get_or_init(|| Mutex::new(HashMap::new()));
    let cached = certs.lock().expect("no panic while holding the lock").get(&(key_seed, person, device)).cloned();
    let cert = cached.unwrap_or_else(|| {
        // Made outside the lock, so tests running side by side do not wait for each other.
        let root = RootKey::from_seed(&seed("mv/sim/root-seed/v1", key_seed, person, 0));
        let cert = root.certify(key.public(), u64::MAX);
        certs.lock().expect("no panic while holding the lock").insert((key_seed, person, device), cert.clone());
        cert
    });
    DeviceIdentity { key, cert }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_numbers_give_the_same_device_and_one_person_can_have_two() {
        let first = device_identity(99, 1, 0);
        let again = device_identity(99, 1, 0);
        assert_eq!(first.key.public(), again.key.public());
        assert_eq!(first.cert, again.cert);
        assert_eq!(first.cert.verify(1_800_000_000_000), Ok(first.id()));

        let headset = device_identity(99, 1, 1);
        assert_ne!(headset.key.public(), first.key.public());
        assert_eq!(headset.id(), first.id());

        let stranger = device_identity(99, 2, 0);
        assert_ne!(stranger.id(), first.id());
    }
}
