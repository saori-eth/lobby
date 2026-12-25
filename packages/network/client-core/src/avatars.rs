//! Avatar files: which nodes the client gives its own person's to, and where it gets those of others from. See the
//! crate docs under *Avatar files*.
//!
//! The client works out what to send which node and what to fetch from where; the caller does the fetching
//! ([`ClientOutput::FetchAvatar`]) and hands back what came ([`Client::avatar_fetched`]). The files of others are kept
//! by the caller: the client only says whether what came is the file.

use std::cmp::Reverse;
use std::collections::BTreeMap;

use mv_proto::{
    AVATARS_VERSION, AvatarAnswer, AvatarRefusal, BLOB_CHUNK_LEN, BlobRef, ClientToNode, NodeAvatars, NodeId,
    avatar_parts, is_avatar_len, is_cache_address,
};

use crate::{Client, ClientEvent, ClientOutput, NodeSlot};

#[cfg(doc)]
use mv_proto::{NodeToClient, World};

/// How far apart the client sends the parts of its own file, in milliseconds, whichever nodes they go to: 64 KiB a
/// second, so that a file of the largest size is with the first node after four seconds and with the second after
/// eight, and what else the client sends does not wait behind it.
pub const AVATAR_PART_EVERY_MS: u64 = 250;
/// How long the client waits for a node's answer to an offer, or to the last part of the file, before it offers the
/// file anew, in milliseconds.
pub const AVATAR_ANSWER_MS: u64 = 30_000;
/// How long after a node refused the file because it was busy ([`AvatarRefusal::Busy`]) it is offered again, in
/// milliseconds. It doubles with each such refusal in a row, up to [`AVATAR_OFFER_MAX_MS`].
pub const AVATAR_OFFER_MS: u64 = 5_000;
/// The longest wait after refusals, and the wait after [`AvatarRefusal::TooOften`]. See [`AVATAR_OFFER_MS`].
pub const AVATAR_OFFER_MAX_MS: u64 = 60_000;
/// The most files fetched at once.
pub const AVATAR_FETCHES: usize = 4;
/// How long a fetch may take before the client takes it for failed, in milliseconds. The caller gives up sooner on an
/// address that says nothing at all, and says so.
pub const AVATAR_FETCH_TIMEOUT_MS: u64 = 30_000;
/// How long after every place failed to give a file the client asks them again, in milliseconds. It doubles each time,
/// up to [`AVATAR_RETRY_MAX_MS`]. A node that lost a file has it back from its owner's page by the first.
pub const AVATAR_RETRY_MS: u64 = 5_000;
/// The longest wait after failures. See [`AVATAR_RETRY_MS`].
pub const AVATAR_RETRY_MAX_MS: u64 = 60_000;
/// How long the client asks a place for nothing after it gave no answer, or one that is an error whatever the file, in
/// milliseconds. It doubles with each in a row, up to [`AVATAR_REST_MAX_MS`]. A 404 is about the one file, and so is a
/// 5xx of a cache, which could not get that file from its node.
pub const AVATAR_REST_MS: u64 = 30_000;
/// The longest such rest, and the rest of a place that gave other bytes than the file's. See [`AVATAR_REST_MS`].
pub const AVATAR_REST_MAX_MS: u64 = 600_000;
/// How long the others are not told of the person's file while neither of its nodes has asked for it or refused it, in
/// milliseconds. See [`ClientEvent::AvatarReady`].
pub const AVATAR_READY_MS: u64 = 3_000;

/// Where a file can be got: a node, or the cache in front of it.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(crate) struct Place {
    pub(crate) node: NodeId,
    pub(crate) cache: bool,
}

/// A place that is asked for nothing for a while.
struct Rest {
    until_ms: u64,
    /// How long this one is, for the next.
    length_ms: u64,
}

/// The places that are left alone for a while because they failed.
#[derive(Default)]
pub(crate) struct Resting(BTreeMap<Place, Rest>);

