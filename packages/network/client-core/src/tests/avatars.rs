//! Avatar files: which nodes the client offers its person's to and when it sends it, and where it fetches those of
//! others from.
use mv_proto::{
    Area, AvatarAnswer, AvatarRefusal, BLOB_CHUNK_LEN, BlobRef, District, GroundRules, MAX_AVATAR_LEN, NodeAvatars,
};

use super::*;

const N3: NodeSlot = NodeSlot(3);
const ALL: [NodeSlot; 4] = [N0, N1, N2, N3];
/// Longer than any wait but the longest rest.
const LATER: u64 = 3 * AVATAR_RETRY_MAX_MS;

fn id(slot: NodeSlot) -> NodeId {
    challenge(slot).0
}

/// A world of the nodes on these slots, in no area.
fn world_of(slots: &[NodeSlot]) -> World {
    World::new(slots.iter().map(|slot| id(*slot)).collect(), vec![]).unwrap()
}

/// `len` bytes that differ by `n`, with their name.
fn file(n: u8, len: usize) -> (Vec<u8>, BlobRef) {
    let bytes: Vec<u8> = (0..len).map(|at| (at as u8).wrapping_mul(31) ^ n).collect();
    let name = BlobRef::of(&bytes).unwrap();
    (bytes, name)
}

/// The two slots that hold a file in a world of these.
fn two(slots: &[NodeSlot], file: BlobRef) -> [NodeSlot; 2] {
    let nodes = world_of(slots).avatar_nodes(&file.hash);
    [0, 1].map(|at| *slots.iter().find(|slot| id(**slot) == nodes[at]).unwrap())
}

fn told(client: &mut Client, slot: NodeSlot, holds: bool, address: Option<&str>, now: u64) {
    let said = NodeAvatars { holds, address: address.map(str::to_owned) };
    client.node_received(slot, NodeToClient::Avatars(said), now);
}

fn answer(client: &mut Client, slot: NodeSlot, file: BlobRef, answer: AvatarAnswer, now: u64) {
    client.node_received(slot, NodeToClient::AvatarAnswer { hash: file.hash, answer }, now);
}

/// A client in a world of these nodes, signed in to all of them, each of which holds files and has no cache.
fn signed_in(slots: &[NodeSlot]) -> Client {
    let mut client = client(1);
    client.set_world(world_of(slots));
    for slot in slots {
        sign_in(&mut client, *slot, T);
        told(&mut client, *slot, true, None, T);
    }
    client.tick(T);
    drain(&mut client);
    client
}

/// The offers among these outputs.
fn offers(outputs: &[ClientOutput]) -> Vec<(NodeSlot, Option<BlobRef>)> {
    let offer = |output: &ClientOutput| match output {
        ClientOutput::SendNode { node, message: ClientToNode::AvatarOffer(file) } => Some((*node, *file)),
        _ => None,
    };
    outputs.iter().filter_map(offer).collect()
}

/// The parts among these outputs.
fn parts(outputs: &[ClientOutput]) -> Vec<(NodeSlot, u8, Vec<u8>)> {
    let part = |output: &ClientOutput| match output {
        ClientOutput::SendNode { node, message: ClientToNode::AvatarPart { index, bytes, .. } } => {
            Some((*node, *index, bytes.clone()))
        }
        _ => None,
    };
    outputs.iter().filter_map(part).collect()
}

/// Where the fetches among these outputs go: their number, the slot of the node, its cache and the file.
fn fetches(outputs: &[ClientOutput]) -> Vec<(u32, NodeSlot, Option<String>, BlobRef)> {
    let fetch = |output: &ClientOutput| match output {
        ClientOutput::FetchAvatar { fetch, node, cache, file } => {
            let slot = ALL.into_iter().find(|slot| id(*slot) == *node).unwrap();
            Some((*fetch, slot, cache.clone(), *file))
        }
        _ => None,
    };
    outputs.iter().filter_map(fetch).collect()
}

/// The one fetch there is now, as its number and the slot of the node and whether it is its cache.
fn fetch(client: &mut Client) -> (u32, NodeSlot, bool) {
    match &fetches(&drain(client))[..] {
        [(number, slot, cache, _)] => (*number, *slot, cache.is_some()),
        other => panic!("one fetch, not {other:?}"),
    }
}

/// Runs the client by its own deadlines until `until`, and returns what it put out, with when.
fn run(client: &mut Client, from: u64, until: u64) -> Vec<(u64, ClientOutput)> {
    let mut outputs = Vec::new();
    let mut now = from;
    for _ in 0..100_000 {
        let next = client.next_deadline_ms().unwrap_or(until).max(now);
        if next > until {
            return outputs;
        }
        assert!(next > now || !outputs.is_empty() || next == from, "it is due at once again and again");
        client.tick(next);
        let drained = drain(client);
        now = if drained.is_empty() && next == now { next + 1 } else { next };
        outputs.extend(drained.into_iter().map(|output| (next, output)));
    }
    panic!("it is never done");
}

