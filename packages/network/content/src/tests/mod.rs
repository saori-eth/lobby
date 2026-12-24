//! Tests that drive [`Content`] message by message with a simulated clock, and tests that wire
//! several machines back to back through a small world that carries their outputs to each other.

use mv_proto::mv_identity::{Bytes32, DevicePublicKey};
use mv_proto::{MANIFEST_VERSION, MAX_AVATAR_FILE_LEN, MAX_BLOB_CHUNKS, ProgramFile};

use super::*;

/// The time the tests start at: a plausible Unix time in milliseconds.
const T: u64 = 1_700_000_000_000;
/// One chunk.
const C: usize = BLOB_CHUNK_LEN;
/// The default [`ContentConfig::backlog_high_bytes`], which is also the low mark of the world's
/// pipes.
const MARK: usize = 64 * 1024;

fn key(n: u8) -> PeerKey {
    DevicePublicKey(Bytes32([n; 32]))
}

/// The host in the message-level tests.
const H: u8 = 1;
/// The visitor in the message-level tests.
const V: u8 = 2;

/// xorshift64*: a fixed stream, so that every run tests the same things.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    fn chance(&mut self, of: usize) -> bool {
        self.below(of) == 0
    }
}

/// `len` bytes that differ for every `seed`.
fn blob(seed: u64, len: usize) -> Vec<u8> {
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut out = vec![0u8; len];
    for word in out.chunks_mut(8) {
        let random = rng.next().to_le_bytes();
        word.copy_from_slice(&random[..word.len()]);
    }
    out
}

fn name(data: &[u8]) -> BlobRef {
    BlobRef::of(data).expect("a test blob is a blob")
}

/// A valid manifest that lists these blobs in this order, of which there is at least one: a
/// program with one file for each.
fn scene(blobs: &[&[u8]]) -> Manifest {
    Manifest::numbered(blobs.iter().map(|data| name(data)).collect())
}

fn encoded(manifest: &Manifest) -> Vec<u8> {
    manifest.encode().expect("a test manifest is valid")
}

fn owned(blobs: &[&[u8]]) -> Vec<Vec<u8>> {
    blobs.iter().map(|data| data.to_vec()).collect()
}

fn drain(content: &mut Content) -> Vec<ContentOutput> {
    std::iter::from_fn(|| content.poll_output()).collect()
}

/// The `blob` messages among the outputs, with the peer each is for.
fn blob_messages(outputs: &[ContentOutput]) -> Vec<(PeerKey, PeerBlob)> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ContentOutput::SendBlob { peer, bytes } => {
                Some((*peer, PeerBlob::decode(bytes).expect("the machine sends what decodes")))
            }
            _ => None,
        })
        .collect()
}

/// The `blob` messages among the outputs, which must all be for `peer`.
fn sent_to(outputs: &[ContentOutput], peer: u8) -> Vec<PeerBlob> {
    blob_messages(outputs)
        .into_iter()
        .map(|(to, message)| {
            assert_eq!(to, key(peer), "a message for another peer");
            message
        })
        .collect()
}

fn events(outputs: &[ContentOutput]) -> Vec<ContentEvent> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ContentOutput::Event(event) => Some(event.clone()),
            _ => None,
        })
        .collect()
}

fn closes(outputs: &[ContentOutput], peer: u8) -> bool {
    outputs.contains(&ContentOutput::CloseLink { peer: key(peer) })
}

fn give(content: &mut Content, from: u8, message: PeerBlob, now: u64) {
    content.blob_received(key(from), &message.encode(), now);
}

fn get(id: u32, blob: BlobRef) -> PeerBlob {
    PeerBlob::Get { id, blob, first: 0 }
}

fn get_hashes(id: u32, blob: BlobRef) -> PeerBlob {
    PeerBlob::GetHashes { id, blob }
}

fn hashes(id: u32, data: &[u8]) -> PeerBlob {
    PeerBlob::Hashes { id, values: chunk_values(data) }
}

fn chunk(id: u32, index: u32, data: &[u8]) -> PeerBlob {
    let start = index as usize * C;
    PeerBlob::Chunk { id, index, data: data[start..(start + C).min(data.len())].to_vec() }
}

/// Every chunk of `data` from `first` on, as the answer to request `id`.
fn chunks(id: u32, first: u32, data: &[u8]) -> Vec<PeerBlob> {
    (first..chunk_count(data)).map(|index| chunk(id, index, data)).collect()
}

fn chunk_count(data: &[u8]) -> u32 {
    name(data).chunk_count()
}

/// A configuration that sends everything at once: no rate to speak of and no backlog mark.
fn unpaced() -> ContentConfig {
    ContentConfig { upload_bytes_per_s: u32::MAX, backlog_high_bytes: u32::MAX, ..ContentConfig::default() }
}

/// A host with this scene in force and the joined visitor `V`, with no outputs pending.
fn host_with(config: ContentConfig, blobs: &[&[u8]]) -> (Content, BlobRef) {
    let mut host = Content::new(config);
    let manifest = host.set_scene(&scene(blobs), owned(blobs), T).expect("the scene is valid");
    host.peer_joined(key(V), T);
    host.visitor_joined(key(V), T);
    assert_eq!(drain(&mut host), vec![ContentOutput::SendScene { peer: key(V), manifest: Some(manifest) }]);
    (host, manifest)
}

/// What an honest host holds, to answer a visitor by hand.
struct Store(BTreeMap<Hash, Vec<u8>>);

impl Store {
    /// A store of this scene: its blobs and its manifest. Returns the manifest's name too.
    fn of(blobs: &[&[u8]]) -> (Self, BlobRef) {
        let manifest = encoded(&scene(blobs));
        let mut store = Self(blobs.iter().map(|data| (name(data).hash, data.to_vec())).collect());
        store.0.insert(name(&manifest).hash, manifest.clone());
        (store, name(&manifest))
    }

    /// The whole answer an honest server gives a request.
    fn answer(&self, request: &PeerBlob) -> Vec<PeerBlob> {
        let held = |blob: &BlobRef| self.0.get(&blob.hash).filter(|data| data.len() == blob.len as usize);
        match request {
            PeerBlob::GetHashes { id, blob } => match held(blob) {
                Some(data) => vec![hashes(*id, data)],
                None => vec![PeerBlob::Missing { id: *id }],
            },
            PeerBlob::Get { id, blob, first } => match held(blob) {
                Some(data) => chunks(*id, *first, data),
                None => vec![PeerBlob::Missing { id: *id }],
            },
            _ => Vec::new(),
        }
    }

    /// Answers everything `visitor` asks of `H`, in order, until it asks nothing more. Returns
    /// every output the visitor produced meanwhile.
    fn feed(&self, visitor: &mut Content, now: u64) -> Vec<ContentOutput> {
        let mut all = Vec::new();
        loop {
            let outputs = drain(visitor);
            let requests = sent_to(&outputs, H);
            all.extend(outputs);
            if requests.is_empty() {
                return all;
            }
            for answer in requests.iter().flat_map(|request| self.answer(request)) {
                give(visitor, H, answer, now);
            }
        }
    }
}

/// A machine that visits `H`, which is joined and has named `manifest`.
fn visitor_with(config: ContentConfig, manifest: Option<BlobRef>) -> Content {
    let mut visitor = Content::new(config);
    visitor.peer_joined(key(H), T);
    visitor.visit_started(key(H), T);
    visitor.scene_received(key(H), manifest, T);
    visitor
}

fn visitor_of(manifest: BlobRef) -> Content {
    visitor_with(ContentConfig::default(), Some(manifest))
}

/// A visitor of `H` that has been given the manifest of this scene and nothing else. Returns
/// what it asked for next.
fn visitor_knowing(config: ContentConfig, blobs: &[&[u8]]) -> (Content, Store, Vec<PeerBlob>) {
    let (store, manifest) = Store::of(blobs);
    let mut visitor = visitor_with(config, Some(manifest));
    let asked = sent_to(&drain(&mut visitor), H);
    assert_eq!(asked, vec![get(0, manifest)], "these tests use a manifest of one chunk");
    for answer in store.answer(&asked[0]) {
        give(&mut visitor, H, answer, T);
    }
    let outputs = drain(&mut visitor);
    assert!(matches!(events(&outputs)[0], ContentEvent::SceneKnown { .. }));
    (visitor, store, sent_to(&outputs, H))
}

// ---------------------------------------------------------------------------------------------
// A person's files
// ---------------------------------------------------------------------------------------------

/// A person who has this file, with the joined peer `V`, who is no visitor of theirs.
fn person_with(config: ContentConfig, file: &[u8]) -> Content {
    let mut person = Content::new(config);
    assert_eq!(person.set_file(PersonFile::Avatar, Some(file.to_vec()), T), Some(name(file)));
    person.peer_joined(key(V), T);
    assert_eq!(drain(&mut person), vec![], "the driver tells others of it, not the machine");
    person
}

/// Somebody who is joined with `H` and wants this file of them. Returns what they asked.
fn wanting(file: BlobRef) -> (Content, Vec<PeerBlob>) {
    let mut content = Content::new(ContentConfig::default());
    content.peer_joined(key(H), T);
    content.want_file(key(H), PersonFile::Avatar, Some(file), T);
    let asked = sent_to(&drain(&mut content), H);
    (content, asked)
}

fn ready(data: &[u8]) -> ContentEvent {
    ContentEvent::FileReady { peer: key(H), file: name(data), data: data.to_vec() }
}

fn missed(data: &[u8]) -> ContentEvent {
    ContentEvent::FileMissed { peer: key(H), file: name(data) }
}

#[test]
fn a_persons_file_is_served_to_whoever_they_are_joined_with_and_nothing_else_is() {
    let (file, other, secret) = (blob(1, 40_000), blob(2, 10), blob(3, 100));
    let mut person = person_with(unpaced(), &file);
    person.set_scene(&scene(&[&secret]), owned(&[&secret]), T).unwrap();
    give(&mut person, V, get_hashes(0, name(&file)), T);
    give(&mut person, V, get(1, name(&file)), T);
    assert_eq!(sent_to(&drain(&mut person), V), [vec![hashes(0, &file)], chunks(1, 0, &file)].concat());
    // Their block's content is for its visitors, and the file has one length.
    give(&mut person, V, get(2, name(&secret)), T);
    give(&mut person, V, get(3, BlobRef { len: 40_001, ..name(&file) }), T);
    let missing = |id| PeerBlob::Missing { id };
    assert_eq!(sent_to(&drain(&mut person), V), [missing(2), missing(3)]);

    // They have another one, or none: the one before is had by whoever heard of it a moment ago.
    assert_eq!(person.set_file(PersonFile::Avatar, Some(other.clone()), T), Some(name(&other)));
    give(&mut person, V, get(4, name(&file)), T);
    give(&mut person, V, get(5, name(&other)), T);
    assert_eq!(sent_to(&drain(&mut person), V), [chunks(4, 0, &file), chunks(5, 0, &other)].concat());
    assert_eq!(person.set_file(PersonFile::Avatar, None, T), None);
    give(&mut person, V, get(6, name(&other)), T);
    assert_eq!(sent_to(&drain(&mut person), V), chunks(6, 0, &other));
    // Not for ever.
    for seed in 0..FILES_BEFORE as u64 {
        assert!(person.own_files[&PersonFile::Avatar].serves(&name(&file)));
        person.set_file(PersonFile::Avatar, Some(blob(10 + seed, 10)), T);
    }
    give(&mut person, V, get(7, name(&file)), T);
    give(&mut person, V, get(8, name(&other)), T);
    assert_eq!(sent_to(&drain(&mut person), V), [vec![missing(7)], chunks(8, 0, &other)].concat());

    // One that is too long, or empty, is none.
    for len in [0, MAX_AVATAR_FILE_LEN as usize + 1] {
        person.set_file(PersonFile::Avatar, Some(file.clone()), T);
        assert_eq!(person.set_file(PersonFile::Avatar, Some(blob(4, len)), T), None);
        assert_eq!(person.own_files[&PersonFile::Avatar].now, None);
    }
    assert_eq!(
        person.set_file(PersonFile::Avatar, Some(blob(4, MAX_AVATAR_FILE_LEN as usize)), T).map(|file| file.len),
        Some(65_536)
    );
}

#[test]
fn a_persons_file_outlives_the_cache_and_is_paid_for_like_any_other_answer() {
    let file = blob(1, 60_000);
    let config = ContentConfig { upload_bytes_per_s: 20_000, cache_budget_bytes: 0, ..ContentConfig::default() };
    let mut person = person_with(config, &file);
    give(&mut person, V, get_hashes(0, name(&file)), T);
    give(&mut person, V, get(1, name(&file)), T);
    let sent = run_host(&mut person, &[V], T, T + 10_000);
    let last = sent.last().expect("it was sent").0;
    assert_eq!(sent.len(), 5);
    assert!((T + 1_000..T + 3_000).contains(&last), "it took {} ms", last - T);
}

#[test]
fn a_file_that_is_wanted_of_a_peer_is_asked_for_checked_and_handed_over_once() {
    // Of one chunk, which its name checks, and of several.
    for len in [10, C, C + 1, 18_300, MAX_AVATAR_FILE_LEN as usize] {
        let file = blob(1, len);
        let (mut content, asked) = wanting(name(&file));
        let store = Store(BTreeMap::from([(name(&file).hash, file.clone())]));
        assert_eq!(asked.len(), if len > C { 2 } else { 1 });
        for answer in asked.iter().flat_map(|request| store.answer(request)) {
            give(&mut content, H, answer, T);
        }
        assert_eq!(drain(&mut content), [ContentOutput::Event(ready(&file))]);
        assert_eq!((content.cache_len(), content.next_deadline_ms()), (0, None), "nothing is left of it");
    }

    // Bytes that are not the file end the link, and nothing is said of the file.
    let file = blob(1, 18_300);
    let (mut content, _) = wanting(name(&file));
    give(&mut content, H, hashes(0, &file), T);
    give(&mut content, H, PeerBlob::Chunk { id: 1, index: 0, data: vec![7; C] }, T);
    let outputs = drain(&mut content);
    assert!(closes(&outputs, H) && events(&outputs).is_empty());
    let (mut content, _) = wanting(name(&file));
    give(&mut content, H, PeerBlob::Hashes { id: 0, values: vec![[7; 32]; 2] }, T);
    assert!(closes(&drain(&mut content), H));

    // Nothing is asked of who is not joined, nor for what nobody may have as a file.
    content.want_file(key(9), PersonFile::Avatar, Some(name(&file)), T);
    content.peer_joined(key(H), T);
    content.want_file(key(H), PersonFile::Avatar, Some(BlobRef { len: MAX_AVATAR_FILE_LEN + 1, ..name(&file) }), T);
    content.want_file(key(H), PersonFile::Avatar, Some(BlobRef { len: 0, ..name(&file) }), T);
    assert_eq!((drain(&mut content), content.next_deadline_ms()), (vec![], None));
}

#[test]
fn a_file_a_peer_does_not_have_or_never_sends_is_missed_once_and_not_asked_for_again() {
    let file = blob(1, 18_300);
    let (mut content, _) = wanting(name(&file));
    give(&mut content, H, PeerBlob::Missing { id: 0 }, T);
    let outputs = drain(&mut content);
    assert_eq!((sent_to(&outputs, H), events(&outputs)), (vec![PeerBlob::Cancel { id: 1 }], vec![missed(&file)]));
    // An older client answers both.
    give(&mut content, H, PeerBlob::Missing { id: 1 }, T);
    content.tick(T + 1_000_000);
    assert_eq!((drain(&mut content), content.next_deadline_ms()), (vec![], None));

    // Wanted again, it is asked for again. This time the peer falls silent halfway.
    let timeout = u64::from(ContentConfig::default().request_timeout_ms);
    let now = T + 1_000_000;
    content.want_file(key(H), PersonFile::Avatar, Some(name(&file)), now);
    assert_eq!(sent_to(&drain(&mut content), H), [get_hashes(2, name(&file)), get(3, name(&file))]);
    give(&mut content, H, hashes(2, &file), now + 5_000);
    give(&mut content, H, chunk(3, 0, &file), now + 9_000);
    assert_eq!(content.next_deadline_ms(), Some(now + 9_000 + timeout));
    content.tick(now + 8_999 + timeout);
    assert_eq!(drain(&mut content), vec![]);
    content.tick(now + 9_000 + timeout);
    let outputs = drain(&mut content);
    assert_eq!((sent_to(&outputs, H), events(&outputs)), (vec![PeerBlob::Cancel { id: 3 }], vec![missed(&file)]));
    // What comes too late is dropped, and breaks nothing.
    give(&mut content, H, chunk(3, 1, &file), now + 10_000 + timeout);
    assert_eq!((drain(&mut content), content.next_deadline_ms()), (vec![], None));

    // Nothing is said of a file whose peer is gone.
    let (mut content, _) = wanting(name(&file));
    content.peer_left(key(H), T);
    assert_eq!((drain(&mut content), content.next_deadline_ms()), (vec![], None));
}

#[test]
fn a_file_that_is_wanted_in_place_of_another_leaves_nothing_of_the_one_before() {
    let (old, new) = (blob(1, 18_300), blob(2, 20_000));
    let (mut content, _) = wanting(name(&old));
    give(&mut content, H, hashes(0, &old), T);
    content.want_file(key(H), PersonFile::Avatar, Some(name(&old)), T);
    assert_eq!(drain(&mut content), vec![], "it is on its way already");
    content.want_file(key(H), PersonFile::Avatar, Some(name(&new)), T);
    let asked = [PeerBlob::Cancel { id: 1 }, get_hashes(2, name(&new)), get(3, name(&new))];
    assert_eq!(sent_to(&drain(&mut content), H), asked);
    give(&mut content, H, chunk(1, 0, &old), T);
    for answer in [vec![hashes(2, &new)], chunks(3, 0, &new)].concat() {
        give(&mut content, H, answer, T);
    }
    assert_eq!(drain(&mut content), [ContentOutput::Event(ready(&new))]);
    // Taken back before it has come.
    content.want_file(key(H), PersonFile::Avatar, Some(name(&old)), T);
    content.want_file(key(H), PersonFile::Avatar, None, T);
    assert_eq!(sent_to(&drain(&mut content), H)[2..], [PeerBlob::Cancel { id: 4 }, PeerBlob::Cancel { id: 5 }]);
    assert_eq!(content.next_deadline_ms(), None);
}

#[test]
fn a_file_and_a_scene_of_the_same_peer_do_not_wait_for_each_other() {
    // Six blobs, of which four are asked for at once: the file has the next room there is.
    let blobs: Vec<Vec<u8>> = (1..7).map(|seed| blob(seed, 100)).collect();
    let listed: Vec<&[u8]> = blobs.iter().map(Vec::as_slice).collect();
    let file = blob(9, 18_300);
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &listed);
    assert_eq!(asked.len(), 4);
    visitor.want_file(key(H), PersonFile::Avatar, Some(name(&file)), T);
    give(&mut visitor, H, chunk(1, 0, &blobs[0]), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), []);
    give(&mut visitor, H, chunk(2, 0, &blobs[1]), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), [get_hashes(5, name(&file)), get(6, name(&file))]);

    // The host does not have the file: the scene goes on.
    give(&mut visitor, H, chunk(3, 0, &blobs[2]), T);
    give(&mut visitor, H, chunk(4, 0, &blobs[3]), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), [get(7, name(&blobs[4])), get(8, name(&blobs[5]))]);
    give(&mut visitor, H, PeerBlob::Missing { id: 5 }, T);
    give(&mut visitor, H, PeerBlob::Missing { id: 6 }, T);
    give(&mut visitor, H, chunk(7, 0, &blobs[4]), T);
    let seen = events(&drain(&mut visitor));
    assert!(
        seen.contains(&missed(&file))
            && seen.contains(&ContentEvent::BlobReady { host: key(H), blob: name(&blobs[4]) })
    );

    // The host does not have a blob of its scene, so nothing more of that is asked for: the file is.
    give(&mut visitor, H, PeerBlob::Missing { id: 8 }, T);
    drain(&mut visitor);
    visitor.want_file(key(H), PersonFile::Avatar, Some(name(&file)), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), [get_hashes(9, name(&file)), get(10, name(&file))]);
    // The visit ends and takes no request for the file along.
    visitor.visit_over(key(H), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), []);
    for answer in [vec![hashes(9, &file)], chunks(10, 0, &file)].concat() {
        give(&mut visitor, H, answer, T);
    }
    assert_eq!(events(&drain(&mut visitor)), [ready(&file)]);
}

/// Whom each chunk was sent to and for which of their requests, in the order they were sent.
fn sent_in_order(sent: &[(u64, PeerKey, PeerBlob)]) -> Vec<(PeerKey, u32)> {
    sent.iter()
        .filter_map(|(_, to, message)| match message {
            PeerBlob::Chunk { id, .. } => Some((*to, *id)),
            _ => None,
        })
        .collect()
}

#[test]
fn a_person_has_a_file_of_each_kind_and_a_mount_is_refused_by_its_length() {
    let (mount, looks) = (blob(1, 3_000), blob(2, 18_300));
    let mut person = person_with(unpaced(), &looks);
    assert_eq!(person.set_file(PersonFile::Mount, Some(mount.clone()), T), Some(name(&mount)));
    give(&mut person, V, get(0, name(&looks)), T);
    give(&mut person, V, get(1, name(&mount)), T);
    assert_eq!(sent_to(&drain(&mut person), V), [chunks(0, 0, &looks), chunks(1, 0, &mount)].concat());
    // To take off one leaves the other.
    person.set_file(PersonFile::Mount, None, T);
    assert_eq!(person.own_files[&PersonFile::Avatar].now, Some(name(&looks)));

    let long = blob(3, 4_097);
    assert_eq!(person.set_file(PersonFile::Mount, Some(long.clone()), T), None);
    assert_eq!(person.set_file(PersonFile::Mount, Some(blob(4, 4_096)), T), Some(name(&blob(4, 4_096))));
    let mut content = Content::new(ContentConfig::default());
    content.peer_joined(key(H), T);
    content.want_file(key(H), PersonFile::Mount, Some(name(&long)), T);
    assert_eq!((drain(&mut content), content.next_deadline_ms()), (vec![], None));
}

#[test]
fn what_somebody_rides_is_asked_for_before_their_looks_and_costs_nothing_that_has_come_of_them() {
    let (mount, looks) = (blob(1, 3_000), blob(2, 60_000));
    let mount_ready = ContentEvent::FileReady { peer: key(H), file: name(&mount), data: mount.clone() };
    // Both at once.
    let mut content = Content::new(ContentConfig::default());
    content.peer_joined(key(H), T);
    content.want_file(key(H), PersonFile::Mount, Some(name(&mount)), T);
    content.want_file(key(H), PersonFile::Avatar, Some(name(&looks)), T);
    let asked = [get(0, name(&mount)), get_hashes(1, name(&looks)), get(2, name(&looks))];
    assert_eq!(sent_to(&drain(&mut content), H), asked);

    // The looks were asked for first, and a chunk of them has come when the person mounts.
    let (mut content, _) = wanting(name(&looks));
    give(&mut content, H, hashes(0, &looks), T);
    give(&mut content, H, chunk(1, 0, &looks), T);
    content.want_file(key(H), PersonFile::Mount, Some(name(&mount)), T);
    let again = PeerBlob::Get { id: 3, blob: name(&looks), first: 1 };
    assert_eq!(sent_to(&drain(&mut content), H), [PeerBlob::Cancel { id: 1 }, get(2, name(&mount)), again]);
    // One was on its way already: it is dropped, and breaks nothing.
    give(&mut content, H, chunk(1, 1, &looks), T);
    give(&mut content, H, chunk(2, 0, &mount), T);
    assert_eq!(events(&drain(&mut content)), [mount_ready]);
    for answer in chunks(3, 1, &looks) {
        give(&mut content, H, answer, T);
    }
    assert_eq!(events(&drain(&mut content)), [ready(&looks)]);

    // Before anything of them has come, their values are asked for again as well.
    let (mut content, _) = wanting(name(&looks));
    content.want_file(key(H), PersonFile::Mount, Some(name(&mount)), T);
    let given_up = [PeerBlob::Cancel { id: 0 }, PeerBlob::Cancel { id: 1 }];
    let asked = [get(2, name(&mount)), get_hashes(3, name(&looks)), get(4, name(&looks))];
    assert_eq!(sent_to(&drain(&mut content), H), [&given_up[..], &asked].concat());
    // The mount is not to be had: the looks are not given up for it.
    give(&mut content, H, PeerBlob::Missing { id: 2 }, T);
    for answer in [vec![hashes(3, &looks)], chunks(4, 0, &looks)].concat() {
        give(&mut content, H, answer, T);
    }
    let missed = ContentEvent::FileMissed { peer: key(H), file: name(&mount) };
    assert_eq!(events(&drain(&mut content)), [missed, ready(&looks)]);
    assert_eq!(content.next_deadline_ms(), None);
}

