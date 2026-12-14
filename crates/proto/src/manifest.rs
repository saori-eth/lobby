//! The manifest: what a host declares is in its bubble. See [`Manifest`].

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::{BUBBLE_MAX_HEIGHT_M, BUBBLE_MAX_SIDE_M, BlobRef, Vec3};

/// The largest encoded [`Manifest`], in bytes. A visitor refuses a
/// [`PeerReliable::Scene`](crate::PeerReliable::Scene) that names a longer one without fetching
/// it. A manifest is fetched whole before anything in it can be used, and again whenever
/// anything in it changes, so it stays small.
pub const MAX_MANIFEST_LEN: usize = 128 * 1024;
/// The most blobs a [`Manifest`] lists.
pub const MAX_MANIFEST_BLOBS: usize = 2048;
/// The most blueprints a [`Manifest`] holds.
pub const MAX_MANIFEST_BLUEPRINTS: usize = 256;
/// The most entities a [`Manifest`] holds. A list of this many fits [`MAX_MANIFEST_LEN`] as long
/// as the entities carry few parameters.
pub const MAX_MANIFEST_ENTITIES: usize = 2048;
/// The most blobs a [`Blueprint`] names besides the one that draws it.
pub const MAX_BLUEPRINT_ASSETS: usize = 16;
/// The most bytes of parameters an [`Entity`] carries.
pub const MAX_ENTITY_PARAMS_LEN: usize = 256;
/// How far the squared length of an [`Entity::rotation`] may be from 1. A receiver brings the
/// rotation to unit length before it uses it, which a quaternion far from it, or of no length
/// at all, does not allow.
pub const ROTATION_TOLERANCE: f32 = 0.01;

/// What a host declares is in its bubble: the blobs its content is made of, the blueprints that
/// say how a kind of thing is drawn, and the entities, which are the things themselves and
/// where they stand.
///
/// A manifest is itself a blob: its encoding, of at most [`MAX_MANIFEST_LEN`] bytes, named by
/// its hash like any other (see [`BlobRef`]). It never changes. A host that reloads its bubble
/// makes a new manifest with a new name and points its visitors at it with
/// [`PeerReliable::Scene`](crate::PeerReliable::Scene). What did not change keeps its name in
/// the new manifest, so a visitor fetches only what it does not hold.
///
/// A manifest holds what the bubble declares and nothing that changes while the bubble runs. It
/// holds no file names either: how a host lays out its files is its own affair.
///
/// # Encoding
///
/// A manifest is encoded with postcard like every message, by [`Manifest::encode`]: the three
/// lists in the order of the fields, each a count and then its items, with whole numbers as
/// varints and each `f32` as its four IEEE 754 bytes, least significant first.
///
/// One manifest has one encoding, and [`Manifest::decode`] accepts no other: a varint written
/// longer than it needs to be is refused. So the same lists give the same bytes and the same
/// name on every machine, and a peer that holds a manifest can work out its name again. The
/// order of each list is part of the manifest, and so is every bit of every number: `0.0` and
/// `-0.0` are different bytes. A host that wants the same folder to give the same name on every
/// machine therefore builds its lists in an order that depends on the folder alone, and takes
/// its numbers from the folder as they are written there: arithmetic that rounds differently on
/// another machine gives another manifest.
///
/// Here is a manifest to check another implementation against, which the tests of this crate
/// hold too. It lists one blob, whose name is 32 bytes of `11` and whose length is 300. It has
/// one blueprint, whose `render` is 0 and whose one asset is 0. It has one entity, with id 300,
/// blueprint 0, position `[1.0, 0.0, 2.5]`, rotation `[0.0, 0.0, 0.0, 1.0]`, scale `2.0`, size
/// `[1.0, 1.0, 1.0]` and the two bytes `aa bb` for parameters. Its encoding is these 90 bytes,
/// in hex:
///
/// ```text
/// 01 1111111111111111111111111111111111111111111111111111111111111111 ac02
/// 01 00 01 00
/// 01 ac02 00
///    0000803f 00000000 00002040
///    00000000 00000000 00000000 0000803f
///    00000040
///    0000803f 0000803f 0000803f
///    02 aabb
/// ```
///
/// and its name is `442dbf5e8e214de20b9f8a26c2e5ce9c87c92b9575ef7c73e13da59fcbb2c2ca`.
///
/// # What a valid manifest is
///
/// [`Manifest::validate`] checks every rule given here and on [`Blueprint`] and [`Entity`]. A
/// host checks before it publishes ([`Manifest::encode`] does) and every receiver checks before
/// it uses anything ([`Manifest::decode`] does). A manifest that fails is refused whole: a
/// receiver uses no part of it and fetches none of its blobs.
///
/// * It lists at most [`MAX_MANIFEST_BLOBS`] blobs, [`MAX_MANIFEST_BLUEPRINTS`] blueprints and
///   [`MAX_MANIFEST_ENTITIES`] entities. Not every list can be at its limit at once: the
///   encoding has its own limit.
/// * Every blob has a length a blob can have ([`BlobRef::len_allowed`]), and no name is listed
///   twice. So the lengths add up to what a visitor is asked to hold ([`Manifest::blobs_len`]),
///   and no name comes with two lengths.
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
pub struct Manifest {
    /// Every blob the content is made of, in the order the host suggests fetching them.
    /// Blueprints name blobs by their place in this list, counted from 0.
    pub blobs: Vec<BlobRef>,
    /// The kinds of thing in the bubble. Entities name blueprints by their place in this list,
    /// counted from 0.
    pub blueprints: Vec<Blueprint>,
    /// The things in the bubble, in ascending order of [`Entity::id`].
    pub entities: Vec<Entity>,
}

