//! What peers speak with each other, what they are told of that, and signs of life.

use super::*;

/// What a peer that has nothing to say of itself speaks.
const ONE: Versions = Versions { newest: 1, oldest: 1 };
const TWO: Versions = Versions { newest: 2, oldest: 2 };
const BOTH: Versions = Versions { newest: 2, oldest: 1 };

/// Signs a device in and says that it speaks `versions` with its peers.
fn sign_in_speaking(node: &mut Node, device: &DeviceIdentity, versions: Versions, conn: u64, now: u64) {
    sign_in(node, device, conn, now);
    speak(node, conn, versions, now);
    assert_eq!(drain(node), []);
}

fn speak(node: &mut Node, conn: u64, versions: Versions, now: u64) {
    let message = ClientToNode::Speaks { version: versions.newest, oldest: versions.oldest };
    node.received(ConnId(conn), message, now);
}

/// A `Versions` message as it should reach `conn`.
fn versions(conn: u64, peers: &[(&DeviceIdentity, u16)]) -> NodeOutput {
    let mut peers: Vec<PeerVersion> =
        peers.iter().map(|&(device, version)| PeerVersion { peer: key(device), version }).collect();
    peers.sort_by_key(|other| other.peer);
    send(conn, NodeToClient::Versions { peers })
}

fn sorted(mut updates: Vec<PeerUpdate>) -> Vec<PeerUpdate> {
    updates.sort_by_key(|update| update.peer);
    updates
}

// ---------------------------------------------------------------------------------------------
// What peers speak
// ---------------------------------------------------------------------------------------------

#[test]
fn every_version_a_node_speaks_is_welcomed_side_by_side() {
    let mut node = node();
    for (conn, version) in (1..).zip(NODE_VERSION_OLDEST..=NODE_VERSION) {
        let device = device(conn as u8);
        let nonce = connect(&mut node, conn, T0);
        node.received(ConnId(conn), auth_at(version, &device, node_id(), nonce), T0);
        assert_eq!(drain(&mut node), welcome_at(version, conn), "version {version}");
    }
    assert_eq!(node.stats().sessions, usize::from(NODE_VERSION - NODE_VERSION_OLDEST) + 1);
}

#[test]
fn a_peer_says_once_and_first_what_it_speaks_and_anything_else_is_a_protocol_error() {
    let refused = |what: &str, first: &[ClientToNode], versions: Versions| {
        let mut node = node();
        let nonce = connect(&mut node, 1, T0);
        node.received(ConnId(1), auth(&device(1), node_id(), nonce), T0);
        for message in first {
            node.received(ConnId(1), message.clone(), T0);
        }
        drain(&mut node);
        assert_eq!(node.stats().sessions, 1, "{what}");
        speak(&mut node, 1, versions, T0);
        assert_eq!(drain(&mut node), [bye(1, ByeReason::ProtocolError), close(1)], "{what}");
        assert_eq!(node.stats().sessions, 0, "{what}");
    };
    let said = ClientToNode::Speaks { version: 2, oldest: 1 };
    refused("a second one", &[said], BOTH);
    refused("one after another message", &[ClientToNode::Release], BOTH);
    refused("an oldest above the newest", &[], Versions { newest: 1, oldest: 2 });

    // The numbers themselves are the peers' business.
    let mut node = node();
    sign_in_speaking(&mut node, &device(1), Versions { newest: u16::MAX, oldest: 0 }, 1, T0);
    assert_eq!(node.stats().sessions, 1);
}

#[test]
fn peers_are_told_the_versions_of_those_that_do_not_speak_their_own_right_before_they_are_introduced() {
    let mut node = node();
    let (old, untold, newer, same) = (device(1), device(2), device(3), device(4));
    sign_in(&mut node, &old, 1, T0);
    // A peer that begins with anything but `Speaks` is taken to speak version 1.
    sign_in(&mut node, &untold, 2, T0);
    sign_in_speaking(&mut node, &newer, BOTH, 3, T0);
    sign_in_speaking(&mut node, &same, BOTH, 4, T0);
    for conn in 1..=4 {
        announce(&mut node, conn, [conn as f32, 0.0, 0.0], T0);
    }
    node.tick(T0 + 250);

    let but = |me: &DeviceIdentity| {
        let others = [&old, &untold, &newer, &same].into_iter().filter(|other| key(other) != key(me));
        sorted(others.map(|other| update(other, true, true)).collect())
    };
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            versions(1, &[(&newer, 2), (&same, 2)]),
            peers(1, but(&old), vec![]),
            versions(2, &[(&newer, 2), (&same, 2)]),
            peers(2, but(&untold), vec![]),
            versions(3, &[(&old, 1), (&untold, 1)]),
            peers(3, but(&newer), vec![]),
            versions(4, &[(&old, 1), (&untold, 1)]),
            peers(4, but(&same), vec![]),
        ]
    );
}

