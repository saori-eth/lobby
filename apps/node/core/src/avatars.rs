//! The avatar files this node holds for others. The rules both ends follow are in `avatars.rs` of [`mv_proto`].
//!
//! # What is kept
//!
//! Files are in memory only, up to [`AvatarConfig::room`] in all, and the one that was asked for longest ago goes when
//! there is no room for another. What is being sent to the node counts from its first part on with its whole length, so
//! the limit holds whatever comes. A file somebody is still being sent cannot give its memory back, so it is passed
//! over, and if all that is left is such files, no more is taken in.
//!
//! An identity has one file, the one it offered last. What that takes the place of is dropped at once unless somebody
//! else has it too. That is remembered for [`REMEMBERED_MS`] after its last session, and for no longer: a file then
//! stays until its room is needed.
//!
//! # What it lets in
//!
//! * One file at a time from an identity, and [`UPLOADS`] in all.
//! * [`TAKEN_BURST`] new files at once from an identity and one every [`TAKEN_EVERY_MS`] after that, and as many again
//!   that the node asks for by itself because somebody wants one it has dropped. That outlives the session.
//! * Parts that keep coming: [`PART_MS`] for each, and [`UPLOAD_MS`] for a file.
//!
//! Two identities may send the same file at once. The first to be whole is kept and the other is told so. If one had to
//! wait for the other, somebody could keep a file away by offering it and sending nothing.
//!
//! # What it lets out
//!
//! [`AvatarConfig::traffic`] a month, spread evenly over it: what is not used is saved up, but never more than a day's
//! share. A node starts with an hour's, so one that is started again and again sends no more than one that is not.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::Arc;

use mv_identity::IdentityId;
use mv_proto::{
    AvatarAnswer, AvatarRefusal, BLOB_CHUNK_LEN, BlobRef, NodeAvatars, NodeToClient, PeerKey, avatar_parts,
    is_avatar_len,
};

use super::Node;

/// How long the month of [`AvatarConfig::traffic`] is: 30 days.
const MONTH_MS: u128 = 30 * DAY_MS;
const DAY_MS: u128 = 24 * HOUR_MS;
const HOUR_MS: u128 = 60 * 60 * 1000;

/// The most files that are being sent to the node at once.
const UPLOADS: usize = 64;
/// How long the next part of a file may take. A client sends one every quarter of a second.
const PART_MS: u64 = 10_000;
/// How long a file may take from the first part to the last.
const UPLOAD_MS: u64 = 60_000;
/// How many files of one identity are taken in at once, and how long until another may follow.
const TAKEN_BURST: u64 = 5;
const TAKEN_EVERY_MS: u64 = 60_000;
/// How long the node remembers what an identity without a session offered and how often. After that much time all of
/// its [`TAKEN_BURST`] has come back.
const REMEMBERED_MS: u64 = TAKEN_BURST * TAKEN_EVERY_MS;
/// The most identities without a session that are remembered.
const REMEMBERED: usize = 65_536;
/// How many sessions may be asked at once for a file that somebody wants.
const ASKED: usize = 3;
/// How many of those who offer it are looked at to find one.
const LOOKED_AT: usize = 64;
/// What a file takes beyond its own bytes, so that many small ones do not take more memory than they are counted for.
const FILE_OVERHEAD: usize = 512;

type Hash = [u8; 32];

/// How a node holds avatar files. See the docs of `avatars.rs`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AvatarConfig {
    /// The most bytes of files to send in 30 days, headers not counted. 0 to hold none. Default 100 GB.
    pub traffic: u64,
    /// The most memory for them, in bytes. Default 64 MB.
    pub room: usize,
    /// Where a cache of them and of the exterior drawings is, as [`NodeAvatars::address`] has it. The caller has checked
    /// it. Default: none.
    pub address: Option<String>,
}

impl Default for AvatarConfig {
    fn default() -> Self {
        Self { traffic: 100_000_000_000, room: 64_000_000, address: None }
    }
}