// --- the person's own ---

#[test]
fn the_file_is_offered_to_its_two_nodes_and_to_no_other() {
    let mut client = signed_in(&ALL);
    let (bytes, name) = file(1, 40_000);
    assert_eq!(client.set_avatar(Some(bytes.clone()), T), Some(name));
    let mut both = two(&ALL, name).map(|slot| (slot, Some(name))).to_vec();
    both.sort_unstable_by_key(|(slot, _)| *slot);
    assert_eq!(offers(&drain(&mut client)), both);
    // The same again is no news, and neither is time.
    assert_eq!(client.set_avatar(Some(bytes), T), Some(name));
    client.tick(T + 1);
    assert_eq!(offers(&drain(&mut client)), []);
}

#[test]
fn a_node_that_said_nothing_or_holds_none_is_offered_nothing() {
    let mut client = client(1);
    client.set_world(world_of(&[N0, N1]));
    client.set_avatar(Some(file(1, 100).0), T);
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    client.tick(T);
    assert_eq!(offers(&drain(&mut client)), []);
    told(&mut client, N0, false, None, T);
    assert_eq!(offers(&drain(&mut client)), []);
    told(&mut client, N1, true, None, T);
    assert_eq!(offers(&drain(&mut client)), [(N1, Some(file(1, 100).1))]);
}

#[test]
fn a_file_nobody_would_hold_counts_as_none() {
    let mut client = signed_in(&[N0]);
    let name = file(1, 100).1;
    client.set_avatar(Some(file(1, 100).0), T);
    assert_eq!(offers(&drain(&mut client)), [(N0, Some(name))]);
    assert_eq!(client.set_avatar(Some(vec![1; MAX_AVATAR_LEN as usize + 1]), T), None);
    assert_eq!(offers(&drain(&mut client)), [(N0, None)]);
    assert_eq!(client.set_avatar(Some(vec![]), T), None);
    assert_eq!(offers(&drain(&mut client)), []);
    assert!(client.set_avatar(Some(vec![1; MAX_AVATAR_LEN as usize]), T).is_some());
}

#[test]
fn both_nodes_get_the_whole_file_a_part_at_a_time() {
    let mut client = signed_in(&[N0, N1]);
    let (bytes, name) = file(1, 3 * BLOB_CHUNK_LEN + 5);
    client.set_avatar(Some(bytes.clone()), T);
    drain(&mut client);
    answer(&mut client, N0, name, AvatarAnswer::Send, T);
    answer(&mut client, N1, name, AvatarAnswer::Send, T);
    let first = parts(&drain(&mut client));
    assert_eq!(first.len(), 1, "one at once");
    let later = run(&mut client, T, T + 7 * AVATAR_PART_EVERY_MS);
    let mut sent = first;
    let mut times = vec![T];
    for (at, output) in later {
        let more = parts(&[output]);
        times.extend(more.iter().map(|_| at));
        sent.extend(more);
    }
    assert_eq!(gaps(&times), [AVATAR_PART_EVERY_MS; 7]);
    let [one, other] = two(&[N0, N1], name);
    assert_eq!(sent.iter().map(|(to, ..)| *to).collect::<Vec<_>>(), [[one; 4], [other; 4]].concat());
    for slot in [N0, N1] {
        let here: Vec<_> = sent.iter().filter(|(to, ..)| *to == slot).collect();
        assert_eq!(here.iter().map(|(_, index, _)| *index).collect::<Vec<_>>(), [0, 1, 2, 3]);
        assert_eq!(here.iter().flat_map(|(.., part)| part.clone()).collect::<Vec<_>>(), bytes);
        assert!(client.avatar_holders().is_empty());
    }
    answer(&mut client, N1, name, AvatarAnswer::Have, T);
    assert_eq!(client.avatar_holders(), [N1]);
}

/// The files among these outputs that the others are to be told of now.
fn ready(outputs: &[ClientOutput]) -> Vec<BlobRef> {
    let ready = |output: &ClientOutput| match output {
        ClientOutput::Event(ClientEvent::AvatarReady { file }) => Some(*file),
        _ => None,
    };
    outputs.iter().filter_map(ready).collect()
}

/// The files among these outputs that no place gave.
fn missed(outputs: &[ClientOutput]) -> Vec<BlobRef> {
    let missed = |output: &ClientOutput| match output {
        ClientOutput::Event(ClientEvent::AvatarMissed { file }) => Some(*file),
        _ => None,
    };
    outputs.iter().filter_map(missed).collect()
}

