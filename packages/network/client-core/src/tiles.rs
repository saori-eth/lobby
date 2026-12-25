//! Previews of far districts over plain HTTP, by tiles ([`SkylineTile`]), from the nodes that hold them and that
//! the client holds no session with. See the crate docs under *Previews from afar*.
//!
//! The client works out which tiles to ask which nodes for, when, and how often; the caller does the asking
//! ([`ClientOutput::FetchSkyline`]) and hands back what came ([`Client::skyline_fetched`],
//! [`Client::skyline_fetch_failed`]). What a node said of a tile is kept here, by node and tile, and counts beside
//! what nodes send in a session, by the same rule ([`NodeToClient::Skyline`]).

use std::collections::{BTreeMap, BTreeSet};

use mv_proto::{BlockBounds, CELL_SIZE_M, District, Facade, FacadeDelta, NodeId, SkylineTile, districts_near};

use crate::{Client, ClientOutput, plausible};

#[cfg(doc)]
use mv_proto::NodeToClient;

type Corner = [i32; 2];

/// How often a tile in the radius of the previews is asked for again, in milliseconds: about this, give or
/// take an eighth, the same for each node and tile every time, so that the asking spreads out.
pub const TILE_REFRESH_MS: u64 = 60_000;
/// How often a tile is asked for again in which the node said there is nothing, in milliseconds, give or take
/// an eighth as with [`TILE_REFRESH_MS`]: most of the ground is empty, and a block placed there shows from afar
/// this much later at most.
pub const TILE_EMPTY_REFRESH_MS: u64 = 180_000;
/// How long after a failed fetch of a tile it is asked for again, in milliseconds. It doubles with each failure
/// in a row, up to [`TILE_RETRY_MAX_MS`].
pub const TILE_RETRY_MS: u64 = 5_000;
/// The longest wait after failures. See [`TILE_RETRY_MS`].
pub const TILE_RETRY_MAX_MS: u64 = 60_000;
/// The most tiles asked for at once.
pub const TILE_FETCHES: usize = 4;
/// How long a fetch may take before the client takes it for failed, in milliseconds.
pub const TILE_FETCH_TIMEOUT_MS: u64 = 30_000;
/// How long the previews of a node's tile are kept after the client began to keep a session with the node, in
/// milliseconds: by then the session has sent the previews near the avatar.
pub const TILE_HANDOVER_MS: u64 = 10_000;
/// How often the client works out again which tiles it wants, if nothing else made it do so sooner.
const PLAN_MS: u64 = 5_000;

/// What the client keeps of one node's tile.
struct Entry {
    /// The tag of what it holds, to ask with.
    etag: Option<String>,
    /// When to ask again.
    due_ms: u64,
    /// Failures in a row.
    failures: u32,
    /// Whether the tile is in the radius of the previews and the node is to be asked: outside it, by less than
    /// a tile, what it said is kept but not asked for again.
    wanted: bool,
    /// Since when the client keeps a session with the node, if it does.
    covered_ms: Option<u64>,
    /// The previews the node said the tile holds, by corner.
    facades: BTreeMap<Corner, Facade>,
}

/// The tiles a client asks nodes for.
#[derive(Default)]
pub(crate) struct State {
    entries: BTreeMap<(NodeId, SkylineTile), Entry>,
    /// The fetches asked of the caller and not answered yet, with when each was asked.
    flying: BTreeMap<(NodeId, SkylineTile), u64>,
    /// The district the avatar stood in when the tiles were last worked out, and when that was.
    planned: Option<(District, u64)>,
    /// Something changed that may change which tiles are wanted.
    dirty: bool,
}

impl State {
    /// The previews a node said a tile holds, with whose they are.
    pub(crate) fn facades(&self) -> impl Iterator<Item = (NodeId, &Facade)> {
        self.entries.iter().flat_map(|((node, _), entry)| entry.facades.values().map(move |facade| (*node, facade)))
    }

    /// The preview `node` said is at `corner`, by tile.
    pub(crate) fn facade(&self, node: NodeId, corner: Corner) -> Option<&Facade> {
        let tile = SkylineTile::of(District::of(corner[0], corner[1]));
        self.entries.get(&(node, tile))?.facades.get(&corner)
    }

    /// The previews `node` said are in `district`.
    pub(crate) fn facades_in(&self, node: NodeId, district: District) -> impl Iterator<Item = &Facade> {
        let entry = self.entries.get(&(node, SkylineTile::of(district)));
        entry.into_iter().flat_map(|entry| entry.facades.values()).filter(move |f| f.bounds.district() == district)
    }