#[test]
fn a_mount_is_sent_before_everybodys_looks_and_once_on_each_link_alone() {
    let (mount, other, looks) = (blob(1, 4_096), blob(3, 4_096), blob(2, MAX_AVATAR_FILE_LEN as usize));
    let config = ContentConfig { upload_bytes_per_s: 128 * 1024, ..ContentConfig::default() };
    let mut person = Content::new(config);
    person.set_file(PersonFile::Avatar, Some(looks.clone()), T);
    person.set_file(PersonFile::Mount, Some(mount.clone()), T);
    let peers = [1, 2, 3];
    for peer in peers {
        person.peer_joined(key(peer), T);
        give(&mut person, peer, get(0, name(&looks)), T);
        give(&mut person, peer, get(1, name(&looks)), T);
    }
    // A fourth comes for the mount alone, when more than ten chunks wait, of an eighth of a second each.
    drain(&mut person);
    person.peer_joined(key(4), T);
    give(&mut person, 4, get(0, name(&mount)), T + 50);
    let sent = run_host(&mut person, &[1, 2, 3, 4], T + 50, T + 1_000);
    let place = |sent: &[(u64, PeerKey, PeerBlob)], of: (PeerKey, u32)| {
        sent_in_order(sent).iter().position(|sent| *sent == of).expect("it was sent")
    };
    assert_eq!(place(&sent, (key(4), 0)), 0, "{:?}", sent_in_order(&sent));

    // Asked for again and again it waits for everybody else each time, and what they ride now goes first again.
    give(&mut person, 4, get(1, name(&mount)), T + 1_000);
    give(&mut person, 4, get(2, name(&mount)), T + 1_000);
    let sent = run_host(&mut person, &[1, 2, 3, 4], T + 1_000, T + 2_000);
    assert_eq!(place(&sent, (key(4), 2)) - place(&sent, (key(4), 1)), 4, "{:?}", sent_in_order(&sent));
    person.set_file(PersonFile::Mount, Some(other.clone()), T + 2_000);
    give(&mut person, 4, get(3, name(&other)), T + 2_000);
    let sent = run_host(&mut person, &[1, 2, 3, 4], T + 2_000, T + 3_000);
    assert_eq!(place(&sent, (key(4), 3)), 0, "{:?}", sent_in_order(&sent));
}

#[test]
fn a_crowd_that_meets_at_once_all_come_to_have_each_others_files() {
    // Twelve people with files as large as a sculpted avatar and a mount, who each send no more than a megabit a
    // second.
    const N: usize = 12;
    let config = ContentConfig { upload_bytes_per_s: 128 * 1024, ..ContentConfig::default() };
    let mut world = World::new(&[config; N]);
    let looks: Vec<Vec<u8>> = (0..N as u64).map(|seed| blob(seed + 1, 18_300)).collect();
    let mounts: Vec<Vec<u8>> = (0..N as u64).map(|seed| blob(seed + 101, 4_096)).collect();
    for ((machine, looks), mount) in world.machines.iter_mut().zip(&looks).zip(&mounts) {
        machine.set_file(PersonFile::Avatar, Some(looks.clone()), T);
        machine.set_file(PersonFile::Mount, Some(mount.clone()), T);
    }
    let pairs = || (0..N).flat_map(|a| (0..N).map(move |b| (a, b))).filter(|(a, b)| a != b);
    for (a, b) in pairs() {
        world.shape(a, b, Some(250_000), 40, 40);
        if a < b {
            world.link(a, b);
        }
    }
    for (a, b) in pairs() {
        world.machines[a].want_file(wkey(b), PersonFile::Mount, Some(name(&mounts[b])), world.now);
        world.machines[a].want_file(wkey(b), PersonFile::Avatar, Some(name(&looks[b])), world.now);
    }
    world.pump();
    let have = |world: &World, files: &[Vec<u8>]| {
        pairs().all(|(a, b)| {
            let came = ContentEvent::FileReady { peer: wkey(b), file: name(&files[b]), data: files[b].clone() };
            world.events[a].contains(&came)
        })
    };
    let ridden = world.run_until(5_000, |world| have(world, &mounts));
    let seen = ridden + world.run_until(5_000, |world| have(world, &looks));
    // Eleven mounts are 45 kB, and eleven avatars 201 kB.
    assert!(ridden < 700 && seen < 2_800, "the mounts took {ridden} ms and everything {seen} ms");
    for (a, b) in pairs() {
        assert_eq!(world.chunk_bytes(b, a), looks[b].len() + mounts[b].len(), "every byte is sent once");
    }
    assert_eq!(world.closed, vec![]);
}

// ---------------------------------------------------------------------------------------------
// The driver's store
// ---------------------------------------------------------------------------------------------

/// How long the store may say nothing in these tests.
const WAIT: u64 = 1_000;

fn with_store() -> ContentConfig {
    ContentConfig { recall_wait_ms: WAIT as u32, ..ContentConfig::default() }
}

fn wanted(content: &mut Content) -> Vec<StoreRequest> {
    std::iter::from_fn(|| content.poll_store()).collect()
}

fn recall(blobs: &[BlobRef]) -> StoreRequest {
    StoreRequest::Recall { host: key(H), blobs: blobs.to_vec() }
}

fn keep(blob: BlobRef) -> StoreRequest {
    StoreRequest::Keep { host: key(H), blob }
}

/// Answers what `visitor` asks of its driver's store from what `kept` holds, and what it asks of `H`
/// from what `host` holds, until it asks nothing more. Returns every output and every other request
/// to the store.
fn settle(
    visitor: &mut Content,
    kept: &BTreeMap<Hash, Vec<u8>>,
    host: &Store,
) -> (Vec<ContentOutput>, Vec<StoreRequest>) {
    let (mut outputs, mut requests) = (Vec::new(), Vec::new());
    loop {
        outputs.extend(host.feed(visitor, T));
        let asked = wanted(visitor);
        if asked.is_empty() {
            return (outputs, requests);
        }
        for request in asked {
            match request {
                StoreRequest::Recall { host, blobs } => {
                    for blob in blobs {
                        visitor.recalled(host, &blob.hash, kept.get(&blob.hash).cloned(), T);
                    }
                }
                other => requests.push(other),
            }
        }
    }
}

#[test]
fn a_driver_that_names_no_store_is_never_asked_for_it() {
    let blobs = [blob(1, 10), blob(2, 40_000)];
    let (store, manifest) = Store::of(&[&blobs[0], &blobs[1]]);
    let mut visitor = visitor_of(manifest);
    let outputs = store.feed(&mut visitor, T);
    assert!(events(&outputs).contains(&ContentEvent::SceneComplete { host: key(H) }));
    assert_eq!(wanted(&mut visitor), []);
}

#[test]
fn the_store_is_asked_before_the_host_and_for_all_the_blobs_at_once() {
    let blobs = [blob(1, 10), blob(2, 20), blob(3, 30)];
    let (store, manifest) = Store::of(&[&blobs[0], &blobs[1], &blobs[2]]);
    let mut visitor = visitor_with(with_store(), Some(manifest));
    assert_eq!(drain(&mut visitor), [], "the host is asked nothing yet");
    assert_eq!(wanted(&mut visitor), [recall(&[manifest])]);
    assert_eq!(visitor.next_deadline_ms(), Some(T + WAIT));

    // Not kept: the host is asked at the same moment.
    visitor.recalled(key(H), &manifest.hash, None, T);
    assert_eq!(sent_to(&drain(&mut visitor), H), [get(0, manifest)]);
    give(&mut visitor, H, chunk(0, 0, &store.0[&manifest.hash]), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), []);
    let names: Vec<BlobRef> = blobs.iter().map(|data| name(data)).collect();
    assert_eq!(wanted(&mut visitor), [keep(manifest), recall(&names)]);

    // Each answer stands for itself: what is not kept is asked of the host while the others wait.
    visitor.recalled(key(H), &names[1].hash, None, T);
    assert_eq!(sent_to(&drain(&mut visitor), H), [get(1, names[1])]);
    visitor.recalled(key(H), &names[2].hash, Some(blobs[2].clone()), T);
    let ready = ContentEvent::BlobReady { host: key(H), blob: names[2] };
    assert_eq!(events(&drain(&mut visitor))[0], ready);
    visitor.recalled(key(H), &names[0].hash, None, T);
    assert_eq!(sent_to(&drain(&mut visitor), H), [get(2, names[0])]);
    give(&mut visitor, H, chunk(1, 0, &blobs[1]), T);
    give(&mut visitor, H, chunk(2, 0, &blobs[0]), T);
    assert_eq!(events(&drain(&mut visitor)).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    // What came from the store is not given to it again.
    assert_eq!(wanted(&mut visitor), [keep(names[1]), keep(names[0])]);
    assert_eq!(visitor.next_deadline_ms(), None);
}

#[test]
fn a_returning_visitor_asks_the_host_for_nothing_but_what_changed() {
    let (one, two, three) = (blob(1, 10), blob(2, 50_000), blob(3, 40_000));
    let (store, manifest) = Store::of(&[&one, &two]);
    let old = manifest;
    let mut first = visitor_with(with_store(), Some(manifest));
    let (_, keeps) = settle(&mut first, &BTreeMap::new(), &store);
    assert_eq!(keeps, [keep(manifest), keep(name(&one)), keep(name(&two))]);

    // The next time nothing has changed: not one message goes to the host, and nothing is kept anew.
    let mut kept = store.0.clone();
    let mut again = visitor_with(with_store(), Some(manifest));
    let (outputs, keeps) = settle(&mut again, &kept, &store);
    assert_eq!((sent(&outputs), keeps), (vec![], vec![]));
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    assert_eq!(again.blob(&name(&two).hash), Some(two.as_slice()));

    // One file has changed: the manifest and that file are fetched.
    let (changed, manifest) = Store::of(&[&one, &three]);
    let mut after = visitor_with(with_store(), Some(manifest));
    let (outputs, keeps) = settle(&mut after, &kept, &changed);
    let three = name(&three);
    assert_eq!(sent(&outputs), [get(0, manifest), get_hashes(1, three), get(2, three)]);
    assert_eq!(keeps, [keep(manifest), keep(three)]);

    // Within one life of the machine the cache answers, and the store hears that it is in use.
    kept.clear();
    again.visit_over(key(H), T);
    again.visit_started(key(H), T);
    let (outputs, uses) = settle(&mut again, &kept, &store);
    assert_eq!(sent(&outputs), []);
    let used = |blob| StoreRequest::Used { host: key(H), blob };
    assert_eq!(uses, [used(old), used(name(&one)), used(name(&two))]);
}

#[test]
fn only_what_a_host_has_sent_itself_is_kept_for_it() {
    let (secret, own) = (blob(1, 50_000), blob(2, 10));
    let (first, shown) = Store::of(&[&secret]);
    let mut visitor = visitor_with(with_store(), Some(shown));
    settle(&mut visitor, &BTreeMap::new(), &first);

    // Another host lists a file of the first one's block beside a file of its own. The cache has the first,
    // so that host is not asked for it; the store must not come to hold it under that host's name, or
    // the host would go on not being asked after this machine is gone.
    let (second, listing) = Store::of(&[&secret, &own]);
    let encoded = second.0[&listing.hash].clone();
    let other = key(3);
    visitor.peer_joined(other, T);
    visitor.visit_started(other, T);
    visitor.scene_received(other, Some(listing), T);
    visitor.recalled(other, &listing.hash, None, T);
    give(&mut visitor, 3, chunk(0, 0, &encoded), T);
    visitor.recalled(other, &name(&own).hash, None, T);
    give(&mut visitor, 3, chunk(1, 0, &own), T);
    assert!(events(&drain(&mut visitor)).contains(&ContentEvent::SceneComplete { host: other }));
    let asked = |blob| StoreRequest::Recall { host: other, blobs: vec![blob] };
    let kept = |blob| StoreRequest::Keep { host: other, blob };
    let used = StoreRequest::Used { host: other, blob: name(&secret) };
    assert_eq!(
        wanted(&mut visitor),
        [asked(listing), kept(listing), used.clone(), asked(name(&own)), kept(name(&own))]
    );

    // The same where the store was asked first, and the cache came to hold the blob meanwhile.
    let mut visitor = visitor_with(with_store(), Some(shown));
    visitor.peer_joined(other, T);
    visitor.visit_started(other, T);
    visitor.scene_received(other, Some(listing), T);
    visitor.recalled(other, &listing.hash, Some(encoded), T);
    visitor.recalled(other, &name(&own).hash, None, T);
    drain(&mut visitor);
    wanted(&mut visitor);
    visitor.recalled(key(H), &shown.hash, None, T);
    settle(&mut visitor, &BTreeMap::new(), &first);
    visitor.recalled(other, &name(&secret).hash, None, T);
    let requests = wanted(&mut visitor);
    assert!(requests.contains(&used) && !requests.contains(&kept(name(&secret))), "{requests:?}");
}

#[test]
fn bytes_from_the_store_that_are_not_the_blob_are_dropped_and_the_blob_is_fetched() {
    let (one, two) = (blob(1, 10), blob(2, 50_000));
    let (store, manifest) = Store::of(&[&one, &two]);
    let encoded = store.0[&manifest.hash].clone();
    // Other bytes, one bit, too few, too many and none at all.
    let mut flipped = two.clone();
    flipped[40_000] ^= 1;
    let wrong = [one.clone(), flipped, two[..49_999].to_vec(), [two.as_slice(), &[0]].concat(), vec![]];
    for bytes in wrong {
        let mut visitor = visitor_with(with_store(), Some(manifest));
        let mut kept = store.0.clone();
        kept.insert(name(&two).hash, bytes);
        let (outputs, requests) = settle(&mut visitor, &kept, &store);
        assert_eq!(requests, [StoreRequest::Discard { host: key(H), blob: name(&two) }, keep(name(&two))]);
        assert_eq!(sent(&outputs), [get_hashes(0, name(&two)), get(1, name(&two))]);
        assert!(!closes(&outputs, H), "the host did nothing");
        assert_eq!(visitor.blob(&name(&two).hash), Some(two.as_slice()));
    }
    // The same for the manifest.
    let mut visitor = visitor_with(with_store(), Some(manifest));
    let kept = BTreeMap::from([(manifest.hash, one.clone())]);
    let (outputs, requests) = settle(&mut visitor, &kept, &store);
    assert_eq!(requests[0], StoreRequest::Discard { host: key(H), blob: manifest });
    assert_eq!(sent(&outputs)[0], get(0, manifest));
    assert_eq!(visitor.blob(&manifest.hash), Some(encoded.as_slice()));
    assert!(matches!(events(&outputs)[0], ContentEvent::SceneKnown { .. }));
}

#[test]
fn a_store_that_hangs_costs_one_wait_and_is_asked_again_once_it_has_answered() {
    let (one, two) = (blob(1, 10), blob(2, 20));
    let (store, manifest) = Store::of(&[&one, &two]);
    let mut visitor = visitor_with(with_store(), Some(manifest));
    assert_eq!(wanted(&mut visitor), [recall(&[manifest])]);
    visitor.tick(T + WAIT - 1);
    assert_eq!(drain(&mut visitor), []);
    visitor.tick(T + WAIT);
    assert_eq!(sent_to(&drain(&mut visitor), H), [get(0, manifest)]);

    // The blobs are asked of the host at once, and so is the block of another host.
    give(&mut visitor, H, chunk(0, 0, &store.0[&manifest.hash]), T + WAIT);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), [get(1, name(&one)), get(2, name(&two))]);
    assert_eq!(wanted(&mut visitor), [keep(manifest)], "it is still told what to keep");
    visitor.peer_joined(key(3), T + WAIT);
    visitor.visit_started(key(3), T + WAIT);
    let other = name(&blob(9, 90));
    visitor.scene_received(key(3), Some(other), T + WAIT);
    assert_eq!(sent_to(&drain(&mut visitor), 3), [get(0, other)]);

    // Its answer comes at last: nobody waits for it any more, and the next block is asked of it.
    visitor.recalled(key(H), &manifest.hash, Some(store.0[&manifest.hash].clone()), T + 5_000);
    assert_eq!((drain(&mut visitor), wanted(&mut visitor)), (vec![], vec![]));
    visitor.scene_received(key(3), Some(name(&blob(8, 80))), T + 5_000);
    assert_eq!(sent_to(&drain(&mut visitor), 3), [PeerBlob::Cancel { id: 0 }]);
    assert_eq!(wanted(&mut visitor).len(), 1);

    // As long as it goes on answering somebody, nobody gives it up before the second wait is over.
    visitor.recalled(key(H), &manifest.hash, None, T + 5_900);
    visitor.tick(T + 6_000);
    assert_eq!(drain(&mut visitor), []);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 6_900));
}

#[test]
fn a_store_that_answers_slowly_holds_a_block_back_for_two_waits_at_most() {
    let blobs: Vec<Vec<u8>> = (1..=9).map(|seed| blob(seed, 10)).collect();
    let (store, manifest) = Store::of(&blobs.iter().map(Vec::as_slice).collect::<Vec<_>>());
    let mut visitor = visitor_with(with_store(), Some(manifest));
    visitor.recalled(key(H), &manifest.hash, Some(store.0[&manifest.hash].clone()), T);
    let answer = |visitor: &mut Content, at: usize, now: u64| {
        visitor.recalled(key(H), &name(&blobs[at]).hash, Some(blobs[at].clone()), now);
    };
    // One blob comes back just before each wait is over.
    answer(&mut visitor, 0, T + 900);
    visitor.tick(T + 1_800);
    answer(&mut visitor, 1, T + 1_800);
    assert_eq!(sent_to(&drain(&mut visitor), H), []);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 2 * WAIT));
    visitor.tick(T + 2 * WAIT);
    let rest: Vec<PeerBlob> = (2..6).map(|at| get(at as u32 - 2, name(&blobs[at]))).collect();
    assert_eq!(sent_to(&drain(&mut visitor), H), rest, "the host is asked, four at a time");
}

#[test]
fn one_host_cannot_have_the_store_waited_for_in_anothers_name() {
    let (_, manifest) = Store::of(&[&blob(1, 10)]);
    let mut visitor = visitor_with(with_store(), Some(manifest));
    visitor.peer_joined(key(3), T);
    visitor.visit_started(key(3), T);
    // The read of `H`'s manifest hangs. The other host names one scene after another, and a driver that
    // knows without a look that it keeps none of them says so each time.
    for step in 1..=3 {
        let now = T + 900 * step;
        visitor.tick(now.min(T + 2 * WAIT));
        let other = name(&blob(9, 100 + step as usize));
        visitor.scene_received(key(3), Some(other), now);
        visitor.recalled(key(3), &other.hash, None, now);
    }
    assert!(blob_messages(&drain(&mut visitor)).contains(&(key(H), get(0, manifest))));
}

#[test]
fn what_is_recalled_for_one_scene_is_not_waited_for_in_the_next() {
    let (one, two) = (blob(1, 10), blob(2, 20));
    let (store, old) = Store::of(&[&one]);
    let (_, new) = Store::of(&[&two]);
    let mut visitor = visitor_with(with_store(), Some(old));
    visitor.scene_received(key(H), Some(new), T + 10);
    assert_eq!(wanted(&mut visitor), [recall(&[old]), recall(&[new])]);
    visitor.recalled(key(H), &old.hash, Some(store.0[&old.hash].clone()), T + 20);
    assert_eq!((drain(&mut visitor), wanted(&mut visitor)), (vec![], vec![]), "the answer is nobody's");
    assert_eq!(visitor.cache_len(), 0);
    visitor.recalled(key(H), &new.hash, None, T + 20);
    assert_eq!(sent_to(&drain(&mut visitor), H), [get(0, new)]);

    // A visit that ends takes what it waited for along, and there is nothing left to do for it.
    let mut visitor = visitor_with(with_store(), Some(old));
    visitor.visit_over(key(H), T);
    assert_eq!((drain(&mut visitor), visitor.next_deadline_ms()), (vec![], None));
}

// ---------------------------------------------------------------------------------------------
// Hosting: the pointer
// ---------------------------------------------------------------------------------------------

#[test]
fn a_peer_is_sent_the_scene_when_it_is_joined_and_a_visitor_whichever_comes_first() {
    let data = blob(1, 10);
    let mut host = Content::new(ContentConfig::default());
    let manifest = host.set_scene(&scene(&[&data]), vec![data.clone()], T).unwrap();
    assert_eq!(host.scene(), Some(manifest));
    assert_eq!(drain(&mut host), vec![], "nobody to tell yet");
    let scene_for = |peer| vec![ContentOutput::SendScene { peer: key(peer), manifest: Some(manifest) }];

    // Joined first, then a visitor.
    host.peer_joined(key(2), T);
    assert_eq!(drain(&mut host), vec![], "a joined peer that is no visitor is told nothing");
    host.visitor_joined(key(2), T);
    assert_eq!(drain(&mut host), scene_for(2));

    // A visitor first, then joined.
    host.visitor_joined(key(3), T);
    assert_eq!(drain(&mut host), vec![]);
    host.peer_joined(key(3), T);
    assert_eq!(drain(&mut host), scene_for(3));

    // Each time the two come to hold again: the link opens again, the peer visits again.
    host.peer_left(key(2), T);
    host.peer_joined(key(2), T);
    assert_eq!(drain(&mut host), scene_for(2));
    host.visitor_left(key(3), T);
    assert_eq!(drain(&mut host), vec![], "nothing is sent when a visit ends");
    host.visitor_joined(key(3), T);
    assert_eq!(drain(&mut host), scene_for(3));

    // Told twice of the same visitor, it sends nothing more.
    host.visitor_joined(key(3), T);
    assert_eq!(drain(&mut host), vec![]);
}

#[test]
fn a_host_names_none_without_a_scene_and_names_every_change_to_its_joined_visitors() {
    let (one, two) = (blob(1, 10), blob(2, 20));
    let mut host = Content::new(ContentConfig::default());
    host.peer_joined(key(2), T);
    host.visitor_joined(key(2), T);
    assert_eq!(drain(&mut host), vec![ContentOutput::SendScene { peer: key(2), manifest: None }]);
    // A visitor that is not joined and a joined peer that is no visitor are told nothing.
    host.visitor_joined(key(3), T);
    host.peer_joined(key(4), T);
    assert_eq!(drain(&mut host), vec![]);

    let first = host.set_scene(&scene(&[&one]), vec![one.clone()], T).unwrap();
    assert_eq!(drain(&mut host), vec![ContentOutput::SendScene { peer: key(2), manifest: Some(first) }]);

    // The same manifest again is no change.
    assert_eq!(host.set_scene(&scene(&[&one]), vec![one.clone()], T), Ok(first));
    assert_eq!(host.set_scene(&scene(&[&one]), vec![], T), Ok(first));
    assert_eq!(drain(&mut host), vec![]);

    let second = host.set_scene(&scene(&[&two, &one]), vec![two.clone()], T).unwrap();
    assert_ne!(first, second);
    assert_eq!(drain(&mut host), vec![ContentOutput::SendScene { peer: key(2), manifest: Some(second) }]);

    host.clear_scene(T);
    assert_eq!(host.scene(), None);
    assert_eq!(drain(&mut host), vec![ContentOutput::SendScene { peer: key(2), manifest: None }]);
    host.clear_scene(T);
    assert_eq!(drain(&mut host), vec![], "clearing what is clear is no change");
}

