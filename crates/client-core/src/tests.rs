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
fn a_position_that_is_not_finite_is_announced_to_no_node() {
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        for axis in 0..3 {
            let mut nowhere = pose_at(1.0);
            nowhere.position[axis] = bad;

            // As the first pose: a node would throw the client out for it, so nothing is sent
            // and nothing is due, as with no pose at all.
            let mut client = client(1);
            sign_in(&mut client, N0, T);
            drain(&mut client);
            client.set_pose(nowhere, T);
            assert_eq!(drain(&mut client), vec![], "{bad} on axis {axis}");
            assert_eq!(client.next_deadline_ms(), None);
            client.tick(T + 10 * HEARTBEAT);
            assert_eq!(drain(&mut client), vec![]);
            // The next pose that is somewhere is announced at once.
            client.set_pose(pose_at(3.0), T + 10 * HEARTBEAT + 1);
            assert_eq!(announces(&drain(&mut client)), vec![(N0, [3.0, 0.0, 0.0])]);

            // After a pose that was announced: neither the move nor the heartbeat is announced,
            // and a new session is not opened with it.
            client.set_pose(nowhere, T + 20 * HEARTBEAT);
            client.tick(T + 30 * HEARTBEAT);
            sign_in(&mut client, N1, T + 30 * HEARTBEAT);
            assert_eq!(announces(&drain(&mut client)), vec![], "{bad} on axis {axis}");
            assert_eq!(client.next_deadline_ms(), None);
        }
    }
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

#[test]
fn a_peer_introduced_with_both_flags_false_gets_a_link_and_the_slow_trickle() {
    // This is how a node keeps a visitor and its host introduced when neither was selected for
    // the other.
    let mut client = client(1);
    let peer = device(2);
    let key = peer.key.public();
    sign_in_with(&mut client, N0, QUIET, T);
    drain(&mut client);
    introduce(&mut client, N0, &peer, false, false, T);
    assert_eq!(
        drain(&mut client),
        [ClientOutput::OpenLink { peer: key, initiator: is_initiator(&client.key(), &key) }]
    );

    join(&mut client, &peer, T);
    client.set_pose(pose_at(0.0), T);
    client.link_datagram(key, datagram(0, 1.0), T + 1);
    drain(&mut client);
    let view = &client.peers()[0];
    assert_eq!((view.joined, view.receive, view.send), (true, false, false));
    let times = pose_times(&mut client, T + 1, T + 3000);
    assert_eq!(times.iter().map(|at| at - T).collect::<Vec<_>>(), vec![1000, 2000, 3000]);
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
    let config =
        ClientConfig { link_timeout_ms: 0, link_retry_ms: 0, announce_epsilon: 0.0, ..ClientConfig::default() };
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
// Bubbles
// ---------------------------------------------------------------------------------------------

fn bounds(min: [i32; 2], size: [u16; 2]) -> BubbleBounds {
    BubbleBounds { min, size, height: 8 }
}

fn bubble(host: &DeviceIdentity, bounds: BubbleBounds) -> Bubble {
    Bubble { host: host.key.public(), owner: host.id(), bounds, max_visitors: 16 }
}

fn list_bubbles(client: &mut Client, slot: NodeSlot, updates: Vec<Bubble>, gone: Vec<PeerKey>) {
    list_bubbles_at(client, slot, updates, gone, T);
}

fn list_bubbles_at(client: &mut Client, slot: NodeSlot, updates: Vec<Bubble>, gone: Vec<PeerKey>, now: u64) {
    client.node_received(slot, NodeToClient::Bubbles { updates, gone }, now);
}

fn seen(bubble: Bubble) -> ClientOutput {
    event(ClientEvent::BubbleSeen { bubble })
}

fn bubble_gone(host: &DeviceIdentity) -> ClientOutput {
    event(ClientEvent::BubbleGone { host: host.key.public() })
}

#[test]
fn a_listed_bubble_is_reported_when_it_is_new_and_when_it_changes() {
    let mut client = client(1);
    let host = device(2);
    sign_in(&mut client, N0, T);
    drain(&mut client);

    let first = bubble(&host, bounds([4, 4], [10, 10]));
    let grown = bubble(&host, bounds([4, 4], [20, 10]));
    list_bubbles(&mut client, N0, vec![first], vec![]);
    assert_eq!(drain(&mut client), [seen(first)]);
    list_bubbles(&mut client, N0, vec![first], vec![]);
    assert_eq!(drain(&mut client), [], "told the same again");
    list_bubbles(&mut client, N0, vec![grown], vec![]);
    assert_eq!(drain(&mut client), [seen(grown)]);
    assert_eq!(client.bubbles(), [grown]);

    list_bubbles(&mut client, N0, vec![], vec![host.key.public(), device(3).key.public()]);
    assert_eq!(drain(&mut client), [bubble_gone(&host)], "a host never seen is not reported gone");
    assert_eq!(client.bubbles(), []);
}

#[test]
fn a_bubble_named_in_both_lists_of_one_message_ends_up_gone() {
    let mut client = client(1);
    let host = device(2);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    let b = bubble(&host, bounds([4, 4], [10, 10]));
    list_bubbles(&mut client, N0, vec![b], vec![host.key.public()]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.bubbles(), []);
}

#[test]
fn bubbles_a_node_should_not_have_listed_are_ignored() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    let own = bubble(&device(1), bounds([4, 4], [10, 10]));
    let across_an_edge = bubble(&device(2), bounds([60, 4], [10, 10]));
    list_bubbles(&mut client, N0, vec![own, across_an_edge], vec![]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.bubbles(), []);
}

#[test]
fn a_bubble_is_gone_when_the_last_node_that_lists_it_is_lost() {
    let mut client = client(1);
    let (near, far) = (device(2), device(3));
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    drain(&mut client);

    let (of_near, of_far) = (bubble(&near, bounds([4, 4], [10, 10])), bubble(&far, bounds([70, 4], [10, 10])));
    list_bubbles(&mut client, N0, vec![of_near, of_far], vec![]);
    // The second node describes one of them differently: the lowest slot's word stands.
    let other_word = Bubble { max_visitors: 99, ..of_near };
    list_bubbles(&mut client, N1, vec![other_word], vec![]);
    assert_eq!(drain(&mut client), [seen(of_near), seen(of_far)]);

    client.node_disconnected(N0, T + 1);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&seen(other_word)), "{outputs:?}");
    assert!(outputs.contains(&bubble_gone(&far)), "{outputs:?}");
    assert!(!outputs.contains(&bubble_gone(&near)), "{outputs:?}");
    assert_eq!(client.bubbles(), [other_word]);

    client.node_disconnected(N1, T + 2);
    assert!(drain(&mut client).contains(&bubble_gone(&near)));
    assert_eq!(client.bubbles(), []);
}

// ---------------------------------------------------------------------------------------------
// Hosting
// ---------------------------------------------------------------------------------------------

/// The names the test nodes on slots 0 and 1 go by.
fn world() -> Vec<NodeId> {
    vec![challenge(N0).0, challenge(N1).0]
}

/// A box in a cell the node on `slot` arbitrates, out of the two test nodes. `nth` picks among
/// such cells.
fn bounds_owned_by(slot: NodeSlot, nth: usize) -> BubbleBounds {
    let owned = |x: &i32| cell_owner(mv_proto::Cell { x: *x, z: 0 }, &world()) == Some(challenge(slot).0);
    let x = (0..).filter(owned).nth(nth).expect("every node arbitrates some cell");
    bounds([x * 64 + 4, 4], [10, 10])
}

/// A client that knows the world, signed in to the node on slot 0, with no outputs pending.
fn host_client() -> Client {
    let mut client = client(1);
    client.set_world(world());
    sign_in(&mut client, N0, T);
    drain(&mut client);
    client
}

fn claim_sent(slot: NodeSlot, bounds: BubbleBounds) -> ClientOutput {
    ClientOutput::SendNode { node: slot, message: ClientToNode::Claim { bounds, max_visitors: 16 } }
}

fn release_sent(slot: NodeSlot) -> ClientOutput {
    ClientOutput::SendNode { node: slot, message: ClientToNode::Release }
}

fn grant(client: &mut Client, slot: NodeSlot, bounds: BubbleBounds) {
    client.node_received(slot, NodeToClient::Claimed { bounds }, T);
}

fn refuse(client: &mut Client, slot: NodeSlot, bounds: BubbleBounds) {
    client.node_received(slot, NodeToClient::ClaimRefused { bounds, reason: ClaimRefusal::Taken }, T);
}

fn live(bounds: BubbleBounds) -> ClientOutput {
    event(ClientEvent::BubbleLive { bounds })
}

fn refused(bounds: BubbleBounds, reason: ClaimRefusal) -> ClientOutput {
    event(ClientEvent::BubbleRefused { bounds, reason })
}

fn hosting(bounds: BubbleBounds, live: bool) -> Option<Hosting> {
    Some(Hosting { bounds, max_visitors: 16, live })
}

#[test]
fn a_claim_goes_to_the_node_that_arbitrates_the_cell_and_is_live_once_granted() {
    let mut client = host_client();
    sign_in(&mut client, N1, T);
    drain(&mut client);

    for slot in [N0, N1] {
        let b = bounds_owned_by(slot, 0);
        client.claim(b, 16, T);
        let outputs = drain(&mut client);
        assert_eq!(outputs.last(), Some(&claim_sent(slot, b)));
        assert_eq!(client.hosting(), hosting(b, false));
        grant(&mut client, slot, b);
        assert_eq!(drain(&mut client), [live(b)]);
        assert_eq!(client.hosting(), hosting(b, true));
    }
}

#[test]
fn a_claim_made_while_the_node_is_away_is_sent_when_it_is_signed_in() {
    let mut client = client(1);
    client.set_world(world());
    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.hosting(), hosting(b, false));

    // Signing in to a node that does not arbitrate the cell sends nothing.
    sign_in(&mut client, N1, T);
    assert!(
        !drain(&mut client)
            .iter()
            .any(|output| matches!(output, ClientOutput::SendNode { message: ClientToNode::Claim { .. }, .. }))
    );

    sign_in(&mut client, N0, T);
    assert_eq!(drain(&mut client).last(), Some(&claim_sent(N0, b)));
}

#[test]
fn bounds_no_node_could_grant_are_refused_without_asking() {
    let mut client = host_client();
    let bad = bounds([60, 4], [10, 10]);
    client.claim(bad, 16, T);
    assert_eq!(drain(&mut client), [refused(bad, ClaimRefusal::OutOfBounds)]);
    assert_eq!(client.hosting(), None);

    // Without the world's list nobody can say which node to ask.
    let mut lost = self::client(1);
    sign_in(&mut lost, N0, T);
    drain(&mut lost);
    let b = bounds([4, 4], [10, 10]);
    lost.claim(b, 16, T);
    assert_eq!(drain(&mut lost), [refused(b, ClaimRefusal::NotOwner)]);
    assert_eq!(lost.hosting(), None);
}