/// A kind of thing: the code that draws it, and what that code may read.
///
/// The code is a blob that the visitor's client runs to draw each entity of this blueprint. What
/// that code is, and what it is given, is the client's contract with content and not part of
/// this protocol, which only carries the bytes.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Blueprint {
    /// The blob that draws it, as its place in [`Manifest::blobs`]. It is a place the list has.
    pub render: u16,
    /// More blobs its code may read, each as its place in [`Manifest::blobs`]: at most
    /// [`MAX_BLUEPRINT_ASSETS`] of them, each a place the list has. A visitor has an entity's
    /// blueprint complete when it holds `render` and all of these.
    pub assets: Vec<u16>,
}

/// One thing in a bubble: which blueprint draws it and where it stands.
///
/// # The bubble's frame
///
/// An entity is placed in the frame of its bubble, in metres. The origin is the corner of the
/// bubble's box with the lowest x and z, on the ground, and the axes are the world's. So a point
/// `[x, y, z]` of this frame is at `[min[0] + x, y, min[1] + z]` in the world, where `min` is
/// [`BubbleBounds::min`](crate::BubbleBounds::min) of the bubble. A host that moves its bubble
/// therefore needs no new manifest.
///
/// # The entity's box
///
/// An entity declares the box it is drawn in: a visitor shows the box while it does not hold the
/// entity's blueprint yet, and draws nothing of the entity outside it. The box is upright and
/// stands on `position`, as a bubble's box stands on the ground: it runs half of `size[0]` to
/// either side of `position` along x, half of `size[2]` to either side along z, and `size[1]` up
/// from it ([`Entity::bounds`]). It does not turn with `rotation` or grow with `scale`: it is
/// the room the entity claims, whichever way the thing in it is turned.
///
/// The box lies inside the largest box a bubble can have, which is
/// [`BUBBLE_MAX_SIDE_M`] along x and z and [`BUBBLE_MAX_HEIGHT_M`] high. A manifest cannot know
/// its bubble's own box, since the host may change its claim without a new manifest. A visitor
/// draws nothing outside the bubble's box as its node describes it, so an entity that reaches
/// out of a smaller bubble is cut off there.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Entity {
    /// The entity's name within its bubble. It is higher than the id of the entity before it in
    /// [`Manifest::entities`], so no two entities share one. A host gives a thing the same id in
    /// every manifest it makes, so that a visitor knows a thing that was changed from one that
    /// was replaced.
    pub id: u32,
    /// The blueprint that draws it, as its place in [`Manifest::blueprints`]. It is a place the
    /// list has.
    pub blueprint: u16,
    /// Where it stands, in the bubble's frame. Every coordinate is a finite number.
    pub position: Vec3,
    /// How it is turned: a quaternion `[x, y, z, w]` with the axes of
    /// [`Transform`](crate::Transform). Every part is a finite number, and its squared length is
    /// within [`ROTATION_TOLERANCE`] of 1.
    pub rotation: [f32; 4],
    /// How much larger it is drawn than its blueprint makes it. It is a finite number greater
    /// than 0.
    pub scale: f32,
    /// The lengths of the sides of its box along x, y and z, in metres. Each is a finite number
    /// greater than 0.
    pub size: Vec3,
    /// Bytes for the blueprint's code, which the protocol does not read: at most
    /// [`MAX_ENTITY_PARAMS_LEN`] of them.
    #[serde(with = "crate::serde_bytes_vec")]
    pub params: Vec<u8>,
}

impl Entity {
    /// The entity's box as its lowest and its highest corner, in the bubble's frame.
    pub fn bounds(&self) -> [Vec3; 2] {
        let [min, max] = self.bounds_exact();
        [min.map(|value| value as f32), max.map(|value| value as f32)]
    }

    /// The box worked out in `f64`, in which halving a side and adding it to a position lose
    /// nothing that could carry a box across the edge it is checked against.
    fn bounds_exact(&self) -> [[f64; 3]; 2] {
        let position = self.position.map(f64::from);
        let size = self.size.map(f64::from);
        [
            [position[0] - size[0] / 2.0, position[1], position[2] - size[2] / 2.0],
            [position[0] + size[0] / 2.0, position[1] + size[1], position[2] + size[2] / 2.0],
        ]
    }
}