#[test]
fn set_scene_refuses_what_a_visitor_could_not_take_and_changes_nothing() {
    let (one, two, three) = (blob(1, 10), blob(2, 40_000), blob(3, 30));
    let (mut host, manifest) = host_with(ContentConfig::default(), &[&one]);

    // A manifest that is not valid.
    let mut bad = scene(&[&one, &two]);
    bad.main = 2;
    assert_eq!(host.set_scene(&bad, owned(&[&one, &two]), T), Err(SetSceneError::Manifest(ManifestError::NoMain)));
    // A blob the manifest does not list, an empty one, and one listed at another length.
    let listed = scene(&[&one, &two]);
    assert_eq!(host.set_scene(&listed, owned(&[&two, &three]), T), Err(SetSceneError::NotListed { blob: 1 }));
    assert_eq!(host.set_scene(&listed, vec![vec![]], T), Err(SetSceneError::NotListed { blob: 0 }));
    let mut lying = listed.clone();
    lying.blobs[1].len += 1;
    assert_eq!(host.set_scene(&lying, owned(&[&two]), T), Err(SetSceneError::NotListed { blob: 0 }));
    // A blob the manifest lists that was not given and is not held.
    assert_eq!(host.set_scene(&listed, vec![], T), Err(SetSceneError::NotHeld { blob: 1 }));
    assert_eq!(host.set_scene(&scene(&[&three, &two]), owned(&[&two]), T), Err(SetSceneError::NotHeld { blob: 0 }));

    // Nothing changed: the same scene, nothing sent, and none of the blobs given was kept.
    assert_eq!(host.scene(), Some(manifest));
    assert_eq!(drain(&mut host), vec![]);
    assert!(host.has_blob(&name(&one)) && !host.has_blob(&name(&two)) && !host.has_blob(&name(&three)));
    assert_eq!(host.cache_len(), 10 + u64::from(manifest.len));
}

#[test]
fn a_reload_needs_only_the_blobs_that_are_new_and_lets_go_of_those_it_drops() {
    let (one, two, three) = (blob(1, 10), blob(2, 40_000), blob(3, 30));
    let config = ContentConfig { cache_budget_bytes: 0, ..ContentConfig::default() };
    let (mut host, first) = host_with(config, &[&one, &two]);
    assert!(host.has_blob(&first), "the manifest is a blob the host serves");

    let second = host.set_scene(&scene(&[&three, &two]), owned(&[&three]), T).unwrap();
    assert!(host.has_blob(&name(&two)) && host.has_blob(&name(&three)) && host.has_blob(&second));
    // With no budget beyond the scene in force, what the new scene dropped is gone at once.
    assert!(!host.has_blob(&name(&one)) && !host.has_blob(&first));
    assert_eq!(host.blob(&name(&two).hash), Some(two.as_slice()));
    assert_eq!(host.cache_len(), 40_000 + 30 + u64::from(second.len));

    host.clear_scene(T);
    assert_eq!(host.cache_len(), 0);
}

// ---------------------------------------------------------------------------------------------
// Hosting: serving
// ---------------------------------------------------------------------------------------------

#[test]
fn a_host_answers_requests_in_the_order_they_arrived_one_after_the_other() {
    let (big, small) = (blob(1, 40_000), blob(2, 10));
    let (mut host, manifest) = host_with(unpaced(), &[&big, &small]);
    for request in [get_hashes(3, name(&big)), get(4, name(&big)), get(9, name(&small)), get(10, manifest)] {
        give(&mut host, V, request, T);
    }
    let mut expected = vec![hashes(3, &big)];
    expected.extend(chunks(4, 0, &big));
    expected.extend(chunks(9, 0, &small));
    expected.extend(chunks(10, 0, &encoded(&scene(&[&big, &small]))));
    assert_eq!(sent_to(&drain(&mut host), V), expected);
    assert_eq!(host.next_deadline_ms(), None);
}

#[test]
fn a_get_from_a_later_chunk_is_served_from_that_chunk_to_the_end() {
    let big = blob(1, 3 * C + 5);
    let (mut host, _) = host_with(unpaced(), &[&big]);
    give(&mut host, V, PeerBlob::Get { id: 0, blob: name(&big), first: 2 }, T);
    assert_eq!(sent_to(&drain(&mut host), V), vec![chunk(0, 2, &big), chunk(0, 3, &big)]);
}

#[test]
fn a_peer_that_is_not_a_visitor_is_sent_no_scene_and_served_nothing() {
    let big = blob(1, 40_000);
    let (mut host, manifest) = host_with(unpaced(), &[&big]);
    host.peer_joined(key(3), T);
    assert_eq!(drain(&mut host), vec![]);

    for request in [get(0, manifest), get_hashes(1, name(&big)), get(2, name(&big))] {
        give(&mut host, 3, request, T);
    }
    let missing = |id| PeerBlob::Missing { id };
    assert_eq!(sent_to(&drain(&mut host), 3), vec![missing(0), missing(1), missing(2)]);

    // The same requests are served once it is a visitor.
    host.visitor_joined(key(3), T);
    drain(&mut host);
    give(&mut host, 3, get(3, manifest), T);
    assert_eq!(sent_to(&drain(&mut host), 3), chunks(3, 0, &encoded(&scene(&[&big]))));
}

#[test]
fn a_blob_that_is_not_of_the_scene_in_force_is_answered_missing() {
    let (one, two) = (blob(1, 40_000), blob(2, 10));
    let (mut host, first) = host_with(unpaced(), &[&one, &two]);
    let missing = |id| vec![PeerBlob::Missing { id }];

    // A name the host has never heard of.
    give(&mut host, V, get(0, name(&blob(9, 10))), T);
    assert_eq!(sent_to(&drain(&mut host), V), missing(0));
    // A name it serves, at another length: that is another blob.
    give(&mut host, V, get(1, BlobRef { len: 11, ..name(&two) }), T);
    assert_eq!(sent_to(&drain(&mut host), V), missing(1));
    give(&mut host, V, get_hashes(2, BlobRef { len: 40_001, ..name(&one) }), T);
    assert_eq!(sent_to(&drain(&mut host), V), missing(2));

    // After a reload, the manifest it replaced and the blob it dropped, though the cache still
    // holds both.
    host.set_scene(&scene(&[&two]), vec![], T).unwrap();
    drain(&mut host);
    assert!(host.has_blob(&first) && host.has_blob(&name(&one)));
    give(&mut host, V, get(3, first), T);
    give(&mut host, V, get(4, name(&one)), T);
    give(&mut host, V, get(5, name(&two)), T);
    assert_eq!(sent_to(&drain(&mut host), V), [missing(3), missing(4), chunks(5, 0, &two)].concat());

    // With no scene in force, everything.
    host.clear_scene(T);
    drain(&mut host);
    give(&mut host, V, get(6, name(&two)), T);
    assert_eq!(sent_to(&drain(&mut host), V), missing(6));
}

#[test]
fn a_request_whose_id_is_not_higher_than_the_last_closes_the_link() {
    for second in [5, 4, 0] {
        let small = blob(1, 10);
        let (mut host, _) = host_with(unpaced(), &[&small]);
        give(&mut host, V, get(5, name(&small)), T);
        assert!(!closes(&drain(&mut host), V));
        give(&mut host, V, get(second, name(&small)), T);
        assert_eq!(drain(&mut host), vec![ContentOutput::CloseLink { peer: key(V) }]);
        // The link is forgotten: what still arrives on it is ignored.
        give(&mut host, V, get(6, name(&small)), T);
        assert_eq!(drain(&mut host), vec![]);
    }
    // A higher id that leaves a gap is fine.
    let small = blob(1, 10);
    let (mut host, _) = host_with(unpaced(), &[&small]);
    give(&mut host, V, get(5, name(&small)), T);
    give(&mut host, V, get(u32::MAX, name(&small)), T);
    assert_eq!(sent_to(&drain(&mut host), V), vec![chunk(5, 0, &small), chunk(u32::MAX, 0, &small)]);
}

#[test]
fn one_request_more_than_four_open_closes_the_link() {
    let big = blob(1, 40_000);
    let (mut host, _) = host_with(ContentConfig::default(), &[&big]);
    // With the peer's queue full nothing is answered, so the requests stay open.
    host.blob_backlog(key(V), MARK + 1, T);
    for id in 0..MAX_BLOB_REQUESTS as u32 {
        give(&mut host, V, get_hashes(id, name(&big)), T);
    }
    assert_eq!(drain(&mut host), vec![]);
    give(&mut host, V, get(4, name(&big)), T);
    assert_eq!(drain(&mut host), vec![ContentOutput::CloseLink { peer: key(V) }]);

    // A request that was cancelled, or has ended, makes room for another.
    let (mut host, _) = host_with(ContentConfig::default(), &[&big]);
    host.blob_backlog(key(V), MARK + 1, T);
    for id in 0..4 {
        give(&mut host, V, get_hashes(id, name(&big)), T);
    }
    give(&mut host, V, PeerBlob::Cancel { id: 2 }, T);
    give(&mut host, V, get_hashes(4, name(&big)), T);
    assert_eq!(drain(&mut host), vec![]);
    host.blob_backlog(key(V), 0, T);
    assert_eq!(sent_to(&drain(&mut host), V), [0, 1, 3, 4].map(|id| hashes(id, &big)));
    give(&mut host, V, get_hashes(5, name(&big)), T);
    give(&mut host, V, get_hashes(6, name(&big)), T);
    give(&mut host, V, get_hashes(7, name(&big)), T);
    assert!(!closes(&drain(&mut host), V));
}

#[test]
fn bytes_that_do_not_decode_close_the_link_and_a_peer_that_is_not_joined_is_ignored() {
    let small = blob(1, 10);
    let (mut host, _) = host_with(unpaced(), &[&small]);
    // From a peer that is not joined, nothing is read at all.
    host.blob_received(key(9), &[0xff, 0xff], T);
    host.blob_received(key(9), &get(0, name(&small)).encode(), T);
    assert_eq!(drain(&mut host), vec![]);

    let too_long = vec![0u8; MAX_PEER_BLOB_LEN + 1];
    let one_chunk = get_hashes(0, name(&small)).encode();
    let cases: [&[u8]; 5] = [&[], &[0xff], &too_long, &one_chunk, &[&get(0, name(&small)).encode()[..], &[0]].concat()];
    for bytes in cases {
        let (mut host, _) = host_with(unpaced(), &[&small]);
        host.blob_received(key(V), bytes, T);
        assert_eq!(drain(&mut host), vec![ContentOutput::CloseLink { peer: key(V) }], "{bytes:02x?}");
    }
}

/// A host with the default rate and mark that has sent `V` the first four chunks of `big` in
/// answer to request 0 and then stopped, because the peer's queue is over the mark.
fn host_stopped_mid_blob(big: &[u8], rest: &[&[u8]]) -> Content {
    let blobs: Vec<&[u8]> = std::iter::once(big).chain(rest.iter().copied()).collect();
    let (mut host, _) = host_with(ContentConfig::default(), &blobs);
    give(&mut host, V, get(0, name(big)), T);
    assert_eq!(sent_to(&drain(&mut host), V), chunks(0, 0, big)[..4]);
    host
}

#[test]
fn the_host_writes_only_while_the_peers_queue_is_at_or_under_the_mark() {
    let big = blob(1, 20 * C);
    let mut host = host_stopped_mid_blob(&big, &[]);
    // Four chunks and their framing are over the mark, so the fifth waits, however long.
    assert!(4 * chunk_message_len(0, 0, C) > MARK && 3 * chunk_message_len(0, 0, C) <= MARK);
    assert_eq!(host.next_deadline_ms(), None, "only a report of the queue starts it again");
    host.tick(T + 60_000);
    assert_eq!(drain(&mut host), vec![]);

    // One byte over the mark: nothing. At the mark: one chunk, which takes the count over it.
    host.blob_backlog(key(V), MARK + 1, T + 60_000);
    assert_eq!(drain(&mut host), vec![]);
    host.blob_backlog(key(V), MARK, T + 60_000);
    assert_eq!(sent_to(&drain(&mut host), V), vec![chunk(0, 4, &big)]);
    host.tick(T + 120_000);
    assert_eq!(drain(&mut host), vec![]);

    // An empty queue: four more, counted by the machine itself with no report in between.
    host.blob_backlog(key(V), 0, T + 120_000);
    assert_eq!(sent_to(&drain(&mut host), V), chunks(0, 0, &big)[5..9]);
}

#[test]
fn a_cancel_stops_a_request_at_once_and_one_for_a_request_that_is_not_open_is_ignored() {
    let (big, small) = (blob(1, 20 * C), blob(2, 10));
    let mut host = host_stopped_mid_blob(&big, &[&small]);
    give(&mut host, V, get(1, name(&small)), T);
    give(&mut host, V, PeerBlob::Cancel { id: 0 }, T);
    // Not open: never sent, and cancelled already.
    give(&mut host, V, PeerBlob::Cancel { id: 77 }, T);
    give(&mut host, V, PeerBlob::Cancel { id: 0 }, T);
    assert_eq!(drain(&mut host), vec![]);

    // With room again, nothing more comes of the cancelled request, and no answer to it.
    host.blob_backlog(key(V), 0, T);
    assert_eq!(sent_to(&drain(&mut host), V), vec![chunk(1, 0, &small)]);
    host.tick(T + 60_000);
    assert_eq!(drain(&mut host), vec![]);
}

#[test]
fn a_visitor_that_is_one_no_longer_has_its_requests_ended_with_missing() {
    let (big, small) = (blob(1, 20 * C), blob(2, 10));
    let mut host = host_stopped_mid_blob(&big, &[&small]);
    give(&mut host, V, get(1, name(&small)), T);
    host.visitor_left(key(V), T);
    assert_eq!(drain(&mut host), vec![], "also a Missing waits for room in the queue");
    host.blob_backlog(key(V), 0, T);
    assert_eq!(sent_to(&drain(&mut host), V), vec![PeerBlob::Missing { id: 0 }, PeerBlob::Missing { id: 1 }]);
}

#[test]
fn a_reload_ends_requests_for_what_it_drops_with_missing_and_goes_on_with_what_it_keeps() {
    let (big, small, kept) = (blob(1, 20 * C), blob(2, 10), blob(3, 20 * C));
    let (mut host, _) = host_with(ContentConfig::default(), &[&big, &small, &kept]);
    give(&mut host, V, get(0, name(&kept)), T);
    give(&mut host, V, get(1, name(&big)), T);
    give(&mut host, V, get(2, name(&small)), T);
    assert_eq!(sent_to(&drain(&mut host), V), chunks(0, 0, &kept)[..4]);

    let second = host.set_scene(&scene(&[&kept, &small]), vec![], T).unwrap();
    assert_eq!(drain(&mut host), vec![ContentOutput::SendScene { peer: key(V), manifest: Some(second) }]);
    // The request for the blob that is kept goes on from where it was.
    host.blob_backlog(key(V), 0, T + 1_000);
    assert_eq!(sent_to(&drain(&mut host), V), chunks(0, 0, &kept)[4..8]);
    give(&mut host, V, PeerBlob::Cancel { id: 0 }, T + 1_000);
    host.blob_backlog(key(V), 0, T + 2_000);
    assert_eq!(sent_to(&drain(&mut host), V), vec![PeerBlob::Missing { id: 1 }, chunk(2, 0, &small)]);
}

#[test]
fn the_lengths_the_bucket_is_charged_are_the_lengths_of_the_messages() {
    let ids = [0, 0x7f, 0x80, 0x3fff, 0x4000, 0x1f_ffff, 0x20_0000, 0xfff_ffff, 0x1000_0000, u32::MAX];
    for id in ids {
        for (index, len) in [(0, 1), (0, 127), (1, 128), (127, C - 1), (128, C), (MAX_BLOB_CHUNKS as u32 - 1, C)] {
            let message = PeerBlob::Chunk { id, index, data: vec![7; len] };
            assert_eq!(chunk_message_len(id, index, len), message.encode().len(), "{id} {index} {len}");
        }
        for count in [2, 127, 128, MAX_BLOB_CHUNKS] {
            let message = PeerBlob::Hashes { id, values: vec![[7; 32]; count] };
            assert_eq!(hashes_len(id, count), message.encode().len(), "{id} {count}");
        }
    }
    assert_eq!(hashes_len(u32::MAX, MAX_BLOB_CHUNKS), MAX_PEER_BLOB_LEN);
}

/// Ticks `host` at each of its deadlines up to `until` and returns every message it sent, with
/// the time it was sent at. The peers' queues are reported empty all along.
fn run_host(host: &mut Content, peers: &[u8], from: u64, until: u64) -> Vec<(u64, PeerKey, PeerBlob)> {
    let mut sent = Vec::new();
    let mut now = from;
    loop {
        for (peer, message) in blob_messages(&drain(host)) {
            sent.push((now, peer, message));
        }
        for peer in peers {
            host.blob_backlog(key(*peer), 0, now);
        }
        if host.outputs.is_empty() {
            match host.next_deadline_ms() {
                Some(deadline) if deadline <= until => {
                    assert!(deadline > now, "a deadline that is not in the future after everything due was done");
                    now = deadline;
                    host.tick(now);
                }
                _ => return sent,
            }
        }
    }
}

#[test]
fn the_upload_rate_is_kept_over_time_and_a_burst_is_one_bucket() {
    const RATE: u64 = 100_000;
    let big = blob(1, 2_000_000);
    let config =
        ContentConfig { upload_bytes_per_s: RATE as u32, backlog_high_bytes: u32::MAX, ..ContentConfig::default() };
    let (mut host, _) = host_with(config, &[&big]);
    // At this rate the bucket holds one message of the largest size, which is more than the
    // rate earns in the burst time.
    let bucket = MAX_PEER_BLOB_LEN as u64;
    assert!(RATE * UPLOAD_BURST_MS / 1000 < bucket);

    give(&mut host, V, get(0, name(&big)), T);
    let sent = run_host(&mut host, &[V], T, T + 10_000);
    let mut total = 0;
    for (at, _, message) in &sent {
        total += message.encode().len() as u64;
        // Never more than the full bucket and what the rate has earned since.
        assert!(total <= bucket + RATE * (at - T) / 1000, "{total} bytes by {}", at - T);
    }
    // And all of it is used: after ten seconds less than one chunk is still owed.
    assert!(total + chunk_message_len(0, 0, C) as u64 > bucket + RATE * 10, "{total}");
    // The messages are the blob's chunks in order, each sent as soon as the bucket can pay.
    assert_eq!(
        sent.iter().map(|(_, _, message)| message.clone()).collect::<Vec<_>>(),
        chunks(0, 0, &big)[..sent.len()]
    );
    let gaps: Vec<u64> = sent.windows(2).map(|pair| pair[1].0 - pair[0].0).collect();
    assert!(gaps[1..].iter().all(|gap| (163..=164).contains(gap)), "{gaps:?}");

    // A host that was idle for an hour has one bucket to spend, not an hour's worth.
    let (mut idle, _) = host_with(config, &[&big]);
    idle.tick(T + 3_600_000);
    give(&mut idle, V, get(0, name(&big)), T + 3_600_000);
    assert_eq!(sent_to(&drain(&mut idle), V), chunks(0, 0, &big)[..1]);
}

/// An hour ahead of the time the tests start at: what a clock says until it is put right.
const AHEAD: u64 = T + 3_600_000;

#[test]
fn a_clock_that_is_set_back_does_not_stop_the_upload() {
    let big = blob(1, 2_000_000);
    let config =
        ContentConfig { upload_bytes_per_s: 100_000, backlog_high_bytes: u32::MAX, ..ContentConfig::default() };
    let (mut host, _) = host_with(config, &[&big]);
    give(&mut host, V, get(0, name(&big)), AHEAD);
    let before = run_host(&mut host, &[V], AHEAD, AHEAD + 1_000).len();

    // It goes on where it was, a chunk about every sixth of a second.
    host.tick(T);
    let after = run_host(&mut host, &[V], T, T + 10_000);
    assert_eq!(
        after.iter().map(|(_, _, message)| message.clone()).collect::<Vec<_>>(),
        chunks(0, before as u32, &big)[..after.len()]
    );
    assert!((60..=62).contains(&after.len()), "{}", after.len());
}

#[test]
fn a_clock_that_is_set_back_puts_off_nothing_a_fetch_waits_for() {
    let (big, small) = (blob(1, 3 * C), blob(2, 10));
    let config = ContentConfig { request_timeout_ms: 1_000, retry_ms: 200, ..ContentConfig::default() };
    // Requests were given up, and are due to be asked again.
    let (mut visitor, _, _) = visitor_knowing(config, &[&big, &small]);
    visitor.tick(AHEAD);
    drain(&mut visitor);
    visitor.tick(T);
    assert_eq!(drain(&mut visitor), vec![]);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 200));
    visitor.tick(T + 200);
    assert_eq!(sent_to(&drain(&mut visitor), H).len(), 3);

    // The host has yet to answer one, and the driver's store another.
    let (_, manifest) = Store::of(&[&big, &small]);
    for (config, wait_ms) in [(config, 1_000), (with_store(), WAIT)] {
        let mut visitor = visitor_with(config, None);
        visitor.scene_received(key(H), Some(manifest), AHEAD);
        drain(&mut visitor);
        visitor.tick(T);
        assert_eq!(drain(&mut visitor), vec![]);
        assert_eq!(visitor.next_deadline_ms(), Some(T + wait_ms));
        visitor.tick(T + wait_ms);
        assert!(!drain(&mut visitor).is_empty());
    }
}

#[test]
fn a_rate_of_zero_is_a_rate_of_one_byte_a_second() {
    let small = blob(1, 10);
    let config = ContentConfig { upload_bytes_per_s: 0, ..ContentConfig::default() };
    let (mut host, _) = host_with(config, &[&small]);
    // The bucket starts with one message of the largest size, which these two use up.
    let filler = MAX_PEER_BLOB_LEN - 2 * chunk_message_len(0, 0, 10);
    assert!(host.bucket.pay(filler));
    give(&mut host, V, get(0, name(&small)), T);
    give(&mut host, V, get(1, name(&small)), T);
    assert_eq!(sent_to(&drain(&mut host), V).len(), 2);
    // The third is 14 bytes: 14 seconds.
    give(&mut host, V, get(2, name(&small)), T);
    assert_eq!(drain(&mut host), vec![]);
    assert_eq!(host.next_deadline_ms(), Some(T + 14_000));
    host.tick(T + 13_999);
    assert_eq!(drain(&mut host), vec![]);
    host.tick(T + 14_000);
    assert_eq!(sent_to(&drain(&mut host), V), vec![chunk(2, 0, &small)]);
}

#[test]
fn visitors_are_served_in_turn_one_message_each_so_that_none_takes_the_rate() {
    let big = blob(1, 2_000_000);
    let config =
        ContentConfig { upload_bytes_per_s: 100_000, backlog_high_bytes: u32::MAX, ..ContentConfig::default() };
    let (mut host, _) = host_with(config, &[&big]);
    for peer in [3, 4] {
        host.peer_joined(key(peer), T);
        host.visitor_joined(key(peer), T);
    }
    drain(&mut host);
    // One visitor opens four requests, the other one. They get the same.
    for id in 0..4 {
        give(&mut host, 3, get(id, name(&big)), T);
    }
    give(&mut host, V, get(0, name(&big)), T);
    let sent = run_host(&mut host, &[V, 3, 4], T, T + 5_000);
    let order: Vec<PeerKey> = sent.iter().map(|(_, peer, _)| *peer).collect();
    assert!(order.len() > 30);
    for pair in order.windows(2) {
        assert_ne!(pair[0], pair[1], "the same visitor twice running");
    }

    // A third that asks later takes every third turn from then on, in the order of the keys.
    give(&mut host, 4, get(0, name(&big)), T + 5_000);
    let sent = run_host(&mut host, &[V, 3, 4], T + 5_000, T + 10_000);
    let order: Vec<PeerKey> = sent.iter().map(|(_, peer, _)| *peer).collect();
    assert!(order.len() > 30);
    for three in order.windows(3) {
        let mut sorted = three.to_vec();
        sorted.sort();
        assert_eq!(sorted, vec![key(V), key(3), key(4)], "three turns that are not one each");
    }
    let first = order.iter().position(|peer| *peer == key(V)).unwrap();
    assert_eq!(order[first..first + 3], [key(V), key(3), key(4)]);

    // A visitor whose queue is full is passed over, and takes its turn again when it has room.
    host.blob_backlog(key(3), usize::MAX, T + 10_000);
    let mut now = T + 10_000;
    let mut order = Vec::new();
    while now < T + 12_000 {
        now = host.next_deadline_ms().unwrap();
        host.tick(now);
        order.extend(blob_messages(&drain(&mut host)).into_iter().map(|(peer, _)| peer));
        host.blob_backlog(key(V), 0, now);
        host.blob_backlog(key(4), 0, now);
    }
    assert!(order.len() > 10 && !order.contains(&key(3)));
    assert!(order.windows(2).all(|pair| pair[0] != pair[1]));
}

