//! Tests that drive [`Client`] directly with hand-built messages and a simulated clock.

use mv_interest::{POSE_INTERVAL_SLOWEST_MS, pose_interval_ms};
use mv_proto::mv_identity::{Bytes32, DeviceKey, RootKey};
use mv_proto::{Message, Transform};

use super::*;

/// The time the tests start at: a plausible Unix time in milliseconds.
const T: u64 = 1_700_000_000_000;
/// A certificate expiry that never comes.
const NEVER: u64 = u64::MAX;
/// The session rules the test nodes hand out. The heartbeat is four fifths of the maximum: 800.
const PARAMS: SessionParams =
    SessionParams { announce_min_interval_ms: 100, announce_max_interval_ms: 1000, session_ttl_ms: 3000 };
const HEARTBEAT: u64 = 800;

const N0: NodeSlot = NodeSlot(0);
const N1: NodeSlot = NodeSlot(1);

fn device_seed(n: u8) -> [u8; 32] {
    [n ^ 0x80; 32]
}

/// A real identity: root `n` and its device `n`.
fn device(n: u8) -> DeviceIdentity {
    RootKey::from_seed(&[n; 32]).device(&device_seed(n), NEVER)
}

fn client(n: u8) -> Client {
    Client::new(ClientConfig::default(), device(n))
}

/// Two identities other than `me`: one whose key is smaller than `me` (it initiates links to
/// `me`) and one whose key is larger (`me` initiates).
fn smaller_and_larger(me: &PeerKey) -> (DeviceIdentity, DeviceIdentity) {
    let pick = |smaller: bool| {
        (10..=255u8)
            .find(|n| {
                let key = DeviceKey::from_seed(&device_seed(*n)).public();
                key != *me && is_initiator(&key, me) == smaller
            })
            .map(device)
            .expect("some seed gives a key on each side")
    };
    (pick(true), pick(false))
}

fn pose_at(x: f32) -> Pose {
    Pose {
        position: [x, 0.0, 0.0],
        velocity: [0.25, 0.0, 0.0],
        head: Transform::at([x, 1.7, 0.0]),
        left_hand: None,
        right_hand: Some(Transform::at([x + 0.2, 1.2, 0.0])),
    }
}

fn drain(client: &mut Client) -> Vec<ClientOutput> {
    std::iter::from_fn(|| client.poll_output()).collect()
}

fn event(event: ClientEvent) -> ClientOutput {
    ClientOutput::Event(event)
}

fn challenge(slot: NodeSlot) -> (NodeId, Bytes32) {
    (NodeId(Bytes32([slot.0 as u8 + 1; 32])), Bytes32([0x5a; 32]))
}

/// Connects and signs in to a node, and throws away the outputs.
fn sign_in_with(client: &mut Client, slot: NodeSlot, params: SessionParams, now: u64) {
    let (node, nonce) = challenge(slot);
    client.node_connected(slot, challenge(slot).0, now);
    client.node_received(slot, NodeToClient::Challenge { node, nonce }, now);
    client.node_received(slot, NodeToClient::Welcome(params), now);
}

fn sign_in(client: &mut Client, slot: NodeSlot, now: u64) {
    sign_in_with(client, slot, PARAMS, now);
}

fn update(peer: &DeviceIdentity, receive: bool, send: bool) -> PeerUpdate {
    PeerUpdate { peer: peer.key.public(), identity: peer.id(), receive, send }
}

fn introduce(client: &mut Client, slot: NodeSlot, peer: &DeviceIdentity, receive: bool, send: bool, now: u64) {
    client.node_received(slot, NodeToClient::Peers { updates: vec![update(peer, receive, send)], gone: vec![] }, now);
}

fn gone(client: &mut Client, slot: NodeSlot, peer: &DeviceIdentity, now: u64) {
    client.node_received(slot, NodeToClient::Peers { updates: vec![], gone: vec![peer.key.public()] }, now);
}

fn hello(peer: &DeviceIdentity) -> PeerReliable {
    PeerReliable::Hello { cert: peer.cert.clone() }
}

/// Opens the link to an introduced peer and delivers its valid `Hello`.
fn join(client: &mut Client, peer: &DeviceIdentity, now: u64) {
    client.link_opened(peer.key.public(), now);
    client.link_reliable(peer.key.public(), hello(peer), now);
}

/// A client signed in to node 0 with one joined peer, and no outputs pending. The node asks for
/// a heartbeat so rarely that the client's next deadline is always about the peer.
fn client_with_joined_peer(send: bool) -> (Client, DeviceIdentity) {
    let rarely = SessionParams { announce_max_interval_ms: 3_600_000, session_ttl_ms: 7_200_000, ..PARAMS };
    let mut client = client(1);
    let peer = device(2);
    sign_in_with(&mut client, N0, rarely, T);
    introduce(&mut client, N0, &peer, true, send, T);
    join(&mut client, &peer, T);
    drain(&mut client);
    (client, peer)
}

fn signed(from: &DeviceIdentity, to: &PeerKey, counter: u64, payload: &[u8]) -> Signal {
    let signature = from.key.sign(DOMAIN_SIGNAL, &signal_message(&from.key.public(), to, counter, payload));
    Signal { counter, payload: payload.to_vec(), signature }
}

fn deliver_signal(client: &mut Client, slot: NodeSlot, from: &DeviceIdentity, signal: Signal, now: u64) {
    client.node_received(slot, NodeToClient::Signal { from: from.key.public(), signal }, now);
}

fn datagram(sequence: u16, x: f32) -> PeerDatagram {
    PeerDatagram::Pose { sequence, time_ms: T, interval_ms: 125, pose: pose_at(x) }
}

fn announces(outputs: &[ClientOutput]) -> Vec<(NodeSlot, Vec3)> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::SendNode { node, message: ClientToNode::Announce { position, .. } } => {
                Some((*node, *position))
            }
            _ => None,
        })
        .collect()
}

fn pose_sequences(outputs: &[ClientOutput]) -> Vec<u16> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::SendDatagram { message: PeerDatagram::Pose { sequence, .. }, .. } => Some(*sequence),
            _ => None,
        })
        .collect()
}

fn sent_signals(outputs: &[ClientOutput]) -> Vec<(NodeSlot, PeerKey, Signal)> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::SendNode { node, message: ClientToNode::Signal { to, signal } } => {
                Some((*node, *to, signal.clone()))
            }
            _ => None,
        })
        .collect()
}

/// Ticks every millisecond over `from..=to` and returns when each pose went out.
fn pose_times(client: &mut Client, from: u64, to: u64) -> Vec<u64> {
    let mut times = Vec::new();
    for now in from..=to {
        client.tick(now);
        let sent = pose_sequences(&drain(client)).len();
        assert!(sent <= 1, "more than one pose in a tick");
        if sent == 1 {
            times.push(now);
        }
    }
    times
}

fn gaps(times: &[u64]) -> Vec<u64> {
    times.windows(2).map(|pair| pair[1] - pair[0]).collect()
}

/// A distance that `mv-interest` puts in the tier with this interval whatever the pair's
/// previous interval was.
fn distance_in_tier(interval: u32) -> f32 {
    (1..2000)
        .map(|metres| metres as f32)
        .find(|d| {
            [None, Some(125), Some(250), Some(1000)].iter().all(|previous| pose_interval_ms(*d, *previous) == interval)
        })
        .expect("every tier has a distance clear of its boundaries")
}

// ---------------------------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------------------------

#[test]
fn a_challenge_naming_another_node_ends_the_connection_without_signing() {
    let mut client = client(1);
    let (_, nonce) = challenge(N0);
    client.node_connected(N0, challenge(N0).0, T);
    client.node_received(N0, NodeToClient::Challenge { node: challenge(NodeSlot(7)).0, nonce }, T);
    assert_eq!(
        drain(&mut client),
        vec![
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
            ClientOutput::DisconnectNode { node: N0 }
        ]
    );
}

#[test]
fn a_challenge_is_answered_with_auth_signed_for_that_node_and_nonce() {
    let mut client = client(1);
    let (node, nonce) = challenge(N0);
    client.node_connected(N0, challenge(N0).0, T);
    assert_eq!(drain(&mut client), vec![]);

    client.node_received(N0, NodeToClient::Challenge { node, nonce }, T);
    let outputs = drain(&mut client);
    let [ClientOutput::SendNode { node: N0, message: ClientToNode::Auth { version, cert, signature } }] = &outputs[..]
    else {
        panic!("expected one Auth, got {outputs:?}");
    };
    assert_eq!(*version, PROTOCOL_VERSION);
    assert_eq!(cert.device, client.key());
    assert_eq!(cert.verify(T), Ok(client.id()));
    assert_eq!(cert.device.verify(DOMAIN_NODE_AUTH, &auth_message(&node, &nonce), signature), Ok(()));
    assert_eq!(client.node_id(N0), Some(node));
    assert_eq!(client.session_params(N0), None);
}

#[test]
fn a_welcome_makes_the_node_ready_and_remembers_its_rules() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    let outputs = drain(&mut client);
    assert_eq!(outputs.last(), Some(&event(ClientEvent::NodeReady { node: N0 })));
    assert_eq!(outputs.len(), 2, "Auth then NodeReady, and no announce without a pose");
    assert_eq!(client.session_params(N0), Some(PARAMS));
}

