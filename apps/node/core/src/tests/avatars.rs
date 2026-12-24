//! Avatar files: who may give the node one, what it keeps, and what it hands out.

use mv_proto::{AvatarAnswer, AvatarRefusal, BLOB_CHUNK_LEN, BlobRef, MAX_AVATAR_LEN, NodeAvatars};

use super::*;
use AvatarAnswer::{Have, Refused, Send};
use AvatarRefusal::{Busy, HoldsNone, Length, Mismatch, TooOften};

/// The usual sculpted avatar.
const USUAL: usize = 186_000;

/// A file of `len` bytes that no other `seed` gives.
fn file(seed: u32, len: usize) -> Vec<u8> {
    let mut bytes = vec![0; len];
    blake3::Hasher::new_derive_key("mv/tests/avatar").update(&seed.to_le_bytes()).finalize_xof().fill(&mut bytes);
    bytes
}

fn named(bytes: &[u8]) -> BlobRef {
    BlobRef::of(bytes).expect("a file")
}

fn node_with(avatars: AvatarConfig) -> Node {
    Node::new(NodeConfig { avatars, ..config() }, [7; 32])
}

/// Device `n` of person `n`, for more people than a byte counts.
fn person(n: u32) -> DeviceIdentity {
    let seed = |what: &str| blake3::derive_key(what, &n.to_le_bytes());
    RootKey::from_seed(&seed("mv/tests/root")).device(&seed("mv/tests/device"), u64::MAX)
}

fn join(node: &mut Node, device: &DeviceIdentity, conn: u64, now: u64) {
    let nonce = connect(node, conn, now);
    node.received(ConnId(conn), auth(device, node_id(), nonce), now);
    drain(node);
}

fn offer(node: &mut Node, conn: u64, file: BlobRef, now: u64) {
    node.received(ConnId(conn), ClientToNode::AvatarOffer(Some(file)), now);
}

fn part(node: &mut Node, conn: u64, hash: [u8; 32], index: usize, bytes: &[u8], now: u64) {
    let message = ClientToNode::AvatarPart { hash, index: index as u8, bytes: bytes.to_vec() };
    node.received(ConnId(conn), message, now);
}

/// Sends every part of `bytes` as the file named `hash`.
fn send_parts(node: &mut Node, conn: u64, hash: [u8; 32], bytes: &[u8], now: u64) {
    for (index, bytes) in bytes.chunks(BLOB_CHUNK_LEN).enumerate() {
        part(node, conn, hash, index, bytes, now);
    }
}

/// What the node has answered about avatar files since the last look, with the connection told.
fn answers(node: &mut Node) -> Vec<(u64, [u8; 32], AvatarAnswer)> {
    let told = |output| match output {
        NodeOutput::Send { conn, message: NodeToClient::AvatarAnswer { hash, answer } } => Some((conn.0, hash, answer)),
        _ => None,
    };
    drain(node).into_iter().filter_map(told).collect()
}

/// Offers a file and sends it if the node wants it. Returns the last answer.
fn give(node: &mut Node, conn: u64, bytes: &[u8], now: u64) -> AvatarAnswer {
    let file = named(bytes);
    offer(node, conn, file, now);
    let answered = answers(node);
    let [(to, hash, answer)] = answered[..] else { panic!("one answer to an offer, not {answered:?}") };
    assert_eq!((to, hash), (conn, file.hash));
    if answer != Send {
        return answer;
    }
    send_parts(node, conn, file.hash, bytes, now);
    let answered = answers(node);
    let [(to, hash, answer)] = answered[..] else { panic!("one answer to a file, not {answered:?}") };
    assert_eq!((to, hash), (conn, file.hash));
    answer
}

fn get(node: &mut Node, file: BlobRef, now: u64) -> AvatarFile {
    node.avatar_file(&file.hash, false, now)
}

fn found(bytes: &[u8]) -> AvatarFile {
    AvatarFile::Found(bytes.into())
}

