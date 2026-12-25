//! Exterior drawings: where the client gets the whole outside of a building from, without a visit.
//!
//! A drawing is kept by the nodes that hold the block's claim, and each says so on its connection, or in a list
//! (`lists.rs`). One of [`EXTERIORS_VERSION`] gives it as a file over HTTP, and so may the cache in front of it. The caller asks for one
//! ([`Client::request_exterior`]) and does the fetching ([`ClientOutput::FetchExterior`],
//! [`Client::exterior_fetched`]). The client goes from place to place without being asked again, and falls back on a
//! node's connection when no place is left, which every node with drawings serves, at a slow pace. Without a connection to
//! one that has it, the caller hears that nobody gave it ([`ClientEvent::ExteriorMissed`]).
//!
//! There are no times here but the rests of places that failed ([`Resting`]). They are kept apart from those for avatar
//! files: a node that has sent all it may of the one kind still gives the other. How long to wait in all is for the caller, who asks again.

use std::collections::BTreeMap;

use mv_proto::{BlobRef, BlockBounds, ClientToNode, EXTERIORS_VERSION, Facade, NodeId, avatar_nodes};

use crate::avatars::{Place, Resting};
use crate::skyline::Corner;
use crate::{Client, ClientEvent, ClientOutput, Node, NodeSlot};

/// A node that has a drawing, as it said on its connection or in its list.
struct Source {
    node: NodeId,
    /// Its connection, if it can be asked there.
    slot: Option<NodeSlot>,
    /// How long the drawing is, if the node gives it as a file.
    len: Option<u32>,
}

/// A drawing the caller is fetching.
struct Fetch {
    corner: Corner,
    file: BlobRef,
    place: Place,
    /// The places that failed before this one.
    tried: Vec<Place>,
    /// Ask the second node first on a connection.
    retry: bool,
}

#[derive(Default)]
pub(crate) struct State {
    flying: BTreeMap<u32, Fetch>,
    /// How many fetches there were.
    fetches: u32,
    pub(crate) resting: Resting,
}

impl State {
    /// The client leaves the world. No number is used twice.
    pub(crate) fn leave(&mut self) {
        *self = Self { fetches: self.fetches, ..Self::default() };
    }
}

impl Client {
    /// Asks for the drawing that is at this corner ([`ClientEvent::Facade`], [`ClientEvent::FarBlock`]), from one place
    /// after another. Asking again while a fetch is
    /// under way gives that place up. `retry` says that the last answer of a connection did not come: the other node is
    /// asked then.
    pub fn request_exterior(&mut self, corner: Corner, hash: [u8; 32], retry: bool, now_ms: u64) {
        self.ran(now_ms);
        let mut tried = Vec::new();
        let waited = self.exteriors.flying.iter().find(|(_, fetch)| fetch.corner == corner).map(|(number, _)| *number);
        if let Some(fetch) = waited.and_then(|number| self.exteriors.flying.remove(&number))
            && fetch.file.hash == hash
        {
            self.exteriors.resting.failed(fetch.place, 0, now_ms);
            tried = fetch.tried;
            tried.push(fetch.place);
        }
        self.seek_exterior(corner, hash, tried, retry, now_ms);
    }

    /// What came of the fetch with this number ([`ClientOutput::FetchExterior`]): the answer's status and its body, or a
    /// status of 0 and no body if there was no answer. A body that is the drawing is told of
    /// ([`ClientEvent::Exterior`]), and otherwise the next place is asked. An answer nobody waits for is ignored.
    pub fn exterior_fetched(&mut self, fetch: u32, status: u16, body: &[u8], now_ms: u64) {
        self.ran(now_ms);
        let Some(Fetch { corner, file, place, mut tried, retry }) = self.exteriors.flying.remove(&fetch) else {
            return;
        };
        if status == 200 && BlobRef::of(body) == Some(file) {
            self.exteriors.resting.well(place);
            self.exterior_came(corner, file.hash, body.to_vec());
            return;
        }
        // A body of another length may be the drawing: then whoever said the length was wrong, not this place.
        let other = status == 200 && body.len() != file.len as usize;
        self.exteriors.resting.failed(place, if other { 404 } else { status }, now_ms);
        tried.push(place);
        self.seek_exterior(corner, file.hash, tried, retry, now_ms);
    }