#[test]
fn a_missing_costs_nothing_and_waits_for_no_turn() {
    let big = blob(1, 2_000_000);
    let config =
        ContentConfig { upload_bytes_per_s: 100_000, backlog_high_bytes: u32::MAX, ..ContentConfig::default() };
    let (mut host, _) = host_with(config, &[&big]);
    host.peer_joined(key(3), T);
    give(&mut host, V, get(0, name(&big)), T);
    assert_eq!(sent_to(&drain(&mut host), V).len(), 1, "the bucket pays for one chunk and is short of the next");
    let deadline = host.next_deadline_ms().unwrap();
    assert!(deadline > T);

    // Somebody who is not a visitor is told so at once, and the deadline does not move.
    give(&mut host, 3, get(0, name(&big)), T);
    assert_eq!(sent_to(&drain(&mut host), 3), vec![PeerBlob::Missing { id: 0 }]);
    assert_eq!(host.next_deadline_ms(), Some(deadline));

    // Nor does it take a turn: the visitor whose turn was next is still next. Here that is 3,
    // which comes after `V`, and the `Missing` goes to 4, after which `V` would come.
    host.visitor_joined(key(3), T);
    host.peer_joined(key(4), T);
    drain(&mut host);
    give(&mut host, 3, get(1, name(&big)), T);
    give(&mut host, 4, get(0, name(&big)), T);
    assert_eq!(blob_messages(&drain(&mut host)), vec![(key(4), PeerBlob::Missing { id: 0 })]);
    host.tick(deadline);
    assert_eq!(blob_messages(&drain(&mut host)), vec![(key(3), chunk(1, 0, &big))]);
}

// ---------------------------------------------------------------------------------------------
// Visiting: the pointer and the manifest
// ---------------------------------------------------------------------------------------------

#[test]
fn a_scene_that_came_before_the_visit_is_acted_on_when_the_visit_begins() {
    let (_, manifest) = Store::of(&[&blob(1, 10)]);
    let mut visitor = Content::new(ContentConfig::default());
    visitor.peer_joined(key(H), T);
    visitor.scene_received(key(H), Some(manifest), T);
    assert_eq!(drain(&mut visitor), vec![], "remembered, and nothing asked of a block that is not visited");
    assert_eq!(visitor.scenes(), vec![]);
    assert_eq!(visitor.next_deadline_ms(), None);

    visitor.visit_started(key(H), T + 5);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(0, manifest)]);
    let view = visitor.scenes();
    assert_eq!((view[0].host, view[0].manifest, view[0].status), (key(H), manifest, SceneStatus::Manifest));

    // The other order: the visit first, then the link and the scene.
    let mut visitor = Content::new(ContentConfig::default());
    visitor.visit_started(key(H), T);
    visitor.scene_received(key(H), Some(manifest), T);
    assert_eq!(drain(&mut visitor), vec![], "a scene from a peer that is not joined is dropped");
    visitor.peer_joined(key(H), T);
    assert_eq!(drain(&mut visitor), vec![]);
    visitor.scene_received(key(H), Some(manifest), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(0, manifest)]);
}

#[test]
fn a_scene_that_comes_after_the_visit_is_remembered_and_not_acted_on() {
    let (one, two) = (blob(1, 10), blob(2, 20));
    let (store, first) = Store::of(&[&one]);
    let (_, second) = Store::of(&[&two]);
    let mut visitor = visitor_of(first);
    let outputs = store.feed(&mut visitor, T);
    assert!(events(&outputs).contains(&ContentEvent::SceneComplete { host: key(H) }));

    visitor.visit_over(key(H), T);
    assert_eq!(drain(&mut visitor), vec![ContentOutput::Event(ContentEvent::SceneGone { host: key(H) })]);
    visitor.scene_received(key(H), Some(second), T);
    assert_eq!(drain(&mut visitor), vec![], "nothing is asked of a block that is not visited");
    // A host this client does not visit is ignored when a visit to it is said to be over.
    visitor.visit_over(key(H), T);
    visitor.visit_over(key(9), T);
    assert_eq!(drain(&mut visitor), vec![]);

    // The next visit on the same link begins with the scene named last, with the next id.
    visitor.visit_started(key(H), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(2, second)]);
}

#[test]
fn a_host_that_names_no_scene_has_none_and_one_that_stops_naming_it_makes_it_gone() {
    let one = blob(1, 10);
    let (store, manifest) = Store::of(&[&one]);
    let mut visitor = visitor_with(ContentConfig::default(), None);
    assert_eq!(drain(&mut visitor), vec![]);
    assert_eq!(visitor.scenes(), vec![]);
    assert!(visitor.says_empty(key(H)));

    visitor.scene_received(key(H), Some(manifest), T);
    assert!(!visitor.says_empty(key(H)));
    store.feed(&mut visitor, T);
    assert_eq!(visitor.scenes()[0].status, SceneStatus::Complete);
    visitor.scene_received(key(H), None, T);
    assert_eq!(drain(&mut visitor), vec![ContentOutput::Event(ContentEvent::SceneGone { host: key(H) })]);
    assert_eq!(visitor.scenes(), vec![]);
    assert!(visitor.has_blob(&name(&one)), "what was fetched and checked is kept");
    assert!(visitor.says_empty(key(H)));
    // It is said of a visit, and by a host that is there.
    visitor.visit_over(key(H), T);
    assert!(!visitor.says_empty(key(H)));
    visitor.visit_started(key(H), T);
    assert!(visitor.says_empty(key(H)));
    visitor.peer_left(key(H), T);
    assert!(!visitor.says_empty(key(H)));
    visitor.peer_joined(key(H), T);
    assert!(!visitor.says_empty(key(H)), "a host that has said nothing yet");
}

#[test]
fn a_manifest_of_no_length_or_over_the_limit_is_refused_before_anything_is_asked() {
    for len in [0, MAX_MANIFEST_LEN as u32 + 1, u32::MAX] {
        let manifest = BlobRef { hash: [7; 32], len };
        let mut visitor = visitor_of(manifest);
        let reason = SceneRefusal::ManifestLen { len };
        assert_eq!(
            drain(&mut visitor),
            vec![ContentOutput::Event(ContentEvent::SceneRefused { host: key(H), manifest, reason })]
        );
        assert_eq!(visitor.scenes()[0].status, SceneStatus::Refused(reason));
        assert_eq!(visitor.next_deadline_ms(), None, "a refused scene is not waited for");
        // The link and the visit stay, and the next scene is taken like any other.
        let (_, next) = Store::of(&[&blob(1, 10)]);
        visitor.scene_received(key(H), Some(next), T);
        assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(0, next)]);
    }
    // The longest manifest there can be is asked for: its values first, then its chunks.
    let longest = BlobRef { hash: [7; 32], len: MAX_MANIFEST_LEN as u32 };
    let mut visitor = visitor_of(longest);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get_hashes(0, longest), get(1, longest)]);
}

#[test]
fn bytes_that_are_no_manifest_are_refused_and_nothing_more_is_asked() {
    // Not an encoding at all, a manifest of another version, and a manifest that breaks a rule.
    let valid = scene(&[&blob(1, 10)]);
    let mut noise = vec![0xff; 100];
    noise[0] = MANIFEST_VERSION;
    let mut invalid = valid.clone();
    invalid.files[0].blob = 5;
    let invalid = postcard_of(&invalid);
    // A valid manifest with the first side of its box written as a varint of two bytes where one
    // does: not the one encoding.
    let mut longer = postcard_of(&valid);
    assert_eq!(longer[1], 1);
    longer.splice(1..2, [0x81, 0x00]);
    let cases = [
        (noise, ManifestError::Malformed),
        (vec![0, 0, 0], ManifestError::Version { found: 0 }),
        (invalid, ManifestError::NoSuchBlob { file: 0 }),
        (longer, ManifestError::NotCanonical),
    ];
    for (bytes, error) in cases {
        let manifest = name(&bytes);
        let mut visitor = visitor_of(manifest);
        assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(0, manifest)]);
        give(&mut visitor, H, chunk(0, 0, &bytes), T);
        let reason = SceneRefusal::Manifest(error);
        assert_eq!(
            drain(&mut visitor),
            vec![ContentOutput::Event(ContentEvent::SceneRefused { host: key(H), manifest, reason })]
        );
        // Named again, it is refused as it stands: no request, and no second report.
        visitor.scene_received(key(H), Some(manifest), T);
        visitor.tick(T + 100_000);
        assert_eq!(drain(&mut visitor), vec![]);
        // Refusing is not a protocol error: a visit over ends it like any other.
        visitor.visit_over(key(H), T);
        assert_eq!(drain(&mut visitor), vec![ContentOutput::Event(ContentEvent::SceneGone { host: key(H) })]);
    }
}

/// The encoding of a manifest, valid or not, written out by hand: the version, and then what
/// postcard makes of the fields. Every side of the box, every count and every place is under
/// 128, and so one byte.
fn postcard_of(manifest: &Manifest) -> Vec<u8> {
    let mut out = vec![MANIFEST_VERSION];
    out.extend(manifest.size.map(|side| side as u8));
    out.push(manifest.blobs.len() as u8);
    for blob in &manifest.blobs {
        out.extend(blob.hash);
        out.extend(PeerBlob::Cancel { id: blob.len }.encode().split_off(1));
    }
    out.push(manifest.files.len() as u8);
    for file in &manifest.files {
        out.push(file.path.len() as u8);
        out.extend(file.path.bytes());
        out.push(file.blob as u8);
    }
    out.push(manifest.main as u8);
    out
}

#[test]
fn the_hand_written_encoding_of_the_tests_is_postcards() {
    let manifest = scene(&[&blob(1, 10), &blob(2, 40_000)]);
    assert_eq!(postcard_of(&manifest), encoded(&manifest));
}

#[test]
fn a_scene_over_the_budget_is_refused_before_any_of_its_blobs_is_asked() {
    let (one, two) = (blob(1, 60_000), blob(2, 40_000));
    let config = |budget| ContentConfig { scene_budget_bytes: budget, ..ContentConfig::default() };
    let (store, manifest) = Store::of(&[&one, &two]);

    let mut visitor = visitor_with(config(99_999), Some(manifest));
    let outputs = store.feed(&mut visitor, T);
    assert_eq!(sent_to(&outputs, H), vec![get(0, manifest)], "the manifest and nothing else");
    let reason = SceneRefusal::OverBudget { len: 100_000, budget: 99_999 };
    assert_eq!(events(&outputs), vec![ContentEvent::SceneRefused { host: key(H), manifest, reason }]);
    assert_eq!(visitor.cache_len(), u64::from(manifest.len));

    // A scene of exactly the budget is taken.
    let mut visitor = visitor_with(config(100_000), Some(manifest));
    let outputs = store.feed(&mut visitor, T);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    assert_eq!(visitor.cache_len(), 100_000 + u64::from(manifest.len));
}

// ---------------------------------------------------------------------------------------------
// Visiting: fetching
// ---------------------------------------------------------------------------------------------

#[test]
fn blobs_are_asked_for_in_the_manifests_order_with_at_most_four_requests_open() {
    let (a, b, c, d, e) = (blob(1, 40_000), blob(2, 10), blob(3, 20), blob(4, 50_000), blob(5, 5));
    let (mut visitor, store, asked) = visitor_knowing(ContentConfig::default(), &[&a, &b, &c, &d, &e]);
    // Values and chunks of a blob of more than one chunk go back to back.
    assert_eq!(asked, vec![get_hashes(1, name(&a)), get(2, name(&a)), get(3, name(&b)), get(4, name(&c))]);
    assert_eq!(visitor.scenes()[0].status, SceneStatus::Blobs);
    let mut answer = |request: PeerBlob| {
        for message in store.answer(&request) {
            give(&mut visitor, H, message, T);
        }
        drain(&mut visitor)
    };

    // One request has ended. The next blob needs two, so it waits: no blob is passed over.
    assert_eq!(answer(asked[0].clone()), vec![]);
    let outputs = answer(asked[1].clone());
    assert_eq!(sent_to(&outputs, H), vec![get_hashes(5, name(&d)), get(6, name(&d))]);
    let progress = |blobs, bytes| ContentEvent::SceneProgress {
        host: key(H),
        progress: Progress { blobs, blobs_total: 5, bytes, bytes_total: 90_035 },
    };
    let ready = |data: &Vec<u8>| ContentEvent::BlobReady { host: key(H), blob: name(data) };
    assert_eq!(events(&outputs), [progress(0, C as u64), progress(0, 2 * C as u64), ready(&a), progress(1, 40_000)]);

    let outputs = answer(asked[2].clone());
    assert_eq!(sent_to(&outputs, H), vec![get(7, name(&e))]);
    assert_eq!(events(&outputs), [ready(&b), progress(2, 40_010)]);
    assert_eq!(sent_to(&answer(asked[3].clone()), H), vec![]);
    assert_eq!(answer(get_hashes(5, name(&d))), vec![]);
    answer(get(6, name(&d)));
    let outputs = answer(get(7, name(&e)));
    assert_eq!(events(&outputs), [ready(&e), progress(5, 90_035), ContentEvent::SceneComplete { host: key(H) }]);
    assert_eq!(visitor.scenes()[0].status, SceneStatus::Complete);
    assert_eq!(visitor.next_deadline_ms(), None, "a complete scene is not waited for");
    for data in [&a, &b, &c, &d, &e] {
        assert_eq!(visitor.blob(&name(data).hash), Some(data.as_slice()));
    }
}

#[test]
fn a_blob_the_cache_holds_is_reported_ready_at_once_and_not_asked_for() {
    let (shared, own) = (blob(1, 40_000), blob(2, 10));
    let (store, first) = Store::of(&[&shared]);
    let mut visitor = visitor_of(first);
    store.feed(&mut visitor, T);

    // Another host names a scene that lists the same blob.
    let (other, second) = Store::of(&[&own, &shared]);
    visitor.peer_joined(key(3), T);
    visitor.visit_started(key(3), T);
    visitor.scene_received(key(3), Some(second), T);
    assert_eq!(blob_messages(&drain(&mut visitor)), vec![(key(3), get(0, second))]);
    for message in other.answer(&get(0, second)) {
        give(&mut visitor, 3, message, T);
    }
    let outputs = drain(&mut visitor);
    assert_eq!(blob_messages(&outputs), vec![(key(3), get(1, name(&own)))]);
    let progress = Progress { blobs: 1, blobs_total: 2, bytes: 40_000, bytes_total: 40_010 };
    assert_eq!(
        events(&outputs),
        vec![
            ContentEvent::SceneKnown { host: key(3), manifest: second, scene: scene(&[&own, &shared]) },
            ContentEvent::BlobReady { host: key(3), blob: name(&shared) },
            ContentEvent::SceneProgress { host: key(3), progress },
        ]
    );
}

#[test]
fn a_blob_is_held_only_at_the_length_it_has() {
    let (small, extra) = (blob(1, 10), blob(2, 20));
    let (mut host, first) = host_with(unpaced(), &[&small]);
    let longer = BlobRef { hash: name(&small).hash, len: 11 };
    assert!(host.has_blob(&name(&small)) && !host.has_blob(&longer));
    // A scene that lists the name at another length lists a blob the machine does not hold.
    let mut manifest = scene(&[&small, &extra]);
    manifest.blobs[0] = longer;
    assert_eq!(host.set_scene(&manifest, vec![extra], T), Err(SetSceneError::NotHeld { blob: 0 }));
    assert_eq!(host.scene(), Some(first));

    // A visitor that holds the blob does not take it for the one such a manifest lists: it
    // asks, and no honest host has bytes of that name and that length to answer with.
    let (mut visitor, store, asked) = visitor_knowing(ContentConfig::default(), &[&small]);
    store.feed_from(&mut visitor, asked, T);
    assert!(visitor.has_blob(&name(&small)));
    let bytes = encoded(&manifest);
    visitor.scene_received(key(H), Some(name(&bytes)), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(2, name(&bytes))]);
    give(&mut visitor, H, chunk(2, 0, &bytes), T);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), vec![get(3, longer), get(4, name(&blob(2, 20)))]);
    assert!(!events(&outputs).iter().any(|event| matches!(event, ContentEvent::BlobReady { .. })));
}

#[test]
fn a_corrupted_chunk_closes_the_link_and_nothing_of_it_enters_the_cache() {
    let (big, small) = (blob(1, 3 * C + 100), blob(2, 10));
    // Which chunk of which blob is corrupted, in which byte.
    for (victim, index, byte) in [(0, 0, 0), (0, 0, C - 1), (0, 2, 77), (0, 3, 99), (1, 0, 9)] {
        let (mut visitor, store, asked) = visitor_knowing(ContentConfig::default(), &[&big, &small]);
        let before = visitor.cache_len();
        let mut closed = Vec::new();
        'requests: for request in &asked {
            let data_of = if matches!(request, PeerBlob::Get { blob, .. } if *blob == name(&big)) { 0 } else { 1 };
            for mut answer in store.answer(request) {
                if let PeerBlob::Chunk { index: at, data, .. } = &mut answer
                    && (data_of, *at) == (victim, index)
                {
                    data[byte] ^= 0x10;
                }
                give(&mut visitor, H, answer, T);
                closed = drain(&mut visitor);
                if closes(&closed, H) {
                    break 'requests;
                }
            }
        }
        assert_eq!(
            closed,
            vec![
                ContentOutput::CloseLink { peer: key(H) },
                ContentOutput::Event(ContentEvent::SceneGone { host: key(H) })
            ],
            "{victim} {index} {byte}"
        );
        // The corrupted blob is not in the cache, in whole or in part.
        let corrupted = [&big, &small][victim];
        assert!(!visitor.has_blob(&name(corrupted)));
        assert_eq!(visitor.blob(&name(corrupted).hash), None);
        let whole_before = if victim == 1 { big.len() as u64 } else { 0 };
        assert_eq!(visitor.cache_len(), before + whole_before);
        // The link is forgotten, and with it the scene.
        assert_eq!(visitor.scenes(), vec![]);
        give(&mut visitor, H, chunk(2, 0, &big), T);
        assert_eq!(drain(&mut visitor), vec![]);
    }
}

#[test]
fn every_answer_that_breaks_the_protocol_closes_the_link() {
    let (big, small) = (blob(1, 2 * C + 100), blob(2, 10));
    let values = chunk_values(&big);
    let mut flipped = values.clone();
    flipped[1][0] ^= 1;
    let short = PeerBlob::Chunk { id: 2, index: 0, data: big[..C - 1].to_vec() };
    let misplaced = PeerBlob::Chunk { id: 2, index: 0, data: big[C..2 * C].to_vec() };
    let whole = [vec![hashes(1, &big)], chunks(2, 0, &big)].concat();
    // Each case is a run of messages of which the last, and only the last, breaks the protocol.
    // The requests open are: values of `big` (1), chunks of `big` (2), chunks of `small` (3).
    let cases: Vec<(&str, Vec<PeerBlob>)> = vec![
        ("an answer to a request that is not the oldest", vec![hashes(2, &big)]),
        ("chunks before the values of their blob", vec![chunk(2, 0, &big)]),
        ("a chunk of another request before its turn", vec![chunk(3, 0, &small)]),
        ("a chunk in answer to a request for values", vec![chunk(1, 0, &big)]),
        ("values that do not merge to the name", vec![PeerBlob::Hashes { id: 1, values: flipped }]),
        ("too few values", vec![PeerBlob::Hashes { id: 1, values: values[..2].to_vec() }]),
        ("too many values", vec![PeerBlob::Hashes { id: 1, values: [&values[..], &values[..1]].concat() }]),
        ("values in answer to a request for chunks", vec![hashes(1, &big), hashes(2, &big)]),
        ("a chunk that is not the next", vec![hashes(1, &big), chunk(2, 1, &big)]),
        ("a chunk a second time", vec![hashes(1, &big), chunk(2, 0, &big), chunk(2, 0, &big)]),
        ("a chunk that is too short", vec![hashes(1, &big), short]),
        ("the bytes of another chunk", vec![hashes(1, &big), misplaced]),
        ("an answer to an id that was never used", vec![PeerBlob::Missing { id: 4 }]),
        ("values a second time", vec![hashes(1, &big), hashes(1, &big)]),
        ("a missing for a request that has ended", vec![hashes(1, &big), PeerBlob::Missing { id: 1 }]),
        ("a chunk after the last", [whole.clone(), vec![chunk(2, 2, &big)]].concat()),
        ("a missing after the last chunk", [whole.clone(), vec![PeerBlob::Missing { id: 2 }]].concat()),
        ("a chunk of a blob of one chunk that is not its bytes", [whole, vec![chunk(3, 0, &blob(3, 10))]].concat()),
    ];
    for (what, messages) in cases {
        let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&big, &small]);
        assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big)), get(3, name(&small))]);
        let (last, before) = messages.split_last().unwrap();
        for message in before {
            give(&mut visitor, H, message.clone(), T);
            assert!(!closes(&drain(&mut visitor), H), "{what}: closed too early");
        }
        give(&mut visitor, H, last.clone(), T);
        let outputs = drain(&mut visitor);
        assert_eq!(outputs[0], ContentOutput::CloseLink { peer: key(H) }, "{what}");
        assert_eq!(sent_to(&outputs, H), vec![], "{what}: nothing is sent on a link that is being closed");
        assert_eq!(visitor.scenes(), vec![], "{what}");
        assert!(!visitor.has_blob(&name(&small)), "{what}");
    }

    // Unsolicited answers to a machine that asked nothing.
    for message in [hashes(0, &big), chunk(0, 0, &big), PeerBlob::Missing { id: 0 }] {
        let mut idle = Content::new(ContentConfig::default());
        idle.peer_joined(key(H), T);
        give(&mut idle, H, message, T);
        assert_eq!(drain(&mut idle), vec![ContentOutput::CloseLink { peer: key(H) }]);
    }
}

#[test]
fn a_late_answer_to_a_cancelled_request_is_dropped_until_a_later_request_is_answered() {
    let big = blob(1, 2 * C + 100);
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&big]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big))]);
    let cancels = vec![PeerBlob::Cancel { id: 1 }, PeerBlob::Cancel { id: 2 }];

    visitor.visit_over(key(H), T);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), cancels);
    assert_eq!(events(&outputs), vec![ContentEvent::SceneGone { host: key(H) }]);

    // What the server sent before the cancels reached it still arrives, and is dropped unread.
    for late in [hashes(1, &big), chunk(2, 0, &big), chunk(2, 1, &big)] {
        give(&mut visitor, H, late, T);
        assert_eq!(drain(&mut visitor), vec![]);
    }
    assert!(!visitor.has_blob(&name(&big)));

    // A new visit asks again with new ids. More of the old answer may still come.
    visitor.visit_started(key(H), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get_hashes(3, name(&big)), get(4, name(&big))]);
    give(&mut visitor, H, chunk(2, 2, &big), T);
    give(&mut visitor, H, PeerBlob::Missing { id: 2 }, T);
    assert_eq!(drain(&mut visitor), vec![]);
    // But not for a request older than one already answered.
    give(&mut visitor, H, hashes(1, &big), T);
    assert!(closes(&drain(&mut visitor), H), "an answer to request 1 after an answer to request 2");

    // Once a later request has been answered, an answer to the cancelled one breaks the protocol.
    let (mut visitor, _, _) = visitor_knowing(ContentConfig::default(), &[&big]);
    visitor.visit_over(key(H), T);
    visitor.visit_started(key(H), T);
    assert_eq!(sent_to(&drain(&mut visitor), H)[2..], [get_hashes(3, name(&big)), get(4, name(&big))]);
    give(&mut visitor, H, chunk(2, 0, &big), T);
    give(&mut visitor, H, hashes(3, &big), T);
    assert_eq!(drain(&mut visitor), vec![]);
    give(&mut visitor, H, chunk(2, 1, &big), T);
    assert!(closes(&drain(&mut visitor), H));
}

#[test]
fn an_answer_to_an_id_that_was_never_sent_closes_the_link_also_while_late_answers_may_come() {
    let (one, two) = (blob(1, 10), blob(2, 20));
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&one, &two]);
    assert_eq!(asked, vec![get(1, name(&one)), get(2, name(&two))]);
    // The scene changes: both are given up, and the new manifest is request 3. Answers to 1
    // and 2 may still come, and would be dropped.
    let (_, second) = Store::of(&[&two]);
    visitor.scene_received(key(H), Some(second), T);
    let sent = sent_to(&drain(&mut visitor), H);
    assert_eq!(sent, vec![PeerBlob::Cancel { id: 1 }, PeerBlob::Cancel { id: 2 }, get(3, second)]);
    // A server that answers 4 (never sent) is caught at once.
    give(&mut visitor, H, chunk(4, 0, &two), T);
    assert!(closes(&drain(&mut visitor), H));
}