#[test]
fn the_others_are_to_be_told_once_when_the_first_node_has_the_file() {
    let mut client = signed_in(&[N0, N1]);
    let (bytes, name) = file(1, 3 * BLOB_CHUNK_LEN);
    let [first, second] = two(&[N0, N1], name);
    client.set_avatar(Some(bytes.clone()), T);
    // The second is quicker to ask for it, and has a part before the first has asked. Then the first goes before it.
    answer(&mut client, second, name, AvatarAnswer::Send, T);
    answer(&mut client, first, name, AvatarAnswer::Send, T + 1);
    let mut sent = drain(&mut client);
    let until = T + 6 * AVATAR_PART_EVERY_MS;
    sent.extend(run(&mut client, T, until).into_iter().map(|(_, output)| output));
    let to: Vec<_> = parts(&sent).iter().map(|(to, index, _)| (*to, *index)).collect();
    assert_eq!(to, [(second, 0), (first, 0), (first, 1), (first, 2), (second, 1), (second, 2)]);
    // Everybody would ask the first, which has been sent all of it and has not said yet that it is right.
    answer(&mut client, second, name, AvatarAnswer::Have, until);
    assert_eq!(ready(&sent), []);
    assert_eq!(ready(&drain(&mut client)), []);
    answer(&mut client, first, name, AvatarAnswer::Have, until);
    assert_eq!(ready(&drain(&mut client)), [name]);

    // Neither a node that asks for it again nor the same file set again makes it news, and another file is.
    answer(&mut client, first, name, AvatarAnswer::Send, until);
    answer(&mut client, first, name, AvatarAnswer::Have, until);
    client.set_avatar(Some(bytes), until);
    assert_eq!(ready(&drain(&mut client)), []);
    let (bytes, other) = file(2, 100);
    client.set_avatar(Some(bytes), until);
    answer(&mut client, two(&[N0, N1], other)[0], name, AvatarAnswer::Have, until);
    assert_eq!(ready(&drain(&mut client)), [], "that was about the one before");
    answer(&mut client, two(&[N0, N1], other)[0], other, AvatarAnswer::Have, until);
    assert_eq!(ready(&drain(&mut client)), [other]);
}

#[test]
fn the_others_are_told_when_the_second_node_has_the_file_and_the_first_will_not() {
    let (bytes, name) = file(1, 100);
    let [first, second] = two(&[N0, N1], name);
    for refusal in [AvatarRefusal::Busy, AvatarRefusal::TooOften, AvatarRefusal::HoldsNone] {
        let mut client = signed_in(&[N0, N1]);
        client.set_avatar(Some(bytes.clone()), T);
        answer(&mut client, first, name, AvatarAnswer::Refused(refusal), T);
        assert_eq!(ready(&drain(&mut client)), []);
        answer(&mut client, second, name, AvatarAnswer::Have, T);
        assert_eq!(ready(&drain(&mut client)), [name], "{refusal:?}");
    }
    // The first is lost on the way.
    let mut client = signed_in(&[N0, N1]);
    client.set_avatar(Some(bytes.clone()), T);
    answer(&mut client, first, name, AvatarAnswer::Send, T);
    answer(&mut client, second, name, AvatarAnswer::Have, T);
    assert_eq!(ready(&drain(&mut client)), []);
    client.node_disconnected(first, T);
    assert_eq!(ready(&drain(&mut client)), [name]);
    // It takes all of the file and says nothing more.
    let mut client = signed_in(&[N0, N1]);
    client.set_avatar(Some(bytes), T);
    answer(&mut client, first, name, AvatarAnswer::Send, T);
    answer(&mut client, second, name, AvatarAnswer::Have, T);
    let later = run(&mut client, T, T + AVATAR_ANSWER_MS);
    let told: Vec<_> = later.iter().filter(|(_, output)| !ready(std::slice::from_ref(output)).is_empty()).collect();
    assert_eq!(told.iter().map(|(at, _)| *at).collect::<Vec<_>>(), [T + AVATAR_ANSWER_MS]);
}

