//! Blocks far away: which there are, where they stand and what each looks like, from the lists nodes give out over HTTP
//! (`lists.rs` in [`mv_proto`]). See the crate docs under *Blocks far away*.
//!
//! The client asks nodes for the indexes of the regions around the avatar, and for each list an index names that it does
//! not have. The caller does the fetching ([`ClientOutput::FetchList`]) and hands back what came
//! ([`Client::list_fetched`]). What the lists say is then put together with what nodes say on their connections, which is
//! fresher, and the application is told of the outcome ([`ClientEvent::FarBlock`]).

use std::collections::{BTreeMap, BTreeSet};

use mv_proto::mv_identity::Bytes32;
use mv_proto::{
    BlobRef, BlockBounds, BlockList, Cell, District, EXTERIORS_VERSION, Facade, LIST_STALE_MS, ListIndex, ListRegion,
    ListedBlock, Look, MAX_LIST_INDEX_LEN, NodeId, SkylineTile, avatar_nodes, blob_path, districts_near,
};

use crate::avatars::{Place, Resting};
use crate::exteriors::is_exterior_len;
pub(crate) use crate::skyline::Corner;
use crate::tiles::{refresh_ms, retry_ms};
use crate::{Client, ClientEvent, ClientOutput, Node, TILE_FETCH_TIMEOUT_MS, TILE_RETRY_MS, plausible};

/// The farthest a client may ask for lists, in metres.
pub const LIST_RADIUS_MAX_M: u16 = 8192;
/// The most indexes and lists fetched at once.
pub const LIST_FETCHES: usize = 4;
/// How long a block that a node took back on its connection is left out although a list has it, in milliseconds: longer
/// than it takes until the list is fetched that does not.
pub const LIST_GONE_MS: u64 = 180_000;
/// How much farther than the radius a tile may be before its lists are forgotten, in metres.
const KEEP_M: f32 = 256.0;

type Hash = [u8; 32];
type Listing = (SkylineTile, NodeId);

/// What a node said last of the lists of a region.
struct Entry {
    due_ms: u64,
    /// Failures in a row.
    failures: u32,
    made_ms: u64,
    /// Whether it was the node's cache that said so.
    cached: bool,
    /// The tiles with their lists, in ascending order of the tiles. Nothing until it said anything.
    lists: Option<Vec<(SkylineTile, BlobRef)>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum What {
    Index(NodeId, ListRegion),
    List(SkylineTile, BlobRef),
}

struct Fetch {
    number: u32,
    what: What,
    place: Place,
    /// The places that failed before this one, and whether one of them was a node that has no such list.
    tried: Vec<Place>,
    denied: bool,
    since_ms: u64,
}

/// What counts now of a node's word on a tile.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
struct Shown {
    /// The list it named last, or the one before until that is here.
    list: Option<Hash>,
    /// Whether the node answers, and this is all it says.
    settled: bool,
}

/// A list that a node named, by what came of fetching it.
enum List {
    Here(Vec<ListedBlock>),
    /// No place gave it.
    Missed {
        failures: u32,
        again_ms: u64,
    },
}

#[derive(Default)]
pub(crate) struct State {
    /// How far the application wants to know the blocks. 0: not at all.
    radius_m: u16,
    entries: BTreeMap<(NodeId, ListRegion), Entry>,
    /// The lists that are kept up to date, by tile and by whose they are.
    wanted: BTreeSet<Listing>,
    /// Whether some of those are wanted only until a first node's list is here.
    seconds: bool,
    /// Of each of those what counts now.
    shown: BTreeMap<Listing, Shown>,
    lists: BTreeMap<(SkylineTile, Hash), List>,
    flying: Vec<Fetch>,
    /// How many fetches there were.
    fetches: u32,
    /// The places that failed to give an index. Lists are files like the drawings, and share the rests of those.
    resting: Resting,
    /// The blocks that a node took back, with until when they are left out.
    gone: BTreeMap<Corner, u64>,
    /// What the application was told of ([`ClientEvent::FarBlock`]).
    pub(crate) told: BTreeMap<Corner, (BlockBounds, Look)>,
    planned: Option<District>,
    /// Something changed that may change which lists are wanted.
    dirty: bool,
}

impl State {
    /// The world, or who is connected, has changed: the next tick works out again which lists are wanted.
    pub(crate) fn touch(&mut self) {
        self.dirty = true;
    }