impl Resting {
    /// This place gave something other than the file. It is left alone for a while, unless what it said is about this
    /// file only. A status of 200 stands for other bytes than the file's.
    pub(crate) fn failed(&mut self, place: Place, status: u16, now_ms: u64) {
        if status == 404 {
            return self.well(place);
        }
        // It could not get this one from its node, which may be down or have sent as much as it may. Those it has are
        // as good as before, and it is there for just that.
        if place.cache && (500..600).contains(&status) {
            return;
        }
        let length_ms = match (status, self.0.get(&place)) {
            (200, _) => AVATAR_REST_MAX_MS,
            // Several fetches there failed together. That is one failure.
            (_, Some(rest)) if rest.until_ms > now_ms => return,
            (_, Some(rest)) => rest.length_ms.saturating_mul(2).min(AVATAR_REST_MAX_MS),
            (_, None) => AVATAR_REST_MS,
        };
        self.0.insert(place, Rest { until_ms: now_ms.saturating_add(length_ms), length_ms });
    }

    /// This place answers as it should.
    pub(crate) fn well(&mut self, place: Place) {
        self.0.remove(&place);
    }

    pub(crate) fn rests(&self, place: Place, now_ms: u64) -> bool {
        self.0.get(&place).is_some_and(|rest| rest.until_ms > now_ms)
    }

    /// Forgets the rests of all nodes but these.
    pub(crate) fn retain(&mut self, keep: impl Fn(&NodeId) -> bool) {
        self.0.retain(|place, _| keep(&place.node));
    }

    /// See [`State::set_back`].
    pub(crate) fn set_back(&mut self, back_ms: u64) {
        self.0.values_mut().for_each(|rest| rest.until_ms = rest.until_ms.saturating_sub(back_ms));
    }
}

/// The file of the client's own person.
struct Own {
    file: BlobRef,
    bytes: Vec<u8>,
    /// When it was set.
    since_ms: u64,
    /// The caller knows that it is time to tell the others ([`ClientEvent::AvatarReady`]).
    told: bool,
}

impl Own {
    /// When the others are told of it at the latest, unless a node is being given it.
    fn ready_ms(&self) -> u64 {
        self.since_ms.saturating_add(AVATAR_READY_MS)
    }
}

/// What a node was last told of the person's file, and how it stands there.
struct Offer {
    file: BlobRef,
    step: Step,
    /// Refusals in a row for being busy.
    refusals: u32,
}

enum Step {
    /// The node has yet to answer.
    Offered { until_ms: u64 },
    /// It asked for the file, and is sent this part next.
    Sending { part: usize },
    /// It has been sent the whole of it, and has yet to say so.
    Sent { until_ms: u64 },
    /// It has the file.
    Held,
    /// It does not want it, before this time or for as long as the connection lasts.
    Refused { until_ms: Option<u64> },
}

impl Step {
    fn due_ms(&self) -> Option<u64> {
        match self {
            Step::Offered { until_ms } | Step::Sent { until_ms } => Some(*until_ms),
            Step::Refused { until_ms } => *until_ms,
            Step::Sending { .. } | Step::Held => None,
        }
    }
}

/// A file of somebody else's that the caller wants.
struct Want {
    file: BlobRef,
    /// The places that failed since the last wait.
    tried: Vec<Place>,
    /// Waits in a row.
    failures: u32,
    /// When to ask next.
    due_ms: u64,
}

/// A fetch the caller was asked for.
struct Fetch {
    hash: [u8; 32],
    place: Place,
    since_ms: u64,
}

/// What the client keeps of avatar files.
#[derive(Default)]
pub(crate) struct State {
    own: Option<Own>,
    /// The nodes that said on this connection that they hold files, with what each was offered.
    holders: BTreeMap<NodeSlot, Option<Offer>>,
    /// When the next part may go out.
    part_ms: u64,
    /// What each node last said of itself. It outlives the connection: a node that went away may come back, and a
    /// client is not connected to every node.
    said: BTreeMap<NodeId, NodeAvatars>,
    wants: BTreeMap<[u8; 32], Want>,
    /// The fetches asked for and not answered yet, by their number.
    flying: BTreeMap<u32, Fetch>,
    /// How many fetches there were.
    fetches: u32,
    resting: Resting,
    /// Something changed that may change which nodes are offered the file.
    dirty: bool,
}

