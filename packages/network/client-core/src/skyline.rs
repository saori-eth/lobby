//! Previews of buildings from afar: [`mv_proto::Facade`]. They are passive, and never enter the
//! tables of blocks, visits, peers or content.
//!
//! Both nodes of a district hold a block's claim, so its host publishes to both and a viewer is sent each
//! preview by both. The application hears of one: which of them counts is decided here, as the docs of
//! [`NodeToClient::Skyline`] say, so a node that comes or goes changes nothing in what is seen while
//! the other is there. What a node said of a tile over HTTP (see `tiles.rs`) counts by the same rule, beside
//! what it sends in a session: a node's word is what it said either way.

use super::{Client, ClientEvent, ClientOutput, ClientToNode, Node, NodeSlot, VecDeque, Word, plausible};
use crate::exteriors::is_exterior_len;
use mv_proto::{BlockBounds, Cell, District, EXTERIORS_VERSION, Facade, FacadeDelta, NodeId};
use std::collections::BTreeSet;

pub(crate) type Corner = [i32; 2];

impl Node {
    /// What asks this node for previews.
    pub(super) fn ask_skyline(&self, slot: NodeSlot, radius: u8) -> ClientOutput {
        ClientOutput::SendNode { node: slot, message: ClientToNode::WatchSkyline(radius) }
    }

    /// Sends the preview of the own block if this node is owed it and has answered every claim. It is
    /// then about the box the node holds.
    pub(super) fn publish_due(
        &mut self,
        slot: NodeSlot,
        facade: &[u8],
        exterior: &[u8],
        out: &mut VecDeque<ClientOutput>,
    ) {
        if self.is_ready() && self.held.is_some() && self.asked.is_empty() && std::mem::take(&mut self.facade_due) {
            // An older node drops a publication with a longer drawing than it knows, preview and all.
            let most = match self.version {
                EXTERIORS_VERSION.. => Facade::EXTERIOR_BYTES,
                2.. => Facade::EXTERIOR_BYTES_BEFORE,
                _ => 0,
            };
            let message = if (1..=most).contains(&exterior.len()) {
                ClientToNode::PublishExterior(facade.to_vec(), exterior.to_vec())
            } else {
                ClientToNode::PublishFacade(facade.to_vec())
            };
            out.push_back(ClientOutput::SendNode { node: slot, message });
        }
    }

    /// The previews this node sends whose corner is in `district`.
    fn facades_in(&self, district: District) -> impl Iterator<Item = &Facade> {
        // Corners are sorted by x first, and a block lies in one district.
        let west = |x: i64| [i32::try_from(x * i64::from(mv_proto::DISTRICT_SIZE_M)).unwrap_or(i32::MAX), i32::MIN];
        let strip = self.facades.range(west(district.x.into())..west(i64::from(district.x) + 1));
        strip.map(|(_, facade)| facade).filter(move |facade| facade.bounds.district() == district)
    }
}

impl Client {
    /// Enable passive architecture on this and subsequent connections.
    pub fn watch_skyline(&mut self, radius: u8) {
        let radius = radius.clamp(1, Facade::RADIUS);
        if self.skyline.replace(radius) == Some(radius) {
            return;
        }
        self.tiles.touch();
        for (&slot, node) in self.nodes.iter().filter(|(_, node)| node.is_ready()) {
            self.outputs.push_back(node.ask_skyline(slot, radius));
        }
    }

    /// Publish once per change and replay on a new claim, at every node that holds one. Empty clears.
    pub fn set_facade(&mut self, parts: Vec<u8>) {
        self.set_exterior(parts, Vec::new());
    }

    /// Publish both views atomically. An oversized drawing leaves the preview alone.
    pub fn set_exterior(&mut self, parts: Vec<u8>, mut bytes: Vec<u8>) {
        if parts.is_empty() || bytes.len() > Facade::EXTERIOR_BYTES {
            bytes = Vec::new();
        }
        if !Facade::valid_parts(&parts) || (parts == self.facade && bytes == self.exterior) {
            return;
        }
        self.facade = parts;
        self.exterior = bytes;
        for (slot, node) in self.nodes.iter_mut().filter(|(_, node)| node.held.is_some()) {
            node.facade_due = true;
            node.publish_due(*slot, &self.facade, &self.exterior, &mut self.outputs);
        }
    }

    /// Brings what the application was told of the previews in line with the world's list as it is now.
    pub(super) fn settle_previews(&mut self) {
        let sent = self.nodes.values().flat_map(|node| node.facades.values());
        let fetched = self.tiles.facades().map(|(_, facade)| facade);
        self.reconcile_previews(sent.chain(fetched).map(|facade| facade.bounds).collect());
    }