#[test]
fn a_file_is_offered_sent_in_parts_and_handed_out() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    join(&mut node, &alice, 1, T0);
    join(&mut node, &bob, 2, T0);
    for (seed, len) in [(1, 1), (2, BLOB_CHUNK_LEN), (3, BLOB_CHUNK_LEN + 1), (4, MAX_AVATAR_LEN as usize)] {
        let bytes = file(seed, len);
        assert_eq!(get(&mut node, named(&bytes), T0), AvatarFile::Missing);
        assert_eq!(give(&mut node, 1, &bytes, T0), Have);
        assert_eq!(get(&mut node, named(&bytes), T0), found(&bytes));
        // One identity has one file: the one before it is gone.
        assert_eq!(node.stats().avatars, 1);
    }
    // Somebody else who has the same file need not send it, and it stays when the first takes another.
    let same = file(4, MAX_AVATAR_LEN as usize);
    offer(&mut node, 2, named(&same), T0);
    assert_eq!(answers(&mut node), [(2, named(&same).hash, Have)]);
    assert_eq!(give(&mut node, 1, &file(5, 10), T0), Have);
    assert_eq!(get(&mut node, named(&same), T0), found(&same));
    // Without anybody who offers it, it goes.
    node.received(ConnId(2), ClientToNode::AvatarOffer(None), T0);
    assert_eq!((answers(&mut node), node.stats().avatars), (vec![], 1));
    assert_eq!(get(&mut node, named(&same), T0), AvatarFile::Missing);
}

#[test]
fn what_is_no_avatar_file_is_refused_and_leaves_nothing() {
    let mut node = node();
    join(&mut node, &device(1), 1, T0);
    for len in [0, MAX_AVATAR_LEN + 1, u32::MAX] {
        offer(&mut node, 1, BlobRef { hash: [1; 32], len }, T0);
        assert_eq!(answers(&mut node), [(1, [1; 32], Refused(Length))], "{len}");
    }
    let bytes = file(1, 40_000);
    let hash = named(&bytes).hash;

    // Another content, of the length that was said.
    offer(&mut node, 1, named(&bytes), T0);
    send_parts(&mut node, 1, hash, &file(2, 40_000), T0);
    assert_eq!(answers(&mut node), [(1, hash, Send), (1, hash, Refused(Mismatch))]);
    // More or less than was said, or a part that is too short: known before the end.
    for wrong in [file(1, BLOB_CHUNK_LEN), vec![0; 100]] {
        offer(&mut node, 1, BlobRef { hash, len: 20_000 }, T0);
        send_parts(&mut node, 1, hash, &wrong, T0);
        part(&mut node, 1, hash, 1, &file(3, 5_000), T0);
        assert_eq!(answers(&mut node), [(1, hash, Send), (1, hash, Refused(Mismatch))]);
    }
    assert_eq!((node.stats().avatars, node.stats().avatar_bytes), (0, 0));
    // What was refused is asked of nobody.
    assert_eq!(get(&mut node, named(&bytes), T0), AvatarFile::Missing);
    assert_eq!(answers(&mut node), []);
    // A part nobody asked for is ignored, and one longer than a part is ends the session.
    part(&mut node, 1, hash, 0, &file(1, BLOB_CHUNK_LEN), T0);
    assert_eq!(drain(&mut node), []);
    part(&mut node, 1, hash, 0, &file(1, BLOB_CHUNK_LEN + 1), T0);
    assert_eq!(drain(&mut node), [bye(1, ByeReason::ProtocolError), close(1)]);
}

#[test]
fn parts_are_taken_in_order_and_the_first_begins_anew() {
    let mut node = node();
    join(&mut node, &device(1), 1, T0);
    let bytes = file(1, 3 * BLOB_CHUNK_LEN);
    let hash = named(&bytes).hash;
    let chunks: Vec<&[u8]> = bytes.chunks(BLOB_CHUNK_LEN).collect();
    offer(&mut node, 1, named(&bytes), T0);
    for index in [1, 0, 2, 1, 1, 0, 0, 1] {
        part(&mut node, 1, hash, index, chunks[index], T0);
    }
    part(&mut node, 1, [9; 32], 2, chunks[2], T0);
    assert_eq!(answers(&mut node), [(1, hash, Send)]);
    part(&mut node, 1, hash, 2, chunks[2], T0);
    assert_eq!(answers(&mut node), [(1, hash, Have)]);
    assert_eq!(get(&mut node, named(&bytes), T0), found(&bytes));
}