#[test]
fn a_version_is_told_with_the_introduction_alone_and_again_after_the_peer_has_signed_in_again() {
    // One place each, so that a third peer changes a flag between the first two.
    let interest = InterestConfig { max_selected: 1, ..interest_config() };
    let mut node = Node::new(NodeConfig { interest, ..config() }, [7; 32]);
    let (one, other, third) = (device(1), device(2), device(3));
    sign_in_speaking(&mut node, &one, BOTH, 1, T0);
    sign_in_speaking(&mut node, &other, ONE, 2, T0);
    announce(&mut node, 1, [0.0; 3], T0);
    announce(&mut node, 2, [10.0, 0.0, 0.0], T0);
    node.tick(T0 + 250);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            versions(1, &[(&other, 1)]),
            peers(1, vec![update(&other, true, true)], vec![]),
            versions(2, &[(&one, 2)]),
            peers(2, vec![update(&one, true, true)], vec![]),
        ]
    );

    // The first now prefers the third, which speaks what it speaks itself: one flag of the other
    // changes, and nothing is said of versions.
    sign_in_speaking(&mut node, &third, BOTH, 3, T0 + 300);
    announce(&mut node, 3, [-1.0, 0.0, 0.0], T0 + 300);
    node.tick(T0 + 550);
    let to_first: Vec<NodeOutput> = by_conn(drain(&mut node)).into_iter().take(1).collect();
    let changed = sorted(vec![update(&other, false, true), update(&third, true, true)]);
    assert_eq!(to_first, [peers(1, changed, vec![])]);

    // The other is back in another session, and speaks something else: it is gone, its version is told, and
    // it is introduced, in that order.
    node.disconnected(ConnId(2), T0 + 600);
    sign_in_speaking(&mut node, &other, Versions { newest: 3, oldest: 1 }, 4, T0 + 600);
    announce(&mut node, 4, [10.0, 0.0, 0.0], T0 + 600);
    node.tick(T0 + 850);
    let to_first: Vec<NodeOutput> = by_conn(drain(&mut node)).into_iter().take(3).collect();
    assert_eq!(
        to_first,
        [
            peers(1, vec![], vec![key(&other)]),
            versions(1, &[(&other, 3)]),
            peers(1, vec![update(&other, false, true)], vec![]),
        ]
    );
}

#[test]
fn peers_that_speak_no_common_version_are_not_introduced_and_take_no_place() {
    let interest = InterestConfig { max_selected: 1, ..interest_config() };
    let mut node = Node::new(NodeConfig { interest, ..config() }, [7; 32]);
    let (old, new, far) = (device(1), device(2), device(3));
    sign_in(&mut node, &old, 1, T0);
    sign_in_speaking(&mut node, &new, TWO, 2, T0);
    announce(&mut node, 1, [0.0; 3], T0);
    announce(&mut node, 2, [1.0, 0.0, 0.0], T0);
    node.tick(T0 + 250);
    assert_eq!(drain(&mut node), []);

    // They pass no signalling either.
    send_signal(&mut node, 1, &new, &signal(&old, &new, 1, b"offer".to_vec()), T0 + 260);
    assert_eq!(drain(&mut node), []);

    // The nearer peer is in the way of nobody, though each has one place.
    sign_in(&mut node, &far, 3, T0 + 300);
    announce(&mut node, 3, [40.0, 0.0, 0.0], T0 + 300);
    node.tick(T0 + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [peers(1, vec![update(&far, true, true)], vec![]), peers(3, vec![update(&old, true, true)], vec![])]
    );
}

// ---------------------------------------------------------------------------------------------
// Visits
// ---------------------------------------------------------------------------------------------