#[test]
fn the_others_are_told_at_once_of_a_file_that_no_node_will_take_and_soon_of_one_that_none_asks_for() {
    let (bytes, name) = file(1, 100);
    let [first, second] = two(&[N0, N1], name);
    // Neither will take it: the one says so, and the other holds none.
    let mut client = signed_in(&[N0, N1]);
    told(&mut client, second, false, None, T);
    client.set_avatar(Some(bytes.clone()), T);
    assert_eq!(ready(&drain(&mut client)), []);
    answer(&mut client, first, name, AvatarAnswer::Refused(AvatarRefusal::TooOften), T + 1);
    assert_eq!(ready(&drain(&mut client)), [name]);
    // One takes it after all, which is no news.
    answer(&mut client, first, name, AvatarAnswer::Have, T + 2);
    assert_eq!(ready(&drain(&mut client)), []);

    // Nodes of a version without files, or none at all.
    let mut client = signed_in(&[N0, N1]);
    [N0, N1].into_iter().for_each(|slot| told(&mut client, slot, false, None, T));
    client.set_avatar(Some(bytes.clone()), T);
    assert_eq!(ready(&drain(&mut client)), [name]);

    // None says anything, whether it was offered the file or was never there.
    let mut unreached = super::client(1);
    unreached.set_world(world_of(&[N0, N1]));
    for mut client in [signed_in(&[N0, N1]), signed_in(&[first]), unreached] {
        client.set_avatar(Some(bytes.clone()), T);
        let later = run(&mut client, T, T + AVATAR_ANSWER_MS - 1);
        let at: Vec<_> = later.iter().filter(|(_, out)| !ready(std::slice::from_ref(out)).is_empty()).collect();
        assert_eq!(at.iter().map(|(at, _)| *at).collect::<Vec<_>>(), [T + AVATAR_READY_MS]);
    }

    // While one is being given the file, the others wait for that however long it takes.
    let mut client = signed_in(&[N0, N1]);
    client.set_avatar(Some(bytes), T);
    answer(&mut client, first, name, AvatarAnswer::Send, T + AVATAR_READY_MS - 1);
    let until = T + 4 * AVATAR_READY_MS;
    assert!(run(&mut client, T, until).iter().all(|(_, out)| ready(std::slice::from_ref(out)).is_empty()));
    answer(&mut client, first, name, AvatarAnswer::Have, until);
    assert_eq!(ready(&drain(&mut client)), [name]);
}

#[test]
fn a_node_that_lost_the_file_is_sent_it_again() {
    let mut client = signed_in(&[N0]);
    let (bytes, name) = file(1, 100);
    client.set_avatar(Some(bytes.clone()), T);
    answer(&mut client, N0, name, AvatarAnswer::Have, T);
    drain(&mut client);
    assert_eq!(client.avatar_holders(), [N0]);
    answer(&mut client, N0, name, AvatarAnswer::Send, T + LATER);
    assert_eq!(parts(&drain(&mut client)), [(N0, 0, bytes)]);
    assert!(client.avatar_holders().is_empty());
    // What it says of a file it was not offered means nothing.
    answer(&mut client, N0, file(2, 100).1, AvatarAnswer::Send, T + LATER);
    client.tick(T + LATER + AVATAR_PART_EVERY_MS);
    assert_eq!(parts(&drain(&mut client)), []);
}

#[test]
fn the_file_is_offered_again_on_a_new_connection() {
    let mut client = signed_in(&[N0]);
    let (bytes, name) = file(1, 100);
    client.set_avatar(Some(bytes), T);
    answer(&mut client, N0, name, AvatarAnswer::Have, T);
    client.node_disconnected(N0, T);
    assert!(client.avatar_holders().is_empty());
    drain(&mut client);
    sign_in(&mut client, N0, T + 5);
    assert_eq!(offers(&drain(&mut client)), [], "not before it says that it holds any");
    told(&mut client, N0, true, None, T + 5);
    assert_eq!(offers(&drain(&mut client)), [(N0, Some(name))]);
    // The person's file outlives leaving the world.
    client.leave(T + 6);
    drain(&mut client);
    sign_in(&mut client, N0, T + 7);
    told(&mut client, N0, true, None, T + 7);
    assert_eq!(offers(&drain(&mut client)), [(N0, Some(name))]);
}

#[test]
fn a_changed_list_brings_the_file_to_the_new_two_and_takes_nothing_from_the_old() {
    // A file whose two nodes change when the third comes.
    let (bytes, name) = (0..=255).map(|n| file(n, 100)).find(|(_, name)| two(&[N0, N1, N2], *name)[0] == N2).unwrap();
    let mut client = signed_in(&[N0, N1]);
    client.set_avatar(Some(bytes), T);
    for slot in [N0, N1] {
        answer(&mut client, slot, name, AvatarAnswer::Have, T);
    }
    drain(&mut client);
    client.set_world(world_of(&[N0, N1, N2]));
    client.tick(T);
    assert_eq!(offers(&drain(&mut client)), [], "it is not connected to the new one yet");
    sign_in(&mut client, N2, T);
    told(&mut client, N2, true, None, T);
    assert_eq!(offers(&drain(&mut client)), [(N2, Some(name))]);
    assert_eq!(client.avatar_holders(), [N0, N1]);
    // The next file goes to its own two, and nothing of the last stays anywhere.
    let (bytes, next) =
        (0..=255).map(|n| file(n, 101)).find(|(_, name)| !two(&[N0, N1, N2], *name).contains(&N0)).unwrap();
    client.set_avatar(Some(bytes), T);
    assert_eq!(offers(&drain(&mut client)), [(N0, None), (N1, Some(next)), (N2, Some(next))]);
}