/// Why a [`Manifest`] is refused. Where an item is named, it is by its place in its list,
/// counted from 0.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ManifestError {
    /// The encoding is longer than [`MAX_MANIFEST_LEN`].
    #[error("the manifest is {len} bytes, over the limit of {limit}")]
    TooLong {
        /// The encoding's length.
        len: usize,
        /// The limit.
        limit: usize,
    },
    /// The bytes are not an encoding of a manifest, or bytes were left over.
    #[error("the bytes are not a manifest")]
    Malformed,
    /// The bytes decode to a valid manifest but are not the encoding [`Manifest::encode`] gives
    /// it.
    #[error("the manifest is not encoded the one way a manifest is")]
    NotCanonical,
    /// There are more than [`MAX_MANIFEST_BLOBS`] blobs.
    #[error("a manifest lists at most {MAX_MANIFEST_BLOBS} blobs")]
    TooManyBlobs,
    /// There are more than [`MAX_MANIFEST_BLUEPRINTS`] blueprints.
    #[error("a manifest holds at most {MAX_MANIFEST_BLUEPRINTS} blueprints")]
    TooManyBlueprints,
    /// There are more than [`MAX_MANIFEST_ENTITIES`] entities.
    #[error("a manifest holds at most {MAX_MANIFEST_ENTITIES} entities")]
    TooManyEntities,
    /// A blob's length is 0 or more than [`MAX_BLOB_LEN`](crate::MAX_BLOB_LEN).
    #[error("blob {blob} has a length no blob can have")]
    BlobLen {
        /// The blob.
        blob: usize,
    },
    /// A blob has the name of a blob listed before it.
    #[error("blob {blob} is listed twice")]
    DuplicateBlob {
        /// The later of the two.
        blob: usize,
    },
    /// A blueprint names more than [`MAX_BLUEPRINT_ASSETS`] assets.
    #[error("blueprint {blueprint} names more than {MAX_BLUEPRINT_ASSETS} assets")]
    TooManyAssets {
        /// The blueprint.
        blueprint: usize,
    },
    /// A blueprint's `render` or one of its `assets` is not a place in the list of blobs.
    #[error("blueprint {blueprint} names a blob the manifest does not list")]
    NoSuchBlob {
        /// The blueprint.
        blueprint: usize,
    },
    /// An entity's id is not higher than the id of the entity before it.
    #[error("entity {entity} has an id that is not higher than the one before it")]
    IdNotAscending {
        /// The entity.
        entity: usize,
    },
    /// An entity's `blueprint` is not a place in the list of blueprints.
    #[error("entity {entity} names a blueprint the manifest does not hold")]
    NoSuchBlueprint {
        /// The entity.
        entity: usize,
    },
    /// An entity carries more than [`MAX_ENTITY_PARAMS_LEN`] bytes of parameters.
    #[error("entity {entity} carries more than {MAX_ENTITY_PARAMS_LEN} bytes of parameters")]
    ParamsTooLong {
        /// The entity.
        entity: usize,
    },
    /// One of an entity's numbers is infinite or not a number.
    #[error("entity {entity} has a number that is not finite")]
    NotFinite {
        /// The entity.
        entity: usize,
    },
    /// An entity's rotation is not of unit length, within [`ROTATION_TOLERANCE`].
    #[error("entity {entity} has a rotation that is not of unit length")]
    RotationNotUnit {
        /// The entity.
        entity: usize,
    },
    /// An entity's scale is not greater than 0.
    #[error("entity {entity} has a scale that is not greater than 0")]
    ScaleNotPositive {
        /// The entity.
        entity: usize,
    },
    /// A side of an entity's box is not greater than 0.
    #[error("entity {entity} has a box with a side that is not greater than 0")]
    SizeNotPositive {
        /// The entity.
        entity: usize,
    },
    /// An entity's box reaches out of the largest box a bubble can have.
    #[error(
        "entity {entity} has a box that reaches out of the largest bubble, \
         {BUBBLE_MAX_SIDE_M} by {BUBBLE_MAX_HEIGHT_M} by {BUBBLE_MAX_SIDE_M} m"
    )]
    OutsideBubble {
        /// The entity.
        entity: usize,
    },
}

