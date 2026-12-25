//! Reconcile static, opt-in views only on cell, radius or claim changes.
//! One set of encoded records per occupied cell. A reader queues corner
//! keys, never a copy of the geometry or a backlog of superseded frames.
//!
//! The same records are served by tiles over plain HTTP ([`SkylineTile`]): each tile keeps which corners are
//! in it and the revision of its last change, and its body is put together when it is first asked for after
//! a change, and kept until the next.
//!
//! The exteriors of blocks ([`Drawing`]) are kept beside them, up to [`ExteriorConfig::room`] in all: when that is full a
//! block keeps its preview and has no drawing until its host publishes again. Newer viewers fetch them over HTTP by
//! their names (`exteriors.rs` in [`mv_proto`]), older ones and those who get them nowhere else are sent them here.
//! How often a host may change its own is in `publications.rs`.
use super::avatars::{AvatarFile, Credit};
use super::publications::Publication;
use super::{Cell, ConnId, Node, NodeOutput, NodeToClient, PeerKey};
use mv_identity::IdentityId;
use mv_proto::{District, EXTERIORS_VERSION, Facade, FacadeDelta, SkylineTile};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::{Arc, LazyLock},
};

const PERIOD: u64 = 125;
const TURNS: usize = 8; // 8 x 1024 bytes per period, one turn per reader
const CACHE: usize = 4096;
pub(super) const READERS: usize = 2048;
const VIEW: usize = Facade::VIEW;
const DETAIL: usize = 50;
const DRAWING_BYTES_PER_SECOND: u64 = 16 * 1024;
const VIEWER_BYTES_PER_SECOND: u64 = 4 * 1024;
const RADIUS: i32 = Facade::RADIUS as i32;
const PAD: i32 = Facade::PAD as i32;
type Corner = [i32; 2];

// Visit cells in rings, in the same order for every subscriber.
static OFFSETS: LazyLock<Vec<(i32, i32, i32)>> = LazyLock::new(|| {
    let max = RADIUS + 2 * PAD;
    let mut cells = Vec::new();
    for x in -max..=max {
        for z in -max..=max {
            let d = x * x + z * z;
            if d <= max * max {
                cells.push((d, x, z));
            }
        }
    }
    cells.sort_unstable();
    cells
});

pub(super) struct Record {
    revision: u64,
    pub(super) prefix: Vec<u8>,
    extra: Vec<u8>,
    pub(super) drawing: Option<Drawing>,
}

/// The whole exterior of a block, compressed as its host sent it.
pub(super) struct Drawing {
    pub(super) hash: [u8; 32],
    /// What a viewer of [`EXTERIORS_VERSION`] is told of it, and an older one: nothing if it could not take it.
    announcement: Vec<u8>,
    before: Vec<u8>,
    pub(super) bytes: Arc<[u8]>,
}

impl Drawing {
    fn new(key: Corner, bytes: Vec<u8>) -> Self {
        let hash = *blake3::hash(&bytes).as_bytes();
        let short = bytes.len() <= Facade::EXTERIOR_BYTES_BEFORE;
        Self {
            hash,
            announcement: FacadeDelta::Drawing(key, hash, bytes.len() as u32).encode(),
            before: if short { FacadeDelta::Detail(key, hash).encode() } else { Vec::new() },
            bytes: bytes.into(),
        }
    }

    fn announcement(&self, version: u16) -> &[u8] {
        match version {
            EXTERIORS_VERSION.. => &self.announcement,
            2.. => &self.before,
            _ => &[],
        }
    }
}

/// How a node keeps the exteriors of the blocks it holds claims of, and hands them out.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExteriorConfig {
    /// The most bytes of them to send over HTTP in 30 days, headers not counted. 0 to send none that way. Default 50 GB.
    pub traffic: u64,
    /// The most memory for them, in bytes. Default 32 MB.
    pub room: usize,
}

impl Default for ExteriorConfig {
    fn default() -> Self {
        Self { traffic: 50_000_000_000, room: 32_000_000 }
    }
}