    /// Tells of a drawing that is still the one at its corner.
    pub(crate) fn exterior_came(&mut self, corner: Corner, hash: [u8; 32], bytes: Vec<u8>) {
        if let Some(bounds) = self.exterior_at(corner, &hash) {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::Exterior { bounds, hash, bytes }));
        }
    }

    /// The box of the block at this corner, if the application was last told of this drawing there.
    fn exterior_at(&self, corner: Corner, hash: &[u8; 32]) -> Option<BlockBounds> {
        let preview = self.previews.get(&corner).filter(|(_, current)| *current == Some(*hash));
        preview.map(|(facade, _)| facade.bounds).or_else(|| self.lists.told_of(corner, hash))
    }

    /// Who has this drawing, in the order to ask them.
    fn exterior_sources(&self, bounds: &BlockBounds, hash: &[u8; 32]) -> Vec<Source> {
        let corner = bounds.min;
        // Of those connected, only the nodes that sent this very preview with this very drawing.
        let preview = self.previews.get(&corner).map(|(facade, _)| facade);
        let sent = self.nodes.iter().filter(|(_, node)| preview.is_some() && node.facades.get(&corner) == preview);
        let mut sources: Vec<Source> = sent
            .filter_map(|(slot, node)| {
                let (_, len) = node.details.get(&corner).filter(|(name, _)| name == hash)?;
                let len = len.filter(|_| node.version >= EXTERIORS_VERSION);
                Some(Source { node: node.id, slot: Some(*slot), len })
            })
            .collect();
        let both = self.world.district_nodes(bounds.district());
        for node in both.into_iter().flat_map(|both| [Some(both.first), both.second]).flatten() {
            let Some(len) = self.lists.drawing_of(node, corner, hash) else { continue };
            match sources.iter_mut().find(|source| source.node == node) {
                Some(source) => source.len = source.len.or(Some(len)),
                None => sources.push(Source { node, slot: None, len: Some(len) }),
            }
        }
        // Only those whose word counts there.
        sources.retain(|source| self.word_on(source.node, bounds).is_some());
        // Which of them is first hangs on the drawing, as with avatar files: so they share the work.
        let order = avatar_nodes(hash, &sources.iter().map(|source| source.node).collect::<Vec<_>>());
        for (place, node) in order.iter().enumerate() {
            let at = sources.iter().position(|source| source.node == *node).expect("it is one of them");
            sources[place..=at].rotate_right(1);
        }
        sources
    }

    /// Asks the next place for the drawing, if it is still the one at its corner.
    fn seek_exterior(&mut self, corner: Corner, hash: [u8; 32], tried: Vec<Place>, retry: bool, now_ms: u64) {
        let Some(bounds) = self.exterior_at(corner, &hash) else { return };
        let sources = self.exterior_sources(&bounds, &hash);
        let places = sources.iter().filter_map(|&Source { node, len, .. }| {
            let file = BlobRef { hash, len: len? };
            Some([true, false].map(|cache| (Place { node, cache }, file)))
        });
        let next = places.flatten().find_map(|(place, file)| {
            let cache = if place.cache { Some(self.avatars.cache_of(place.node)?) } else { None };
            let open = !tried.contains(&place) && !self.exteriors.resting.rests(place, now_ms);
            open.then_some((place, file, cache))
        });
        if let Some((place, file, cache)) = next {
            self.exteriors.fetches = self.exteriors.fetches.wrapping_add(1);
            let fetch = self.exteriors.fetches;
            self.exteriors.flying.insert(fetch, Fetch { corner, file, place, tried, retry });
            self.outputs.push_back(ClientOutput::FetchExterior { fetch, node: place.node, cache, file });
            return;
        }
        let slots: Vec<NodeSlot> = sources.iter().filter_map(|source| source.slot).collect();
        let Some(&first) = slots.first() else {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::ExteriorMissed { bounds, hash }));
            return;
        };
        let node = if retry { *slots.get(1).unwrap_or(&first) } else { first };
        // An answer may still come long after the caller has gone on to another drawing: a node sends them slowly.
        let Node { requested, details, .. } = self.nodes.get_mut(&node).expect("it is among them");
        let told = |(at, name): &(Corner, [u8; 32])| details.get(at).is_some_and(|(told, _)| told == name);
        requested.retain(|request| *request != (corner, hash) && told(request));
        requested.push((corner, hash));
        self.outputs.push_back(ClientOutput::SendNode { node, message: ClientToNode::GetExterior(corner, hash) });
    }
}

/// Whether a node may announce a drawing of this length: it fits its version's limit and is not empty.
pub(crate) fn is_exterior_len(len: u32) -> bool {
    (1..=Facade::EXTERIOR_BYTES).contains(&(len as usize))
}