#[test]
fn a_reject_loses_the_node_with_its_reason() {
    let mut client = client(1);
    let (node, nonce) = challenge(N0);
    client.node_connected(N0, challenge(N0).0, T);
    client.node_received(N0, NodeToClient::Challenge { node, nonce }, T);
    drain(&mut client);

    client.node_received(N0, NodeToClient::Reject(RejectReason::Full), T);
    let lost = NodeLostReason::Rejected(RejectReason::Full);
    assert_eq!(
        drain(&mut client),
        vec![event(ClientEvent::NodeLost { node: N0, reason: lost }), ClientOutput::DisconnectNode { node: N0 }]
    );
    assert_eq!(client.node_id(N0), None);
}

#[test]
fn a_bye_loses_the_node_with_its_reason_and_forgets_its_peers() {
    let (mut client, peer) = client_with_joined_peer(true);
    client.node_received(N0, NodeToClient::Bye(ByeReason::Replaced), T + 1);
    assert_eq!(
        drain(&mut client),
        vec![
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Bye(ByeReason::Replaced) }),
            ClientOutput::DisconnectNode { node: N0 },
            ClientOutput::CloseLink { peer: peer.key.public() },
            event(ClientEvent::PeerLeft { peer: peer.key.public() }),
        ]
    );
    assert_eq!(client.peers(), vec![]);
    assert_eq!(client.next_deadline_ms(), None);
}

#[test]
fn a_message_out_of_order_is_a_protocol_error() {
    let (node, nonce) = challenge(N0);
    let lost = vec![
        event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
        ClientOutput::DisconnectNode { node: N0 },
    ];

    // Welcome before the challenge.
    let mut early_welcome = client(1);
    early_welcome.node_connected(N0, challenge(N0).0, T);
    early_welcome.node_received(N0, NodeToClient::Welcome(PARAMS), T);
    assert_eq!(drain(&mut early_welcome), lost);

    // Peers before the welcome.
    let mut early_peers = client(1);
    early_peers.node_connected(N0, challenge(N0).0, T);
    early_peers.node_received(N0, NodeToClient::Challenge { node, nonce }, T);
    drain(&mut early_peers);
    early_peers.node_received(N0, NodeToClient::Peers { updates: vec![], gone: vec![] }, T);
    assert_eq!(drain(&mut early_peers), lost);

    // A second challenge, and a second welcome.
    for again in [NodeToClient::Challenge { node, nonce }, NodeToClient::Welcome(PARAMS)] {
        let mut repeated = client(1);
        sign_in(&mut repeated, N0, T);
        drain(&mut repeated);
        repeated.node_received(N0, again, T);
        assert_eq!(drain(&mut repeated), lost);
    }
}

#[test]
fn an_undecodable_node_message_is_a_protocol_error() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    client.node_protocol_error(N0, T);
    assert_eq!(
        drain(&mut client),
        vec![
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
            ClientOutput::DisconnectNode { node: N0 },
        ]
    );
}

#[test]
fn a_disconnect_loses_the_node_without_asking_to_drop_it() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    client.node_disconnected(N0, T);
    assert_eq!(
        drain(&mut client),
        vec![event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected })]
    );
    // Reported once: the slot is free again.
    client.node_disconnected(N0, T);
    client.node_protocol_error(N0, T);
    assert_eq!(drain(&mut client), vec![]);
}

#[test]
fn a_lost_slot_can_be_connected_again() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.node_received(N0, NodeToClient::Bye(ByeReason::ShuttingDown), T);
    drain(&mut client);

    sign_in(&mut client, N0, T + 5000);
    let outputs = drain(&mut client);
    assert!(matches!(outputs[0], ClientOutput::SendNode { node: N0, message: ClientToNode::Auth { .. } }));
    assert_eq!(outputs[1], event(ClientEvent::NodeReady { node: N0 }));
}

#[test]
fn connecting_a_slot_that_is_signed_in_ends_the_old_connection_first() {
    let (mut client, peer) = client_with_joined_peer(true);
    client.node_connected(N0, challenge(N0).0, T + 1);
    assert_eq!(
        drain(&mut client),
        vec![
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected }),
            ClientOutput::CloseLink { peer: peer.key.public() },
            event(ClientEvent::PeerLeft { peer: peer.key.public() }),
        ]
    );
    // And the new connection signs in from the start.
    let (node, nonce) = challenge(N0);
    client.node_received(N0, NodeToClient::Challenge { node, nonce }, T + 1);
    assert!(matches!(drain(&mut client)[..], [ClientOutput::SendNode { message: ClientToNode::Auth { .. }, .. }]));
}

#[test]
fn events_for_unknown_slots_and_peers_are_ignored() {
    let mut client = client(1);
    let stranger = device(2);
    let key = stranger.key.public();
    let (node, nonce) = challenge(N0);

    client.node_received(N0, NodeToClient::Challenge { node, nonce }, T);
    client.node_received(N0, NodeToClient::Welcome(PARAMS), T);
    client.node_received(N0, NodeToClient::Bye(ByeReason::Expired), T);
    client.node_protocol_error(N0, T);
    client.node_disconnected(N0, T);
    client.link_signal(key, b"offer".to_vec(), T);
    client.link_opened(key, T);
    client.link_reliable(key, hello(&stranger), T);
    client.link_datagram(key, datagram(0, 1.0), T);
    client.link_protocol_error(key, T);
    client.link_closed(key, T);
    client.tick(T);
    client.leave(T);

    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.peers(), vec![]);
    assert_eq!(client.next_deadline_ms(), None);
}

// ---------------------------------------------------------------------------------------------
// Announcing
// ---------------------------------------------------------------------------------------------

#[test]
fn nothing_is_announced_until_the_first_pose() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), None);
    client.tick(T + 10_000);
    assert_eq!(drain(&mut client), vec![]);

    client.set_pose(pose_at(3.0), T + 10_001);
    let message = ClientToNode::Announce { position: [3.0, 0.0, 0.0], velocity: [0.25, 0.0, 0.0] };
    assert_eq!(drain(&mut client), vec![ClientOutput::SendNode { node: N0, message }]);
}

#[test]
fn a_welcome_is_followed_by_an_announce_at_once_if_a_pose_is_set() {
    let mut client = client(1);
    client.set_pose(pose_at(3.0), T);
    assert_eq!(drain(&mut client), vec![]);

    sign_in(&mut client, N0, T + 1);
    let outputs = drain(&mut client);
    assert_eq!(outputs[1], event(ClientEvent::NodeReady { node: N0 }));
    assert_eq!(announces(&outputs[2..]), vec![(N0, [3.0, 0.0, 0.0])]);
}

#[test]
fn a_moving_avatar_announces_no_faster_than_the_minimum_interval() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);

    // Moved a metre, but the last announce was 50 ms ago.
    client.set_pose(pose_at(1.0), T + 50);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.next_deadline_ms(), Some(T + 100));

    client.set_pose(pose_at(2.0), T + 99);
    client.tick(T + 99);
    assert_eq!(drain(&mut client), vec![]);

    // The announce at the minimum interval carries the latest position.
    client.tick(T + 100);
    assert_eq!(announces(&drain(&mut client)), vec![(N0, [2.0, 0.0, 0.0])]);

    // A pose that arrives after the minimum interval has passed is announced as it arrives.
    client.set_pose(pose_at(3.0), T + 250);
    assert_eq!(announces(&drain(&mut client)), vec![(N0, [3.0, 0.0, 0.0])]);
}

#[test]
fn a_move_within_epsilon_does_not_announce_before_the_heartbeat() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);

    client.set_pose(pose_at(0.03), T + 200);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.next_deadline_ms(), Some(T + HEARTBEAT));

    // Epsilon is measured from the position last announced, so small steps add up.
    client.set_pose(pose_at(0.06), T + 300);
    assert_eq!(announces(&drain(&mut client)), vec![(N0, [0.06, 0.0, 0.0])]);
}

#[test]
fn a_still_avatar_announces_at_the_heartbeat_ahead_of_the_maximum_interval() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);

    let mut sent_at = Vec::new();
    for now in T + 1..=T + 4000 {
        client.tick(now);
        if !announces(&drain(&mut client)).is_empty() {
            sent_at.push(now - T);
        }
    }
    assert_eq!(sent_at, vec![800, 1600, 2400, 3200, 4000]);
    assert!(HEARTBEAT < u64::from(PARAMS.announce_max_interval_ms));
}

#[test]
fn a_late_tick_sends_one_announce_and_counts_the_heartbeat_from_it() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);

    client.tick(T + 5000);
    assert_eq!(announces(&drain(&mut client)).len(), 1);
    assert_eq!(client.next_deadline_ms(), Some(T + 5000 + HEARTBEAT));
}