#[test]
fn a_refusal_that_passes_is_followed_by_another_offer_and_one_that_does_not_by_none() {
    use AvatarRefusal::*;
    for (reason, waits) in [
        (Busy, vec![AVATAR_OFFER_MS, 2 * AVATAR_OFFER_MS, 4 * AVATAR_OFFER_MS]),
        (TooOften, vec![AVATAR_OFFER_MAX_MS; 3]),
        (HoldsNone, vec![]),
        (Length, vec![]),
        (Mismatch, vec![]),
    ] {
        let mut client = signed_in(&[N0]);
        let (bytes, name) = file(1, 100);
        client.set_avatar(Some(bytes), T);
        drain(&mut client);
        let mut now = T;
        for wait in &waits {
            answer(&mut client, N0, name, AvatarAnswer::Refused(reason), now);
            client.tick(now + wait - 1);
            assert_eq!(offers(&drain(&mut client)), [], "{reason:?}");
            now += wait;
            client.tick(now);
            assert_eq!(offers(&drain(&mut client)), [(N0, Some(name))], "{reason:?}");
        }
        if waits.is_empty() {
            answer(&mut client, N0, name, AvatarAnswer::Refused(reason), now);
            client.tick(now + LATER);
            assert_eq!(offers(&drain(&mut client)), [], "{reason:?}");
            // Another file is another matter.
            client.set_avatar(Some(file(2, 100).0), now + LATER);
            assert_eq!(offers(&drain(&mut client)), [(N0, Some(file(2, 100).1))], "{reason:?}");
        }
    }
}

#[test]
fn a_node_that_does_not_answer_is_offered_the_file_again() {
    let mut client = signed_in(&[N0]);
    let (bytes, name) = file(1, 100);
    client.set_avatar(Some(bytes), T);
    drain(&mut client);
    let again = |outputs: Vec<(u64, ClientOutput)>| -> Vec<u64> {
        outputs
            .into_iter()
            .filter(|(_, output)| !offers(std::slice::from_ref(output)).is_empty())
            .map(|(at, _)| at)
            .collect()
    };
    assert_eq!(again(run(&mut client, T, T + AVATAR_ANSWER_MS)), [T + AVATAR_ANSWER_MS]);
    // So it is with one that was sent the file and does not say that it has it.
    let now = T + AVATAR_ANSWER_MS;
    answer(&mut client, N0, name, AvatarAnswer::Send, now);
    assert_eq!(again(run(&mut client, now, now + AVATAR_ANSWER_MS)), [now + AVATAR_ANSWER_MS]);
}

#[test]
fn another_file_takes_the_place_of_one_that_is_being_sent() {
    let mut client = signed_in(&[N0]);
    let (first, old) = file(1, 3 * BLOB_CHUNK_LEN);
    let (second, new) = file(2, 100);
    client.set_avatar(Some(first), T);
    answer(&mut client, N0, old, AvatarAnswer::Send, T);
    drain(&mut client);
    client.set_avatar(Some(second.clone()), T + 1);
    assert_eq!(offers(&drain(&mut client)), [(N0, Some(new))]);
    // What the node said of the old one before it heard of the new comes too late.
    answer(&mut client, N0, old, AvatarAnswer::Send, T + 2);
    client.tick(T + AVATAR_PART_EVERY_MS);
    assert_eq!(parts(&drain(&mut client)), []);
    answer(&mut client, N0, new, AvatarAnswer::Send, T + 2 * AVATAR_PART_EVERY_MS);
    assert_eq!(parts(&drain(&mut client)), [(N0, 0, second)]);
}

#[test]
fn in_a_world_with_areas_the_client_stays_connected_to_the_nodes_of_its_own_file() {
    // Its avatar stands in an area whose two nodes are not the ones that hold files.
    let rules = GroundRules::OPEN;
    let here = Area {
        name: "here".into(),
        first: District { x: 2, z: -2 },
        last: District { x: 9, z: 2 },
        nodes: vec![id(N2), id(N3)],
        rules,
    };
    let world = World::new(ALL.map(id).to_vec(), vec![here]).unwrap();
    let mut client = client(1);
    client.set_world(world);
    client.set_pose(pose_at(6.0 * 256.0), T);
    assert_eq!(client.wanted_nodes(), BTreeSet::from([id(N2), id(N3)]));
    client.set_avatar(Some(file(1, 100).0), T);
    assert_eq!(client.wanted_nodes(), ALL.map(id).into());
    client.set_avatar(None, T);
    assert_eq!(client.wanted_nodes(), BTreeSet::from([id(N2), id(N3)]));
}

// --- somebody else's ---