/// The drawings by their names, for whoever fetches one. Blocks that look the same share theirs.
#[derive(Default)]
struct Drawings {
    held: BTreeMap<[u8; 32], (Arc<[u8]>, usize)>,
    /// How many bytes they are.
    taken: usize,
}

impl Drawings {
    /// Another block has this drawing. It takes the bytes of one that is here already.
    fn add(&mut self, drawing: &mut Drawing) {
        let (bytes, blocks) = self.held.entry(drawing.hash).or_insert_with(|| {
            self.taken += drawing.bytes.len();
            (drawing.bytes.clone(), 0)
        });
        *blocks += 1;
        drawing.bytes = bytes.clone();
    }

    fn remove(&mut self, drawing: &Drawing) {
        let Some((bytes, blocks)) = self.held.get_mut(&drawing.hash) else { return };
        *blocks -= 1;
        if *blocks == 0 {
            self.taken -= bytes.len();
            self.held.remove(&drawing.hash);
        }
    }

    /// Whether there is room for this one.
    fn fits(&self, drawing: &Drawing, room: usize) -> bool {
        self.held.contains_key(&drawing.hash) || self.taken + drawing.bytes.len() <= room
    }
}

impl Record {
    /// What a viewer of this version is told of the block's exterior.
    fn announcement(&self, version: u16) -> &[u8] {
        self.drawing.as_ref().map_or(&[], |drawing| drawing.announcement(version))
    }
}

#[derive(Default)]
struct Region {
    records: BTreeMap<Corner, Record>,
}

/// What a tile holds: its corners, the revision of its last change, and its body once asked for.
#[derive(Default)]
struct Tile {
    corners: BTreeSet<Corner>,
    revision: u64,
    body: Option<Arc<[u8]>>,
}

/// What is held of the blocks at these corners.
fn records_at<'a>(
    corners: &'a BTreeSet<Corner>,
    cells: &'a BTreeMap<Cell, Region>,
    sites: &'a BTreeMap<Corner, Cell>,
) -> impl Iterator<Item = &'a Record> {
    corners.iter().filter_map(|key| cells.get(sites.get(key)?)?.records.get(key))
}

/// What the node answers a request for a tile's previews ([`Node::skyline_tile`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TileAnswer {
    /// The tile is as the request's `If-None-Match` says it was: `304`, with no body.
    Unchanged {
        /// The tile's `ETag`, quotes and all.
        etag: String,
    },
    /// The tile as it is now: `200`.
    Body {
        /// The tile's `ETag`, quotes and all.
        etag: String,
        /// The body: see [`SkylineTile`].
        bytes: Arc<[u8]>,
    },
}

#[derive(Default)]
pub(super) struct Skyline {
    /// What every `ETag` of this run of the node begins with, so that one from before a restart never matches.
    boot: u64,
    tiles: BTreeMap<SkylineTile, Tile>,
    /// The tiles in which a block or its drawing changed since their lists were made (`lists.rs`).
    pub(super) unlisted: BTreeSet<SkylineTile>,
    // A building is kept in the cell of its middle, so a large one comes
    // into view when the viewer is as near as with a small one.
    cells: BTreeMap<Cell, Region>,
    sites: BTreeMap<Corner, Cell>,
    revision: u64,
    // One bounding rectangle coalesces changes within a send period.
    dirty: Option<(Cell, Cell)>,
    readers: BTreeMap<PeerKey, Reader>,
    due: BTreeSet<(u64, PeerKey)>,
    ready: VecDeque<PeerKey>,
    next: u64,
    requests: BTreeSet<(u64, PeerKey)>,
    next_drawing: u64,
    drawings: Drawings,
    /// What may still be sent of them over HTTP.
    credit: Credit,
}

