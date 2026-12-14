//! The build key: when two entities share one build.

use mv_proto::Vec3;

/// The version of the contract between a module and what surrounds it. It is part of every build
/// key, so a client that changes what a module is handed never reuses a mesh built before.
pub const CONTRACT_VERSION: u32 = 1;

/// The name of one build: 32 bytes. See [`build_key`].
pub type BuildKey = [u8; 32];

/// The size a module is handed for an entity: the sides of the entity's box divided by its scale.
/// What a module builds is drawn `scale` times larger, so a module that fills the size it is
/// handed fills its box at any scale.
///
/// The division is the one `f32` division, which every machine rounds the same way, so a host and
/// a visitor hand over the same bits and reach the same [`build_key`].
pub fn handed_size(size: Vec3, scale: f32) -> Vec3 {
    size.map(|side| side / scale)
}

/// The key of a build: the BLAKE3 hash of everything a module's `build` can depend on. Entities
/// with the same key share one build, a mesh is built again only when its key changes, and the
/// key seeds `entity.random`, so a build is the same on every machine.
///
/// `module` is the name of the blob that holds the module's source, `assets` the names of the
/// blueprint's other blobs in the manifest's order, `params` the entity's bytes and `size` what
/// [`handed_size`] gives.
///
/// The hash is taken over five fields, each as the count of its bytes (a `u32`) and then the
/// bytes, every number little endian:
///
/// 1. [`CONTRACT_VERSION`], a `u32`;
/// 2. `module`, 32 bytes;
/// 3. `assets`, 32 bytes each, one after the other;
/// 4. `params`;
/// 5. `size`, the bits of three `f32`.
///
/// To check another implementation against: a module named by 32 bytes of `11`, two assets named
/// by 32 bytes of `22` and of `33`, the params `7b7d` (`{}`) and the size `[2, 3, 0.5]` give
///
/// ```text
/// 6c04ed6ba13ac7fb8fed83768a6108d884b973d9fd0ae3439fd343d1339f11bb
/// ```
pub fn build_key(module: &[u8; 32], assets: &[[u8; 32]], params: &[u8], size: Vec3) -> BuildKey {
    let mut hasher = blake3::Hasher::new();
    let mut field = |bytes: &[u8]| {
        hasher.update(&(bytes.len() as u32).to_le_bytes());
        hasher.update(bytes);
    };
    field(&CONTRACT_VERSION.to_le_bytes());
    field(module);
    field(assets.as_flattened());
    field(params);
    field(&size.map(f32::to_le_bytes).concat());
    *hasher.finalize().as_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn the_key_in_the_docs_is_the_key() {
        let key = build_key(&[0x11; 32], &[[0x22; 32], [0x33; 32]], b"{}", [2.0, 3.0, 0.5]);
        assert_eq!(hex(&key), "6c04ed6ba13ac7fb8fed83768a6108d884b973d9fd0ae3439fd343d1339f11bb");
    }

    #[test]
    fn everything_a_build_can_depend_on_changes_the_key() {
        let key = |module: u8, assets: &[[u8; 32]], params: &[u8], size| build_key(&[module; 32], assets, params, size);
        let (a, b) = ([7; 32], [8; 32]);
        let base = key(1, &[a, b], b"p", [1.0, 2.0, 3.0]);
        assert_eq!(base, key(1, &[a, b], b"p", [1.0, 2.0, 3.0]));
        assert_ne!(base, key(2, &[a, b], b"p", [1.0, 2.0, 3.0]));
        assert_ne!(base, key(1, &[b, a], b"p", [1.0, 2.0, 3.0]));
        assert_ne!(base, key(1, &[a], b"p", [1.0, 2.0, 3.0]));
        assert_ne!(base, key(1, &[a, b], b"q", [1.0, 2.0, 3.0]));
        assert_ne!(base, key(1, &[a, b], b"", [1.0, 2.0, 3.0]));
        assert_ne!(base, key(1, &[a, b], b"p", [1.0, 2.0, 3.0000002]));
        assert_ne!(base, key(1, &[a, b], b"p", [2.0, 1.0, 3.0]));
    }

    #[test]
    fn bytes_that_move_from_one_field_to_the_next_change_the_key() {
        // The same bytes go into the hash in the same order: only the counts differ.
        let asset = [9; 32];
        assert_ne!(build_key(&[1; 32], &[asset], b"", [1.0; 3]), build_key(&[1; 32], &[], &asset, [1.0; 3]));
    }

    #[test]
    fn the_size_handed_over_is_the_box_divided_by_the_scale() {
        assert_eq!(handed_size([2.0, 3.0, 4.0], 2.0), [1.0, 1.5, 2.0]);
        assert_eq!(handed_size([2.0, 3.0, 4.0], 1.0), [2.0, 3.0, 4.0]);
        // A scale that is no power of two rounds, and the key takes the rounded bits.
        assert_eq!(handed_size([1.0, 1.0, 1.0], 3.0), [1.0 / 3.0; 3]);
    }
}