#[test]
fn a_file_is_asked_of_each_cache_and_each_node_in_order() {
    let mut client = signed_in(&[N0, N1]);
    let (bytes, name) = file(1, 100);
    let [first, second] = two(&[N0, N1], name);
    told(&mut client, first, true, Some("https://one.example"), T);
    told(&mut client, second, true, Some("https://two.example/of"), T);
    drain(&mut client);
    assert!(client.want_avatar(name, T));
    let mut asked = Vec::new();
    for _ in 0..4 {
        let outputs = drain(&mut client);
        assert_eq!(missed(&outputs), []);
        let [(number, slot, cache, of)] = &fetches(&outputs)[..] else { panic!("one at a time") };
        assert_eq!(*of, name);
        asked.push((*slot, cache.clone()));
        assert!(!client.avatar_fetched(*number, 404, b"", T));
    }
    let address = |address: &str| Some(address.to_owned());
    let order = [
        (first, address("https://one.example")),
        (first, None),
        (second, address("https://two.example/of")),
        (second, None),
    ];
    assert_eq!(asked, order);
    assert_eq!(missed(&drain(&mut client)), [name]);
    // Then it waits, twice as long each time, and begins at the first again.
    let mut now = T;
    for wait in [AVATAR_RETRY_MS, 2 * AVATAR_RETRY_MS] {
        client.tick(now + wait - 1);
        assert_eq!(fetches(&drain(&mut client)), []);
        now += wait;
        client.tick(now);
        for (slot, cache) in &order {
            let (number, asked, from_cache) = fetch(&mut client);
            assert_eq!((asked, from_cache), (*slot, cache.is_some()));
            client.avatar_fetched(number, 404, b"", now);
        }
        assert_eq!(missed(&drain(&mut client)), [name], "each time that all have been asked");
    }
    client.tick(now + LATER);
    let (number, ..) = fetch(&mut client);
    assert!(client.avatar_fetched(number, 200, &bytes, now + LATER));
    // It has it, and asks no more.
    client.tick(now + 2 * LATER);
    assert_eq!(fetches(&drain(&mut client)), []);
    assert!(!client.avatar_fetched(number, 200, &bytes, now + 2 * LATER), "the same answer twice");
}

#[test]
fn what_is_not_the_file_is_not_believed_and_who_gave_it_rests() {
    let mut client = signed_in(&[N0, N1]);
    let (bytes, name) = file(1, 100);
    let [first, second] = two(&[N0, N1], name);
    told(&mut client, first, true, Some("https://one.example"), T);
    let mut altered = bytes.clone();
    altered[50] ^= 1;
    client.want_avatar(name, T);
    let (number, ..) = fetch(&mut client);
    assert!(!client.avatar_fetched(number, 200, &altered, T), "altered");
    let (number, slot, cache) = fetch(&mut client);
    assert_eq!((slot, cache), (first, false));
    altered[99] ^= 1;
    assert!(!client.avatar_fetched(number, 200, &altered, T), "altered too");
    let (number, slot, _) = fetch(&mut client);
    assert_eq!(slot, second);
    assert!(!client.avatar_fetched(number, 206, &bytes, T), "the file, but not said to be");
    client.forget_avatar(&name.hash, T);
    drain(&mut client);
    // The next file is not asked of those that lied, and of the other after its rest.
    assert!(client.want_avatar(name, T + AVATAR_REST_MS));
    let (number, slot, _) = fetch(&mut client);
    assert_eq!(slot, second);
    assert!(client.avatar_fetched(number, 200, &bytes, T + AVATAR_REST_MS));
    client.want_avatar(name, T + AVATAR_REST_MAX_MS);
    assert_eq!(fetch(&mut client).1, first);
}

#[test]
fn a_length_that_no_file_has_is_refused_and_a_wrong_one_is_never_believed() {
    let mut client = signed_in(&[N0]);
    let (bytes, name) = file(1, 100);
    for len in [0, MAX_AVATAR_LEN + 1] {
        assert!(!client.want_avatar(BlobRef { len, ..name }, T));
    }
    assert_eq!(fetches(&drain(&mut client)), []);
    // Whoever says a wrong length of a file that is somebody else's has nobody leave the node alone: it is asked for
    // the next at once. A fetch that stops at that length hands over nothing.
    for (len, body) in [(99, &bytes[..]), (99, b""), (101, &bytes[..])] {
        client.want_avatar(BlobRef { len, ..name }, T);
        let (number, ..) = fetch(&mut client);
        assert!(!client.avatar_fetched(number, 200, body, T));
        assert_eq!(missed(&drain(&mut client)), [BlobRef { len, ..name }]);
        client.want_avatar(name, T);
        let (number, slot, _) = fetch(&mut client);
        assert_eq!(slot, N0);
        assert!(client.avatar_fetched(number, 200, &bytes, T));
    }
}