    /// Does so for the corners of these boxes, of which a node has changed its word.
    pub(super) fn reconcile_previews(&mut self, changed: Vec<BlockBounds>) {
        let districts = changed.iter().map(BlockBounds::district).collect();
        self.reconcile_previews_in(districts, changed.into_iter().map(|bounds| bounds.min).collect());
    }

    /// Does so for these corners and for every preview in these districts: what the first node of a district
    /// says of one place there, block or preview, decides whether the second's previews count beside it.
    pub(super) fn reconcile_previews_in(&mut self, districts: BTreeSet<District>, mut corners: BTreeSet<Corner>) {
        if self.skyline.is_none() {
            return;
        }
        let fetched: BTreeSet<NodeId> = self.tiles.nodes().collect();
        for district in districts {
            corners
                .extend(self.nodes.values().flat_map(|node| node.facades_in(district)).map(|facade| facade.bounds.min));
            let tiles = fetched.iter().flat_map(|node| self.tiles.facades_in(*node, district));
            corners.extend(tiles.map(|facade| facade.bounds.min));
        }
        for corner in corners.iter().copied() {
            let (facade, detail) = match self.preview(corner) {
                Some(facade) if self.previews.get(&corner) == Some(&facade) => continue,
                Some(facade) => {
                    self.previews.insert(corner, facade.clone());
                    facade
                }
                None => {
                    let Some((mut gone, _)) = self.previews.remove(&corner) else { continue };
                    gone.parts.clear();
                    (gone, None)
                }
            };
            self.outputs.push_back(ClientOutput::Event(ClientEvent::Facade { facade, detail }));
        }
        self.reconcile_far(corners);
    }

    /// The preview at this corner, of what the nodes send now and what they said of their tiles.
    fn preview(&self, corner: Corner) -> Option<(Facade, Option<[u8; 32]>)> {
        let sent = self.nodes.values().filter_map(|node| Some((node.id, node.facades.get(&corner)?)));
        // Tiles are asked of a district's two nodes alone, and only their word could count.
        let arbiters = self.world.district_nodes(District::of(corner[0], corner[1]));
        let arbiters = arbiters.into_iter().flat_map(|both| [Some(both.first), both.second]).flatten();
        let fetched = arbiters.filter_map(|node| Some((node, self.tiles.facade(node, corner)?)));
        let words =
            sent.chain(fetched).filter_map(|(node, facade)| Some((self.word_on(node, &facade.bounds)?, facade)));
        let mut words: Vec<_> = words.collect();
        // Of equals the one on the lowest slot comes first: the sort keeps their order.
        words.sort_by_key(|(word, _)| *word);
        let (_, best) = *words.first()?;
        // Both nodes send the same solids, each at its own pace. Whichever is further along is shown, so
        // that losing one of them does not take away detail that is here.
        let further = |other: &&Facade| other.bounds == best.bounds && other.parts.starts_with(&best.parts);
        let longest =
            words.iter().map(|(_, facade)| *facade).filter(further).max_by_key(|facade| facade.parts.len())?;
        let detail = self
            .nodes
            .values()
            .filter(|n| n.facades.get(&corner) == Some(longest))
            .filter_map(|n| Some((self.word_on(n.id, &longest.bounds)?, n.details.get(&corner)?.0)))
            .min_by_key(|(word, _)| *word)
            .map(|(_, hash)| hash);
        Some((longest.clone(), detail))
    }

    pub(super) fn receive_exterior(&mut self, slot: NodeSlot, corner: Corner, bytes: Vec<u8>) {
        let Some(&(_, Some(hash))) = self.previews.get(&corner) else { return };
        let node = &self.nodes[&slot];
        if bytes.len() > Facade::EXTERIOR_BYTES
            || !node.requested.contains(&(corner, hash))
            || node.details.get(&corner).is_none_or(|(name, _)| *name != hash)
            || mv_proto::BlobRef::of(&bytes).is_none_or(|b| b.hash != hash)
        {
            return;
        }
        // The node takes one request at a time and ignored what was asked of it while it had this one.
        if let Some(&(corner, hash)) = node.requested.last().filter(|last| **last != (corner, hash))
            && node.details.get(&corner).is_some_and(|(name, _)| *name == hash)
        {
            let message = ClientToNode::GetExterior(corner, hash);
            self.outputs.push_back(ClientOutput::SendNode { node: slot, message });
        }
        // A retry may have crossed the original reply.
        for node in self.nodes.values_mut() {
            node.requested.retain(|request| *request != (corner, hash));
        }
        self.exterior_came(corner, hash, bytes);
    }