#[test]
fn a_block_of_an_incompatible_host_is_shown_but_a_visit_is_refused() {
    let mut node = node();
    let (host, old, untold, newer) = (device(1), device(2), device(3), device(4));
    sign_in_speaking(&mut node, &host, TWO, 1, T0);
    sign_in(&mut node, &old, 2, T0);
    sign_in(&mut node, &untold, 3, T0);
    sign_in_speaking(&mut node, &newer, Versions { newest: 4, oldest: 3 }, 4, T0);
    for conn in 2..=4 {
        announce(&mut node, conn, [20.0, 0.0, 20.0], T0);
    }
    // The block takes nobody at all, and that they are incompatible is said first.
    let b = bounds([12, 12], [10, 10]);
    node.received(ConnId(1), ClientToNode::Claim { bounds: b, max_visitors: 0 }, T0);
    node.tick(T0 + 250);
    let listed = Block { max_visitors: 0, ..block(&host, b) };
    let told = drain(&mut node);
    for conn in 2..=4 {
        assert!(told.contains(&blocks(conn, vec![listed], vec![])), "{conn}: {told:?}");
    }

    for (conn, reason) in
        [(2, VisitRefusal::Incompatible), (3, VisitRefusal::Incompatible), (4, VisitRefusal::Incompatible)]
    {
        visit(&mut node, conn, &host, T0 + 300);
        assert_eq!(drain(&mut node), [visit_refused(conn, &host, reason)]);
    }
    assert_eq!(node.stats().visits, 0);
    node.tick(T0 + 1_000);
    assert_eq!(drain(&mut node), [], "and nobody is introduced to the host");

    // Rule 1 comes before: a host of no block is answered so, whatever it speaks.
    visit(&mut node, 4, &old, T0 + 1_100);
    assert_eq!(drain(&mut node), [visit_refused(4, &old, VisitRefusal::NoBlock)]);
}

#[test]
fn a_visitor_and_a_host_of_different_versions_are_told_so_when_the_visit_introduces_them() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    sign_in(&mut node, &host, 1, T0);
    sign_in_speaking(&mut node, &visitor, BOTH, 2, T0);
    announce(&mut node, 2, [100.0, 0.0, 10.0], T0);
    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, T0);
    node.tick(T0 + 250);
    drain(&mut node);
    visit(&mut node, 2, &host, T0 + 300);
    assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &visitor)]);
    node.tick(T0 + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            versions(1, &[(&visitor, 2)]),
            peers(1, vec![update(&visitor, false, false)], vec![]),
            versions(2, &[(&host, 1)]),
            peers(2, vec![update(&host, false, false)], vec![]),
        ]
    );
}

// ---------------------------------------------------------------------------------------------
// Message packing
// ---------------------------------------------------------------------------------------------

#[test]
fn everything_gone_comes_first_and_each_message_of_updates_follows_the_versions_of_its_peers() {
    let of = |n: u32| PeerVersion { peer: fake_key(n), version: u16::MAX };
    // One peer in each two has a version of its own, but none of those in the last message does.
    let last = 2 * MAX_PEERS_ENTRIES as u32;
    let updates: Vec<PeerUpdate> = (0..last + 10).map(fake_update).collect();
    let told: Vec<PeerVersion> = (0..last).step_by(2).map(of).collect();
    let gone: Vec<PeerKey> = (5_000..5_010).map(fake_key).collect();
    let messages = peers_messages(updates.clone(), gone.clone(), told.clone());
    assert!(messages.iter().all(|message| message.encode().len() <= MAX_NODE_MESSAGE_LEN));

    let (first, rest) = messages.split_first().unwrap();
    assert_eq!(*first, NodeToClient::Peers { updates: vec![], gone });
    let half = MAX_PEERS_ENTRIES;
    let chunk = |from: usize, to: usize| NodeToClient::Peers { updates: updates[from..to].to_vec(), gone: vec![] };
    let versions = |from: usize, to: usize| NodeToClient::Versions { peers: told[from..to].to_vec() };
    assert_eq!(
        rest,
        [
            versions(0, half / 2),
            chunk(0, half),
            versions(half / 2, half),
            chunk(half, 2 * half),
            chunk(2 * half, 2 * half + 10),
        ]
    );

    // Every peer of a full message named.
    let all: Vec<PeerVersion> = (0..MAX_PEERS_ENTRIES as u32).map(of).collect();
    let messages = peers_messages(updates[..MAX_PEERS_ENTRIES].to_vec(), vec![], all.clone());
    assert_eq!(messages[0], NodeToClient::Versions { peers: all });
    assert!(messages[0].encode().len() <= MAX_NODE_MESSAGE_LEN);
}