#[derive(Default)]
struct Reader {
    requested: Option<(u64, Corner, [u8; 32])>,
    next_drawing: u64,
    version: u16,
    radius: i32,
    // What the first view shows near the viewer and has yet to be sent once,
    // and how much that was. Whatever comes or changes later is not waited
    // for, so nobody can keep a newcomer waiting by changing it again and again.
    awaited: BTreeSet<Corner>,
    nearby: usize,
    arrived: bool,
    center: Option<Cell>,
    sent: BTreeMap<Corner, (u64, bool)>,
    changes: VecDeque<Change>,
    rebuild: bool,
    queued: bool,
    next: u64,
}

enum Change {
    Remove(Corner),
    Send { key: Corner, detail: bool },
}

impl Reader {
    fn schedule(&mut self, peer: PeerKey, due: &mut BTreeSet<(u64, PeerKey)>) {
        if !self.queued {
            due.insert((self.next, peer));
            self.queued = true;
        }
    }

    fn prepare(&mut self, center: Cell, cells: &BTreeMap<Cell, Region>, own: Option<Corner>) {
        self.center = Some(center);
        self.rebuild = false;
        self.changes.clear();
        let first = !self.arrived && self.nearby == 0;
        let mut wanted = BTreeSet::new();
        let mut waiting = VecDeque::new();
        let mut near = VecDeque::new();
        let mut far = VecDeque::new();
        let mut remaining = cells.len();
        let mut detailed = 0;
        let limit = (self.radius + PAD).pow(2);
        let retain = (self.radius + 2 * PAD).pow(2);
        'rings: for &(d, x, z) in OFFSETS.iter() {
            if remaining == 0 || d > retain || wanted.len() == VIEW {
                break;
            }
            let Some(region) = cells.get(&Cell { x: center.x + x, z: center.z + z }) else { continue };
            remaining -= 1;
            for (&key, record) in &region.records {
                if wanted.len() == VIEW {
                    break 'rings;
                }
                let known = self.sent.get(&key);
                if Some(key) == own || (d > limit && known.is_none()) {
                    continue;
                }
                wanted.insert(key);
                let detail = d <= 25
                    && detailed < DETAIL
                    && (!record.extra.is_empty() || !record.announcement(self.version).is_empty());
                if detail {
                    detailed += 1;
                }
                if first && d <= 9 {
                    self.awaited.insert(key);
                }
                if known.is_some_and(|&(version, full)| version == record.revision && (full || !detail)) {
                    continue;
                }
                let queue = match d {
                    _ if self.awaited.contains(&key) => &mut waiting,
                    ..=25 => &mut near,
                    _ => &mut far,
                };
                queue.push_back(Change::Send { key, detail });
            }
        }
        self.awaited.retain(|key| wanted.contains(key));
        if first {
            self.nearby = self.awaited.len().max(1);
        }
        for key in self.sent.keys() {
            if !wanted.contains(key) {
                self.changes.push_back(Change::Remove(*key));
            }
        }
        // Mix the nearest streets and the horizon before filling the rings.
        waiting.append(&mut near);
        let mut near = waiting;
        self.changes.extend(near.drain(..near.len().min(2)));
        self.changes.extend(far.drain(..far.len().min(10)));
        self.changes.extend(near);
        self.changes.extend(far);
    }

    fn batch(&mut self, cells: &BTreeMap<Cell, Region>, sites: &BTreeMap<Corner, Cell>) -> Vec<u8> {
        let mut bytes = Vec::new();
        // Reserve space inside the normal turn for the postcard tag and u8.
        let limit = FacadeDelta::BATCH - if self.arrived { 0 } else { 2 };
        while let Some(change) = self.changes.front() {
            match *change {
                Change::Remove(key) => {
                    let removed = FacadeDelta::Remove(key).encode();
                    if bytes.len() + removed.len() > limit {
                        break;
                    }
                    bytes.extend(removed);
                    self.sent.remove(&key);
                }
                Change::Send { key, detail } => {
                    let site = sites.get(&key).and_then(|cell| cells.get(cell));
                    let Some(record) = site.and_then(|r| r.records.get(&key)) else {
                        self.awaited.remove(&key);
                        self.changes.pop_front();
                        continue;
                    };
                    let same = self.sent.get(&key).is_some_and(|&(v, _)| v == record.revision);
                    let prefix = if same { &[][..] } else { &record.prefix };
                    let extra = if detail { &record.extra[..] } else { &[] };
                    let announcement = if detail { record.announcement(self.version) } else { &[] };
                    if bytes.len() + prefix.len() + extra.len() + announcement.len() > limit {
                        break;
                    }
                    bytes.extend_from_slice(prefix);
                    bytes.extend_from_slice(extra);
                    bytes.extend_from_slice(announcement);
                    self.sent.insert(key, (record.revision, detail));
                    self.awaited.remove(&key);
                }
            }
            self.changes.pop_front();
        }
        if !self.arrived {
            self.arrived = self.awaited.is_empty();
            let percent = 100 * (self.nearby - self.awaited.len()) / self.nearby;
            bytes.extend(FacadeDelta::Arrival(percent as u8).encode());
        }
        bytes
    }
}