#[test]
fn an_identity_sends_one_file_at_a_time_and_may_change_it_five_times_and_then_once_a_minute() {
    let mut node = node();
    let alice = RootKey::from_seed(&[1; 32]);
    let devices = [alice.device(&[1; 32], u64::MAX), alice.device(&[2; 32], u64::MAX)];
    join(&mut node, &devices[0], 1, T0);
    join(&mut node, &devices[1], 2, T0);

    // The same file from two devices at once.
    let first = file(0, 20_000);
    let hash = named(&first).hash;
    offer(&mut node, 1, named(&first), T0);
    offer(&mut node, 2, named(&first), T0);
    assert_eq!(answers(&mut node), [(1, hash, Send), (2, hash, Refused(Busy))]);
    // Another file ends the one that is coming, whose parts are then ignored.
    part(&mut node, 1, hash, 0, &first[..BLOB_CHUNK_LEN], T0);
    assert_eq!(give(&mut node, 2, &file(1, 100), T0), Have);
    part(&mut node, 1, hash, 1, &first[BLOB_CHUNK_LEN..], T0);
    assert_eq!((answers(&mut node), node.stats().avatars), (vec![], 1));

    for seed in 2..5 {
        assert_eq!(give(&mut node, 1, &file(seed, 100), T0), Have, "{seed}");
    }
    assert_eq!(give(&mut node, 1, &file(5, 100), T0), Refused(TooOften));
    // Not by signing in again either, nor with another device.
    node.disconnected(ConnId(1), T0 + 1_000);
    node.disconnected(ConnId(2), T0 + 1_000);
    join(&mut node, &devices[0], 3, T0 + 2_000);
    assert_eq!(give(&mut node, 3, &file(5, 100), T0 + 2_000), Refused(TooOften));
    assert_eq!(give(&mut node, 3, &file(5, 100), T0 + 59_999), Refused(TooOften));
    assert_eq!(give(&mut node, 3, &file(5, 100), T0 + 60_000), Have);
    assert_eq!(give(&mut node, 3, &file(6, 100), T0 + 60_000), Refused(TooOften));
    // What the node has already costs nothing.
    for _ in 0..20 {
        join(&mut node, &devices[1], 4, T0 + 60_000);
        node.disconnected(ConnId(4), T0 + 60_000);
    }
    // Somebody else is not held up by it.
    join(&mut node, &device(9), 5, T0 + 60_000);
    assert_eq!(give(&mut node, 5, &file(6, 100), T0 + 60_000), Have);
}

#[test]
fn a_node_that_lost_a_file_asks_a_session_that_offered_it() {
    let room = 2 * (USUAL + 512);
    let mut node = node_with(AvatarConfig { room, ..Default::default() });
    let files: Vec<Vec<u8>> = (0..3).map(|seed| file(seed, USUAL)).collect();
    for (at, bytes) in files.iter().enumerate() {
        join(&mut node, &person(at as u32), at as u64, T0);
        assert_eq!(give(&mut node, at as u64, bytes, T0 + at as u64), Have);
    }
    // There is room for two, so the first is gone. Whoever asks for it hears that, and its owner is asked for it.
    let (first, lost) = (&files[0], named(&files[0]));
    assert_eq!((node.stats().avatars, node.stats().avatar_bytes), (2, room));
    assert_eq!(node.avatar_file(&lost.hash, true, T0 + 10), AvatarFile::Missing);
    assert_eq!(answers(&mut node), []);
    assert_eq!(get(&mut node, lost, T0 + 10), AvatarFile::Missing);
    assert_eq!(get(&mut node, lost, T0 + 11), AvatarFile::Missing);
    assert_eq!(answers(&mut node), [(0, lost.hash, Send)]);
    send_parts(&mut node, 0, lost.hash, first, T0 + 20);
    assert_eq!(answers(&mut node), [(0, lost.hash, Have)]);
    assert_eq!(get(&mut node, lost, T0 + 30), found(first));

    // One whose session is over is asked for by nobody.
    let next = named(&files[1]);
    assert_eq!(node.avatar_file(&next.hash, true, T0 + 40), AvatarFile::Missing);
    node.disconnected(ConnId(1), T0 + 40);
    assert_eq!(get(&mut node, next, T0 + 50), AvatarFile::Missing);
    assert_eq!(answers(&mut node), []);
}