#[test]
fn a_refused_claim_leaves_nothing_and_is_not_asked_again() {
    let mut client = host_client();
    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    drain(&mut client);
    refuse(&mut client, N0, b);
    assert_eq!(drain(&mut client), [refused(b, ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), None);

    client.node_disconnected(N0, T + 1);
    sign_in(&mut client, N0, T + 2);
    assert!(!drain(&mut client).contains(&claim_sent(N0, b)));
}

#[test]
fn a_refused_change_leaves_the_bubble_as_it_was() {
    let mut client = host_client();
    let (held, wider) = (bounds_owned_by(N0, 0), BubbleBounds { size: [30, 10], ..bounds_owned_by(N0, 0) });
    client.claim(held, 16, T);
    grant(&mut client, N0, held);
    drain(&mut client);

    client.claim(wider, 16, T);
    assert_eq!(drain(&mut client), [claim_sent(N0, wider)]);
    assert_eq!(client.hosting(), hosting(wider, false));
    refuse(&mut client, N0, wider);
    assert_eq!(drain(&mut client), [refused(wider, ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), hosting(held, true));
}

#[test]
fn only_the_answer_to_the_newest_claim_is_reported() {
    let mut client = host_client();
    let first = bounds_owned_by(N0, 0);
    let second = BubbleBounds { size: [20, 10], ..first };
    let third = BubbleBounds { size: [30, 10], ..first };
    client.claim(first, 16, T);
    client.claim(second, 16, T);
    client.claim(third, 16, T);
    assert_eq!(drain(&mut client), [claim_sent(N0, first), claim_sent(N0, second), claim_sent(N0, third)]);

    grant(&mut client, N0, first);
    grant(&mut client, N0, second);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.hosting(), hosting(third, false));
    // The newest is refused: what the node still holds is the second.
    refuse(&mut client, N0, third);
    assert_eq!(drain(&mut client), [refused(third, ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), hosting(second, true));
}

#[test]
fn a_claim_the_node_holds_or_is_deciding_is_not_sent_again() {
    let mut client = host_client();
    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    client.claim(b, 16, T);
    assert_eq!(drain(&mut client), [claim_sent(N0, b)]);
    grant(&mut client, N0, b);
    client.claim(b, 16, T);
    assert_eq!(drain(&mut client), [live(b)]);

    // A new visitor cap is a new claim.
    client.claim(b, 4, T);
    let again = ClientToNode::Claim { bounds: b, max_visitors: 4 };
    assert_eq!(drain(&mut client), [ClientOutput::SendNode { node: N0, message: again }]);
    grant(&mut client, N0, b);
    assert_eq!(drain(&mut client), [live(b)]);
    assert_eq!(client.hosting(), Some(Hosting { bounds: b, max_visitors: 4, live: true }));
}

#[test]
fn a_release_gives_the_claim_up_and_late_answers_to_it_are_ignored() {
    let mut client = host_client();
    client.release(T);
    assert_eq!(drain(&mut client), [], "nothing to release");

    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    client.release(T);
    assert_eq!(drain(&mut client), [claim_sent(N0, b), release_sent(N0)]);
    assert_eq!(client.hosting(), None);
    // The node granted the claim before it read the release.
    grant(&mut client, N0, b);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.hosting(), None);

    // Claiming the same box again is a fresh claim.
    client.claim(b, 16, T);
    assert_eq!(drain(&mut client), [claim_sent(N0, b)]);
    grant(&mut client, N0, b);
    assert_eq!(drain(&mut client), [live(b)]);
    client.release(T);
    assert_eq!(drain(&mut client), [release_sent(N0)]);
}

#[test]
fn a_release_before_the_claim_was_ever_sent_sends_nothing() {
    let mut client = client(1);
    client.set_world(world());
    client.claim(bounds_owned_by(N0, 0), 16, T);
    client.release(T);
    sign_in(&mut client, N0, T);
    assert!(!drain(&mut client).iter().any(|output| {
        matches!(output, ClientOutput::SendNode { message: ClientToNode::Claim { .. } | ClientToNode::Release, .. })
    }));
}

#[test]
fn losing_the_node_suspends_a_live_bubble_and_signing_in_again_claims_it_again() {
    let mut client = host_client();
    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    grant(&mut client, N0, b);
    drain(&mut client);

    client.node_disconnected(N0, T + 1);
    assert!(drain(&mut client).contains(&event(ClientEvent::BubbleSuspended)));
    assert_eq!(client.hosting(), hosting(b, false));

    sign_in(&mut client, N0, T + 2);
    assert_eq!(drain(&mut client).last(), Some(&claim_sent(N0, b)));
    // Somebody took the ground meanwhile.
    refuse(&mut client, N0, b);
    assert_eq!(drain(&mut client), [refused(b, ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), None);
}

#[test]
fn losing_the_node_before_it_answered_suspends_nothing_and_the_claim_is_made_again() {
    let mut client = host_client();
    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    drain(&mut client);
    client.node_disconnected(N0, T + 1);
    assert!(!drain(&mut client).contains(&event(ClientEvent::BubbleSuspended)));
    sign_in(&mut client, N0, T + 2);
    assert_eq!(drain(&mut client).last(), Some(&claim_sent(N0, b)));
    grant(&mut client, N0, b);
    assert_eq!(drain(&mut client), [live(b)]);
}

#[test]
fn an_answer_to_a_claim_that_was_not_sent_is_a_protocol_error() {
    let lost = [
        event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
        ClientOutput::DisconnectNode { node: N0 },
    ];
    let b = bounds_owned_by(N0, 0);

    let mut client = host_client();
    grant(&mut client, N0, b);
    assert_eq!(drain(&mut client), lost);

    // An answer for other bounds than the oldest claim asked is one too.
    let mut client = host_client();
    client.claim(b, 16, T);
    drain(&mut client);
    refuse(&mut client, N0, BubbleBounds { height: 9, ..b });
    assert_eq!(drain(&mut client), lost);
}

#[test]
fn moving_to_a_cell_another_node_arbitrates_releases_the_old_claim_first() {
    let mut client = host_client();
    sign_in(&mut client, N1, T);
    let (old, new) = (bounds_owned_by(N0, 0), bounds_owned_by(N1, 0));
    client.claim(old, 16, T);
    grant(&mut client, N0, old);
    drain(&mut client);

    client.claim(new, 16, T);
    assert_eq!(drain(&mut client), [release_sent(N0), claim_sent(N1, new)]);
    assert_eq!(client.hosting(), hosting(new, false));
    refuse(&mut client, N1, new);
    assert_eq!(drain(&mut client), [refused(new, ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), None, "the old claim was given up to make the new one");
}

#[test]
fn moving_within_one_nodes_cells_is_one_claim() {
    let mut client = host_client();
    let (old, new) = (bounds_owned_by(N0, 0), bounds_owned_by(N0, 1));
    client.claim(old, 16, T);
    grant(&mut client, N0, old);
    drain(&mut client);
    client.claim(new, 16, T);
    assert_eq!(drain(&mut client), [claim_sent(N0, new)]);
    grant(&mut client, N0, new);
    assert_eq!(drain(&mut client), [live(new)]);
}

#[test]
fn bubble_news_before_welcome_is_a_protocol_error() {
    let b = bounds([4, 4], [10, 10]);
    let early = [
        NodeToClient::Bubbles { updates: vec![], gone: vec![] },
        NodeToClient::Claimed { bounds: b },
        NodeToClient::ClaimRefused { bounds: b, reason: ClaimRefusal::Taken },
    ];
    for message in early {
        let mut client = client(1);
        client.node_connected(N0, challenge(N0).0, T);
        client.node_received(N0, message, T);
        assert_eq!(
            drain(&mut client),
            [
                event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
                ClientOutput::DisconnectNode { node: N0 },
            ]
        );
    }
}

#[test]
fn leaving_reports_every_bubble_gone_and_keeps_what_the_client_wants_to_host() {
    let mut client = host_client();
    let host = device(2);
    let (mine, theirs) = (bounds_owned_by(N0, 0), bubble(&host, bounds_owned_by(N0, 1)));
    client.claim(mine, 16, T);
    grant(&mut client, N0, mine);
    list_bubbles(&mut client, N0, vec![theirs], vec![]);
    drain(&mut client);

    client.leave(T + 1);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&bubble_gone(&host)), "{outputs:?}");
    assert_eq!(client.bubbles(), []);
    assert_eq!(client.hosting(), hosting(mine, false));

    sign_in(&mut client, N0, T + 2);
    assert_eq!(drain(&mut client).last(), Some(&claim_sent(N0, mine)));
}

#[test]
fn losing_the_node_while_a_change_to_a_live_bubble_is_unanswered_suspends_the_bubble() {
    let held = bounds_owned_by(N0, 0);
    let wider = BubbleBounds { size: [30, 10], ..held };
    // A change of the box, and a change of the visitor cap alone.
    for (bounds, max_visitors) in [(wider, 16), (held, 4)] {
        let mut client = host_client();
        client.claim(held, 16, T);
        grant(&mut client, N0, held);
        client.claim(bounds, max_visitors, T);
        drain(&mut client);
        let changed = Some(Hosting { bounds, max_visitors, live: false });
        assert_eq!(client.hosting(), changed);

        // The node held the bubble as it was, and that is lost with the connection.
        client.node_disconnected(N0, T + 1);
        assert_eq!(
            drain(&mut client),
            [
                event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected }),
                event(ClientEvent::BubbleSuspended),
            ]
        );
        assert_eq!(client.hosting(), changed);

        // What the client claims again is the change. Refused now, it leaves nothing: no node
        // holds the bubble as it was any more.
        sign_in(&mut client, N0, T + 2);
        let again = ClientToNode::Claim { bounds, max_visitors };
        assert_eq!(drain(&mut client).last(), Some(&ClientOutput::SendNode { node: N0, message: again }));
        refuse(&mut client, N0, bounds);
        assert_eq!(drain(&mut client), [refused(bounds, ClaimRefusal::Taken)]);
        assert_eq!(client.hosting(), None);
    }
}

#[test]
fn losing_a_node_that_holds_no_claim_for_the_client_any_more_suspends_nothing() {
    let suspended = event(ClientEvent::BubbleSuspended);
    let (old, new) = (bounds_owned_by(N0, 0), bounds_owned_by(N1, 0));

    // Released.
    let mut client = host_client();
    client.claim(old, 16, T);
    grant(&mut client, N0, old);
    client.release(T);
    client.node_disconnected(N0, T + 1);
    assert!(!drain(&mut client).contains(&suspended));

    // Moved to a cell another node arbitrates, which releases what the first node held.
    let mut client = host_client();
    sign_in(&mut client, N1, T);
    client.claim(old, 16, T);
    grant(&mut client, N0, old);
    client.claim(new, 16, T);
    client.node_disconnected(N0, T + 1);
    assert!(!drain(&mut client).contains(&suspended));
    assert_eq!(client.hosting(), hosting(new, false));
}

#[test]
fn a_claim_made_again_after_a_release_the_node_has_not_answered_yet_is_sent_again() {
    let mut client = host_client();
    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    client.release(T);
    client.claim(b, 16, T);
    assert_eq!(drain(&mut client), [claim_sent(N0, b), release_sent(N0), claim_sent(N0, b)]);

    // The first answer is to the claim that was released, which the node has dropped again by
    // now. The second is to the claim that stands.
    grant(&mut client, N0, b);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.hosting(), hosting(b, false));
    grant(&mut client, N0, b);
    assert_eq!(drain(&mut client), [live(b)]);
    assert_eq!(client.hosting(), hosting(b, true));
}

#[test]
fn a_claim_made_while_the_node_is_still_signing_in_waits_for_its_welcome() {
    let mut client = client(1);
    client.set_world(world());
    let b = bounds_owned_by(N0, 0);
    let (node, nonce) = challenge(N0);
    let claims = |outputs: Vec<ClientOutput>| -> Vec<ClientOutput> {
        let is_claim = |output: &ClientOutput| {
            matches!(output, ClientOutput::SendNode { message: ClientToNode::Claim { .. }, .. })
        };
        outputs.into_iter().filter(is_claim).collect()
    };

    client.node_connected(N0, node, T);
    client.claim(b, 16, T);
    assert_eq!(claims(drain(&mut client)), [], "connected, and not challenged yet");
    client.node_received(N0, NodeToClient::Challenge { node, nonce }, T);
    client.claim(b, 16, T);
    assert_eq!(claims(drain(&mut client)), [], "auth is sent, and the node has not welcomed it yet");

    client.node_received(N0, NodeToClient::Welcome(PARAMS), T);
    assert_eq!(claims(drain(&mut client)), [claim_sent(N0, b)], "once, after the welcome");
}

// ---------------------------------------------------------------------------------------------
// Visiting
// ---------------------------------------------------------------------------------------------

/// A box whose nearest wall is 20 m along x from where these tests start: `standing_at(x)` is
/// `20 - x` away from it, or inside.
fn box_ahead() -> BubbleBounds {
    bounds([20, 2], [10, 10])
}

/// A pose at `x`, level with the middle of `box_ahead`.
fn standing_at(x: f32) -> Pose {
    standing_on(x, 7.0)
}

/// A pose on the ground at `x` and `z`.
fn standing_on(x: f32, z: f32) -> Pose {
    Pose { position: [x, 0.0, z], ..pose_at(x) }
}

/// Session rules under which no announce falls due for a long time, so that the client's next
/// deadline is about its visits. The heartbeat is 80 seconds.
const QUIET: SessionParams =
    SessionParams { announce_min_interval_ms: 100, announce_max_interval_ms: 100_000, session_ttl_ms: 300_000 };

fn visit_sent(slot: NodeSlot, host: &DeviceIdentity) -> ClientOutput {
    ClientOutput::SendNode { node: slot, message: ClientToNode::Visit { host: host.key.public() } }
}

fn leave_sent(slot: NodeSlot, host: &DeviceIdentity) -> ClientOutput {
    ClientOutput::SendNode { node: slot, message: ClientToNode::Leave { host: host.key.public() } }
}

fn visit_started(host: &DeviceIdentity) -> ClientOutput {
    event(ClientEvent::VisitStarted { host: host.key.public() })
}

fn visit_refused(host: &DeviceIdentity, reason: VisitRefusal) -> ClientOutput {
    event(ClientEvent::VisitRefused { host: host.key.public(), reason })
}

fn visit_over(host: &DeviceIdentity) -> ClientOutput {
    event(ClientEvent::VisitOver { host: host.key.public() })
}

fn admit(client: &mut Client, slot: NodeSlot, host: &DeviceIdentity, now: u64) {
    client.node_received(slot, NodeToClient::Visiting { host: host.key.public() }, now);
}

fn turn_away(client: &mut Client, slot: NodeSlot, host: &DeviceIdentity, reason: VisitRefusal, now: u64) {
    client.node_received(slot, NodeToClient::VisitRefused { host: host.key.public(), reason }, now);
}

fn end_visit(client: &mut Client, slot: NodeSlot, host: &DeviceIdentity, now: u64) {
    client.node_received(slot, NodeToClient::VisitEnded { host: host.key.public() }, now);
}

/// What the client did about visits and visitors, leaving out announces, poses and the rest.
fn about_visits(client: &mut Client) -> Vec<ClientOutput> {
    let wanted = |output: &ClientOutput| {
        matches!(
            output,
            ClientOutput::SendNode { message: ClientToNode::Visit { .. } | ClientToNode::Leave { .. }, .. }
                | ClientOutput::Event(
                    ClientEvent::VisitStarted { .. }
                        | ClientEvent::VisitRefused { .. }
                        | ClientEvent::VisitOver { .. }
                        | ClientEvent::VisitorJoined { .. }
                        | ClientEvent::VisitorLeft { .. }
                )
        )
    };
    drain(client).into_iter().filter(wanted).collect()
}

/// Moves the avatar to `x` and returns what the client did about visits.
fn walk(client: &mut Client, x: f32, now: u64) -> Vec<ClientOutput> {
    client.set_pose(standing_at(x), now);
    about_visits(client)
}

fn status(client: &Client, host: &DeviceIdentity) -> Option<VisitStatus> {
    client.visits().into_iter().find(|visit| visit.host == host.key.public()).map(|visit| visit.status)
}

/// Admits the client to every visit among `asked`, in the order it asked for them.
fn admit_all(client: &mut Client, asked: &[ClientOutput], now: u64) {
    for output in asked {
        if let ClientOutput::SendNode { node, message: ClientToNode::Visit { host } } = output {
            client.node_received(*node, NodeToClient::Visiting { host: *host }, now);
        }
    }
}

/// Checks that `outputs` are the `expected` ones in whatever order: where several hosts are
/// served at once, they are served in the order of their keys.
#[track_caller]
fn assert_same(outputs: &[ClientOutput], expected: &[ClientOutput]) {
    let all_there = expected.iter().all(|output| outputs.contains(output));
    assert!(outputs.len() == expected.len() && all_there, "expected {expected:?} in any order, got {outputs:?}");
}

/// A client signed in to the node on slot 0, standing at the origin, told of `host`'s bubble in
/// `box_ahead`, with no outputs pending.
fn client_near_a_bubble(host: &DeviceIdentity) -> Client {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(0.0), T);
    list_bubbles(&mut client, N0, vec![bubble(host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), []);
    client
}

/// The same client, walked up to the bubble and admitted to it.
fn client_on_a_visit(host: &DeviceIdentity) -> Client {
    let mut client = client_near_a_bubble(host);
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, host)]);
    admit(&mut client, N0, host, T);
    assert_eq!(about_visits(&mut client), [visit_started(host)]);
    client
}