impl Skyline {
    pub(super) fn new(boot: u64) -> Self {
        Self { boot, ..Self::default() }
    }

    /// Notes that the preview at `key` came, changed or went, at the current revision.
    fn tile_changed(&mut self, key: Corner, present: bool) {
        let tile = SkylineTile::of(District::of(key[0], key[1]));
        let entry = self.tiles.entry(tile).or_default();
        match present {
            true => entry.corners.insert(key),
            false => entry.corners.remove(&key),
        };
        if entry.corners.is_empty() {
            self.tiles.remove(&tile);
        } else {
            entry.revision = self.revision;
            entry.body = None;
        }
    }

    /// The `ETag` and body of a tile: every silhouette in the order of the corners and then every detail, as
    /// far as [`SkylineTile::MAX_BYTES`] allows. A tile with nothing in it has revision 0 and no bytes.
    fn tile(&mut self, tile: SkylineTile) -> (String, Arc<[u8]>) {
        let etag = |revision: u64| format!("\"{:012x}-{revision}\"", self.boot);
        let Some(entry) = self.tiles.get_mut(&tile) else { return (etag(0), Arc::from(&[][..])) };
        let (cells, sites) = (&self.cells, &self.sites);
        let body = entry.body.get_or_insert_with(|| {
            let records: Vec<&Record> = records_at(&entry.corners, cells, sites).collect();
            let mut bytes = Vec::new();
            for part in records.iter().map(|r| &r.prefix).chain(records.iter().map(|r| &r.extra)) {
                if bytes.len() + part.len() <= SkylineTile::MAX_BYTES {
                    bytes.extend_from_slice(part);
                }
            }
            Arc::from(bytes)
        });
        (etag(entry.revision), body.clone())
    }

    /// What is held of the blocks in a tile, in the order of their corners.
    pub(super) fn records(&self, tile: SkylineTile) -> impl Iterator<Item = &Record> {
        self.tiles.get(&tile).into_iter().flat_map(|entry| records_at(&entry.corners, &self.cells, &self.sites))
    }

    /// Takes so many bytes from what may still be sent over HTTP, if there is that much.
    pub(super) fn pay(&mut self, bytes: usize, traffic: u64, now: u64) -> bool {
        self.credit.refill(traffic, now);
        let covered = self.credit.covers(bytes);
        if covered {
            self.credit.spend(bytes);
        }
        covered
    }

    pub(super) fn request(&mut self, peer: PeerKey, key: Corner, hash: [u8; 32], now: u64) {
        let Some(reader) = self.readers.get_mut(&peer) else { return };
        if !matches!(reader.sent.get(&key), Some((_, true))) || reader.requested.is_some() {
            return;
        }
        let due = now.max(reader.next_drawing);
        reader.requested = Some((due, key, hash));
        self.requests.insert((due, peer));
    }

    pub(super) fn deadline(&self) -> Option<u64> {
        let drawing = self.requests.first().map(|(due, _)| self.next_drawing.max(*due));
        self.preview_deadline().into_iter().chain(drawing).min()
    }