/// What the node answers a request for an avatar file or an exterior with. See [`Node::avatar_file`] and
/// [`Node::exterior_file`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AvatarFile {
    /// The file: `200`.
    Found(Arc<[u8]>),
    /// The node does not have it: `404`.
    Missing,
    /// The node has sent as much as it may for now: `503`.
    Spent,
}

/// What may still be sent, in bytes times [`MONTH_MS`], so that a millisecond's share is a whole number.
#[derive(Default)]
pub(super) struct Credit {
    /// When `left` was right. `None` until the node first hears the time.
    at_ms: Option<u64>,
    left: u128,
}

impl Credit {
    pub(super) fn refill(&mut self, traffic: u64, now: u64) {
        let traffic = u128::from(traffic);
        self.left = match self.at_ms {
            None => traffic * HOUR_MS,
            Some(at) => (self.left + traffic * u128::from(now.saturating_sub(at))).min(traffic * DAY_MS),
        };
        self.at_ms = Some(now);
    }

    pub(super) fn covers(&self, bytes: usize) -> bool {
        self.left >= bytes as u128 * MONTH_MS
    }

    pub(super) fn spend(&mut self, bytes: usize) {
        self.left -= bytes as u128 * MONTH_MS;
    }
}

/// How often something may still be done: a bucket of `BURST` times that wins one back every `EVERY_MS`.
#[derive(Clone, Copy, Default)]
pub(super) struct Allowance<const BURST: u64, const EVERY_MS: u64> {
    /// When it is full again.
    pub(super) full_ms: u64,
}

impl<const BURST: u64, const EVERY_MS: u64> Allowance<BURST, EVERY_MS> {
    pub(super) fn left(self, now: u64) -> bool {
        self.next_ms() <= now
    }

    /// From when on there is one left.
    pub(super) fn next_ms(self) -> u64 {
        self.full_ms.saturating_sub((BURST - 1) * EVERY_MS)
    }

    pub(super) fn take(&mut self, now: u64) {
        self.full_ms = self.full_ms.max(now) + EVERY_MS;
    }
}

/// How many files of one identity may still be taken in.
type Files = Allowance<TAKEN_BURST, TAKEN_EVERY_MS>;

pub(super) struct File {
    pub(super) bytes: Arc<[u8]>,
    /// Its place in `Avatars::by_use`.
    used: u64,
}

/// An identity that has offered a file.
#[derive(Default)]
pub(super) struct Person {
    /// What it offered last.
    file: Option<BlobRef>,
    /// The sessions whose offer of that file stands, so that they can be asked for it.
    sessions: Vec<PeerKey>,
    /// Its place among those who offer that file, in `Avatars::offers`, while `sessions` has any.
    since: u64,
    /// Files it offers that the node lacks.
    offered: Files,
    /// Files the node asks it for by itself. Apart from the others: somebody who asks the node for the file over and
    /// over must not keep its owner from changing it.
    asked: Files,
    /// When its last session ended, if it has none.
    left_ms: Option<u64>,
}

/// A file that is being sent to the node.
struct Upload {
    file: BlobRef,
    from: PeerKey,
    /// Whether the node asked for it because somebody wants it.
    asked: bool,
    bytes: Vec<u8>,
    /// Which part comes next.
    next: usize,
    /// When the next part is overdue, and when all of it is.
    due_ms: u64,
    end_ms: u64,
}

/// Every avatar file of the node, and who offered which.
#[derive(Default)]
pub(super) struct Avatars {
    pub(super) files: BTreeMap<Hash, File>,
    /// Every file, the one that was asked for longest ago first.
    pub(super) by_use: BTreeSet<(u64, Hash)>,
    /// Counts up, for what has to be put in order: the uses of files and the offers.
    count: u64,
    /// What the files and the uploads take, with their overhead.
    taken: usize,
    pub(super) people: BTreeMap<IdentityId, Person>,
    /// The identities whose file this is, among `people`.
    pub(super) owners: BTreeMap<Hash, BTreeSet<IdentityId>>,
    /// Of those, the ones with a session whose offer stands, the one that offered it first before the others.
    pub(super) offers: BTreeMap<Hash, BTreeSet<(u64, IdentityId)>>,
    uploads: BTreeMap<IdentityId, Upload>,
    /// The people without a session, in the order they left. One that came back since is in here too.
    left: VecDeque<(u64, IdentityId)>,
    credit: Credit,
}