#[test]
fn each_node_is_announced_to_on_its_own_schedule() {
    let slow = SessionParams { announce_min_interval_ms: 500, announce_max_interval_ms: 5000, session_ttl_ms: 15_000 };
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    sign_in_with(&mut client, N1, slow, T);
    client.set_pose(pose_at(0.0), T);
    assert_eq!(announces(&drain(&mut client)), vec![(N0, [0.0; 3]), (N1, [0.0; 3])]);

    // Moving: node 0 hears at its 100 ms minimum, node 1 at its 500 ms minimum.
    client.set_pose(pose_at(1.0), T + 10);
    client.tick(T + 100);
    assert_eq!(announces(&drain(&mut client)), vec![(N0, [1.0, 0.0, 0.0])]);
    assert_eq!(client.next_deadline_ms(), Some(T + 500));
    client.tick(T + 500);
    assert_eq!(announces(&drain(&mut client)), vec![(N1, [1.0, 0.0, 0.0])]);

    // Still: node 0 hears at 800 ms after its last, node 1 at 4000 ms after its last.
    assert_eq!(client.next_deadline_ms(), Some(T + 100 + 800));
    client.tick(T + 900);
    assert_eq!(announces(&drain(&mut client)), vec![(N0, [1.0, 0.0, 0.0])]);
    client.tick(T + 1700);
    drain(&mut client);
    client.tick(T + 2500);
    drain(&mut client);
    client.tick(T + 3300);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + 4100));
    client.tick(T + 4100);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + 4500));
    client.tick(T + 4500);
    assert_eq!(announces(&drain(&mut client)), vec![(N1, [1.0, 0.0, 0.0])]);
}

#[test]
fn session_rules_that_make_no_sense_cannot_cause_a_busy_loop() {
    let zero = SessionParams { announce_min_interval_ms: 0, announce_max_interval_ms: 0, session_ttl_ms: 0 };
    let mut client = client(1);
    sign_in_with(&mut client, N0, zero, T);
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + 1));
    client.tick(T);
    assert_eq!(drain(&mut client), vec![]);
}

// ---------------------------------------------------------------------------------------------
// Introductions and links
// ---------------------------------------------------------------------------------------------

#[test]
fn an_introduction_opens_a_link_and_the_smaller_key_initiates_on_both_sides() {
    let (a, b) = (device(1), device(2));
    let (mut alice, mut bob) = (client(1), client(2));
    sign_in(&mut alice, N0, T);
    sign_in(&mut bob, N0, T);
    drain(&mut alice);
    drain(&mut bob);

    introduce(&mut alice, N0, &b, true, true, T);
    introduce(&mut bob, N0, &a, true, true, T);
    let alice_initiates = a.key.public().0.0 < b.key.public().0.0;
    assert_eq!(drain(&mut alice), vec![ClientOutput::OpenLink { peer: b.key.public(), initiator: alice_initiates }]);
    assert_eq!(drain(&mut bob), vec![ClientOutput::OpenLink { peer: a.key.public(), initiator: !alice_initiates }]);

    assert_eq!(
        alice.peers(),
        vec![PeerView { peer: b.key.public(), identity: None, joined: false, receive: true, send: true, pose: None }]
    );
    assert_eq!(alice.next_deadline_ms(), Some(T + 15_000));
}

#[test]
fn an_update_for_a_known_peer_changes_its_flags_without_opening_again() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, false, T);
    drain(&mut client);

    introduce(&mut client, N0, &peer, false, true, T + 1);
    assert_eq!(drain(&mut client), vec![]);
    let view = &client.peers()[0];
    assert_eq!((view.receive, view.send), (false, true));
}

#[test]
fn a_node_cannot_introduce_the_client_to_itself() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    introduce(&mut client, N0, &device(1), true, true, T);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.peers(), vec![]);
}

#[test]
fn peers_come_out_sorted_by_key_whatever_order_they_were_introduced_in() {
    let mut client = client(1);
    let others: Vec<DeviceIdentity> = (2..7).map(device).collect();
    sign_in(&mut client, N0, T);
    for other in others.iter().rev() {
        introduce(&mut client, N0, other, true, true, T);
    }
    let mut keys: Vec<PeerKey> = others.iter().map(|other| other.key.public()).collect();
    keys.sort();
    assert_eq!(client.peers().iter().map(|view| view.peer).collect::<Vec<_>>(), keys);
}

// ---------------------------------------------------------------------------------------------
// Signalling
// ---------------------------------------------------------------------------------------------

#[test]
fn a_transport_payload_goes_out_signed_for_that_peer() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);

    client.link_signal(peer.key.public(), b"offer".to_vec(), T + 7);
    let sent = sent_signals(&drain(&mut client));
    let [(N0, to, signal)] = &sent[..] else { panic!("expected one signal, got {sent:?}") };
    assert_eq!(*to, peer.key.public());
    assert_eq!(signal.payload, b"offer");
    assert_eq!(signal.counter, T + 7);
    assert_eq!(signal.verify(&client.key(), &peer.key.public()), Ok(()));
    assert!(signal.verify(&client.key(), &device(3).key.public()).is_err());
}

#[test]
fn signal_counters_follow_the_clock_and_rise_even_when_it_does_not() {
    let mut client = client(1);
    let (peer, other) = (device(2), device(3));
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    introduce(&mut client, N0, &other, true, true, T);
    drain(&mut client);

    for now in [T + 5, T + 5, T + 5, T + 6, T + 100, T + 3] {
        client.link_signal(peer.key.public(), b"candidate".to_vec(), now);
    }
    // Counters are kept per pair: this one is not pushed up by the six above.
    client.link_signal(other.key.public(), b"candidate".to_vec(), T + 5);

    let sent = sent_signals(&drain(&mut client));
    let counters: Vec<u64> = sent.iter().map(|(_, _, signal)| signal.counter - T).collect();
    assert_eq!(counters, vec![5, 6, 7, 8, 100, 101, 5]);
    for (_, to, signal) in &sent {
        assert_eq!(signal.verify(&client.key(), to), Ok(()));
    }
}

#[test]
fn counters_keep_rising_for_a_peer_that_was_forgotten_and_introduced_again() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    for _ in 0..3 {
        client.link_signal(peer.key.public(), b"candidate".to_vec(), T);
    }
    gone(&mut client, N0, &peer, T);
    introduce(&mut client, N0, &peer, true, true, T);
    client.link_signal(peer.key.public(), b"offer".to_vec(), T);

    let counters: Vec<u64> =
        sent_signals(&drain(&mut client)).iter().map(|(_, _, signal)| signal.counter - T).collect();
    assert_eq!(counters, vec![0, 1, 2, 3]);
}

#[test]
fn a_payload_for_a_peer_that_is_not_introduced_or_too_long_for_a_node_is_dropped() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    client.link_signal(peer.key.public(), b"offer".to_vec(), T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);

    client.link_signal(peer.key.public(), vec![0; MAX_SIGNAL_PAYLOAD_LEN + 1], T);
    assert_eq!(drain(&mut client), vec![]);

    client.link_signal(peer.key.public(), vec![0; MAX_SIGNAL_PAYLOAD_LEN], T);
    let outputs = drain(&mut client);
    let [ClientOutput::SendNode { message, .. }] = &outputs[..] else { panic!("expected one signal") };
    assert!(message.encode().len() <= ClientToNode::MAX_LEN);
}

#[test]
fn a_verified_signal_reaches_the_transport_and_a_replay_does_not() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);

    let me = client.key();
    let offer = signed(&peer, &me, 40, b"offer");
    deliver_signal(&mut client, N0, &peer, offer.clone(), T);
    assert_eq!(drain(&mut client), vec![ClientOutput::Signal { peer: peer.key.public(), payload: b"offer".to_vec() }]);

    // The same signal again, and an older one signed just as properly.
    deliver_signal(&mut client, N0, &peer, offer, T + 1);
    deliver_signal(&mut client, N0, &peer, signed(&peer, &me, 39, b"older"), T + 1);
    assert_eq!(drain(&mut client), vec![]);

    // A higher counter is accepted, with gaps allowed.
    deliver_signal(&mut client, N0, &peer, signed(&peer, &me, 1000, b"candidate"), T + 2);
    assert_eq!(
        drain(&mut client),
        vec![ClientOutput::Signal { peer: peer.key.public(), payload: b"candidate".to_vec() }]
    );
}

#[test]
fn a_signal_is_dropped_if_it_was_signed_for_someone_else_or_by_someone_else_or_altered() {
    let mut client = client(1);
    let (peer, third) = (device(2), device(3));
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    introduce(&mut client, N0, &third, true, true, T);
    drain(&mut client);
    let me = client.key();

    // Signed by the peer for a different recipient, passed to us by the node.
    deliver_signal(&mut client, N0, &peer, signed(&peer, &third.key.public(), 5, b"offer"), T);
    // Signed by a third peer, but the node says it is from `peer`.
    deliver_signal(&mut client, N0, &peer, signed(&third, &me, 5, b"offer"), T);
    // The payload, the counter or the signature changed on the way.
    let good = signed(&peer, &me, 5, b"offer");
    deliver_signal(&mut client, N0, &peer, Signal { payload: b"offer!".to_vec(), ..good.clone() }, T);
    deliver_signal(&mut client, N0, &peer, Signal { counter: 6, ..good.clone() }, T);
    let mut forged = good.clone();
    forged.signature.0.0[3] ^= 1;
    deliver_signal(&mut client, N0, &peer, forged, T);
    assert_eq!(drain(&mut client), vec![]);

    // None of those used up the counter: the real one still gets through.
    deliver_signal(&mut client, N0, &peer, good, T);
    assert_eq!(drain(&mut client), vec![ClientOutput::Signal { peer: peer.key.public(), payload: b"offer".to_vec() }]);
}