    /// The district the avatar now stands in.
    pub(crate) fn moved(&mut self, district: District) {
        self.dirty |= self.planned != Some(district);
    }

    pub(crate) fn set_back(&mut self, back_ms: u64) {
        let sooner = |at_ms: &mut u64| *at_ms = at_ms.saturating_sub(back_ms);
        self.entries.values_mut().for_each(|entry| sooner(&mut entry.due_ms));
        for list in self.lists.values_mut() {
            if let List::Missed { again_ms, .. } = list {
                sooner(again_ms);
            }
        }
        self.flying.iter_mut().for_each(|fetch| sooner(&mut fetch.since_ms));
        self.gone.values_mut().for_each(sooner);
        self.resting.set_back(back_ms);
    }

    fn entry(&self, (tile, node): Listing) -> Option<&Entry> {
        self.entries.get(&(node, ListRegion::of(tile)))
    }

    /// The list of a tile that a node has now, by its last word.
    fn named(&self, listing: Listing) -> Option<BlobRef> {
        self.entry(listing)?.named(listing.0)
    }

    /// Whether a node answers, and all it says of a tile is here.
    fn settled(&self, listing: Listing) -> bool {
        self.shown.get(&listing).is_some_and(|shown| shown.settled)
    }

    fn is_asking(&self, node: NodeId, region: ListRegion) -> bool {
        self.flying.iter().any(|fetch| fetch.what == What::Index(node, region))
    }

    fn is_fetching(&self, tile: SkylineTile, hash: &Hash) -> bool {
        self.flying.iter().any(|fetch| matches!(&fetch.what, What::List(of, list) if *of == tile && list.hash == *hash))
    }

    /// The blocks of a list, if it is here.
    fn blocks(&self, tile: SkylineTile, hash: Hash) -> Option<&[ListedBlock]> {
        match self.lists.get(&(tile, hash))? {
            List::Here(blocks) => Some(blocks),
            List::Missed { .. } => None,
        }
    }

    /// The block at this corner in the list that counts of this node's.
    fn block(&self, listing: Listing, corner: Corner) -> Option<&ListedBlock> {
        let blocks = self.blocks(listing.0, self.shown.get(&listing)?.list?)?;
        blocks.binary_search_by_key(&corner, |block| block.bounds.min).ok().map(|at| &blocks[at])
    }

    fn corners(&self, (tile, _): Listing, shown: Shown) -> impl Iterator<Item = Corner> + '_ {
        let blocks = shown.list.and_then(|hash| self.blocks(tile, hash)).unwrap_or_default();
        blocks.iter().map(|block| block.bounds.min)
    }

    /// Whether the list with this name is one that a node names now, or that counts until that is here.
    fn is_needed(&self, tile: SkylineTile, hash: Hash) -> bool {
        let all = (tile, NodeId(Bytes32([0; 32])))..=(tile, NodeId(Bytes32([255; 32])));
        self.wanted.range(all).any(|listing| {
            let shown = self.shown.get(listing).and_then(|shown| shown.list);
            shown == Some(hash) || self.named(*listing).is_some_and(|list| list.hash == hash)
        })
    }

    /// The length of this drawing, if this node's list has it at this corner.
    pub(crate) fn drawing_of(&self, node: NodeId, corner: Corner, hash: &Hash) -> Option<u32> {
        match &self.block((tile_of(corner), node), corner)?.look {
            Look::Drawing(name, len) if name == hash => Some(*len),
            _ => None,
        }
    }