fn cost(file: BlobRef) -> usize {
    file.len as usize + FILE_OVERHEAD
}

impl Avatars {
    pub(super) fn held(&self) -> usize {
        self.files.len()
    }

    /// The bytes of the files that are whole and of those that are coming, each with its overhead.
    pub(super) fn taken(&self) -> usize {
        self.taken
    }

    pub(super) fn due_ms(&self) -> Option<u64> {
        self.uploads.values().map(|upload| upload.due_ms).min()
    }

    /// Marks a file as the one asked for last, or as the first to go.
    fn use_file(&mut self, hash: &Hash, last: bool) {
        self.count += 1;
        let Some(file) = self.files.get_mut(hash) else { return };
        self.by_use.remove(&(file.used, *hash));
        file.used = if last { self.count } else { 0 };
        self.by_use.insert((file.used, *hash));
    }

    fn in_use(&self, hash: &Hash) -> bool {
        Arc::strong_count(&self.files[hash].bytes) > 1
    }

    pub(super) fn drop_file(&mut self, hash: &Hash) {
        let Some(file) = self.files.remove(hash) else { return };
        self.by_use.remove(&(file.used, *hash));
        self.taken -= file.bytes.len() + FILE_OVERHEAD;
    }

    /// Drops what was asked for longest ago until there is room for `wanted` bytes more. Whether there is.
    fn make_room(&mut self, wanted: usize, room: usize) -> bool {
        while self.taken + wanted > room {
            let first = self.by_use.iter().map(|(_, hash)| *hash).find(|hash| !self.in_use(hash));
            let Some(hash) = first else { return false };
            self.drop_file(&hash);
        }
        true
    }

    /// `identity` has `file` from now on in place of what it had, which goes unless somebody else has it.
    fn give(&mut self, identity: IdentityId, file: Option<BlobRef>) {
        let old = self.people.get(&identity).and_then(|person| person.file);
        if old == file {
            return;
        }
        self.stop_upload(identity);
        self.unstand(identity, |_| true);
        self.people.entry(identity).or_default().file = file;
        if let Some(old) = old
            && self.disown(old.hash, identity)
        {
            match self.files.contains_key(&old.hash) && self.in_use(&old.hash) {
                true => self.use_file(&old.hash, false),
                false => self.drop_file(&old.hash),
            }
        }
        if let Some(file) = file {
            self.owners.entry(file.hash).or_default().insert(identity);
        }
    }

    /// `identity` is no owner of the file any more. Whether nobody is.
    fn disown(&mut self, hash: Hash, identity: IdentityId) -> bool {
        let Some(owners) = self.owners.get_mut(&hash) else { return true };
        owners.remove(&identity);
        let none = owners.is_empty();
        if none {
            self.owners.remove(&hash);
        }
        none
    }

    /// The session's offer of what `identity` has stands from now on.
    fn stand(&mut self, identity: IdentityId, peer: PeerKey) {
        let Some(person) = self.people.get_mut(&identity) else { return };
        let Some(file) = person.file else { return };
        if person.sessions.is_empty() {
            self.count += 1;
            person.since = self.count;
            self.offers.entry(file.hash).or_default().insert((person.since, identity));
        }
        if !person.sessions.contains(&peer) {
            person.sessions.push(peer);
        }
    }

    /// The offers of these sessions of `identity` stand no longer.
    fn unstand(&mut self, identity: IdentityId, which: impl Fn(&PeerKey) -> bool) {
        let Some(person) = self.people.get_mut(&identity) else { return };
        if person.sessions.is_empty() {
            return;
        }
        person.sessions.retain(|session| !which(session));
        if person.sessions.is_empty()
            && let Some(file) = person.file
            && let Some(offers) = self.offers.get_mut(&file.hash)
        {
            offers.remove(&(person.since, identity));
            if offers.is_empty() {
                self.offers.remove(&file.hash);
            }
        }
    }