#[test]
fn missing_waits_for_the_hosts_next_scene_unless_one_came_since_the_request() {
    let (store, manifest) = Store::of(&[&blob(1, 10)]);
    let mut visitor = visitor_of(manifest);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(0, manifest)]);

    // No scene since the request: nothing is asked, however long it takes.
    give(&mut visitor, H, PeerBlob::Missing { id: 0 }, T);
    assert_eq!(drain(&mut visitor), vec![]);
    visitor.tick(T + 1_000);
    visitor.blob_backlog(key(H), 0, T + 1_000);
    assert_eq!(drain(&mut visitor), vec![]);
    // The scene that follows is the sign to ask again.
    visitor.scene_received(key(H), Some(manifest), T + 2_000);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(1, manifest)]);

    // A scene that overtook the Missing: the request is repeated at once, and once.
    visitor.scene_received(key(H), Some(manifest), T + 2_001);
    assert_eq!(drain(&mut visitor), vec![], "the request is open: nothing to ask");
    give(&mut visitor, H, PeerBlob::Missing { id: 1 }, T + 2_002);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(2, manifest)]);
    give(&mut visitor, H, PeerBlob::Missing { id: 2 }, T + 2_003);
    assert_eq!(drain(&mut visitor), vec![]);

    // Missing is no error: the link is as it was, and the fetch goes on when the host serves.
    visitor.scene_received(key(H), Some(manifest), T + 2_004);
    let outputs = store.feed(&mut visitor, T + 2_004);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
}

#[test]
fn a_visit_that_ends_and_begins_again_after_missing_asks_nothing_until_the_host_sends_a_scene() {
    let (store, manifest) = Store::of(&[&blob(1, 10)]);
    let mut visitor = visitor_of(manifest);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(0, manifest)]);
    give(&mut visitor, H, PeerBlob::Missing { id: 0 }, T);
    assert_eq!(drain(&mut visitor), vec![]);
    // The node says the visit is over and that it has begun again. The host has sent nothing.
    visitor.visit_over(key(H), T + 1);
    visitor.visit_started(key(H), T + 2);
    assert_eq!(drain(&mut visitor), vec![], "no Scene has come since the request that was answered Missing");
    assert_eq!(visitor.scenes()[0].status, SceneStatus::Manifest);
    visitor.tick(T + 1_000);
    visitor.blob_backlog(key(H), 0, T + 1_000);
    assert_eq!(drain(&mut visitor), vec![]);
    // The host's Scene ends the wait, as it would have without the new visit.
    visitor.scene_received(key(H), Some(manifest), T + 2_000);
    let outputs = store.feed(&mut visitor, T + 2_000);
    assert_eq!(sent_to(&outputs, H)[0], get(1, manifest));
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));

    // The same for a blob of a scene that is known: the new visit finds the manifest in the
    // cache, reports the scene, and asks for nothing.
    let small = blob(1, 10);
    let (mut visitor, store, asked) = visitor_knowing(ContentConfig::default(), &[&small]);
    assert_eq!(asked, vec![get(1, name(&small))]);
    give(&mut visitor, H, PeerBlob::Missing { id: 1 }, T);
    visitor.visit_over(key(H), T + 1);
    visitor.visit_started(key(H), T + 2);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), vec![]);
    assert!(matches!(
        events(&outputs)[..],
        [ContentEvent::SceneGone { .. }, ContentEvent::SceneKnown { .. }, ContentEvent::SceneProgress { .. }]
    ));
    visitor.scene_received(key(H), Some(visitor.scenes()[0].manifest), T + 3);
    let outputs = store.feed(&mut visitor, T + 3);
    assert_eq!(sent_to(&outputs, H), vec![get(2, name(&small))]);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
}

#[test]
fn a_missing_in_place_of_a_chunk_keeps_the_chunks_before_it() {
    let big = blob(1, 3 * C);
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&big]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big))]);
    for message in [hashes(1, &big), chunk(2, 0, &big), PeerBlob::Missing { id: 2 }] {
        give(&mut visitor, H, message, T);
    }
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![]);
    visitor.scene_received(key(H), Some(visitor.scenes()[0].manifest), T);
    // Asked again from the chunk after the last it holds, without the values it has.
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![PeerBlob::Get { id: 3, blob: name(&big), first: 1 }]);
    give(&mut visitor, H, chunk(3, 1, &big), T);
    give(&mut visitor, H, chunk(3, 2, &big), T);
    assert_eq!(visitor.blob(&name(&big).hash), Some(big.as_slice()));
}

#[test]
fn a_missing_for_the_values_takes_the_get_behind_it_along() {
    let (big, small) = (blob(1, 3 * C), blob(2, 10));
    let (mut visitor, store, asked) = visitor_knowing(ContentConfig::default(), &[&big, &small]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big)), get(3, name(&small))]);

    give(&mut visitor, H, PeerBlob::Missing { id: 1 }, T);
    // Chunks that could not be checked are not waited for, and nothing new is asked.
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![PeerBlob::Cancel { id: 2 }]);
    // What the server had sent for the cancelled Get is dropped, and the other request stands.
    give(&mut visitor, H, PeerBlob::Missing { id: 2 }, T);
    give(&mut visitor, H, chunk(3, 0, &small), T);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), vec![]);
    assert_eq!(events(&outputs)[0], ContentEvent::BlobReady { host: key(H), blob: name(&small) });

    visitor.scene_received(key(H), Some(visitor.scenes()[0].manifest), T);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), vec![get_hashes(4, name(&big)), get(5, name(&big))]);
    for message in [get_hashes(4, name(&big)), get(5, name(&big))].iter().flat_map(|request| store.answer(request)) {
        give(&mut visitor, H, message, T);
    }
    assert_eq!(events(&drain(&mut visitor)).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
}

#[test]
fn requests_that_deliver_nothing_are_given_up_and_asked_again_from_where_they_stopped() {
    let (big, small) = (blob(1, 3 * C), blob(2, 10));
    let config = ContentConfig { request_timeout_ms: 1_000, retry_ms: 200, ..ContentConfig::default() };
    let (mut visitor, _, asked) = visitor_knowing(config, &[&big, &small]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big)), get(3, name(&small))]);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 1_000));

    // Every answer that passes its check starts the time again, for the whole link.
    give(&mut visitor, H, hashes(1, &big), T + 400);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 1_400));
    give(&mut visitor, H, chunk(2, 0, &big), T + 900);
    drain(&mut visitor);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 1_900));
    visitor.tick(T + 1_899);
    assert_eq!(drain(&mut visitor), vec![]);

    // Then nothing comes: both requests are given up, and the application is told.
    visitor.tick(T + 1_900);
    assert_eq!(
        drain(&mut visitor),
        vec![
            ContentOutput::Event(ContentEvent::SceneStalled { host: key(H) }),
            ContentOutput::SendBlob { peer: key(H), bytes: PeerBlob::Cancel { id: 2 }.encode() },
            ContentOutput::SendBlob { peer: key(H), bytes: PeerBlob::Cancel { id: 3 }.encode() },
        ]
    );
    assert!(visitor.scenes()[0].stalled);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 2_100));
    visitor.tick(T + 2_099);
    assert_eq!(drain(&mut visitor), vec![]);

    // Asked again after the pause: the big blob from its second chunk, with the values held.
    visitor.tick(T + 2_100);
    let again = vec![PeerBlob::Get { id: 4, blob: name(&big), first: 1 }, get(5, name(&small))];
    assert_eq!(sent_to(&drain(&mut visitor), H), again);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 3_100), "the time counts from the new requests");

    // It happens again: no second report, but the same giving up and asking, for as long as
    // the scene stands.
    visitor.tick(T + 3_100);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), vec![PeerBlob::Cancel { id: 4 }, PeerBlob::Cancel { id: 5 }]);
    assert_eq!(events(&outputs), vec![]);
    visitor.tick(T + 3_300);
    let again = vec![PeerBlob::Get { id: 6, blob: name(&big), first: 1 }, get(7, name(&small))];
    assert_eq!(sent_to(&drain(&mut visitor), H), again);

    // The host delivers at last: the scene is whole, with the chunk from before the trouble.
    for message in [chunk(6, 1, &big), chunk(6, 2, &big), chunk(7, 0, &small)] {
        give(&mut visitor, H, message, T + 3_400);
    }
    assert_eq!(events(&drain(&mut visitor)).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    assert_eq!(visitor.blob(&name(&big).hash), Some(big.as_slice()));
    assert!(!visitor.scenes()[0].stalled);
    assert_eq!(visitor.next_deadline_ms(), None);
}

#[test]
fn a_chunk_of_a_later_request_ends_the_time_for_late_answers_to_an_earlier_one() {
    let big = blob(1, 4 * C);
    let config = ContentConfig { request_timeout_ms: 1_000, retry_ms: 200, ..ContentConfig::default() };
    let (mut visitor, _, asked) = visitor_knowing(config, &[&big]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big))]);
    give(&mut visitor, H, hashes(1, &big), T);
    give(&mut visitor, H, chunk(2, 0, &big), T);
    // Nothing more comes: request 2 is given up, and the blob is asked for again from chunk 1.
    visitor.tick(T + 1_000);
    visitor.tick(T + 1_200);
    let sent = sent_to(&drain(&mut visitor), H);
    assert_eq!(sent, vec![PeerBlob::Cancel { id: 2 }, PeerBlob::Get { id: 3, blob: name(&big), first: 1 }]);

    // What request 2 still had on its way is dropped.
    give(&mut visitor, H, chunk(2, 1, &big), T + 1_200);
    assert_eq!(drain(&mut visitor), vec![]);
    // One chunk of request 3 is an answer to a later request, though request 3 is still open.
    give(&mut visitor, H, chunk(3, 1, &big), T + 1_200);
    assert!(!closes(&drain(&mut visitor), H));
    give(&mut visitor, H, chunk(2, 2, &big), T + 1_200);
    assert!(closes(&drain(&mut visitor), H), "an answer to request 2 after an answer to request 3");
}

#[test]
fn a_scene_from_the_host_lets_requests_that_ran_out_be_asked_again_at_once() {
    let small = blob(1, 10);
    let config = ContentConfig { request_timeout_ms: 1_000, retry_ms: 60_000, ..ContentConfig::default() };
    let (mut visitor, _, asked) = visitor_knowing(config, &[&small]);
    assert_eq!(asked, vec![get(1, name(&small))]);
    visitor.tick(T + 1_000);
    drain(&mut visitor);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 61_000));
    visitor.scene_received(key(H), Some(visitor.scenes()[0].manifest), T + 1_500);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(2, name(&small))]);
    assert!(!visitor.scenes()[0].stalled);
}

#[test]
fn a_fetch_that_waits_for_a_scene_is_reported_stalled_once_and_then_left_alone() {
    let config = ContentConfig { request_timeout_ms: 1_000, ..ContentConfig::default() };
    let (_, manifest) = Store::of(&[&blob(1, 10)]);
    let mut visitor = visitor_with(config, Some(manifest));
    drain(&mut visitor);
    give(&mut visitor, H, PeerBlob::Missing { id: 0 }, T + 300);
    assert_eq!(visitor.next_deadline_ms(), Some(T + 1_000));
    visitor.tick(T + 1_000);
    assert_eq!(drain(&mut visitor), vec![ContentOutput::Event(ContentEvent::SceneStalled { host: key(H) })]);
    assert_eq!(visitor.next_deadline_ms(), None, "nothing more to do until the host sends a scene");
    visitor.tick(T + 100_000);
    assert_eq!(drain(&mut visitor), vec![]);
}

#[test]
fn a_scene_that_changes_mid_fetch_keeps_the_chunks_of_blobs_the_new_manifest_still_lists() {
    let (kept, other, new) = (blob(1, 3 * C), blob(2, 2 * C), blob(3, 20));
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&kept, &other]);
    let both = vec![get_hashes(1, name(&kept)), get(2, name(&kept)), get_hashes(3, name(&other)), get(4, name(&other))];
    assert_eq!(asked, both);
    let first_scene = visitor.scenes()[0].manifest;
    for message in [hashes(1, &kept), chunk(2, 0, &kept)] {
        give(&mut visitor, H, message, T);
    }
    drain(&mut visitor);
    assert_eq!(visitor.scenes()[0].progress.bytes, C as u64);

    // The host reloads: everything open is given up and the new manifest asked for. What the
    // application was told stands meanwhile.
    let (store, second) = Store::of(&[&new, &kept]);
    visitor.scene_received(key(H), Some(second), T);
    let outputs = drain(&mut visitor);
    let given_up = [2, 3, 4].map(|id| PeerBlob::Cancel { id });
    assert_eq!(sent_to(&outputs, H), [&given_up[..], &[get(5, second)]].concat());
    assert_eq!(events(&outputs), vec![]);
    assert_eq!((visitor.scenes()[0].manifest, visitor.scenes()[0].status), (second, SceneStatus::Manifest));
    assert!(visitor.has_blob(&first_scene), "the scene the application holds stays pinned");

    for message in store.answer(&get(5, second)) {
        give(&mut visitor, H, message, T);
    }
    let outputs = drain(&mut visitor);
    // The blob there are chunks of goes first, from its second chunk and without its values.
    let requests = sent_to(&outputs, H);
    assert_eq!(requests, vec![PeerBlob::Get { id: 6, blob: name(&kept), first: 1 }, get(7, name(&new))]);
    let progress = Progress { blobs: 0, blobs_total: 2, bytes: C as u64, bytes_total: 3 * C as u64 + 20 };
    assert_eq!(
        events(&outputs),
        vec![
            ContentEvent::SceneKnown { host: key(H), manifest: second, scene: scene(&[&new, &kept]) },
            ContentEvent::SceneProgress { host: key(H), progress },
        ]
    );
    let outputs = store.feed_from(&mut visitor, requests, T);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    assert_eq!(visitor.blob(&name(&kept).hash), Some(kept.as_slice()));
    assert!(!visitor.cache.pins.contains_key(&first_scene.hash), "the old scene is let go once the new one is known");
}

#[test]
fn a_scene_that_changes_mid_fetch_drops_the_chunks_of_blobs_the_new_manifest_does_not_list() {
    let (dropped, kept, new) = (blob(1, 2 * C), blob(2, 3 * C), blob(3, 20));
    let (mut visitor, _, _) = visitor_knowing(ContentConfig::default(), &[&dropped, &kept]);
    for message in [hashes(1, &dropped), chunk(2, 0, &dropped)] {
        give(&mut visitor, H, message, T);
    }
    drain(&mut visitor);

    let (store, second) = Store::of(&[&new, &kept]);
    visitor.scene_received(key(H), Some(second), T);
    drain(&mut visitor);
    for message in store.answer(&get(5, second)) {
        give(&mut visitor, H, message, T);
    }
    let outputs = drain(&mut visitor);
    // Nothing is held of the new scene, and its blobs are asked for in its own order.
    assert_eq!(sent_to(&outputs, H), vec![get(6, name(&new)), get_hashes(7, name(&kept)), get(8, name(&kept))]);
    assert_eq!(visitor.scenes()[0].progress.bytes, 0);
    assert_eq!(visitor.fetches[&key(H)].partials.len(), 2, "only the two blobs that are asked for");
    // The same goes for a scene that is refused: nothing of the old one is kept.
    let refused = BlobRef { hash: [7; 32], len: 0 };
    visitor.scene_received(key(H), Some(refused), T);
    assert!(visitor.fetches[&key(H)].partials.is_empty());
    assert!(visitor.cache.pins.is_empty());
}

impl Store {
    /// As [`Store::feed`], beginning with requests that were drained already.
    fn feed_from(&self, visitor: &mut Content, requests: Vec<PeerBlob>, now: u64) -> Vec<ContentOutput> {
        for answer in requests.iter().flat_map(|request| self.answer(request)) {
            give(visitor, H, answer, now);
        }
        self.feed(visitor, now)
    }
}

/// The `blob` messages among the outputs, to whomever they go.
fn sent(outputs: &[ContentOutput]) -> Vec<PeerBlob> {
    blob_messages(outputs).into_iter().map(|(_, message)| message).collect()
}

#[test]
fn values_and_chunks_checked_for_one_length_are_not_used_for_the_same_name_at_another() {
    const HONEST: u8 = 3;
    // A blob of three chunks that the host knows, and that an honest host lists too.
    let big = blob(1, 3 * C);
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&big]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big))]);
    let manifest = visitor.scenes()[0].manifest;
    // The true values and the true first chunk. Both pass, for a blob of three chunks.
    for message in [hashes(1, &big), chunk(2, 0, &big)] {
        give(&mut visitor, H, message, T);
    }
    assert!(!closes(&drain(&mut visitor), H));

    // Now the host names, as its manifest, the same name with a length of two chunks. The
    // true first two chunks would be the whole of such a blob, if what is held counted for it.
    let lie = BlobRef { hash: name(&big).hash, len: 2 * C as u32 };
    visitor.scene_received(key(H), Some(lie), T);
    // It does not: the values are asked for again, and the bytes from the first chunk.
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![PeerBlob::Cancel { id: 2 }, get_hashes(3, lie), get(4, lie)]);
    // The true values are three, which is no list for a blob of two chunks.
    give(&mut visitor, H, hashes(3, &big), T);
    assert!(closes(&drain(&mut visitor), H));
    for index in 0..2 {
        give(&mut visitor, H, chunk(4, index, &big), T);
    }
    assert_eq!(drain(&mut visitor), vec![]);
    assert_eq!(visitor.blob(&lie.hash), None, "bytes are held under a name they do not have");

    // An honest host that lists the blob delivers it, and the cache holds it as it is.
    visitor.peer_joined(key(HONEST), T);
    visitor.visit_started(key(HONEST), T);
    visitor.scene_received(key(HONEST), Some(manifest), T);
    assert_eq!(sent(&drain(&mut visitor)), vec![get_hashes(0, name(&big)), get(1, name(&big))]);
    for message in [vec![hashes(0, &big)], chunks(1, 0, &big)].concat() {
        give(&mut visitor, HONEST, message, T);
    }
    assert_eq!(events(&drain(&mut visitor)).last(), Some(&ContentEvent::SceneComplete { host: key(HONEST) }));
    assert!(visitor.has_blob(&name(&big)));
    assert_eq!(visitor.blob(&name(&big).hash), Some(big.as_slice()));

    // And it serves the blob in its turn, as the host of a scene that lists it.
    assert_eq!(visitor.set_scene(&scene(&[&big]), Vec::new(), T), Ok(manifest));
    visitor.peer_joined(key(V), T);
    visitor.visitor_joined(key(V), T);
    drain(&mut visitor);
    give(&mut visitor, V, get_hashes(0, name(&big)), T);
    assert_eq!(sent(&drain(&mut visitor)), vec![hashes(0, &big)]);
}

#[test]
fn a_blob_that_passed_its_checks_replaces_an_entry_of_another_length_under_its_name() {
    // No input is known to put a wrong entry in the cache, so the test puts one there itself:
    // the first two chunks of a blob of three, under the blob's name.
    let big = blob(1, 3 * C);
    let (store, manifest) = Store::of(&[&big]);
    let mut visitor = visitor_of(manifest);
    visitor.cache.store(name(&big).hash, big[..2 * C].to_vec(), chunk_values(&big[..2 * C]));
    assert_eq!(visitor.cache_len(), 2 * C as u64);

    // The entry is not taken for the blob, and does not keep the blob out once it has arrived.
    let outputs = store.feed(&mut visitor, T);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    assert!(visitor.has_blob(&name(&big)));
    assert_eq!(visitor.blob(&name(&big).hash), Some(big.as_slice()));
    assert_eq!(visitor.cache_len(), 3 * C as u64 + u64::from(manifest.len));
    assert_eq!(visitor.cache.by_use.len(), visitor.cache.blobs.len());

    // The same for a host that is given the blob for its own scene.
    let mut host = Content::new(ContentConfig::default());
    host.cache.store(name(&big).hash, big[..2 * C].to_vec(), chunk_values(&big[..2 * C]));
    let manifest = host.set_scene(&scene(&[&big]), owned(&[&big]), T).expect("the scene is valid");
    assert_eq!(host.blob(&name(&big).hash), Some(big.as_slice()));
    assert_eq!(host.cache_len(), 3 * C as u64 + u64::from(manifest.len));
    assert_eq!(host.cache.by_use.len(), host.cache.blobs.len());
}

#[test]
fn a_blob_the_cache_comes_to_hold_while_a_new_manifest_is_on_its_way_is_counted_once() {
    const OTHER: u8 = 3;
    let (big, small) = (blob(1, 3 * C), blob(2, 10));
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&big]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big))]);
    let first = visitor.scenes()[0].manifest;
    for message in [hashes(1, &big), chunk(2, 0, &big)] {
        give(&mut visitor, H, message, T);
    }
    drain(&mut visitor);

    // The host reloads: the new manifest is asked for, and the chunk held of `big` is kept
    // until that manifest says whether it still lists the blob.
    let (store, second) = Store::of(&[&big, &small]);
    visitor.scene_received(key(H), Some(second), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![PeerBlob::Cancel { id: 2 }, get(3, second)]);
    assert_eq!(visitor.fetches[&key(H)].partials[&name(&big)].data.len(), C);

    // Before it arrives, another host that has the first scene delivers the blob whole.
    visitor.peer_joined(key(OTHER), T);
    visitor.visit_started(key(OTHER), T);
    visitor.scene_received(key(OTHER), Some(first), T);
    assert_eq!(sent(&drain(&mut visitor)), vec![get_hashes(0, name(&big)), get(1, name(&big))]);
    for message in [vec![hashes(0, &big)], chunks(1, 0, &big)].concat() {
        give(&mut visitor, OTHER, message, T);
    }
    drain(&mut visitor);
    assert!(visitor.has_blob(&name(&big)));

    // Now the new manifest arrives. The blob is whole, and the chunk held of it is let go: it
    // is not counted on top of the blob.
    for message in store.answer(&get(3, second)) {
        give(&mut visitor, H, message, T);
    }
    let outputs = drain(&mut visitor);
    let total = 3 * C as u64 + 10;
    let progress = Progress { blobs: 1, blobs_total: 2, bytes: 3 * C as u64, bytes_total: total };
    assert_eq!(
        events(&outputs),
        vec![
            ContentEvent::SceneKnown { host: key(H), manifest: second, scene: scene(&[&big, &small]) },
            ContentEvent::BlobReady { host: key(H), blob: name(&big) },
            ContentEvent::SceneProgress { host: key(H), progress },
        ]
    );
    let requests = sent_to(&outputs, H);
    assert_eq!(requests, vec![get(4, name(&small))]);
    assert_eq!(visitor.fetches[&key(H)].partials.len(), 1, "only the blob that is asked for");

    let outputs = store.feed_from(&mut visitor, requests, T);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    let view = visitor.scenes()[0];
    assert_eq!((view.host, view.status), (key(H), SceneStatus::Complete));
    assert_eq!(view.progress, Progress { blobs: 2, blobs_total: 2, bytes: total, bytes_total: total });
    assert!(visitor.fetches[&key(H)].partials.is_empty());
}

#[test]
fn a_blob_another_host_delivered_leaves_no_chunks_behind_when_its_turn_comes() {
    const OTHER: u8 = 3;
    let big = blob(1, 3 * C);
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&big]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big))]);
    let manifest = visitor.scenes()[0].manifest;
    // The first host delivers the values and one chunk, and then says Missing.
    for message in [hashes(1, &big), chunk(2, 0, &big), PeerBlob::Missing { id: 2 }] {
        give(&mut visitor, H, message, T);
    }
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![]);
    // A second host with the same scene delivers the whole blob.
    visitor.peer_joined(key(OTHER), T);
    visitor.visit_started(key(OTHER), T);
    visitor.scene_received(key(OTHER), Some(manifest), T);
    assert_eq!(sent(&drain(&mut visitor)), vec![get_hashes(0, name(&big)), get(1, name(&big))]);
    for message in [vec![hashes(0, &big)], chunks(1, 0, &big)].concat() {
        give(&mut visitor, OTHER, message, T);
    }
    drain(&mut visitor);
    assert!(visitor.has_blob(&name(&big)));
    // The first host's Scene lets the first fetch go on: it finds the blob in the cache.
    visitor.scene_received(key(H), Some(manifest), T);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), vec![]);
    let whole = Progress { blobs: 1, blobs_total: 1, bytes: 3 * C as u64, bytes_total: 3 * C as u64 };
    assert_eq!(
        events(&outputs),
        vec![
            ContentEvent::BlobReady { host: key(H), blob: name(&big) },
            ContentEvent::SceneProgress { host: key(H), progress: whole },
            ContentEvent::SceneComplete { host: key(H) },
        ]
    );
    assert!(visitor.fetches[&key(H)].partials.is_empty());
    assert_eq!(visitor.scenes()[0].progress, whole);
}