#[test]
fn the_client_asks_to_visit_a_bubble_it_comes_near_and_leaves_it_when_it_goes_away() {
    let host = device(2);
    let mut client = client_near_a_bubble(&host);

    // Eight metres from the box is near enough, a little more is not.
    assert_eq!(walk(&mut client, 11.9, T + 100), []);
    assert_eq!(client.visits(), []);
    assert_eq!(walk(&mut client, 12.0, T + 200), [visit_sent(N0, &host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
    assert_eq!(walk(&mut client, 13.0, T + 300), [], "asked once");

    admit(&mut client, N0, &host, T + 400);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));

    // Inside, and back out to twelve metres: still visiting. A little further: gone.
    assert_eq!(walk(&mut client, 25.0, T + 500), []);
    assert_eq!(walk(&mut client, 8.0, T + 600), []);
    assert_eq!(walk(&mut client, 7.9, T + 700), [leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(client.visits(), []);

    // Having left, it must come within eight metres again. (Long enough after it last asked: see
    // the tests of that further down.)
    assert_eq!(walk(&mut client, 10.0, T + 6_000), []);
    assert_eq!(client.visits(), []);
    assert_eq!(walk(&mut client, 12.5, T + 6_100), [visit_sent(N0, &host)]);
}

#[test]
fn a_bubble_that_appears_where_the_avatar_stands_is_asked_for_at_once() {
    let host = device(2);
    let mut client = client(1);
    sign_in(&mut client, N0, T);

    // Without a pose the client is nowhere, and near nothing.
    list_bubbles(&mut client, N0, vec![bubble(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), []);
    list_bubbles(&mut client, N0, vec![], vec![host.key.public()]);

    assert_eq!(walk(&mut client, 25.0, T), []);
    list_bubbles(&mut client, N0, vec![bubble(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
}

#[test]
fn a_refused_visit_is_asked_for_again_at_the_retry_time_and_reported_when_the_reason_changes() {
    let host = device(2);
    let mut client = client_near_a_bubble(&host);
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);

    turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 100);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Full)));

    // Nothing more until five seconds after the refusal, whatever the avatar does nearby.
    assert_eq!(walk(&mut client, 16.0, T + 2_000), []);
    client.tick(T + 5_099);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 5_100);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Full)));

    // The same refusal again is not news; another reason is.
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 5_200);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 10_200);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    turn_away(&mut client, N0, &host, VisitRefusal::TooMany, T + 10_300);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::TooMany)]);

    // And when there is room, the visit starts.
    client.tick(T + 15_300);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    admit(&mut client, N0, &host, T + 15_400);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));
}

#[test]
fn the_retry_of_a_refused_visit_is_a_deadline() {
    let host = device(2);
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    client.set_pose(standing_at(15.0), T);
    assert_eq!(client.next_deadline_ms(), Some(T + 80_000), "nothing but the heartbeat");
    list_bubbles(&mut client, N0, vec![bubble(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);

    // The retry time counts from the refusal, not from the visit that was refused.
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 100);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)]);
    assert_eq!(client.next_deadline_ms(), Some(T + 5_100));
    client.tick(T + 5_100);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    assert_eq!(client.next_deadline_ms(), Some(T + 10_100));
}

#[test]
fn walking_away_from_a_refused_visit_ends_it_without_a_leave() {
    let host = device(2);
    let mut client = client_near_a_bubble(&host);
    walk(&mut client, 15.0, T);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
    about_visits(&mut client);

    assert_eq!(walk(&mut client, 0.0, T + 100), [visit_over(&host)]);
    assert_eq!(client.visits(), []);
    client.tick(T + 10_000);
    assert_eq!(about_visits(&mut client), []);
}

#[test]
fn a_visit_the_node_ends_is_over_and_asked_for_again_later() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);

    // Nothing is asked now: the client waits, and asks again by itself.
    end_visit(&mut client, N0, &host, T + 100);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    end_visit(&mut client, N0, &host, T + 200);
    assert_eq!(about_visits(&mut client), [], "told twice");

    client.tick(T + 5_099);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    client.tick(T + 5_100);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking), "a visit is on the wire");

    // An end that matches no visit the client is on is ignored: here, one still being asked for,
    // and one for a bubble it never went near.
    end_visit(&mut client, N0, &host, T + 5_200);
    end_visit(&mut client, N0, &device(3), T + 5_200);
    assert_eq!(about_visits(&mut client), []);
    admit(&mut client, N0, &host, T + 5_300);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
}

#[test]
fn an_answer_to_a_visit_the_client_has_left_since_is_dropped() {
    let host = device(2);
    let mut client = client_near_a_bubble(&host);

    // Near, away and near again before a slow node has answered anything.
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);
    assert_eq!(walk(&mut client, 0.0, T + 100), [leave_sent(N0, &host)], "it was told nothing, so nothing is over");
    assert_eq!(walk(&mut client, 15.0, T + 5_000), [visit_sent(N0, &host)]);

    // The first answer is for the visit it left; the node has ended that one by now.
    admit(&mut client, N0, &host, T + 5_100);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
    admit(&mut client, N0, &host, T + 5_200);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);

    // The same when it has gone for good.
    let mut client = client_near_a_bubble(&host);
    walk(&mut client, 15.0, T);
    walk(&mut client, 0.0, T + 100);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 200);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(client.visits(), []);
}

#[test]
fn an_answer_to_a_visit_that_was_not_asked_for_is_a_protocol_error() {
    let (host, other) = (device(2), device(3));
    let lost = [
        event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
        ClientOutput::DisconnectNode { node: N0 },
    ];

    // No visit was asked for at all.
    let mut client = client_near_a_bubble(&host);
    drain(&mut client);
    admit(&mut client, N0, &host, T);
    assert_eq!(drain(&mut client)[..2], lost);

    // One was, and the answer names another host.
    let mut client = client_near_a_bubble(&host);
    walk(&mut client, 15.0, T);
    turn_away(&mut client, N0, &other, VisitRefusal::Full, T);
    assert_eq!(drain(&mut client)[..2], lost);

    // Each visit is answered once.
    let mut client = client_on_a_visit(&host);
    admit(&mut client, N0, &host, T);
    let outputs = drain(&mut client);
    assert_eq!(outputs[..2], lost);
    assert!(outputs.contains(&visit_over(&host)), "{outputs:?}");
}

#[test]
fn near_more_bubbles_than_it_may_visit_the_client_visits_the_nearest() {
    let hosts = [device(2), device(3), device(4)];
    let mut client = Client::new(ClientConfig { max_visits: 2, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(0.0), T);
    // Three boxes in a row along x: 2 to 6, 10 to 14 and 18 to 22. From the origin they are 2,
    // 10 and 18 m away.
    let boxes: Vec<Bubble> = (0..3).map(|n| bubble(&hosts[n], bounds([2 + 8 * n as i32, 5], [4, 4]))).collect();
    list_bubbles(&mut client, N0, boxes, vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &hosts[0])]);
    admit(&mut client, N0, &hosts[0], T);

    // At x = 8 they are 2, 2 and 10 m away: the first two.
    assert_eq!(walk(&mut client, 8.0, T + 100), [visit_started(&hosts[0]), visit_sent(N0, &hosts[1])]);
    admit(&mut client, N0, &hosts[1], T + 100);
    // At x = 13 they are 7, 0 and 5 m away. The third is nearer than the first, but not by the
    // four metres a visit the client holds counts nearer than it is.
    assert_eq!(walk(&mut client, 13.0, T + 200), [visit_started(&hosts[1])]);
    // At x = 16 they are 10, 2 and 2 m away: the first is left for the third, although it is
    // within reach.
    assert_eq!(
        walk(&mut client, 16.0, T + 300),
        [leave_sent(N0, &hosts[0]), visit_over(&hosts[0]), visit_sent(N0, &hosts[2])]
    );
    assert_eq!(client.visits().len(), 2);

    // A client set to visit nothing asks for nothing.
    let mut loner = Client::new(ClientConfig { max_visits: 0, ..ClientConfig::default() }, device(1));
    sign_in(&mut loner, N0, T);
    loner.set_pose(standing_at(25.0), T);
    list_bubbles(&mut loner, N0, vec![bubble(&hosts[0], box_ahead())], vec![]);
    assert_eq!(about_visits(&mut loner), []);
}

#[test]
fn a_bubble_that_is_gone_ends_the_visit_to_it() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    list_bubbles(&mut client, N0, vec![], vec![host.key.public()]);
    assert_eq!(drain(&mut client), [bubble_gone(&host), leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(client.visits(), []);

    // The node's own word that the visit ended, which follows, changes nothing.
    end_visit(&mut client, N0, &host, T);
    assert_eq!(drain(&mut client), []);
}

#[test]
fn a_visit_ends_with_the_node_it_was_asked_of_and_is_asked_of_another_that_lists_the_bubble() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    sign_in(&mut client, N1, T);
    list_bubbles(&mut client, N1, vec![bubble(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), [], "one visit, asked of the lowest slot");

    // The other node is asked when the host may be asked again: five seconds after the client
    // last asked for it.
    client.node_disconnected(N0, T + 100);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    client.tick(T + 4_999);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 5_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &host)]);
    admit(&mut client, N1, &host, T + 5_100);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);

    // With no other node to ask, the bubble is gone and so is the visit.
    client.node_disconnected(N1, T + 5_200);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&bubble_gone(&host)) && outputs.contains(&visit_over(&host)), "{outputs:?}");
    assert_eq!(client.visits(), []);
}

#[test]
fn a_host_learns_its_visitors_from_the_node_that_holds_its_claim() {
    let mut client = host_client();
    let (a, b) = (device(2).key.public(), device(3).key.public());
    let joined = |peer| event(ClientEvent::VisitorJoined { peer });
    let left = |peer| event(ClientEvent::VisitorLeft { peer });
    let join = |client: &mut Client, peer| client.node_received(N0, NodeToClient::VisitorJoined { peer }, T);
    let leave = |client: &mut Client, peer| client.node_received(N0, NodeToClient::VisitorLeft { peer }, T);

    // Before the node holds a claim there is nothing to visit.
    join(&mut client, a);
    assert_eq!(drain(&mut client), []);

    let mine = bounds_owned_by(N0, 0);
    client.claim(mine, 16, T);
    grant(&mut client, N0, mine);
    drain(&mut client);
    join(&mut client, b);
    join(&mut client, a);
    join(&mut client, a);
    assert_eq!(drain(&mut client), [joined(b), joined(a)]);
    let mut sorted = [a, b];
    sorted.sort();
    assert_eq!(client.visitors(), sorted);

    leave(&mut client, b);
    leave(&mut client, b);
    assert_eq!(drain(&mut client), [left(b)]);

    // Visitors stay through a change of the claim, and go with a release.
    let grown = BubbleBounds { size: [12, 12], ..mine };
    client.claim(grown, 16, T);
    grant(&mut client, N0, grown);
    assert_eq!(client.visitors(), [a]);
    drain(&mut client);
    client.release(T);
    assert_eq!(drain(&mut client), [release_sent(N0), left(a)]);
    assert_eq!(client.visitors(), []);

    // A visitor the node admitted before it heard the release is not one.
    join(&mut client, b);
    assert_eq!(drain(&mut client), []);
}

#[test]
fn a_hosts_visitors_are_gone_when_the_node_that_holds_its_claim_is_lost() {
    let mut client = host_client();
    let visitor = device(2).key.public();
    let mine = bounds_owned_by(N0, 0);
    client.claim(mine, 16, T);
    grant(&mut client, N0, mine);
    client.node_received(N0, NodeToClient::VisitorJoined { peer: visitor }, T);
    drain(&mut client);

    client.node_disconnected(N0, T + 1);
    assert_eq!(
        drain(&mut client),
        [
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected }),
            event(ClientEvent::VisitorLeft { peer: visitor }),
            event(ClientEvent::BubbleSuspended),
        ]
    );
    assert_eq!(client.visitors(), []);
}

#[test]
fn leaving_reports_every_visit_over_and_every_visitor_left() {
    let mut client = host_client();
    let (host, visitor) = (device(2), device(3).key.public());
    let (mine, theirs) = (bounds_owned_by(N0, 0), bounds_owned_by(N0, 1));
    client.claim(mine, 16, T);
    grant(&mut client, N0, mine);
    client.node_received(N0, NodeToClient::VisitorJoined { peer: visitor }, T);
    client.set_pose(standing_on(theirs.min[0] as f32 + 5.0, 9.0), T);
    list_bubbles(&mut client, N0, vec![bubble(&host, theirs)], vec![]);
    admit(&mut client, N0, &host, T);
    drain(&mut client);

    client.leave(T + 1);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&visit_over(&host)), "{outputs:?}");
    assert!(outputs.contains(&event(ClientEvent::VisitorLeft { peer: visitor })), "{outputs:?}");
    assert_eq!((client.visits(), client.visitors()), (vec![], vec![]));

    // Signed in again and told of the bubble again, it asks again: not at once, because it has
    // not forgotten when it last asked this host.
    sign_in(&mut client, N0, T + 2);
    list_bubbles_at(&mut client, N0, vec![bubble(&host, theirs)], vec![], T + 3);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    client.tick(T + 5_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
}

#[test]
fn visit_news_before_welcome_is_a_protocol_error() {
    let peer = device(2).key.public();
    let early = [
        NodeToClient::Visiting { host: peer },
        NodeToClient::VisitRefused { host: peer, reason: VisitRefusal::Full },
        NodeToClient::VisitEnded { host: peer },
        NodeToClient::VisitorJoined { peer },
        NodeToClient::VisitorLeft { peer },
    ];
    for message in early {
        let mut client = client(1);
        client.node_connected(N0, challenge(N0).0, T);
        client.node_received(N0, message, T);
        assert_eq!(
            drain(&mut client),
            [
                event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
                ClientOutput::DisconnectNode { node: N0 },
            ]
        );
    }
}

#[test]
fn a_visit_that_is_asked_for_refused_or_waiting_is_kept_out_to_the_leave_distance_like_one_that_started() {
    let host = device(2);

    // Still being asked for: back out to twelve metres from the box and nothing changes.
    let mut client = client_near_a_bubble(&host);
    assert_eq!(walk(&mut client, 12.0, T), [visit_sent(N0, &host)]);
    assert_eq!(walk(&mut client, 8.0, T + 100), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
    assert_eq!(walk(&mut client, 7.9, T + 200), [leave_sent(N0, &host)]);

    // Refused and waiting to ask again: the same, and the retry still comes.
    let mut client = client_near_a_bubble(&host);
    walk(&mut client, 12.0, T);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)]);
    assert_eq!(walk(&mut client, 8.0, T + 100), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Full)));
    client.tick(T + 5_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);

    // Waiting because it asked this host a moment ago: the same.
    let mut client = client_near_a_bubble(&host);
    walk(&mut client, 12.0, T);
    walk(&mut client, 0.0, T + 100);
    assert_eq!(walk(&mut client, 12.0, T + 200), []);
    assert_eq!(walk(&mut client, 8.0, T + 300), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    assert_eq!(walk(&mut client, 7.9, T + 400), []);
    assert_eq!(client.visits(), []);
}

#[test]
fn a_leave_distance_shorter_than_the_enter_distance_counts_as_the_enter_distance() {
    let host = device(2);
    let config = ClientConfig { visit_enter_m: 8.0, visit_leave_m: 3.0, ..ClientConfig::default() };
    let mut client = Client::new(config, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(0.0), T);
    list_bubbles(&mut client, N0, vec![bubble(&host, box_ahead())], vec![]);

    // Were the visit left at three metres, it would be left as soon as it is asked for at eight.
    assert_eq!(walk(&mut client, 12.0, T), [visit_sent(N0, &host)]);
    assert_eq!(walk(&mut client, 12.0, T + 100), []);
    assert_eq!(walk(&mut client, 11.9, T + 200), [leave_sent(N0, &host)]);
}