    fn stop_upload(&mut self, identity: IdentityId) -> Option<Upload> {
        let upload = self.uploads.remove(&identity)?;
        self.taken -= cost(upload.file);
        Some(upload)
    }

    /// Makes room for the file and waits for its first part. Whether there is room.
    fn start_upload(
        &mut self,
        (identity, from): (IdentityId, PeerKey),
        file: BlobRef,
        asked: bool,
        room: usize,
        now: u64,
    ) -> bool {
        if self.uploads.len() >= UPLOADS || !self.make_room(cost(file), room) {
            return false;
        }
        self.taken += cost(file);
        let (due_ms, end_ms) = (now + PART_MS, now + UPLOAD_MS);
        self.uploads.insert(identity, Upload { file, from, asked, bytes: Vec::new(), next: 0, due_ms, end_ms });
        true
    }

    /// The session's offer stands no longer, and what it was sending is dropped.
    fn withdraw(&mut self, identity: IdentityId, peer: PeerKey) {
        if self.uploads.get(&identity).is_some_and(|upload| upload.from == peer) {
            self.stop_upload(identity);
        }
        self.unstand(identity, |session| *session == peer);
    }

    /// Handles a session's offer of a file and gives the answer to it.
    fn offer(
        &mut self,
        config: &AvatarConfig,
        identity: IdentityId,
        peer: PeerKey,
        file: BlobRef,
        now: u64,
    ) -> AvatarAnswer {
        if config.traffic == 0 {
            return AvatarAnswer::Refused(AvatarRefusal::HoldsNone);
        }
        if !is_avatar_len(file.len) {
            self.withdraw(identity, peer);
            return AvatarAnswer::Refused(AvatarRefusal::Length);
        }
        self.forget_people(now);
        self.give(identity, Some(file));
        self.people.entry(identity).or_default().left_ms = None;
        if self.files.get(&file.hash).is_some_and(|held| held.bytes.len() == file.len as usize) {
            self.stand(identity, peer);
            self.use_file(&file.hash, true);
            return AvatarAnswer::Have;
        }
        // It is on its way already: from this session, which begins again, or from another of the same person.
        let coming = self.uploads.get(&identity).map(|upload| upload.from);
        if coming.is_some_and(|from| from != peer) {
            return AvatarAnswer::Refused(AvatarRefusal::Busy);
        }
        self.withdraw(identity, peer);
        if !self.people[&identity].offered.left(now) {
            return AvatarAnswer::Refused(AvatarRefusal::TooOften);
        }
        if !self.start_upload((identity, peer), file, false, config.room, now) {
            return AvatarAnswer::Refused(AvatarRefusal::Busy);
        }
        self.people.entry(identity).or_default().offered.take(now);
        self.stand(identity, peer);
        AvatarAnswer::Send
    }

    /// Takes one part of a file. Gives the answers that are due, each to a session.
    fn part(
        &mut self,
        identity: IdentityId,
        peer: PeerKey,
        (hash, index): (Hash, u8),
        bytes: &[u8],
        now: u64,
    ) -> Vec<(PeerKey, AvatarAnswer)> {
        let Some(upload) = self.uploads.get_mut(&identity) else { return Vec::new() };
        if upload.from != peer || upload.file.hash != hash {
            return Vec::new();
        }
        if index == 0 {
            upload.bytes.clear();
            upload.next = 0;
        }
        if usize::from(index) != upload.next {
            return Vec::new();
        }
        let left = upload.file.len as usize - upload.bytes.len();
        if bytes.len() == left.min(BLOB_CHUNK_LEN) {
            if upload.next == 0 {
                upload.bytes.reserve_exact(upload.file.len as usize);
            }
            upload.bytes.extend_from_slice(bytes);
            upload.next += 1;
            upload.due_ms = (now + PART_MS).min(upload.end_ms);
            if upload.next < avatar_parts(upload.file) {
                return Vec::new();
            }
            if BlobRef::of(&upload.bytes) == Some(upload.file) {
                return self.keep(identity);
            }
        }
        self.withdraw(identity, peer);
        vec![(peer, AvatarAnswer::Refused(AvatarRefusal::Mismatch))]
    }

