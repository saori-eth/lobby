//! The lists of blocks a node gives out over HTTP, and the indexes that name them: the rules are in `lists.rs` of
//! [`mv_proto`].
//!
//! A tile's list is made when an index is asked for after something changed in it, for all tiles that changed at once and
//! [`LIST_EVERY_MS`] after the last time at the soonest. So however many ask and however much changes, that is all the
//! work, and at most [`LIST_KEPT_MS`] / [`LIST_EVERY_MS`] lists of a tile are kept beside the one there is now. An index
//! is put together for whoever asks.
//!
//! What is sent of either counts with the drawings (`ExteriorConfig::traffic`).

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use mv_proto::{
    BlobRef, BlockList, FacadeDelta, LIST_EVERY_MS, LIST_KEPT_MS, ListIndex, ListRegion, ListedBlock, Look, SkylineTile,
};

use super::Node;
use super::avatars::AvatarFile;
use super::skyline::Record;

struct Held {
    bytes: Arc<[u8]>,
    /// When it goes, once no tile has it any more.
    until_ms: Option<u64>,
}

#[derive(Default)]
pub(super) struct Lists {
    /// The list of each tile with a block in it, as it was made last.
    tiles: BTreeMap<SkylineTile, BlobRef>,
    /// The lists by their names, those of before too.
    held: BTreeMap<[u8; 32], Held>,
    /// When lists may be made again.
    next_ms: u64,
}

impl Lists {
    /// Makes the lists of these tiles.
    fn make(&mut self, now: u64, tiles: impl Iterator<Item = (SkylineTile, Vec<ListedBlock>)>) {
        self.next_ms = now.saturating_add(LIST_EVERY_MS);
        for (tile, blocks) in tiles {
            let bytes = BlockList::encode(tile, blocks);
            let Some(list) = BlobRef::of(&bytes) else {
                self.tiles.remove(&tile);
                continue;
            };
            self.tiles.insert(tile, list);
            self.held.entry(list.hash).or_insert_with(|| Held { bytes: bytes.into(), until_ms: None });
        }
        let named: BTreeSet<[u8; 32]> = self.tiles.values().map(|list| list.hash).collect();
        for (hash, held) in &mut self.held {
            held.until_ms = match named.contains(hash) {
                true => None,
                false => held.until_ms.or(Some(now.saturating_add(LIST_KEPT_MS))),
            };
        }
    }

    fn forget(&mut self, now: u64) {
        self.held.retain(|_, held| held.until_ms.is_none_or(|at| at > now));
    }

    fn index(&self, region: ListRegion, now: u64) -> ListIndex {
        // The tiles are in order of their x, and then of their z.
        let columns = (0..ListRegion::TILES as u8).filter_map(|x| Some((region.tile(x, 0)?, region.tile(x, 15)?)));
        let lists = columns.flat_map(|(first, last)| self.tiles.range(first..=last));
        ListIndex { made_ms: now, lists: lists.map(|(tile, list)| (*tile, *list)).collect() }
    }

    /// The list with this name.
    pub(super) fn get(&self, hash: &[u8; 32]) -> Option<&Arc<[u8]>> {
        self.held.get(hash).map(|held| &held.bytes)
    }
}

impl Record {
    /// The block as a list has it.
    fn listed(&self) -> Option<ListedBlock> {
        let [FacadeDelta::Set(facade)] = &mut FacadeDelta::batch(&self.prefix)?[..] else { return None };
        let look = match &self.drawing {
            Some(drawing) => Look::Drawing(drawing.hash, drawing.bytes.len() as u32),
            None => Look::Solids(std::mem::take(&mut facade.parts)),
        };
        Some(ListedBlock { bounds: facade.bounds, look })
    }
}

impl Node {
    /// What the node answers `GET /blocks/<x>/<z>.bin` with, which is about `region`: the index of the lists there are
    /// now. `head` is for a `HEAD`, which is sent no body and costs nothing. There is always an index: it is never
    /// [`AvatarFile::Missing`].
    pub fn block_index(&mut self, region: ListRegion, head: bool, now_ms: u64) -> AvatarFile {
        let now = self.advance(now_ms);
        self.make_lists(now);
        let bytes: Arc<[u8]> = self.lists.index(region, now).encode().into();
        if !head && !self.skyline.pay(bytes.len(), self.config.exteriors.traffic, now) {
            return AvatarFile::Spent;
        }
        AvatarFile::Found(bytes)
    }

    fn make_lists(&mut self, now: u64) {
        self.lists.forget(now);
        if self.skyline.unlisted.is_empty() || now < self.lists.next_ms {
            return;
        }
        let tiles = std::mem::take(&mut self.skyline.unlisted);
        let blocks = |tile| (tile, self.skyline.records(tile).filter_map(Record::listed).collect());
        self.lists.make(now, tiles.into_iter().map(blocks));
    }
}