#[test]
fn a_refused_scene_keeps_no_chunks_of_the_scene_before_it() {
    let big = blob(1, 3 * C);
    let (mut visitor, _, asked) = visitor_knowing(ContentConfig::default(), &[&big]);
    assert_eq!(asked, vec![get_hashes(1, name(&big)), get(2, name(&big))]);
    for message in [hashes(1, &big), chunk(2, 0, &big)] {
        give(&mut visitor, H, message, T);
    }
    drain(&mut visitor);
    assert_eq!(visitor.fetches[&key(H)].partials[&name(&big)].data.len(), C);
    // The host names a manifest that is refused by its length.
    let refused = BlobRef { hash: [7; 32], len: MAX_MANIFEST_LEN as u32 + 1 };
    visitor.scene_received(key(H), Some(refused), T);
    let outputs = drain(&mut visitor);
    assert!(matches!(events(&outputs)[..], [ContentEvent::SceneRefused { .. }]));
    assert!(visitor.fetches[&key(H)].partials.is_empty(), "a refused scene holds chunks of the scene before it");
}

#[test]
fn a_refusal_brings_the_cache_back_within_its_budget() {
    let config = ContentConfig { cache_budget_bytes: 0, ..ContentConfig::default() };
    // Bytes that are no manifest, named as one.
    let junk = blob(9, 100);
    let mut visitor = visitor_with(config, Some(name(&junk)));
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(0, name(&junk))]);
    give(&mut visitor, H, chunk(0, 0, &junk), T);
    assert!(matches!(events(&drain(&mut visitor))[..], [ContentEvent::SceneRefused { .. }]));
    assert_eq!(visitor.cache_len(), 0, "the bytes of a refused manifest stay in a cache with no budget");

    // A known scene that a refused one replaces.
    let small = blob(1, 10);
    let (store, manifest) = Store::of(&[&small]);
    let mut visitor = visitor_with(config, Some(manifest));
    store.feed(&mut visitor, T);
    assert_eq!(visitor.cache_len(), 10 + u64::from(manifest.len));
    visitor.scene_received(key(H), Some(BlobRef { hash: [7; 32], len: 0 }), T);
    assert!(matches!(events(&drain(&mut visitor))[..], [ContentEvent::SceneRefused { .. }]));
    assert_eq!(visitor.cache_len(), 0, "the scene a refused one replaced stays in a cache with no budget");
}

#[test]
fn a_run_of_scenes_leaves_no_chunks_behind_but_those_of_the_scene_known() {
    // A host that names manifest after manifest and serves a chunk of each.
    let mut visitor = Content::new(ContentConfig::default());
    visitor.peer_joined(key(H), T);
    visitor.visit_started(key(H), T);
    let mut id = 0;
    for round in 0..20u64 {
        let manifest_bytes = blob(100 + round, 2 * C + 1);
        let manifest = name(&manifest_bytes);
        visitor.scene_received(key(H), Some(manifest), T);
        drain(&mut visitor);
        give(&mut visitor, H, hashes(id, &manifest_bytes), T);
        give(&mut visitor, H, chunk(id + 1, 0, &manifest_bytes), T);
        assert!(!closes(&drain(&mut visitor), H));
        id += 2;
        assert_eq!(visitor.fetches[&key(H)].partials.len(), 1, "round {round}");
    }
}

#[test]
fn a_visit_that_ends_gives_up_its_requests_and_keeps_the_blobs_that_are_whole() {
    let (small, big) = (blob(1, 10), blob(2, 3 * C));
    let (mut visitor, store, asked) = visitor_knowing(ContentConfig::default(), &[&small, &big]);
    assert_eq!(asked, vec![get(1, name(&small)), get_hashes(2, name(&big)), get(3, name(&big))]);
    for message in [chunk(1, 0, &small), hashes(2, &big), chunk(3, 0, &big)] {
        give(&mut visitor, H, message, T);
    }
    drain(&mut visitor);
    let manifest = visitor.scenes()[0].manifest;

    visitor.visit_over(key(H), T);
    assert_eq!(
        drain(&mut visitor),
        vec![
            ContentOutput::SendBlob { peer: key(H), bytes: PeerBlob::Cancel { id: 3 }.encode() },
            ContentOutput::Event(ContentEvent::SceneGone { host: key(H) }),
        ]
    );
    assert_eq!(visitor.scenes(), vec![]);
    assert_eq!(visitor.next_deadline_ms(), None);
    assert!(visitor.has_blob(&name(&small)) && visitor.has_blob(&manifest) && !visitor.has_blob(&name(&big)));

    // A new visit finds the manifest and the whole blob in the cache, and starts the other
    // from its first chunk: the chunks of an unfinished blob went with the visit.
    visitor.visit_started(key(H), T);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), vec![get_hashes(4, name(&big)), get(5, name(&big))]);
    let progress = Progress { blobs: 1, blobs_total: 2, bytes: 10, bytes_total: 10 + 3 * C as u64 };
    assert_eq!(
        events(&outputs),
        vec![
            ContentEvent::SceneKnown { host: key(H), manifest, scene: scene(&[&small, &big]) },
            ContentEvent::BlobReady { host: key(H), blob: name(&small) },
            ContentEvent::SceneProgress { host: key(H), progress },
        ]
    );
    let outputs = store.feed_from(&mut visitor, sent_to(&outputs, H), T);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
}

#[test]
fn repeated_rejoins_resume_only_checked_chunks_of_the_same_visit() {
    let data = blob(1, 4 * C);
    let (mut visitor, _, _) = visitor_knowing(ContentConfig::default(), &[&data]);
    let manifest = visitor.scenes()[0].manifest;
    give(&mut visitor, H, hashes(1, &data), T);
    for i in 0..3 {
        give(&mut visitor, H, chunk(if i == 0 { 2 } else { 0 }, i, &data), T);
        visitor.peer_left(key(H), T);
        drain(&mut visitor);
        visitor.peer_joined(key(H), T);
        assert!(drain(&mut visitor).is_empty());
        visitor.scene_received(key(H), Some(manifest), T);
        assert_eq!(sent_to(&drain(&mut visitor), H), [PeerBlob::Get { id: 0, blob: name(&data), first: i + 1 }]);
    }
    give(&mut visitor, H, chunk(0, 3, &data), T);
    assert!(visitor.has_blob(&name(&data)));
    assert!(visitor.paused.is_empty());
}

#[test]
fn paused_chunks_expire_with_the_visit_or_a_different_manifest() {
    let data = blob(1, 3 * C);
    for changed in [false, true] {
        let (mut visitor, _, _) = visitor_knowing(ContentConfig::default(), &[&data]);
        give(&mut visitor, H, hashes(1, &data), T);
        give(&mut visitor, H, chunk(2, 0, &data), T);
        visitor.peer_left(key(H), T);
        assert_eq!(visitor.paused.len(), 1);
        if changed {
            visitor.peer_joined(key(H), T);
            visitor.scene_received(key(H), Some(name(&blob(2, 100))), T);
        } else {
            visitor.visit_over(key(H), T);
        }
        assert!(visitor.paused.is_empty());
    }
}

#[test]
fn a_link_that_closes_takes_the_scene_with_it_and_a_new_link_starts_with_fresh_ids() {
    let (small, big) = (blob(1, 10), blob(2, 3 * C));
    let (mut visitor, _, _) = visitor_knowing(ContentConfig::default(), &[&small, &big]);
    give(&mut visitor, H, chunk(1, 0, &small), T);
    drain(&mut visitor);
    let manifest = visitor.scenes()[0].manifest;

    visitor.peer_left(key(H), T);
    // No Cancel: there is no link to send it on.
    assert_eq!(drain(&mut visitor), vec![ContentOutput::Event(ContentEvent::SceneGone { host: key(H) })]);
    assert_eq!(visitor.scenes(), vec![]);
    assert!(visitor.has_blob(&name(&small)));
    visitor.peer_left(key(H), T);
    assert_eq!(drain(&mut visitor), vec![], "a peer that is not joined cannot leave");

    // The visit still stands, but the new link has not named a scene: nothing is asked.
    visitor.peer_joined(key(H), T);
    assert_eq!(drain(&mut visitor), vec![]);
    // When it does, ids begin again, and answers to the old link's requests mean nothing.
    visitor.scene_received(key(H), Some(manifest), T);
    let outputs = drain(&mut visitor);
    assert_eq!(sent_to(&outputs, H), vec![get_hashes(0, name(&big)), get(1, name(&big))]);
    give(&mut visitor, H, chunk(3, 0, &big), T);
    assert!(closes(&drain(&mut visitor), H));

    // A peer that joins while it is joined is a new link too.
    let (mut visitor, _, _) = visitor_knowing(ContentConfig::default(), &[&small, &big]);
    visitor.peer_joined(key(H), T);
    assert_eq!(drain(&mut visitor), vec![ContentOutput::Event(ContentEvent::SceneGone { host: key(H) })]);
    assert_eq!(visitor.scenes(), vec![]);
    // What the old link named is forgotten with it: a visit that begins again finds no scene.
    visitor.visit_over(key(H), T);
    visitor.visit_started(key(H), T);
    assert_eq!(drain(&mut visitor), vec![]);
}

#[test]
fn the_visitor_asks_only_while_its_own_queue_is_at_or_under_the_mark() {
    let (_, manifest) = Store::of(&[&blob(1, 10)]);
    let mut visitor = Content::new(ContentConfig::default());
    visitor.peer_joined(key(H), T);
    visitor.visit_started(key(H), T);
    visitor.blob_backlog(key(H), MARK + 1, T);
    visitor.scene_received(key(H), Some(manifest), T);
    assert_eq!(drain(&mut visitor), vec![]);
    visitor.blob_backlog(key(H), MARK, T);
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(0, manifest)]);
    // A report for a peer that is not joined is ignored.
    visitor.blob_backlog(key(9), 0, T);
    assert_eq!(drain(&mut visitor), vec![]);
}

#[test]
fn ids_that_run_out_open_no_more_requests() {
    let small = blob(1, 10);
    let (store, manifest) = Store::of(&[&small]);
    let mut visitor = Content::new(ContentConfig::default());
    visitor.peer_joined(key(H), T);
    visitor.visit_started(key(H), T);
    visitor.links.get_mut(&key(H)).unwrap().next_id = Some(u32::MAX);
    visitor.scene_received(key(H), Some(manifest), T);
    // The last id there is.
    assert_eq!(sent_to(&drain(&mut visitor), H), vec![get(u32::MAX, manifest)]);
    for message in store.answer(&get(u32::MAX, manifest)) {
        give(&mut visitor, H, message, T);
    }
    let outputs = drain(&mut visitor);
    assert!(matches!(events(&outputs)[0], ContentEvent::SceneKnown { .. }));
    assert_eq!(sent_to(&outputs, H), vec![], "no id is used twice");
    // An answer to the request that has ended still breaks the protocol.
    give(&mut visitor, H, PeerBlob::Missing { id: u32::MAX }, T);
    assert!(closes(&drain(&mut visitor), H));

    // A blob that needs two requests is not asked for with one id left.
    let longest = BlobRef { hash: [7; 32], len: MAX_MANIFEST_LEN as u32 };
    let mut visitor = Content::new(ContentConfig::default());
    visitor.peer_joined(key(H), T);
    visitor.visit_started(key(H), T);
    visitor.links.get_mut(&key(H)).unwrap().next_id = Some(u32::MAX);
    visitor.scene_received(key(H), Some(longest), T);
    assert_eq!(drain(&mut visitor), vec![]);
}

// ---------------------------------------------------------------------------------------------
// The cache
// ---------------------------------------------------------------------------------------------

#[test]
fn the_cache_drops_what_was_used_longest_ago_and_never_a_blob_of_a_scene_in_force() {
    let config = ContentConfig { cache_budget_bytes: 100_000, ..ContentConfig::default() };
    let (a, b, c, d, e, f) =
        (blob(1, 60_000), blob(2, 30_000), blob(3, 50_000), blob(4, 90_000), blob(5, 70_000), blob(6, 60_000));
    let held = |visitor: &Content, blobs: &[&Vec<u8>]| -> Vec<bool> {
        blobs.iter().map(|data| visitor.has_blob(&name(data))).collect()
    };
    let mut visitor = Content::new(config);
    visitor.peer_joined(key(H), T);
    visitor.visit_started(key(H), T);
    let show = |visitor: &mut Content, blobs: &[&[u8]]| {
        let (store, manifest) = Store::of(blobs);
        visitor.scene_received(key(H), Some(manifest), T);
        let outputs = store.feed(visitor, T);
        assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
        manifest
    };

    // Under the budget, nothing is dropped.
    let first = show(&mut visitor, &[&a, &b]);
    assert_eq!(visitor.cache_len(), 90_000 + u64::from(first.len));

    // The next scene takes the cache over its budget. What goes is what the old scene alone
    // listed, the longest unused first, and only as much as it takes: the old manifest and `a`.
    let second = show(&mut visitor, &[&c]);
    assert_eq!(held(&visitor, &[&a, &b, &c]), [false, true, true]);
    assert!(!visitor.has_blob(&first) && visitor.has_blob(&second));
    assert_eq!(visitor.cache_len(), 80_000 + u64::from(second.len));

    // A scene that lists `b` again counts as a use of it: next time `c` goes before `b`.
    let third = show(&mut visitor, &[&b]);
    assert_eq!(visitor.cache_len(), 80_000 + u64::from(second.len + third.len));
    let fourth = show(&mut visitor, &[&d]);
    assert_eq!(held(&visitor, &[&b, &c, &d]), [false, false, true]);
    assert!(!visitor.has_blob(&second) && !visitor.has_blob(&third));
    assert_eq!(visitor.cache_len(), 90_000 + u64::from(fourth.len));

    // A scene larger than the budget is held whole all the same: everything else goes.
    let fifth = show(&mut visitor, &[&e, &f]);
    assert_eq!(held(&visitor, &[&d, &e, &f]), [false, true, true]);
    assert_eq!(visitor.cache_len(), 130_000 + u64::from(fifth.len));
    assert_eq!(visitor.blob(&name(&e).hash), Some(e.as_slice()));

    // When the visit is over the scene pins nothing, and the cache comes back within budget.
    visitor.visit_over(key(H), T);
    assert_eq!(held(&visitor, &[&e, &f]), [false, true]);
    assert_eq!(visitor.cache_len(), 60_000);
    assert!(visitor.cache.pins.is_empty());
    assert_eq!(visitor.cache.by_use.len(), visitor.cache.blobs.len());
}

#[test]
fn a_blob_two_scenes_in_force_list_stays_until_both_are_gone() {
    let config = ContentConfig { cache_budget_bytes: 0, ..ContentConfig::default() };
    let (shared, own) = (blob(1, 40_000), blob(2, 10));
    let (store, first) = Store::of(&[&shared]);
    let mut machine = visitor_with(config, Some(first));
    store.feed(&mut machine, T);
    // The same machine hosts a scene that lists the same blob.
    let hosted = machine.set_scene(&scene(&[&own, &shared]), owned(&[&own]), T).unwrap();
    assert_eq!(machine.cache_len(), 40_010 + u64::from(first.len + hosted.len));

    machine.visit_over(key(H), T);
    assert!(machine.has_blob(&name(&shared)) && !machine.has_blob(&first));
    machine.clear_scene(T);
    assert_eq!(machine.cache_len(), 0);
}

// ---------------------------------------------------------------------------------------------
// Blobs that are had elsewhere too
// ---------------------------------------------------------------------------------------------

fn download(blobs: &[BlobRef]) -> StoreRequest {
    StoreRequest::Download { host: key(H), blobs: blobs.to_vec() }
}

const LEAVE: fn() -> StoreRequest = || StoreRequest::Leave { host: key(H) };

/// A visitor of `H`, which offers its blobs elsewhere too, that has the manifest of this scene and nothing else.
fn visitor_offered(config: ContentConfig, blobs: &[&[u8]]) -> (Content, Store) {
    let (store, manifest) = Store::of(blobs);
    let mut visitor = Content::new(config);
    visitor.peer_joined(key(H), T);
    visitor.visit_started(key(H), T);
    visitor.downloads_offered(key(H));
    visitor.scene_received(key(H), Some(manifest), T);
    if config.recall_wait_ms > 0 {
        assert_eq!(wanted(&mut visitor), [recall(&[manifest])]);
        visitor.recalled(key(H), &manifest.hash, None, T);
    }
    // The manifest is asked of the host all the same.
    assert_eq!(sent_to(&drain(&mut visitor), H), [get(0, manifest)]);
    give(&mut visitor, H, chunk(0, 0, &store.0[&manifest.hash]), T);
    assert_eq!(sent_to(&drain(&mut visitor), H), [], "nothing more is asked of it");
    (visitor, store)
}

fn progress_of(visitor: &Content) -> u64 {
    visitor.scenes()[0].progress.bytes
}

#[test]
fn blobs_that_are_offered_elsewhere_are_downloaded_and_the_host_sends_none() {
    let (one, two) = (blob(1, 10), blob(2, 50_000));
    let (mut visitor, _) = visitor_offered(ContentConfig::default(), &[&one, &two]);
    let names = [name(&one), name(&two)];
    assert_eq!(wanted(&mut visitor), [download(&names)]);
    assert_eq!(visitor.next_deadline_ms(), Some(T + DOWNLOAD_BEGINS_MS));

    // What has come of a blob counts as progress before it is whole, and only more than before does.
    visitor.downloading(key(H), &names[1].hash, 20_000, T + 100);
    assert_eq!(progress_of(&visitor), 20_000);
    assert_eq!(events(&drain(&mut visitor)).len(), 1);
    visitor.downloading(key(H), &names[1].hash, 20_000, T + 200);
    assert_eq!((drain(&mut visitor), visitor.next_deadline_ms()), (vec![], Some(T + 100 + DOWNLOAD_STALLS_MS)));
    visitor.downloading(key(H), &names[1].hash, u32::MAX, T + 300);
    assert_eq!(progress_of(&visitor), 50_000, "no more than the blob has");
    drain(&mut visitor);

    visitor.downloaded(key(H), &names[1].hash, Some(two.clone()), T + 400);
    assert_eq!(events(&drain(&mut visitor))[0], ContentEvent::BlobReady { host: key(H), blob: names[1] });
    visitor.downloaded(key(H), &names[0].hash, Some(one.clone()), T + 400);
    let outputs = drain(&mut visitor);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    assert_eq!((sent_to(&outputs, H), progress_of(&visitor)), (vec![], 50_010));
    assert_eq!(visitor.blob(&names[1].hash), Some(two.as_slice()));
    assert_eq!((wanted(&mut visitor), visitor.next_deadline_ms()), (vec![], None));
}

#[test]
fn the_drivers_store_comes_before_a_download_and_what_was_downloaded_is_kept() {
    let (one, two) = (blob(1, 10), blob(2, 20));
    let (mut visitor, store) = visitor_offered(with_store(), &[&one, &two]);
    let names = [name(&one), name(&two)];
    let manifest = name(&encoded(&scene(&[&one, &two])));
    assert!(store.0.contains_key(&manifest.hash));
    assert_eq!(wanted(&mut visitor), [keep(manifest), recall(&names)]);
    visitor.recalled(key(H), &names[0].hash, Some(one), T);
    visitor.recalled(key(H), &names[1].hash, None, T);
    assert_eq!(wanted(&mut visitor), [download(&names[1..])]);
    visitor.downloaded(key(H), &names[1].hash, Some(two), T);
    assert_eq!(wanted(&mut visitor), [keep(names[1])]);
    assert_eq!(events(&drain(&mut visitor)).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
}

#[test]
fn a_download_that_fails_has_the_rest_asked_of_the_host_until_it_is_offered_again() {
    let blobs = [blob(1, 10), blob(2, 20), blob(3, 30)];
    let names = blobs.each_ref().map(|data| name(data));
    let mut wrong = blobs[1].clone();
    wrong[0] ^= 1;
    for came in [None, Some(wrong), Some(blob(2, 19))] {
        let (mut visitor, store) = visitor_offered(ContentConfig::default(), &[&blobs[0], &blobs[1], &blobs[2]]);
        assert_eq!(wanted(&mut visitor), [download(&names)]);
        visitor.downloaded(key(H), &names[0].hash, Some(blobs[0].clone()), T);
        visitor.downloading(key(H), &names[2].hash, 12, T);
        drain(&mut visitor);
        visitor.downloaded(key(H), &names[1].hash, came, T);
        assert_eq!(wanted(&mut visitor), [LEAVE()]);
        assert_eq!(progress_of(&visitor), 10, "what had come of the others is gone");
        let outputs = drain(&mut visitor);
        assert!(!closes(&outputs, H), "the host did nothing wrong on the link");
        assert_eq!(sent_to(&outputs, H), [get(1, names[1]), get(2, names[2])]);
        // An answer that was on its way is not waited for any more.
        visitor.downloaded(key(H), &names[2].hash, Some(blobs[2].clone()), T);
        assert_eq!(drain(&mut visitor), []);
        give(&mut visitor, H, chunk(1, 0, &blobs[1]), T);
        give(&mut visitor, H, chunk(2, 0, &blobs[2]), T);
        assert_eq!(events(&drain(&mut visitor)).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));

        // The next scene is fetched on the link, unless the host has offered downloads once more.
        let next = [blob(4, 40), blob(5, 50)];
        for (data, again) in next.iter().zip([false, true]) {
            let (_, manifest) = Store::of(&[data]);
            if again {
                visitor.downloads_offered(key(H));
            }
            visitor.scene_received(key(H), Some(manifest), T);
            let asked = sent_to(&drain(&mut visitor), H);
            let [PeerBlob::Get { id, .. }] = asked[..] else { panic!("{asked:?}") };
            give(&mut visitor, H, chunk(id, 0, &encoded(&scene(&[data]))), T);
            let link: Vec<PeerBlob> = sent_to(&drain(&mut visitor), H);
            assert_eq!(link.is_empty(), again);
            assert_eq!(wanted(&mut visitor), if again { vec![download(&[name(data)])] } else { vec![] });
            if !again {
                give(&mut visitor, H, chunk(id + 1, 0, data), T);
                drain(&mut visitor);
            }
        }
        drop(store);
    }
}

#[test]
fn downloads_that_bring_nothing_are_given_up_sooner_before_the_first_byte_than_after_it() {
    let big = blob(1, 100_000);
    for begun in [false, true] {
        let (mut visitor, store) = visitor_offered(ContentConfig::default(), &[&big]);
        wanted(&mut visitor);
        if begun {
            visitor.downloading(key(H), &name(&big).hash, 1, T + 1_000);
        }
        drain(&mut visitor);
        let until = if begun { T + 1_000 + DOWNLOAD_STALLS_MS } else { T + DOWNLOAD_BEGINS_MS };
        assert_eq!(visitor.next_deadline_ms(), Some(until));
        visitor.tick(until - 1);
        assert_eq!((drain(&mut visitor), wanted(&mut visitor)), (vec![], vec![]));
        visitor.tick(until);
        assert_eq!(wanted(&mut visitor), [LEAVE()]);
        let outputs = store.feed(&mut visitor, until);
        assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    }
}

#[test]
fn downloads_end_with_the_scene_the_visit_and_the_link() {
    let (old, new) = (blob(1, 10), blob(2, 20));
    let (_, next) = Store::of(&[&new]);
    let ends: [fn(&mut Content, BlobRef); 4] = [
        |visitor, next| visitor.scene_received(key(H), Some(next), T),
        |visitor, _| visitor.scene_received(key(H), None, T),
        |visitor, _| visitor.visit_over(key(H), T),
        |visitor, _| visitor.peer_left(key(H), T),
    ];
    for end in ends {
        let (mut visitor, _) = visitor_offered(ContentConfig::default(), &[&old]);
        assert_eq!(wanted(&mut visitor), [download(&[name(&old)])]);
        end(&mut visitor, next);
        assert_eq!(wanted(&mut visitor), [LEAVE()]);
        drain(&mut visitor);
        visitor.downloading(key(H), &name(&old).hash, 5, T);
        visitor.downloaded(key(H), &name(&old).hash, Some(old.clone()), T);
        assert_eq!((drain(&mut visitor), wanted(&mut visitor)), (vec![], vec![]));
    }
}

