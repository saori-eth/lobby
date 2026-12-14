//! The merger: a bubble's placed meshes as a few chunks, within the bubble's budget. See [`Bubble`].

use std::collections::BTreeMap;

use crate::{Limits, MAX_CHUNK_VERTICES, NORMAL_BYTES, PAINT_BYTES, POSITION_BYTES, Placed, VERTEX_BYTES, mesh_len};

/// The placed meshes of one bubble, which it merges into chunks for drawing.
///
/// Drawing one mesh for each entity costs a draw call each, and a bubble may hold 2,048 of them.
/// So the meshes are joined: a **chunk** is the meshes of some of the bubble's entities in one
/// buffer of the shape the crate's docs give, in the bubble's frame, with at most
/// [`Limits::chunk_vertices`] vertices so that its indices stay 16 bits.
///
/// # How to drive it
///
/// [`put`](Bubble::put) an entity's mesh when it has been placed (again, when it was built or
/// placed again), [`remove`](Bubble::remove) an entity that is gone or has no mesh any more, and
/// then call [`merge`](Bubble::merge), which says what changed: each chunk that is different now,
/// whole, and the entities that are over the bubble's budget. A chunk keeps its number for as
/// long as the bubble lives, so the caller draws chunk `n` in place of the chunk `n` it had.
///
/// # The budget
///
/// A bubble draws at most [`Limits::bubble_vertices`] vertices and [`Limits::bubble_triangles`]
/// triangles. Entities are taken in the order of their ids: an entity is drawn if its mesh fits
/// in what the drawn entities with lower ids leave of both caps, and is **over** otherwise. An
/// entity that is over takes nothing from the budget, so a small entity after it may still be
/// drawn. The verdict depends on the meshes alone and not on the order they arrived in.
///
/// The bubble lets go of the mesh of an entity that is over, since a host can declare thousands
/// of entities that share one large build and the copies would not fit in memory. If room
/// appears later (an entity with a lower id is removed or gets a smaller mesh), `merge` names the
/// entity under [`Merged::again`] and the caller places and puts it again.
#[derive(Debug)]
pub struct Bubble {
    limits: Limits,
    entities: BTreeMap<u32, Slot>,
    chunks: Vec<Members>,
}

/// What a [`Bubble`] knows of one chunk. Which entities are in it is in their [`Slot`]s.
#[derive(Debug, Default)]
struct Members {
    /// The vertices of its entities' meshes, added up.
    vertices: u32,
    /// Whether its entities changed since the chunk was last handed out.
    changed: bool,
}

/// What a [`Bubble`] holds of one entity.
#[derive(Debug)]
struct Slot {
    vertices: u32,
    triangles: u32,
    /// The mesh. `None` once the entity was found over the budget.
    mesh: Option<Placed>,
    /// The chunk the mesh is part of, if it is drawn.
    chunk: Option<usize>,
}

/// What one [`Bubble::merge`] changed.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct Merged {
    /// Every chunk that is different from what the last `merge` left, in the order of their
    /// numbers.
    pub chunks: Vec<Chunk>,
    /// Every entity that is over the bubble's budget now, in the order of their ids: all of
    /// them, not only the new ones.
    pub over: Vec<u32>,
    /// The entities among `over` that would fit now, but whose meshes the bubble let go of. The
    /// caller places and puts them again.
    pub again: Vec<u32>,
}

/// One chunk of a bubble's merged meshes, as it is now.
#[derive(Clone, PartialEq, Debug)]
pub struct Chunk {
    /// The chunk's number within its bubble, counted from 0.
    pub index: u32,
    /// How many vertices it has: at most [`Limits::chunk_vertices`].
    pub vertices: u32,
    /// How many triangles it has.
    pub triangles: u32,
    /// Its buffer, in the shape the crate's docs give and in the bubble's frame: the meshes of
    /// its entities in the order of their ids. `None`: the chunk is empty now.
    pub bytes: Option<Vec<u8>>,
}