    /// The box the application was told stands at this corner, if it was told of this drawing.
    pub(crate) fn told_of(&self, corner: Corner, hash: &Hash) -> Option<BlockBounds> {
        self.told
            .get(&corner)
            .filter(|(_, look)| matches!(look, Look::Drawing(name, _) if name == hash))
            .map(|(b, _)| *b)
    }

    /// The node has just begun to serve this client: what failed there before is forgotten.
    fn welcomed(&mut self, node: NodeId, now_ms: u64) {
        self.resting.retain(|other| *other != node);
        for (_, entry) in self.entries.iter_mut().filter(|((of, _), entry)| *of == node && entry.failures > 0) {
            entry.due_ms = entry.due_ms.min(now_ms);
        }
    }
}

impl Entry {
    fn named(&self, tile: SkylineTile) -> Option<BlobRef> {
        let lists = self.lists.as_ref()?;
        lists.binary_search_by_key(&tile, |(tile, _)| *tile).ok().map(|at| lists[at].1)
    }
}

fn tile_of(corner: Corner) -> SkylineTile {
    SkylineTile::of(District::of(corner[0], corner[1]))
}

impl Client {
    /// Has the client find out which blocks there are out to `radius_m` metres, of at most [`LIST_RADIUS_MAX_M`], and tell
    /// of them ([`ClientEvent::FarBlock`]): of all that far, and of some up to two tiles farther. With 0 it stops, and
    /// takes back all it told.
    pub fn watch_blocks(&mut self, radius_m: u16) {
        let radius_m = radius_m.min(LIST_RADIUS_MAX_M);
        if radius_m == 0 && self.lists.radius_m > 0 {
            self.forget_lists();
        } else if radius_m != self.lists.radius_m {
            let first = self.lists.radius_m == 0;
            self.lists.radius_m = radius_m;
            self.lists.touch();
            if first {
                self.reconcile_far(self.previews.keys().copied().collect::<Vec<_>>());
            }
        }
    }

    /// Whether the client may not know yet at which address this node's cache is: it says so as soon as it has welcomed the
    /// client.
    fn cache_unknown(&self, node: NodeId) -> bool {
        self.nodes.values().any(|there| there.id == node && (!there.is_ready() || there.version >= EXTERIORS_VERSION))
            && !self.avatars.has_said(node)
    }

    /// Whether this node is known to be of a version without lists.
    fn has_no_lists(&self, node: NodeId) -> bool {
        self.nodes.values().any(|there| there.id == node && there.is_ready() && there.version < EXTERIORS_VERSION)
    }

    pub(crate) fn lists_due_ms(&self) -> Option<u64> {
        let lists = &self.lists;
        if lists.radius_m == 0 {
            return None;
        }
        let dirty = (lists.dirty && self.ground_position().is_some()).then_some(0);
        let flying = lists.flying.iter().map(|fetch| fetch.since_ms.saturating_add(TILE_FETCH_TIMEOUT_MS)).min();
        let room = lists.flying.len() < LIST_FETCHES;
        let due = (lists.entries.iter())
            .filter(|((node, region), _)| room && !lists.is_asking(*node, *region) && !self.cache_unknown(*node))
            .map(|(_, entry)| entry.due_ms)
            .min();
        let again = lists.lists.iter().filter_map(|((tile, hash), list)| match list {
            List::Missed { again_ms, .. } if room && !lists.is_fetching(*tile, hash) => Some(*again_ms),
            _ => None,
        });
        let gone = lists.gone.values().copied().min();
        [dirty, flying, due, again.min(), gone].into_iter().flatten().min()
    }