impl State {
    /// The address of the cache in front of this node, if it named one.
    pub(crate) fn cache_of(&self, node: NodeId) -> Option<String> {
        self.said.get(&node)?.address.clone()
    }

    /// Whether this node has said that it holds files, or that it does not, and which cache is in front of it.
    pub(crate) fn has_said(&self, node: NodeId) -> bool {
        self.said.contains_key(&node)
    }

    /// The person's own file.
    pub(crate) fn own(&self) -> Option<BlobRef> {
        self.own.as_ref().map(|own| own.file)
    }

    fn deadline_ms(&self) -> Option<u64> {
        let dirty = self.dirty.then_some(0);
        let steps = self.holders.values().flatten().map(|offer| &offer.step);
        let sending = steps.clone().any(|step| matches!(step, Step::Sending { .. })).then_some(self.part_ms);
        // While a node is being given the file nothing hangs on this time.
        let given = steps.clone().any(|step| matches!(step, Step::Sending { .. } | Step::Sent { .. }));
        let ready = self.own.as_ref().filter(|own| !own.told && !given).map(Own::ready_ms);
        let steps = steps.filter_map(Step::due_ms).min();
        let flying = self.flying.values().map(|fetch| fetch.since_ms.saturating_add(AVATAR_FETCH_TIMEOUT_MS)).min();
        let room = self.flying.len() < AVATAR_FETCHES;
        let wants = self.idle().filter(|_| room).map(|want| want.due_ms).min();
        [dirty, sending, ready, steps, flying, wants].into_iter().flatten().min()
    }

    /// The files that are wanted and not being fetched.
    fn idle(&self) -> impl Iterator<Item = &Want> {
        self.wants.values().filter(|want| !self.flying.values().any(|fetch| fetch.hash == want.file.hash))
    }

    /// Nothing is due later than it was before the clock was set back by `back_ms`.
    pub(crate) fn set_back(&mut self, back_ms: u64) {
        let sooner = |at_ms: &mut u64| *at_ms = at_ms.saturating_sub(back_ms);
        for offer in self.holders.values_mut().flatten() {
            match &mut offer.step {
                Step::Offered { until_ms } | Step::Sent { until_ms } => sooner(until_ms),
                Step::Refused { until_ms } => until_ms.iter_mut().for_each(sooner),
                Step::Sending { .. } | Step::Held => {}
            }
        }
        sooner(&mut self.part_ms);
        self.own.iter_mut().for_each(|own| sooner(&mut own.since_ms));
        self.wants.values_mut().for_each(|want| sooner(&mut want.due_ms));
        self.flying.values_mut().for_each(|fetch| sooner(&mut fetch.since_ms));
        self.resting.set_back(back_ms);
    }
}

/// `first_ms` for the first of so many in a row, twice that for the second and so on, up to `most_ms`.
fn doubled(first_ms: u64, count: u32, most_ms: u64) -> u64 {
    first_ms.saturating_mul(1 << count.saturating_sub(1).min(16)).min(most_ms)
}

impl Client {
    /// The avatar file of the client's person from now on, or none any more. Returns its name, or `None` for a file no
    /// node would hold ([`is_avatar_len`]), which counts as none.
    ///
    /// The client keeps it and offers it to the two nodes that are to hold it. See the crate docs under *Avatar
    /// files*.
    pub fn set_avatar(&mut self, bytes: Option<Vec<u8>>, now_ms: u64) -> Option<BlobRef> {
        self.ran(now_ms);
        let own = bytes.and_then(|bytes| {
            let file = BlobRef::of(&bytes).filter(|file| is_avatar_len(file.len))?;
            Some(Own { file, bytes, since_ms: now_ms, told: false })
        });
        let file = own.as_ref().map(|own| own.file);
        if file != self.avatars.own() {
            self.avatars.own = own;
            self.avatars.dirty = true;
            self.service_avatars(now_ms);
        }
        file
    }