#[test]
fn a_client_set_to_visit_more_bubbles_than_a_node_allows_visits_no_more_than_that() {
    use mv_proto::MAX_VISITS;
    let mut client = Client::new(ClientConfig { max_visits: MAX_VISITS + 4, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(30.0), T);
    // Two more bubbles than a node lets one peer visit, in two rows of small boxes either side of
    // the avatar, every one of them less than five metres away.
    let hosts: Vec<DeviceIdentity> = (2..).map(device).take(MAX_VISITS + 2).collect();
    let boxes: Vec<Bubble> = hosts
        .iter()
        .enumerate()
        .map(|(n, host)| {
            let (column, row) = ((n % 5) as i32, (n / 5) as i32);
            bubble(host, bounds([26 + 2 * column, 4 + 5 * row], [1, 1]))
        })
        .collect();
    list_bubbles(&mut client, N0, boxes, vec![]);
    let asked = about_visits(&mut client);
    assert_eq!(asked.len(), MAX_VISITS, "{asked:?}");
    assert_eq!(client.visits().len(), MAX_VISITS);
}

#[test]
fn a_visit_is_asked_of_the_node_on_the_lowest_slot_that_lists_the_bubble() {
    let host = device(2);
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    client.set_pose(standing_at(0.0), T);
    // Both nodes list it before the avatar comes near, the higher slot first.
    list_bubbles(&mut client, N1, vec![bubble(&host, box_ahead())], vec![]);
    list_bubbles(&mut client, N0, vec![bubble(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), []);

    assert_eq!(walk(&mut client, 15.0, T + 100), [visit_sent(N0, &host)]);
    admit(&mut client, N0, &host, T + 200);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
}

#[test]
fn a_visit_that_started_after_a_refusal_no_longer_counts_as_refused_once_the_node_ends_it() {
    let host = device(2);
    let mut client = client_near_a_bubble(&host);
    walk(&mut client, 15.0, T);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
    client.tick(T + 5_000);
    admit(&mut client, N0, &host, T + 5_100);
    assert_eq!(
        about_visits(&mut client),
        [visit_refused(&host, VisitRefusal::Full), visit_sent(N0, &host), visit_started(&host)]
    );

    // The node ends the visit: it is over, and the client waits to ask again. The old refusal is
    // not what the application was last told.
    end_visit(&mut client, N0, &host, T + 6_000);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));

    // Refused again, for the reason it was refused before the visit: that is news again.
    client.tick(T + 11_000);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 11_100);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host), visit_refused(&host, VisitRefusal::Full)]);

    // The same from the start, and this time the avatar walks away while the client waits to ask
    // again: the application has heard the visit is over, and does not hear it twice.
    let mut client = client_near_a_bubble(&host);
    walk(&mut client, 15.0, T);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
    client.tick(T + 5_000);
    admit(&mut client, N0, &host, T + 5_100);
    end_visit(&mut client, N0, &host, T + 6_000);
    about_visits(&mut client);
    assert_eq!(walk(&mut client, 0.0, T + 6_100), []);
    assert_eq!(client.visits(), []);
}

#[test]
fn losing_a_node_leaves_the_visits_asked_of_other_nodes_alone() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    sign_in(&mut client, N1, T);
    drain(&mut client);

    client.node_disconnected(N1, T + 100);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));
}

#[test]
fn losing_the_node_ends_a_visit_that_was_refused_and_waits_to_ask_again() {
    let host = device(2);
    let mut client = client_near_a_bubble(&host);
    walk(&mut client, 15.0, T);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)]);

    client.node_disconnected(N0, T + 100);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(client.visits(), []);
}

#[test]
fn an_avatar_that_sways_between_bubbles_equally_far_away_keeps_the_visits_it_holds() {
    // Five boxes of a metre with streets as narrow as they may be: one in the middle and one on
    // each side of it. The client may visit four of them.
    let hosts: Vec<DeviceIdentity> = (2..7).map(device).collect();
    let [middle, right, left, up, down] = &hosts[..] else { panic!("five hosts") };
    let boxes = vec![
        bubble(middle, bounds([10, 10], [1, 1])),
        bubble(right, bounds([15, 10], [1, 1])),
        bubble(left, bounds([5, 10], [1, 1])),
        bubble(up, bounds([10, 15], [1, 1])),
        bubble(down, bounds([10, 5], [1, 1])),
    ];
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    // In the middle box, a centimetre right of its centre: the box on the left is the farthest,
    // by two centimetres.
    client.set_pose(standing_on(10.51, 10.5), T);
    list_bubbles(&mut client, N0, boxes, vec![]);
    let asked = about_visits(&mut client);
    assert_same(&asked, &[visit_sent(N0, middle), visit_sent(N0, right), visit_sent(N0, up), visit_sent(N0, down)]);
    admit_all(&mut client, &asked, T);
    assert_eq!(about_visits(&mut client).len(), 4, "four visits started");

    // Swaying a centimetre either side of the centre, the boxes on the left and on the right
    // keep changing places as the farthest. Nothing is left and nothing is asked for.
    for step in 0..20 {
        let x = if step % 2 == 0 { 10.49 } else { 10.51 };
        client.set_pose(standing_on(x, 10.5), T + 100 + step * 50);
        assert_eq!(about_visits(&mut client), [], "at step {step}");
    }

    // Three and a half metres to the left, the box there is a metre away and the one on the
    // right eight: that is clearly nearer, and the visit on the right makes way.
    client.set_pose(standing_on(7.0, 10.5), T + 2_000);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, right), visit_over(right), visit_sent(N0, left)]);
}

#[test]
fn only_a_visit_the_client_holds_has_an_advantage_over_a_bubble_that_comes_nearer() {
    let (first, second) = (device(2), device(3));
    // Two boxes along x, 2 to 6 and 10 to 14, and a client that visits one bubble at a time. It
    // starts 1.9 m from the first and 2.1 m from the second, and then steps 20 cm towards the
    // second.
    let asked_the_first = || {
        let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
        sign_in(&mut client, N0, T);
        client.set_pose(standing_at(7.9), T);
        let boxes = vec![bubble(&first, bounds([2, 5], [4, 4])), bubble(&second, bounds([10, 5], [4, 4]))];
        list_bubbles(&mut client, N0, boxes, vec![]);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &first)]);
        client
    };

    // Asked for and not answered yet: held. Refused there, it gives the place up at once to the
    // bubble that may admit the client.
    let mut client = asked_the_first();
    assert_eq!(walk(&mut client, 8.1, T + 100), []);
    turn_away(&mut client, N0, &first, VisitRefusal::Full, T + 200);
    assert_eq!(
        about_visits(&mut client),
        [visit_refused(&first, VisitRefusal::Full), visit_over(&first), visit_sent(N0, &second)]
    );

    // Admitted: held. Ended by the node there, it gives the place up at once as well.
    let mut client = asked_the_first();
    admit(&mut client, N0, &first, T);
    assert_eq!(about_visits(&mut client), [visit_started(&first)]);
    assert_eq!(walk(&mut client, 8.1, T + 100), []);
    end_visit(&mut client, N0, &first, T + 200);
    assert_eq!(about_visits(&mut client), [visit_over(&first), visit_sent(N0, &second)]);
    assert_eq!(client.visits(), [VisitView { host: second.key.public(), status: VisitStatus::Asking }]);

    // Refused while it is the nearest, it waits to ask again, and gives the place up with the
    // step.
    let mut client = asked_the_first();
    turn_away(&mut client, N0, &first, VisitRefusal::Full, T);
    assert_eq!(about_visits(&mut client), [visit_refused(&first, VisitRefusal::Full)]);
    assert_eq!(walk(&mut client, 8.1, T + 100), [visit_over(&first), visit_sent(N0, &second)]);
}

#[test]
fn a_refused_visit_keeps_its_place_for_as_long_as_it_is_the_nearer() {
    let (full, free) = (device(2), device(3));
    // Two boxes along x, 2 to 6 and 10 to 14, and a client that visits one bubble at a time,
    // standing 1.9 m from the first and 2.1 m from the second.
    let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(7.9), T);
    let boxes = vec![bubble(&full, bounds([2, 5], [4, 4])), bubble(&free, bounds([10, 5], [4, 4]))];
    list_bubbles(&mut client, N0, boxes, vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &full)]);

    // The nearer one is full and stays full. No advantage is not a handicap: it is still the
    // nearest, so it is asked again each time, and the one that has room is never asked.
    let mut now = T;
    for round in 0..3 {
        turn_away(&mut client, N0, &full, VisitRefusal::Full, now + 100);
        let news = if round == 0 { vec![visit_refused(&full, VisitRefusal::Full)] } else { vec![] };
        assert_eq!(about_visits(&mut client), news);
        now += 5_100;
        client.tick(now - 1);
        assert_eq!(about_visits(&mut client), []);
        client.tick(now);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &full)]);
        let refused = VisitView { host: full.key.public(), status: VisitStatus::Refused(VisitRefusal::Full) };
        assert_eq!(client.visits(), [refused]);
    }
}

#[test]
fn a_visit_whose_node_no_longer_lists_the_bubble_is_over_and_waits_for_a_node_that_does() {
    let (first, second) = (device(2), device(3));
    let (one, two) = (bubble(&first, bounds([2, 5], [4, 4])), bubble(&second, bounds([10, 5], [4, 4])));
    // Two nodes list the first bubble, and the client holds a visit to it on the lower slot.
    let visiting_the_first = || {
        let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
        sign_in(&mut client, N0, T);
        sign_in(&mut client, N1, T);
        client.set_pose(standing_at(7.9), T);
        list_bubbles(&mut client, N0, vec![one], vec![]);
        list_bubbles(&mut client, N1, vec![one], vec![]);
        admit(&mut client, N0, &first, T);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &first), visit_started(&first)]);
        client
    };

    // That node lists it gone, as a node does that ends a visit. The other still lists it, so
    // the bubble is not gone, and the other node is asked when the host may be asked again:
    // five seconds after the node ended the visit, not five after the client asked for it.
    let mut client = visiting_the_first();
    list_bubbles_at(&mut client, N0, vec![], vec![first.key.public()], T + 100);
    assert_eq!(drain(&mut client), [leave_sent(N0, &first), visit_over(&first)]);
    assert_eq!(status(&client, &first), Some(VisitStatus::Waiting));
    end_visit(&mut client, N0, &first, T + 100);
    client.tick(T + 5_099);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 5_100);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &first)]);

    // A visit that is over has no advantage: with a second bubble a little nearer, that one
    // takes the place in the same step.
    let mut client = visiting_the_first();
    list_bubbles(&mut client, N0, vec![two], vec![]);
    assert_eq!(walk(&mut client, 8.1, T + 100), []);
    list_bubbles_at(&mut client, N0, vec![], vec![first.key.public()], T + 200);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &first), visit_over(&first), visit_sent(N0, &second)]);
    assert_eq!(client.visits(), [VisitView { host: second.key.public(), status: VisitStatus::Asking }]);
}

#[test]
fn a_bubble_that_is_unlisted_and_listed_again_is_not_asked_for_again_before_the_retry_time() {
    let (host, other) = (device(2), device(3));
    let there = bubble(&host, box_ahead());
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    client.set_pose(standing_at(15.0), T);
    list_bubbles(&mut client, N0, vec![there], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    admit(&mut client, N0, &host, T + 100);

    // The host gives its bubble up and claims it again, twice in a second.
    for round in 0..2 {
        let now = T + 200 + round * 500;
        list_bubbles_at(&mut client, N0, vec![], vec![host.key.public()], now);
        list_bubbles_at(&mut client, N0, vec![there], vec![], now + 250);
    }
    assert_eq!(about_visits(&mut client), [visit_started(&host), leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));

    // A host the client has not asked is asked at once all the while.
    list_bubbles_at(&mut client, N0, vec![bubble(&other, bounds([20, 12], [4, 4]))], vec![], T + 1_500);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &other)]);

    // Five seconds after the node first took the bubble away from its visitor, the client asks
    // again. The second time it had no visit to lose, so that changes nothing.
    assert_eq!(client.next_deadline_ms(), Some(T + 5_200));
    client.tick(T + 5_199);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 5_200);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
}

#[test]
fn a_bubble_the_node_takes_away_from_its_visitor_is_not_asked_for_again_before_the_retry_time() {
    let host = device(2);
    let here = bubble(&host, box_ahead());
    // A node tells a visitor that its visit is over twice, in either order (see
    // `NodeToClient::VisitEnded`). The wait counts from the first.
    for gone_first in [true, false] {
        let mut client = client(1);
        sign_in_with(&mut client, N0, QUIET, T);
        client.set_pose(standing_at(15.0), T);
        list_bubbles(&mut client, N0, vec![here], vec![]);
        admit(&mut client, N0, &host, T + 10);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &host), visit_started(&host)]);
        // The visit lasts, and the client forgets when it asked for it.
        client.tick(T + 6_000);
        assert_eq!(about_visits(&mut client), []);

        if gone_first {
            list_bubbles_at(&mut client, N0, vec![], vec![host.key.public()], T + 10_000);
            assert_eq!(about_visits(&mut client), [leave_sent(N0, &host), visit_over(&host)]);
            end_visit(&mut client, N0, &host, T + 10_000);
        } else {
            end_visit(&mut client, N0, &host, T + 10_000);
            assert_eq!(about_visits(&mut client), [visit_over(&host)]);
            list_bubbles_at(&mut client, N0, vec![], vec![host.key.public()], T + 10_000);
        }
        assert_eq!(about_visits(&mut client), [], "gone first: {gone_first}");
        assert_eq!(client.visits(), []);

        // A flush later the bubble is there again.
        list_bubbles_at(&mut client, N0, vec![here], vec![], T + 10_250);
        assert_eq!(about_visits(&mut client), [], "gone first: {gone_first}");
        assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
        assert_eq!(client.next_deadline_ms(), Some(T + 15_000));
        client.tick(T + 14_999);
        assert_eq!(about_visits(&mut client), []);
        client.tick(T + 15_000);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    }
}

#[test]
fn a_bubble_the_node_takes_away_before_it_has_answered_the_visit_waits_as_long() {
    let host = device(2);
    let here = bubble(&host, box_ahead());
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    client.set_pose(standing_at(15.0), T);
    list_bubbles(&mut client, N0, vec![here], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);

    // A slow node: it has not answered when the client forgets when it asked, and then takes
    // the bubble away and lists it again a flush later.
    client.tick(T + 6_000);
    list_bubbles_at(&mut client, N0, vec![], vec![host.key.public()], T + 10_000);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &host)]);
    list_bubbles_at(&mut client, N0, vec![here], vec![], T + 10_250);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    client.tick(T + 14_999);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 15_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
}