impl Bubble {
    /// A bubble with no meshes, which keeps these limits. A chunk never has more than
    /// [`MAX_CHUNK_VERTICES`] vertices, whatever the limits say, since its indices are 16 bits.
    pub fn new(limits: Limits) -> Self {
        let limits = Limits { chunk_vertices: limits.chunk_vertices.min(MAX_CHUNK_VERTICES), ..limits };
        Self { limits, entities: BTreeMap::new(), chunks: Vec::new() }
    }

    /// Takes the placed mesh of the entity with this id, in place of the one it had. Nothing is
    /// merged until [`merge`](Bubble::merge).
    pub fn put(&mut self, id: u32, mesh: Placed) {
        self.remove(id);
        let slot = Slot { vertices: mesh.vertices(), triangles: mesh.triangles(), mesh: Some(mesh), chunk: None };
        self.entities.insert(id, slot);
    }

    /// Forgets the entity with this id. An id the bubble does not hold is no fault.
    pub fn remove(&mut self, id: u32) {
        if let Some(slot) = self.entities.remove(&id) {
            Self::leave(&mut self.chunks, &slot);
        }
    }

    /// Works out the budget and the chunks again and says what changed since the last call.
    pub fn merge(&mut self) -> Merged {
        let Self { limits, entities, chunks } = self;
        let mut merged = Merged::default();

        // The budget, in the order of the ids.
        let (mut vertices, mut triangles) = (0u64, 0u64);
        for (&id, slot) in entities.iter_mut() {
            let fits = slot.vertices <= limits.chunk_vertices
                && vertices + u64::from(slot.vertices) <= u64::from(limits.bubble_vertices)
                && triangles + u64::from(slot.triangles) <= u64::from(limits.bubble_triangles);
            if fits && slot.mesh.is_some() {
                vertices += u64::from(slot.vertices);
                triangles += u64::from(slot.triangles);
                continue;
            }
            Self::leave(chunks, slot);
            (slot.mesh, slot.chunk) = (None, None);
            merged.over.push(id);
            if fits {
                merged.again.push(id);
            }
        }

        // A drawn mesh that is in no chunk yet goes into the first with room. A mesh of no
        // vertices needs none.
        for slot in entities.values_mut() {
            if slot.mesh.is_none() || slot.chunk.is_some() || slot.vertices == 0 {
                continue;
            }
            let room = |members: &Members| members.vertices + slot.vertices <= limits.chunk_vertices;
            let index = chunks.iter().position(room).unwrap_or_else(|| {
                chunks.push(Members::default());
                chunks.len() - 1
            });
            chunks[index].vertices += slot.vertices;
            chunks[index].changed = true;
            slot.chunk = Some(index);
        }

        for (index, members) in chunks.iter_mut().enumerate() {
            if !std::mem::take(&mut members.changed) {
                continue;
            }
            let meshes: Vec<&Placed> = entities
                .values()
                .filter(|slot| slot.chunk == Some(index))
                .filter_map(|slot| slot.mesh.as_ref())
                .collect();
            merged.chunks.push(join(index as u32, &meshes));
        }
        merged
    }

    /// Takes a slot's mesh out of the count of the chunk it is in, if it is in one.
    fn leave(chunks: &mut [Members], slot: &Slot) {
        if let Some(members) = slot.chunk.and_then(|index| chunks.get_mut(index)) {
            members.vertices -= slot.vertices;
            members.changed = true;
        }
    }
}