    /// Does what is due about lists.
    pub(crate) fn service_lists(&mut self, now_ms: u64) {
        if self.lists.radius_m == 0 {
            return;
        }
        let late = |fetch: &Fetch| now_ms >= fetch.since_ms.saturating_add(TILE_FETCH_TIMEOUT_MS);
        let late: Vec<u32> = self.lists.flying.iter().filter(|fetch| late(fetch)).map(|fetch| fetch.number).collect();
        for number in late {
            self.list_came(number, 0, b"", now_ms);
        }
        let back: Vec<Corner> =
            self.lists.gone.iter().filter(|(_, at)| **at <= now_ms).map(|(corner, _)| *corner).collect();
        self.lists.gone.retain(|_, at| *at > now_ms);
        self.reconcile_far(back);
        if self.lists.dirty {
            self.plan_lists(now_ms);
        }
        self.fetch_lists(now_ms);
    }

    /// What came of the fetch with this number ([`ClientOutput::FetchList`]): the answer's status and its body, or a
    /// status of 0 and no body if there was no answer. An answer nobody waits for is ignored.
    pub fn list_fetched(&mut self, fetch: u32, status: u16, body: &[u8], now_ms: u64) {
        self.ran(now_ms);
        self.list_came(fetch, status, body, now_ms);
        self.service_lists(now_ms);
    }

    fn list_came(&mut self, fetch: u32, status: u16, body: &[u8], now_ms: u64) {
        let Some(at) = self.lists.flying.iter().position(|flying| flying.number == fetch) else { return };
        let Fetch { what, place, mut tried, denied, .. } = self.lists.flying.swap_remove(at);
        match what {
            What::Index(node, region) => {
                let index = (status == 200).then(|| ListIndex::decode(region, body)).flatten();
                // A cache may have kept it for far longer than it was to.
                let index = index.filter(|index| !place.cache || index.made_ms.abs_diff(now_ms) <= LIST_STALE_MS);
                let Some(index) = index else {
                    self.lists.resting.failed(place, status, now_ms);
                    tried.push(place);
                    return self.seek_index(node, region, tried, now_ms);
                };
                self.lists.resting.well(place);
                self.index_came(node, region, index, place.cache, now_ms);
            }
            What::List(tile, list) => {
                if status == 200 && BlobRef::of(body) == Some(list) {
                    self.exteriors.resting.well(place);
                    if let Some(mut blocks) = BlockList::decode(tile, body) {
                        blocks.retain(|block| match &block.look {
                            Look::Solids(_) => true,
                            Look::Drawing(_, len) => is_exterior_len(*len),
                        });
                        self.lists.lists.insert((tile, list.hash), List::Here(blocks));
                        return self.show_lists();
                    }
                    // It is what the node named, and no list: it is as if the node had none.
                    return self.list_missed(tile, list, true, now_ms);
                }
                // As with a drawing: of another length it may be what the node has, whose word was wrong then.
                let other = status == 200 && body.len() != list.len as usize;
                let status = if other { 404 } else { status };
                self.exteriors.resting.failed(place, status, now_ms);
                tried.push(place);
                self.seek_list(tile, list, tried, denied || (status == 404 && !place.cache), now_ms);
            }
        }
    }

    fn index_came(&mut self, node: NodeId, region: ListRegion, index: ListIndex, cache: bool, now_ms: u64) {
        let Some(entry) = self.lists.entries.get_mut(&(node, region)) else { return };
        let of = SkylineTile { x: region.x, z: region.z };
        entry.due_ms = now_ms.saturating_add(refresh_ms(node, of, index.lists.is_empty()));
        // One place may be behind another: of two caches of the same node, or a cache of its node.
        let behind =
            entry.lists.is_some() && index.made_ms < entry.made_ms && entry.made_ms - index.made_ms <= LIST_STALE_MS;
        if !(cache && behind) {
            entry.lists = Some(index.lists);
            entry.made_ms = index.made_ms;
            entry.cached = cache;
        }
        let again = std::mem::take(&mut entry.failures) > 0;
        if again {
            // The second nodes of its districts may no longer be needed.
            self.lists.touch();
        }
        self.show_lists();
    }