#[test]
fn a_signal_from_a_peer_that_is_not_introduced_is_dropped() {
    let mut client = client(1);
    let (peer, stranger) = (device(2), device(3));
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);
    let me = client.key();

    deliver_signal(&mut client, N0, &stranger, signed(&stranger, &me, 5, b"offer"), T);
    assert_eq!(drain(&mut client), vec![]);

    gone(&mut client, N0, &peer, T);
    drain(&mut client);
    deliver_signal(&mut client, N0, &peer, signed(&peer, &me, 5, b"offer"), T);
    assert_eq!(drain(&mut client), vec![]);
}

#[test]
fn an_offer_that_arrives_while_waiting_to_retry_reopens_the_link_to_take_it() {
    let mut client = client(1);
    let me = client.key();
    let (initiator, responder) = smaller_and_larger(&me);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &initiator, true, true, T);
    introduce(&mut client, N0, &responder, true, true, T);
    client.link_closed(initiator.key.public(), T + 10);
    client.link_closed(responder.key.public(), T + 10);
    drain(&mut client);

    // The other side initiates: its offer must not be lost.
    deliver_signal(&mut client, N0, &initiator, signed(&initiator, &me, 1, b"offer"), T + 20);
    assert_eq!(
        drain(&mut client),
        vec![
            ClientOutput::OpenLink { peer: initiator.key.public(), initiator: false },
            ClientOutput::Signal { peer: initiator.key.public(), payload: b"offer".to_vec() },
        ]
    );

    // We initiate: whatever the other side sent belongs to the attempt that failed.
    deliver_signal(&mut client, N0, &responder, signed(&responder, &me, 1, b"answer"), T + 20);
    assert_eq!(drain(&mut client), vec![]);
    client.tick(T + 2010);
    assert_eq!(drain(&mut client), vec![ClientOutput::OpenLink { peer: responder.key.public(), initiator: true }]);
    // And it cannot be replayed into the new attempt.
    deliver_signal(&mut client, N0, &responder, signed(&responder, &me, 1, b"answer"), T + 2011);
    assert_eq!(drain(&mut client), vec![]);
}

#[test]
fn an_offer_that_arrives_late_in_an_attempt_gets_the_whole_timeout_to_open_the_link() {
    let mut client = client(1);
    let me = client.key();
    let (initiator, responder) = smaller_and_larger(&me);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &initiator, true, true, T);
    introduce(&mut client, N0, &responder, true, true, T);
    drain(&mut client);

    // Both peers signal 10 ms before this side's attempts would be given up: their own attempts
    // began later than this side's.
    deliver_signal(&mut client, N0, &initiator, signed(&initiator, &me, 1, b"offer"), T + 14_990);
    deliver_signal(&mut client, N0, &responder, signed(&responder, &me, 1, b"answer"), T + 14_990);
    drain(&mut client);

    // The attempt this side offered in is over on time: its clock is this side's own. The
    // attempt the other side offered in is not cut short 10 ms after its offer was taken. If it
    // were, the two sides would retry in step and the next offer would arrive just as late.
    client.tick(T + 15_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: responder.key.public() }]);
    client.tick(T + 17_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::OpenLink { peer: responder.key.public(), initiator: true }]);

    // It has the whole timeout from the offer, and no more.
    assert_eq!(client.next_deadline_ms(), Some(T + 29_990));
    client.tick(T + 29_989);
    assert_eq!(drain(&mut client), vec![]);
    client.tick(T + 29_990);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: initiator.key.public() }]);
}

#[test]
fn a_signal_after_the_link_has_opened_does_not_put_off_the_timeout() {
    let mut client = client(1);
    let me = client.key();
    let (initiator, _) = smaller_and_larger(&me);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &initiator, true, true, T);
    client.link_opened(initiator.key.public(), T + 100);
    // A late candidate, say. The link is open and only the Hello is missing.
    deliver_signal(&mut client, N0, &initiator, signed(&initiator, &me, 1, b"candidate"), T + 14_990);
    drain(&mut client);

    assert_eq!(client.next_deadline_ms(), Some(T + 15_000));
    client.tick(T + 15_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: initiator.key.public() }]);
}

// ---------------------------------------------------------------------------------------------
// Hello and joining
// ---------------------------------------------------------------------------------------------

/// Two clients, a node that passes signals between them, and a transport, all played by the test.
struct Pair {
    alice: Client,
    bob: Client,
    /// What each produced that the pump did not deliver: links to open and close, payloads for
    /// the transport, events.
    alice_saw: Vec<ClientOutput>,
    bob_saw: Vec<ClientOutput>,
}

impl Pair {
    /// Both signed in to node 0 and introduced to each other.
    fn introduced() -> Self {
        let (mut alice, mut bob) = (client(1), client(2));
        sign_in(&mut alice, N0, T);
        sign_in(&mut bob, N0, T);
        drain(&mut alice);
        drain(&mut bob);
        introduce(&mut alice, N0, &device(2), true, true, T);
        introduce(&mut bob, N0, &device(1), true, true, T);
        Self { alice, bob, alice_saw: vec![], bob_saw: vec![] }
    }

    /// Carries every message one client sends to the other until both are quiet.
    fn pump(&mut self, now: u64) {
        loop {
            let from_alice = drain(&mut self.alice);
            let from_bob = drain(&mut self.bob);
            if from_alice.is_empty() && from_bob.is_empty() {
                return;
            }
            for output in from_alice {
                Self::carry(&output, self.alice.key(), &mut self.bob, now);
                self.alice_saw.push(output);
            }
            for output in from_bob {
                Self::carry(&output, self.bob.key(), &mut self.alice, now);
                self.bob_saw.push(output);
            }
        }
    }

    fn carry(output: &ClientOutput, from: PeerKey, to: &mut Client, now: u64) {
        match output.clone() {
            ClientOutput::SendNode { message: ClientToNode::Signal { to: recipient, signal }, .. } => {
                assert_eq!(recipient, to.key());
                // Through the wire encoding, as a node would pass it on.
                let passed = NodeToClient::decode(&NodeToClient::Signal { from, signal }.encode()).unwrap();
                to.node_received(N0, passed, now);
            }
            ClientOutput::SendReliable { peer, message } => {
                assert_eq!(peer, to.key());
                to.link_reliable(from, PeerReliable::decode(&message.encode()).unwrap(), now);
            }
            ClientOutput::SendDatagram { peer, message } => {
                assert_eq!(peer, to.key());
                to.link_datagram(from, PeerDatagram::decode(&message.encode()).unwrap(), now);
            }
            _ => {}
        }
    }

    /// Plays the transport: the initiator offers, the other answers, and the link opens.
    fn connect(&mut self, now: u64) {
        self.pump(now);
        let alice_initiates = is_initiator(&self.alice.key(), &self.bob.key());
        assert!(self.alice_saw.contains(&ClientOutput::OpenLink { peer: self.bob.key(), initiator: alice_initiates }));
        assert!(self.bob_saw.contains(&ClientOutput::OpenLink { peer: self.alice.key(), initiator: !alice_initiates }));
        let (alice_key, bob_key) = (self.alice.key(), self.bob.key());
        let (offerer, offerer_key, answerer, answerer_key) = if alice_initiates {
            (&mut self.alice, alice_key, &mut self.bob, bob_key)
        } else {
            (&mut self.bob, bob_key, &mut self.alice, alice_key)
        };

        offerer.link_signal(answerer_key, b"offer".to_vec(), now);
        let offer = drain(offerer);
        Self::carry(&offer[0], offerer_key, answerer, now);
        assert_eq!(drain(answerer), vec![ClientOutput::Signal { peer: offerer_key, payload: b"offer".to_vec() }]);

        answerer.link_signal(offerer_key, b"answer".to_vec(), now);
        let answer = drain(answerer);
        Self::carry(&answer[0], answerer_key, offerer, now);
        assert_eq!(drain(offerer), vec![ClientOutput::Signal { peer: answerer_key, payload: b"answer".to_vec() }]);

        self.alice.link_opened(bob_key, now);
        self.bob.link_opened(alice_key, now);
        self.pump(now);
    }
}

#[test]
fn two_clients_signal_through_the_node_exchange_hellos_and_join_each_other() {
    let mut pair = Pair::introduced();
    pair.connect(T + 100);

    let (alice_key, bob_key) = (pair.alice.key(), pair.bob.key());
    assert!(pair.alice_saw.contains(&event(ClientEvent::PeerJoined { peer: bob_key, identity: pair.bob.id() })));
    assert!(pair.bob_saw.contains(&event(ClientEvent::PeerJoined { peer: alice_key, identity: pair.alice.id() })));
    let view = &pair.alice.peers()[0];
    assert_eq!((view.joined, view.identity), (true, Some(pair.bob.id())));
    let view = &pair.bob.peers()[0];
    assert_eq!((view.joined, view.identity), (true, Some(pair.alice.id())));
}