#[test]
fn a_refusal_of_a_visit_the_client_has_left_since_still_starts_the_wait() {
    let host = device(2);
    let mut client = client_near_a_bubble(&host);
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);
    assert_eq!(walk(&mut client, 0.0, T + 100), [leave_sent(N0, &host)]);

    // A slow node refuses three seconds after it was asked. There is no visit to tell of, but
    // the bubble is as full as if there were.
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 3_000);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(client.visits(), []);

    // Back near it, the client asks five seconds after the refusal, not five after it asked.
    assert_eq!(walk(&mut client, 15.0, T + 5_000), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    client.tick(T + 7_999);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 8_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
}

#[test]
fn a_bubble_that_moves_away_and_back_is_not_asked_for_again_before_the_retry_time() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    let (here, away) = (bubble(&host, box_ahead()), bubble(&host, bounds([40, 2], [10, 10])));

    list_bubbles_at(&mut client, N0, vec![away], vec![], T + 250);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(client.visits(), []);
    list_bubbles_at(&mut client, N0, vec![here], vec![], T + 500);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    list_bubbles_at(&mut client, N0, vec![away], vec![], T + 750);
    list_bubbles_at(&mut client, N0, vec![here], vec![], T + 1_000);
    client.tick(T + 4_999);
    assert_eq!(about_visits(&mut client), []);

    client.tick(T + 5_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
}

#[test]
fn an_avatar_that_leaves_a_bubble_and_comes_back_does_not_ask_again_before_the_retry_time() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    assert_eq!(walk(&mut client, 0.0, T + 1_000), [leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(walk(&mut client, 15.0, T + 2_000), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    assert_eq!(walk(&mut client, 0.0, T + 3_000), []);
    assert_eq!(client.visits(), []);
    assert_eq!(walk(&mut client, 15.0, T + 4_999), []);

    // The pose that comes when the time has does the asking: it need not wait for a tick.
    assert_eq!(walk(&mut client, 16.0, T + 5_000), [visit_sent(N0, &host)]);
}

#[test]
fn a_refused_visit_that_made_way_for_a_nearer_bubble_and_is_wanted_again_keeps_its_wait() {
    let (first, second) = (device(2), device(3));
    let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(7.9), T);
    let boxes = vec![bubble(&first, bounds([2, 5], [4, 4])), bubble(&second, bounds([10, 5], [4, 4]))];
    list_bubbles(&mut client, N0, boxes, vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &first)]);
    turn_away(&mut client, N0, &first, VisitRefusal::Full, T + 1_000);
    assert_eq!(about_visits(&mut client), [visit_refused(&first, VisitRefusal::Full)]);

    // The second bubble comes nearer and takes the place, and is gone a second later.
    assert_eq!(walk(&mut client, 8.1, T + 2_000), [visit_over(&first), visit_sent(N0, &second)]);
    list_bubbles_at(&mut client, N0, vec![], vec![second.key.public()], T + 3_000);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &second)]);
    turn_away(&mut client, N0, &second, VisitRefusal::NoBubble, T + 3_100);
    assert_eq!(about_visits(&mut client), [], "an answer to a visit it has left");
    assert_eq!(status(&client, &first), Some(VisitStatus::Waiting));

    // The first is asked for again five seconds after it was refused, not before: neither when
    // it is wanted again, nor five seconds after it was asked for.
    client.tick(T + 5_999);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 6_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &first)]);
    // The application was told that visit was over, so the same refusal is news again.
    turn_away(&mut client, N0, &first, VisitRefusal::Full, T + 6_100);
    assert_eq!(about_visits(&mut client), [visit_refused(&first, VisitRefusal::Full)]);
}

#[test]
fn the_time_a_host_may_be_asked_again_is_a_deadline_and_is_forgotten_when_it_has_passed() {
    let host = device(2);
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    client.set_pose(standing_at(0.0), T);
    list_bubbles(&mut client, N0, vec![bubble(&host, box_ahead())], vec![]);
    assert_eq!(client.next_deadline_ms(), Some(T + 80_000), "nothing but the heartbeat");

    assert_eq!(walk(&mut client, 15.0, T + 1_000), [visit_sent(N0, &host)]);
    assert_eq!(client.next_deadline_ms(), Some(T + 6_000));
    // Gone away again: nothing is left of the visit but the time the host may be asked again.
    assert_eq!(walk(&mut client, 0.0, T + 2_000), [leave_sent(N0, &host)]);
    assert_eq!(client.visits(), []);
    assert_eq!(client.next_deadline_ms(), Some(T + 6_000));

    // When it has passed that is forgotten too, and the host is asked at once like any other.
    client.tick(T + 6_000);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.next_deadline_ms(), Some(T + 82_000), "the heartbeat again");
    assert_eq!(walk(&mut client, 15.0, T + 7_000), [visit_sent(N0, &host)]);
}

#[test]
fn a_visitor_beyond_the_cap_the_node_holds_is_a_protocol_error() {
    let mine = bounds_owned_by(N0, 0);
    let keys: Vec<PeerKey> = (2..6).map(|n| device(n).key.public()).collect();
    let join = |client: &mut Client, peer| client.node_received(N0, NodeToClient::VisitorJoined { peer }, T);
    let lost = [
        event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
        ClientOutput::DisconnectNode { node: N0 },
    ];

    // A bubble for two visitors takes two.
    let mut client = host_client();
    client.claim(mine, 2, T);
    grant(&mut client, N0, mine);
    join(&mut client, keys[0]);
    join(&mut client, keys[1]);
    assert_eq!(client.visitors().len(), 2);
    drain(&mut client);
    // The node admits nobody beyond the cap, so it has no cause to tell of a third.
    join(&mut client, keys[2]);
    let outputs = drain(&mut client);
    assert_eq!(outputs[..2], lost);
    assert_eq!(outputs.len(), 5, "then both visitors left and the bubble is suspended: {outputs:?}");
    assert_eq!(outputs.last(), Some(&event(ClientEvent::BubbleSuspended)));
    assert_eq!(client.visitors(), []);

    // A host may lower its cap below the visitors it has, and they keep their place. The cap that
    // counts from then on is the lower one.
    let mut client = host_client();
    client.claim(mine, 16, T);
    grant(&mut client, N0, mine);
    for key in &keys[..3] {
        join(&mut client, *key);
    }
    client.claim(mine, 2, T);
    grant(&mut client, N0, mine);
    assert_eq!(client.visitors().len(), 3);
    drain(&mut client);
    join(&mut client, keys[3]);
    assert_eq!(drain(&mut client)[..2], lost);
}

#[test]
fn a_node_that_leaves_many_visits_unanswered_is_asked_no_more_until_it_answers() {
    use mv_proto::MAX_VISITS;
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(25.0), T);
    drain(&mut client);

    // The node lists a bubble where the avatar stands under one host after another, takes each
    // away again and answers nothing. Four times as many visits as a peer may be on at once can
    // go unanswered.
    for n in 0..4 * MAX_VISITS {
        let host = device(2 + n as u8);
        list_bubbles(&mut client, N0, vec![bubble(&host, box_ahead())], vec![]);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
        list_bubbles(&mut client, N0, vec![], vec![host.key.public()]);
        assert_eq!(about_visits(&mut client), [leave_sent(N0, &host)]);
    }
    assert_eq!(client.node_id(N0), Some(challenge(N0).0));

    // The next is not asked for, and the connection stays: the node may be slow, not silent.
    let host = device(2 + 4 * MAX_VISITS as u8);
    let one_more = bubble(&host, box_ahead());
    list_bubbles(&mut client, N0, vec![one_more], vec![]);
    assert_eq!(drain(&mut client), [seen(one_more)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    client.tick(T + 60_000);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(client.node_id(N0), Some(challenge(N0).0));

    // The first answer, to a visit the client has left long since, makes room for it.
    turn_away(&mut client, N0, &device(2), VisitRefusal::NoBubble, T + 60_001);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    assert_eq!(client.nodes[&N0].visits_asked.len(), 4 * MAX_VISITS);
}

#[test]
fn an_avatar_that_jumps_among_that_many_bubbles_before_any_answer_is_back_keeps_the_node() {
    use mv_proto::MAX_VISITS;
    // Nine groups of four one-metre boxes with streets as narrow as they may be, one group in
    // each of nine cells that all lie in view of the cell in the middle.
    let corner = |group: i32| [(group % 5) * 64 + 10, (group / 5) * 64 + 10];
    let mut boxes = Vec::new();
    for group in 0..9 {
        for (n, (i, j)) in [(0, 0), (0, 5), (5, 0), (5, 5)].into_iter().enumerate() {
            let host = device(10 + (group * 4) as u8 + n as u8);
            boxes.push(bubble(&host, bounds([corner(group)[0] + i, corner(group)[1] + j], [1, 1])));
        }
    }
    assert!(boxes.iter().all(|bubble| bubble.bounds.check().is_ok()));
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(standing_on(160.0, 50.0), T);
    list_bubbles(&mut client, N0, boxes, vec![]);
    assert_eq!(about_visits(&mut client), []);
    let lost = event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError });

    // The avatar is put in the middle of one group after another, every 10 ms. The node answers
    // each visit at once, but no answer has had the time to arrive. The client asks for four
    // visits at each stop, and after eight stops four times `MAX_VISITS` are unanswered.
    for group in 0..8 {
        client
            .set_pose(standing_on(corner(group)[0] as f32 + 3.0, corner(group)[1] as f32 + 3.0), T + group as u64 * 10);
        let outputs = drain(&mut client);
        assert_eq!(
            outputs
                .iter()
                .filter(|output| matches!(output, ClientOutput::SendNode { message: ClientToNode::Visit { .. }, .. }))
                .count(),
            4
        );
        assert!(!outputs.contains(&lost));
    }
    assert_eq!(client.nodes[&N0].visits_asked.len(), 4 * MAX_VISITS);

    // The ninth stop is one too many, and the node did nothing wrong: the count cannot tell a
    // node whose answers are on their way from one that does not answer. So nothing is asked
    // there yet, and nothing is lost.
    client.set_pose(standing_on(corner(8)[0] as f32 + 3.0, corner(8)[1] as f32 + 3.0), T + 80);
    let outputs = drain(&mut client);
    assert!(!outputs.contains(&lost), "{outputs:?}");
    assert!(
        !outputs
            .iter()
            .any(|output| matches!(output, ClientOutput::SendNode { message: ClientToNode::Visit { .. }, .. }))
    );
    assert_eq!(client.nodes[&N0].visits_asked.len(), 4 * MAX_VISITS);

    // The answers arrive, to visits the client has left since, and each makes room for one of
    // the four bubbles where the avatar now stands.
    for n in 0..4 {
        let asked = client.nodes[&N0].visits_asked[0].host;
        client.node_received(
            N0,
            NodeToClient::VisitRefused { host: asked, reason: VisitRefusal::NoBubble },
            T + 90 + n,
        );
        let outputs = drain(&mut client);
        assert_eq!(
            outputs
                .iter()
                .filter(|output| matches!(output, ClientOutput::SendNode { message: ClientToNode::Visit { .. }, .. }))
                .count(),
            1,
            "{outputs:?}"
        );
    }
    assert_eq!(client.visits().iter().filter(|visit| visit.status == VisitStatus::Asking).count(), 4);
}

#[test]
fn a_refused_visit_that_stops_being_held_while_it_is_asked_for_again_is_reported_over_once() {
    let host = device(2);
    let gone = vec![host.key.public()];
    // Two nodes list the bubble. The visit is refused, and asked for again at the retry time.
    let refused_and_asked_again = || {
        let mut client = client_near_a_bubble(&host);
        sign_in(&mut client, N1, T);
        list_bubbles(&mut client, N1, vec![bubble(&host, box_ahead())], vec![]);
        drain(&mut client);
        assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);
        turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
        client.tick(T + 5_000);
        assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full), visit_sent(N0, &host)]);
        client
    };

    // The node is lost before it answers the second time. The client was not a visitor, so
    // nothing is over yet: the refusal is still the last thing the application was told, and the
    // visit waits to be asked of the other node.
    let mut client = refused_and_asked_again();
    client.node_disconnected(N0, T + 5_100);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Full)));
    // Over once, when the avatar goes away.
    assert_eq!(walk(&mut client, 0.0, T + 5_200), [visit_over(&host)]);
    assert_eq!(client.visits(), []);

    // The same when the node stops listing the bubble instead.
    let mut client = refused_and_asked_again();
    list_bubbles_at(&mut client, N0, vec![], gone, T + 5_100);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Full)));
    assert_eq!(walk(&mut client, 0.0, T + 5_200), [visit_over(&host)]);
    assert_eq!(client.visits(), []);
}

#[test]
fn a_visit_ended_by_a_node_it_is_not_held_on_goes_on() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    sign_in(&mut client, N1, T);
    list_bubbles(&mut client, N1, vec![bubble(&host, box_ahead())], vec![]);
    drain(&mut client);

    // The visit is held on the node on slot 0. What the node on slot 1 says ended is not it.
    end_visit(&mut client, N1, &host, T + 100);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));

    end_visit(&mut client, N0, &host, T + 200);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
}

#[test]
fn a_visit_that_lasted_longer_than_the_retry_time_is_not_asked_for_again_at_once_when_the_node_ends_it() {
    let host = device(2);
    // With and without a tick meanwhile, which forgets when the host was last asked.
    for ticked in [false, true] {
        let mut client = client_on_a_visit(&host);
        if ticked {
            client.tick(T + 30_000);
            assert_eq!(about_visits(&mut client), []);
        }

        // A minute after the client asked, the node ends the visit. The wait counts from now.
        end_visit(&mut client, N0, &host, T + 60_000);
        assert_eq!(about_visits(&mut client), [visit_over(&host)], "ticked: {ticked}");
        assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
        client.tick(T + 64_999);
        assert_eq!(about_visits(&mut client), []);
        client.tick(T + 65_000);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    }
}

#[test]
fn a_refusal_that_comes_later_than_the_retry_time_is_not_answered_with_another_visit_at_once() {
    let host = device(2);
    // With and without a tick meanwhile, which forgets when the host was last asked.
    for ticked in [false, true] {
        let mut client = client_near_a_bubble(&host);
        assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);
        if ticked {
            client.tick(T + 5_500);
            assert_eq!(about_visits(&mut client), []);
        }

        // A slow node refuses six seconds after it was asked. The wait counts from the refusal.
        turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 6_000);
        assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)], "ticked: {ticked}");
        assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Full)));
        client.tick(T + 10_999);
        assert_eq!(about_visits(&mut client), []);
        client.tick(T + 11_000);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    }
}