#[test]
fn whoever_does_not_send_what_they_were_asked_for_loses_their_turn_to_the_next() {
    let room = USUAL + 512;
    let mut node = node_with(AvatarConfig { room, ..Default::default() });
    let bytes = file(1, 1000);
    let wanted = named(&bytes);
    for conn in 1..=2 {
        join(&mut node, &person(conn), conn.into(), T0);
        assert_eq!(give(&mut node, conn.into(), &bytes, T0), Have);
    }
    join(&mut node, &person(3), 3, T0);
    assert_eq!(give(&mut node, 3, &file(2, USUAL), T0), Have);
    node.received(ConnId(3), ClientToNode::AvatarOffer(None), T0);
    // The first is asked and sends nothing.
    assert_eq!(get(&mut node, wanted, T0), AvatarFile::Missing);
    assert_eq!(answers(&mut node), [(1, wanted.hash, Send)]);
    assert_eq!(node.avatars.due_ms(), Some(T0 + 10_000));
    announce(&mut node, 1, [0.; 3], T0 + 5_000);
    announce(&mut node, 2, [500.; 3], T0 + 5_000);
    node.tick(T0 + 9_999);
    assert_eq!(answers(&mut node), []);
    node.tick(T0 + 10_000);
    assert_eq!(answers(&mut node), [(1, wanted.hash, Refused(Busy))]);
    assert_eq!((node.stats().avatars, node.stats().avatar_bytes), (0, 0));
    // From now on it is the second's.
    assert_eq!(get(&mut node, wanted, T0 + 10_001), AvatarFile::Missing);
    assert_eq!(answers(&mut node), [(2, wanted.hash, Send)]);
    send_parts(&mut node, 2, wanted.hash, &bytes, T0 + 10_002);
    assert_eq!(answers(&mut node), [(2, wanted.hash, Have)]);
}

#[test]
fn a_file_two_people_send_at_once_is_kept_from_the_first_that_is_whole() {
    let mut node = node();
    let bytes = file(1, USUAL);
    let hash = named(&bytes).hash;
    for conn in 1..=2 {
        join(&mut node, &person(conn), conn.into(), T0);
    }
    offer(&mut node, 1, named(&bytes), T0);
    offer(&mut node, 2, named(&bytes), T0);
    assert_eq!(answers(&mut node), [(1, hash, Send), (2, hash, Send)]);
    // The first to begin does not go on.
    part(&mut node, 1, hash, 0, &bytes[..BLOB_CHUNK_LEN], T0);
    send_parts(&mut node, 2, hash, &bytes, T0);
    assert_eq!(answers(&mut node), [(2, hash, Have), (1, hash, Have)]);
    assert_eq!((node.stats().avatars, node.stats().avatar_bytes), (1, USUAL + 512));
}

#[test]
fn an_upload_that_crawls_is_ended_after_a_minute() {
    let mut node = node();
    join(&mut node, &device(1), 1, T0);
    let bytes = file(1, MAX_AVATAR_LEN as usize);
    let hash = named(&bytes).hash;
    offer(&mut node, 1, named(&bytes), T0);
    let mut chunks = bytes.chunks(BLOB_CHUNK_LEN).enumerate();
    for at in (0..60_000).step_by(9_000) {
        node.received(ConnId(1), ClientToNode::Announce { position: [0.; 3], velocity: [0.; 3] }, T0 + at);
        node.tick(T0 + at);
        let (index, bytes) = chunks.next().unwrap();
        part(&mut node, 1, hash, index, bytes, T0 + at);
    }
    assert_eq!(answers(&mut node), [(1, hash, Send)]);
    node.tick(T0 + 60_000);
    assert_eq!(answers(&mut node), [(1, hash, Refused(Busy))]);
    assert_eq!(node.stats().avatar_bytes, 0);
}