#[test]
fn joined_clients_see_each_others_poses() {
    let mut pair = Pair::introduced();
    pair.connect(T + 100);
    let (alice_key, bob_key) = (pair.alice.key(), pair.bob.key());

    pair.alice.set_pose(pose_at(1.0), T + 200);
    pair.bob.set_pose(pose_at(5.0), T + 200);
    pair.pump(T + 200);
    // Each first pose is sent before the other's position is known, so at the slowest interval.
    let (time_ms, interval_ms) = (T + 200, 1000);
    let from_alice = ClientEvent::PeerPose { peer: alice_key, pose: pose_at(1.0), time_ms, interval_ms };
    let from_bob = ClientEvent::PeerPose { peer: bob_key, pose: pose_at(5.0), time_ms, interval_ms };
    assert!(pair.bob_saw.contains(&event(from_alice)));
    assert!(pair.alice_saw.contains(&event(from_bob)));
    assert_eq!(pair.alice.peers()[0].pose, Some(pose_at(5.0)));
    assert_eq!(pair.bob.peers()[0].pose, Some(pose_at(1.0)));

    // Both now know they are 4 m apart and flagged `send`, so both move to the fastest tier.
    let fastest = u64::from(pose_interval_ms(4.0, Some(POSE_INTERVAL_SLOWEST_MS)));
    assert_eq!(pair.alice.next_deadline_ms(), Some(T + 200 + fastest));
    pair.alice.set_pose(pose_at(2.0), T + 200 + fastest);
    pair.pump(T + 200 + fastest);
    assert_eq!(pair.bob.peers()[0].pose, Some(pose_at(2.0)));
}

#[test]
fn a_hello_is_sent_once_when_the_link_opens() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);

    client.link_opened(peer.key.public(), T + 1);
    let outputs = drain(&mut client);
    let [ClientOutput::SendReliable { peer: to, message: PeerReliable::Hello { cert } }] = &outputs[..] else {
        panic!("expected one Hello, got {outputs:?}");
    };
    assert_eq!(*to, peer.key.public());
    assert_eq!(cert.device, client.key());
    assert_eq!(cert.verify(T + 1), Ok(client.id()));
    assert!(!client.peers()[0].joined);

    client.link_opened(peer.key.public(), T + 2);
    assert_eq!(drain(&mut client), vec![]);

    client.link_reliable(peer.key.public(), hello(&peer), T + 3);
    assert_eq!(
        drain(&mut client),
        vec![event(ClientEvent::PeerJoined { peer: peer.key.public(), identity: peer.id() })]
    );
    // A joined peer has no link deadline any more, and with no pose set nothing else is pending.
    assert_eq!(client.next_deadline_ms(), None);
}

#[test]
fn a_hello_that_arrives_before_the_link_is_reported_open_still_joins() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);

    client.link_reliable(peer.key.public(), hello(&peer), T + 1);
    assert_eq!(drain(&mut client), vec![]);
    let view = &client.peers()[0];
    assert_eq!((view.joined, view.identity), (false, Some(peer.id())));

    client.link_opened(peer.key.public(), T + 2);
    let outputs = drain(&mut client);
    assert!(matches!(outputs[0], ClientOutput::SendReliable { message: PeerReliable::Hello { .. }, .. }));
    assert_eq!(outputs[1], event(ClientEvent::PeerJoined { peer: peer.key.public(), identity: peer.id() }));
    assert_eq!(outputs.len(), 2);
}

#[test]
fn the_certificate_decides_the_identity_not_the_nodes_hint() {
    let mut client = client(1);
    let peer = device(2);
    let hinted = PeerUpdate { identity: device(3).id(), ..update(&peer, true, true) };
    sign_in(&mut client, N0, T);
    client.node_received(N0, NodeToClient::Peers { updates: vec![hinted], gone: vec![] }, T);
    assert_eq!(client.peers()[0].identity, None);
    join(&mut client, &peer, T);
    assert_eq!(client.peers()[0].identity, Some(peer.id()));
}

/// Introduces `peer`, opens the link, delivers `cert` as its `Hello` and expects the link closed.
fn assert_hello_is_refused(peer: &DeviceIdentity, cert: mv_proto::mv_identity::DeviceCert) {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, peer, true, true, T);
    client.link_opened(peer.key.public(), T + 1);
    drain(&mut client);

    client.link_reliable(peer.key.public(), PeerReliable::Hello { cert }, T + 2);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: peer.key.public() }]);
    let view = &client.peers()[0];
    assert_eq!((view.joined, view.identity), (false, None));

    // Nothing more from that link counts, and the link is retried after the retry delay.
    client.link_reliable(peer.key.public(), hello(peer), T + 3);
    client.link_datagram(peer.key.public(), datagram(0, 1.0), T + 3);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.next_deadline_ms(), Some(T + 2 + 2000));
}

#[test]
fn a_hello_with_a_certificate_for_a_different_device_key_closes_the_link() {
    // A perfectly valid certificate, but not for the key the link was opened to.
    assert_hello_is_refused(&device(2), device(3).cert);
    // The same root vouching for another of its devices does not help.
    let sibling = RootKey::from_seed(&[2; 32]).device(&[77; 32], NEVER);
    assert_hello_is_refused(&device(2), sibling.cert);
}

#[test]
fn a_hello_with_an_expired_certificate_closes_the_link() {
    let root = RootKey::from_seed(&[2; 32]);
    let expired = root.device(&device_seed(2), T + 1);
    assert_hello_is_refused(&expired, expired.cert.clone());
}

#[test]
fn a_certificate_is_good_up_to_and_including_its_last_millisecond() {
    let mut client = client(1);
    let peer = RootKey::from_seed(&[2; 32]).device(&device_seed(2), T + 2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    client.link_opened(peer.key.public(), T + 1);
    client.link_reliable(peer.key.public(), hello(&peer), T + 2);
    assert!(client.peers()[0].joined);
}

#[test]
fn a_hello_with_a_forged_certificate_closes_the_link() {
    let peer = device(2);

    let mut bad_signature = peer.cert.clone();
    bad_signature.signature.ed25519.0[0] ^= 1;
    assert_hello_is_refused(&peer, bad_signature);

    let mut bad_post_quantum_half = peer.cert.clone();
    bad_post_quantum_half.signature.ml_dsa[100] ^= 1;
    assert_hello_is_refused(&peer, bad_post_quantum_half);

    // Someone else's root keys pasted over the real ones, to claim their identity.
    let mut stolen_identity = peer.cert.clone();
    stolen_identity.root = RootKey::from_seed(&[9; 32]).public().clone();
    assert_hello_is_refused(&peer, stolen_identity);

    let mut extended = peer.cert.clone();
    extended.not_after_ms -= 1;
    assert_hello_is_refused(&peer, extended);
}

#[test]
fn a_second_hello_on_a_joined_link_changes_nothing() {
    let (mut client, peer) = client_with_joined_peer(true);
    client.link_reliable(peer.key.public(), hello(&peer), T + 1);
    client.link_reliable(peer.key.public(), hello(&device(3)), T + 1);
    assert_eq!(drain(&mut client), vec![]);
    let view = &client.peers()[0];
    assert_eq!((view.joined, view.identity), (true, Some(peer.id())));
}

#[test]
fn datagrams_from_a_peer_that_has_not_joined_are_ignored() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    client.link_datagram(peer.key.public(), datagram(0, 1.0), T);
    client.link_opened(peer.key.public(), T);
    drain(&mut client);

    client.link_datagram(peer.key.public(), datagram(1, 1.0), T);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.peers()[0].pose, None);

    // Once joined, sequence numbers start fresh: nothing seen before the join was kept.
    client.link_reliable(peer.key.public(), hello(&peer), T);
    drain(&mut client);
    client.link_datagram(peer.key.public(), datagram(0, 1.0), T);
    let reported = ClientEvent::PeerPose { peer: peer.key.public(), pose: pose_at(1.0), time_ms: T, interval_ms: 125 };
    assert_eq!(drain(&mut client), vec![event(reported)]);
}

// ---------------------------------------------------------------------------------------------
// Poses out
// ---------------------------------------------------------------------------------------------

#[test]
fn the_first_pose_goes_out_when_both_a_join_and_a_pose_exist() {
    // Joined first, pose later.
    let (mut client, peer) = client_with_joined_peer(true);
    client.tick(T + 5000);
    assert_eq!(drain(&mut client), vec![]);
    client.set_pose(pose_at(1.0), T + 5001);
    let outputs = drain(&mut client);
    let message = PeerDatagram::Pose { sequence: 0, time_ms: T + 5001, interval_ms: 1000, pose: pose_at(1.0) };
    assert!(outputs.contains(&ClientOutput::SendDatagram { peer: peer.key.public(), message }));

    // Pose first, joined later.
    let mut client = self::client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(pose_at(1.0), T);
    introduce(&mut client, N0, &peer, true, true, T);
    client.link_opened(peer.key.public(), T + 1);
    drain(&mut client);
    client.link_reliable(peer.key.public(), hello(&peer), T + 2);
    let message = PeerDatagram::Pose { sequence: 0, time_ms: T, interval_ms: 1000, pose: pose_at(1.0) };
    assert_eq!(
        drain(&mut client),
        vec![
            event(ClientEvent::PeerJoined { peer: peer.key.public(), identity: peer.id() }),
            ClientOutput::SendDatagram { peer: peer.key.public(), message },
        ]
    );
}