#[test]
fn a_visitor_the_bubble_has_already_is_ignored_below_the_cap_and_a_protocol_error_at_it() {
    let mine = bounds_owned_by(N0, 0);
    let keys: Vec<PeerKey> = (2..4).map(|n| device(n).key.public()).collect();
    let join = |client: &mut Client, peer| client.node_received(N0, NodeToClient::VisitorJoined { peer }, T);
    let mut client = host_client();
    client.claim(mine, 2, T);
    grant(&mut client, N0, mine);
    drain(&mut client);

    // One visitor of two: told of it again, nothing happens.
    join(&mut client, keys[0]);
    join(&mut client, keys[0]);
    assert_eq!(drain(&mut client), [event(ClientEvent::VisitorJoined { peer: keys[0] })]);
    join(&mut client, keys[1]);
    assert_eq!(drain(&mut client), [event(ClientEvent::VisitorJoined { peer: keys[1] })]);

    // Two of two: the node has no cause to tell of anybody joining, whoever it names.
    join(&mut client, keys[1]);
    assert_eq!(
        drain(&mut client)[..2],
        [
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::ProtocolError }),
            ClientOutput::DisconnectNode { node: N0 },
        ]
    );
    assert_eq!(client.visitors(), []);
}

#[test]
fn a_visit_that_ends_with_its_node_is_asked_of_another_node_at_once_when_its_host_may_be_asked() {
    let host = device(2);
    // With and without a tick meanwhile, which forgets when the host was last asked.
    for ticked in [false, true] {
        let mut client = client_on_a_visit(&host);
        sign_in(&mut client, N1, T);
        list_bubbles(&mut client, N1, vec![bubble(&host, box_ahead())], vec![]);
        drain(&mut client);
        if ticked {
            client.tick(T + 5_000);
            assert_eq!(about_visits(&mut client), []);
        }

        // The node the visit is held on is lost five seconds after the client asked it, so the
        // host may be asked again: the other node that lists the bubble is asked in the same step.
        client.node_disconnected(N0, T + 5_000);
        assert_eq!(about_visits(&mut client), [visit_over(&host), visit_sent(N1, &host)], "ticked: {ticked}");
        assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
    }
}

// ---------------------------------------------------------------------------------------------
// Whose word about a bubble counts
// ---------------------------------------------------------------------------------------------

#[test]
fn with_the_worlds_list_set_only_the_node_that_arbitrates_a_cell_is_heard_about_its_bubbles() {
    let host = device(2);
    let mut client = host_client();
    sign_in(&mut client, N1, T);
    drain(&mut client);
    let in_one = bounds_owned_by(N1, 0);
    let (true_word, false_word) = (bubble(&host, in_one), Bubble { max_visitors: 99, ..bubble(&host, in_one) });

    // The node on the lowest slot lists a bubble in a cell the other node arbitrates. It is not
    // that node's to list, nor then to list gone.
    list_bubbles(&mut client, N0, vec![false_word], vec![]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.bubbles(), []);
    list_bubbles(&mut client, N0, vec![], vec![host.key.public()]);
    assert_eq!(drain(&mut client), []);

    // The node that arbitrates the cell is heard, and the other cannot put its word over that.
    list_bubbles(&mut client, N1, vec![true_word], vec![]);
    assert_eq!(drain(&mut client), [seen(true_word)]);
    list_bubbles(&mut client, N0, vec![false_word], vec![]);
    list_bubbles(&mut client, N0, vec![], vec![host.key.public()]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.bubbles(), [true_word]);

    // So the visit is asked of the node that arbitrates the cell, also while the other lists
    // the bubble.
    list_bubbles(&mut client, N0, vec![false_word], vec![]);
    client.set_pose(standing_on(in_one.min[0] as f32 + 5.0, 9.0), T + 100);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &host)]);
    assert_eq!(client.bubbles(), [true_word]);
}

#[test]
fn an_update_a_node_should_not_have_sent_takes_away_what_it_listed_for_that_host_before() {
    let host = device(2);
    let (in_zero, in_one) = (bounds_owned_by(N0, 0), bounds_owned_by(N1, 0));
    // Moved to a cell another node arbitrates, and moved across the edge of a cell.
    let across_an_edge = BubbleBounds { min: [in_zero.min[0] + 56, 4], ..in_zero };
    for moved in [in_one, across_an_edge] {
        let mut client = host_client();
        client.set_pose(standing_on(in_zero.min[0] as f32 + 5.0, 9.0), T);
        list_bubbles(&mut client, N0, vec![bubble(&host, in_zero)], vec![]);
        admit(&mut client, N0, &host, T);
        drain(&mut client);
        assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));

        list_bubbles_at(&mut client, N0, vec![bubble(&host, moved)], vec![], T + 100);
        assert_eq!(drain(&mut client), [bubble_gone(&host), leave_sent(N0, &host), visit_over(&host)]);
        assert_eq!((client.bubbles(), client.visits()), (vec![], vec![]));
    }
}

#[test]
fn setting_the_worlds_list_drops_what_nodes_listed_in_cells_they_do_not_arbitrate() {
    let (shared, stray) = (device(2), device(3));
    let in_one = bounds_owned_by(N1, 0);
    let beside = BubbleBounds { min: [in_one.min[0] + 20, in_one.min[1]], ..in_one };

    // With no list every bubble a node lists is taken, and of two nodes that list one for the
    // same host the lowest slot's word stands. Here both list a bubble in a cell the node on
    // slot 1 arbitrates, and the node on slot 0 lists one more beside it.
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    sign_in_with(&mut client, N1, QUIET, T);
    client.set_pose(standing_on(in_one.min[0] as f32 + 15.0, 9.0), T);
    let (ones_word, zeros_word) = (bubble(&shared, in_one), Bubble { max_visitors: 99, ..bubble(&shared, in_one) });
    let strays = bubble(&stray, beside);
    list_bubbles(&mut client, N0, vec![zeros_word, strays], vec![]);
    list_bubbles(&mut client, N1, vec![ones_word], vec![]);
    let asked = about_visits(&mut client);
    assert_same(&asked, &[visit_sent(N0, &shared), visit_sent(N0, &stray)]);
    admit_all(&mut client, &asked, T);
    drain(&mut client);
    assert_eq!(client.bubbles().len(), 2);
    assert!(client.bubbles().contains(&zeros_word));
    client.tick(T + 10_000);
    assert_eq!(drain(&mut client), [], "nothing is waiting, and the client has forgotten when it asked");

    // The list is set: what the node on slot 0 listed there was not its to list. The stray
    // bubble is gone, the shared one is as the other node describes it, and the visits asked of
    // the node on slot 0 are over.
    client.set_world(world());
    assert_same(
        &drain(&mut client),
        &[
            seen(ones_word),
            bubble_gone(&stray),
            leave_sent(N0, &shared),
            visit_over(&shared),
            leave_sent(N0, &stray),
            visit_over(&stray),
        ],
    );
    assert_eq!(client.bubbles(), [ones_word]);
    assert_eq!(client.visits(), [VisitView { host: shared.key.public(), status: VisitStatus::Waiting }]);

    // The shared bubble is still near, and the next tick asks the node that arbitrates its cell.
    assert_eq!(client.next_deadline_ms(), Some(0), "work is due now");
    client.tick(T + 10_001);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &shared)]);
    admit(&mut client, N1, &shared, T + 10_002);
    assert_eq!(about_visits(&mut client), [visit_started(&shared)]);

    // The list changes to one by which the node on slot 0 arbitrates every cell: now the other
    // node's word is dropped, and the visit asked of it with it. The node on slot 0 has never
    // listed its two bubbles gone, so they are there again as it described them.
    client.set_world(vec![challenge(N0).0]);
    assert_same(&drain(&mut client), &[seen(zeros_word), seen(strays), leave_sent(N1, &shared), visit_over(&shared)]);
    assert_eq!(client.bubbles().len(), 2);
    assert!(client.bubbles().contains(&zeros_word) && client.bubbles().contains(&strays));
    // Both are near. The stray one is asked for at the next tick, the shared one when its host
    // may be asked again.
    assert_eq!(client.visits().len(), 2);
    assert!(client.visits().iter().all(|visit| visit.status == VisitStatus::Waiting));
    client.tick(T + 10_003);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &stray)]);
    client.tick(T + 15_001);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &shared)]);

    // With no list again, every node's word is taken as before.
    client.set_world(vec![]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.bubbles().len(), 2);
}

#[test]
fn a_worlds_list_that_grows_brings_back_what_a_node_listed_in_the_cells_it_now_arbitrates() {
    let host = device(2);
    let in_one = bounds_owned_by(N1, 0);
    let listed = bubble(&host, in_one);

    // The application knows of one node at first. By that list the node on slot 0 arbitrates
    // every cell, so what the node on slot 1 lists does not count.
    let mut client = client(1);
    client.set_world(vec![challenge(N0).0]);
    sign_in_with(&mut client, N0, QUIET, T);
    sign_in_with(&mut client, N1, QUIET, T);
    client.set_pose(standing_on(in_one.min[0] as f32 + 5.0, 9.0), T);
    drain(&mut client);
    list_bubbles(&mut client, N1, vec![listed], vec![]);
    assert_eq!(drain(&mut client), []);
    assert_eq!((client.bubbles(), client.visits()), (vec![], vec![]));

    // The node has told the client of the bubble and will tell it only of changes. So when the
    // list is completed, the client goes by what it was told then.
    client.set_world(world());
    assert_eq!(drain(&mut client), [seen(listed)]);
    assert_eq!(client.bubbles(), [listed]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    assert_eq!(client.next_deadline_ms(), Some(0), "work is due now");
    client.tick(T + 1);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &host)]);

    // What a node lists gone while its word does not count does not come back either.
    client.set_world(vec![challenge(N0).0]);
    assert_eq!(drain(&mut client), [bubble_gone(&host), leave_sent(N1, &host)]);
    list_bubbles(&mut client, N1, vec![], vec![host.key.public()]);
    client.set_world(world());
    assert_eq!(drain(&mut client), []);
    assert_eq!((client.bubbles(), client.visits()), (vec![], vec![]));
}

// ---------------------------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------------------------

/// The name of a manifest, as a host gives it in a `Scene`. `n` tells one from another.
fn manifest(n: u8) -> Option<BlobRef> {
    Some(BlobRef { hash: [n; 32], len: 1000 + u32::from(n) })
}

fn scene(manifest: Option<BlobRef>) -> PeerReliable {
    PeerReliable::Scene { manifest }
}

fn scene_sent(peer: &DeviceIdentity, manifest: Option<BlobRef>) -> ClientOutput {
    ClientOutput::SendReliable { peer: peer.key.public(), message: scene(manifest) }
}

fn peer_scene(peer: &DeviceIdentity, manifest: Option<BlobRef>) -> ClientOutput {
    event(ClientEvent::PeerScene { peer: peer.key.public(), manifest })
}

fn peer_joined(peer: &DeviceIdentity) -> ClientOutput {
    event(ClientEvent::PeerJoined { peer: peer.key.public(), identity: peer.id() })
}

fn peer_left(peer: &DeviceIdentity) -> ClientOutput {
    event(ClientEvent::PeerLeft { peer: peer.key.public() })
}

fn visitor_joined(peer: &DeviceIdentity) -> ClientOutput {
    event(ClientEvent::VisitorJoined { peer: peer.key.public() })
}

fn visitor_left(peer: &DeviceIdentity) -> ClientOutput {
    event(ClientEvent::VisitorLeft { peer: peer.key.public() })
}

fn tell_of_visitor(client: &mut Client, slot: NodeSlot, peer: &DeviceIdentity, now: u64) {
    client.node_received(slot, NodeToClient::VisitorJoined { peer: peer.key.public() }, now);
}

fn tell_visitor_left(client: &mut Client, slot: NodeSlot, peer: &DeviceIdentity, now: u64) {
    client.node_received(slot, NodeToClient::VisitorLeft { peer: peer.key.public() }, now);
}

/// A client that knows the world and hosts a live bubble, held by the node on slot 0, with no
/// outputs pending. It has no pose, so it announces nothing and sends no poses.
fn hosting_client() -> Client {
    let mut client = host_client();
    let mine = bounds_owned_by(N0, 0);
    client.claim(mine, 16, T);
    grant(&mut client, N0, mine);
    assert_eq!(drain(&mut client), [claim_sent(N0, mine), live(mine)]);
    client
}

#[test]
fn a_scene_from_a_joined_peer_is_passed_up_unread_each_time_it_comes() {
    let (mut client, peer) = client_with_joined_peer(false);
    let key = peer.key.public();

    // The peer hosts nothing the client visits, and three of these no visitor would take: a
    // manifest longer than any may be, one of no bytes, and one the size of the largest blob.
    // None of that is the client's to judge. The same scene twice is passed up twice.
    let too_long = Some(BlobRef { hash: [8; 32], len: u32::MAX });
    let no_bytes = Some(BlobRef { hash: [9; 32], len: 0 });
    let largest = Some(BlobRef { hash: [7; 32], len: mv_proto::MAX_BLOB_LEN });
    for (step, manifest) in
        [manifest(1), None, manifest(1), manifest(1), too_long, no_bytes, largest].into_iter().enumerate()
    {
        // Through the wire encoding, as it arrives.
        let arrived = PeerReliable::decode(&scene(manifest).encode()).unwrap();
        client.link_reliable(key, arrived, T + step as u64);
        assert_eq!(drain(&mut client), [peer_scene(&peer, manifest)]);
    }

    // Nothing is kept of it and nothing is due because of it: the peer is as it was.
    assert_eq!(client.next_deadline_ms(), None);
    let view = PeerView { peer: key, identity: Some(peer.id()), joined: true, receive: true, send: false, pose: None };
    assert_eq!(client.peers(), [view]);
    assert_eq!((client.visits(), client.visitors()), (vec![], vec![]));
}

#[test]
fn a_scene_from_a_peer_that_is_not_joined_is_dropped() {
    let mut client = client(1);
    let peer = device(2);
    let key = peer.key.public();
    let open_link = ClientOutput::OpenLink { peer: key, initiator: is_initiator(&client.key(), &key) };
    let own_hello = ClientOutput::SendReliable { peer: key, message: hello(&device(1)) };
    sign_in(&mut client, N0, T);
    drain(&mut client);

    // From a peer that is not introduced.
    client.link_reliable(key, scene(manifest(1)), T);
    assert_eq!(drain(&mut client), []);

    // From one whose link is opening and that has said nothing yet.
    introduce(&mut client, N0, &peer, true, true, T);
    client.link_reliable(key, scene(manifest(2)), T + 1);
    assert_eq!(drain(&mut client), vec![open_link.clone()]);

    // Its `Hello` has arrived, but the transport has not said the link is open, so the client
    // has not sent its own `Hello`: no peer that keeps the rule on `Scene` sends one yet.
    client.link_reliable(key, hello(&peer), T + 2);
    client.link_reliable(key, scene(manifest(3)), T + 3);
    assert_eq!(drain(&mut client), []);
    assert!(!client.is_joined(key));
    // The join does not bring any of them back: the client kept none.
    client.link_opened(key, T + 4);
    assert_eq!(drain(&mut client), [own_hello.clone(), peer_joined(&peer)]);
    client.link_reliable(key, scene(manifest(4)), T + 5);
    assert_eq!(drain(&mut client), [peer_scene(&peer, manifest(4))]);

    // From a link that has closed: whatever still arrives from it does not count.
    client.link_closed(key, T + 6);
    client.link_reliable(key, scene(manifest(5)), T + 7);
    assert_eq!(drain(&mut client), [peer_left(&peer)]);

    // The other way round: the link is open, and the peer sends a scene before its `Hello`.
    client.tick(T + 2_006);
    client.link_opened(key, T + 2_007);
    client.link_reliable(key, scene(manifest(6)), T + 2_008);
    assert_eq!(drain(&mut client), [open_link, own_hello]);
    client.link_reliable(key, hello(&peer), T + 2_009);
    assert_eq!(drain(&mut client), [peer_joined(&peer)]);

    // From a peer no node lists any more.
    gone(&mut client, N0, &peer, T + 2_010);
    client.link_reliable(key, scene(manifest(7)), T + 2_011);
    assert_eq!(drain(&mut client), [ClientOutput::CloseLink { peer: key }, peer_left(&peer)]);
}