    /// The nodes that say they have the file of the client's person ([`Client::set_avatar`]), sorted by slot.
    pub fn avatar_holders(&self) -> Vec<NodeSlot> {
        let own = self.avatars.own();
        let holds = |offer: &Offer| Some(offer.file) == own && matches!(offer.step, Step::Held);
        let holders = self.avatars.holders.iter().filter(|(_, offer)| offer.as_ref().is_some_and(holds));
        holders.map(|(slot, _)| *slot).collect()
    }

    /// The caller wants this file of somebody else's, and has no copy: the client says where to fetch it
    /// ([`ClientOutput::FetchAvatar`]) until it has come or is not wanted any more ([`Client::forget_avatar`]).
    /// Returns whether it can be had at all, going by its length. Wanting it twice changes nothing.
    pub fn want_avatar(&mut self, file: BlobRef, now_ms: u64) -> bool {
        self.ran(now_ms);
        if !is_avatar_len(file.len) {
            return false;
        }
        let want = Want { file, tried: Vec::new(), failures: 0, due_ms: now_ms };
        // Of two lengths for one name one is a lie, and whoever comes last is heard.
        if self.avatars.wants.get(&file.hash).is_none_or(|had| had.file != file) {
            self.avatars.wants.insert(file.hash, want);
            self.service_avatars(now_ms);
        }
        true
    }

    /// Nobody needs this file any more. What is being fetched of it is ignored.
    pub fn forget_avatar(&mut self, hash: &[u8; 32], now_ms: u64) {
        self.ran(now_ms);
        self.avatars.wants.remove(hash);
        self.avatars.flying.retain(|_, fetch| fetch.hash != *hash);
        self.service_avatars(now_ms);
    }

    /// What came of the fetch with this number ([`ClientOutput::FetchAvatar`]): the answer's status and its body, or a
    /// status of 0 and no body if there was no answer.
    ///
    /// Returns whether the body is the file, by its length and hash. Then it is the caller's to keep, and the client
    /// asks for it no more. Otherwise it is fetched from the next place, and from the first again after a while. An
    /// answer to a fetch the client no longer waits for is ignored.
    pub fn avatar_fetched(&mut self, fetch: u32, status: u16, body: &[u8], now_ms: u64) -> bool {
        self.ran(now_ms);
        let Some(Fetch { hash, place, .. }) = self.avatars.flying.remove(&fetch) else { return false };
        let want = self.avatars.wants.get(&hash);
        let right = status == 200 && want.is_some_and(|want| BlobRef::of(body) == Some(want.file));
        if right {
            self.avatars.wants.remove(&hash);
            self.avatars.resting.well(place);
        } else {
            // Bytes of another length may well be the file: then whoever named it said a wrong length, and nobody is to
            // have the nodes left alone by that. So the place is only passed over, as if it did not have the file.
            let length = status == 200 && want.is_some_and(|want| want.file.len as usize != body.len());
            self.avatar_failed(hash, place, if length { 404 } else { status }, now_ms);
        }
        self.service_avatars(now_ms);
        right
    }

    /// This place did not give the file: the next is asked, and this one is left alone for a while unless what it said
    /// is about this file only.
    fn avatar_failed(&mut self, hash: [u8; 32], place: Place, status: u16, now_ms: u64) {
        if let Some(want) = self.avatars.wants.get_mut(&hash) {
            want.tried.push(place);
        }
        self.avatars.resting.failed(place, status, now_ms);
    }