    /// Asks the next place for an index: the node's cache, and then the node.
    fn seek_index(&mut self, node: NodeId, region: ListRegion, tried: Vec<Place>, now_ms: u64) {
        let places = [true, false].map(|cache| Place { node, cache });
        let next = places.into_iter().find(|place| {
            (!place.cache || self.avatars.cache_of(node).is_some())
                && !tried.contains(place)
                && !self.lists.resting.rests(*place, now_ms)
        });
        if let Some(place) = next {
            return self.fetch_list(What::Index(node, region), place, tried, false, now_ms);
        }
        let Some(entry) = self.lists.entries.get_mut(&(node, region)) else { return };
        entry.failures = entry.failures.saturating_add(1);
        entry.due_ms = now_ms.saturating_add(retry_ms(entry.failures));
        if entry.failures == 1 {
            // The second nodes of its districts are to be asked, and what they said counts where there is any.
            self.lists.touch();
            self.show_lists();
        }
    }

    /// Asks the next place for a list: of each node that names it the cache, and then the node.
    fn seek_list(&mut self, tile: SkylineTile, list: BlobRef, tried: Vec<Place>, denied: bool, now_ms: u64) {
        let names = |listing: &&Listing| listing.0 == tile && self.lists.named(**listing) == Some(list);
        let nodes: Vec<NodeId> = self.lists.wanted.iter().filter(names).map(|(_, node)| *node).collect();
        if nodes.is_empty() {
            return;
        }
        // Whoever names the same list shares the work.
        let mut order = avatar_nodes(&list.hash, &nodes);
        order.extend(nodes.iter().filter(|node| !order.contains(node)).copied().collect::<Vec<_>>());
        let places = order.into_iter().flat_map(|node| [true, false].map(|cache| Place { node, cache }));
        let next = places.into_iter().find(|place| {
            (!place.cache || self.avatars.cache_of(place.node).is_some())
                && !tried.contains(place)
                && !self.exteriors.resting.rests(*place, now_ms)
        });
        match next {
            Some(place) => self.fetch_list(What::List(tile, list), place, tried, denied, now_ms),
            None => self.list_missed(tile, list, denied, now_ms),
        }
    }

    /// No place gave this list. It may be one of before: its nodes are soon asked which there is now. If one of them says that
    /// it has no such list (`denied`) and it was the cache that named it, the cache has kept the index for too long or
    /// altered it, and the node itself is asked at once.
    fn list_missed(&mut self, tile: SkylineTile, list: BlobRef, denied: bool, now_ms: u64) {
        let failures = match self.lists.lists.get(&(tile, list.hash)) {
            Some(List::Missed { failures, .. }) => failures.saturating_add(1),
            _ => 1,
        };
        let again_ms = now_ms.saturating_add(retry_ms(failures));
        self.lists.lists.insert((tile, list.hash), List::Missed { failures, again_ms });
        let region = ListRegion::of(tile);
        for ((node, _), entry) in self.lists.entries.iter_mut().filter(|((_, of), _)| *of == region) {
            if entry.named(tile) != Some(list) {
                continue;
            }
            if denied && entry.cached {
                self.lists.resting.failed(Place { node: *node, cache: true }, 200, now_ms);
            }
            let wait_ms = if denied && entry.cached { 0 } else { TILE_RETRY_MS };
            entry.due_ms = entry.due_ms.min(now_ms.saturating_add(wait_ms));
        }
    }