// ---------------------------------------------------------------------------------------------
// Signs of life
// ---------------------------------------------------------------------------------------------

/// A node that sends signs of life as often as it does by default.
fn living_node() -> Node {
    Node::new(NodeConfig { alive_interval_ms: NODE_ALIVE_MS, ..config() }, [7; 32])
}

const ALIVE: u64 = NODE_ALIVE_MS as u64;

/// Ticks the node at each of its deadlines up to `until`. Returns when it sent what, and how many times it
/// was woken.
fn run(node: &mut Node, until: u64) -> (Vec<(u64, NodeOutput)>, usize) {
    let (mut sent, mut wakes) = (Vec::new(), 0);
    while let Some(at) = node.next_deadline_ms().filter(|at| *at <= until) {
        node.tick(at);
        wakes += 1;
        sent.extend(drain(node).into_iter().map(|output| (at, output)));
        assert!(node.next_deadline_ms() > Some(at), "a tick at a deadline leaves nothing due");
    }
    (sent, wakes)
}

#[test]
fn a_session_hears_a_sign_of_life_whenever_the_node_has_said_nothing_for_five_seconds() {
    let mut node = living_node();
    sign_in(&mut node, &device(1), 1, T0);
    let mut heard = Vec::new();
    // It stands where it is and says so every two seconds.
    for at in (T0..T0 + 17_000).step_by(2_000) {
        announce(&mut node, 1, [0.0; 3], at);
        heard.extend(run(&mut node, at + 1_999).0);
    }
    let alive = |n: u64| (T0 + n * ALIVE, send(1, NodeToClient::Alive));
    assert_eq!(heard, [alive(1), alive(2), alive(3)]);
}

#[test]
fn any_message_puts_the_next_sign_of_life_off_and_costs_no_more_than_one_look_for_it() {
    let mut node = living_node();
    let (one, two) = (device(1), device(2));
    let t = introduce(&mut node, &one, &two);
    // A signal every 100 ms for 4 s, all to the first.
    for n in 0..40 {
        send_signal(&mut node, 2, &one, &signal(&two, &one, n, b"candidate".to_vec()), t + n * 100);
    }
    let last = t + 3_900;
    assert_eq!(drain(&mut node).len(), 40);
    assert_eq!(node.alives.len(), 2, "one entry for each session, however much it is sent");
    assert_eq!(node.next_deadline_ms(), Some(T0 + ALIVE), "what was sent moved no deadline");

    let (heard, wakes) = run(&mut node, last + ALIVE);
    assert_eq!(heard, [(t + ALIVE, send(2, NodeToClient::Alive)), (last + ALIVE, send(1, NodeToClient::Alive))]);
    // One look at both when their first entries came due, and one at each when it had been quiet for long
    // enough.
    assert_eq!(wakes, 3);
}

#[test]
fn a_relayed_frame_is_a_sign_of_life_at_the_moment_it_is_handed_over() {
    let mut node = living_node();
    let (one, two) = (device(1), device(2));
    let t = introduce(&mut node, &one, &two);
    relay::allow(&mut node, &one, &two);
    relay::put(&mut node, 1, key(&two), mv_proto::RelayClass::Control, 0);
    // The second's writer is busy for a while, so the frame waits.
    assert_eq!(node.poll_output_when(|_| false), None);
    let handed_over = t + 1_000;
    node.tick(handed_over);
    assert!(matches!(
        &drain(&mut node)[..],
        [NodeOutput::Send { conn: ConnId(2), message: NodeToClient::Relay { .. } }]
    ));
    let (heard, _) = run(&mut node, handed_over + ALIVE);
    assert_eq!(heard, [(t + ALIVE, send(1, NodeToClient::Alive)), (handed_over + ALIVE, send(2, NodeToClient::Alive))]);
}

#[test]
fn a_session_that_is_over_is_owed_no_sign_of_life() {
    let mut node = living_node();
    sign_in(&mut node, &device(1), 1, T0);
    node.disconnected(ConnId(1), T0 + 100);
    assert_eq!((node.alives.len(), node.next_deadline_ms()), (0, None));

    // Signed in again: the sign is owed to the new connection, five seconds after that was welcomed.
    sign_in(&mut node, &device(1), 2, T0 + 200);
    assert_eq!(run(&mut node, T0 + 200 + ALIVE).0, [(T0 + 200 + ALIVE, send(2, NodeToClient::Alive))]);
}