    /// A node on this slot has welcomed the client. One of a version without avatar files holds none.
    pub(crate) fn avatars_welcomed(&mut self, slot: NodeSlot) {
        let Some(node) = self.nodes.get(&slot) else { return };
        if node.version < AVATARS_VERSION {
            self.avatars.said.insert(node.id, NodeAvatars::default());
        }
    }

    /// A node said whether it holds files ([`NodeToClient::Avatars`]). It has just begun to serve this client, so what
    /// failed there before is forgotten, and a file that waits is looked for again if it may be there.
    pub(crate) fn avatars_told(&mut self, slot: NodeSlot, mut said: NodeAvatars, now_ms: u64) {
        let Some(node) = self.nodes.get(&slot) else { return };
        let id = node.id;
        said.address = said.address.filter(|address| is_cache_address(address));
        if said.holds {
            self.avatars.holders.entry(slot).or_default();
            for want in self.avatars.wants.values_mut() {
                if self.world.avatar_nodes(&want.file.hash).contains(&id) {
                    want.tried.retain(|place| place.node != id);
                    want.failures = 0;
                    want.due_ms = want.due_ms.min(now_ms);
                }
            }
        } else {
            self.avatars.holders.remove(&slot);
        }
        self.avatars.resting.retain(|node| *node != id);
        self.exteriors.resting.retain(|node| *node != id);
        self.avatars.said.insert(id, said);
        self.avatars.dirty = true;
        self.service_avatars(now_ms);
        self.lists_welcomed(id, now_ms);
    }

    /// A node answered an offer, or asks for the file again ([`NodeToClient::AvatarAnswer`]).
    pub(crate) fn avatar_answered(&mut self, slot: NodeSlot, hash: [u8; 32], answer: AvatarAnswer, now_ms: u64) {
        let Some(Some(offer)) = self.avatars.holders.get_mut(&slot) else { return };
        if offer.file.hash != hash {
            return;
        }
        offer.step = match answer {
            AvatarAnswer::Send => Step::Sending { part: 0 },
            AvatarAnswer::Have => {
                offer.refusals = 0;
                Step::Held
            }
            AvatarAnswer::Refused(AvatarRefusal::Busy) => {
                offer.refusals = offer.refusals.saturating_add(1);
                let wait_ms = doubled(AVATAR_OFFER_MS, offer.refusals, AVATAR_OFFER_MAX_MS);
                Step::Refused { until_ms: Some(now_ms.saturating_add(wait_ms)) }
            }
            AvatarAnswer::Refused(AvatarRefusal::TooOften) => {
                Step::Refused { until_ms: Some(now_ms.saturating_add(AVATAR_OFFER_MAX_MS)) }
            }
            AvatarAnswer::Refused(AvatarRefusal::HoldsNone | AvatarRefusal::Length | AvatarRefusal::Mismatch) => {
                Step::Refused { until_ms: None }
            }
        };
        self.service_avatars(now_ms);
    }

    /// The connection on this slot is over.
    pub(crate) fn avatars_lost(&mut self, slot: NodeSlot, now_ms: u64) {
        self.avatars.holders.remove(&slot);
        self.tell_avatar_ready(now_ms);
    }

    /// The world has changed, and with it which nodes hold a file: the next tick offers the person's to those that are
    /// new, and what is wanted is looked for again.
    pub(crate) fn avatars_moved(&mut self) {
        let nodes = self.world.nodes();
        self.avatars.said.retain(|node, _| nodes.contains(node));
        self.avatars.resting.retain(|node| nodes.contains(node));
        self.exteriors.resting.retain(|node| nodes.contains(node));
        for want in self.avatars.wants.values_mut() {
            *want = Want { file: want.file, tried: Vec::new(), failures: 0, due_ms: 0 };
        }
        self.avatars.dirty = self.avatars.own.is_some();
    }

    /// The client leaves the world. It keeps the person's own file.
    pub(crate) fn leave_avatars(&mut self) {
        let own = self.avatars.own.take();
        let fetches = self.avatars.fetches;
        self.avatars = State { own, fetches, ..State::default() };
        self.exteriors.leave();
    }