    fn preview_deadline(&self) -> Option<u64> {
        if self.dirty.is_some() { Some(self.next) } else { self.due.first().map(|(t, _)| self.next.max(*t)) }
    }

    /// Whether there was room for this reader.
    pub(super) fn watch(&mut self, peer: PeerKey, radius: u8, version: u16) -> bool {
        if self.readers.len() >= READERS && !self.readers.contains_key(&peer) {
            return false;
        }
        let r = self.readers.entry(peer).or_default();
        r.version = version;
        let radius = i32::from(radius).clamp(1, RADIUS);
        if r.radius != radius {
            r.radius = radius;
            self.moved(peer);
        }
        true
    }

    pub(super) fn moved(&mut self, peer: PeerKey) {
        if let Some(r) = self.readers.get_mut(&peer) {
            r.rebuild = true;
            r.schedule(peer, &mut self.due);
        }
    }

    pub(super) fn forget(&mut self, peer: PeerKey) {
        if let Some(r) = self.readers.remove(&peer) {
            self.due.remove(&(r.next, peer));
            if let Some((due, ..)) = r.requested {
                self.requests.remove(&(due, peer));
            }
            self.ready.retain(|key| *key != peer);
        }
    }

    fn changed(&mut self, cell: Cell) {
        let (lo, hi) = self.dirty.get_or_insert((cell, cell));
        lo.x = lo.x.min(cell.x);
        lo.z = lo.z.min(cell.z);
        hi.x = hi.x.max(cell.x);
        hi.z = hi.z.max(cell.z);
    }

    pub(super) fn clear(&mut self, key: Corner) {
        let Some(cell) = self.sites.remove(&key) else { return };
        let region = self.cells.get_mut(&cell).expect("a site is in its cell");
        if let Some(drawing) = region.records.remove(&key).and_then(|record| record.drawing) {
            self.drawings.remove(&drawing);
        }
        if region.records.is_empty() {
            self.cells.remove(&cell);
        }
        self.changed(cell);
        self.revision += 1;
        self.tile_changed(key, false);
        self.unlisted.insert(SkylineTile::of(District::of(key[0], key[1])));
    }

    fn publish(&mut self, mut facade: Facade, bytes: Vec<u8>, room: usize) {
        let key = facade.bounds.min;
        if facade.parts.is_empty() {
            return self.clear(key);
        }
        let cell = facade.bounds.middle_cell();
        // The same corner with another size may have its middle in another cell.
        if self.sites.get(&key).is_some_and(|old| *old != cell) {
            self.clear(key);
        }
        let old = self.cells.get(&cell).and_then(|r| r.records.get(&key));
        if old.is_none() && self.sites.len() >= CACHE {
            return;
        }
        let extra = if facade.parts.len() > Facade::FAR_BYTES {
            FacadeDelta::Extend(key, facade.parts.split_off(Facade::FAR_BYTES)).encode()
        } else {
            Vec::new()
        };
        let prefix = FacadeDelta::Set(facade).encode();
        let mut drawing = (!bytes.is_empty()).then(|| Drawing::new(key, bytes));
        let same_preview = old.filter(|r| r.prefix == prefix && r.extra == extra);
        if let Some(previous) = same_preview
            && previous.drawing.as_ref().map(|d| d.hash) == drawing.as_ref().map(|d| d.hash)
        {
            return;
        }
        // HTTP tiles carry only the small preview. Keep the cached body and
        // its ETag if only the drawing on the live connection changed.
        let refresh_tile = same_preview.is_none();
        self.revision += 1;
        // What it takes the place of goes first, and makes room for it.
        if let Some(previous) = old.and_then(|r| r.drawing.as_ref()) {
            self.drawings.remove(previous);
        }
        drawing = drawing.filter(|new| self.drawings.fits(new, room));
        if let Some(new) = &mut drawing {
            self.drawings.add(new);
        }
        let record = Record { revision: self.revision, prefix, extra, drawing };
        self.cells.entry(cell).or_default().records.insert(key, record);
        self.sites.insert(key, cell);
        self.changed(cell);
        self.unlisted.insert(SkylineTile::of(District::of(key[0], key[1])));
        if refresh_tile {
            self.tile_changed(key, true);
        }
    }