#[test]
fn a_blob_some_chunks_of_which_came_on_the_link_is_finished_there() {
    let big = blob(1, 3 * C);
    let (store, manifest) = Store::of(&[&big]);
    let mut visitor = visitor_of(manifest);
    let asked = sent_to(&drain(&mut visitor), H);
    store.answer(&asked[0]).into_iter().for_each(|answer| give(&mut visitor, H, answer, T));
    let asked = sent_to(&drain(&mut visitor), H);
    store.answer(&asked[0]).into_iter().for_each(|answer| give(&mut visitor, H, answer, T));
    give(&mut visitor, H, store.answer(&asked[1]).remove(0), T);
    visitor.peer_left(key(H), T);
    visitor.peer_joined(key(H), T);
    visitor.downloads_offered(key(H));
    visitor.scene_received(key(H), Some(manifest), T);
    let outputs = store.feed(&mut visitor, T);
    assert_eq!(events(&outputs).last(), Some(&ContentEvent::SceneComplete { host: key(H) }));
    assert_eq!(wanted(&mut visitor), []);
}

#[test]
fn a_host_gives_out_the_blobs_of_the_scene_in_force_and_no_other() {
    let (one, two) = (blob(1, 10), blob(2, 20));
    let (mut host, manifest) = host_with(ContentConfig::default(), &[&one]);
    assert_eq!(host.own_blob(&name(&one).hash), Some(one.as_slice()));
    assert_eq!(host.own_blob(&manifest.hash), None, "who comes for blobs has the manifest");
    host.set_scene(&scene(&[&two]), owned(&[&two]), T).unwrap();
    assert!(host.has_blob(&name(&one)), "it is still in the cache");
    assert_eq!(host.own_blob(&name(&one).hash), None);
    host.clear_scene(T);
    assert_eq!(host.own_blob(&name(&two).hash), None);
}

// ---------------------------------------------------------------------------------------------
// Machines wired back to back
// ---------------------------------------------------------------------------------------------

/// One direction of a link's `blob` channel: a queue that empties at a byte rate, and a delay
/// before what left the queue arrives.
struct Pipe {
    /// Bytes a second, or `None` for a queue that empties at once.
    rate: Option<u64>,
    delay_ms: u64,
    waiting: VecDeque<Vec<u8>>,
    /// The bytes waiting: what a transport reports as queued.
    queued: usize,
    /// What the rate has earned and not spent, in thousandths of a byte.
    credit: u64,
    flying: VecDeque<(u64, Vec<u8>)>,
    most_queued: usize,
}

impl Pipe {
    fn release(&mut self, now: u64) {
        while let Some(front) = self.waiting.front() {
            let cost = front.len() as u64 * 1000;
            if self.rate.is_some() && self.credit < cost {
                break;
            }
            self.credit = self.credit.saturating_sub(cost);
            self.queued -= front.len();
            let bytes = self.waiting.pop_front().unwrap();
            self.flying.push_back((now + self.delay_ms, bytes));
        }
    }

    /// One millisecond passes. Returns whether the queue came down to the low mark from above.
    fn step(&mut self, now: u64) -> bool {
        let before = self.queued;
        self.credit = if self.waiting.is_empty() { 0 } else { self.credit + self.rate.unwrap_or(0) };
        self.release(now);
        before > MARK && self.queued <= MARK
    }
}

/// Machines wired to each other: the world carries what each puts out to the others, a
/// millisecond at a time, and ticks each machine only when its deadline has come.
struct World {
    now: u64,
    machines: Vec<Content>,
    /// The links that are up, and how often each has opened.
    up: BTreeMap<(usize, usize), u64>,
    opened: u64,
    pipes: BTreeMap<(usize, usize), Pipe>,
    /// The rate and delay of the `blob` channel and the delay of `ctl`, per direction.
    shapes: BTreeMap<(usize, usize), (Option<u64>, u64, u64)>,
    /// `Scene` messages on their way: when each arrives, on which opening of which link.
    scenes: Vec<(u64, u64, usize, usize, Option<BlobRef>)>,
    events: Vec<Vec<ContentEvent>>,
    /// Every link a machine closed as a protocol error.
    closed: Vec<(usize, usize)>,
    /// Every `blob` message sent, with its sender and receiver.
    sent: Vec<(usize, usize, PeerBlob)>,
    /// The store of each machine's driver. Only a machine that was told of one may use it.
    disks: Vec<Disk>,
    /// Whether every host offers its blobs elsewhere too, with each scene it names.
    offers: bool,
}

/// A driver's store in the world: it answers late, not at all, or with bytes that are not the
/// blob, as often as its stream of chances has it.
struct Disk {
    rng: Rng,
    /// Whether the machine was told that there is a store.
    told: bool,
    /// What is kept, for each host by name.
    kept: BTreeMap<(PeerKey, Hash), Vec<u8>>,
    /// The answers on their way, and when each arrives.
    answers: Vec<(u64, PeerKey, Hash, Option<Vec<u8>>)>,
    /// How many blobs it gave back whole, how many answers were wrong bytes, and how many never came.
    counts: [usize; 3],
    /// The downloads under way, and when what comes of each does: at first some of its bytes, then the rest.
    downloads: Vec<(u64, PeerKey, BlobRef, Came)>,
    /// How many downloads were whole, how many brought nothing or the wrong bytes, and how many never ended.
    downloaded: [usize; 3],
}

/// What comes of a download at a moment.
#[derive(Clone, Copy)]
enum Came {
    /// So many bytes so far.
    Some(u32),
    Whole,
    Wrong,
    Nothing,
}

impl Disk {
    fn carry_out(&mut self, request: StoreRequest, machine: &Content, now: u64) {
        let of_store = !matches!(request, StoreRequest::Download { .. } | StoreRequest::Leave { .. });
        assert!(self.told || !of_store, "a driver without a store was asked for it: {request:?}");
        match request {
            StoreRequest::Download { host, blobs } => {
                assert!(!blobs.is_empty());
                for blob in blobs {
                    let at = now + [0, 5, 60, 900][self.rng.below(4)];
                    self.downloads.push((at, host, blob, Came::Some(blob.len / 2)));
                    let came = match self.rng.below(25) {
                        0 => Came::Wrong,
                        1 => Came::Nothing,
                        2 => {
                            self.downloaded[2] += 1;
                            continue;
                        }
                        _ => Came::Whole,
                    };
                    self.downloads.push((at + [0, 5, 60, 900][self.rng.below(4)], host, blob, came));
                }
            }
            StoreRequest::Leave { host } => {
                // What is on its way may still come.
                if self.rng.chance(2) {
                    self.downloads.retain(|(_, from, _, _)| *from != host);
                }
            }
            StoreRequest::Keep { host, blob } => {
                let data = machine.blob(&blob.hash).expect("what is to be kept is held");
                assert_eq!(name(data), blob);
                self.kept.insert((host, blob.hash), data.to_vec());
            }
            StoreRequest::Used { .. } => {}
            StoreRequest::Discard { host, blob } => {
                self.kept.remove(&(host, blob.hash));
            }
            StoreRequest::Recall { host, blobs } => {
                assert!(!blobs.is_empty());
                for blob in blobs {
                    let mut bytes = self.kept.get(&(host, blob.hash)).cloned();
                    if self.rng.chance(20) {
                        self.counts[2] += 1;
                        continue;
                    }
                    if self.rng.chance(10) && bytes.is_some() {
                        self.counts[1] += 1;
                        bytes = Some(b"not the blob".to_vec());
                    } else if bytes.is_some() {
                        self.counts[0] += 1;
                    }
                    let at = now + [0, 0, 3, 40, 250][self.rng.below(5)];
                    self.answers.push((at, host, blob.hash, bytes));
                }
            }
        }
    }
}

fn wkey(index: usize) -> PeerKey {
    key(index as u8 + 1)
}

fn windex(peer: PeerKey) -> usize {
    usize::from(peer.0.0[0]) - 1
}

fn pair(a: usize, b: usize) -> (usize, usize) {
    (a.min(b), a.max(b))
}

impl World {
    /// How many rounds of carrying [`World::pump`] allows at one instant before it takes the
    /// machines to be talking for ever.
    const MOST_ROUNDS: usize = 10_000;

    fn new(configs: &[ContentConfig]) -> Self {
        Self {
            now: T,
            machines: configs.iter().map(|config| Content::new(*config)).collect(),
            up: BTreeMap::new(),
            opened: 0,
            pipes: BTreeMap::new(),
            shapes: BTreeMap::new(),
            scenes: Vec::new(),
            events: vec![Vec::new(); configs.len()],
            closed: Vec::new(),
            sent: Vec::new(),
            disks: (1..)
                .zip(configs)
                .map(|(seed, config)| Disk {
                    rng: Rng(seed),
                    told: config.recall_wait_ms > 0,
                    kept: BTreeMap::new(),
                    answers: Vec::new(),
                    counts: [0; 3],
                    downloads: Vec::new(),
                    downloaded: [0; 3],
                })
                .collect(),
            offers: false,
        }
    }

    /// Sets the byte rate and delay of the `blob` channel from `from` to `to`, and the delay of
    /// `ctl`, from now on.
    fn shape(&mut self, from: usize, to: usize, rate: Option<u64>, delay_ms: u64, ctl_delay_ms: u64) {
        self.shapes.insert((from, to), (rate, delay_ms, ctl_delay_ms));
        if let Some(pipe) = self.pipes.get_mut(&(from, to)) {
            pipe.rate = rate;
            pipe.delay_ms = delay_ms;
        }
    }

    fn link(&mut self, a: usize, b: usize) {
        if self.up.contains_key(&pair(a, b)) {
            return;
        }
        self.opened += 1;
        self.up.insert(pair(a, b), self.opened);
        for (from, to) in [(a, b), (b, a)] {
            let (rate, delay_ms, _) = self.shapes.get(&(from, to)).copied().unwrap_or((None, 0, 0));
            let pipe = Pipe {
                rate,
                delay_ms,
                waiting: VecDeque::new(),
                queued: 0,
                credit: 0,
                flying: VecDeque::new(),
                most_queued: 0,
            };
            self.pipes.insert((from, to), pipe);
            self.machines[from].peer_joined(wkey(to), self.now);
        }
        self.pump();
    }

    /// Closes a link: both ends are told at once, and what was on its way is lost.
    fn cut(&mut self, a: usize, b: usize) {
        if self.up.remove(&pair(a, b)).is_none() {
            return;
        }
        for (from, to) in [(a, b), (b, a)] {
            self.pipes.remove(&(from, to));
            self.machines[from].peer_left(wkey(to), self.now);
        }
    }

    fn visit(&mut self, visitor: usize, host: usize) {
        self.machines[visitor].visit_started(wkey(host), self.now);
        self.machines[host].visitor_joined(wkey(visitor), self.now);
        self.pump();
    }

    fn leave(&mut self, visitor: usize, host: usize) {
        self.machines[visitor].visit_over(wkey(host), self.now);
        self.machines[host].visitor_left(wkey(visitor), self.now);
        self.pump();
    }

    /// Carries outputs and delivers what is due until nothing more happens at this instant.
    ///
    /// Machines that keep the rules come to rest: each round here is one exchange between them,
    /// and one instant holds far fewer than [`World::MOST_ROUNDS`].
    fn pump(&mut self) {
        for _ in 0..Self::MOST_ROUNDS {
            let mut busy = false;
            for from in 0..self.machines.len() {
                let mut touched = BTreeSet::new();
                while let Some(output) = self.machines[from].poll_output() {
                    busy = true;
                    match output {
                        ContentOutput::SendScene { peer, manifest } => {
                            let to = windex(peer);
                            let opening = self.up.get(&pair(from, to)).expect("a scene for a peer that is not joined");
                            let delay = self.shapes.get(&(from, to)).map_or(0, |shape| shape.2);
                            self.scenes.push((self.now + delay, *opening, from, to, manifest));
                        }
                        ContentOutput::SendBlob { peer, bytes } => {
                            let to = windex(peer);
                            let message = PeerBlob::decode(&bytes).expect("the machine sends what decodes");
                            if let PeerBlob::Hashes { id: answered, .. } | PeerBlob::Chunk { id: answered, .. } =
                                message
                                && !self.machines[from].visitors.contains(&peer)
                            {
                                let asked = self.sent.iter().rev().find_map(|(by, of, message)| match message {
                                    PeerBlob::GetHashes { id, blob } | PeerBlob::Get { id, blob, .. }
                                        if (*by, *of, *id) == (to, from, answered) =>
                                    {
                                        Some(*blob)
                                    }
                                    _ => None,
                                });
                                assert!(asked.is_some(), "an answer nobody asked for");
                                let own = asked.is_some_and(|asked| {
                                    self.machines[from].own_files.values().any(|own| own.serves(&asked))
                                });
                                assert!(own, "served somebody who is no visitor");
                            }
                            self.sent.push((from, to, message));
                            let pipe = self.pipes.get_mut(&(from, to)).expect("bytes for a peer that is not joined");
                            pipe.queued += bytes.len();
                            pipe.waiting.push_back(bytes);
                            pipe.most_queued = pipe.most_queued.max(pipe.queued);
                            if pipe.rate.is_none() {
                                pipe.release(self.now);
                            }
                            touched.insert(to);
                        }
                        ContentOutput::CloseLink { peer } => {
                            self.closed.push((from, windex(peer)));
                            self.cut(from, windex(peer));
                        }
                        ContentOutput::Event(event) => self.events[from].push(event),
                    }
                }
                // The driver's first report: the queue after the outputs were handed over.
                for to in touched {
                    if let Some(pipe) = self.pipes.get(&(from, to)) {
                        self.machines[from].blob_backlog(wkey(to), pipe.queued, self.now);
                    }
                }
                let (machine, disk) = (&mut self.machines[from], &mut self.disks[from]);
                while let Some(request) = machine.poll_store() {
                    busy = true;
                    if let StoreRequest::Keep { host, blob } = &request {
                        // Nothing is kept for a host that was not asked for it.
                        let asked = self.sent.iter().any(|(by, to, message)| {
                            (*by, wkey(*to)) == (from, *host)
                                && matches!(message, PeerBlob::Get { blob: asked, .. } if asked == blob)
                        });
                        assert!(asked || self.offers);
                    }
                    disk.carry_out(request, machine, self.now);
                }
                let mut due = Vec::new();
                disk.answers.retain(|answer| {
                    if answer.0 <= self.now {
                        due.push(answer.clone());
                    }
                    answer.0 > self.now
                });
                for (_, host, hash, bytes) in due {
                    busy = true;
                    machine.recalled(host, &hash, bytes, self.now);
                }
                let mut due = Vec::new();
                disk.downloads.retain(|download| {
                    if download.0 <= self.now {
                        due.push(*download);
                    }
                    download.0 > self.now
                });
                for (_, host, blob, came) in due {
                    busy = true;
                    // A host that has reloaded meanwhile has the blob no more.
                    let served = self.machines[windex(host)].own_blob(&blob.hash).map(<[u8]>::to_vec);
                    let bytes = match came {
                        Came::Some(bytes) => {
                            self.machines[from].downloading(host, &blob.hash, bytes, self.now);
                            continue;
                        }
                        Came::Whole => served,
                        Came::Wrong => Some(vec![7; blob.len as usize]),
                        Came::Nothing => None,
                    };
                    self.disks[from].downloaded[usize::from(!matches!(came, Came::Whole) || bytes.is_none())] += 1;
                    self.machines[from].downloaded(host, &blob.hash, bytes, self.now);
                }
            }
            let now = self.now;
            let up = &self.up;
            let mut due = Vec::new();
            self.scenes.retain(|(at, opening, from, to, manifest)| {
                if up.get(&pair(*from, *to)) != Some(opening) {
                    return false;
                }
                if *at <= now {
                    due.push((*from, *to, *manifest));
                }
                *at > now
            });
            for (from, to, manifest) in due {
                busy = true;
                if self.offers && manifest.is_some() {
                    self.machines[to].downloads_offered(wkey(from));
                }
                self.machines[to].scene_received(wkey(from), manifest, now);
            }
            let directions: Vec<(usize, usize)> = self.pipes.keys().copied().collect();
            for (from, to) in directions {
                while let Some(pipe) = self.pipes.get_mut(&(from, to))
                    && pipe.flying.front().is_some_and(|(at, _)| *at <= now)
                {
                    let (_, bytes) = pipe.flying.pop_front().unwrap();
                    busy = true;
                    self.machines[to].blob_received(wkey(from), &bytes, now);
                }
            }
            if !busy {
                return;
            }
        }
        panic!("the machines keep each other busy without time passing");
    }

    /// One millisecond passes.
    fn step(&mut self) {
        self.now += 1;
        let directions: Vec<(usize, usize)> = self.pipes.keys().copied().collect();
        for (from, to) in directions {
            let pipe = self.pipes.get_mut(&(from, to)).unwrap();
            if pipe.step(self.now) {
                // The driver's second report: the queue has run low.
                let queued = pipe.queued;
                self.machines[from].blob_backlog(wkey(to), queued, self.now);
            }
        }
        for machine in &mut self.machines {
            if machine.next_deadline_ms().is_some_and(|deadline| deadline <= self.now) {
                machine.tick(self.now);
            }
        }
        self.pump();
        for machine in &self.machines {
            let deadline = machine.next_deadline_ms();
            assert!(deadline.is_none_or(|deadline| deadline > self.now), "work left over that no tick was asked for");
            assert_bounds(machine);
        }
    }

    fn run(&mut self, ms: u64) {
        for _ in 0..ms {
            self.step();
        }
    }

    /// Runs until `done` holds, and returns how many milliseconds that took. Panics after `limit`.
    fn run_until(&mut self, limit: u64, done: impl Fn(&Self) -> bool) -> u64 {
        for elapsed in 0..=limit {
            if done(self) {
                return elapsed;
            }
            self.step();
        }
        panic!("not done after {limit} ms");
    }

    fn view(&self, visitor: usize, host: usize) -> Option<SceneView> {
        self.machines[visitor].scenes().into_iter().find(|view| view.host == wkey(host))
    }

    fn complete(&self, visitor: usize, host: usize) -> bool {
        let named = self.machines[host].scene();
        self.view(visitor, host)
            .is_some_and(|view| view.status == SceneStatus::Complete && Some(view.manifest) == named)
    }

    /// Panics unless `visitor` holds exactly the scene `host` has in force: the same manifest,
    /// and every blob it lists, byte for byte.
    fn assert_holds_scene_of(&self, visitor: usize, host: usize) {
        let named = self.machines[host].scene().expect("the host has a scene");
        let view = self.view(visitor, host).expect("the visitor has a scene of the host");
        assert_eq!((view.manifest, view.status), (named, SceneStatus::Complete), "{visitor} of {host}");
        let bytes = self.machines[visitor].blob(&named.hash).expect("the visitor holds the manifest");
        assert_eq!(Some(bytes), self.machines[host].blob(&named.hash));
        let manifest = Manifest::decode(bytes).expect("the manifest is valid");
        let total = Progress {
            blobs: manifest.blobs.len() as u32,
            blobs_total: manifest.blobs.len() as u32,
            bytes: manifest.blobs_len(),
            bytes_total: manifest.blobs_len(),
        };
        assert_eq!(view.progress, total);
        for blob in &manifest.blobs {
            let held = self.machines[visitor].blob(&blob.hash).expect("the visitor holds every blob");
            assert_eq!(name(held), *blob, "a blob that is not what its name says");
            assert_eq!(Some(held), self.machines[host].blob(&blob.hash));
        }
    }

    /// How many bytes of chunks `from` has sent `to`.
    fn chunk_bytes(&self, from: usize, to: usize) -> usize {
        self.sent
            .iter()
            .filter(|(sender, receiver, _)| (*sender, *receiver) == (from, to))
            .map(|(_, _, message)| if let PeerBlob::Chunk { data, .. } = message { data.len() } else { 0 })
            .sum()
    }
}

/// Panics unless every store of the machine is within the bound the crate docs give for it
/// (*What bounds each store*), and what it counts is what it holds. The world asks after every
/// millisecond.
fn assert_bounds(machine: &Content) {
    for link in machine.links.values() {
        assert!(link.asked.len() <= MAX_BLOB_REQUESTS && link.serving.len() <= MAX_BLOB_REQUESTS);
        // What lets the machine keep one number for late answers, and not a list.
        assert!(link.asked.front().is_none_or(|oldest| u64::from(oldest.id) >= link.answered_below));
    }
    for (host, fetch) in &machine.fetches {
        assert!(machine.links.contains_key(host) && machine.visiting.contains(host));
        assert!(fetch.partials.len() <= MAX_BLOB_REQUESTS + 1, "chunks of {} blobs", fetch.partials.len());
        for (blob, partial) in &fetch.partials {
            assert!(partial.data.len() % C == 0 && partial.data.len() < blob.len as usize);
            assert!(!fetch_done(fetch, blob), "chunks are held of a blob that was reported ready");
        }
        // What the store is asked for is asked of nobody else, and is in no queue.
        let queue = fetch.known.as_ref().map(|known| &known.queue);
        for (what, blob) in &fetch.recalling {
            assert!(machine.settings.recall_wait_ms > 0 && !fetch.partials.contains_key(blob));
            assert!(!matches!(what, What::Blob(index) if queue.is_none_or(|queue| queue.contains(index))));
        }
        // Nor is what is being downloaded.
        for (what, (blob, bytes)) in &fetch.downloading {
            assert!(!fetch.partials.contains_key(blob) && !fetch.recalling.contains_key(what) && *bytes <= blob.len);
            assert!(!matches!(what, What::Blob(index) if queue.is_none_or(|queue| queue.contains(index))));
            assert!(matches!(what, What::Blob(_)) && !fetch_done(fetch, blob));
        }
        let progress = fetch.progress();
        assert!(progress.bytes <= progress.bytes_total && progress.blobs <= progress.blobs_total, "{progress:?}");
    }
    for ((peer, kind), wanted) in &machine.files {
        assert!(machine.links.contains_key(peer) && wanted.file.len <= kind.max_len());
        assert!(wanted.partial.data.len() < wanted.file.len as usize);
    }
    for own in machine.own_files.values() {
        assert!(own.before.len() <= FILES_BEFORE && own.now.iter().chain(&own.before).all(|own| machine.has_blob(own)));
    }
    for link in machine.links.values() {
        assert!(link.ahead.len() <= FILES_BEFORE + 1);
    }
    let cache = &machine.cache;
    let held = |pinned: bool| -> u64 {
        let blobs = cache.blobs.iter().filter(|(hash, _)| !pinned || cache.pins.contains_key(*hash));
        blobs.map(|(_, held)| held.data.len() as u64).sum()
    };
    assert_eq!(cache.bytes, held(false));
    assert!(cache.bytes <= held(true).max(cache.budget), "the cache is over its bound");
    assert_eq!(cache.by_use.len(), cache.blobs.len());
}

/// Whether the known scene of the fetch has reported this blob ready.
fn fetch_done(fetch: &Fetch, blob: &BlobRef) -> bool {
    fetch
        .known
        .as_ref()
        .is_some_and(|known| known.manifest.blobs.iter().zip(&known.done).any(|(listed, done)| listed == blob && *done))
}

/// A world of a host (machine 0) and `visitors` visitors, linked and visiting, with no scene yet.
fn world_with(host: ContentConfig, visitors: usize) -> World {
    let mut configs = vec![host];
    configs.extend(vec![ContentConfig::default(); visitors]);
    let mut world = World::new(&configs);
    for visitor in 1..=visitors {
        world.link(0, visitor);
        world.visit(visitor, 0);
    }
    world
}