impl Manifest {
    /// Checks every rule on [`Manifest`], [`Blueprint`] and [`Entity`] but the length of the
    /// encoding, and gives the first that is broken: the counts, then the blobs, the blueprints
    /// and the entities in the order they are listed, and for each entity the rules in the order
    /// of the variants of [`ManifestError`].
    pub fn validate(&self) -> Result<(), ManifestError> {
        if self.blobs.len() > MAX_MANIFEST_BLOBS {
            return Err(ManifestError::TooManyBlobs);
        }
        if self.blueprints.len() > MAX_MANIFEST_BLUEPRINTS {
            return Err(ManifestError::TooManyBlueprints);
        }
        if self.entities.len() > MAX_MANIFEST_ENTITIES {
            return Err(ManifestError::TooManyEntities);
        }

        let mut names = BTreeSet::new();
        for (blob, reference) in self.blobs.iter().enumerate() {
            if !reference.len_allowed() {
                return Err(ManifestError::BlobLen { blob });
            }
            if !names.insert(reference.hash) {
                return Err(ManifestError::DuplicateBlob { blob });
            }
        }

        let listed = |place: &u16| usize::from(*place) < self.blobs.len();
        for (blueprint, kind) in self.blueprints.iter().enumerate() {
            if kind.assets.len() > MAX_BLUEPRINT_ASSETS {
                return Err(ManifestError::TooManyAssets { blueprint });
            }
            if !listed(&kind.render) || !kind.assets.iter().all(listed) {
                return Err(ManifestError::NoSuchBlob { blueprint });
            }
        }

        let mut last_id = None;
        for (entity, thing) in self.entities.iter().enumerate() {
            if last_id.is_some_and(|last| thing.id <= last) {
                return Err(ManifestError::IdNotAscending { entity });
            }
            last_id = Some(thing.id);
            if usize::from(thing.blueprint) >= self.blueprints.len() {
                return Err(ManifestError::NoSuchBlueprint { entity });
            }
            if thing.params.len() > MAX_ENTITY_PARAMS_LEN {
                return Err(ManifestError::ParamsTooLong { entity });
            }
            let mut numbers = thing.position.iter().chain(&thing.rotation).chain(&thing.size);
            if !(numbers.all(|number| number.is_finite()) && thing.scale.is_finite()) {
                return Err(ManifestError::NotFinite { entity });
            }
            // In `f64` the square of an `f32` is exact, and the sum is the same on every machine.
            let length: f64 = thing.rotation.iter().map(|part| f64::from(*part) * f64::from(*part)).sum();
            if (length - 1.0).abs() > f64::from(ROTATION_TOLERANCE) {
                return Err(ManifestError::RotationNotUnit { entity });
            }
            if thing.scale <= 0.0 {
                return Err(ManifestError::ScaleNotPositive { entity });
            }
            if thing.size.iter().any(|side| *side <= 0.0) {
                return Err(ManifestError::SizeNotPositive { entity });
            }
            let [min, max] = thing.bounds_exact();
            let most = [f64::from(BUBBLE_MAX_SIDE_M), f64::from(BUBBLE_MAX_HEIGHT_M), f64::from(BUBBLE_MAX_SIDE_M)];
            if (0..3).any(|axis| min[axis] < 0.0 || max[axis] > most[axis]) {
                return Err(ManifestError::OutsideBubble { entity });
            }
        }
        Ok(())
    }

    /// The manifest's encoding: the bytes of the blob it is. It refuses a manifest that is not
    /// valid, and one whose encoding is longer than [`MAX_MANIFEST_LEN`], so a host never
    /// publishes what its visitors would refuse.
    pub fn encode(&self) -> Result<Vec<u8>, ManifestError> {
        self.validate()?;
        let bytes = postcard::to_allocvec(self).expect("a manifest always encodes");
        if bytes.len() > MAX_MANIFEST_LEN {
            return Err(ManifestError::TooLong { len: bytes.len(), limit: MAX_MANIFEST_LEN });
        }
        Ok(bytes)
    }

    /// The manifest that the bytes of a blob are. It refuses bytes that are too long, that are
    /// not an encoding or are followed by more, that are a manifest which is not valid, and
    /// that are not the one encoding of their manifest, in that order.
    pub fn decode(bytes: &[u8]) -> Result<Self, ManifestError> {
        if bytes.len() > MAX_MANIFEST_LEN {
            return Err(ManifestError::TooLong { len: bytes.len(), limit: MAX_MANIFEST_LEN });
        }
        let manifest = match postcard::take_from_bytes::<Self>(bytes) {
            Ok((manifest, [])) => manifest,
            _ => return Err(ManifestError::Malformed),
        };
        manifest.validate()?;
        if postcard::to_allocvec(&manifest).expect("a manifest always encodes") != bytes {
            return Err(ManifestError::NotCanonical);
        }
        Ok(manifest)
    }