#[test]
fn only_granted_visitors_can_signal_a_standalone_host_and_neither_side_can_relay() {
    let mut node = node();
    let (host, visitor, old) = (device(1), device(2), device(3));
    sign_in(&mut node, &host, 1, T0);
    node.received(ConnId(1), ClientToNode::DirectHost { version: 1, oldest: 1 }, T0);
    sign_in(&mut node, &visitor, 2, T0);
    let nonce = connect(&mut node, 3, T0);
    node.received(ConnId(3), auth_at(2, &old, node_id(), nonce), T0);
    drain(&mut node);
    claim(&mut node, 1, bounds([12, 12], [10, 10]), T0);
    for conn in [1, 2] {
        announce(&mut node, conn, [16., 0., 16.], T0);
    }
    node.tick(T0 + 250);
    assert!(
        !drain(&mut node).iter().any(|out| matches!(out, NodeOutput::Send { message: NodeToClient::Peers { .. }, .. }))
    );
    visit(&mut node, 2, &host, T0 + 250);
    assert_eq!(
        drain(&mut node),
        [send(2, NodeToClient::VisitingDirect { host: key(&host) }), visitor_joined(1, &visitor)]
    );
    announce(&mut node, 3, [16., 0., 16.], T0 + 250);
    node.tick(T0 + 500);
    drain(&mut node);
    visit(&mut node, 3, &host, T0 + 500);
    assert_eq!(drain(&mut node), [visit_refused(3, &host, VisitRefusal::Incompatible)]);
    for (conn, other, from, to) in [(1, 2, &host, &visitor), (2, 1, &visitor, &host)] {
        let offer = signal(from, to, T0, b"offer".to_vec());
        send_signal(&mut node, conn, to, &offer, T0 + 500);
        assert_eq!(drain(&mut node), [send(other, NodeToClient::Signal { from: key(from), signal: offer })]);
        let relay = signal(from, to, T0 + 1, [mv_proto::RELAY_PREFIX, &[1, 1], &[0; 32]].concat());
        send_signal(&mut node, conn, to, &relay, T0 + 500);
        assert_eq!(drain(&mut node), []);
    }
}

#[test]
fn direct_host_requires_version_three_and_must_be_first() {
    for version in [2, 3] {
        let mut node = node();
        let nonce = connect(&mut node, 1, T0);
        node.received(ConnId(1), auth_at(version, &device(1), node_id(), nonce), T0);
        drain(&mut node);
        if version == 3 {
            speak(&mut node, 1, ONE, T0);
        }
        node.received(ConnId(1), ClientToNode::DirectHost { version: 1, oldest: 1 }, T0);
        assert_eq!(drain(&mut node), [bye(1, ByeReason::ProtocolError), close(1)]);
    }
}

#[test]
fn presence_only_for_pages_and_only_until_the_session_ends() {
    let mut node = node();
    node.watch_presence();
    let person = device(1);
    sign_in(&mut node, &person, 1, T0);
    announce(&mut node, 1, [0.; 3], T0);
    assert_eq!(node.drain_presence().count(), 0);
    let enter = |len| ClientToNode::Presence { statement: vec![0; len] };
    node.received(ConnId(1), enter(mv_proto::MAX_ABOUT_LEN), T0);
    let change = node.drain_presence().next().unwrap();
    assert!(change.identity == person.id());
    assert_eq!(change.statement.unwrap().len(), mv_proto::MAX_ABOUT_LEN);
    node.received(ConnId(1), enter(mv_proto::MAX_ABOUT_LEN + 1), T0);
    assert_eq!(node.stats().sessions, 0);
    assert!(node.drain_presence().next().unwrap().statement.is_none());
    drain(&mut node);
    let nonce = connect(&mut node, 2, T0);
    node.received(ConnId(2), auth_at(3, &person, node_id(), nonce), T0);
    assert_eq!(node.stats().sessions, 1);
    node.received(ConnId(2), enter(0), T0);
    assert_eq!(node.stats().sessions, 0);
    assert_eq!(node.drain_presence().count(), 0);
}