    /// The nodes the client holds previews of by tiles.
    pub(crate) fn nodes(&self) -> impl Iterator<Item = NodeId> + '_ {
        self.entries.keys().map(|(node, _)| *node)
    }

    /// Something that may change which tiles are wanted has changed: the next tick works them out again.
    pub(crate) fn touch(&mut self) {
        self.dirty = true;
    }

    /// The district the avatar now stands in: a new one makes the tiles be worked out again.
    pub(crate) fn moved(&mut self, district: District) {
        if self.planned.is_none_or(|(at, _)| at != district) {
            self.dirty = true;
        }
    }

    /// When the client next has something to do about tiles.
    pub(crate) fn deadline_ms(&self) -> Option<u64> {
        let dirty = self.dirty.then_some(0);
        let plan = self.planned.map(|(_, at)| at.saturating_add(PLAN_MS));
        let flying = self.flying.values().map(|at| at.saturating_add(TILE_FETCH_TIMEOUT_MS)).min();
        let room = self.flying.len() < TILE_FETCHES;
        let due = (self.entries.iter())
            .filter(|(key, entry)| room && entry.wanted && entry.covered_ms.is_none() && !self.flying.contains_key(key))
            .map(|(_, entry)| entry.due_ms)
            .min();
        let handover = self.entries.values().filter_map(|entry| Some(entry.covered_ms? + TILE_HANDOVER_MS)).min();
        [dirty, plan, flying, due, handover].into_iter().flatten().min()
    }
}