    /// When the client next has something to do about avatar files.
    pub(crate) fn avatars_due_ms(&self) -> Option<u64> {
        self.avatars.deadline_ms()
    }

    /// Does what is due about avatar files: offers, parts and fetches.
    pub(crate) fn service_avatars(&mut self, now_ms: u64) {
        self.offer_avatar(now_ms);
        self.send_avatar_part(now_ms);
        self.tell_avatar_ready(now_ms);
        self.fetch_avatars(now_ms);
    }

    /// Says once that it is time to tell the others of the person's file. See [`ClientEvent::AvatarReady`].
    fn tell_avatar_ready(&mut self, now_ms: u64) {
        let Some(own) = self.avatars.own.as_mut().filter(|own| !own.told) else { return };
        // Whether one of the two may still ask for it.
        let mut open = false;
        for node in self.world.avatar_nodes(&own.file.hash) {
            let here = |slot: &NodeSlot| self.nodes.get(slot).is_some_and(|there| there.id == node);
            let offer = self.avatars.holders.iter().find(|(slot, _)| here(slot)).and_then(|(_, offer)| offer.as_ref());
            match offer.filter(|offer| offer.file == own.file).map(|offer| &offer.step) {
                Some(Step::Held) => {
                    open = false;
                    break;
                }
                Some(Step::Sending { .. } | Step::Sent { .. }) => return,
                Some(Step::Refused { .. }) => {}
                Some(Step::Offered { .. }) => open = true,
                None => open |= self.avatars.said.get(&node).is_none_or(|said| said.holds),
            }
        }
        if !open || now_ms >= own.ready_ms() {
            own.told = true;
            self.outputs.push_back(ClientOutput::Event(ClientEvent::AvatarReady { file: own.file }));
        }
    }

    /// Offers the person's file to those of its two nodes that were not offered it, or whose time to be asked again
    /// has come, and takes another file back from the rest. A node that is one of the two no longer and has this very
    /// file keeps it: some still go by the old list.
    fn offer_avatar(&mut self, now_ms: u64) {
        self.avatars.dirty = false;
        let own = self.avatars.own();
        let two = own.map(|file| self.world.avatar_nodes(&file.hash)).unwrap_or_default();
        for (slot, offer) in &mut self.avatars.holders {
            let Some(node) = self.nodes.get(slot) else { continue };
            let file = own.filter(|_| two.contains(&node.id));
            let due = match offer {
                Some(offer) if Some(offer.file) == own => {
                    let due = offer.step.due_ms().is_some_and(|due_ms| due_ms <= now_ms);
                    if due && file.is_none() {
                        offer.step = Step::Refused { until_ms: None };
                    }
                    due && file.is_some()
                }
                Some(_) => true,
                None => file.is_some(),
            };
            if !due {
                continue;
            }
            let refusals = offer.as_ref().filter(|offer| Some(offer.file) == file).map_or(0, |offer| offer.refusals);
            let step = Step::Offered { until_ms: now_ms.saturating_add(AVATAR_ANSWER_MS) };
            *offer = file.map(|file| Offer { file, step, refusals });
            self.outputs.push_back(ClientOutput::SendNode { node: *slot, message: ClientToNode::AvatarOffer(file) });
        }
    }