    /// Keeps the file `identity` has sent whole. Whoever else was sending the same one need not go on.
    fn keep(&mut self, identity: IdentityId) -> Vec<(PeerKey, AvatarAnswer)> {
        let Some(upload) = self.stop_upload(identity) else { return Vec::new() };
        let hash = upload.file.hash;
        if !self.files.contains_key(&hash) {
            self.taken += cost(upload.file);
            self.files.insert(hash, File { bytes: upload.bytes.into(), used: 0 });
        }
        self.use_file(&hash, true);
        let same = |(identity, other): (&IdentityId, &Upload)| (other.file.hash == hash).then_some(*identity);
        let others: Vec<IdentityId> = self.uploads.iter().filter_map(same).collect();
        let others = others.into_iter().filter_map(|identity| self.stop_upload(identity));
        [upload.from].into_iter().chain(others.map(|other| other.from)).map(|to| (to, AvatarAnswer::Have)).collect()
    }

    /// Ends every upload whose parts stopped coming. Gives the sessions to tell so.
    fn expire(&mut self, now: u64) -> Vec<(PeerKey, Hash)> {
        let late = |(identity, upload): (&IdentityId, &Upload)| {
            (upload.due_ms <= now).then_some((*identity, upload.from, upload.file.hash))
        };
        let late: Vec<_> = self.uploads.iter().filter_map(late).collect();
        late.into_iter()
            .map(|(identity, from, hash)| {
                self.withdraw(identity, from);
                (from, hash)
            })
            .collect()
    }

    /// The session has ended.
    pub(super) fn leave(&mut self, identity: IdentityId, peer: PeerKey, now: u64) {
        self.withdraw(identity, peer);
        if let Some(person) = self.people.get_mut(&identity)
            && person.sessions.is_empty()
            && person.left_ms.is_none()
        {
            person.left_ms = Some(now);
            self.left.push_back((now, identity));
        }
        self.forget_people(now);
    }

    /// Forgets the people who left long ago, and those who left first if there are too many. Their files stay until
    /// the room is needed.
    fn forget_people(&mut self, now: u64) {
        while let Some(&(at, identity)) = self.left.front() {
            if self.left.len() <= REMEMBERED && now.saturating_sub(at) < REMEMBERED_MS {
                break;
            }
            self.left.pop_front();
            if self.people.get(&identity).is_some_and(|person| person.left_ms == Some(at))
                && let Some(file) = self.people.remove(&identity).and_then(|person| person.file)
            {
                self.disown(file.hash, identity);
            }
        }
    }

    /// The file for somebody who asked for it, and the session to be asked for it if the node lacks it.
    fn file(&mut self, config: &AvatarConfig, hash: &Hash, now: u64) -> (AvatarFile, Option<PeerKey>) {
        if config.traffic == 0 {
            return (AvatarFile::Missing, None);
        }
        self.credit.refill(config.traffic, now);
        if let Some(file) = self.files.get(hash) {
            let bytes = file.bytes.clone();
            if !self.credit.covers(bytes.len()) {
                return (AvatarFile::Spent, None);
            }
            self.credit.spend(bytes.len());
            self.use_file(hash, true);
            return (AvatarFile::Found(bytes), None);
        }
        // Whoever offered it is asked for it, the one who did so first before the others. One that did not send it when
        // it was asked has to offer it again, and is then the last.
        let coming = self.uploads.values().filter(|upload| upload.asked && upload.file.hash == *hash).count();
        let offers = self.offers.get(hash).into_iter().flatten();
        let ready = offers.take(LOOKED_AT).find_map(|(_, identity)| {
            let person = &self.people[identity];
            let free = !self.uploads.contains_key(identity) && person.asked.left(now);
            Some((*identity, *person.sessions.first().filter(|_| free)?, person.file?))
        });
        let Some((identity, peer, file)) = ready.filter(|_| coming < ASKED) else { return (AvatarFile::Missing, None) };
        // It could not be sent on.
        if !self.credit.covers(file.len as usize) {
            return (AvatarFile::Spent, None);
        }
        if !self.start_upload((identity, peer), file, true, config.room, now) {
            return (AvatarFile::Missing, None);
        }
        self.people.entry(identity).or_default().asked.take(now);
        (AvatarFile::Missing, Some(peer))
    }
}