#[test]
fn a_scene_of_several_blobs_of_awkward_sizes_arrives_intact() {
    let sizes = [1, C - 1, C, C + 1, 2 * C, 4 * C + 5, 100_000, 3, 17 * C];
    let blobs: Vec<Vec<u8>> = sizes.iter().zip(1..).map(|(len, seed)| blob(seed, *len)).collect();
    let borrowed: Vec<&[u8]> = blobs.iter().map(|data| data.as_slice()).collect();
    let manifest = scene(&borrowed);
    let mut world = world_with(ContentConfig::default(), 1);
    let named = world.machines[0].set_scene(&manifest, blobs.clone(), T).unwrap();
    world.pump();
    world.run_until(10_000, |world| world.complete(1, 0));
    world.assert_holds_scene_of(1, 0);
    assert_eq!(world.closed, vec![]);

    // The application is told of the scene, then of each blob in the manifest's order, then
    // that the scene is complete, with progress that only ever grows in between.
    let seen = &world.events[1];
    assert_eq!(seen[0], ContentEvent::SceneKnown { host: wkey(0), manifest: named, scene: manifest.clone() });
    assert_eq!(seen.last(), Some(&ContentEvent::SceneComplete { host: wkey(0) }));
    let ready: Vec<BlobRef> = seen
        .iter()
        .filter_map(|event| if let ContentEvent::BlobReady { blob, .. } = event { Some(*blob) } else { None })
        .collect();
    assert_eq!(ready, manifest.blobs);
    let mut last = Progress::default();
    for event in seen {
        if let ContentEvent::SceneProgress { progress, .. } = event {
            assert!(progress.bytes >= last.bytes && progress.blobs >= last.blobs);
            assert!(progress.bytes <= progress.bytes_total);
            last = *progress;
        }
    }
    assert_eq!(last.bytes, manifest.blobs_len());
    // Every byte was sent once.
    assert_eq!(world.chunk_bytes(0, 1), manifest.blobs_len() as usize + named.len as usize);
    // The default rate was kept: one bucket and what a megabyte a second earns.
    let elapsed = world.now - T;
    assert!(world.chunk_bytes(0, 1) as u64 <= 104_858 + 1_048_576 * elapsed / 1000, "{elapsed} ms");
}

#[test]
fn a_large_manifest_is_fetched_by_its_values_like_any_blob() {
    // Enough files with long paths, all of the same bytes, to make a manifest of several chunks.
    let data = blob(1, 10);
    let mut manifest = scene(&[&data]);
    manifest.files = (0..1000).map(|place| ProgramFile { path: format!("{place:0100}"), blob: 0 }).collect();
    assert!(encoded(&manifest).len() > 4 * C);
    let mut world = world_with(ContentConfig::default(), 1);
    world.machines[0].set_scene(&manifest, vec![data], T).unwrap();
    world.pump();
    world.run_until(5_000, |world| world.complete(1, 0));
    world.assert_holds_scene_of(1, 0);
    assert!(matches!(world.sent[0], (1, 0, PeerBlob::GetHashes { .. })));
    // Progress is of a scene that is known: the chunks of a manifest are none.
    assert!(matches!(world.events[1][0], ContentEvent::SceneKnown { .. }));
    assert!(world.events[1].contains(&ContentEvent::SceneKnown {
        host: wkey(0),
        manifest: world.machines[0].scene().unwrap(),
        scene: manifest
    }));
}

#[test]
fn a_reload_mid_fetch_ends_with_the_new_scene_and_fetches_only_what_is_new() {
    let (a, b, c, d) = (blob(1, 100_000), blob(2, 200_000), blob(3, 50_000), blob(4, 30_000));
    let mut world = world_with(ContentConfig::default(), 1);
    world.shape(0, 1, Some(200_000), 20, 20);
    world.shape(1, 0, None, 20, 20);
    world.cut(0, 1);
    world.link(0, 1);
    world.machines[0].set_scene(&scene(&[&a, &b, &c]), owned(&[&a, &b, &c]), T).unwrap();
    world.pump();
    // Until the first blob is whole and a good part of the second has arrived.
    world.run_until(10_000, |world| {
        world.view(1, 0).is_some_and(|view| view.progress.blobs == 1 && view.progress.bytes > 150_000)
    });
    let before = world.view(1, 0).unwrap().progress.bytes as usize - a.len();
    assert!(!world.machines[1].has_blob(&name(&b)));

    // The host reloads: `a` and `c` go, `b` stays, `d` is new.
    let second = world.machines[0].set_scene(&scene(&[&d, &b]), owned(&[&d]), world.now).unwrap();
    world.pump();
    world.run_until(10_000, |world| world.complete(1, 0));
    world.assert_holds_scene_of(1, 0);
    assert_eq!(world.view(1, 0).unwrap().manifest, second);
    assert_eq!(world.closed, vec![]);
    assert!(!world.machines[1].has_blob(&name(&c)), "what the new scene dropped was not fetched");

    // The chunks of `b` that had arrived were not sent again. What was on its way when the
    // visitor gave the request up was: at most what the pipe held and carried at that moment.
    let sent_of_b: usize = world
        .sent
        .iter()
        .map(|(_, _, message)| match message {
            PeerBlob::Chunk { data, .. } if b.chunks(C).any(|chunk| chunk == data.as_slice()) => data.len(),
            _ => 0,
        })
        .sum();
    assert!(sent_of_b >= b.len());
    assert!(sent_of_b <= b.len() + MARK + 2 * C + 200_000 * 40 / 1000, "{sent_of_b}");
    let again = world.sent.iter().filter(|(_, _, message)| *message == chunk_of(&b, 0)).count();
    assert_eq!(again, 1, "the first chunk of the kept blob was sent once");
    assert!(before >= 3 * C);
    // The blob with chunks was asked for first, from the chunk after them, and without its
    // values.
    let resumed = world.sent.iter().any(|(_, _, message)| {
        matches!(message, PeerBlob::Get { blob, first, .. } if *blob == name(&b) && *first as usize * C == before / C * C && *first > 0)
    });
    assert!(resumed, "the kept blob was not asked for from where it stopped");
    let values_of_b = world.sent.iter().filter(|(_, _, message)| *message == get_hashes_any(message, name(&b))).count();
    assert_eq!(values_of_b, 1, "the values of the kept blob were asked for once");
    // The application was told of the new scene, and never that the scene was gone.
    assert!(!world.events[1].contains(&ContentEvent::SceneGone { host: wkey(0) }));
    assert_eq!(world.events[1].iter().filter(|event| matches!(event, ContentEvent::SceneKnown { .. })).count(), 2);
}

/// Chunk `index` of `data` as a message of whatever request: the id is taken from nowhere, so
/// this compares equal to no real message unless the id is patched. See its use.
fn chunk_of(data: &[u8], index: u32) -> PeerBlob {
    // Chunks of the second blob of the first scene are answers to request 4 on a link whose
    // requests were: manifest (0), values and chunks of `a` (1, 2), values and chunks of `b`
    // (3, 4).
    chunk(4, index, data)
}

/// `message` itself if it is a `GetHashes` for `blob`, and something else if not.
fn get_hashes_any(message: &PeerBlob, blob: BlobRef) -> PeerBlob {
    match message {
        PeerBlob::GetHashes { id, blob: asked } if *asked == blob => get_hashes(*id, blob),
        _ => PeerBlob::Cancel { id: u32::MAX },
    }
}

#[test]
fn a_visit_that_ends_mid_fetch_stops_the_host_and_keeps_what_was_whole() {
    let (a, b) = (blob(1, 100_000), blob(2, 400_000));
    let mut world = World::new(&[ContentConfig::default(); 2]);
    world.shape(0, 1, Some(200_000), 20, 20);
    world.shape(1, 0, None, 20, 20);
    world.link(0, 1);
    world.visit(1, 0);
    world.machines[0].set_scene(&scene(&[&a, &b]), owned(&[&a, &b]), T).unwrap();
    world.pump();
    world.run_until(10_000, |world| {
        world.view(1, 0).is_some_and(|view| view.progress.blobs == 1 && view.progress.bytes > 150_000)
    });

    world.leave(1, 0);
    assert_eq!(world.view(1, 0), None);
    assert_eq!(world.events[1].last(), Some(&ContentEvent::SceneGone { host: wkey(0) }));
    world.run(100);
    let sent = world.chunk_bytes(0, 1);
    world.run(5_000);
    assert_eq!(world.chunk_bytes(0, 1), sent, "the host went on sending to a peer that left");
    assert!(sent < a.len() + b.len());
    assert_eq!(world.closed, vec![], "what was on its way when the visit ended broke nothing");
    assert!(world.machines[1].has_blob(&name(&a)) && !world.machines[1].has_blob(&name(&b)));
    assert!(world.machines.iter().all(|machine| machine.next_deadline_ms().is_none()));

    // A new visit takes up the scene again and finishes it.
    world.visit(1, 0);
    world.run_until(10_000, |world| world.complete(1, 0));
    world.assert_holds_scene_of(1, 0);
    assert_eq!(world.closed, vec![]);
}

#[test]
fn two_visitors_share_the_upload_rate_evenly() {
    let big = blob(1, 400_000);
    let host = ContentConfig { upload_bytes_per_s: 200_000, ..ContentConfig::default() };
    let mut world = world_with(host, 2);
    world.machines[0].set_scene(&scene(&[&big]), vec![big.clone()], T).unwrap();
    world.pump();
    let bytes = |world: &World, visitor| world.view(visitor, 0).map_or(0, |view| view.progress.bytes);
    let mut steps = 0;
    while !(world.complete(1, 0) && world.complete(2, 0)) {
        world.step();
        steps += 1;
        assert!(steps < 10_000);
        let (one, two) = (bytes(&world, 1), bytes(&world, 2));
        // Never more than two chunks apart: one for whose turn it is, and one because the
        // values of the visitor that asked first were a turn too.
        assert!(one.abs_diff(two) <= 2 * C as u64, "{one} against {two} after {steps} ms");
    }
    world.assert_holds_scene_of(1, 0);
    world.assert_holds_scene_of(2, 0);
    // 800 000 bytes and two lists of values at 200 000 a second, less the first bucket.
    assert!((3_800..=4_100).contains(&steps), "{steps} ms");
}

#[test]
fn a_slow_visitor_does_not_hold_up_a_fast_one_and_its_queue_stays_near_the_mark() {
    let big = blob(1, 300_000);
    let host = ContentConfig { upload_bytes_per_s: 10_000_000, ..ContentConfig::default() };
    let mut world = World::new(&[host, ContentConfig::default(), ContentConfig::default()]);
    world.shape(0, 1, Some(50_000), 10, 0);
    for visitor in [1, 2] {
        world.link(0, visitor);
        world.visit(visitor, 0);
    }
    world.machines[0].set_scene(&scene(&[&big]), vec![big.clone()], T).unwrap();
    world.pump();
    let fast = world.run_until(1_000, |world| world.complete(2, 0));
    assert!(fast <= 5, "{fast} ms");
    // The slow one gets it at the rate of its own link: back-pressure stops the host each time
    // the queue is over the mark, and the low mark starts it again.
    let slow = world.run_until(20_000, |world| world.complete(1, 0));
    assert!((5_500..=6_500).contains(&slow), "{slow} ms");
    world.assert_holds_scene_of(1, 0);
    let most = world.pipes[&(0, 1)].most_queued;
    assert!(most > MARK, "the queue never reached the mark");
    assert!(most <= MARK + chunk_message_len(0, 0, C), "{most} bytes queued");
    assert_eq!(world.closed, vec![]);
}

#[test]
fn a_peer_hosts_and_visits_at_once() {
    let (mine, yours) = (blob(1, 150_000), blob(2, 90_000));
    let mut world = World::new(&[ContentConfig::default(); 2]);
    world.shape(0, 1, Some(300_000), 5, 9);
    world.shape(1, 0, Some(100_000), 9, 5);
    world.link(0, 1);
    world.machines[0].set_scene(&scene(&[&mine]), vec![mine.clone()], T).unwrap();
    world.machines[1].set_scene(&scene(&[&yours, &mine]), owned(&[&yours, &mine]), T).unwrap();
    world.visit(0, 1);
    world.visit(1, 0);
    world.run_until(20_000, |world| world.complete(0, 1) && world.complete(1, 0));
    world.assert_holds_scene_of(0, 1);
    world.assert_holds_scene_of(1, 0);
    assert_eq!(world.closed, vec![]);
    // Each already held the blob both scenes list, so it crossed neither way.
    assert_eq!(world.chunk_bytes(1, 0), yours.len() + world.machines[1].scene().unwrap().len as usize);
    assert_eq!(world.chunk_bytes(0, 1), world.machines[0].scene().unwrap().len as usize);
}

#[test]
fn a_host_that_learns_of_its_visitor_late_is_asked_again_when_it_says_so() {
    // The visitor is told of the visit, and holds a scene from before, but the host has not
    // heard of the visitor yet: it answers Missing, then names its scene when it does hear.
    let big = blob(1, 60_000);
    // The visitor keeps nothing beyond the scenes it visits, so the second visit fetches anew.
    let forgetful = ContentConfig { cache_budget_bytes: 0, ..ContentConfig::default() };
    let mut world = World::new(&[ContentConfig::default(), forgetful]);
    world.shape(0, 1, None, 15, 3);
    world.shape(1, 0, None, 15, 3);
    world.link(0, 1);
    world.machines[0].set_scene(&scene(&[&big]), vec![big.clone()], T).unwrap();
    world.visit(1, 0);
    world.run_until(5_000, |world| world.complete(1, 0));
    world.leave(1, 0);
    world.run(100);
    assert_eq!(world.machines[1].cache_len(), 0);

    world.machines[1].visit_started(wkey(0), world.now);
    world.run(100);
    assert!(world.sent.iter().any(|(from, _, message)| *from == 0 && matches!(message, PeerBlob::Missing { .. })));
    assert!(!world.complete(1, 0));
    assert_eq!(world.machines[1].next_deadline_ms(), Some(world.now - 100 + 30_000), "only the report of a stall");

    world.machines[0].visitor_joined(wkey(1), world.now);
    world.run_until(5_000, |world| world.complete(1, 0));
    world.assert_holds_scene_of(1, 0);
    assert_eq!(world.closed, vec![]);
}

/// The scenes of the random run: a pool of blobs of awkward sizes, of which each scene lists a
/// few in some order, and at least one.
fn random_scene(rng: &mut Rng, pool: &[Vec<u8>]) -> (Manifest, Vec<Vec<u8>>) {
    let mut picked: Vec<&Vec<u8>> = pool.iter().filter(|_| rng.chance(2)).collect();
    if picked.is_empty() {
        picked.push(&pool[rng.below(pool.len())]);
    }
    for place in (1..picked.len()).rev() {
        picked.swap(place, rng.below(place + 1));
    }
    let borrowed: Vec<&[u8]> = picked.iter().map(|data| data.as_slice()).collect();
    (scene(&borrowed), picked.into_iter().cloned().collect())
}

/// Names the seed of a random run that panics, wherever in the run it does: the world's own
/// checks do not know the seed.
struct FailingSeed(u64);

impl Drop for FailingSeed {
    fn drop(&mut self) {
        if std::thread::panicking() {
            eprintln!("the random run that failed has seed {}", self.0);
        }
    }
}

/// How many seeded runs the random test makes. The first twenty-four alone missed a fault that
/// four of the next two hundred found, so it makes a few hundred.
const RANDOM_RUNS: u64 = 240;

/// One seeded run of joins, leaves, visits, reloads and cuts between four machines that each
/// may host and visit, over links of random rates and delays. Afterwards the world is left to
/// settle, and every visit that stands on a link that is up must hold exactly its host's scene.
///
/// Returns how often the run saw each of the things it is there to exercise: a `Missing`, a
/// `Cancel`, a blob asked for from a later chunk, a fetch reported stalled, a driver's store that
/// gave a blob back, gave back bytes that are not the blob, and did not answer, and a download that was
/// whole, that failed, and that never ended; a person's file that came, and one that did not.
fn random_run(seed: u64) -> [usize; 12] {
    const N: usize = 4;
    let _named_if_it_fails = FailingSeed(seed);
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let sizes = [1, 700, C, C + 1, 3 * C - 1, 70_000, 130_000, 33_000];
    let pool: Vec<Vec<u8>> = sizes.iter().zip(1..).map(|(len, n)| blob(seed * 100 + n, *len)).collect();
    let configs: Vec<ContentConfig> = (0..N)
        .map(|_| ContentConfig {
            upload_bytes_per_s: [150_000, 1_000_000, 20_000_000][rng.below(3)],
            cache_budget_bytes: [0, 100_000, 100_000_000][rng.below(3)],
            request_timeout_ms: 3_000,
            retry_ms: 300,
            recall_wait_ms: [0, 100][rng.below(2)],
            ..ContentConfig::default()
        })
        .collect();
    let mut world = World::new(&configs);
    world.offers = seed.is_multiple_of(3);
    // What each end of a visit believes: `visits[(a, b)]` is `a` thinking it visits `b`, and
    // `visitors[(a, b)]` is `b` thinking `a` is its visitor. The node tells the two apart.
    let mut visits = BTreeSet::new();
    let mut visitors = BTreeSet::new();
    let other = |rng: &mut Rng| {
        let a = rng.below(N);
        (a, (a + 1 + rng.below(N - 1)) % N)
    };

    for _ in 0..250 {
        let (a, b) = other(&mut rng);
        match rng.below(13) {
            0 | 1 => world.link(a, b),
            2 => world.cut(a, b),
            3 | 4 => {
                if visits.insert((a, b)) {
                    world.machines[a].visit_started(wkey(b), world.now);
                } else {
                    visits.remove(&(a, b));
                    world.machines[a].visit_over(wkey(b), world.now);
                }
            }
            5 | 6 => {
                if visitors.insert((a, b)) {
                    world.machines[b].visitor_joined(wkey(a), world.now);
                } else {
                    visitors.remove(&(a, b));
                    world.machines[b].visitor_left(wkey(a), world.now);
                }
            }
            7 => {
                let (manifest, blobs) = random_scene(&mut rng, &pool);
                world.machines[a].set_scene(&manifest, blobs, world.now).expect("a scene from the pool is valid");
            }
            8 => {
                if rng.chance(3) {
                    world.machines[a].clear_scene(world.now);
                }
            }
            9 => {
                let kind = PersonFile::ALL[rng.below(2)];
                let file = pool[rng.below(pool.len())].clone();
                let short = file.len() <= kind.max_len() as usize;
                let named = world.machines[a].set_file(kind, Some(file), world.now);
                assert_eq!(named.is_some(), short);
            }
            10 | 11 => {
                // What they were told last, which may be gone by now.
                let kind = PersonFile::ALL[rng.below(2)];
                let own = world.machines[b].own_files.get(&kind).and_then(|own| own.now);
                // Now and then one that they never had.
                let file = if rng.chance(8) { Some(name(&pool[rng.below(pool.len())])) } else { own };
                world.machines[a].want_file(wkey(b), kind, file, world.now);
            }
            _ => {
                let rate = [None, Some(60_000), Some(400_000)][rng.below(3)];
                world.shape(a, b, rate, [0, 4, 35][rng.below(3)] as u64, [0, 4, 35][rng.below(3)] as u64);
            }
        }
        world.pump();
        world.run(rng.below(120) as u64);
    }

    // Settle: every link up, and both ends of every visit agreed.
    for a in 0..N {
        for b in 0..N {
            if a < b {
                world.link(a, b);
            }
            if a != b && visits.contains(&(a, b)) != visitors.contains(&(a, b)) {
                if visits.insert((a, b)) {
                    world.machines[a].visit_started(wkey(b), world.now);
                }
                if visitors.insert((a, b)) {
                    world.machines[b].visitor_joined(wkey(a), world.now);
                }
            }
        }
    }
    let mut files = BTreeSet::new();
    for a in 0..N {
        world.events[a].retain(|event| !matches!(event, ContentEvent::FileReady { .. }));
        for (b, kind) in (0..N).filter(|b| a != *b).flat_map(|b| PersonFile::ALL.map(|kind| (b, kind))) {
            world.machines[a].want_file(wkey(b), kind, None, world.now);
            if let Some(file) = world.machines[b].own_files.get(&kind).and_then(|own| own.now) {
                world.machines[a].want_file(wkey(b), kind, Some(file), world.now);
                files.insert((a, wkey(b), file));
            }
        }
    }
    world.pump();
    let came = |world: &World| {
        let ready = |of: usize| {
            world.events[of].iter().filter_map(move |event| match event {
                ContentEvent::FileReady { peer, file, data } if name(data) == *file => Some((of, *peer, *file)),
                _ => None,
            })
        };
        (0..N).flat_map(ready).collect::<BTreeSet<_>>()
    };
    let settled = |world: &World| {
        came(world) == files
            && visits.iter().all(|(a, b)| match world.machines[*b].scene() {
                Some(_) => world.complete(*a, *b),
                None => world.view(*a, *b).is_none(),
            })
    };
    world.run_until(120_000, settled);
    world.run(500);

    assert_eq!(world.closed, vec![], "seed {seed}: honest machines closed a link on each other");
    for (a, b) in &visits {
        if world.machines[*b].scene().is_some() {
            world.assert_holds_scene_of(*a, *b);
        } else {
            assert_eq!(world.view(*a, *b), None, "seed {seed}");
        }
    }
    for (index, machine) in world.machines.iter().enumerate() {
        // No scene of a host that is not visited, and nothing refused: every scene was valid.
        for view in machine.scenes() {
            assert!(visits.contains(&(index, windex(view.host))), "seed {seed}");
        }
        assert!(!world.events[index].iter().any(|event| matches!(event, ContentEvent::SceneRefused { .. })));
        // Nothing is left open or waiting, and no store holds more than its bound.
        assert_eq!(machine.next_deadline_ms(), None, "seed {seed}: machine {index} still has work");
        for link in machine.links.values() {
            assert!(link.asked.is_empty() && link.serving.is_empty(), "seed {seed}");
        }
        for fetch in machine.fetches.values() {
            assert!(fetch.partials.is_empty() && fetch.downloading.is_empty(), "seed {seed}");
        }
        let pinned: u64 = machine
            .cache
            .blobs
            .iter()
            .filter(|(hash, _)| machine.cache.pins.contains_key(*hash))
            .map(|(_, held)| held.data.len() as u64)
            .sum();
        assert!(machine.cache_len() <= pinned.max(machine.cache.budget), "seed {seed}: the cache is over its bound");
        assert_eq!(machine.cache.by_use.len(), machine.cache.blobs.len());
        // Whatever the cache holds under a name has that name.
        for (hash, held) in &machine.cache.blobs {
            assert_eq!(name(&held.data).hash, *hash, "seed {seed}: bytes under a name they do not have");
        }
    }
    // Every byte anybody was sent was sent to a visitor: the world checks that as it carries.
    assert!(world.sent.iter().any(|(_, _, message)| matches!(message, PeerBlob::Chunk { .. })), "seed {seed}");
    let disk = |count: usize| world.disks.iter().map(|disk| disk.counts[count]).sum();
    let downloaded = |count: usize| world.disks.iter().map(|disk| disk.downloaded[count]).sum();
    let missed = world.events.iter().flatten().filter(|event| matches!(event, ContentEvent::FileMissed { .. }));
    let sent = |pick: fn(&PeerBlob) -> bool| world.sent.iter().filter(|(_, _, message)| pick(message)).count();
    let stalled = world.events.iter().flatten().filter(|event| matches!(event, ContentEvent::SceneStalled { .. }));
    [
        sent(|message| matches!(message, PeerBlob::Missing { .. })),
        sent(|message| matches!(message, PeerBlob::Cancel { .. })),
        sent(|message| matches!(message, PeerBlob::Get { first: 1.., .. })),
        stalled.count(),
        disk(0),
        disk(1),
        disk(2),
        downloaded(0),
        downloaded(1),
        downloaded(2),
        files.len(),
        missed.count(),
    ]
}

#[test]
fn random_runs_of_joins_leaves_visits_reloads_and_cuts_end_with_every_visitor_holding_its_hosts_scene() {
    // Each run is a world of its own, so the seeds are shared out among threads.
    let threads = std::thread::available_parallelism().map_or(1, |threads| threads.get() as u64);
    let add = |mut seen: [usize; 12], counts: [usize; 12]| {
        for (total, count) in seen.iter_mut().zip(counts) {
            *total += count;
        }
        seen
    };
    let seen = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|worker| {
                let seeds = (1..=RANDOM_RUNS).filter(move |seed| seed % threads == worker);
                scope.spawn(move || seeds.map(random_run).fold([0; 12], add))
            })
            .collect();
        let counts =
            workers.into_iter().map(|worker| worker.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic)));
        counts.fold([0; 12], add)
    });
    // The runs are worth what they exercise: each of these must have happened in some run.
    assert!(seen.iter().all(|count| *count > 0), "{seen:?}");
}