    fn fetch_list(&mut self, what: What, place: Place, tried: Vec<Place>, denied: bool, now_ms: u64) {
        let (path, len) = match what {
            What::Index(_, region) => (region.path(), None),
            What::List(_, list) => (blob_path(&list.hash), Some(list.len)),
        };
        let cache = if place.cache { self.avatars.cache_of(place.node) } else { None };
        self.lists.fetches = self.lists.fetches.wrapping_add(1);
        let fetch = self.lists.fetches;
        self.lists.flying.push(Fetch { number: fetch, what, place, tried, denied, since_ms: now_ms });
        let most = len.unwrap_or(MAX_LIST_INDEX_LEN);
        self.outputs.push_back(ClientOutput::FetchList { fetch, node: place.node, cache, path, len, most });
    }

    /// Asks for the indexes whose time has come, and for the nearest lists that are named and not here.
    fn fetch_lists(&mut self, now_ms: u64) {
        let at = self.ground_position().unwrap_or_default();
        // Whatever is asked for is under way after that, or waits for its time.
        while self.lists.flying.len() < LIST_FETCHES {
            let due = self.lists.entries.iter().filter(|((node, region), entry)| {
                entry.due_ms <= now_ms && !self.lists.is_asking(*node, *region) && !self.cache_unknown(*node)
            });
            if let Some((&(node, region), _)) = due.min_by_key(|(_, entry)| entry.due_ms) {
                self.seek_index(node, region, Vec::new(), now_ms);
                continue;
            }
            let missing = self.lists.wanted.iter().filter_map(|&(tile, node)| {
                let list = self.lists.named((tile, node))?;
                let open = match self.lists.lists.get(&(tile, list.hash)) {
                    Some(List::Here(_)) => false,
                    Some(List::Missed { again_ms, .. }) => *again_ms <= now_ms,
                    None => true,
                };
                (open && !self.lists.is_fetching(tile, &list.hash)).then_some((tile, list))
            });
            let Some((tile, list)) = missing.min_by_key(|(tile, _)| tile.distance(at) as u32) else { return };
            self.seek_list(tile, list, Vec::new(), false, now_ms);
        }
    }

    /// Works out which lists are wanted: of every tile with a district in the radius those of the first nodes of its
    /// districts, and of a second one while the first does not answer, or has said nothing that is here yet.
    fn plan_lists(&mut self, now_ms: u64) {
        let Some(at) = self.ground_position() else { return };
        self.lists.dirty = false;
        self.lists.planned = Some(District::of(at[0].floor() as i32, at[1].floor() as i32));
        let radius_m = f32::from(self.lists.radius_m);
        let mut wanted = BTreeSet::new();
        let mut seconds = false;
        for district in districts_near(at, radius_m + KEEP_M) {
            let tile = SkylineTile::of(district);
            let Some(both) = self.world.district_nodes(district) else { continue };
            // What has just left the radius is kept, and nothing new is begun out there.
            let near = tile.distance(at) <= radius_m;
            for node in [Some(both.first), both.second].into_iter().flatten() {
                let listing = (tile, node);
                let was = self.lists.wanted.contains(&listing);
                if self.has_no_lists(node) || (!near && !was) {
                    continue;
                }
                if node == both.first {
                    wanted.insert(listing);
                    if self.lists.settled(listing) {
                        break;
                    }
                    continue;
                }
                let failing = self.lists.entry((tile, both.first)).is_some_and(|entry| entry.failures > 0);
                if was || failing || self.has_no_lists(both.first) {
                    wanted.insert(listing);
                    seconds = true;
                }
            }
        }
        for (tile, node) in &wanted {
            let new = || Entry { due_ms: now_ms, failures: 0, made_ms: 0, cached: false, lists: None };
            self.lists.entries.entry((*node, ListRegion::of(*tile))).or_insert_with(new);
        }
        self.lists
            .entries
            .retain(|(node, region), _| wanted.iter().any(|(tile, of)| of == node && ListRegion::of(*tile) == *region));
        self.lists.wanted = wanted;
        self.lists.seconds = seconds;
        self.show_lists();
    }