#[test]
fn a_scene_is_sent_to_a_joined_peer_and_to_nobody_else() {
    let mut client = client(1);
    let (joined, opening, greeted, failed, stranger) = (device(2), device(3), device(4), device(5), device(6));
    sign_in(&mut client, N0, T);
    for peer in [&joined, &opening, &greeted, &failed] {
        introduce(&mut client, N0, peer, false, false, T);
    }
    join(&mut client, &joined, T);
    // One link is open with no `Hello` from the peer yet, one has the peer's `Hello` and is not
    // open yet, and one has failed and waits to be opened again.
    client.link_opened(opening.key.public(), T);
    client.link_reliable(greeted.key.public(), hello(&greeted), T);
    client.link_closed(failed.key.public(), T);
    drain(&mut client);
    let deadline = client.next_deadline_ms();

    // The joined peer is not a visitor, and the client hosts nothing: when a scene is due is
    // the caller's to know.
    for manifest in [manifest(1), None, manifest(1)] {
        assert!(client.send_scene(joined.key.public(), manifest, T + 1));
        let outputs = drain(&mut client);
        assert_eq!(outputs, [scene_sent(&joined, manifest)]);
        let ClientOutput::SendReliable { message, .. } = &outputs[0] else { panic!("a reliable message") };
        assert!(message.encode().len() <= PeerReliable::MAX_LEN);
        assert_eq!(PeerReliable::decode(&message.encode()).as_ref(), Ok(message));
    }

    for other in [&opening, &greeted, &failed, &stranger] {
        assert!(!client.send_scene(other.key.public(), manifest(1), T + 1));
        assert!(!client.send_scene(other.key.public(), None, T + 1));
    }
    assert!(!client.send_scene(client.key(), manifest(1), T + 1), "nor to itself");
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.next_deadline_ms(), deadline, "sending a scene makes nothing due");
}

#[test]
fn a_scene_one_client_sends_reaches_the_other_as_an_event() {
    let mut pair = Pair::introduced();
    pair.connect(T + 100);
    let (alice_key, bob_key) = (pair.alice.key(), pair.bob.key());
    let is_scene = |output: &ClientOutput| matches!(output, ClientOutput::Event(ClientEvent::PeerScene { .. }));

    for manifest in [manifest(7), None] {
        assert!(pair.alice.send_scene(bob_key, manifest, T + 200));
        pair.pump(T + 200);
        let scenes: Vec<&ClientOutput> = pair.bob_saw.iter().filter(|output| is_scene(output)).collect();
        assert_eq!(scenes.last(), Some(&&event(ClientEvent::PeerScene { peer: alice_key, manifest })));
    }
    assert_eq!(pair.bob_saw.iter().filter(|output| is_scene(output)).count(), 2);
    assert!(!pair.alice_saw.iter().any(is_scene), "nothing comes back");
}

#[test]
fn a_host_knows_at_each_event_whether_a_peer_is_both_joined_and_its_visitor() {
    let peer = device(2);
    let key = peer.key.public();
    let both = |host: &Client| (host.is_joined(key), host.is_visitor(key));

    // The node tells a host of a visitor at once and introduces the two when it next sends
    // `Peers`: the visit comes first, and the scene is due when the link joins.
    let mut host = hosting_client();
    assert_eq!(both(&host), (false, false));
    tell_of_visitor(&mut host, N0, &peer, T);
    assert_eq!(drain(&mut host), [visitor_joined(&peer)]);
    assert_eq!(both(&host), (false, true));
    assert!(!host.send_scene(key, manifest(1), T), "there is no link to send it on yet");
    introduce(&mut host, N0, &peer, false, false, T + 250);
    assert_eq!(both(&host), (false, true), "a link that is opening is not joined");
    join(&mut host, &peer, T + 300);
    assert_eq!(drain(&mut host).last(), Some(&peer_joined(&peer)));
    assert_eq!(both(&host), (true, true));
    assert!(host.send_scene(key, manifest(1), T + 300));
    assert_eq!(drain(&mut host), [scene_sent(&peer, manifest(1))]);

    // The link is lost and opens again while the visit stands: left, then joined again, and
    // the peer is a visitor all the while. The scene is due again at the join.
    host.link_closed(key, T + 1_000);
    assert_eq!(drain(&mut host), [peer_left(&peer)]);
    assert_eq!(both(&host), (false, true));
    host.tick(T + 3_000);
    join(&mut host, &peer, T + 3_100);
    assert_eq!(drain(&mut host).last(), Some(&peer_joined(&peer)));
    assert_eq!(both(&host), (true, true));

    // The visitor leaves and is one again while the link stands, as it does until the node next
    // sends `Peers`. The scene is due again when it is a visitor again.
    tell_visitor_left(&mut host, N0, &peer, T + 4_000);
    assert_eq!(drain(&mut host), [visitor_left(&peer)]);
    assert_eq!(both(&host), (true, false));
    tell_of_visitor(&mut host, N0, &peer, T + 4_100);
    assert_eq!(drain(&mut host), [visitor_joined(&peer)]);
    assert_eq!(both(&host), (true, true));

    // The visit ends for good and the node no longer introduces the two.
    tell_visitor_left(&mut host, N0, &peer, T + 5_000);
    gone(&mut host, N0, &peer, T + 5_250);
    assert_eq!(drain(&mut host), [visitor_left(&peer), ClientOutput::CloseLink { peer: key }, peer_left(&peer)]);
    assert_eq!(both(&host), (false, false));

    // The two were linked before the visit, because one was selected for the other: the link
    // comes first, and the scene is due when the node tells of the visitor.
    let mut host = hosting_client();
    introduce(&mut host, N0, &peer, true, true, T);
    join(&mut host, &peer, T);
    assert_eq!(drain(&mut host).last(), Some(&peer_joined(&peer)));
    assert_eq!(both(&host), (true, false));
    tell_of_visitor(&mut host, N0, &peer, T + 1);
    assert_eq!(drain(&mut host), [visitor_joined(&peer)]);
    assert_eq!(both(&host), (true, true));

    // Giving the bubble up ends every visit, and the links stay.
    host.release(T + 2);
    assert_eq!(drain(&mut host), [release_sent(N0), visitor_left(&peer)]);
    assert_eq!(both(&host), (true, false));
}

#[test]
fn a_host_that_loses_its_node_is_told_each_visitor_left_and_of_each_again_when_it_is_back() {
    // Two visitors. The second node lists one of them as well, so its link outlives the first.
    let (kept, dropped) = (device(2), device(3));
    let (kept_key, dropped_key) = (kept.key.public(), dropped.key.public());
    let mine = bounds_owned_by(N0, 0);
    let mut host = hosting_client();
    sign_in(&mut host, N1, T);
    for peer in [&kept, &dropped] {
        tell_of_visitor(&mut host, N0, peer, T);
        introduce(&mut host, N0, peer, false, false, T);
        join(&mut host, peer, T);
    }
    introduce(&mut host, N1, &kept, true, true, T);
    drain(&mut host);
    assert!(host.is_joined(kept_key) && host.is_visitor(kept_key));
    assert!(host.is_joined(dropped_key) && host.is_visitor(dropped_key));

    host.node_disconnected(N0, T + 1_000);
    assert_same(
        &drain(&mut host),
        &[
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected }),
            ClientOutput::CloseLink { peer: dropped_key },
            peer_left(&dropped),
            visitor_left(&kept),
            visitor_left(&dropped),
            event(ClientEvent::BubbleSuspended),
        ],
    );
    assert_eq!((host.is_joined(kept_key), host.is_visitor(kept_key)), (true, false));
    assert_eq!((host.is_joined(dropped_key), host.is_visitor(dropped_key)), (false, false));
    assert_eq!(host.visitors(), []);

    // The node is back and the claim is won again. A visitor the node admitted to the claim
    // that was lost is not one: nothing is said of anybody until the node tells of them again.
    sign_in(&mut host, N0, T + 2_000);
    grant(&mut host, N0, mine);
    assert_eq!(drain(&mut host)[2..], [claim_sent(N0, mine), live(mine)]);
    assert!(!host.is_visitor(kept_key) && !host.is_visitor(dropped_key));

    // The one whose link stood is a visitor again: both hold at this event.
    tell_of_visitor(&mut host, N0, &kept, T + 2_100);
    assert_eq!(drain(&mut host), [visitor_joined(&kept)]);
    assert_eq!((host.is_joined(kept_key), host.is_visitor(kept_key)), (true, true));

    // The other is a visitor again, and then linked again: both hold at the join.
    tell_of_visitor(&mut host, N0, &dropped, T + 2_100);
    assert_eq!(drain(&mut host), [visitor_joined(&dropped)]);
    assert_eq!((host.is_joined(dropped_key), host.is_visitor(dropped_key)), (false, true));
    introduce(&mut host, N0, &dropped, false, false, T + 2_250);
    join(&mut host, &dropped, T + 2_300);
    assert_eq!(drain(&mut host).last(), Some(&peer_joined(&dropped)));
    assert_eq!((host.is_joined(dropped_key), host.is_visitor(dropped_key)), (true, true));
}

#[test]
fn a_visitor_knows_at_each_event_whether_a_host_is_both_joined_and_visited() {
    let host = device(2);
    let key = host.key.public();
    let both = |client: &Client| (client.is_joined(key), client.is_visiting(key));

    // The node admits a visitor at once and introduces the two when it next sends `Peers`: the
    // visit comes first.
    let mut client = client_near_a_bubble(&host);
    assert_eq!(both(&client), (false, false));
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);
    assert_eq!(both(&client), (false, false), "a visit that is asked for has not started");
    admit(&mut client, N0, &host, T);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
    assert_eq!(both(&client), (false, true));
    introduce(&mut client, N0, &host, false, false, T + 250);
    join(&mut client, &host, T + 300);
    assert!(drain(&mut client).contains(&peer_joined(&host)));
    assert_eq!(both(&client), (true, true));
    client.link_reliable(key, scene(manifest(1)), T + 310);
    assert_eq!(drain(&mut client), [peer_scene(&host, manifest(1))]);

    // The link is lost and opens again while the visit stands.
    client.link_closed(key, T + 1_000);
    assert_eq!(drain(&mut client), [peer_left(&host)]);
    assert_eq!(both(&client), (false, true));
    client.tick(T + 3_000);
    join(&mut client, &host, T + 3_100);
    assert!(drain(&mut client).contains(&peer_joined(&host)));
    assert_eq!(both(&client), (true, true));

    // The node ends the visit while the link stands. A scene the host sends then is passed up
    // like any other: whether to act on it is for whoever follows the rules on `Scene`.
    end_visit(&mut client, N0, &host, T + 4_000);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(both(&client), (true, false));
    client.link_reliable(key, scene(None), T + 4_010);
    assert_eq!(drain(&mut client), [peer_scene(&host, None)]);

    // Admitted again when the host may be asked again, on the link that stood all the while.
    client.tick(T + 9_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    assert_eq!(both(&client), (true, false));
    admit(&mut client, N0, &host, T + 9_100);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
    assert_eq!(both(&client), (true, true));

    // Walking away ends the visit, and the link with it once the node says so.
    assert_eq!(walk(&mut client, 0.0, T + 10_000), [leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(both(&client), (true, false));
    gone(&mut client, N0, &host, T + 10_250);
    assert_eq!(drain(&mut client), [ClientOutput::CloseLink { peer: key }, peer_left(&host)]);
    assert_eq!(both(&client), (false, false));

    // The two were linked before the visit: the link comes first, and a scene may too.
    let mut client = client_near_a_bubble(&host);
    introduce(&mut client, N0, &host, true, true, T);
    join(&mut client, &host, T);
    client.link_reliable(key, scene(manifest(2)), T + 1);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&peer_joined(&host)));
    assert_eq!(outputs.last(), Some(&peer_scene(&host, manifest(2))));
    assert_eq!(both(&client), (true, false));
    assert_eq!(walk(&mut client, 15.0, T + 100), [visit_sent(N0, &host)]);
    admit(&mut client, N0, &host, T + 200);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
    assert_eq!(both(&client), (true, true));
}

#[test]
fn a_visitor_that_loses_its_node_is_told_its_visit_is_over_and_of_it_again_when_it_is_back() {
    let host = device(2);
    let key = host.key.public();
    let there = bubble(&host, box_ahead());
    let mut client = client_on_a_visit(&host);
    introduce(&mut client, N0, &host, false, false, T);
    join(&mut client, &host, T);
    drain(&mut client);
    assert_eq!((client.is_joined(key), client.is_visiting(key)), (true, true));

    // Only that node listed the host and its bubble, so the link and the bubble go with it.
    client.node_disconnected(N0, T + 1_000);
    assert_eq!(
        drain(&mut client),
        [
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected }),
            ClientOutput::CloseLink { peer: key },
            peer_left(&host),
            bubble_gone(&host),
            visit_over(&host),
        ]
    );
    assert_eq!((client.is_joined(key), client.is_visiting(key)), (false, false));

    // Back at the node and told of the bubble again, it asks, is admitted and is linked again.
    sign_in(&mut client, N0, T + 6_000);
    list_bubbles_at(&mut client, N0, vec![there], vec![], T + 6_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    admit(&mut client, N0, &host, T + 6_100);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
    assert_eq!((client.is_joined(key), client.is_visiting(key)), (false, true));
    introduce(&mut client, N0, &host, false, false, T + 6_250);
    join(&mut client, &host, T + 6_300);
    assert!(drain(&mut client).contains(&peer_joined(&host)));
    assert_eq!((client.is_joined(key), client.is_visiting(key)), (true, true));
}