#[test]
fn memory_stays_within_its_limit_whatever_is_sent_and_whoever_reads() {
    let room = 10 * (MAX_AVATAR_LEN as usize + 512);
    let mut node = node_with(AvatarConfig { room, ..Default::default() });
    let mut reading = Vec::new();
    let mut busy = 0;
    for n in 0..400u32 {
        let conn = u64::from(n);
        let now = T0 + 10 * conn;
        join(&mut node, &person(n), conn, now);
        let bytes = file(n, if n % 3 == 0 { MAX_AVATAR_LEN as usize } else { 1 + n as usize });
        match give(&mut node, conn, &bytes, now) {
            Have => {
                // Some readers hold on to what they are being sent.
                if n % 4 == 0 && reading.len() < 6 {
                    let AvatarFile::Found(bytes) = get(&mut node, named(&bytes), now) else { panic!("it was given") };
                    reading.push(bytes);
                }
            }
            Refused(Busy) => busy += 1,
            other => panic!("{other:?}"),
        }
        assert!(node.stats().avatar_bytes <= room, "{} of {room} at {n}", node.stats().avatar_bytes);
        let held: usize = node.avatars.files.values().map(|file| file.bytes.len() + 512).sum();
        assert_eq!(held, node.stats().avatar_bytes);
        assert_eq!(node.avatars.files.len(), node.avatars.by_use.len());
    }
    assert_eq!((reading.len(), busy), (6, 0));
    // What somebody is being sent is still held, and once nobody is, it goes like the others.
    for bytes in &reading {
        assert!(node.avatars.files.contains_key(&named(bytes).hash));
    }
    // All the room taken by readers: nothing more is taken in, and nothing is thrown out for it.
    let mut node = node_with(AvatarConfig { room: MAX_AVATAR_LEN as usize + 512, ..Default::default() });
    let large = file(1, MAX_AVATAR_LEN as usize);
    join(&mut node, &person(1), 1, T0);
    join(&mut node, &person(2), 2, T0);
    assert_eq!(give(&mut node, 1, &large, T0), Have);
    let reader = get(&mut node, named(&large), T0);
    assert_eq!(give(&mut node, 2, &file(2, 10), T0), Refused(Busy));
    // Not even by its owner, who has another now: it stays until the reader is done.
    node.received(ConnId(1), ClientToNode::AvatarOffer(None), T0);
    assert_eq!((node.stats().avatars, give(&mut node, 2, &file(2, 10), T0)), (1, Refused(Busy)));
    drop(reader);
    assert_eq!(give(&mut node, 2, &file(2, 10), T0), Have);
    assert_eq!((node.stats().avatars, node.stats().avatar_bytes), (1, 522));
}

#[test]
fn no_more_than_64_files_are_sent_to_the_node_at_once() {
    let mut node = node();
    let hash = |n: u32| named(&file(n, 100)).hash;
    for n in 0..70 {
        join(&mut node, &person(n), n.into(), T0);
        offer(&mut node, n.into(), BlobRef { hash: hash(n), len: 100 }, T0);
        let answer = if n < 64 { Send } else { Refused(Busy) };
        assert_eq!(answers(&mut node), [(n.into(), hash(n), answer)]);
    }
    // One that leaves makes room for the next.
    node.disconnected(ConnId(3), T0);
    assert_eq!(give(&mut node, 69, &file(69, 100), T0), Have);
}

#[test]
fn the_file_asked_for_longest_ago_goes_first() {
    let mut node = node_with(AvatarConfig { room: 3 * (USUAL + 512), ..Default::default() });
    let files: Vec<Vec<u8>> = (0..5).map(|seed| file(seed, USUAL)).collect();
    for (at, bytes) in files.iter().enumerate() {
        join(&mut node, &person(at as u32), at as u64, T0);
        assert_eq!(give(&mut node, at as u64, bytes, T0), Have);
        // The first is asked for again and again.
        assert_eq!(get(&mut node, named(&files[0]), T0), found(&files[0]));
    }
    let held = files.iter().map(|bytes| node.avatar_file(&named(bytes).hash, true, T0) != AvatarFile::Missing);
    assert_eq!(held.collect::<Vec<_>>(), [true, false, false, true, true]);
}