    /// Goes over to the lists that have come, drops what is no longer needed, and tells the application what changed.
    fn show_lists(&mut self) {
        let lists = &mut self.lists;
        let mut shown = BTreeMap::new();
        for listing in &lists.wanted {
            let was = lists.shown.get(listing).copied().unwrap_or_default().list;
            let Some(entry) = lists.entry(*listing).filter(|entry| entry.lists.is_some()) else {
                shown.insert(*listing, Shown { list: was, settled: false });
                continue;
            };
            let named = entry.named(listing.0).map(|list| list.hash);
            let here = named.is_none_or(|hash| lists.blocks(listing.0, hash).is_some());
            let settled = here && entry.failures == 0;
            shown.insert(*listing, Shown { list: if here { named } else { was }, settled });
        }
        // Whose word counts in a tile hangs on both of its nodes.
        let before = std::mem::replace(&mut lists.shown, shown);
        let mut changed: Vec<SkylineTile> = Vec::new();
        for listing in before.keys().chain(lists.shown.keys()) {
            if before.get(listing) != lists.shown.get(listing) && !changed.contains(&listing.0) {
                changed.push(listing.0);
            }
        }
        let both = before.iter().chain(&lists.shown).filter(|((tile, _), _)| changed.contains(tile));
        let corners: BTreeSet<Corner> = both.flat_map(|(listing, shown)| lists.corners(*listing, *shown)).collect();
        let mut all = std::mem::take(&mut lists.lists);
        all.retain(|(tile, hash), _| lists.is_needed(*tile, *hash));
        lists.lists = all;
        // A second node may be needed no longer now that what the first says is here.
        lists.dirty |= lists.seconds && !changed.is_empty();
        self.reconcile_far(corners);
    }

    /// What the lists say stands at this corner: by the first node of the district if it answers and its list is here, and
    /// else by whichever of the two has said anything.
    fn listed(&self, corner: Corner) -> Option<&ListedBlock> {
        let tile = tile_of(corner);
        let both = self.world.district_nodes(District::of(corner[0], corner[1]))?;
        let both = [Some(both.first), both.second].into_iter().flatten().map(|node| (tile, node));
        let block = match both.clone().find(|listing| self.lists.settled(*listing)) {
            Some(listing) => self.lists.block(listing, corner),
            None => both.clone().find_map(|listing| self.lists.block(listing, corner)),
        };
        block.filter(|block| plausible(&block.bounds) && self.world.check(&block.bounds).is_ok())
    }

    /// What stands at this corner, by all that is known. What nodes say on a connection counts more than a list.
    fn far_block(&self, corner: Corner) -> Option<(BlockBounds, Look)> {
        let listed = self.listed(corner);
        let Some((facade, detail)) = self.previews.get(&corner) else {
            let listed = listed.filter(|_| !self.lists.gone.contains_key(&corner))?;
            return Some((listed.bounds, listed.look.clone()));
        };
        let length = |hash: &Hash| {
            self.nodes.values().find_map(|node| node.details.get(&corner).filter(|(name, _)| name == hash)?.1)
        };
        let drawing = detail.map(|hash| Look::Drawing(hash, length(&hash).unwrap_or(0)));
        // Nodes tell of the drawings of the nearest blocks only.
        let listed = listed.filter(|listed| detail.is_none() && listed.bounds == facade.bounds);
        let listed = listed.map(|listed| listed.look.clone()).filter(|look| matches!(look, Look::Drawing(..)));
        Some((facade.bounds, drawing.or(listed).unwrap_or_else(|| Look::Solids(facade.parts.clone()))))
    }

    /// Brings what the application was told of the blocks at these corners in line with what is known of them now.
    pub(crate) fn reconcile_far(&mut self, corners: impl IntoIterator<Item = Corner>) {
        if self.lists.radius_m == 0 {
            return;
        }
        for corner in corners {
            let now = self.far_block(corner);
            if self.lists.told.get(&corner) == now.as_ref() {
                continue;
            }
            let (bounds, look) = match now {
                Some((bounds, look)) => {
                    self.lists.told.insert(corner, (bounds, look.clone()));
                    (bounds, Some(look))
                }
                None => {
                    let Some((bounds, _)) = self.lists.told.remove(&corner) else { continue };
                    (bounds, None)
                }
            };
            self.outputs.push_back(ClientOutput::Event(ClientEvent::FarBlock { bounds, look }));
        }
    }