#[test]
fn a_link_the_application_closes_is_closed_reported_left_and_opened_again_after_the_retry_delay() {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    client.close_peer(key, T + 100);
    assert_eq!(drain(&mut client), [ClientOutput::CloseLink { peer: key }, peer_left(&peer)]);
    assert!(!client.is_joined(key));
    let view = &client.peers()[0];
    assert_eq!((view.joined, view.identity, view.pose), (false, None, None));

    // Closing it again does nothing, and nothing that still arrives from the link counts.
    client.close_peer(key, T + 101);
    client.link_reliable(key, scene(manifest(1)), T + 101);
    client.link_reliable(key, hello(&peer), T + 101);
    assert!(!client.send_scene(key, manifest(1), T + 101));
    assert_eq!(drain(&mut client), []);

    // The peer is still introduced, so its link is opened again like any that failed.
    assert_eq!(client.next_deadline_ms(), Some(T + 2_100));
    client.tick(T + 2_099);
    assert_eq!(drain(&mut client), []);
    client.tick(T + 2_100);
    assert_eq!(
        drain(&mut client),
        [ClientOutput::OpenLink { peer: key, initiator: is_initiator(&client.key(), &key) }]
    );
    join(&mut client, &peer, T + 2_200);
    assert_eq!(drain(&mut client).last(), Some(&peer_joined(&peer)));
    assert!(client.is_joined(key));

    // A link that is still opening is closed too, with no join to undo.
    client.link_closed(key, T + 3_000);
    client.tick(T + 5_000);
    drain(&mut client);
    client.close_peer(key, T + 5_100);
    assert_eq!(drain(&mut client), [ClientOutput::CloseLink { peer: key }]);
    assert_eq!(client.next_deadline_ms(), Some(T + 7_100));

    // A peer that is not introduced has no link to close.
    client.close_peer(device(9).key.public(), T + 5_200);
    assert_eq!(drain(&mut client), []);
}

#[test]
fn a_peer_the_application_closed_is_linked_again_at_once_if_it_makes_the_offer() {
    let mut client = client(1);
    let me = client.key();
    let (initiator, responder) = smaller_and_larger(&me);
    sign_in(&mut client, N0, T);
    for peer in [&initiator, &responder] {
        introduce(&mut client, N0, peer, true, true, T);
        join(&mut client, peer, T);
    }
    drain(&mut client);
    client.close_peer(initiator.key.public(), T + 10);
    client.close_peer(responder.key.public(), T + 10);
    drain(&mut client);

    // The retry rules are those of any failed link. The peer that makes the offer is taken up
    // on it at once: the retry delay keeps nobody out.
    deliver_signal(&mut client, N0, &initiator, signed(&initiator, &me, 1, b"offer"), T + 20);
    assert_eq!(
        drain(&mut client),
        [
            ClientOutput::OpenLink { peer: initiator.key.public(), initiator: false },
            ClientOutput::Signal { peer: initiator.key.public(), payload: b"offer".to_vec() },
        ]
    );
    // Where this client makes the offer, the peer waits out the delay.
    deliver_signal(&mut client, N0, &responder, signed(&responder, &me, 1, b"answer"), T + 20);
    assert_eq!(drain(&mut client), []);
    client.tick(T + 2_010);
    assert_eq!(drain(&mut client), [ClientOutput::OpenLink { peer: responder.key.public(), initiator: true }]);
}

#[test]
fn closing_a_link_for_the_application_does_exactly_what_undecodable_bytes_from_the_peer_do() {
    let peer = device(2);
    let key = peer.key.public();
    // Every state a link can be in, by name.
    let states = ["not introduced", "opening", "open, no hello", "hello, not open", "joined", "waiting to retry"];
    let build = |state: &str| {
        let mut client = client(1);
        sign_in(&mut client, N0, T);
        client.set_pose(pose_at(0.0), T);
        if state != "not introduced" {
            introduce(&mut client, N0, &peer, true, true, T);
        }
        match state {
            "open, no hello" => client.link_opened(key, T),
            "hello, not open" => client.link_reliable(key, hello(&peer), T),
            "joined" => join(&mut client, &peer, T),
            "waiting to retry" => client.link_closed(key, T),
            _ => {}
        }
        drain(&mut client);
        client
    };

    let mut left = 0;
    for state in states {
        let (mut closed, mut errored) = (build(state), build(state));
        closed.close_peer(key, T + 100);
        errored.link_protocol_error(key, T + 100);
        let mut logs = [drain(&mut closed), drain(&mut errored)];
        // And the same follows from the same: the wait, the retry, the next join.
        for (client, log) in [&mut closed, &mut errored].into_iter().zip(&mut logs) {
            for now in [T + 2_099, T + 2_100, T + 2_101] {
                client.tick(now);
                log.extend(drain(client));
            }
            join(client, &peer, T + 2_200);
            log.extend(drain(client));
            client.tick(T + 30_000);
            log.extend(drain(client));
        }
        assert_eq!(logs[0], logs[1], "{state}");
        assert_eq!(closed.peers(), errored.peers(), "{state}");
        assert_eq!(closed.next_deadline_ms(), errored.next_deadline_ms(), "{state}");
        left += logs[0].iter().filter(|output| **output == peer_left(&peer)).count();
    }
    assert_eq!(left, 1, "only the joined peer was there to leave");
}

/// A source of numbers for the test below that gives the same ones each run (xorshift).
struct Dice(u64);

impl Dice {
    /// A number below `sides`.
    fn roll(&mut self, sides: u64) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % sides) as usize
    }

    /// True once in `sides` rolls.
    fn one_in(&mut self, sides: u64) -> bool {
        self.roll(sides) == 0
    }
}

/// What the events say stands now, as a second state machine beside the client would add them
/// up: who is joined, who is a visitor of the client's bubble, and whose bubble the client is a
/// visitor of.
#[derive(Default)]
struct Told {
    joined: BTreeSet<PeerKey>,
    visitors: BTreeSet<PeerKey>,
    visiting: BTreeSet<PeerKey>,
    /// The hosts a visit to which was reported started or refused, and not over since.
    reported: BTreeSet<PeerKey>,
    /// How many changes and scenes were told of, so that the test can show it saw some.
    counts: [usize; 4],
}

impl Told {
    /// Takes in the outputs of one step of the test, and checks what the docs of the events
    /// promise: each end follows its beginning, nothing begins twice, a scene and a pose come
    /// from a joined peer only, and one step changes one thing at most once.
    fn take(&mut self, outputs: &[ClientOutput]) {
        let mut changed = Vec::new();
        for output in outputs {
            let ClientOutput::Event(event) = output else { continue };
            match event {
                ClientEvent::PeerJoined { peer, .. } => {
                    assert!(self.joined.insert(*peer), "joined twice");
                    changed.push((0, *peer));
                }
                ClientEvent::PeerLeft { peer } => {
                    assert!(self.joined.remove(peer), "left without having joined");
                    changed.push((0, *peer));
                }
                ClientEvent::PeerScene { peer, .. } => {
                    assert!(self.joined.contains(peer), "a scene from a peer that is not joined");
                    self.counts[3] += 1;
                }
                ClientEvent::PeerPose { peer, .. } => {
                    assert!(self.joined.contains(peer), "a pose from a peer that is not joined");
                }
                ClientEvent::VisitorJoined { peer } => {
                    assert!(self.visitors.insert(*peer), "a visitor twice");
                    changed.push((1, *peer));
                }
                ClientEvent::VisitorLeft { peer } => {
                    assert!(self.visitors.remove(peer), "a visitor left that never came");
                    changed.push((1, *peer));
                }
                ClientEvent::VisitStarted { host } => {
                    assert!(self.visiting.insert(*host), "a visit started twice");
                    self.reported.insert(*host);
                    changed.push((2, *host));
                }
                ClientEvent::VisitRefused { host, .. } => {
                    assert!(!self.visiting.contains(host), "a visit refused while it lasts");
                    self.reported.insert(*host);
                }
                ClientEvent::VisitOver { host } => {
                    assert!(self.reported.remove(host), "a visit over that was neither started nor refused");
                    if self.visiting.remove(host) {
                        changed.push((2, *host));
                    }
                }
                _ => {}
            }
        }
        for (kind, _) in &changed {
            self.counts[*kind] += 1;
        }
        let changes = changed.len();
        changed.sort();
        changed.dedup();
        assert_eq!(changed.len(), changes, "one call changed the same thing twice: {outputs:?}");
    }
}

#[test]
fn whatever_happens_the_events_add_up_to_what_the_point_queries_say() {
    let others: Vec<DeviceIdentity> = (2..7).map(device).collect();
    let keys: Vec<PeerKey> = others.iter().map(|other| other.key.public()).collect();
    // A row of small boxes along x, one for each of the others to host, all within reach of an
    // avatar somewhere between them.
    let boxes: Vec<BubbleBounds> = (0..5).map(|n| bounds([4 + 6 * n, 4], [2, 2])).collect();
    let mine = [bounds_owned_by(N0, 0), bounds_owned_by(N1, 0)];
    let worlds = [world(), vec![], vec![challenge(N0).0]];
    let mut counts = [0usize; 4];

    for seed in 1..=20u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut client = client(1);
        let mut told = Told::default();
        // What the client asked of each node and the node has not answered, oldest first.
        let mut visits_asked: BTreeMap<NodeSlot, VecDeque<PeerKey>> = BTreeMap::new();
        let mut claims_asked: BTreeMap<NodeSlot, VecDeque<BubbleBounds>> = BTreeMap::new();
        let mut now = T;

        for step in 0..4_000 {
            now += dice.roll(1_500) as u64;
            let slot = [N0, N1][dice.roll(2)];
            let nth = dice.roll(others.len() as u64);
            let (other, key) = (&others[nth], keys[nth]);
            match dice.roll(27) {
                // A node that is not connected is connected, and one that is, now and then again.
                0 | 1 if client.node_id(slot).is_none() || dice.one_in(20) => sign_in(&mut client, slot, now),
                1 if dice.one_in(12) => client.node_disconnected(slot, now),
                1 if dice.one_in(12) => client.node_received(slot, NodeToClient::Bye(ByeReason::Expired), now),
                2 | 3 => introduce(&mut client, slot, other, dice.one_in(2), dice.one_in(2), now),
                4 => gone(&mut client, slot, other, now),
                5 | 6 => client.link_opened(key, now),
                // Now and then the certificate in a `Hello` is somebody else's.
                7 | 8 if dice.one_in(10) => client.link_reliable(key, hello(&others[(nth + 1) % others.len()]), now),
                7 | 8 => client.link_reliable(key, hello(other), now),
                9 => client.link_reliable(key, scene(manifest(step as u8)), now),
                10 => client.link_datagram(key, datagram(step as u16, 1.0), now),
                11 if dice.one_in(2) => client.link_closed(key, now),
                12 if dice.one_in(2) => client.close_peer(key, now),
                13 if dice.one_in(2) => client.link_protocol_error(key, now),
                14 | 15 => list_bubbles_at(&mut client, slot, vec![bubble(other, boxes[nth])], vec![], now),
                16 if dice.one_in(2) => list_bubbles_at(&mut client, slot, vec![], vec![key], now),
                17 | 18 => client.set_pose(standing_on(dice.roll(40) as f32, 5.0), now),
                // The node answers the oldest visit asked of it. Once in a while it answers one
                // that was never asked for, which ends its connection.
                19 | 20 => match visits_asked.entry(slot).or_default().pop_front() {
                    Some(host) if dice.one_in(4) => {
                        let reason = VisitRefusal::Full;
                        client.node_received(slot, NodeToClient::VisitRefused { host, reason }, now);
                    }
                    Some(host) => client.node_received(slot, NodeToClient::Visiting { host }, now),
                    None if dice.one_in(30) => admit(&mut client, slot, other, now),
                    None => {}
                },
                21 if dice.one_in(2) => end_visit(&mut client, slot, other, now),
                22 if dice.one_in(3) => tell_visitor_left(&mut client, slot, other, now),
                22 => tell_of_visitor(&mut client, slot, other, now),
                23 if dice.one_in(4) => client.release(now),
                23 => client.claim(mine[dice.roll(2)], 2 + dice.roll(5) as u16, now),
                24 => match claims_asked.entry(slot).or_default().pop_front() {
                    Some(bounds) if dice.one_in(4) => {
                        let reason = ClaimRefusal::Taken;
                        client.node_received(slot, NodeToClient::ClaimRefused { bounds, reason }, now);
                    }
                    Some(bounds) => client.node_received(slot, NodeToClient::Claimed { bounds }, now),
                    None => {}
                },
                25 if dice.one_in(40) => {
                    client.leave(now);
                    visits_asked.clear();
                    claims_asked.clear();
                }
                25 if dice.one_in(8) => client.set_world(worlds[dice.roll(3)].clone()),
                25 => assert_eq!(client.send_scene(key, manifest(step as u8), now), told.joined.contains(&key)),
                _ => client.tick(now),
            }

            let outputs = drain(&mut client);
            for output in &outputs {
                match output {
                    ClientOutput::SendNode { node, message: ClientToNode::Visit { host } } => {
                        visits_asked.entry(*node).or_default().push_back(*host);
                    }
                    ClientOutput::SendNode { node, message: ClientToNode::Claim { bounds, .. } } => {
                        claims_asked.entry(*node).or_default().push_back(*bounds);
                    }
                    ClientOutput::Event(ClientEvent::NodeLost { node, .. }) => {
                        visits_asked.remove(node);
                        claims_asked.remove(node);
                    }
                    _ => {}
                }
            }
            told.take(&outputs);

            // After every step, the queries say what the events so far add up to, and so do
            // the lists.
            for key in &keys {
                let said = (client.is_joined(*key), client.is_visitor(*key), client.is_visiting(*key));
                let added_up = (told.joined.contains(key), told.visitors.contains(key), told.visiting.contains(key));
                assert_eq!(said, added_up, "seed {seed}, step {step}: {outputs:?}");
            }
            let joined: Vec<PeerKey> = client.peers().iter().filter(|view| view.joined).map(|view| view.peer).collect();
            let visiting: Vec<PeerKey> = client
                .visits()
                .iter()
                .filter(|visit| visit.status == VisitStatus::Visiting)
                .map(|visit| visit.host)
                .collect();
            assert_eq!(joined, told.joined.iter().copied().collect::<Vec<_>>());
            assert_eq!(client.visitors(), told.visitors.iter().copied().collect::<Vec<_>>());
            assert_eq!(visiting, told.visiting.iter().copied().collect::<Vec<_>>());
        }
        for (total, count) in counts.iter_mut().zip(told.counts) {
            *total += count;
        }
    }

    // The runs did go through what they are about: links, visitors and visits came and went,
    // and scenes were passed up.
    let [links, visitors, visits, scenes] = counts;
    assert!(links >= 100 && visitors >= 100 && visits >= 100 && scenes >= 100, "{counts:?}");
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