#[test]
fn poses_go_out_at_the_interval_of_each_distance_tier() {
    let mut tiers = Vec::new();
    for interval in [125, 250, 1000u32] {
        let apart = distance_in_tier(interval);
        tiers.push(apart);
        let (mut client, peer) = client_with_joined_peer(true);
        client.set_pose(pose_at(0.0), T);
        assert_eq!(pose_sequences(&drain(&mut client)), vec![0]);
        // Until the peer's position is known the interval is the slowest. Learning it changes the interval
        // for the two nearer tiers, and a change is told with a pose at once.
        client.link_datagram(peer.key.public(), datagram(0, apart), T + 1);
        let changed = interval != POSE_INTERVAL_SLOWEST_MS;
        assert_eq!(pose_sequences(&drain(&mut client)), if changed { vec![1] } else { vec![] });

        let times = pose_times(&mut client, T + 1, T + 4000);
        assert!(times.len() >= 4);
        let last_sent = if changed { T + 1 } else { T };
        assert_eq!(times[0], last_sent + u64::from(interval), "the interval counts from the last pose sent");
        assert!(gaps(&times).iter().all(|gap| *gap == u64::from(interval)), "at {apart} m: {:?}", gaps(&times));
    }
    assert!(tiers[0] < tiers[1] && tiers[1] < tiers[2]);
}

#[test]
fn a_peer_the_node_did_not_flag_send_gets_the_slow_trickle_however_near() {
    let (mut client, peer) = client_with_joined_peer(false);
    client.set_pose(pose_at(0.0), T);
    client.link_datagram(peer.key.public(), datagram(0, 1.0), T + 1);
    drain(&mut client);

    let times = pose_times(&mut client, T + 1, T + 5000);
    assert_eq!(times.iter().map(|at| at - T).collect::<Vec<_>>(), vec![1000, 2000, 3000, 4000, 5000]);
    assert_eq!(u64::from(POSE_INTERVAL_SLOWEST_MS), 1000);
}

#[test]
fn a_peer_whose_position_is_unknown_gets_the_slow_trickle() {
    let (mut client, _peer) = client_with_joined_peer(true);
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);
    let times = pose_times(&mut client, T + 1, T + 3000);
    assert_eq!(times.iter().map(|at| at - T).collect::<Vec<_>>(), vec![1000, 2000, 3000]);
}

#[test]
fn a_position_that_is_not_a_number_counts_as_unknown() {
    let (mut client, peer) = client_with_joined_peer(true);
    client.set_pose(pose_at(0.0), T);
    client.link_datagram(peer.key.public(), datagram(0, f32::NAN), T + 1);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + 1000));
}

#[test]
fn the_cadence_follows_the_flag_and_the_distance_as_they_change() {
    let (near, far) = (distance_in_tier(125), distance_in_tier(1000));
    let (mut client, peer) = client_with_joined_peer(false);
    client.set_pose(pose_at(0.0), T);
    client.link_datagram(peer.key.public(), datagram(0, near), T + 1);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + 1000));

    // Every change of interval is told with a pose at once, and the new interval counts from that pose.
    // The node flags `send`: the fast interval.
    introduce(&mut client, N0, &peer, true, true, T + 400);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![1]);
    assert_eq!(client.next_deadline_ms(), Some(T + 400 + 125));

    // The peer moves far away: back to the slowest interval.
    client.link_datagram(peer.key.public(), datagram(1, far), T + 410);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![2]);
    assert_eq!(client.next_deadline_ms(), Some(T + 410 + 1000));

    // We walk over to it: fast again.
    client.set_pose(pose_at(far - near), T + 900);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![3]);
    assert_eq!(client.next_deadline_ms(), Some(T + 900 + 125));

    // The node drops the flag: slow again.
    introduce(&mut client, N0, &peer, true, false, T + 910);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![4]);
    assert_eq!(client.next_deadline_ms(), Some(T + 910 + 1000));

    // Nothing changes: nothing is sent ahead of the interval.
    client.set_pose(pose_at(far - near + 0.5), T + 950);
    client.link_datagram(peer.key.public(), datagram(2, far + 0.5), T + 960);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![]);
}

#[test]
fn the_interval_in_use_is_passed_back_for_hysteresis() {
    // Find a distance where the answer depends on the interval in use.
    let sticky = (1..2000)
        .map(|metres| metres as f32)
        .find(|d| pose_interval_ms(*d, Some(125)) == 125 && pose_interval_ms(*d, Some(1000)) != 125)
        .expect("mv-interest has a hysteresis band around the fastest tier");
    let slower = pose_interval_ms(sticky, Some(1000));

    // A pair that was slow stays at the slower interval there.
    let (mut client, peer) = client_with_joined_peer(true);
    client.set_pose(pose_at(0.0), T);
    client.link_datagram(peer.key.public(), datagram(0, sticky), T + 1);
    assert_ne!(slower, 1000, "the pair's interval changed, so a pose went out at T + 1");
    assert_eq!(client.next_deadline_ms(), Some(T + 1 + u64::from(slower)));

    // A pair that was fast stays fast there.
    let (mut client, peer) = client_with_joined_peer(true);
    client.set_pose(pose_at(0.0), T);
    client.link_datagram(peer.key.public(), datagram(0, distance_in_tier(125)), T + 1);
    client.link_datagram(peer.key.public(), datagram(1, sticky), T + 2);
    assert_eq!(client.next_deadline_ms(), Some(T + 1 + 125));
}

#[test]
fn a_late_tick_sends_one_pose_not_a_burst() {
    let (mut client, peer) = client_with_joined_peer(true);
    client.set_pose(pose_at(0.0), T);
    client.link_datagram(peer.key.public(), datagram(0, 1.0), T + 1);
    drain(&mut client);

    client.tick(T + 10_000);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![2]);
    client.tick(T + 10_000);
    client.tick(T + 10_124);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![]);
    client.tick(T + 10_125);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![3]);
}

#[test]
fn pose_sequences_count_up_by_one_and_wrap() {
    let (mut client, _peer) = client_with_joined_peer(false);
    client.set_pose(pose_at(0.0), T);
    let mut sequences = pose_sequences(&drain(&mut client));
    for step in 1..=65_537u64 {
        client.tick(T + step * 1000);
        sequences.extend(pose_sequences(&drain(&mut client)));
    }
    assert_eq!(sequences.len(), 65_538);
    assert!(sequences.windows(2).all(|pair| pair[1] == pair[0].wrapping_add(1)));
    assert_eq!(&sequences[65_534..], &[65_534, 65_535, 0, 1]);
}

#[test]
fn every_link_has_its_own_sequence_and_a_new_link_starts_again_at_zero() {
    let mut client = client(1);
    let (first, second) = (device(2), device(3));
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &first, true, false, T);
    join(&mut client, &first, T);
    client.set_pose(pose_at(0.0), T);
    client.tick(T + 1000);
    client.tick(T + 2000);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![0, 1, 2]);

    introduce(&mut client, N0, &second, true, false, T + 2000);
    join(&mut client, &second, T + 2000);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![0]);

    // The first link breaks and is replaced.
    client.link_closed(first.key.public(), T + 2500);
    client.tick(T + 4500);
    join(&mut client, &first, T + 4500);
    let outputs = drain(&mut client);
    // The pose is the one set at T, and says so; `send` is not flagged, so the interval is the slowest.
    let message = PeerDatagram::Pose { sequence: 0, time_ms: T, interval_ms: 1000, pose: pose_at(0.0) };
    assert!(outputs.contains(&ClientOutput::SendDatagram { peer: first.key.public(), message }));
}

#[test]
fn a_pose_carries_the_time_it_was_set_and_the_interval_it_is_sent_at() {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    let sent = |outputs: Vec<ClientOutput>| -> Vec<(u64, u16)> {
        outputs
            .iter()
            .filter_map(|output| match output {
                ClientOutput::SendDatagram { message: PeerDatagram::Pose { time_ms, interval_ms, .. }, .. } => {
                    Some((*time_ms, *interval_ms))
                }
                _ => None,
            })
            .collect()
    };

    // The peer's position is unknown: the slowest interval.
    client.set_pose(pose_at(0.0), T + 10);
    assert_eq!(sent(drain(&mut client)), vec![(T + 10, 1000)]);

    // The peer turns out to be next to this avatar: the pose that goes out at once, because it is overdue at
    // the fastest interval, is still the one set at T + 10 and says so.
    client.link_datagram(key, datagram(0, 1.0), T + 500);
    assert_eq!(sent(drain(&mut client)), vec![(T + 10, 125)]);

    // A pose set between sends goes out when the next is due, with the time it was set.
    client.set_pose(pose_at(0.5), T + 600);
    assert_eq!(sent(drain(&mut client)), vec![]);
    client.tick(T + 625);
    assert_eq!(sent(drain(&mut client)), vec![(T + 600, 125)]);
}

// ---------------------------------------------------------------------------------------------
// Poses in
// ---------------------------------------------------------------------------------------------

#[test]
fn only_newer_poses_are_kept_and_reported() {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    let mut kept = Vec::new();
    for (sequence, x) in [(10, 1.0), (10, 2.0), (9, 3.0), (12, 4.0), (11, 5.0), (13, 6.0)] {
        client.link_datagram(key, datagram(sequence, x), T);
        for output in drain(&mut client) {
            let ClientOutput::Event(ClientEvent::PeerPose { peer, pose, .. }) = output else {
                panic!("unexpected output")
            };
            assert_eq!(peer, key);
            kept.push(pose.position[0]);
        }
    }
    assert_eq!(kept, vec![1.0, 4.0, 6.0]);
    assert_eq!(client.peers()[0].pose, Some(pose_at(6.0)));
}