#[test]
fn a_place_that_is_down_holds_up_one_file_and_not_the_next() {
    let mut client = signed_in(&[N0, N1]);
    // Two files with the same first node.
    let mut files = (0..=255).map(|n| file(n, 100).1).filter(|name| two(&[N0, N1], *name)[0] == N0);
    let (one, other, last) = (files.next().unwrap(), files.next().unwrap(), files.next().unwrap());
    client.want_avatar(one, T);
    let (number, slot, _) = fetch(&mut client);
    assert_eq!(slot, N0);
    client.avatar_fetched(number, 0, b"", T);
    assert_eq!(fetch(&mut client).1, N1);
    client.want_avatar(other, T);
    assert_eq!(fetch(&mut client).1, N1, "the first rests");
    // It is tried again after that, and rests twice as long if it still says nothing.
    let now = T + AVATAR_REST_MS;
    client.want_avatar(last, now);
    let asked = fetches(&drain(&mut client));
    let (number, slot, ..) = asked.iter().find(|(.., file)| *file == last).unwrap();
    assert_eq!(*slot, N0);
    client.avatar_fetched(*number, 503, b"", now);
    drain(&mut client);
    client.forget_avatar(&last.hash, now);
    client.want_avatar(last, now + 2 * AVATAR_REST_MS - 1);
    assert!(!fetches(&drain(&mut client)).iter().any(|(_, slot, ..)| *slot == N0));
    // One that welcomes the client is up.
    client.node_disconnected(N0, now);
    sign_in(&mut client, N0, now);
    told(&mut client, N0, true, None, now);
    client.forget_avatar(&last.hash, now);
    drain(&mut client);
    client.want_avatar(last, now);
    assert_eq!(fetch(&mut client).1, N0);
}

#[test]
fn a_cache_that_could_not_get_one_file_is_asked_for_the_next() {
    // What a cache answers, and whether that is about the one file only.
    let answers = [(500, true), (502, true), (503, true), (522, true), (0, false), (403, false), (429, false)];
    for (status, one_file) in answers {
        let mut client = signed_in(&[N0, N1]);
        let mut files = (0..=255).map(|n| file(n, 100)).filter(|(_, name)| two(&[N0, N1], *name)[0] == N0);
        let ((_, one), (bytes, other)) = (files.next().unwrap(), files.next().unwrap());
        told(&mut client, N0, true, Some("https://one.example"), T);
        client.want_avatar(one, T);
        let (number, slot, cache) = fetch(&mut client);
        assert_eq!((slot, cache), (N0, true));
        client.avatar_fetched(number, status, b"", T);
        // The node behind it is next, and says itself that it may send no more. That is about all it has.
        let (number, slot, cache) = fetch(&mut client);
        assert_eq!((slot, cache), (N0, false));
        client.avatar_fetched(number, 503, b"", T);
        assert_eq!(fetch(&mut client).1, N1);
        // The cache may have had the next file for long.
        client.want_avatar(other, T);
        let (number, slot, cache) = fetch(&mut client);
        assert_eq!((slot, cache), if one_file { (N0, true) } else { (N1, false) }, "{status}");
        assert!(client.avatar_fetched(number, 200, &bytes, T));
    }
}

#[test]
fn a_cache_that_lied_rests_whatever_else_it_answers() {
    let mut client = signed_in(&[N0, N1]);
    let mut files = (0..=255).map(|n| file(n, 100)).filter(|(_, name)| two(&[N0, N1], *name)[0] == N0);
    let ((mut bytes, one), (_, other), (_, last)) =
        (files.next().unwrap(), files.next().unwrap(), files.next().unwrap());
    told(&mut client, N0, true, Some("https://one.example"), T);
    client.want_avatar(one, T);
    client.want_avatar(other, T);
    let asked = fetches(&drain(&mut client));
    assert!(asked.iter().all(|(_, slot, cache, _)| *slot == N0 && cache.is_some()));
    let number = |name| asked.iter().find(|(.., file)| *file == name).unwrap().0;
    bytes[50] ^= 1;
    client.avatar_fetched(number(one), 200, &bytes, T);
    client.avatar_fetched(number(other), 502, b"", T);
    drain(&mut client);
    client.want_avatar(last, T);
    let (_, slot, cache) = fetch(&mut client);
    assert_eq!((slot, cache), (N0, false));
}

#[test]
fn a_node_without_files_is_not_asked_and_an_unknown_one_is() {
    let (bytes, name) = file(1, 100);
    let mut client = client(1);
    client.set_world(world_of(&[N0, N1]));
    let [first, second] = two(&[N0, N1], name);
    client.want_avatar(name, T);
    let (number, slot, cache) = fetch(&mut client);
    assert_eq!((slot, cache), (first, false), "nobody said anything yet");
    client.avatar_fetched(number, 404, b"", T);
    assert_eq!(fetch(&mut client).1, second);
    client.forget_avatar(&name.hash, T);

    sign_in(&mut client, first, T);
    told(&mut client, first, false, Some("https://one.example"), T);
    client.node_disconnected(first, T);
    drain(&mut client);
    client.want_avatar(name, T);
    let (number, slot, _) = fetch(&mut client);
    assert_eq!(slot, second, "the first said that it holds none, and that is good beyond the connection");
    assert!(client.avatar_fetched(number, 200, &bytes, T));

    // A session of a version without files says as much.
    client.offers.insert(id(second), AVATARS_VERSION - 1);
    sign_in(&mut client, second, T);
    drain(&mut client);
    client.want_avatar(name, T);
    let outputs = drain(&mut client);
    assert_eq!((fetches(&outputs), missed(&outputs)), (vec![], vec![name]), "there is nobody to ask");
    // When one of them comes back with files, the file is looked for at once.
    client.node_disconnected(second, T + 1);
    sign_in(&mut client, second, T + 1);
    told(&mut client, second, true, None, T + 1);
    assert_eq!(fetch(&mut client).1, second);
}