    /// The lengths of all the blobs the manifest lists, added up: what a visitor that takes the
    /// whole bubble ends up holding, besides the manifest itself. A visitor compares it with
    /// what it is willing to hold for one bubble before it fetches any of them.
    pub fn blobs_len(&self) -> u64 {
        self.blobs.iter().map(|blob| u64::from(blob.len)).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MAX_BLOB_LEN;

    fn blob(name: u16, len: u32) -> BlobRef {
        let mut hash = [0u8; 32];
        hash[..2].copy_from_slice(&name.to_le_bytes());
        BlobRef { hash, len }
    }

    fn entity(id: u32) -> Entity {
        Entity {
            id,
            blueprint: 0,
            position: [30.0, 0.0, 30.0],
            rotation: [0.0, 0.0, 0.0, 1.0],
            scale: 1.0,
            size: [2.0, 3.0, 2.0],
            params: Vec::new(),
        }
    }

    /// A small valid manifest: two blobs, one blueprint that names both, two entities.
    fn manifest() -> Manifest {
        Manifest {
            blobs: vec![blob(1, 5000), blob(2, 70_000)],
            blueprints: vec![Blueprint { render: 0, assets: vec![1] }],
            entities: vec![entity(1), Entity { params: vec![1, 2, 3], ..entity(7) }],
        }
    }

    /// `manifest()` with its first entity changed.
    fn with_entity(change: impl FnOnce(&mut Entity)) -> Manifest {
        let mut manifest = manifest();
        change(&mut manifest.entities[0]);
        manifest
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn a_manifest_survives_encoding_and_the_same_manifest_gives_the_same_bytes() {
        let bytes = manifest().encode().unwrap();
        assert_eq!(Manifest::decode(&bytes), Ok(manifest()));
        // Built again from nothing, and decoded and encoded again: the same bytes each time.
        assert_eq!(manifest().encode().unwrap(), bytes);
        assert_eq!(Manifest::decode(&bytes).unwrap().encode().unwrap(), bytes);
        // The empty manifest is a manifest.
        assert_eq!(Manifest::default().encode().unwrap(), [0, 0, 0]);
        assert_eq!(Manifest::decode(&[0, 0, 0]), Ok(Manifest::default()));
        assert_eq!(manifest().blobs_len(), 75_000);
    }

    #[test]
    fn a_fixed_manifest_has_fixed_bytes_and_a_fixed_name() {
        let manifest = Manifest {
            blobs: vec![BlobRef { hash: [0x11; 32], len: 300 }],
            blueprints: vec![Blueprint { render: 0, assets: vec![0] }],
            entities: vec![Entity {
                id: 300,
                blueprint: 0,
                position: [1.0, 0.0, 2.5],
                rotation: [0.0, 0.0, 0.0, 1.0],
                scale: 2.0,
                size: [1.0, 1.0, 1.0],
                params: vec![0xaa, 0xbb],
            }],
        };
        let bytes = manifest.encode().unwrap();
        let expected = [
            // One blob: its name, then its length of 300 as a varint.
            "01",
            "1111111111111111111111111111111111111111111111111111111111111111",
            "ac02",
            // One blueprint: render 0, one asset, 0.
            "01",
            "00",
            "0100",
            // One entity: id 300, blueprint 0, then eleven numbers of four bytes each.
            "01",
            "ac02",
            "00",
            "0000803f",
            "00000000",
            "00002040",
            "00000000",
            "00000000",
            "00000000",
            "0000803f",
            "00000040",
            "0000803f",
            "0000803f",
            "0000803f",
            // Two bytes of parameters.
            "02",
            "aabb",
        ]
        .concat();
        assert_eq!(hex(&bytes), expected);
        let name = BlobRef::of(&bytes).unwrap();
        assert_eq!(name.len, 90);
        assert_eq!(hex(&name.hash), FIXED_MANIFEST_NAME);
    }

    const FIXED_MANIFEST_NAME: &str = "442dbf5e8e214de20b9f8a26c2e5ce9c87c92b9575ef7c73e13da59fcbb2c2ca";

    #[test]
    fn decoding_refuses_bytes_that_are_not_the_one_encoding_of_their_manifest() {
        // No blobs, written as a varint of two bytes where one does.
        assert_eq!(Manifest::decode(&[0x80, 0x00, 0, 0]), Err(ManifestError::NotCanonical));
        // The same inside a valid manifest: the first entity's id.
        let bytes = manifest().encode().unwrap();
        let ids_at = bytes.len() - 2 * 47 - 3;
        assert_eq!(bytes[ids_at - 1..=ids_at], [2, 1], "two entities, and the id of the first");
        let mut longer = bytes.clone();
        longer.splice(ids_at..=ids_at, [0x81, 0x00]);
        assert_eq!(Manifest::decode(&longer), Err(ManifestError::NotCanonical));

        let mut trailing = bytes.clone();
        trailing.push(0);
        assert_eq!(Manifest::decode(&trailing), Err(ManifestError::Malformed));
        assert_eq!(Manifest::decode(&bytes[..bytes.len() - 1]), Err(ManifestError::Malformed));
        assert_eq!(Manifest::decode(&[]), Err(ManifestError::Malformed));
        assert_eq!(Manifest::decode(&[0xff; 64]), Err(ManifestError::Malformed));
    }

    #[test]
    fn every_bit_of_a_number_is_part_of_the_manifest() {
        let plain = manifest().encode().unwrap();
        let negative_zero = with_entity(|e| e.position[1] = -0.0);
        // The two compare equal as numbers, and are two manifests with two names all the same.
        assert_eq!(negative_zero, manifest());
        let bytes = negative_zero.encode().unwrap();
        assert_ne!(bytes, plain);
        assert_eq!(Manifest::decode(&bytes).unwrap().encode().unwrap(), bytes);
        assert!(Manifest::decode(&bytes).unwrap().entities[0].position[1].is_sign_negative());
    }

    /// What both `encode` and `decode` say of a manifest: every receiver refuses what a host
    /// cannot publish, for the same reason.
    fn refused(manifest: &Manifest) -> ManifestError {
        let error = manifest.validate().unwrap_err();
        assert_eq!(manifest.encode(), Err(error));
        let bytes = postcard::to_allocvec(manifest).unwrap();
        if bytes.len() <= MAX_MANIFEST_LEN {
            assert_eq!(Manifest::decode(&bytes), Err(error));
        }
        error
    }

    #[test]
    fn each_list_has_its_limit() {
        let blobs = (0..MAX_MANIFEST_BLOBS as u16).map(|name| blob(name, MAX_BLOB_LEN)).collect();
        let mut most = Manifest { blobs, ..Manifest::default() };
        assert_eq!(Manifest::decode(&most.encode().unwrap()), Ok(most.clone()));
        assert_eq!(most.blobs_len(), 2048 * 16 * 1024 * 1024);
        most.blobs.push(blob(MAX_MANIFEST_BLOBS as u16, 1));
        assert_eq!(refused(&most), ManifestError::TooManyBlobs);

        let blueprints = vec![Blueprint { render: 0, assets: vec![0; MAX_BLUEPRINT_ASSETS] }; MAX_MANIFEST_BLUEPRINTS];
        let mut most = Manifest { blobs: vec![blob(0, 1)], blueprints, ..Manifest::default() };
        assert_eq!(Manifest::decode(&most.encode().unwrap()), Ok(most.clone()));
        most.blueprints.push(Blueprint { render: 0, assets: vec![] });
        assert_eq!(refused(&most), ManifestError::TooManyBlueprints);

        // The most entities, with the longest ids there are, fit the limit on the encoding.
        let mut most = manifest();
        let first_id = u32::MAX - MAX_MANIFEST_ENTITIES as u32;
        most.entities = (0..MAX_MANIFEST_ENTITIES as u32).map(|n| entity(first_id + n)).collect();
        let bytes = most.encode().unwrap();
        assert!(bytes.len() > 100 * 1024 && bytes.len() <= MAX_MANIFEST_LEN, "{} bytes", bytes.len());
        assert_eq!(Manifest::decode(&bytes), Ok(most.clone()));
        most.entities.push(entity(u32::MAX));
        assert_eq!(refused(&most), ManifestError::TooManyEntities);
    }

    #[test]
    fn a_manifest_over_the_limit_on_its_encoding_is_refused_by_host_and_visitor() {
        // Far fewer entities than the limit, each with all the parameters it may carry.
        let mut long = manifest();
        long.entities = (0..500).map(|id| Entity { params: vec![0; MAX_ENTITY_PARAMS_LEN], ..entity(id) }).collect();
        assert_eq!(long.validate(), Ok(()));
        let bytes = postcard::to_allocvec(&long).unwrap();
        let error = ManifestError::TooLong { len: bytes.len(), limit: MAX_MANIFEST_LEN };
        assert!(bytes.len() > MAX_MANIFEST_LEN);
        assert_eq!(long.encode(), Err(error));
        assert_eq!(Manifest::decode(&bytes), Err(error));

        // Entities are taken away until it fits, and one is put back with as many parameters as
        // make it end exactly at the limit. That one is taken, and one byte more is not.
        while postcard::to_allocvec(&long).unwrap().len() > MAX_MANIFEST_LEN {
            long.entities.pop();
        }
        long.entities.push(entity(500));
        let fits = (0..MAX_ENTITY_PARAMS_LEN).find(|len| {
            long.entities.last_mut().unwrap().params = vec![0; *len];
            postcard::to_allocvec(&long).unwrap().len() == MAX_MANIFEST_LEN
        });
        assert!(fits.is_some());
        let bytes = long.encode().unwrap();
        assert_eq!(bytes.len(), MAX_MANIFEST_LEN);
        assert_eq!(Manifest::decode(&bytes), Ok(long.clone()));
        let short = long.entities.iter_mut().find(|thing| thing.params.len() < MAX_ENTITY_PARAMS_LEN).unwrap();
        short.params.push(0);
        let error = ManifestError::TooLong { len: MAX_MANIFEST_LEN + 1, limit: MAX_MANIFEST_LEN };
        assert_eq!(long.encode(), Err(error));
        assert_eq!(Manifest::decode(&postcard::to_allocvec(&long).unwrap()), Err(error));
    }

    #[test]
    fn every_blob_has_a_length_a_blob_can_have_and_is_listed_once() {
        let mut bad = manifest();
        bad.blobs[1].len = 0;
        assert_eq!(refused(&bad), ManifestError::BlobLen { blob: 1 });
        bad.blobs[1].len = MAX_BLOB_LEN + 1;
        assert_eq!(refused(&bad), ManifestError::BlobLen { blob: 1 });
        bad.blobs[1].len = MAX_BLOB_LEN;
        assert_eq!(bad.validate(), Ok(()));

        // The same name twice, whether or not with the same length.
        let mut bad = manifest();
        bad.blobs.push(bad.blobs[0]);
        assert_eq!(refused(&bad), ManifestError::DuplicateBlob { blob: 2 });
        bad.blobs[2].len += 1;
        assert_eq!(refused(&bad), ManifestError::DuplicateBlob { blob: 2 });
    }

    #[test]
    fn a_blueprint_names_only_blobs_the_manifest_lists_and_at_most_sixteen_assets() {
        let mut bad = manifest();
        bad.blueprints[0].render = 2;
        assert_eq!(refused(&bad), ManifestError::NoSuchBlob { blueprint: 0 });
        let mut bad = manifest();
        bad.blueprints[0].assets = vec![1, 0, 2];
        assert_eq!(refused(&bad), ManifestError::NoSuchBlob { blueprint: 0 });
        let mut bad = manifest();
        bad.blueprints.push(Blueprint { render: u16::MAX, assets: vec![] });
        assert_eq!(refused(&bad), ManifestError::NoSuchBlob { blueprint: 1 });

        let mut full = manifest();
        full.blueprints[0].assets = vec![1; MAX_BLUEPRINT_ASSETS];
        assert_eq!(full.validate(), Ok(()));
        full.blueprints[0].assets.push(1);
        assert_eq!(refused(&full), ManifestError::TooManyAssets { blueprint: 0 });

        // With no blobs there is nothing a blueprint could name.
        let none = Manifest { blueprints: vec![Blueprint { render: 0, assets: vec![] }], ..Manifest::default() };
        assert_eq!(refused(&none), ManifestError::NoSuchBlob { blueprint: 0 });
    }

    #[test]
    fn entity_ids_rise_strictly_so_none_is_used_twice() {
        let mut bad = manifest();
        bad.entities[1].id = 1;
        assert_eq!(refused(&bad), ManifestError::IdNotAscending { entity: 1 });
        bad.entities[1].id = 0;
        assert_eq!(refused(&bad), ManifestError::IdNotAscending { entity: 1 });
        bad.entities[1].id = 2;
        assert_eq!(bad.validate(), Ok(()));
        // Any id will do for the first, and the highest for the last.
        bad.entities[0].id = 0;
        bad.entities[1].id = u32::MAX;
        assert_eq!(bad.validate(), Ok(()));
        bad.entities.push(entity(u32::MAX));
        assert_eq!(refused(&bad), ManifestError::IdNotAscending { entity: 2 });
    }

    #[test]
    fn an_entity_names_a_blueprint_the_manifest_holds_and_carries_at_most_256_bytes() {
        assert_eq!(refused(&with_entity(|e| e.blueprint = 1)), ManifestError::NoSuchBlueprint { entity: 0 });
        let mut none = manifest();
        none.blueprints.clear();
        assert_eq!(refused(&none), ManifestError::NoSuchBlueprint { entity: 0 });

        let full = with_entity(|e| e.params = vec![0xee; MAX_ENTITY_PARAMS_LEN]);
        assert_eq!(Manifest::decode(&full.encode().unwrap()), Ok(full));
        let over = with_entity(|e| e.params = vec![0xee; MAX_ENTITY_PARAMS_LEN + 1]);
        assert_eq!(refused(&over), ManifestError::ParamsTooLong { entity: 0 });
    }

    #[test]
    fn every_number_of_an_entity_is_finite() {
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let error = ManifestError::NotFinite { entity: 0 };
            for axis in 0..3 {
                assert_eq!(refused(&with_entity(|e| e.position[axis] = bad)), error);
                assert_eq!(refused(&with_entity(|e| e.size[axis] = bad)), error);
            }
            for part in 0..4 {
                assert_eq!(refused(&with_entity(|e| e.rotation[part] = bad)), error);
            }
            assert_eq!(refused(&with_entity(|e| e.scale = bad)), error);
        }
        // The second entity is named as the second.
        let mut bad = manifest();
        bad.entities[1].scale = f32::NAN;
        assert_eq!(refused(&bad), ManifestError::NotFinite { entity: 1 });
    }

    #[test]
    fn a_rotation_is_of_unit_length_a_scale_is_positive_and_a_box_has_three_sides() {
        let half = 0.5f32.sqrt();
        for rotation in [[0.0, 1.0, 0.0, 0.0], [0.0, half, 0.0, half], [-0.5, 0.5, -0.5, 0.5], [0.0, 0.0, 0.0, -1.0]] {
            assert_eq!(with_entity(|e| e.rotation = rotation).validate(), Ok(()), "{rotation:?}");
        }
        for rotation in [[0.0; 4], [0.0, 0.0, 0.0, 0.99], [0.0, 0.0, 0.0, 1.01], [1.0, 0.0, 0.0, 1.0], [1e-30; 4]] {
            let error = refused(&with_entity(|e| e.rotation = rotation));
            assert_eq!(error, ManifestError::RotationNotUnit { entity: 0 }, "{rotation:?}");
        }
        assert_eq!(with_entity(|e| e.rotation = [0.0, 0.0, 0.0, 0.996]).validate(), Ok(()));
        assert_eq!(with_entity(|e| e.rotation = [0.0, 0.0, 0.0, 1.004]).validate(), Ok(()));

        for scale in [0.0, -0.0, -1.0, -f32::MIN_POSITIVE] {
            assert_eq!(refused(&with_entity(|e| e.scale = scale)), ManifestError::ScaleNotPositive { entity: 0 });
        }
        assert_eq!(with_entity(|e| e.scale = f32::MIN_POSITIVE).validate(), Ok(()));
        assert_eq!(with_entity(|e| e.scale = 1000.0).validate(), Ok(()));

        for axis in 0..3 {
            for side in [0.0, -0.0, -1.0] {
                let error = refused(&with_entity(|e| e.size[axis] = side));
                assert_eq!(error, ManifestError::SizeNotPositive { entity: 0 });
            }
        }
    }

    #[test]
    fn an_entitys_box_stands_on_its_position_and_runs_half_its_size_to_either_side() {
        let thing = Entity { position: [10.0, 1.5, 20.0], size: [4.0, 3.0, 1.0], ..entity(1) };
        assert_eq!(thing.bounds(), [[8.0, 1.5, 19.5], [12.0, 4.5, 20.5]]);
        // It does not turn or grow with the entity.
        let turned = Entity { rotation: [0.0, 0.5f32.sqrt(), 0.0, 0.5f32.sqrt()], scale: 9.0, ..thing.clone() };
        assert_eq!(turned.bounds(), thing.bounds());
    }

    #[test]
    fn an_entitys_box_lies_inside_the_largest_box_a_bubble_can_have() {
        let placed = |position: Vec3, size: Vec3| with_entity(|e| (e.position, e.size) = (position, size));
        let outside = ManifestError::OutsideBubble { entity: 0 };
        assert_eq!((BUBBLE_MAX_SIDE_M, BUBBLE_MAX_HEIGHT_M), (60, 64));

        // The whole of the largest bubble, and boxes that touch each of its faces from inside.
        assert_eq!(placed([30.0, 0.0, 30.0], [60.0, 64.0, 60.0]).validate(), Ok(()));
        assert_eq!(placed([1.0, 0.0, 1.0], [2.0, 1.0, 2.0]).validate(), Ok(()));
        assert_eq!(placed([59.0, 63.0, 59.0], [2.0, 1.0, 2.0]).validate(), Ok(()));
        assert_eq!(placed([0.5, 0.0, 59.5], [1.0, 64.0, 1.0]).validate(), Ok(()));

        // A little over each face.
        assert_eq!(refused(&placed([0.99, 0.0, 1.0], [2.0, 1.0, 2.0])), outside);
        assert_eq!(refused(&placed([1.0, -0.01, 1.0], [2.0, 1.0, 2.0])), outside);
        assert_eq!(refused(&placed([1.0, 0.0, 0.99], [2.0, 1.0, 2.0])), outside);
        assert_eq!(refused(&placed([59.01, 0.0, 59.0], [2.0, 1.0, 2.0])), outside);
        assert_eq!(refused(&placed([59.0, 63.01, 59.0], [2.0, 1.0, 2.0])), outside);
        assert_eq!(refused(&placed([59.0, 0.0, 59.01], [2.0, 1.0, 2.0])), outside);
        // By the least a number can be over, and far out, and too large to fit anywhere.
        assert_eq!(refused(&placed([30.0, -f32::MIN_POSITIVE, 30.0], [1.0, 1.0, 1.0])), outside);
        assert_eq!(refused(&placed([30.0, 0.0, 30.0], [60.00001, 1.0, 1.0])), outside);
        assert_eq!(refused(&placed([-500.0, 0.0, 30.0], [1.0, 1.0, 1.0])), outside);
        assert_eq!(refused(&placed([30.0, 0.0, 30.0], [f32::MAX, f32::MAX, f32::MAX])), outside);
        assert_eq!(refused(&placed([f32::MAX, f32::MAX, f32::MAX], [1.0, 1.0, 1.0])), outside);

        // What `bounds` gives for a valid entity is never outside either.
        let edge = placed([59.999996, 0.0, 30.0], [0.0000076, 64.0, 60.0]);
        assert_eq!(edge.validate(), Ok(()));
        let [min, max] = edge.entities[0].bounds();
        assert!(min.iter().all(|value| *value >= 0.0) && max[0] <= 60.0 && max[1] <= 64.0 && max[2] <= 60.0);
    }

    #[test]
    fn the_first_broken_rule_is_the_one_reported() {
        // Counts come before anything in the lists, and blobs before blueprints before entities.
        let mut bad = manifest();
        bad.entities[0].scale = 0.0;
        bad.blueprints[0].render = 9;
        assert_eq!(refused(&bad), ManifestError::NoSuchBlob { blueprint: 0 });
        bad.blobs[0].len = 0;
        assert_eq!(refused(&bad), ManifestError::BlobLen { blob: 0 });
        bad.blueprints = vec![Blueprint { render: 0, assets: vec![] }; MAX_MANIFEST_BLUEPRINTS + 1];
        assert_eq!(refused(&bad), ManifestError::TooManyBlueprints);
        // An earlier entity's fault comes before a later one's.
        let mut bad = manifest();
        bad.entities[1].id = 0;
        bad.entities[0].size[0] = 0.0;
        assert_eq!(refused(&bad), ManifestError::SizeNotPositive { entity: 0 });
    }
}