#[test]
fn stale_and_duplicate_poses_are_dropped_across_the_wrap() {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    let mut kept = Vec::new();
    for sequence in [65_534u16, 65_535, 65_535, 0, 65_535, 65_534, 0, 1, 65_000, 2] {
        client.link_datagram(key, datagram(sequence, f32::from(sequence)), T);
        if !drain(&mut client).is_empty() {
            kept.push(sequence);
        }
    }
    assert_eq!(kept, vec![65_534, 65_535, 0, 1, 2]);
    assert_eq!(client.peers()[0].pose, Some(pose_at(2.0)));
}

// ---------------------------------------------------------------------------------------------
// Gone, failure and retry
// ---------------------------------------------------------------------------------------------

#[test]
fn a_joined_peer_that_goes_gone_is_closed_reported_left_and_forgotten() {
    let (mut client, peer) = client_with_joined_peer(true);
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);

    gone(&mut client, N0, &peer, T + 10);
    assert_eq!(
        drain(&mut client),
        vec![
            ClientOutput::CloseLink { peer: peer.key.public() },
            event(ClientEvent::PeerLeft { peer: peer.key.public() }),
        ]
    );
    assert_eq!(client.peers(), vec![]);

    // Nothing is left of it: no pose, no retry, no reaction to its link.
    gone(&mut client, N0, &peer, T + 11);
    client.link_closed(peer.key.public(), T + 11);
    client.link_datagram(peer.key.public(), datagram(0, 1.0), T + 11);
    client.tick(T + 60_000);
    assert!(drain(&mut client).iter().all(|output| matches!(output, ClientOutput::SendNode { .. })));
}

#[test]
fn a_peer_that_goes_gone_while_its_link_is_opening_is_closed_without_a_left_event() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    client.link_opened(peer.key.public(), T);
    drain(&mut client);

    gone(&mut client, N0, &peer, T + 1);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: peer.key.public() }]);
    assert_eq!(client.next_deadline_ms(), None);
}

#[test]
fn a_peer_named_in_both_lists_of_one_message_ends_up_gone() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    let message = NodeToClient::Peers { updates: vec![update(&peer, true, true)], gone: vec![peer.key.public()] };
    client.node_received(N0, message, T);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.peers(), vec![]);
}

#[test]
fn a_link_that_never_joins_times_out_and_is_retried_while_the_peer_is_introduced() {
    let mut client = client(1);
    let peer = device(2);
    let key = peer.key.public();
    let initiator = is_initiator(&client.key(), &key);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);

    // First attempt: the link never opens.
    assert_eq!(client.next_deadline_ms(), Some(T + 15_000));
    client.tick(T + 14_999);
    assert_eq!(drain(&mut client), vec![]);
    client.tick(T + 15_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: key }]);

    assert_eq!(client.next_deadline_ms(), Some(T + 17_000));
    client.tick(T + 16_999);
    assert_eq!(drain(&mut client), vec![]);
    client.tick(T + 17_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::OpenLink { peer: key, initiator }]);

    // Second attempt: the link opens but no Hello ever comes. The clock runs from OpenLink.
    client.link_opened(key, T + 30_000);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + 32_000));
    client.tick(T + 32_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: key }]);

    // Third attempt joins, and then there is no deadline left to miss.
    client.tick(T + 34_000);
    join(&mut client, &peer, T + 34_500);
    assert_eq!(drain(&mut client)[2..], [event(ClientEvent::PeerJoined { peer: key, identity: peer.id() })]);
    client.tick(T + 100_000);
    assert_eq!(drain(&mut client), vec![]);
}

#[test]
fn a_link_the_transport_closes_is_reported_left_once_and_retried_without_a_close() {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    client.link_closed(key, T + 100);
    assert_eq!(drain(&mut client), vec![event(ClientEvent::PeerLeft { peer: key })]);
    let view = &client.peers()[0];
    assert_eq!((view.joined, view.identity, view.pose), (false, None, None));

    // A duplicate close, and stragglers from the dead link, do nothing.
    client.link_closed(key, T + 101);
    client.link_protocol_error(key, T + 101);
    client.link_opened(key, T + 101);
    client.link_reliable(key, hello(&peer), T + 101);
    client.link_signal(key, b"candidate".to_vec(), T + 101);
    assert_eq!(drain(&mut client), vec![]);

    assert_eq!(client.next_deadline_ms(), Some(T + 2100));
    client.tick(T + 2100);
    assert_eq!(
        drain(&mut client),
        vec![ClientOutput::OpenLink { peer: key, initiator: is_initiator(&client.key(), &key) }]
    );

    // Joining again is a new join with its own left event.
    join(&mut client, &peer, T + 2200);
    client.link_closed(key, T + 2300);
    let outputs = drain(&mut client);
    assert_eq!(
        outputs[1..],
        [event(ClientEvent::PeerJoined { peer: key, identity: peer.id() }), event(ClientEvent::PeerLeft { peer: key })]
    );
}

#[test]
fn a_link_that_fails_to_open_is_retried_after_the_retry_delay() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);

    client.link_closed(peer.key.public(), T + 300);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.next_deadline_ms(), Some(T + 2300));
    client.tick(T + 2300);
    assert!(matches!(drain(&mut client)[..], [ClientOutput::OpenLink { .. }]));
}

#[test]
fn undecodable_bytes_from_a_peer_close_the_link_and_retry_it() {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    client.link_protocol_error(key, T + 100);
    assert_eq!(
        drain(&mut client),
        vec![ClientOutput::CloseLink { peer: key }, event(ClientEvent::PeerLeft { peer: key })]
    );
    assert_eq!(client.next_deadline_ms(), Some(T + 2100));

    // The same while the link is still opening: closed, but there was no join to undo.
    client.tick(T + 2100);
    drain(&mut client);
    client.link_protocol_error(key, T + 2200);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: key }]);
}

#[test]
fn a_peer_that_goes_gone_while_waiting_to_retry_is_dropped_quietly() {
    let (mut client, peer) = client_with_joined_peer(true);
    client.link_closed(peer.key.public(), T + 100);
    drain(&mut client);

    gone(&mut client, N0, &peer, T + 200);
    assert_eq!(drain(&mut client), vec![], "the transport holds no link and the peer already left");
    assert_eq!(client.next_deadline_ms(), None);
    client.tick(T + 60_000);
    assert_eq!(drain(&mut client), vec![]);
}

#[test]
fn zero_timeouts_in_the_config_cannot_cause_a_busy_loop() {
    let config = ClientConfig { link_timeout_ms: 0, link_retry_ms: 0, announce_epsilon: 0.0 };
    let mut client = Client::new(config, device(1));
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &device(2), true, true, T);
    drain(&mut client);

    let mut now = T;
    for _ in 0..10 {
        let due = client.next_deadline_ms().unwrap();
        assert_eq!(due, now + 1);
        client.tick(due);
        assert_eq!(drain(&mut client).len(), 1);
        now = due;
    }
}

// ---------------------------------------------------------------------------------------------
// Several nodes
// ---------------------------------------------------------------------------------------------

#[test]
fn two_nodes_listing_the_same_peer_open_one_link_and_their_flags_are_combined() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    drain(&mut client);

    introduce(&mut client, N0, &peer, true, false, T);
    assert!(matches!(drain(&mut client)[..], [ClientOutput::OpenLink { .. }]));
    introduce(&mut client, N1, &peer, false, true, T + 1);
    assert_eq!(drain(&mut client), vec![]);
    let view = &client.peers()[0];
    assert_eq!((view.receive, view.send), (true, true));

    // One node dropping it leaves the other's flags.
    gone(&mut client, N0, &peer, T + 2);
    assert_eq!(drain(&mut client), vec![]);
    let view = &client.peers()[0];
    assert_eq!((view.receive, view.send), (false, true));

    gone(&mut client, N1, &peer, T + 3);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: peer.key.public() }]);
    assert_eq!(client.peers(), vec![]);
}

#[test]
fn losing_a_node_drops_only_the_peers_no_other_node_lists() {
    let mut client = client(1);
    let (only_zero, both, only_one) = (device(2), device(3), device(4));
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    introduce(&mut client, N0, &only_zero, true, true, T);
    introduce(&mut client, N0, &both, true, true, T);
    introduce(&mut client, N1, &both, false, false, T);
    introduce(&mut client, N1, &only_one, true, true, T);
    for peer in [&only_zero, &both, &only_one] {
        join(&mut client, peer, T);
    }
    drain(&mut client);

    client.node_disconnected(N0, T + 10);
    assert_eq!(
        drain(&mut client),
        vec![
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected }),
            ClientOutput::CloseLink { peer: only_zero.key.public() },
            event(ClientEvent::PeerLeft { peer: only_zero.key.public() }),
        ]
    );

    let mut expected = vec![(both.key.public(), false, false, true), (only_one.key.public(), true, true, true)];
    expected.sort();
    let views: Vec<_> = client.peers().iter().map(|view| (view.peer, view.receive, view.send, view.joined)).collect();
    assert_eq!(views, expected);
}