    /// How many exteriors are held, and how many bytes they are.
    pub(super) fn drawings(&self) -> (usize, usize) {
        (self.drawings.held.len(), self.drawings.taken)
    }

    pub(super) fn tick(&mut self, now: u64) {
        if self.preview_deadline().is_none_or(|at| at > now) {
            return;
        }
        self.next = now.saturating_add(PERIOD);
        if let Some((lo, hi)) = self.dirty.take() {
            for (&peer, r) in &mut self.readers {
                // A move already queues a fresh view. Unrelated edits
                // shouldn't consume a turn or rebuild distant viewers.
                let Some(c) = r.center else { continue };
                let reach = r.radius + 2 * PAD;
                if c.x + reach < lo.x || c.z + reach < lo.z || c.x - reach > hi.x || c.z - reach > hi.z {
                    continue;
                }
                r.rebuild = true;
                r.schedule(peer, &mut self.due);
            }
        }
        while self.ready.len() < TURNS && self.due.first().is_some_and(|(at, _)| *at <= now) {
            let (_, peer) = self.due.pop_first().unwrap();
            self.ready.push_back(peer);
        }
    }
}

/// Whether an `If-None-Match` header names `etag`: one of its tags, weak or strong, or `*`.
fn names(if_none_match: &str, etag: &str) -> bool {
    if_none_match.split(',').map(str::trim).any(|tag| tag == "*" || tag.strip_prefix("W/").unwrap_or(tag) == etag)
}

impl Node {
    /// What the node answers `GET /skyline/<x>/<z>` ([`SkylineTile`]) with: the previews it holds in `tile`, or
    /// that they are unchanged if `if_none_match` (the request's header) names the tile's `ETag`. Quick: a
    /// tile's body is put together once after each change, and an answer shares it.
    pub fn skyline_tile(&mut self, tile: SkylineTile, if_none_match: Option<&str>) -> TileAnswer {
        let (etag, bytes) = self.skyline.tile(tile);
        match if_none_match.is_some_and(|header| names(header, &etag)) {
            true => TileAnswer::Unchanged { etag },
            false => TileAnswer::Body { etag, bytes },
        }
    }

    /// Beyond the limit of readers a viewer gets no previews. It is told that nothing more comes, since it
    /// lets nobody in before every node has said so.
    pub(super) fn watch_skyline(&mut self, conn: ConnId, peer: PeerKey, radius: u8) {
        if !self.skyline.watch(peer, radius, self.sessions[&peer].version) {
            self.send(conn, NodeToClient::Skyline(FacadeDelta::Arrival(100).encode()));
        }
    }

    pub(super) fn publish_facade(&mut self, peer: PeerKey, parts: Vec<u8>, bytes: Vec<u8>) {
        let newer = self.sessions.get(&peer).is_some_and(|session| session.version >= EXTERIORS_VERSION);
        let most = if newer { Facade::EXTERIOR_BYTES } else { Facade::EXTERIOR_BYTES_BEFORE };
        if let Some(owner) = self.claims.get(&peer).map(|claim| claim.owner)
            && Facade::valid_parts(&parts)
            && bytes.len() <= most
        {
            let room = self.config.exteriors.room.saturating_sub(self.skyline.drawings.taken);
            if let Some(new) = self.publications.offer(owner, Publication { parts, bytes }, room, self.now_ms) {
                self.publish(owner, new);
            }
        }
    }

    /// Publishes what had to wait, once its time has come.
    pub(super) fn publish_waiting(&mut self, now: u64) {
        while let Some((owner, new)) = self.publications.next(now) {
            self.publish(owner, new);
        }
    }