#[test]
fn an_address_that_is_no_caches_is_left_out() {
    let (_, name) = file(1, 100);
    for address in ["http://one.example", "https://me@one.example", "https://one.example/?a=", "https://one.example/"] {
        let mut client = signed_in(&[N0]);
        told(&mut client, N0, true, Some(address), T);
        client.want_avatar(name, T);
        assert!(!fetch(&mut client).2, "{address}");
    }
}

#[test]
fn so_many_files_are_fetched_at_once_and_one_that_takes_too_long_has_failed() {
    let mut client = signed_in(&[N0]);
    let names: Vec<BlobRef> = (0..AVATAR_FETCHES as u8 + 2).map(|n| file(n, 100).1).collect();
    for name in &names {
        client.want_avatar(*name, T);
        client.want_avatar(*name, T);
    }
    let asked = fetches(&drain(&mut client));
    assert_eq!(asked.iter().map(|(.., file)| *file).collect::<Vec<_>>(), names[..AVATAR_FETCHES]);
    // One that is not wanted any more makes room.
    client.forget_avatar(&names[0].hash, T);
    assert_eq!(fetches(&drain(&mut client)).len(), 1);
    assert!(!client.avatar_fetched(asked[0].0, 200, &file(0, 100).0, T), "nobody waits for it");
    // The rest say nothing, and the node with them: it rests.
    let late: Vec<_> = run(&mut client, T, T + AVATAR_FETCH_TIMEOUT_MS).into_iter().map(|(_, output)| output).collect();
    assert_eq!(fetches(&late), []);
    let later = run(&mut client, T + AVATAR_FETCH_TIMEOUT_MS, T + LATER);
    let again: Vec<u64> = later
        .iter()
        .filter(|(_, output)| !fetches(std::slice::from_ref(output)).is_empty())
        .map(|(at, _)| *at)
        .collect();
    assert!(again.first().is_some_and(|at| *at >= T + AVATAR_FETCH_TIMEOUT_MS + AVATAR_REST_MS), "{again:?}");
}

#[test]
fn a_changed_list_sends_whoever_waits_to_the_new_nodes_at_once() {
    let name = (0..=255).map(|n| file(n, 100).1).find(|name| two(&[N0, N1, N2], *name)[0] == N2).unwrap();
    let mut client = signed_in(&[N0, N1]);
    client.want_avatar(name, T);
    for _ in 0..2 {
        let (number, ..) = fetch(&mut client);
        client.avatar_fetched(number, 404, b"", T);
    }
    assert_eq!(fetches(&drain(&mut client)), []);
    client.set_world(world_of(&[N0, N1, N2]));
    assert_eq!(client.next_deadline_ms(), Some(0));
    client.tick(T + 1);
    assert_eq!(fetch(&mut client).1, N2);
}

#[test]
fn a_clock_that_is_set_back_puts_nothing_off() {
    let mut client = signed_in(&[N0]);
    let (_, name) = file(1, 100);
    client.want_avatar(name, T);
    let (number, ..) = fetch(&mut client);
    client.avatar_fetched(number, 404, b"", T);
    client.set_avatar(Some(file(2, 100).0), T);
    drain(&mut client);
    let back = T - 3_600_000;
    client.tick(back);
    client.tick(back + AVATAR_RETRY_MS);
    assert_eq!(fetches(&drain(&mut client)).len(), 1);
    client.tick(back + AVATAR_ANSWER_MS);
    assert_eq!(offers(&drain(&mut client)), [(N0, Some(file(2, 100).1))]);
}

#[test]
fn a_node_of_an_older_version_that_speaks_of_files_breaks_the_protocol() {
    for message in [
        NodeToClient::Avatars(NodeAvatars { holds: true, address: None }),
        NodeToClient::AvatarAnswer { hash: [1; 32], answer: AvatarAnswer::Send },
    ] {
        let mut client = client(1);
        client.offers.insert(id(N0), AVATARS_VERSION - 1);
        sign_in(&mut client, N0, T);
        drain(&mut client);
        client.node_received(N0, message, T);
        assert!(drain(&mut client).contains(&ClientOutput::DisconnectNode { node: N0 }));
    }
}