    /// Sends the next part of the person's file, if one is due: to the first of the two nodes for as long as it needs
    /// any, since that is the one everybody asks first, also if the second was quicker to ask for the file.
    fn send_avatar_part(&mut self, now_ms: u64) {
        if now_ms < self.avatars.part_ms {
            return;
        }
        let Some(own) = &self.avatars.own else { return };
        let sending = self.avatars.holders.iter_mut().filter_map(|(slot, offer)| match offer {
            Some(Offer { step, .. }) => match step {
                Step::Sending { part } => Some((*part, *slot, step)),
                _ => None,
            },
            None => None,
        });
        let two = self.world.avatar_nodes(&own.file.hash);
        let rank = |slot: &NodeSlot| {
            let id = self.nodes.get(slot).map(|node| node.id);
            two.iter().position(|node| Some(*node) == id).unwrap_or(two.len())
        };
        let next = sending.min_by_key(|(part, slot, _)| (rank(slot), Reverse(*part), *slot));
        let Some((part, node, step)) = next else { return };
        // An offer that stands is of the person's file: `offer_avatar` has just seen to it.
        let Some(bytes) = own.bytes.chunks(BLOB_CHUNK_LEN).nth(part) else { return };
        let message = ClientToNode::AvatarPart { hash: own.file.hash, index: part as u8, bytes: bytes.to_vec() };
        *step = match part + 1 < avatar_parts(own.file) {
            true => Step::Sending { part: part + 1 },
            false => Step::Sent { until_ms: now_ms.saturating_add(AVATAR_ANSWER_MS) },
        };
        self.avatars.part_ms = now_ms.saturating_add(AVATAR_PART_EVERY_MS);
        self.outputs.push_back(ClientOutput::SendNode { node, message });
    }

    /// Gives up fetches that took too long, and asks for the files whose time has come, those that waited longest
    /// first.
    fn fetch_avatars(&mut self, now_ms: u64) {
        let late = |fetch: &Fetch| now_ms >= fetch.since_ms.saturating_add(AVATAR_FETCH_TIMEOUT_MS);
        let late: Vec<u32> = self.avatars.flying.iter().filter(|(_, f)| late(f)).map(|(number, _)| *number).collect();
        for number in late {
            let Some(Fetch { hash, place, .. }) = self.avatars.flying.remove(&number) else { continue };
            self.avatar_failed(hash, place, 0, now_ms);
        }
        while self.avatars.flying.len() < AVATAR_FETCHES {
            let due = self.avatars.idle().filter(|want| want.due_ms <= now_ms);
            let Some(file) = due.min_by_key(|want| (want.due_ms, want.file.hash)).map(|want| want.file) else { return };
            match self.next_place(file, now_ms) {
                Some(place) => {
                    self.avatars.fetches = self.avatars.fetches.wrapping_add(1);
                    let fetch = self.avatars.fetches;
                    self.avatars.flying.insert(fetch, Fetch { hash: file.hash, place, since_ms: now_ms });
                    let cache = self.avatars.said.get(&place.node).and_then(|said| said.address.clone());
                    let cache = cache.filter(|_| place.cache);
                    self.outputs.push_back(ClientOutput::FetchAvatar { fetch, node: place.node, cache, file });
                }
                None => {
                    let want = self.avatars.wants.get_mut(&file.hash).expect("it is among them");
                    want.tried.clear();
                    want.failures = want.failures.saturating_add(1);
                    let wait_ms = doubled(AVATAR_RETRY_MS, want.failures, AVATAR_RETRY_MAX_MS);
                    want.due_ms = now_ms.saturating_add(wait_ms);
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::AvatarMissed { file }));
                }
            }
        }
    }

    /// Where to ask for a file next: each of its two nodes in order, its cache before the node itself, without those
    /// that failed already, those that rest, and nodes that said they hold none.
    fn next_place(&self, file: BlobRef, now_ms: u64) -> Option<Place> {
        let avatars = &self.avatars;
        let tried = &avatars.wants.get(&file.hash)?.tried;
        let places = self.world.avatar_nodes(&file.hash).into_iter().flat_map(|node| {
            let said = avatars.said.get(&node);
            let holds = said.is_none_or(|said| said.holds);
            let cache = said.is_some_and(|said| said.address.is_some());
            [(true, cache), (false, true)]
                .into_iter()
                .filter(move |(_, there)| holds && *there)
                .map(move |(cache, _)| Place { node, cache })
        });
        let mut places = places.filter(|place| !tried.contains(place) && !avatars.resting.rests(*place, now_ms));
        places.next()
    }
}