/// How long after a fetch of `tile` from `node` the next is due: [`TILE_REFRESH_MS`], or
/// [`TILE_EMPTY_REFRESH_MS`] for an `empty` tile, give or take an eighth.
pub(crate) fn refresh_ms(node: NodeId, tile: SkylineTile, empty: bool) -> u64 {
    let id = &node.0.0;
    let mut mixed = u64::from_le_bytes([id[0], id[1], id[2], id[3], id[4], id[5], id[6], id[7]]);
    mixed ^= (tile.x as u32 as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    mixed ^= (tile.z as u32 as u64).wrapping_mul(0xc2b2_ae3d_27d4_eb4f);
    mixed = (mixed ^ (mixed >> 31)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    let every = if empty { TILE_EMPTY_REFRESH_MS } else { TILE_REFRESH_MS };
    let spread = every / 4;
    every - spread / 2 + (mixed >> 33) % spread
}

/// How long after the `failures`th failure in a row the next fetch is due.
pub(crate) fn retry_ms(failures: u32) -> u64 {
    TILE_RETRY_MS.saturating_mul(1 << failures.saturating_sub(1).min(16)).min(TILE_RETRY_MAX_MS)
}

impl Client {
    /// The caller fetched `tile` from `node`, as [`ClientOutput::FetchSkyline`] asked: the answer's status, its
    /// `ETag` header and its body. A `200` with a body that is no tile ([`FacadeDelta::tile`]), and any status
    /// but `200` and `304`, count as a failure, as with [`Client::skyline_fetch_failed`]. An answer that was not
    /// asked for, or whose tile the client no longer wants, is ignored. A tile that holds previews is asked for
    /// again after about [`TILE_REFRESH_MS`], an empty one after about [`TILE_EMPTY_REFRESH_MS`].
    ///
    /// Of what the node says the tile holds, only previews of whole boxes in the tile count, in the shape
    /// [`NodeToClient::Skyline`] sends them, and they count by the same rule: a node's previews count where it is
    /// the first node of the district, or the second and the first says nothing in the way.
    pub fn skyline_fetched(
        &mut self,
        node: NodeId,
        tile: SkylineTile,
        status: u16,
        etag: Option<String>,
        body: &[u8],
        now_ms: u64,
    ) {
        self.ran(now_ms);
        if self.tiles.flying.remove(&(node, tile)).is_none() {
            return;
        }
        let Some(entry) = self.tiles.entries.get_mut(&(node, tile)) else { return };
        let records = match status {
            200 => match FacadeDelta::tile(body) {
                Some(records) => Some(records),
                None => return self.skyline_failed(node, tile, now_ms),
            },
            304 if entry.etag.is_some() => None,
            _ => return self.skyline_failed(node, tile, now_ms),
        };
        if entry.failures > 0 {
            // The second nodes of its districts need no longer be asked.
            self.tiles.dirty = true;
        }
        entry.failures = 0;
        entry.etag = etag.or(entry.etag.take());
        let Some(records) = records else {
            entry.due_ms = now_ms.saturating_add(refresh_ms(node, tile, entry.facades.is_empty()));
            return;
        };
        let mut facades: BTreeMap<Corner, Facade> = BTreeMap::new();
        for record in records {
            match record {
                FacadeDelta::Set(facade) => {
                    let fits = plausible(&facade.bounds)
                        && tile.contains(facade.bounds.district())
                        && !facade.parts.is_empty()
                        && facade.parts.len() <= Facade::FAR_BYTES
                        && Facade::valid_parts(&facade.parts);
                    if fits {
                        facades.insert(facade.bounds.min, facade);
                    }
                }
                FacadeDelta::Extend(corner, tail) => {
                    let Some(facade) = facades.get_mut(&corner) else { continue };
                    if facade.parts.len() == Facade::FAR_BYTES
                        && !tail.is_empty()
                        && tail.len() <= Facade::MAX_BYTES - Facade::FAR_BYTES
                        && Facade::valid_parts(&tail)
                    {
                        facade.parts.extend(tail);
                    }
                }
                FacadeDelta::Detail(..)
                | FacadeDelta::Drawing(..)
                | FacadeDelta::Remove(_)
                | FacadeDelta::Arrival(_) => {}
            }
        }
        entry.due_ms = now_ms.saturating_add(refresh_ms(node, tile, facades.is_empty()));
        let old = std::mem::replace(&mut entry.facades, facades);
        let changed: Vec<BlockBounds> = old.values().chain(entry.facades.values()).map(|f| f.bounds).collect();
        self.reconcile_previews(changed);
    }

    /// The caller could not fetch `tile` from `node`: the node could not be reached, did not answer in time or
    /// answered with an error. The client asks again after [`TILE_RETRY_MS`], twice that after the next failure in
    /// a row, and so on up to [`TILE_RETRY_MAX_MS`], and keeps what the node said of the tile before. Until the
    /// node answers again, the tile is also asked of the second node of each district it is the first of.
    pub fn skyline_fetch_failed(&mut self, node: NodeId, tile: SkylineTile, now_ms: u64) {
        self.ran(now_ms);
        if self.tiles.flying.remove(&(node, tile)).is_some() {
            self.skyline_failed(node, tile, now_ms);
        }
    }

    fn skyline_failed(&mut self, node: NodeId, tile: SkylineTile, now_ms: u64) {
        let Some(entry) = self.tiles.entries.get_mut(&(node, tile)) else { return };
        entry.failures = entry.failures.saturating_add(1);
        if entry.failures == 1 {
            // The second nodes of its districts are to be asked.
            self.tiles.dirty = true;
        }
        entry.due_ms = now_ms.saturating_add(retry_ms(entry.failures));
    }

    /// When the client next has something to do about tiles: only in a world with areas and once it watches
    /// previews, or while it holds or asks for any.
    pub(crate) fn tiles_due_ms(&self) -> Option<u64> {
        let active = self.skyline.is_some() && !self.world.is_plain();
        let busy = !self.tiles.entries.is_empty() || !self.tiles.flying.is_empty();
        (active || busy).then(|| self.tiles.deadline_ms()).flatten()
    }

    /// The tiles asked for and not answered yet, by node. See [`Client::skyline_fetched`].
    pub fn skyline_fetching(&self) -> Vec<(NodeId, SkylineTile)> {
        self.tiles.flying.keys().copied().collect()
    }

    /// Works out which tiles are wanted if that is due, gives up fetches that took too long, and asks for the
    /// tiles whose time has come.
    pub(crate) fn service_tiles(&mut self, now_ms: u64) {
        let late: Vec<_> = (self.tiles.flying.iter())
            .filter(|(_, at)| now_ms >= at.saturating_add(TILE_FETCH_TIMEOUT_MS))
            .map(|(key, _)| *key)
            .collect();
        for (node, tile) in late {
            self.tiles.flying.remove(&(node, tile));
            self.skyline_failed(node, tile, now_ms);
        }
        let plan_due = self.tiles.planned.is_none_or(|(_, at)| now_ms >= at.saturating_add(PLAN_MS));
        let handover =
            self.tiles.entries.values().any(|e| e.covered_ms.is_some_and(|at| now_ms >= at + TILE_HANDOVER_MS));
        if self.tiles.dirty || plan_due || handover {
            self.plan_tiles(now_ms);
        }
        let room = TILE_FETCHES.saturating_sub(self.tiles.flying.len());
        if room == 0 {
            return;
        }
        let at = self.ground_position().unwrap_or_default();
        let mut due: Vec<(u64, u32, NodeId, SkylineTile)> = (self.tiles.entries.iter())
            .filter(|(key, entry)| {
                entry.wanted
                    && entry.covered_ms.is_none()
                    && entry.due_ms <= now_ms
                    && !self.tiles.flying.contains_key(key)
            })
            .map(|((node, tile), entry)| (entry.due_ms, tile.distance(at) as u32, *node, *tile))
            .collect();
        due.sort_unstable();
        for (_, _, node, tile) in due.into_iter().take(room) {
            self.tiles.flying.insert((node, tile), now_ms);
            let etag = self.tiles.entries[&(node, tile)].etag.clone();
            self.outputs.push_back(ClientOutput::FetchSkyline { node, tile, etag });
        }
    }

    /// Works out which nodes' tiles are wanted: for every district within the radius of the previews whose first
    /// node the client keeps no session with, that node, and its second as well while the first's last fetch of
    /// the tile failed. Tiles that were wanted and are no longer are kept until they are a tile further away than
    /// the radius, and those of a node the client keeps a session with for [`TILE_HANDOVER_MS`]; those of a second
    /// node whose first answers again are forgotten at once.
    fn plan_tiles(&mut self, now_ms: u64) {
        let position = self.ground_position();
        self.tiles.dirty = false;
        self.tiles.planned = position.map(|[x, z]| (District::of(x.floor() as i32, z.floor() as i32), now_ms));
        let (Some(radius), Some(at), false) = (self.skyline, position, self.world.is_plain()) else {
            // In a world with no areas the client keeps a session with every node.
            return self.drop_tiles(|_, _| true);
        };
        let radius_m = f32::from(radius) * CELL_SIZE_M as f32;
        let mut covered = self.wanted_nodes();
        covered.extend(self.nodes.values().map(|node| node.id));
        let mut wanted = BTreeSet::new();
        // The tiles in the radius by the nodes without a session that arbitrate a district of them.
        let mut in_radius = BTreeSet::new();
        for district in districts_near(at, radius_m) {
            let Some(both) = self.world.district_nodes(district) else { continue };
            let tile = SkylineTile::of(district);
            for node in [Some(both.first), both.second].into_iter().flatten() {
                if !covered.contains(&node) {
                    in_radius.insert((node, tile));
                }
            }
            // A session with the first sends its previews, which are believed over the second's.
            if covered.contains(&both.first) {
                continue;
            }
            wanted.insert((both.first, tile));
            let failing = self.tiles.entries.get(&(both.first, tile)).is_some_and(|entry| entry.failures > 0);
            if let Some(second) = both.second.filter(|second| failing && !covered.contains(second)) {
                wanted.insert((second, tile));
            }
        }
        for key in &wanted {
            let entry = self.tiles.entries.entry(*key).or_insert_with(|| Entry {
                etag: None,
                due_ms: now_ms,
                failures: 0,
                wanted: true,
                covered_ms: None,
                facades: BTreeMap::new(),
            });
            entry.wanted = true;
            entry.covered_ms = None;
        }
        let listed: BTreeSet<NodeId> = self.world.nodes().iter().copied().collect();
        for ((node, tile), entry) in &mut self.tiles.entries {
            if wanted.contains(&(*node, *tile)) {
                continue;
            }
            entry.wanted = false;
            entry.covered_ms = match covered.contains(node) {
                true => Some(entry.covered_ms.unwrap_or(now_ms)),
                false => None,
            };
        }
        let keep_m = radius_m + SkylineTile::SIZE_M as f32;
        self.drop_tiles(|(node, tile), entry| {
            !entry.wanted
                && (in_radius.contains(&(*node, *tile))
                    || tile.distance(at) > keep_m
                    || !listed.contains(node)
                    || entry.covered_ms.is_some_and(|since| now_ms >= since + TILE_HANDOVER_MS))
        });
    }

    /// Forgets the tiles `gone` picks, and what they held.
    fn drop_tiles(&mut self, gone: impl Fn(&(NodeId, SkylineTile), &Entry) -> bool) {
        let mut changed = Vec::new();
        self.tiles.entries.retain(|key, entry| {
            let drop = gone(key, entry);
            if drop {
                changed.extend(entry.facades.values().map(|facade| facade.bounds));
            }
            !drop
        });
        if !changed.is_empty() {
            self.reconcile_previews(changed);
        }
    }

    /// Forgets every tile, as when the client leaves the world.
    pub(crate) fn forget_tiles(&mut self) {
        self.tiles.flying.clear();
        self.tiles.planned = None;
        self.drop_tiles(|_, _| true);
        self.tiles.dirty = true;
    }
}