/// The chunk with this number that these meshes make, in their order: each block of the buffer
/// is the meshes' blocks one after the other, and every index is moved up by the number of
/// vertices before its mesh.
fn join(index: u32, meshes: &[&Placed]) -> Chunk {
    if meshes.is_empty() {
        return Chunk { index, vertices: 0, triangles: 0, bytes: None };
    }
    let vertices: u32 = meshes.iter().map(|mesh| mesh.vertices()).sum();
    let triangles: u32 = meshes.iter().map(|mesh| mesh.triangles()).sum();
    let mut bytes = Vec::with_capacity(mesh_len(vertices as usize, triangles as usize));
    let mut start = 0;
    for block in [POSITION_BYTES, NORMAL_BYTES, PAINT_BYTES] {
        for mesh in meshes {
            let count = mesh.vertices() as usize;
            bytes.extend_from_slice(&mesh.bytes()[start * count..(start + block) * count]);
        }
        start += block;
    }
    // A chunk has at most `MAX_CHUNK_VERTICES` vertices, so every moved index still fits.
    let mut before = 0u16;
    for mesh in meshes {
        let indices = &mesh.bytes()[VERTEX_BYTES * mesh.vertices() as usize..];
        for index in indices.as_chunks::<2>().0 {
            let moved = u16::from_le_bytes(*index) + before;
            bytes.extend_from_slice(&moved.to_le_bytes());
        }
        before += mesh.vertices() as u16;
    }
    Chunk { index, vertices, triangles, bytes: Some(bytes) }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::place;
    use crate::testing::{Dice, entity, indices, mesh, positions, raw, vertex};

    /// A mesh of this many vertices, all at `height` above the middle of the floor of a box
    /// every test's entity has, and this many triangles, each between its first vertices.
    fn placed(vertices: usize, triangles: usize, height: f32) -> Placed {
        let corners: Vec<_> = (0..vertices).map(|at| vertex([(at % 100) as f32 / 100.0, height, 0.0])).collect();
        let last = vertices.saturating_sub(1) as u16;
        let faces = vec![[0, last, last / 2]; triangles];
        let thing = entity([30.0, 0.0, 30.0], [60.0, 60.0, 60.0]);
        place(raw(vertices, triangles, &mesh(&corners, &faces)), &thing, &Limits::host()).expect("it is inside the box")
    }

    fn limits(bubble_vertices: u32, bubble_triangles: u32, chunk_vertices: u32) -> Limits {
        Limits { bubble_vertices, bubble_triangles, chunk_vertices, ..Limits::host() }
    }

    /// The heights of a chunk's vertices: which meshes it holds, in which order.
    fn heights(chunk: &Chunk) -> Vec<f32> {
        let bytes = chunk.bytes.as_ref().expect("the chunk is not empty");
        positions(chunk.vertices, bytes).iter().map(|at| at[1]).collect()
    }

    #[test]
    fn the_meshes_of_a_small_bubble_are_one_chunk_in_the_order_of_their_ids() {
        let mut bubble = Bubble::new(Limits::host());
        bubble.put(7, placed(3, 1, 7.0));
        bubble.put(2, placed(4, 2, 2.0));
        let merged = bubble.merge();
        assert_eq!((merged.over.as_slice(), merged.again.as_slice()), (&[][..], &[][..]));
        let [chunk] = merged.chunks.as_slice() else { panic!("{merged:?}") };
        assert_eq!((chunk.index, chunk.vertices, chunk.triangles), (0, 7, 3));
        let bytes = chunk.bytes.as_ref().unwrap();
        assert_eq!(bytes.len(), mesh_len(7, 3));
        assert_eq!(heights(chunk), [2.0, 2.0, 2.0, 2.0, 7.0, 7.0, 7.0]);
        // Each block is the two meshes' blocks, one after the other.
        let (two, seven) = (placed(4, 2, 2.0), placed(3, 1, 7.0));
        assert_eq!(bytes[..12 * 7], [&two.bytes()[..12 * 4], &seven.bytes()[..12 * 3]].concat());
        assert_eq!(bytes[12 * 7..16 * 7], [&two.bytes()[12 * 4..16 * 4], &seven.bytes()[12 * 3..16 * 3]].concat());
        assert_eq!(bytes[16 * 7..20 * 7], [&two.bytes()[16 * 4..20 * 4], &seven.bytes()[16 * 3..20 * 3]].concat());
        // The second mesh's indices are moved up by the four vertices before it.
        assert_eq!(indices(7, bytes), [0, 3, 1, 0, 3, 1, 4, 6, 5]);
    }

    #[test]
    fn a_merge_after_which_nothing_changed_hands_out_nothing() {
        let mut bubble = Bubble::new(Limits::host());
        assert_eq!(bubble.merge(), Merged::default());
        bubble.put(1, placed(3, 1, 1.0));
        assert_eq!(bubble.merge().chunks.len(), 1);
        assert_eq!(bubble.merge(), Merged::default());
        bubble.remove(9);
        assert_eq!(bubble.merge(), Merged::default());
    }

    #[test]
    fn a_chunk_holds_no_more_vertices_than_its_cap_and_the_next_mesh_starts_another() {
        let mut bubble = Bubble::new(limits(100, 100, 10));
        for id in 1..=5 {
            bubble.put(id, placed(4, 1, id as f32));
        }
        let merged = bubble.merge();
        let sizes: Vec<_> = merged.chunks.iter().map(|chunk| (chunk.index, chunk.vertices, chunk.triangles)).collect();
        assert_eq!(sizes, [(0, 8, 2), (1, 8, 2), (2, 4, 1)]);
        assert_eq!(heights(&merged.chunks[1])[..5], [3.0, 3.0, 3.0, 3.0, 4.0]);
        // A later mesh goes into the first chunk with room for it.
        bubble.put(6, placed(2, 0, 6.0));
        bubble.put(7, placed(6, 0, 7.0));
        let merged = bubble.merge();
        let sizes: Vec<_> = merged.chunks.iter().map(|chunk| (chunk.index, chunk.vertices)).collect();
        assert_eq!(sizes, [(0, 10), (2, 10)]);
        // No limits make a chunk larger than 16-bit indices reach.
        let mut bubble = Bubble::new(limits(u32::MAX, u32::MAX, u32::MAX));
        bubble.put(1, placed(40_000, 1, 1.0));
        bubble.put(2, placed(40_000, 1, 2.0));
        let merged = bubble.merge();
        assert_eq!(merged.chunks.iter().map(|chunk| chunk.vertices).collect::<Vec<_>>(), [40_000, 40_000]);
    }

    #[test]
    fn two_full_meshes_share_no_chunk_and_their_indices_are_not_moved() {
        let mut bubble = Bubble::new(Limits::host());
        bubble.put(1, placed(65_535, 1, 1.0));
        bubble.put(2, placed(65_535, 1, 2.0));
        let merged = bubble.merge();
        assert!(merged.over.is_empty());
        for chunk in &merged.chunks {
            assert_eq!(chunk.vertices, 65_535);
            assert_eq!(indices(65_535, chunk.bytes.as_ref().unwrap()), [0, 65_534, 32_767]);
        }
        // Together they are just under the bubble's cap, and nothing more than two vertices fits.
        bubble.put(3, placed(3, 0, 3.0));
        bubble.put(4, placed(2, 0, 4.0));
        let merged = bubble.merge();
        assert_eq!(merged.over, [3]);
        assert_eq!(merged.chunks.iter().map(|chunk| (chunk.index, chunk.vertices)).collect::<Vec<_>>(), [(2, 2)]);
    }

    #[test]
    fn only_the_chunks_whose_entities_changed_are_handed_out_again() {
        let mut bubble = Bubble::new(limits(100, 100, 10));
        for id in 1..=5 {
            bubble.put(id, placed(4, 1, id as f32));
        }
        bubble.merge();
        // Entity 3 is in chunk 1 with entity 4.
        bubble.remove(3);
        let merged = bubble.merge();
        let [chunk] = merged.chunks.as_slice() else { panic!("{merged:?}") };
        assert_eq!((chunk.index, heights(chunk)), (1, vec![4.0; 4]));
        // A new mesh for entity 5, alone in chunk 2. It is smaller now, and chunk 1 has room.
        bubble.put(5, placed(3, 1, 55.0));
        let merged = bubble.merge();
        let [one, two] = merged.chunks.as_slice() else { panic!("{merged:?}") };
        assert_eq!((one.index, heights(one)), (1, vec![4.0, 4.0, 4.0, 4.0, 55.0, 55.0, 55.0]));
        // The chunk it left is empty, and is said to be, once.
        assert_eq!(*two, Chunk { index: 2, vertices: 0, triangles: 0, bytes: None });
        assert_eq!(bubble.merge(), Merged::default());
        // The empty chunk's number is used again.
        bubble.put(9, placed(9, 0, 9.0));
        let merged = bubble.merge();
        assert_eq!(merged.chunks.iter().map(|chunk| (chunk.index, chunk.vertices)).collect::<Vec<_>>(), [(2, 9)]);
    }

    #[test]
    fn entities_over_the_bubbles_caps_are_named_whatever_order_their_meshes_arrived_in() {
        for order in [[1, 2, 3], [3, 2, 1], [2, 3, 1], [3, 1, 2]] {
            let mut bubble = Bubble::new(limits(10, 100, 10));
            let mut drawn = BTreeMap::new();
            let mut over = Vec::new();
            for id in order {
                bubble.put(id, placed(4, 1, id as f32));
                let merged = bubble.merge();
                over = merged.over;
                drawn.extend(merged.chunks.into_iter().map(|chunk| (chunk.index, chunk)));
            }
            // The two lowest ids are drawn, and the third has no room.
            assert_eq!(over, [3], "{order:?}");
            assert_eq!(drawn.len(), 1, "{order:?}");
            assert_eq!(heights(&drawn[&0]), [1.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 2.0], "{order:?}");
        }
    }

    #[test]
    fn triangles_count_against_the_bubble_as_vertices_do() {
        let mut bubble = Bubble::new(limits(100, 5, 100));
        bubble.put(1, placed(3, 3, 1.0));
        bubble.put(2, placed(3, 3, 2.0));
        bubble.put(3, placed(3, 2, 3.0));
        let merged = bubble.merge();
        assert_eq!(merged.over, [2]);
        assert_eq!((merged.chunks[0].vertices, merged.chunks[0].triangles), (6, 5));
    }

    #[test]
    fn an_entity_over_the_caps_takes_nothing_from_them_and_is_named_every_time() {
        let mut bubble = Bubble::new(limits(10, 100, 10));
        bubble.put(1, placed(6, 0, 1.0));
        bubble.put(2, placed(6, 0, 2.0));
        bubble.put(3, placed(4, 0, 3.0));
        let merged = bubble.merge();
        // Entity 2 does not fit after 1. Entity 3 does, since 2 took nothing.
        assert_eq!((merged.over.as_slice(), merged.again.as_slice()), (&[2][..], &[][..]));
        assert_eq!(heights(&merged.chunks[0]), [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 3.0, 3.0, 3.0, 3.0]);
        let merged = bubble.merge();
        assert_eq!((merged.over.as_slice(), merged.chunks.len()), (&[2][..], 0));
    }

    #[test]
    fn an_entity_that_was_over_is_asked_for_again_when_room_appears() {
        let mut bubble = Bubble::new(limits(10, 100, 10));
        bubble.put(1, placed(6, 0, 1.0));
        bubble.put(2, placed(6, 0, 2.0));
        assert_eq!(bubble.merge().over, [2]);
        // Entity 1 goes. Entity 2 would fit, but its mesh was let go of.
        bubble.remove(1);
        let merged = bubble.merge();
        assert_eq!((merged.over.as_slice(), merged.again.as_slice()), (&[2][..], &[2][..]));
        assert_eq!(merged.chunks, [Chunk { index: 0, vertices: 0, triangles: 0, bytes: None }]);
        bubble.put(2, placed(6, 0, 2.0));
        let merged = bubble.merge();
        assert_eq!((merged.over.as_slice(), merged.again.as_slice()), (&[][..], &[][..]));
        assert_eq!(heights(&merged.chunks[0]), [2.0; 6]);
        // An entity that is over and removed is forgotten.
        bubble.put(3, placed(6, 0, 3.0));
        assert_eq!(bubble.merge().over, [3]);
        bubble.remove(3);
        assert_eq!(bubble.merge(), Merged::default());
    }

    #[test]
    fn a_drawn_entity_gives_way_to_one_with_a_lower_id() {
        let mut bubble = Bubble::new(limits(10, 100, 10));
        bubble.put(5, placed(6, 0, 5.0));
        assert_eq!(heights(&bubble.merge().chunks[0]), [5.0; 6]);
        bubble.put(4, placed(6, 0, 4.0));
        let merged = bubble.merge();
        assert_eq!(merged.over, [5]);
        assert_eq!(heights(&merged.chunks[0]), [4.0; 6]);
    }

    #[test]
    fn a_mesh_of_nothing_is_drawn_as_nothing_and_takes_no_chunk() {
        let mut bubble = Bubble::new(limits(10, 100, 10));
        bubble.put(1, placed(0, 0, 1.0));
        assert_eq!(bubble.merge(), Merged::default());
    }

    #[test]
    fn whatever_is_put_and_removed_the_chunks_keep_the_caps_and_hold_the_drawn_meshes() {
        let mut dice = Dice(0x2545_F491_4F6C_DD1D);
        let caps = limits(60, 40, 25);
        let mut bubble = Bubble::new(caps);
        // What the bubble was given, and what a page that follows `merge` would be drawing.
        let mut given: BTreeMap<u32, (u32, u32)> = BTreeMap::new();
        let mut drawn: BTreeMap<u32, Chunk> = BTreeMap::new();
        for _ in 0..4_000 {
            let id = dice.below(24) as u32;
            if dice.below(3) == 0 {
                bubble.remove(id);
                given.remove(&id);
            } else {
                let (vertices, triangles) = (dice.below(30) as usize, dice.below(8) as usize);
                let triangles = if vertices == 0 { 0 } else { triangles };
                bubble.put(id, placed(vertices, triangles, id as f32));
                given.insert(id, (vertices as u32, triangles as u32));
            }
            if dice.below(3) == 0 {
                continue;
            }
            let merged = bubble.merge();
            for chunk in merged.chunks {
                match chunk.bytes {
                    Some(_) => drawn.insert(chunk.index, chunk),
                    None => drawn.remove(&chunk.index),
                };
            }
            // Over is over for good until it is put again, so the bubble forgets the mesh.
            assert!(merged.again.iter().all(|id| merged.over.contains(id)));
            for id in &merged.over {
                assert!(given.contains_key(id));
            }
            let (mut vertices, mut triangles, mut ids) = (0, 0, Vec::new());
            for chunk in drawn.values() {
                let bytes = chunk.bytes.as_ref().unwrap();
                assert!(chunk.vertices > 0 && chunk.vertices <= caps.chunk_vertices);
                assert_eq!(bytes.len(), mesh_len(chunk.vertices as usize, chunk.triangles as usize));
                assert!(indices(chunk.vertices, bytes).iter().all(|index| u32::from(*index) < chunk.vertices));
                vertices += chunk.vertices;
                triangles += chunk.triangles;
                // Each mesh's vertices are at the height of its id, and ids ascend within a chunk.
                let mut within: Vec<u32> = heights(chunk).iter().map(|height| *height as u32).collect();
                assert!(within.is_sorted());
                within.dedup();
                ids.extend(within);
            }
            assert!(vertices <= caps.bubble_vertices && triangles <= caps.bubble_triangles);
            // What is drawn is every entity that was given a mesh with vertices and is not over.
            ids.sort_unstable();
            let expected: Vec<u32> = given
                .iter()
                .filter(|(id, (vertices, _))| *vertices > 0 && !merged.over.contains(id))
                .map(|(id, _)| *id)
                .collect();
            assert_eq!(ids, expected);
            let (expected_vertices, expected_triangles) = given
                .iter()
                .filter(|(id, _)| !merged.over.contains(id))
                .fold((0, 0), |sum, (_, (vertices, triangles))| (sum.0 + vertices, sum.1 + triangles));
            assert_eq!((vertices, triangles), (expected_vertices, expected_triangles));
        }
    }
}