#[test]
fn a_signal_goes_through_the_lowest_slot_that_lists_the_peer() {
    let mut client = client(1);
    let (shared, only_one) = (device(2), device(3));
    sign_in(&mut client, N1, T);
    sign_in(&mut client, N0, T);
    sign_in(&mut client, NodeSlot(7), T);
    introduce(&mut client, N1, &shared, true, true, T);
    introduce(&mut client, N0, &shared, true, true, T);
    introduce(&mut client, N1, &only_one, true, true, T);
    drain(&mut client);

    client.link_signal(shared.key.public(), b"offer".to_vec(), T);
    client.link_signal(only_one.key.public(), b"offer".to_vec(), T);
    let slots: Vec<NodeSlot> = sent_signals(&drain(&mut client)).iter().map(|(slot, _, _)| *slot).collect();
    assert_eq!(slots, vec![N0, N1]);

    // When the lower node is lost the signals move to the one that is left.
    client.node_disconnected(N0, T + 1);
    drain(&mut client);
    client.link_signal(shared.key.public(), b"candidate".to_vec(), T + 1);
    let sent = sent_signals(&drain(&mut client));
    assert_eq!(sent[0].0, N1);
    assert_eq!(sent[0].2.counter, T + 1);
}

#[test]
fn a_signal_is_accepted_from_any_node_but_only_once() {
    let mut client = client(1);
    let peer = device(2);
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    introduce(&mut client, N0, &peer, true, true, T);
    drain(&mut client);

    // The peer may reach us through a node that does not list it to us; the signature decides.
    let offer = signed(&peer, &client.key(), 9, b"offer");
    deliver_signal(&mut client, N1, &peer, offer.clone(), T);
    deliver_signal(&mut client, N0, &peer, offer, T);
    assert_eq!(drain(&mut client), vec![ClientOutput::Signal { peer: peer.key.public(), payload: b"offer".to_vec() }]);
}

// ---------------------------------------------------------------------------------------------
// Leaving
// ---------------------------------------------------------------------------------------------

#[test]
fn leaving_says_bye_to_every_node_closes_every_link_and_reports_who_left() {
    let mut client = client(1);
    let (joined, opening, failed) = (device(2), device(3), device(4));
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    client.node_connected(NodeSlot(2), challenge(NodeSlot(2)).0, T); // still signing in: has no session to end
    introduce(&mut client, N0, &joined, true, true, T);
    introduce(&mut client, N1, &opening, true, true, T);
    introduce(&mut client, N1, &failed, true, true, T);
    join(&mut client, &joined, T);
    client.link_closed(failed.key.public(), T);
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);

    client.leave(T + 10);
    let outputs = drain(&mut client);
    assert_eq!(
        outputs[..2],
        [
            ClientOutput::SendNode { node: N0, message: ClientToNode::Bye },
            ClientOutput::SendNode { node: N1, message: ClientToNode::Bye },
        ]
    );
    let mut rest = outputs[2..].to_vec();
    let mut expected = vec![
        ClientOutput::CloseLink { peer: joined.key.public() },
        event(ClientEvent::PeerLeft { peer: joined.key.public() }),
        ClientOutput::CloseLink { peer: opening.key.public() },
    ];
    let order = |output: &ClientOutput| match output {
        ClientOutput::CloseLink { peer } => (*peer, 0),
        ClientOutput::Event(ClientEvent::PeerLeft { peer }) => (*peer, 1),
        other => panic!("unexpected output {other:?}"),
    };
    expected.sort_by_key(order);
    assert_eq!(rest, expected, "links close in key order, each followed by its left event");
    rest.clear();

    // Nothing is left to do, and late news about the old connections is ignored.
    assert_eq!(client.peers(), vec![]);
    assert_eq!(client.next_deadline_ms(), None);
    client.node_disconnected(N0, T + 11);
    client.link_closed(joined.key.public(), T + 11);
    client.tick(T + 60_000);
    assert_eq!(drain(&mut client), vec![]);
}

// ---------------------------------------------------------------------------------------------
// Deadlines
// ---------------------------------------------------------------------------------------------

#[test]
fn a_client_with_nothing_pending_has_no_deadline() {
    let mut client = client(1);
    assert_eq!(client.next_deadline_ms(), None);
    client.node_connected(N0, challenge(N0).0, T);
    assert_eq!(client.next_deadline_ms(), None);
    sign_in(&mut client, N0, T);
    assert_eq!(client.next_deadline_ms(), None, "signed in, but no pose to announce");
    client.set_pose(pose_at(0.0), T);
    assert_eq!(client.next_deadline_ms(), Some(T + HEARTBEAT));
    client.node_disconnected(N0, T);
    assert_eq!(client.next_deadline_ms(), None);
}

#[test]
fn the_next_deadline_is_always_real_work_neither_early_nor_missed() {
    let slow = SessionParams { announce_min_interval_ms: 300, announce_max_interval_ms: 7000, session_ttl_ms: 20_000 };
    let mut client = client(1);
    let (near, far, quiet, silent, flaky) = (device(2), device(3), device(4), device(5), device(6));
    sign_in(&mut client, N0, T);
    sign_in_with(&mut client, N1, slow, T);
    client.set_pose(pose_at(0.0), T);
    introduce(&mut client, N0, &near, true, true, T);
    introduce(&mut client, N0, &far, true, true, T);
    introduce(&mut client, N1, &quiet, true, false, T);
    introduce(&mut client, N1, &silent, true, true, T); // its link never opens
    introduce(&mut client, N0, &flaky, true, true, T); // its link keeps closing
    for peer in [&near, &far, &quiet, &flaky] {
        join(&mut client, peer, T);
    }
    client.link_datagram(near.key.public(), datagram(0, distance_in_tier(125)), T);
    client.link_datagram(far.key.public(), datagram(0, distance_in_tier(250)), T);
    drain(&mut client);

    let mut now = T;
    let mut counts = [0usize; 5]; // announces, poses, opens, closes, steps
    let tally = |outputs: &[ClientOutput], counts: &mut [usize; 5]| {
        counts[0] += announces(outputs).len();
        counts[1] += pose_sequences(outputs).len();
        counts[2] += outputs.iter().filter(|output| matches!(output, ClientOutput::OpenLink { .. })).count();
        counts[3] += outputs.iter().filter(|output| matches!(output, ClientOutput::CloseLink { .. })).count();
    };
    while now < T + 60_000 {
        let due = client.next_deadline_ms().expect("there is always a heartbeat to come");
        assert!(due > now, "deadline {due} is not after {now}: the caller would spin");

        // Nothing is due before the deadline...
        client.tick(due - 1);
        assert_eq!(drain(&mut client), vec![], "work was due before the deadline at {}", due - T);
        // ...and something is due at it.
        client.tick(due);
        let outputs = drain(&mut client);
        assert!(!outputs.is_empty(), "the deadline at {} had no work behind it", due - T);
        now = due;

        tally(&outputs, &mut counts);
        counts[4] += 1;

        // Keep the world moving: the avatar walks, and the flaky link opens and breaks again.
        if counts[4] % 7 == 0 {
            client.set_pose(pose_at(counts[4] as f32 * 0.01), now);
        }
        if outputs.contains(&ClientOutput::OpenLink {
            peer: flaky.key.public(),
            initiator: is_initiator(&client.key(), &flaky.key.public()),
        }) {
            join(&mut client, &flaky, now);
        } else if counts[4] % 50 == 0 {
            client.link_closed(flaky.key.public(), now);
        }
        tally(&drain(&mut client), &mut counts);
        if let Some(next) = client.next_deadline_ms() {
            assert!(next > now, "an input at {now} left work due at {next}");
        }
    }

    let [announced, posed, opened, closed, steps] = counts;
    // Node 0 beats every 800 ms and node 1 every 5600 ms, plus early announces while walking.
    assert!(announced >= 60_000 / 800 + 60_000 / 5600, "{announced} announces");
    // The near peer alone takes eight poses a second.
    assert!(posed >= 60 * 8 + 60 * 4 + 60, "{posed} poses");
    // The silent peer times out every 17 s.
    assert!(closed >= 3 && opened >= 3, "{opened} opens, {closed} closes");
    // And the caller was never woken more often than there was work.
    assert!(steps <= announced + posed + opened + closed);
}

#[test]
fn the_same_inputs_always_give_the_same_outputs() {
    let run = || {
        let mut client = client(1);
        let others: Vec<DeviceIdentity> = (2..8).map(device).collect();
        let mut log = Vec::new();
        sign_in(&mut client, N0, T);
        sign_in(&mut client, N1, T);
        client.set_pose(pose_at(0.0), T);
        for (index, other) in others.iter().enumerate() {
            introduce(&mut client, NodeSlot(index as u16 % 2), other, true, index % 3 != 0, T);
        }
        for other in &others[..4] {
            join(&mut client, other, T + 1);
            client.link_datagram(other.key.public(), datagram(0, 10.0), T + 2);
        }
        log.extend(drain(&mut client));
        for step in 0..200u64 {
            let now = T + 3 + step * 37;
            client.set_pose(pose_at(step as f32 * 0.02), now);
            client.tick(now);
            log.extend(drain(&mut client));
        }
        client.node_disconnected(N1, T + 10_000);
        client.leave(T + 10_001);
        log.extend(drain(&mut client));
        log
    };
    let first = run();
    assert!(first.len() > 200);
    assert_eq!(first, run());
}