    /// How much this node's word about a preview in this box counts, if it does. With an empty list
    /// nobody can tell, and every node's counts the same. What the first node said of its tile counts as
    /// much as what it sends in a session.
    pub(crate) fn word_on(&self, node: NodeId, bounds: &BlockBounds) -> Option<Word> {
        let district = bounds.district();
        if self.world.check(bounds).is_err() {
            return None;
        }
        let Some(arbiters) = self.world.district_nodes(district) else { return Some(Word::First) };
        if arbiters.first == node {
            return Some(Word::First);
        }
        let mut first = self.nodes.values().filter(|node| node.id == arbiters.first);
        let in_the_way = |other: &BlockBounds| other != bounds && !self.world.clear(other, bounds);
        let other_preview = |facade: &Facade| facade.bounds.min != bounds.min && in_the_way(&facade.bounds);
        let overruled = first.any(|node| {
            node.facades_in(district).any(other_preview) || node.blocks.values().any(|block| in_the_way(&block.bounds))
        }) || self.tiles.facades_in(arbiters.first, district).any(other_preview);
        (arbiters.second == Some(node) && !overruled).then_some(Word::Second)
    }

    pub(super) fn receive_skyline(&mut self, slot: NodeSlot, bytes: Vec<u8>) {
        if self.skyline.is_none() {
            return;
        }
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let Some(mut items) = FacadeDelta::batch(&bytes) else { return };
        let progress = match items.last() {
            Some(&FacadeDelta::Arrival(percent)) if percent <= 100 => {
                items.pop();
                Some(percent)
            }
            _ => None,
        };
        // What has changed is settled once for the whole batch. A silhouette and its detail often come
        // together, and the stage then builds the instances of the building just once.
        let mut changed = Vec::new();
        let (mut removed, mut sent) = (Vec::new(), Vec::new());
        for item in items {
            match item {
                FacadeDelta::Arrival(_) => {}
                FacadeDelta::Detail(corner, hash) => {
                    if node.version >= 2
                        && let Some(f) = node.facades.get(&corner)
                    {
                        node.details.insert(corner, (hash, None));
                        changed.push(f.bounds);
                    }
                }
                FacadeDelta::Drawing(corner, hash, len) => {
                    if node.version >= EXTERIORS_VERSION
                        && is_exterior_len(len)
                        && let Some(f) = node.facades.get(&corner)
                    {
                        node.details.insert(corner, (hash, Some(len)));
                        changed.push(f.bounds);
                    }
                }
                FacadeDelta::Remove(corner) => {
                    node.details.remove(&corner);
                    removed.extend(node.facades.remove(&corner).map(|old| old.bounds));
                }
                FacadeDelta::Extend(corner, tail) => {
                    let Some(facade) = node.facades.get_mut(&corner) else { continue };
                    if facade.parts.len() == Facade::FAR_BYTES
                        && !tail.is_empty()
                        && tail.len() <= Facade::MAX_BYTES - Facade::FAR_BYTES
                        && Facade::valid_parts(&tail)
                    {
                        facade.parts.extend(tail);
                        changed.push(facade.bounds);
                    }
                }
                FacadeDelta::Set(facade) => {
                    if !plausible(&facade.bounds)
                        || facade.parts.is_empty()
                        || facade.parts.len() > Facade::FAR_BYTES
                        || !Facade::valid_parts(&facade.parts)
                    {
                        continue;
                    }
                    let Some(at) = node.announced else { continue };
                    let (here, cell) = (Cell::at(at.position), facade.bounds.middle_cell());
                    let (dx, dz) = (here.x.abs_diff(cell.x), here.z.abs_diff(cell.z));
                    // A batch may still be in flight when the local quality
                    // changes. Keep its prefix so the ordered stream stays
                    // intact until the matching removal or refinement.
                    let reach = u32::from(Facade::RADIUS + 2 * Facade::PAD);
                    if dx.max(dz) > reach || dx * dx + dz * dz > reach * reach {
                        continue;
                    }
                    let corner = facade.bounds.min;
                    if node.facades.len() >= Facade::VIEW && !node.facades.contains_key(&corner) {
                        continue;
                    }
                    changed.push(facade.bounds);
                    sent.push(corner);
                    node.details.remove(&corner);
                    changed.extend(node.facades.insert(corner, facade).map(|old| old.bounds));
                }
            }
        }
        self.previews_removed(slot, &removed);
        sent.into_iter().for_each(|corner| self.preview_sent(corner));
        changed.append(&mut removed);
        self.reconcile_previews(changed);
        if let Some(percent) = progress {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::SkylineProgress { node: slot, percent }));
        }
    }
}