#[test]
fn traffic_is_a_steady_rate_with_an_hours_share_at_the_start_and_a_days_at_most() {
    // 720 files of 100 000 bytes in 30 days are one an hour.
    let avatars = AvatarConfig { traffic: 720 * 100_000, ..Default::default() };
    let mut node = node_with(avatars);
    node.tick(T0);
    join(&mut node, &device(1), 1, T0);
    let bytes = file(1, 100_000);
    assert_eq!(give(&mut node, 1, &bytes, T0), Have);
    let hour = 3_600_000;
    let mut sent = |now: u64| (0..100).take_while(|_| get(&mut node, named(&bytes), now) == found(&bytes)).count();
    assert_eq!(sent(T0), 1);
    assert_eq!(sent(T0 + hour - 1), 0);
    assert_eq!(sent(T0 + hour), 1);
    assert_eq!(sent(T0 + 6 * hour), 5);
    // Whatever was not used, there is never more than a day's.
    assert_eq!(sent(T0 + 200 * hour), 24);
    assert_eq!(sent(T0 + 201 * hour), 1);
    assert_eq!(sent(T0 + 201 * hour), 0);
    // Nor does it take in what it could not send on: nobody is asked for a file it lacks.
    join(&mut node, &device(2), 2, T0 + 201 * hour);
    assert_eq!(give(&mut node, 2, &file(2, 100_000), T0 + 201 * hour), Have);
    node.avatars.drop_file(&named(&file(2, 100_000)).hash);
    assert_eq!(get(&mut node, named(&file(2, 100_000)), T0 + 201 * hour), AvatarFile::Spent);
    assert_eq!(answers(&mut node), []);
    // A file nobody has is missing all the same, and a `HEAD` is free.
    assert_eq!(get(&mut node, named(&file(3, 10)), T0 + 201 * hour), AvatarFile::Missing);
    assert_eq!(node.avatar_file(&named(&bytes).hash, true, T0 + 201 * hour), found(&bytes));
}

#[test]
fn a_node_with_no_traffic_for_them_holds_none_and_says_so() {
    let address = Some("https://cdn.example.com".to_owned());
    // The cache at that address has the exteriors of blocks too, so it is told of where the node gives those.
    for (traffic, exteriors, told) in [
        (0, 0, NodeAvatars { holds: false, address: None }),
        (0, 1_000_000_000, NodeAvatars { holds: false, address: address.clone() }),
        (1_000_000_000, 0, NodeAvatars { holds: true, address: address.clone() }),
    ] {
        let mut setup = NodeConfig::new(node_id());
        setup.avatars = AvatarConfig { traffic, address: address.clone(), ..Default::default() };
        setup.exteriors.traffic = exteriors;
        let mut node = Node::new(setup, [7; 32]);
        let nonce = connect(&mut node, 1, T0);
        node.received(ConnId(1), auth(&device(1), node_id(), nonce), T0);
        let welcome = send(1, NodeToClient::Welcome(config().session));
        assert_eq!(drain(&mut node), [welcome, send(1, NodeToClient::Avatars(told))]);
        let bytes = file(1, 100);
        assert_eq!(give(&mut node, 1, &bytes, T0), if traffic == 0 { Refused(HoldsNone) } else { Have });
        let answer = get(&mut node, named(&bytes), T0);
        assert_eq!(answer, if traffic == 0 { AvatarFile::Missing } else { found(&bytes) });
    }
}

#[test]
fn a_session_of_an_older_version_hears_nothing_of_avatar_files_and_may_not_send_any() {
    for version in [NODE_VERSION_OLDEST, 4] {
        let offer = ClientToNode::AvatarOffer(None);
        let part = ClientToNode::AvatarPart { hash: [0; 32], index: 0, bytes: vec![0] };
        for message in [offer, part] {
            let mut node = node();
            let nonce = connect(&mut node, 1, T0);
            node.received(ConnId(1), auth_at(version, &device(1), node_id(), nonce), T0);
            assert_eq!(drain(&mut node), [send(1, NodeToClient::Welcome(config().session))], "version {version}");
            node.received(ConnId(1), message, T0);
            assert_eq!(drain(&mut node), [bye(1, ByeReason::ProtocolError), close(1)]);
        }
    }
}

#[test]
fn nothing_is_left_of_people_once_they_are_forgotten() {
    let mut node = node();
    for n in 0..50 {
        join(&mut node, &person(n), n.into(), T0);
        assert_eq!(give(&mut node, n.into(), &file(n % 7, 100), T0), Have);
        node.disconnected(ConnId(n.into()), T0 + 1);
    }
    let avatars = &node.avatars;
    assert_eq!((avatars.people.len(), avatars.owners.len(), avatars.offers.len()), (50, 7, 0));
    join(&mut node, &person(99), 99, T0 + 300_001);
    assert_eq!(give(&mut node, 99, &file(99, 100), T0 + 300_001), Have);
    let avatars = &node.avatars;
    assert_eq!((avatars.people.len(), avatars.owners.len(), avatars.offers.len()), (1, 1, 1));
    // Their files stay for whoever still asks.
    assert_eq!(node.stats().avatars, 8);
}
