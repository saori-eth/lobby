//! Exterior drawings: where the client gets the whole outside of a building from, without a visit.
//!
//! A drawing is kept by the nodes that hold the block's claim, and each says so on its connection. One of
//! [`EXTERIORS_VERSION`] gives it as a file over HTTP, and so may the cache in front of it. The caller asks for one
//! ([`Client::request_exterior`]) and does the fetching ([`ClientOutput::FetchExterior`],
//! [`Client::exterior_fetched`]). The client goes from place to place without being asked again, and falls back on a
//! node's connection when no place is left, which every node with drawings serves, at a slow pace.
//!
//! There are no times here but the rests of places that failed ([`Resting`]). They are kept apart from those for avatar
//! files: a node that has sent all it may of the one kind still gives the other. How long to wait in all is for the caller, who asks again.

use std::collections::BTreeMap;

use mv_proto::{BlobRef, ClientToNode, EXTERIORS_VERSION, Facade, avatar_nodes};

use crate::avatars::{Place, Resting};
use crate::skyline::Corner;
use crate::{Client, ClientEvent, ClientOutput, Node, NodeSlot};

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
    /// Asks for the drawing a node announced at this corner, from one place after another. Asking again while a fetch is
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
        if let Some((facade, Some(current))) = self.previews.get(&corner)
            && *current == hash
        {
            let bounds = facade.bounds;
            self.outputs.push_back(ClientOutput::Event(ClientEvent::Exterior { bounds, hash, bytes }));
        }
    }

    /// Asks the next place for the drawing, if it is still the one at its corner.
    fn seek_exterior(&mut self, corner: Corner, hash: [u8; 32], tried: Vec<Place>, retry: bool, now_ms: u64) {
        let Some((facade, Some(current))) = self.previews.get(&corner) else { return };
        if *current != hash {
            return;
        }
        // Only the nodes that sent this very preview with this very drawing, and whose word counts there.
        let mut sources: Vec<NodeSlot> = (self.nodes.iter())
            .filter(|(_, node)| node.details.get(&corner).is_some_and(|(name, _)| *name == hash))
            .filter(|(_, node)| node.facades.get(&corner) == Some(facade))
            .filter(|(_, node)| self.word_on(node.id, &facade.bounds).is_some())
            .map(|(slot, _)| *slot)
            .collect();
        // Which of them is first hangs on the drawing, as with avatar files: so they share the work.
        let order = avatar_nodes(&hash, &sources.iter().map(|slot| self.nodes[slot].id).collect::<Vec<_>>());
        sources.sort_by_key(|slot| order.iter().position(|id| *id == self.nodes[slot].id).unwrap_or(order.len()));
        let places = sources.iter().filter_map(|slot| {
            let node = &self.nodes[slot];
            let (_, len) = node.details.get(&corner)?;
            let file = BlobRef { hash, len: (*len).filter(|_| node.version >= EXTERIORS_VERSION)? };
            Some([true, false].map(|cache| (Place { node: node.id, cache }, file)))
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
        let Some(&first) = sources.first() else { return };
        let node = if retry { *sources.get(1).unwrap_or(&first) } else { first };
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