    fn publish(&mut self, owner: IdentityId, Publication { parts, bytes }: Publication) {
        let claim = self.claims.host_for(&owner).and_then(|host| self.claims.get(&host));
        let Some(bounds) = claim.map(|claim| claim.bounds) else { return };
        // What waits has its share of the room.
        let room = self.config.exteriors.room.saturating_sub(self.publications.taken());
        self.skyline.publish(Facade { bounds, parts }, bytes, room);
    }

    /// What the node answers `GET /blobs/<hash>.bin` with if that names an exterior it has, or a list of blocks (*Blobs of
    /// a node* in the docs of `blob.rs` in [`mv_proto`]). `head` is for a `HEAD`, which is sent no body and costs nothing.
    pub fn exterior_file(&mut self, hash: &[u8; 32], head: bool, now_ms: u64) -> AvatarFile {
        let now = self.advance(now_ms);
        let drawing = self.skyline.drawings.held.get(hash).map(|(bytes, _)| bytes);
        let Some(bytes) = drawing.or_else(|| self.lists.get(hash)).cloned() else { return AvatarFile::Missing };
        if !head && !self.skyline.pay(bytes.len(), self.config.exteriors.traffic, now) {
            return AvatarFile::Spent;
        }
        AvatarFile::Found(bytes)
    }

    // Coordination and relay go first. A blocked writer costs no preparation
    // and advances no cursor. Its next chance is at the back of the rotation.
    pub(super) fn poll_skyline(&mut self, mut writable: impl FnMut(ConnId) -> bool) -> Option<NodeOutput> {
        let s = &mut self.skyline;
        while let Some(peer) = s.ready.pop_front() {
            let r = s.readers.get_mut(&peer).expect("scheduled reader");
            r.queued = false;
            r.next = s.next;
            let Some(session) = self.sessions.get(&peer) else { continue };
            let Some(center) = session.cell else { continue };
            let conn = session.conn;
            if !writable(conn) || s.dirty.is_some() {
                r.schedule(peer, &mut s.due);
                continue;
            }
            if r.rebuild {
                let own = self.claims.get(&peer).map(|b| b.bounds.min);
                r.prepare(center, &s.cells, own);
            }
            let bytes = r.batch(&s.cells, &s.sites);
            if r.changes.is_empty() {
                // Don't retain a cold arrival's thousand-element queue per viewer.
                r.changes.shrink_to_fit();
            } else {
                r.schedule(peer, &mut s.due);
            }
            if !bytes.is_empty() {
                self.sending(conn);
                return Some(NodeOutput::Send { conn, message: NodeToClient::Skyline(bytes) });
            }
        }
        // One queued key per reader, never a copy of the data. Pace the
        // compressed payload after the first packet, even across idle ticks.
        let now = self.now_ms;
        while s.next_drawing <= now && s.requests.first().is_some_and(|(due, _)| *due <= now) {
            let (_, peer) = s.requests.pop_first()?;
            let r = s.readers.get_mut(&peer)?;
            let (_, key, hash) = r.requested.take()?;
            let Some(session) = self.sessions.get(&peer) else { continue };
            let conn = session.conn;
            let Some(record) = s.sites.get(&key).and_then(|c| s.cells.get(c)).and_then(|c| c.records.get(&key)) else {
                continue;
            };
            // One of whom it was not told of may not ask for it either.
            let told = |d: &&Drawing| !d.announcement(r.version).is_empty();
            let Some(d) = record.drawing.as_ref().filter(told) else { continue };
            if r.sent.get(&key) != Some(&(record.revision, true)) || hash != d.hash || !writable(conn) {
                continue;
            }
            let cost = (d.bytes.len() as u64 + 16) * 1000;
            r.next_drawing = now.saturating_add(cost.div_ceil(VIEWER_BYTES_PER_SECOND));
            s.next_drawing = now.saturating_add(cost.div_ceil(DRAWING_BYTES_PER_SECOND));
            let message = NodeToClient::Exterior(key, d.bytes.to_vec());
            self.sending(conn);
            return Some(NodeOutput::Send { conn, message });
        }
        None
    }
}