    /// The world's list of nodes or its areas have changed, and with them whose word counts and what may stand where.
    pub(crate) fn lists_moved(&mut self) {
        let nodes = self.world.nodes();
        self.lists.resting.retain(|node| nodes.contains(node));
        self.lists.touch();
        let corners: BTreeSet<Corner> = self.lists.told.keys().copied().collect();
        let shown = self.lists.shown.iter().flat_map(|(listing, shown)| self.lists.corners(*listing, *shown));
        let corners: BTreeSet<Corner> = shown.chain(corners).collect();
        self.reconcile_far(corners);
    }

    /// A node has said which cache is in front of it, right after it welcomed the client.
    pub(crate) fn lists_welcomed(&mut self, node: NodeId, now_ms: u64) {
        self.lists.welcomed(node, now_ms);
        self.lists.touch();
        self.service_lists(now_ms);
    }

    /// The client leaves the world. It goes on wanting to know the blocks in the next.
    pub(crate) fn leave_lists(&mut self) {
        let radius_m = self.lists.radius_m;
        self.forget_lists();
        self.lists.radius_m = radius_m;
        self.lists.dirty = true;
    }

    /// Forgets every list, and takes back what the application was told.
    fn forget_lists(&mut self) {
        let told = std::mem::take(&mut self.lists.told);
        self.lists = State { fetches: self.lists.fetches, ..State::default() };
        for (bounds, _) in told.into_values() {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::FarBlock { bounds, look: None }));
        }
    }

    /// Of these previews, which a node took back on its connection, those whose block is no longer there are left out for a
    /// while: a list goes on having them for a minute or two. The others only left the view of the node, which sends the
    /// nearest [`Facade::VIEW`] in the radius.
    pub(crate) fn previews_removed(&mut self, slot: crate::NodeSlot, removed: &[BlockBounds]) {
        if self.lists.radius_m == 0 || removed.is_empty() {
            return;
        }
        let (Some(node), Some(radius), Some(now_ms)) = (self.nodes.get(&slot), self.skyline, self.ran_ms) else {
            return;
        };
        let Some(here) = node.announced.map(|announced| Cell::at(announced.position)) else { return };
        let sees = node.sees(here, radius, removed.len());
        for bounds in removed.iter().filter(|bounds| away(here, bounds) <= sees) {
            self.lists.gone.insert(bounds.min, now_ms.saturating_add(LIST_GONE_MS));
        }
    }

    /// A node sent the preview of the block at this corner: it is there.
    pub(crate) fn preview_sent(&mut self, corner: Corner) {
        self.lists.gone.remove(&corner);
    }
}

/// How far the cell of a block's middle is from `here`, in cells.
fn away(here: Cell, bounds: &BlockBounds) -> f32 {
    let cell = bounds.middle_cell();
    (cell.x.saturating_sub(here.x) as f32).hypot(cell.z.saturating_sub(here.z) as f32)
}

impl Node {
    /// How far from `here` this node surely shows every block, in cells, of whose previews it has just taken back
    /// `removed`.
    fn sees(&self, here: Cell, radius: u8, removed: usize) -> f32 {
        let radius = f32::from(radius);
        // With so many it shows the nearest only. Some may be on their way, and the client may have gone on a bit.
        if self.facades.len() + removed < Facade::VIEW * 3 / 4 {
            return radius;
        }
        let farthest = self.facades.values().map(|facade| away(here, &facade.bounds)).fold(0.0, f32::max);
        radius.min(farthest - 2.0)
    }
}