impl Node {
    /// What the node answers `GET /blobs/<hash>.bin` with (*Blobs of a node* in the docs of `blob.rs` in
    /// [`mv_proto`]). If it lacks the file and a session has offered it, that session is asked to send it, which is an
    /// output like any other.
    ///
    /// `head` is for a `HEAD`, which is sent no body: it costs nothing, and asks nobody for anything.
    pub fn avatar_file(&mut self, hash: &[u8; 32], head: bool, now_ms: u64) -> AvatarFile {
        let now = self.advance(now_ms);
        if head {
            let held = self.avatars.files.get(hash).map(|file| file.bytes.clone());
            return held.map_or(AvatarFile::Missing, AvatarFile::Found);
        }
        let (answer, ask) = self.avatars.file(&self.config.avatars, hash, now);
        if let Some(peer) = ask {
            self.answer_avatar(peer, *hash, AvatarAnswer::Send);
        }
        answer
    }

    /// What the node says of itself to a session that has just signed in.
    pub(super) fn avatars_told(&self) -> NodeToClient {
        // The cache has the exterior drawings too, so it is named also by a node that holds no avatar files.
        let holds = self.config.avatars.traffic > 0;
        let used = holds || self.config.exteriors.traffic > 0;
        NodeToClient::Avatars(NodeAvatars { holds, address: self.config.avatars.address.clone().filter(|_| used) })
    }

    /// Handles [`mv_proto::ClientToNode::AvatarOffer`].
    pub(super) fn offer_avatar(&mut self, peer: PeerKey, file: Option<BlobRef>, now: u64) {
        let Some(identity) = self.sessions.get(&peer).map(|session| session.identity) else { return };
        match file {
            Some(file) => {
                let answer = self.avatars.offer(&self.config.avatars, identity, peer, file, now);
                self.answer_avatar(peer, file.hash, answer);
            }
            None => {
                self.avatars.withdraw(identity, peer);
                if self.avatars.people.get(&identity).is_some_and(|person| person.sessions.is_empty()) {
                    self.avatars.give(identity, None);
                }
            }
        }
    }

    /// Handles [`mv_proto::ClientToNode::AvatarPart`], whose bytes are no more than a part has.
    pub(super) fn take_avatar_part(&mut self, peer: PeerKey, hash: [u8; 32], index: u8, bytes: &[u8], now: u64) {
        let Some(identity) = self.sessions.get(&peer).map(|session| session.identity) else { return };
        for (to, answer) in self.avatars.part(identity, peer, (hash, index), bytes, now) {
            self.answer_avatar(to, hash, answer);
        }
    }

    pub(super) fn tick_avatars(&mut self, now: u64) {
        self.avatars.credit.refill(self.config.avatars.traffic, now);
        for (from, hash) in self.avatars.expire(now) {
            self.answer_avatar(from, hash, AvatarAnswer::Refused(AvatarRefusal::Busy));
        }
    }

    fn answer_avatar(&mut self, to: PeerKey, hash: [u8; 32], answer: AvatarAnswer) {
        if let Some(conn) = self.sessions.get(&to).map(|session| session.conn) {
            self.send(conn, NodeToClient::AvatarAnswer { hash, answer });
        }
    }
}
