//! Tests that drive [`Client`] directly with hand-built messages and a simulated clock.

use mv_proto::mv_identity::{Bytes32, DeviceKey, RootKey};
use mv_proto::{Message, Transform, district_nodes};

use super::*;
mod avatars;
mod skyline;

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
const N2: NodeSlot = NodeSlot(2);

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

/// Connects and signs in to a node in the version it is offered next.
fn welcome(client: &mut Client, slot: NodeSlot, params: SessionParams, now: u64) {
    let (node, nonce) = challenge(slot);
    client.node_connected(slot, node, now);
    client.node_received(slot, NodeToClient::Challenge { node, nonce }, now);
    client.node_received(slot, NodeToClient::Welcome(params), now);
}

/// Signs in to a node that may say nothing for as long as it likes, so a test that lets time pass is about
/// nothing but what it tests. What the client says first of all is left out of its outputs. Both are
/// tested in `versions.rs`.
fn sign_in_with(client: &mut Client, slot: NodeSlot, params: SessionParams, now: u64) {
    welcome(client, slot, params, now);
    client.nodes.get_mut(&slot).expect("it has just connected").quiet = true;
    let speaks = |output: &ClientOutput| matches!(output, ClientOutput::SendNode { node, message: ClientToNode::Speaks { .. } } if *node == slot);
    client.outputs.retain(|output| !speaks(output));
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

/// A pose as a peer hears it: packed and unpacked again.
fn as_sent(pose: Pose) -> Pose {
    mv_proto::PackedPose::pack(&pose).unwrap().unpack()
}

/// What a pose that was sent says, packed or not, with its time taken near `T`.
fn posed(message: &PeerDatagram) -> Posed {
    message.clone().posed(T)
}

fn pose_sequences(outputs: &[ClientOutput]) -> Vec<u16> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::SendDatagram { message, .. } => Some(posed(message).sequence),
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
    pose_times_at(client, from, to, |client, now| client.tick(now))
}

/// The same while the avatar stays where it is and moves its head up and down all the time, so that
/// it never stands still.
fn pose_times_restless(client: &mut Client, from: u64, to: u64) -> Vec<u64> {
    let down = client.pose.expect("a pose has been set");
    let mut up = down;
    up.head.position[1] += 2.0 * STILL_M;
    pose_times_at(client, from, to, |client, now| client.set_pose(if now % 2 == 0 { up } else { down }, now))
}

fn pose_times_at(client: &mut Client, from: u64, to: u64, step: impl Fn(&mut Client, u64)) -> Vec<u64> {
    let mut times = Vec::new();
    for now in from..=to {
        step(client, now);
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

/// A distance that [`pose_interval_ms`] puts in the tier with this interval whatever the pair's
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
    assert_eq!(*version, NODE_VERSION);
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

/// An hour ahead of the time the tests start at: what a clock says until it is put right.
const AHEAD: u64 = T + 3_600_000;

#[test]
fn a_clock_that_is_set_back_puts_off_no_announce() {
    // The avatar stands, so the next is due at the heartbeat, of which some is over.
    let mut client = client(1);
    sign_in(&mut client, N0, AHEAD);
    sign_in(&mut client, N1, AHEAD);
    client.set_pose(standing_at(0.0), AHEAD);
    client.tick(AHEAD + 300);
    drain(&mut client);
    client.tick(T);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.next_deadline_ms(), Some(T + HEARTBEAT - 300));
    client.tick(T + HEARTBEAT - 300);
    assert_eq!(announces(&drain(&mut client)).len(), 2, "one to each node");

    // It moves, so the next is due at the minimum interval.
    client.set_pose(standing_at(5.0), T - 60_000);
    assert_eq!(drain(&mut client), vec![]);
    client.tick(T - 60_000 + 100);
    assert_eq!(announces(&drain(&mut client)).len(), 2);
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
fn a_peer_that_keeps_signalling_cannot_keep_an_attempt_that_never_opens_alive() {
    let mut client = client(1);
    let me = client.key();
    let (initiator, _) = smaller_and_larger(&me);
    sign_in(&mut client, N0, T);
    introduce(&mut client, N0, &initiator, true, true, T);
    drain(&mut client);

    // The first signal of the attempt comes late in it, and the attempt gets its whole timeout
    // from there.
    deliver_signal(&mut client, N0, &initiator, signed(&initiator, &me, 1, b"offer"), T + 10_000);
    drain(&mut client);
    assert_eq!(client.next_deadline_ms(), Some(T + 25_000));

    // The peer then signals every second and never opens the link. Each signal is valid and is
    // handed to the transport, and none of them moves the time the attempt is given up.
    for n in 1..=14 {
        let at = T + 10_000 + n * 1000;
        deliver_signal(&mut client, N0, &initiator, signed(&initiator, &me, 1 + n, b"candidate"), at);
        client.tick(at);
        let peer = initiator.key.public();
        assert_eq!(drain(&mut client), vec![ClientOutput::Signal { peer, payload: b"candidate".to_vec() }]);
        assert_eq!(client.next_deadline_ms(), Some(T + 25_000), "after {n} more signals");
    }
    client.tick(T + 24_999);
    assert_eq!(drain(&mut client), vec![]);
    client.tick(T + 25_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: initiator.key.public() }]);

    // The attempt after it has a first signal of its own.
    client.tick(T + 27_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::OpenLink { peer: initiator.key.public(), initiator: false }]);
    assert_eq!(client.next_deadline_ms(), Some(T + 42_000));
    deliver_signal(&mut client, N0, &initiator, signed(&initiator, &me, 100, b"offer"), T + 30_000);
    assert_eq!(client.next_deadline_ms(), Some(T + 45_000));
    deliver_signal(&mut client, N0, &initiator, signed(&initiator, &me, 101, b"candidate"), T + 44_000);
    assert_eq!(client.next_deadline_ms(), Some(T + 45_000));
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
fn a_pose_that_is_not_all_numbers_is_dropped() {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    let send = |client: &mut Client, sequence, pose| {
        client.link_datagram(key, PeerDatagram::Pose { sequence, time_ms: T, interval_ms: 125, pose }, T + 10);
        !heard(&drain(client)).is_empty()
    };
    let send_with = |client: &mut Client, sequence, pose| {
        let program = b"behind it".to_vec();
        let message = PeerDatagram::PoseWith { sequence, time_ms: T, interval_ms: 125, pose, program };
        client.link_datagram(key, message, T + 10);
        !heard(&drain(client)).is_empty()
    };
    let hand = Transform { position: [0.0; 3], rotation: [0.0, f32::NEG_INFINITY, 0.0, 1.0] };
    for wrong in [
        Pose { position: [0.0, f32::NAN, 0.0], ..pose_at(1.0) },
        Pose { velocity: [f32::INFINITY, 0.0, 0.0], ..pose_at(1.0) },
        Pose { head: Transform::at([0.0, 0.0, f32::NAN]), ..pose_at(1.0) },
        Pose { right_hand: Some(hand), ..pose_at(1.0) },
    ] {
        assert!(!send(&mut client, 7, wrong), "{wrong:?}");
        // With a section behind it nothing of it is passed on either.
        assert!(!send_with(&mut client, 7, wrong), "{wrong:?}");
    }
    // The dropped ones used up no number.
    assert!(send(&mut client, 7, pose_at(1.0)));
    assert!(send_with(&mut client, 8, pose_at(1.0)));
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
    let posed = Posed { sequence: 0, time_ms: T + 5001, interval_ms: 1000, pose: pose_at(1.0), program: None };
    let message = PeerDatagram::of_pose(posed);
    assert!(matches!(message, PeerDatagram::Packed { .. }));
    assert!(outputs.contains(&ClientOutput::SendDatagram { peer: peer.key.public(), message }));

    // Pose first, joined later.
    let mut client = self::client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(pose_at(1.0), T);
    introduce(&mut client, N0, &peer, true, true, T);
    client.link_opened(peer.key.public(), T + 1);
    drain(&mut client);
    client.link_reliable(peer.key.public(), hello(&peer), T + 2);
    let posed = Posed { sequence: 0, time_ms: T, interval_ms: 1000, pose: pose_at(1.0), program: None };
    let message = PeerDatagram::of_pose(posed);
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

        let times = pose_times_restless(&mut client, T + 1, T + 4000);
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
        .expect("there is a hysteresis band around the fastest tier");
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

    client.tick(T + 400);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![2]);
    client.tick(T + 400);
    client.tick(T + 524);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![]);
    client.tick(T + 525);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![3]);
    // The same in the quiet, where a second lies between two of them.
    client.tick(T + 10_000);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![4]);
    client.tick(T + 10_999);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![]);
    client.tick(T + 11_000);
    assert_eq!(pose_sequences(&drain(&mut client)), vec![5]);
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
    let posed = Posed { sequence: 0, time_ms: T, interval_ms: 1000, pose: pose_at(0.0), program: None };
    let message = PeerDatagram::of_pose(posed);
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
                ClientOutput::SendDatagram { message, .. } => {
                    let Posed { time_ms, interval_ms, .. } = posed(message);
                    Some((time_ms, interval_ms))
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
// Standing still
// ---------------------------------------------------------------------------------------------

/// A pose as it went out, and when.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Sent {
    at: u64,
    sequence: u16,
    time_ms: u64,
    interval_ms: u16,
    pose: Pose,
}

/// Hands the client the pose `pose_at` gives for each time from `from` to `to`, every `STEP` ms as a
/// page does, and returns every pose that went to `peer`.
fn stepped(client: &mut Client, peer: PeerKey, from: u64, to: u64, pose_at: impl Fn(u64) -> Pose) -> Vec<Sent> {
    let mut sent = Vec::new();
    for at in (from..=to).step_by(STEP as usize) {
        client.set_pose(pose_at(at), at);
        client.tick(at);
        sent.extend(poses_to(&drain(client), peer, at));
    }
    sent
}

/// The poses for `peer` among `outputs`, which went out at `at`.
fn poses_to(outputs: &[ClientOutput], peer: PeerKey, at: u64) -> Vec<Sent> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::SendDatagram { peer: to, message } if *to == peer => {
                let Posed { sequence, time_ms, interval_ms, pose, .. } = posed(message);
                Some(Sent { at, sequence, time_ms, interval_ms, pose })
            }
            _ => None,
        })
        .collect()
}

/// How often a page hands over its pose, here a divisor of every interval.
const STEP: u64 = 25;

/// A client and a joined peer `metres` away from its place at the origin, where it has stood since
/// `T`, long enough to have gone quiet, and what it was sent of that.
fn a_quiet_client(metres: f32) -> (Client, PeerKey, Vec<Sent>) {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    client.link_datagram(key, datagram(0, metres), T);
    let sent = stepped(&mut client, key, T, T + 5_000, |_| pose_at(0.0));
    (client, key, sent)
}

#[test]
fn somebody_who_stands_still_is_told_of_several_times_at_the_full_rate_and_then_once_a_second() {
    assert_eq!((QUIET_AFTER_MS, QUIET_INTERVAL_MS), (500, 1_000));
    // The poses an application sets may say that the avatar has a velocity where it does not move,
    // as one that walks against a wall does.
    assert_ne!(pose_at(0.0).velocity, [0.0; 3]);
    for interval in [125u32, 250] {
        let (mut client, _, sent) = a_quiet_client(distance_in_tier(interval));
        let times: Vec<u64> = sent.iter().map(|sent| sent.at - T).collect();
        let full = (0..=500).step_by(interval as usize);
        assert_eq!(times, full.chain([1_500, 2_500, 3_500, 4_500]).collect::<Vec<_>>());
        // The one that begins the quiet says that the avatar has stopped, and so does all that
        // comes after it.
        for sent in &sent {
            let velocity = if sent.at < T + 500 { pose_at(0.0).velocity } else { [0.0; 3] };
            assert_eq!(sent.pose, Pose { velocity, ..pose_at(0.0) });
            // The pose is as new as ever, and the interval the one it will be sent at again.
            assert_eq!((sent.time_ms, u32::from(sent.interval_ms)), (sent.at, interval));
        }
        // Who keeps the client's deadlines is not woken for more either.
        assert_eq!(client.next_deadline_ms(), Some(T + 5_500));
        client.tick(T + 5_499);
        assert_eq!(drain(&mut client), []);
    }
}

#[test]
fn the_slowest_interval_is_the_same_for_somebody_who_stands_still() {
    let key = device(2).key.public();
    let run = |pose: fn(u64) -> Pose| {
        let (mut client, peer) = client_with_joined_peer(false);
        client.link_datagram(peer.key.public(), datagram(0, 1.0), T);
        stepped(&mut client, key, T, T + 10_000, pose)
    };
    let still = run(|_| pose_at(0.0));
    // Nor is anything different about the poses themselves, also if the avatar moves again.
    assert!(still.iter().all(|sent| sent.pose == pose_at(0.0)));
    let walks = run(|at| pose_at(if at < T + 5_300 { 0.0 } else { (at - T - 5_300) as f32 * 0.003 }));
    let at = |sent: &[Sent]| sent.iter().map(|sent| (sent.at, sent.time_ms, sent.sequence)).collect::<Vec<_>>();
    assert_eq!(at(&still), (0..=10).map(|n| (T + n * 1000, T + n * 1000, n as u16)).collect::<Vec<_>>());
    assert_eq!(at(&walks), at(&still));
}

#[test]
fn the_first_real_movement_ends_the_quiet_with_the_pose_that_was_left_and_the_new_one() {
    let (mut client, peer, before) = a_quiet_client(1.0);
    let last = before.last().unwrap();
    assert_eq!(last.at, T + 4_500);
    // It walks at 3 m/s from T + 5200 on, so the step after that is the first that shows it.
    let walk = |at: u64| pose_at(at.saturating_sub(T + 5_200) as f32 * 0.003);
    let sent = stepped(&mut client, peer, T + 5_025, T + 6_000, walk);

    let stood = Sent {
        at: T + 5_225,
        sequence: last.sequence + 1,
        time_ms: T + 5_200,
        interval_ms: 125,
        pose: Pose { velocity: [0.0; 3], ..pose_at(0.0) },
    };
    assert_eq!(sent[0], stood, "where it stood until the step before");
    let moved = Sent { sequence: last.sequence + 2, time_ms: T + 5_225, pose: as_sent(walk(T + 5_225)), ..stood };
    assert_eq!(sent[1], moved);
    // From there on as ever: one pose an interval, each as it was set.
    for (index, sent) in sent[1..].iter().enumerate() {
        let at = T + 5_225 + index as u64 * 125;
        assert_eq!((sent.at, sent.sequence), (at, moved.sequence + index as u16));
        assert_eq!((sent.time_ms, sent.pose), (at, as_sent(walk(at))));
    }
}

#[test]
fn a_movement_soon_after_a_pose_waits_for_the_interval_and_one_after_it_has_nothing_to_add() {
    // The last pose of the quiet went out at T + 4500, and the next is due an interval later at the
    // full rate. Until then the receiver misses nothing that it did not miss before.
    let soon = |moves_at: u64, peer: PeerKey, client: &mut Client| {
        let place = move |at: u64| pose_at(if at < moves_at { 0.0 } else { 1.0 });
        stepped(client, peer, T + 4_525, T + 4_750, place)
    };
    for (moves_after, sent_at) in [(50, 4_625), (125, 4_625), (150, 4_650)] {
        let (mut client, peer) = client_with_joined_peer(true);
        let key = peer.key.public();
        client.link_datagram(key, datagram(0, 1.0), T);
        stepped(&mut client, key, T, T + 4_500, |_| pose_at(0.0));
        let sent = soon(T + 4_500 + moves_after, key, &mut client);
        let first = sent[0];
        if moves_after == 150 {
            // The step before the movement is a whole interval after the last pose.
            assert_eq!((first.at, first.time_ms, first.pose.position[0]), (T + sent_at, T + 4_625, 0.0));
            assert_eq!((sent[1].at, sent[1].time_ms, sent[1].pose), (T + sent_at, T + 4_650, pose_at(1.0)));
        } else {
            assert_eq!((first.at, first.time_ms, first.pose), (T + sent_at, T + sent_at, pose_at(1.0)));
            assert_eq!(sent.iter().filter(|sent| sent.at == first.at).count(), 1);
        }
    }
}

#[test]
fn the_pose_that_was_left_never_has_the_time_of_another_or_an_older_one_than_the_last() {
    // Set twice within one millisecond: it still was where it stood the millisecond before.
    let (mut client, peer, _) = a_quiet_client(1.0);
    client.set_pose(pose_at(0.0), T + 5_200);
    client.set_pose(pose_at(1.0), T + 5_200);
    let sent = poses_to(&drain(&mut client), peer, T + 5_200);
    assert_eq!(sent.iter().map(|sent| sent.time_ms).collect::<Vec<_>>(), [T + 5_199, T + 5_200]);

    // An application that lets the client tick and sets a pose only when there is a new one: the
    // last pose sent has the time of the last one set, and there is no later moment to speak for.
    let (mut client, peer, before) = a_quiet_client(1.0);
    assert_eq!(before.last().unwrap().time_ms, T + 4_500);
    client.tick(T + 5_500);
    client.tick(T + 6_500);
    assert_eq!(poses_to(&drain(&mut client), peer, 0).iter().map(|s| s.time_ms).collect::<Vec<_>>(), [T + 5_000; 2]);
    client.set_pose(pose_at(1.0), T + 7_000);
    let sent = poses_to(&drain(&mut client), peer, T + 7_000);
    assert_eq!(sent.iter().map(|sent| (sent.time_ms, sent.pose)).collect::<Vec<_>>(), [(T + 7_000, pose_at(1.0))]);

    // Whatever an avatar does, the times and the numbers of one link only ever rise.
    let (mut client, peer, mut all) = a_quiet_client(1.0);
    let mut x = 0.0;
    let mut now = T + 5_000;
    for round in 0..400u64 {
        // It stands for anything from nothing to 1.6 s, and then takes a step.
        now += 1 + round * 37 % 1_600;
        client.tick(now - 1);
        all.extend(poses_to(&drain(&mut client), peer, now));
        client.set_pose(pose_at(x), now);
        x += 0.02;
        client.set_pose(pose_at(x), now + round % 3);
        all.extend(poses_to(&drain(&mut client), peer, now));
        now += 3;
    }
    assert!(all.windows(2).all(|pair| pair[1].sequence == pair[0].sequence + 1), "a number was left out");
    assert!(all.windows(2).all(|pair| pair[1].time_ms >= pair[0].time_ms), "a time went back");
}

#[test]
fn a_slow_drift_is_movement_in_the_end_and_a_tremble_is_not() {
    // Somebody who strolls moves less than a centimetre from one step to the next, and is never quiet.
    let (mut client, peer) = client_with_joined_peer(true);
    let peer = peer.key.public();
    client.link_datagram(peer, datagram(0, 1.0), T);
    let sent = stepped(&mut client, peer, T, T + 5_000, |at| pose_at((at - T) as f32 * 0.0003));
    assert_eq!(sent.len(), 41);
    assert!(sent.iter().all(|sent| sent.pose == as_sent(pose_at((sent.at - T) as f32 * 0.0003))));
    // Two millimetres a second: after five seconds it has drifted a centimetre, and that is told.
    let (mut client, peer, _) = a_quiet_client(1.0);
    let drift = |at: u64| pose_at((at - T - 5_000) as f32 * 2e-6);
    let sent = stepped(&mut client, peer, T + 5_025, T + 25_000, drift);
    let places: BTreeSet<u32> = sent.iter().map(|sent| (sent.pose.position[0] * 1000.0).round() as u32).collect();
    assert!(places.len() >= 4, "{places:?}");
    for sent in &sent {
        assert!((sent.pose.position[0] - drift(sent.time_ms).position[0]).abs() <= STILL_M + 1e-4);
    }
    // Less than that, to and fro for as long as it likes, is told as standing still, and the pose is
    // the one it stood in: a receiver sees nothing jump once a second.
    let (mut client, peer, _) = a_quiet_client(1.0);
    let tremble = |at: u64| pose_at(if (at / STEP).is_multiple_of(2) { 0.009 } else { -0.009 });
    let sent = stepped(&mut client, peer, T + 5_025, T + 25_000, tremble);
    assert_eq!(sent.len(), 20);
    assert!(sent.iter().all(|sent| sent.pose.position == [0.0; 3]));
}

#[test]
fn a_centimetre_and_a_degree_of_the_body_the_head_or_a_hand_are_real_movement() {
    assert_eq!((STILL_M, STILL_DEG), (0.01, 1.0));
    /// Turns by `degrees` about an axis, from a rotation that is not the simplest there is.
    fn turned(degrees: f32) -> [f32; 4] {
        let half = (50.0 + degrees).to_radians() / 2.0;
        [0.6 * half.sin(), 0.0, 0.8 * half.sin(), half.cos()]
    }
    let hand = Transform { position: [0.3, 1.2, 0.1], rotation: turned(0.0) };
    let base = Pose {
        position: [1.0, 2.0, 3.0],
        velocity: [0.0; 3],
        head: Transform { position: [1.0, 3.6, 3.0], rotation: turned(0.0) },
        left_hand: None,
        right_hand: Some(hand),
    };
    let changed = |change: &dyn Fn(&mut Pose)| {
        let mut pose = base;
        change(&mut pose);
        pose
    };
    let still = [
        base,
        changed(&|pose| pose.velocity = [3.0; 3]),
        changed(&|pose| pose.position[1] += 0.009),
        changed(&|pose| pose.head.position[2] -= 0.009),
        changed(&|pose| pose.head.rotation = turned(0.9)),
        changed(&|pose| pose.head.rotation = turned(0.0).map(|part| -part)),
        changed(&|pose| pose.right_hand = Some(Transform { rotation: turned(-0.9), ..hand })),
    ];
    let moved = [
        changed(&|pose| pose.position[1] += 0.011),
        changed(&|pose| pose.head.position[2] -= 0.011),
        changed(&|pose| pose.head.rotation = turned(1.1)),
        changed(&|pose| pose.right_hand = Some(Transform { position: [0.311, 1.2, 0.1], ..hand })),
        changed(&|pose| pose.right_hand = Some(Transform { rotation: turned(-1.1), ..hand })),
        changed(&|pose| pose.right_hand = None),
        changed(&|pose| pose.left_hand = Some(hand)),
        changed(&|pose| pose.position[0] = f32::NAN),
        changed(&|pose| pose.head.rotation[3] = f32::NAN),
    ];
    for pose in still {
        assert!(stands(&base, &pose) && stands(&pose, &base), "{pose:?}");
    }
    for pose in moved {
        assert!(!stands(&base, &pose) && !stands(&pose, &base), "{pose:?}");
    }
}

#[test]
fn a_peer_that_joins_in_the_quiet_is_sent_the_pose_at_once_and_has_a_quiet_of_its_own() {
    let (mut client, first, _) = a_quiet_client(1.0);
    let second = device(3);
    let key = second.key.public();
    introduce(&mut client, N0, &second, true, true, T + 5_100);
    join(&mut client, &second, T + 5_100);
    client.link_datagram(key, datagram(0, 1.0), T + 5_110);
    let sent = poses_to(&drain(&mut client), key, T + 5_110);
    assert_eq!(sent.len(), 2, "one for the join and one for the interval, now that it is known");
    assert!(sent.iter().all(|sent| sent.pose.position == [0.0; 3]));

    let mut to_both = [0, 0];
    for at in (T + 5_125..=T + 10_100).step_by(STEP as usize) {
        client.set_pose(pose_at(0.0), at);
        let outputs = drain(&mut client);
        to_both[0] += poses_to(&outputs, first, at).len();
        to_both[1] += poses_to(&outputs, key, at).len();
    }
    assert_eq!(to_both[0], 5, "the first hears no more of it than before");
    // Four more in the half second after it joined, the last of which begins its quiet.
    assert!((8..=9).contains(&to_both[1]), "{to_both:?}");
}

#[test]
fn a_change_of_interval_is_told_at_once_in_the_quiet_and_does_not_end_it() {
    let (near, medium, far) = (1.0, distance_in_tier(250), distance_in_tier(1000));
    let (mut client, peer, _) = a_quiet_client(near);
    let mut now = T + 5_000;
    for (sequence, (metres, interval)) in [(medium, 250), (near, 125), (far, 1000), (near, 125)].into_iter().enumerate()
    {
        now += 100;
        client.set_pose(pose_at(0.0), now);
        client.link_datagram(peer, datagram(1 + sequence as u16, metres), now);
        let sent = poses_to(&drain(&mut client), peer, now);
        assert_eq!(sent.iter().map(|sent| (sent.time_ms, sent.interval_ms)).collect::<Vec<_>>(), [(now, interval)]);
        assert_eq!(client.next_deadline_ms(), Some(now + 1_000), "at {metres} m");
    }
}

#[test]
fn a_visit_that_begins_around_somebody_who_stands_still_tells_the_host_where_they_stand() {
    let host = device(2);
    let key = host.key.public();
    let mut client = client_linked_to_a_host(Some((1.0, 3.0)), &host);
    // The host stands beside its block and is sent poses at the fastest interval as it is, so the
    // visit changes nothing about the interval.
    introduce(&mut client, N0, &host, true, true, T);
    client.link_datagram(key, datagram(0, 25.0), T);
    stepped(&mut client, key, T, T + 5_000, |_| standing_at(25.0));
    assert_eq!(client.next_deadline_ms(), Some(T + 5_500));
    admit(&mut client, N0, &host, T + 5_010);
    assert_eq!(poses_to(&drain(&mut client), key, 0).len(), 1, "it is told at once");
    // The node tells the host of its visitor by another way, which may take longer than the pose.
    let sent = stepped(&mut client, key, T + 5_025, T + 8_000, |_| standing_at(25.0));
    let times: Vec<u64> = sent.iter().map(|sent| sent.at - T - 5_000).collect();
    assert_eq!(times, [150, 275, 400, 525, 1_525, 2_525]);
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
fn a_clock_that_is_set_back_puts_off_neither_the_end_of_an_attempt_nor_the_next_one() {
    let mut client = client(1);
    let peer = device(2);
    let key = peer.key.public();
    sign_in_with(&mut client, N0, QUIET, T);
    introduce(&mut client, N0, &peer, true, true, AHEAD);
    drain(&mut client);
    client.tick(T);
    assert_eq!(client.next_deadline_ms(), Some(T + 15_000));
    client.tick(T + 15_000);
    assert_eq!(drain(&mut client), vec![ClientOutput::CloseLink { peer: key }]);

    let before = T - 3_600_000;
    client.tick(before);
    assert_eq!(drain(&mut client), vec![]);
    assert_eq!(client.next_deadline_ms(), Some(before + 2_000));
    client.tick(before + 2_000);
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

/// The node says something that is no news.
fn says_something(client: &mut Client, slot: NodeSlot, now: u64) {
    client.node_received(slot, NodeToClient::Peers { updates: vec![], gone: vec![] }, now);
}

#[test]
fn a_signal_goes_through_the_two_nodes_that_list_the_peer_and_were_heard_from_last() {
    let mut client = client(1);
    let (shared, only_one) = (device(2), device(3));
    let (peer, other) = (shared.key.public(), only_one.key.public());
    for slot in [N0, N1, N2, NodeSlot(7)] {
        sign_in(&mut client, slot, T);
    }
    for slot in [N0, N1, N2] {
        introduce(&mut client, slot, &shared, true, true, T);
    }
    introduce(&mut client, N1, &only_one, true, true, T);
    says_something(&mut client, N1, T + 10);
    says_something(&mut client, N2, T + 20);
    says_something(&mut client, NodeSlot(7), T + 30);
    drain(&mut client);
    let signalled = |client: &mut Client, to: PeerKey, now: u64| {
        client.link_signal(to, b"candidate".to_vec(), now);
        let sent = sent_signals(&drain(client));
        assert!(sent.iter().all(|(_, _, signal)| *signal == sent[0].2), "it is the same one through each");
        assert_eq!((sent[0].1, sent[0].2.counter), (to, now));
        sent.into_iter().map(|(slot, _, _)| slot).collect::<Vec<_>>()
    };
    assert_eq!(signalled(&mut client, peer, T + 40), [N2, N1]);
    assert_eq!(signalled(&mut client, other, T + 40), [N1], "one node is all there is");

    // For as long as the attempt lasts no other node takes part, whichever was heard from last.
    says_something(&mut client, N0, T + 50);
    assert_eq!(signalled(&mut client, peer, T + 60), [N2, N1]);
    client.node_disconnected(N2, T + 70);
    drain(&mut client);
    assert_eq!(signalled(&mut client, peer, T + 80), [N1]);
    sign_in(&mut client, N2, T + 90);
    introduce(&mut client, N2, &shared, true, true, T + 90);
    drain(&mut client);
    assert_eq!(signalled(&mut client, peer, T + 100), [N1], "it may be ahead of what is under way");
    gone(&mut client, N1, &shared, T + 110);
    assert_eq!(signalled(&mut client, peer, T + 120), [N2, N0], "none is left of those before");

    // The next attempt chooses again, and so does what comes long after the last signal.
    client.link_closed(peer, T + 200);
    says_something(&mut client, N0, T + 2_200);
    introduce(&mut client, N1, &shared, true, true, T + 2_210);
    client.tick(T + 2_300);
    assert!(drain(&mut client).iter().any(|output| matches!(output, ClientOutput::OpenLink { .. })));
    assert_eq!(signalled(&mut client, peer, T + 2_300), [N1, N0]);
    says_something(&mut client, N2, T + 2_400);
    let last = T + 2_299 + SIGNAL_NODES_KEPT_MS;
    assert_eq!(signalled(&mut client, peer, last), [N1, N0]);
    says_something(&mut client, N1, last + 2_000);
    says_something(&mut client, N2, last + 2_001);
    assert_eq!(signalled(&mut client, peer, last + SIGNAL_NODES_KEPT_MS), [N2, N1]);
}

#[test]
fn no_order_of_arrival_over_two_nodes_loses_a_signal_or_brings_one_twice() {
    const SIGNALS: usize = 4;
    let (mut from, mut to) = (client(1), client(2));
    for (client, peer) in [(&mut from, device(2)), (&mut to, device(1))] {
        for slot in [N0, N1, N2] {
            sign_in(client, slot, T);
            introduce(client, slot, &peer, true, true, T);
        }
        drain(client);
    }
    // While the sender signals, another of the three is the last it heard from each time.
    let mut carried: BTreeMap<NodeSlot, Vec<Signal>> = BTreeMap::new();
    for n in 0..SIGNALS {
        let now = T + n as u64;
        says_something(&mut from, [N2, N0, N1][n % 3], now);
        from.link_signal(to.key(), vec![n as u8], now);
        for (slot, _, signal) in sent_signals(&drain(&mut from)) {
            carried.entry(slot).or_default().push(signal);
        }
    }
    let carried: Vec<(NodeSlot, Vec<Signal>)> = carried.into_iter().collect();
    let [(one, first), (other, second)] = &carried[..] else { panic!("two nodes carry them: {carried:?}") };
    assert_eq!((first.len(), first), (SIGNALS, second));

    // Each node passes on what it was given in the order in which it was given it. Every way in which
    // the two can be mixed, also if one of them goes down after any number of signals.
    let mut orders = 0;
    for (passed_one, passed_other) in (0..=SIGNALS).flat_map(|n| [(n, SIGNALS), (SIGNALS, n)]) {
        let all = passed_one + passed_other;
        for order in (0u32..1 << all).filter(|order| order.count_ones() as usize == passed_one) {
            let mut receiver = client(2);
            for slot in [*one, *other] {
                sign_in(&mut receiver, slot, T);
                introduce(&mut receiver, slot, &device(1), true, true, T);
            }
            drain(&mut receiver);
            let (mut at_one, mut at_other) = (first[..passed_one].iter(), second[..passed_other].iter());
            for step in 0..all {
                let (slot, next) = match order >> step & 1 {
                    1 => (*one, at_one.next()),
                    _ => (*other, at_other.next()),
                };
                let signal = next.expect("as many as the order says").clone();
                deliver_signal(&mut receiver, slot, &device(1), signal, T + 100);
            }
            let heard: Vec<u8> = drain(&mut receiver)
                .iter()
                .map(|output| match output {
                    ClientOutput::Signal { payload, .. } => payload[0],
                    other => panic!("unexpected {other:?}"),
                })
                .collect();
            assert_eq!(heard, [0, 1, 2, 3], "{order:b} of {passed_one} and {passed_other}");
            orders += 1;
        }
    }
    assert_eq!(orders, 2 * (1 + 5 + 15 + 35 + 70));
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
// Blocks
// ---------------------------------------------------------------------------------------------

fn bounds(min: [i32; 2], size: [u16; 2]) -> BlockBounds {
    BlockBounds { min, size, height: 8 }
}

fn block(host: &DeviceIdentity, bounds: BlockBounds) -> Block {
    Block { host: host.key.public(), owner: host.id(), bounds, max_visitors: 16 }
}

fn list_blocks(client: &mut Client, slot: NodeSlot, updates: Vec<Block>, gone: Vec<PeerKey>) {
    list_blocks_at(client, slot, updates, gone, T);
}

fn list_blocks_at(client: &mut Client, slot: NodeSlot, updates: Vec<Block>, gone: Vec<PeerKey>, now: u64) {
    client.node_received(slot, NodeToClient::Blocks { updates, gone }, now);
}

fn seen(block: Block) -> ClientOutput {
    event(ClientEvent::BlockSeen { block })
}

fn block_gone(host: &DeviceIdentity) -> ClientOutput {
    event(ClientEvent::BlockGone { host: host.key.public() })
}

#[test]
fn a_listed_block_is_reported_when_it_is_new_and_when_it_changes() {
    let mut client = client(1);
    let host = device(2);
    sign_in(&mut client, N0, T);
    drain(&mut client);

    let first = block(&host, bounds([12, 12], [10, 10]));
    let grown = block(&host, bounds([12, 12], [20, 10]));
    list_blocks(&mut client, N0, vec![first], vec![]);
    assert_eq!(drain(&mut client), [seen(first)]);
    list_blocks(&mut client, N0, vec![first], vec![]);
    assert_eq!(drain(&mut client), [], "told the same again");
    list_blocks(&mut client, N0, vec![grown], vec![]);
    assert_eq!(drain(&mut client), [seen(grown)]);
    assert_eq!(client.blocks(), [grown]);

    list_blocks(&mut client, N0, vec![], vec![host.key.public(), device(3).key.public()]);
    assert_eq!(drain(&mut client), [block_gone(&host)], "a host never seen is not reported gone");
    assert_eq!(client.blocks(), []);
}

#[test]
fn a_block_named_in_both_lists_of_one_message_ends_up_gone() {
    let mut client = client(1);
    let host = device(2);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    let b = block(&host, bounds([12, 12], [10, 10]));
    list_blocks(&mut client, N0, vec![b], vec![host.key.public()]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.blocks(), []);
}

#[test]
fn blocks_a_node_should_not_have_listed_are_ignored() {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    drain(&mut client);
    let own = block(&device(1), bounds([12, 12], [10, 10]));
    let across_an_edge = block(&device(2), bounds([250, 12], [10, 10]));
    list_blocks(&mut client, N0, vec![own, across_an_edge], vec![]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.blocks(), []);
}

#[test]
fn a_block_is_gone_when_the_last_node_that_lists_it_is_lost() {
    let mut client = client(1);
    let (near, far) = (device(2), device(3));
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    drain(&mut client);

    let (of_near, of_far) = (block(&near, bounds([12, 12], [10, 10])), block(&far, bounds([268, 12], [10, 10])));
    list_blocks(&mut client, N0, vec![of_near, of_far], vec![]);
    // The second node describes one of them differently: the lowest slot's word stands.
    let other_word = Block { max_visitors: 99, ..of_near };
    list_blocks(&mut client, N1, vec![other_word], vec![]);
    assert_eq!(drain(&mut client), [seen(of_near), seen(of_far)]);

    client.node_disconnected(N0, T + 1);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&seen(other_word)), "{outputs:?}");
    assert!(outputs.contains(&block_gone(&far)), "{outputs:?}");
    assert!(!outputs.contains(&block_gone(&near)), "{outputs:?}");
    assert_eq!(client.blocks(), [other_word]);

    client.node_disconnected(N1, T + 2);
    assert!(drain(&mut client).contains(&block_gone(&near)));
    assert_eq!(client.blocks(), []);
}

// ---------------------------------------------------------------------------------------------
// Hosting
// ---------------------------------------------------------------------------------------------

/// A world of the two test nodes on slots 0 and 1, by the names they go by.
fn world() -> Vec<NodeId> {
    vec![challenge(N0).0, challenge(N1).0]
}

/// A box in a district whose first node is the one on `slot`, out of the two test nodes. `nth` picks among
/// such districts.
fn bounds_owned_by(slot: NodeSlot, nth: usize) -> BlockBounds {
    let owned =
        |x: &i32| mv_proto::district_owner(mv_proto::District { x: *x, z: 0 }, &world()) == Some(challenge(slot).0);
    let x = (0..).filter(owned).nth(nth).expect("every node arbitrates some district");
    bounds([x * 256 + 12, 12], [10, 10])
}

/// A box in a district that these two nodes arbitrate, in this order, in a world of the three test nodes on
/// slots 0 to 2. `nth` picks among such districts.
fn bounds_between(first: NodeSlot, second: NodeSlot, nth: usize) -> BlockBounds {
    let wanted = DistrictNodes { first: challenge(first).0, second: Some(challenge(second).0) };
    let between = |x: &i32| district_nodes(mv_proto::District { x: *x, z: 0 }, &world_of_three()) == Some(wanted);
    let x = (0..).filter(between).nth(nth).expect("every two nodes share some district");
    bounds([x * 256 + 12, 12], [10, 10])
}

fn world_of_three() -> Vec<NodeId> {
    [N0, N1, N2].map(|slot| challenge(slot).0).to_vec()
}

/// A client in a world whose one node is that on slot 0, signed in to it, with no outputs pending.
/// What a second node changes is tested in `hosting.rs`.
fn host_client() -> Client {
    let mut client = client(1);
    client.set_world(World::plain(vec![challenge(N0).0]));
    sign_in(&mut client, N0, T);
    drain(&mut client);
    client
}

fn claim_sent(slot: NodeSlot, bounds: BlockBounds) -> ClientOutput {
    ClientOutput::SendNode { node: slot, message: ClientToNode::Claim { bounds, max_visitors: 16 } }
}

fn release_sent(slot: NodeSlot) -> ClientOutput {
    ClientOutput::SendNode { node: slot, message: ClientToNode::Release }
}

fn grant(client: &mut Client, slot: NodeSlot, bounds: BlockBounds) {
    client.node_received(slot, NodeToClient::Claimed { bounds }, T);
}

fn refuse(client: &mut Client, slot: NodeSlot, bounds: BlockBounds) {
    client.node_received(slot, NodeToClient::ClaimRefused { bounds, reason: ClaimRefusal::Taken }, T);
}

fn live(bounds: BlockBounds) -> ClientOutput {
    event(ClientEvent::BlockLive { bounds })
}

fn refused(bounds: BlockBounds, reason: ClaimRefusal) -> ClientOutput {
    event(ClientEvent::BlockRefused { bounds, reason })
}

/// What [`Client::hosting`] says in a world of one node.
fn hosting(bounds: BlockBounds, live: bool) -> Option<Hosting> {
    Some(Hosting { bounds, max_visitors: 16, live, first: live, second: None })
}

#[test]
fn a_claim_goes_to_the_nodes_that_arbitrate_the_district_and_to_no_other() {
    let mut client = host_client();
    client.set_world(World::plain(world_of_three()));
    sign_in(&mut client, N1, T);
    sign_in(&mut client, N2, T);
    drain(&mut client);

    // Every district here has a second node.
    let hosting = |b, live| Some(Hosting { second: Some(live), ..hosting(b, live)? });
    for (first, second) in [(N0, N1), (N1, N2), (N2, N0)] {
        let b = bounds_between(first, second, 0);
        client.claim(b, 16, T);
        let outputs = drain(&mut client);
        assert_eq!(outputs.last(), Some(&claim_sent(second, b)));
        assert_eq!(client.hosting(), hosting(b, false));
        grant(&mut client, second, b);
        assert_eq!(drain(&mut client), [claim_sent(first, b)]);
        grant(&mut client, first, b);
        assert_eq!(drain(&mut client), [live(b)]);
        assert_eq!(client.hosting(), hosting(b, true));
    }
}

#[test]
fn a_claim_made_while_the_node_is_away_is_sent_when_it_is_signed_in() {
    let mut client = client(1);
    client.set_world(World::plain(vec![challenge(N0).0]));
    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.hosting(), hosting(b, false));

    // Signing in to a node that does not arbitrate the district sends nothing.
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
    let bad = bounds([250, 12], [10, 10]);
    client.claim(bad, 16, T);
    assert_eq!(drain(&mut client), [refused(bad, ClaimRefusal::OutOfBounds)]);
    assert_eq!(client.hosting(), None);

    // Without the world's list nobody can say which node to ask.
    let mut lost = self::client(1);
    sign_in(&mut lost, N0, T);
    drain(&mut lost);
    let b = bounds([12, 12], [10, 10]);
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
fn a_refused_change_leaves_the_block_as_it_was() {
    let mut client = host_client();
    let (held, wider) = (bounds_owned_by(N0, 0), BlockBounds { size: [30, 10], ..bounds_owned_by(N0, 0) });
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
    let second = BlockBounds { size: [20, 10], ..first };
    let third = BlockBounds { size: [30, 10], ..first };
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
    assert_eq!(client.hosting(), Some(Hosting { bounds: b, max_visitors: 4, live: true, first: true, second: None }));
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
    client.set_world(World::plain(vec![challenge(N0).0]));
    client.claim(bounds_owned_by(N0, 0), 16, T);
    client.release(T);
    sign_in(&mut client, N0, T);
    assert!(!drain(&mut client).iter().any(|output| {
        matches!(output, ClientOutput::SendNode { message: ClientToNode::Claim { .. } | ClientToNode::Release, .. })
    }));
}

#[test]
fn losing_the_node_suspends_a_live_block_and_signing_in_again_claims_it_again() {
    let mut client = host_client();
    let b = bounds_owned_by(N0, 0);
    client.claim(b, 16, T);
    grant(&mut client, N0, b);
    drain(&mut client);

    client.node_disconnected(N0, T + 1);
    assert!(drain(&mut client).contains(&event(ClientEvent::BlockSuspended)));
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
    assert!(!drain(&mut client).contains(&event(ClientEvent::BlockSuspended)));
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
    refuse(&mut client, N0, BlockBounds { height: 9, ..b });
    assert_eq!(drain(&mut client), lost);
}

#[test]
fn moving_to_a_district_other_nodes_arbitrate_releases_the_old_claim_first() {
    let mut client = host_client();
    client.set_world(World::plain(world()));
    sign_in(&mut client, N1, T);
    // The same two nodes, the other way round.
    let (old, new) = (bounds_owned_by(N0, 0), bounds_owned_by(N1, 0));
    client.claim(old, 16, T);
    grant(&mut client, N1, old);
    grant(&mut client, N0, old);
    drain(&mut client);

    client.claim(new, 16, T);
    assert_eq!(drain(&mut client), [release_sent(N1), release_sent(N0), claim_sent(N0, new)]);
    assert_eq!(client.hosting(), Some(Hosting { second: Some(false), ..hosting(new, false).unwrap() }));
    refuse(&mut client, N0, new);
    assert_eq!(drain(&mut client), [refused(new, ClaimRefusal::Taken)]);
    assert_eq!(client.hosting(), None, "the old claim was given up to make the new one");
}

#[test]
fn moving_within_one_nodes_districts_is_one_claim() {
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
fn block_news_before_welcome_is_a_protocol_error() {
    let b = bounds([12, 12], [10, 10]);
    let early = [
        NodeToClient::Blocks { updates: vec![], gone: vec![] },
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
fn leaving_reports_every_block_gone_and_keeps_what_the_client_wants_to_host() {
    let mut client = host_client();
    let host = device(2);
    let (mine, theirs) = (bounds_owned_by(N0, 0), block(&host, bounds_owned_by(N0, 1)));
    client.claim(mine, 16, T);
    grant(&mut client, N0, mine);
    list_blocks(&mut client, N0, vec![theirs], vec![]);
    drain(&mut client);

    client.leave(T + 1);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&block_gone(&host)), "{outputs:?}");
    assert_eq!(client.blocks(), []);
    assert_eq!(client.hosting(), hosting(mine, false));

    sign_in(&mut client, N0, T + 2);
    assert_eq!(drain(&mut client).last(), Some(&claim_sent(N0, mine)));
}

#[test]
fn losing_the_node_while_a_change_to_a_live_block_is_unanswered_suspends_the_block() {
    let held = bounds_owned_by(N0, 0);
    let wider = BlockBounds { size: [30, 10], ..held };
    // A change of the box, and a change of the visitor cap alone.
    for (bounds, max_visitors) in [(wider, 16), (held, 4)] {
        let mut client = host_client();
        client.claim(held, 16, T);
        grant(&mut client, N0, held);
        client.claim(bounds, max_visitors, T);
        drain(&mut client);
        let changed = Some(Hosting { bounds, max_visitors, live: false, first: false, second: None });
        assert_eq!(client.hosting(), changed);

        // The node held the block as it was, and that is lost with the connection.
        client.node_disconnected(N0, T + 1);
        assert_eq!(
            drain(&mut client),
            [
                event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected }),
                event(ClientEvent::BlockSuspended),
            ]
        );
        assert_eq!(client.hosting(), changed);

        // What the client claims again is the change. Refused now, it leaves nothing: no node
        // holds the block as it was any more.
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
    let suspended = event(ClientEvent::BlockSuspended);
    let (old, new) = (bounds_owned_by(N0, 0), bounds_owned_by(N1, 0));

    // Released.
    let mut client = host_client();
    client.claim(old, 16, T);
    grant(&mut client, N0, old);
    client.release(T);
    client.node_disconnected(N0, T + 1);
    assert!(!drain(&mut client).contains(&suspended));

    // Moved to a district other nodes arbitrate, which releases what the two held.
    let mut client = host_client();
    client.set_world(World::plain(world()));
    sign_in(&mut client, N1, T);
    client.claim(old, 16, T);
    grant(&mut client, N1, old);
    grant(&mut client, N0, old);
    assert!(drain(&mut client).contains(&live(old)));
    client.claim(new, 16, T);
    client.node_disconnected(N0, T + 1);
    assert!(!drain(&mut client).contains(&suspended));
    assert_eq!(client.hosting(), Some(Hosting { second: Some(false), ..hosting(new, false).unwrap() }));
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
    client.set_world(World::plain(vec![challenge(N0).0]));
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
/// How far inside its district, along both axes, the ground lies that the tests of visits use: a
/// block may not stand at the corner of a district itself.
const GROUND: i32 = 24;

/// The box of `size` at `min`, counted from the corner of that ground as the poses of
/// `standing_on` are.
fn ground(min: [i32; 2], size: [u16; 2]) -> BlockBounds {
    bounds(min.map(|metres| metres + GROUND), size)
}

fn box_ahead() -> BlockBounds {
    ground([20, 2], [10, 10])
}

/// A pose at `x`, level with the middle of `box_ahead`.
fn standing_at(x: f32) -> Pose {
    standing_on(x, 7.0)
}

/// A pose on the ground at `x` and `z`, of somebody who does not move.
fn standing_on(x: f32, z: f32) -> Pose {
    let [x, z] = [x, z].map(|metres| metres + GROUND as f32);
    Pose { position: [x, 0.0, z], velocity: [0.0; 3], ..pose_at(x) }
}

/// A pose on the ground this far along x from the corner of the box, and level with the box.
fn standing_by(bounds: BlockBounds, x: f32) -> Pose {
    let [corner_x, corner_z] = bounds.min.map(|metres| metres as f32);
    Pose { position: [corner_x + x, 0.0, corner_z + 5.0], velocity: [0.0; 3], ..pose_at(corner_x + x) }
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

/// A client signed in to the node on slot 0, standing at the origin, told of `host`'s block in
/// `box_ahead`, with no outputs pending.
fn client_near_a_block(host: &DeviceIdentity) -> Client {
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(0.0), T);
    list_blocks(&mut client, N0, vec![block(host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), []);
    client
}

/// The same client, walked up to the block and admitted to it.
fn client_on_a_visit(host: &DeviceIdentity) -> Client {
    let mut client = client_near_a_block(host);
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, host)]);
    admit(&mut client, N0, host, T);
    assert_eq!(about_visits(&mut client), [visit_started(host)]);
    client
}

#[test]
fn the_client_asks_to_visit_a_block_it_comes_near_and_leaves_it_when_it_goes_away() {
    let host = device(2);
    let mut client = client_near_a_block(&host);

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
fn a_block_that_appears_where_the_avatar_stands_is_asked_for_at_once() {
    let host = device(2);
    let mut client = client(1);
    sign_in(&mut client, N0, T);

    // Without a pose the client is nowhere, and near nothing.
    list_blocks(&mut client, N0, vec![block(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), []);
    list_blocks(&mut client, N0, vec![], vec![host.key.public()]);

    assert_eq!(walk(&mut client, 25.0, T), []);
    list_blocks(&mut client, N0, vec![block(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
}

#[test]
fn a_refused_visit_is_asked_for_again_at_the_retry_time_and_reported_when_the_reason_changes() {
    let host = device(2);
    let mut client = client_near_a_block(&host);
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
    list_blocks(&mut client, N0, vec![block(&host, box_ahead())], vec![]);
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
    let mut client = client_near_a_block(&host);
    walk(&mut client, 15.0, T);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
    about_visits(&mut client);

    assert_eq!(walk(&mut client, 0.0, T + 100), [visit_over(&host)]);
    assert_eq!(client.visits(), []);
    client.tick(T + 10_000);
    assert_eq!(about_visits(&mut client), []);
}

#[test]
fn a_clock_that_is_set_back_does_not_put_the_next_request_for_a_visit_off() {
    let host = device(2);
    let mut client = client_near_a_block(&host);
    assert_eq!(walk(&mut client, 15.0, AHEAD), [visit_sent(N0, &host)]);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, AHEAD);
    client.tick(T);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)]);
    client.tick(T + 4_999);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 5_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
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
    // and one for a block it never went near.
    end_visit(&mut client, N0, &host, T + 5_200);
    end_visit(&mut client, N0, &device(3), T + 5_200);
    assert_eq!(about_visits(&mut client), []);
    admit(&mut client, N0, &host, T + 5_300);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
}

#[test]
fn an_answer_to_a_visit_the_client_has_left_since_is_dropped() {
    let host = device(2);
    let mut client = client_near_a_block(&host);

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
    let mut client = client_near_a_block(&host);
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
    let mut client = client_near_a_block(&host);
    drain(&mut client);
    admit(&mut client, N0, &host, T);
    assert_eq!(drain(&mut client)[..2], lost);

    // One was, and the answer names another host.
    let mut client = client_near_a_block(&host);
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
fn near_more_blocks_than_it_may_visit_the_client_visits_the_nearest() {
    let hosts = [device(2), device(3), device(4)];
    let mut client = Client::new(ClientConfig { max_visits: 2, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(0.0), T);
    // Three boxes in a row along x: 2 to 6, 10 to 14 and 18 to 22. From the origin they are 2,
    // 10 and 18 m away.
    let boxes: Vec<Block> = (0..3).map(|n| block(&hosts[n], ground([2 + 8 * n as i32, 5], [4, 4]))).collect();
    list_blocks(&mut client, N0, boxes, vec![]);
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
    list_blocks(&mut loner, N0, vec![block(&hosts[0], box_ahead())], vec![]);
    assert_eq!(about_visits(&mut loner), []);
}

#[test]
fn a_block_that_is_gone_ends_the_visit_to_it() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    list_blocks(&mut client, N0, vec![], vec![host.key.public()]);
    assert_eq!(drain(&mut client), [block_gone(&host), leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(client.visits(), []);

    // The node's own word that the visit ended, which follows, changes nothing.
    end_visit(&mut client, N0, &host, T);
    assert_eq!(drain(&mut client), []);
}

#[test]
fn a_visit_goes_on_at_one_node_when_the_other_is_lost_and_ends_with_the_last() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    sign_in(&mut client, N1, T);
    list_blocks(&mut client, N1, vec![block(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &host)], "asked of every node that lists it");
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));
    admit(&mut client, N1, &host, T);
    assert_eq!(about_visits(&mut client), [], "it has started already");

    // Nobody notices that a node goes.
    client.node_disconnected(N0, T + 100);
    assert_eq!(drain(&mut client), [event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected })]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));

    // It is asked as soon as it is back and lists the block, however lately it was asked before.
    sign_in(&mut client, N0, T + 200);
    list_blocks_at(&mut client, N0, vec![block(&host, box_ahead())], vec![], T + 300);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);

    // It has not admitted the client yet when the other goes, so the visit is over until it does.
    client.node_disconnected(N1, T + 400);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
    admit(&mut client, N0, &host, T + 500);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);

    // With no other node the block is gone and so is the visit.
    client.node_disconnected(N0, T + 600);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&block_gone(&host)) && outputs.contains(&visit_over(&host)), "{outputs:?}");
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
    let grown = BlockBounds { size: [12, 12], ..mine };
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
            event(ClientEvent::BlockSuspended),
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
    client.set_pose(standing_by(theirs, 5.0), T);
    list_blocks(&mut client, N0, vec![block(&host, theirs)], vec![]);
    admit(&mut client, N0, &host, T);
    drain(&mut client);

    client.leave(T + 1);
    let outputs = drain(&mut client);
    assert!(outputs.contains(&visit_over(&host)), "{outputs:?}");
    assert!(outputs.contains(&event(ClientEvent::VisitorLeft { peer: visitor })), "{outputs:?}");
    assert_eq!((client.visits(), client.visitors()), (vec![], vec![]));

    // Signed in again and told of the block again, it asks again at once: what the node was asked
    // before went with the session.
    sign_in(&mut client, N0, T + 2);
    list_blocks_at(&mut client, N0, vec![block(&host, theirs)], vec![], T + 3);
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
    let mut client = client_near_a_block(&host);
    assert_eq!(walk(&mut client, 12.0, T), [visit_sent(N0, &host)]);
    assert_eq!(walk(&mut client, 8.0, T + 100), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
    assert_eq!(walk(&mut client, 7.9, T + 200), [leave_sent(N0, &host)]);

    // Refused and waiting to ask again: the same, and the retry still comes.
    let mut client = client_near_a_block(&host);
    walk(&mut client, 12.0, T);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)]);
    assert_eq!(walk(&mut client, 8.0, T + 100), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Full)));
    client.tick(T + 5_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);

    // Waiting because it asked this host a moment ago: the same.
    let mut client = client_near_a_block(&host);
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
    list_blocks(&mut client, N0, vec![block(&host, box_ahead())], vec![]);

    // Were the visit left at three metres, it would be left as soon as it is asked for at eight.
    assert_eq!(walk(&mut client, 12.0, T), [visit_sent(N0, &host)]);
    assert_eq!(walk(&mut client, 12.0, T + 100), []);
    assert_eq!(walk(&mut client, 11.9, T + 200), [leave_sent(N0, &host)]);
}

/// Moves the avatar to `x` with `speed` metres a second along x, and returns what the client did
/// about visits.
fn glide(client: &mut Client, x: f32, speed: f32, now: u64) -> Vec<ClientOutput> {
    client.set_pose(Pose { velocity: [speed, 0.0, 0.0], ..standing_at(x) }, now);
    about_visits(client)
}

#[test]
fn a_visit_is_asked_for_a_second_ahead_of_an_avatar_on_its_way_to_the_block() {
    // In a second at 9 m/s it comes from 17.1 m to 8.1 m, which is not near, and from 16.9 m to
    // 7.9 m, which is.
    let host = device(2);
    let mut client = client_near_a_block(&host);
    assert_eq!(glide(&mut client, 2.9, 9.0, T), []);
    assert_eq!(glide(&mut client, 3.1, 9.0, T + 100), [visit_sent(N0, &host)]);

    // Not for one who stands there, goes the other way, or goes past too far off.
    for velocity in [[0.0, 0.0, 0.0], [-9.0, 0.0, 0.0], [0.0, 0.0, 9.0]] {
        let mut client = client_near_a_block(&host);
        client.set_pose(Pose { velocity, ..standing_at(3.1) }, T);
        assert_eq!(about_visits(&mut client), [], "{velocity:?}");
    }

    // One so fast that it is past the box a second later comes near it on the way.
    let mut client = client_near_a_block(&host);
    assert_eq!(glide(&mut client, 10.0, 60.0, T), [visit_sent(N0, &host)]);
}

#[test]
fn a_visit_that_began_ahead_stands_when_the_avatar_slows_down_and_ends_when_it_goes_away() {
    let host = device(2);
    let mut client = client_near_a_block(&host);
    assert_eq!(glide(&mut client, 4.0, 9.0, T), [visit_sent(N0, &host)]);
    admit(&mut client, N0, &host, T);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);

    // It began 16 m away, so it is kept to four metres beyond that.
    assert_eq!(walk(&mut client, 4.0, T + 100), []);
    assert_eq!(walk(&mut client, 0.0, T + 200), []);
    assert_eq!(walk(&mut client, -0.1, T + 300), [leave_sent(N0, &host), visit_over(&host)]);

    // The next one begins as far away and comes nearer: from then on it is kept to four metres
    // beyond the nearest, and to the usual distance once it has been near.
    assert_eq!(glide(&mut client, 4.0, 9.0, T + 10_000), [visit_sent(N0, &host)]);
    assert_eq!(walk(&mut client, 9.0, T + 10_100), []);
    assert_eq!(walk(&mut client, 5.1, T + 10_200), []);
    assert_eq!(walk(&mut client, 13.0, T + 10_300), []);
    assert_eq!(walk(&mut client, 8.1, T + 10_400), []);
    assert_eq!(walk(&mut client, 7.9, T + 10_500), [leave_sent(N0, &host)]);
}

#[test]
fn somebody_who_runs_past_a_block_leaves_it_as_near_as_one_who_walks() {
    // At 20 m/s it is asked for 27 m before the box, and left 12 m beyond it.
    let host = device(2);
    let mut client = client_near_a_block(&host);
    assert_eq!(glide(&mut client, -7.0, 20.0, T), [visit_sent(N0, &host)]);
    for step in 1..=48_u8 {
        assert_eq!(glide(&mut client, -7.0 + f32::from(step), 20.0, T + 50 * u64::from(step)), []);
    }
    assert_eq!(glide(&mut client, 41.9, 20.0, T + 2_500), []);
    assert_eq!(glide(&mut client, 42.1, 20.0, T + 2_600), [leave_sent(N0, &host)]);
}

#[test]
fn of_the_blocks_in_reach_the_one_the_avatar_is_going_to_comes_first() {
    let (behind, ahead) = (device(2), device(3));
    let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(50.0), T);
    let boxes = vec![block(&behind, ground([2, 2], [3, 10])), block(&ahead, box_ahead())];
    list_blocks(&mut client, N0, boxes, vec![]);
    about_visits(&mut client);

    // It is 5 m from the one behind it and 10 m from the one it will be at in a second.
    assert_eq!(walk(&mut client, 10.0, T), [visit_sent(N0, &behind)]);
    assert_eq!(glide(&mut client, 10.0, 10.0, T + 100), [leave_sent(N0, &behind), visit_sent(N0, &ahead)]);
}

#[test]
fn a_client_set_to_visit_more_blocks_than_a_node_allows_visits_no_more_than_that() {
    use mv_proto::MAX_VISITS;
    let mut client = Client::new(ClientConfig { max_visits: MAX_VISITS + 4, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(30.0), T);
    // Two more blocks than a node lets one peer visit, in two rows of small boxes either side of
    // the avatar, every one of them less than five metres away.
    let hosts: Vec<DeviceIdentity> = (2..).map(device).take(MAX_VISITS + 2).collect();
    let boxes: Vec<Block> = hosts
        .iter()
        .enumerate()
        .map(|(n, host)| {
            let (column, row) = ((n % 5) as i32, (n / 5) as i32);
            block(host, ground([26 + 2 * column, 4 + 5 * row], [1, 1]))
        })
        .collect();
    list_blocks(&mut client, N0, boxes, vec![]);
    let asked = about_visits(&mut client);
    assert_eq!(asked.len(), MAX_VISITS, "{asked:?}");
    assert_eq!(client.visits().len(), MAX_VISITS);
}

#[test]
fn a_visit_is_asked_of_every_node_that_lists_the_block_and_left_at_each() {
    let host = device(2);
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    client.set_pose(standing_at(0.0), T);
    // Both nodes list it before the avatar comes near, the higher slot first.
    list_blocks(&mut client, N1, vec![block(&host, box_ahead())], vec![]);
    list_blocks(&mut client, N0, vec![block(&host, box_ahead())], vec![]);
    assert_eq!(about_visits(&mut client), []);

    assert_eq!(walk(&mut client, 15.0, T + 100), [visit_sent(N0, &host), visit_sent(N1, &host)]);
    admit(&mut client, N0, &host, T + 200);
    assert_eq!(about_visits(&mut client), [visit_started(&host)], "by the first to admit it");
    admit(&mut client, N1, &host, T + 300);
    assert_eq!(about_visits(&mut client), []);
    // And left at both.
    assert_eq!(walk(&mut client, 0.0, T + 400), [leave_sent(N0, &host), leave_sent(N1, &host), visit_over(&host)]);
}

#[test]
fn a_visit_that_started_after_a_refusal_no_longer_counts_as_refused_once_the_node_ends_it() {
    let host = device(2);
    let mut client = client_near_a_block(&host);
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
    let mut client = client_near_a_block(&host);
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
    let mut client = client_near_a_block(&host);
    walk(&mut client, 15.0, T);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)]);

    client.node_disconnected(N0, T + 100);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(client.visits(), []);
}

#[test]
fn an_avatar_that_sways_between_blocks_equally_far_away_keeps_the_visits_it_holds() {
    // Five boxes of a metre with streets as narrow as they may be: one in the middle and one on
    // each side of it. The client may visit four of them.
    let hosts: Vec<DeviceIdentity> = (2..7).map(device).collect();
    let [middle, right, left, up, down] = &hosts[..] else { panic!("five hosts") };
    let boxes = vec![
        block(middle, ground([10, 10], [1, 1])),
        block(right, ground([15, 10], [1, 1])),
        block(left, ground([5, 10], [1, 1])),
        block(up, ground([10, 15], [1, 1])),
        block(down, ground([10, 5], [1, 1])),
    ];
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    // In the middle box, a centimetre right of its centre: the box on the left is the farthest,
    // by two centimetres.
    client.set_pose(standing_on(10.51, 10.5), T);
    list_blocks(&mut client, N0, boxes, vec![]);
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
fn only_a_visit_the_client_holds_has_an_advantage_over_a_block_that_comes_nearer() {
    let (first, second) = (device(2), device(3));
    // Two boxes along x, 2 to 6 and 10 to 14, and a client that visits one block at a time. It
    // starts 1.9 m from the first and 2.1 m from the second, and then steps 20 cm towards the
    // second.
    let asked_the_first = || {
        let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
        sign_in(&mut client, N0, T);
        client.set_pose(standing_at(7.9), T);
        let boxes = vec![block(&first, ground([2, 5], [4, 4])), block(&second, ground([10, 5], [4, 4]))];
        list_blocks(&mut client, N0, boxes, vec![]);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &first)]);
        client
    };

    // Asked for and not answered yet: held. Refused there, it gives the place up at once to the
    // block that may admit the client.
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
    // Two boxes along x, 2 to 6 and 10 to 14, and a client that visits one block at a time,
    // standing 1.9 m from the first and 2.1 m from the second.
    let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(7.9), T);
    let boxes = vec![block(&full, ground([2, 5], [4, 4])), block(&free, ground([10, 5], [4, 4]))];
    list_blocks(&mut client, N0, boxes, vec![]);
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
fn a_visit_whose_node_no_longer_lists_the_block_is_left_there_and_goes_on_where_it_is_listed() {
    let (first, second) = (device(2), device(3));
    let (one, two) = (block(&first, ground([2, 5], [4, 4])), block(&second, ground([10, 5], [4, 4])));
    // Two nodes list the first block and have admitted the client, or only the one on slot 0 has.
    let visiting_the_first = |both: bool| {
        let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
        sign_in(&mut client, N0, T);
        sign_in(&mut client, N1, T);
        client.set_pose(standing_at(7.9), T);
        list_blocks(&mut client, N0, vec![one], vec![]);
        list_blocks(&mut client, N1, vec![one], vec![]);
        admit(&mut client, N0, &first, T);
        if both {
            admit(&mut client, N1, &first, T);
        } else {
            turn_away(&mut client, N1, &first, VisitRefusal::Full, T);
        }
        let asked = [visit_sent(N0, &first), visit_sent(N1, &first), visit_started(&first)];
        assert_eq!(about_visits(&mut client), asked, "a refusal by one while the other admits it is not news");
        client
    };

    // One lists it gone, as a node does that ends a visit. The other goes on with it.
    let mut client = visiting_the_first(true);
    list_blocks_at(&mut client, N0, vec![], vec![first.key.public()], T + 100);
    assert_eq!(drain(&mut client), [leave_sent(N0, &first)]);
    assert_eq!(status(&client, &first), Some(VisitStatus::Visiting));
    end_visit(&mut client, N0, &first, T + 100);
    client.tick(T + 20_000);
    assert_eq!(about_visits(&mut client), [], "a node that does not list it is not asked");

    // Only that one had admitted the client. The visit is over, and waits for when the other may be
    // asked again: five seconds after it refused.
    let mut client = visiting_the_first(false);
    list_blocks_at(&mut client, N0, vec![], vec![first.key.public()], T + 100);
    assert_eq!(drain(&mut client), [leave_sent(N0, &first), visit_over(&first)]);
    assert_eq!(status(&client, &first), Some(VisitStatus::Waiting));
    client.tick(T + 4_999);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 5_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &first)]);

    // A visit that is over has no advantage: with a second block a little nearer, that one
    // takes the place in the same step.
    let mut client = visiting_the_first(false);
    list_blocks(&mut client, N0, vec![two], vec![]);
    assert_eq!(walk(&mut client, 8.1, T + 100), []);
    list_blocks_at(&mut client, N0, vec![], vec![first.key.public()], T + 200);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &first), visit_over(&first), visit_sent(N0, &second)]);
    assert_eq!(client.visits(), [VisitView { host: second.key.public(), status: VisitStatus::Asking }]);
}

#[test]
fn a_block_that_is_unlisted_and_listed_again_is_not_asked_for_again_before_the_retry_time() {
    let (host, other) = (device(2), device(3));
    let there = block(&host, box_ahead());
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    client.set_pose(standing_at(15.0), T);
    list_blocks(&mut client, N0, vec![there], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    admit(&mut client, N0, &host, T + 100);

    // The host gives its block up and claims it again, twice in a second.
    for round in 0..2 {
        let now = T + 200 + round * 500;
        list_blocks_at(&mut client, N0, vec![], vec![host.key.public()], now);
        list_blocks_at(&mut client, N0, vec![there], vec![], now + 250);
    }
    assert_eq!(about_visits(&mut client), [visit_started(&host), leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));

    // A host the client has not asked is asked at once all the while.
    list_blocks_at(&mut client, N0, vec![block(&other, ground([20, 12], [4, 4]))], vec![], T + 1_500);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &other)]);

    // Five seconds after the node first took the block away from its visitor, the client asks
    // again. The second time it had no visit to lose, so that changes nothing.
    assert_eq!(client.next_deadline_ms(), Some(T + 5_200));
    client.tick(T + 5_199);
    assert_eq!(about_visits(&mut client), []);
    client.tick(T + 5_200);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
}

#[test]
fn a_block_the_node_takes_away_from_its_visitor_is_not_asked_for_again_before_the_retry_time() {
    let host = device(2);
    let here = block(&host, box_ahead());
    // A node tells a visitor that its visit is over twice, in either order (see
    // `NodeToClient::VisitEnded`). The wait counts from the first.
    for gone_first in [true, false] {
        let mut client = client(1);
        sign_in_with(&mut client, N0, QUIET, T);
        client.set_pose(standing_at(15.0), T);
        list_blocks(&mut client, N0, vec![here], vec![]);
        admit(&mut client, N0, &host, T + 10);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &host), visit_started(&host)]);
        // The visit lasts, and the client forgets when it asked for it.
        client.tick(T + 6_000);
        assert_eq!(about_visits(&mut client), []);

        if gone_first {
            list_blocks_at(&mut client, N0, vec![], vec![host.key.public()], T + 10_000);
            assert_eq!(about_visits(&mut client), [leave_sent(N0, &host), visit_over(&host)]);
            end_visit(&mut client, N0, &host, T + 10_000);
        } else {
            end_visit(&mut client, N0, &host, T + 10_000);
            assert_eq!(about_visits(&mut client), [visit_over(&host)]);
            list_blocks_at(&mut client, N0, vec![], vec![host.key.public()], T + 10_000);
        }
        assert_eq!(about_visits(&mut client), [], "gone first: {gone_first}");
        assert_eq!(client.visits(), []);

        // A flush later the block is there again.
        list_blocks_at(&mut client, N0, vec![here], vec![], T + 10_250);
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
fn a_block_the_node_takes_away_before_it_has_answered_the_visit_waits_as_long() {
    let host = device(2);
    let here = block(&host, box_ahead());
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    client.set_pose(standing_at(15.0), T);
    list_blocks(&mut client, N0, vec![here], vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);

    // A slow node: it has not answered when the client forgets when it asked, and then takes
    // the block away and lists it again a flush later.
    client.tick(T + 6_000);
    list_blocks_at(&mut client, N0, vec![], vec![host.key.public()], T + 10_000);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &host)]);
    list_blocks_at(&mut client, N0, vec![here], vec![], T + 10_250);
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
    let mut client = client_near_a_block(&host);
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);
    assert_eq!(walk(&mut client, 0.0, T + 100), [leave_sent(N0, &host)]);

    // A slow node refuses three seconds after it was asked. There is no visit to tell of, but
    // the block is as full as if there were.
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
fn a_block_that_moves_away_and_back_is_not_asked_for_again_before_the_retry_time() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    let (here, away) = (block(&host, box_ahead()), block(&host, ground([40, 2], [10, 10])));

    list_blocks_at(&mut client, N0, vec![away], vec![], T + 250);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &host), visit_over(&host)]);
    assert_eq!(client.visits(), []);
    list_blocks_at(&mut client, N0, vec![here], vec![], T + 500);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    list_blocks_at(&mut client, N0, vec![away], vec![], T + 750);
    list_blocks_at(&mut client, N0, vec![here], vec![], T + 1_000);
    client.tick(T + 4_999);
    assert_eq!(about_visits(&mut client), []);

    client.tick(T + 5_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
}

#[test]
fn an_avatar_that_leaves_a_block_and_comes_back_does_not_ask_again_before_the_retry_time() {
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
fn a_refused_visit_that_made_way_for_a_nearer_block_and_is_wanted_again_keeps_its_wait() {
    let (first, second) = (device(2), device(3));
    let mut client = Client::new(ClientConfig { max_visits: 1, ..ClientConfig::default() }, device(1));
    sign_in(&mut client, N0, T);
    client.set_pose(standing_at(7.9), T);
    let boxes = vec![block(&first, ground([2, 5], [4, 4])), block(&second, ground([10, 5], [4, 4]))];
    list_blocks(&mut client, N0, boxes, vec![]);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &first)]);
    turn_away(&mut client, N0, &first, VisitRefusal::Full, T + 1_000);
    assert_eq!(about_visits(&mut client), [visit_refused(&first, VisitRefusal::Full)]);

    // The second block comes nearer and takes the place, and is gone a second later.
    assert_eq!(walk(&mut client, 8.1, T + 2_000), [visit_over(&first), visit_sent(N0, &second)]);
    list_blocks_at(&mut client, N0, vec![], vec![second.key.public()], T + 3_000);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &second)]);
    turn_away(&mut client, N0, &second, VisitRefusal::NoBlock, T + 3_100);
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
    list_blocks(&mut client, N0, vec![block(&host, box_ahead())], vec![]);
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

    // A block for two visitors takes two.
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
    assert_eq!(outputs.len(), 5, "then both visitors left and the block is suspended: {outputs:?}");
    assert_eq!(outputs.last(), Some(&event(ClientEvent::BlockSuspended)));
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

    // The node lists a block where the avatar stands under one host after another, takes each
    // away again and answers nothing. Four times as many visits as a peer may be on at once can
    // go unanswered.
    for n in 0..4 * MAX_VISITS {
        let host = device(2 + n as u8);
        list_blocks(&mut client, N0, vec![block(&host, box_ahead())], vec![]);
        assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
        list_blocks(&mut client, N0, vec![], vec![host.key.public()]);
        assert_eq!(about_visits(&mut client), [leave_sent(N0, &host)]);
    }
    assert_eq!(client.node_id(N0), Some(challenge(N0).0));

    // The next is not asked for, and the connection stays: the node may be slow, not silent.
    let host = device(2 + 4 * MAX_VISITS as u8);
    let one_more = block(&host, box_ahead());
    list_blocks(&mut client, N0, vec![one_more], vec![]);
    assert_eq!(drain(&mut client), [seen(one_more)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    client.tick(T + 60_000);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(client.node_id(N0), Some(challenge(N0).0));

    // The first answer, to a visit the client has left long since, makes room for it.
    turn_away(&mut client, N0, &device(2), VisitRefusal::NoBlock, T + 60_001);
    assert_eq!(about_visits(&mut client), [visit_sent(N0, &host)]);
    assert_eq!(client.nodes[&N0].visits_asked.len(), 4 * MAX_VISITS);
}

#[test]
fn an_avatar_that_jumps_among_that_many_blocks_before_any_answer_is_back_keeps_the_node() {
    use mv_proto::MAX_VISITS;
    // Nine groups of four one-metre boxes with streets as narrow as they may be, one group in
    // each of nine districts that all lie in view of the district in the middle.
    let corner = |group: i32| [(group % 5) * 64 + 10, (group / 5) * 64 + 10];
    let mut boxes = Vec::new();
    for group in 0..9 {
        for (n, (i, j)) in [(0, 0), (0, 5), (5, 0), (5, 5)].into_iter().enumerate() {
            let host = device(10 + (group * 4) as u8 + n as u8);
            boxes.push(block(&host, ground([corner(group)[0] + i, corner(group)[1] + j], [1, 1])));
        }
    }
    assert!(boxes.iter().all(|block| block.bounds.check().is_ok()));
    let mut client = client(1);
    sign_in(&mut client, N0, T);
    client.set_pose(standing_on(160.0, 50.0), T);
    list_blocks(&mut client, N0, boxes, vec![]);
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
    // the four blocks where the avatar now stands.
    for n in 0..4 {
        let asked = client.nodes[&N0].visits_asked[0].host;
        client.node_received(N0, NodeToClient::VisitRefused { host: asked, reason: VisitRefusal::NoBlock }, T + 90 + n);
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
    // Two nodes list the block. Both refuse the visit, and the one on slot 0 is asked again before the
    // other.
    let refused_and_asked_again = || {
        let mut client = client_near_a_block(&host);
        sign_in(&mut client, N1, T);
        list_blocks(&mut client, N1, vec![block(&host, box_ahead())], vec![]);
        drain(&mut client);
        assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host), visit_sent(N1, &host)]);
        turn_away(&mut client, N0, &host, VisitRefusal::Full, T);
        assert_eq!(about_visits(&mut client), [], "the other may still admit it");
        turn_away(&mut client, N1, &host, VisitRefusal::TooMany, T + 1_000);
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

    // The same when the node stops listing the block instead.
    let mut client = refused_and_asked_again();
    list_blocks_at(&mut client, N0, vec![], gone, T + 5_100);
    assert_eq!(about_visits(&mut client), [leave_sent(N0, &host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Full)));
    assert_eq!(walk(&mut client, 0.0, T + 5_200), [visit_over(&host)]);
    assert_eq!(client.visits(), []);
}

#[test]
fn a_visit_is_ended_only_by_a_node_that_has_admitted_it_and_is_over_when_the_last_has() {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    sign_in(&mut client, N1, T);
    list_blocks(&mut client, N1, vec![block(&host, box_ahead())], vec![]);
    drain(&mut client);

    // The node on slot 1 has been asked and has not answered, so it has no visit to end.
    end_visit(&mut client, N1, &host, T + 100);
    assert_eq!(about_visits(&mut client), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));

    end_visit(&mut client, N0, &host, T + 200);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));

    // Admitted by both, it is over when the second of them ends it.
    admit(&mut client, N1, &host, T + 300);
    client.tick(T + 5_200);
    admit(&mut client, N0, &host, T + 5_300);
    assert_eq!(about_visits(&mut client), [visit_started(&host), visit_sent(N0, &host)]);
    end_visit(&mut client, N1, &host, T + 5_400);
    assert_eq!(about_visits(&mut client), []);
    end_visit(&mut client, N0, &host, T + 5_500);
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
        let mut client = client_near_a_block(&host);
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
fn a_visitor_the_block_has_already_is_ignored_below_the_cap_and_a_protocol_error_at_it() {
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
fn the_wait_before_a_node_is_asked_again_is_that_nodes_own() {
    let host = device(2);
    let mut client = client_near_a_block(&host);
    sign_in(&mut client, N1, T);
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 100);
    assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Full)]);

    // The other begins to list the block and has not been asked: it is at once, and refuses too.
    list_blocks_at(&mut client, N1, vec![block(&host, box_ahead())], vec![], T + 2_000);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &host)]);
    turn_away(&mut client, N1, &host, VisitRefusal::Full, T + 2_100);
    assert_eq!(about_visits(&mut client), [], "refused, as it was");

    for (slot, at_ms) in [(N0, T + 5_100), (N1, T + 7_100)] {
        client.tick(at_ms - 1);
        assert_eq!(about_visits(&mut client), []);
        client.tick(at_ms);
        assert_eq!(about_visits(&mut client), [visit_sent(slot, &host)]);
        turn_away(&mut client, slot, &host, VisitRefusal::Full, at_ms);
    }
}

// ---------------------------------------------------------------------------------------------
// Whose word about a block counts
// ---------------------------------------------------------------------------------------------

#[test]
fn with_the_worlds_list_set_only_the_nodes_that_arbitrate_a_district_are_heard_about_its_blocks() {
    let host = device(2);
    let mut client = host_client();
    client.set_world(World::plain(world_of_three()));
    sign_in(&mut client, N1, T);
    drain(&mut client);
    let in_one = bounds_between(N1, N2, 0);
    let (true_word, false_word) = (block(&host, in_one), Block { max_visitors: 99, ..block(&host, in_one) });

    // The node on the lowest slot lists a block in a district two others arbitrate. It is not
    // that node's to list, nor then to list gone.
    list_blocks(&mut client, N0, vec![false_word], vec![]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.blocks(), []);
    list_blocks(&mut client, N0, vec![], vec![host.key.public()]);
    assert_eq!(drain(&mut client), []);

    // A node that arbitrates the district is heard, and the other cannot put its word over that.
    list_blocks(&mut client, N1, vec![true_word], vec![]);
    assert_eq!(drain(&mut client), [seen(true_word)]);
    list_blocks(&mut client, N0, vec![false_word], vec![]);
    list_blocks(&mut client, N0, vec![], vec![host.key.public()]);
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.blocks(), [true_word]);

    // So the visit is asked of the node that arbitrates the district, also while the one that does not lists
    // the block.
    list_blocks(&mut client, N0, vec![false_word], vec![]);
    client.set_pose(standing_by(in_one, 5.0), T + 100);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &host)]);
    assert_eq!(client.blocks(), [true_word]);
}

#[test]
fn an_update_a_node_should_not_have_sent_takes_away_what_it_listed_for_that_host_before() {
    let host = device(2);
    let (in_zero, elsewhere) = (bounds_between(N0, N1, 0), bounds_between(N1, N2, 0));
    // Moved to a district two other nodes arbitrate, and moved across the edge of a district.
    let across_an_edge = BlockBounds { min: [in_zero.min[0] + 240, 12], ..in_zero };
    for moved in [elsewhere, across_an_edge] {
        let mut client = host_client();
        client.set_world(World::plain(world_of_three()));
        client.set_pose(standing_by(in_zero, 5.0), T);
        list_blocks(&mut client, N0, vec![block(&host, in_zero)], vec![]);
        admit(&mut client, N0, &host, T);
        drain(&mut client);
        assert_eq!(status(&client, &host), Some(VisitStatus::Visiting));

        list_blocks_at(&mut client, N0, vec![block(&host, moved)], vec![], T + 100);
        assert_eq!(drain(&mut client), [block_gone(&host), leave_sent(N0, &host), visit_over(&host)]);
        assert_eq!((client.blocks(), client.visits()), (vec![], vec![]));
    }
}

#[test]
fn setting_the_worlds_list_drops_what_nodes_listed_in_districts_they_do_not_arbitrate() {
    let (shared, stray) = (device(2), device(3));
    let in_one = bounds_between(N1, N2, 0);
    let beside = BlockBounds { min: [in_one.min[0] + 20, in_one.min[1]], ..in_one };

    // With no list every block a node lists is taken, and of two nodes that list one for the
    // same host the lowest slot's word stands. Here both list a block in a district of which the node
    // on slot 1 is the first and that on slot 0 neither, and the latter lists one more beside it.
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    sign_in_with(&mut client, N1, QUIET, T);
    client.set_pose(standing_by(in_one, 15.0), T);
    let (ones_word, zeros_word) = (block(&shared, in_one), Block { max_visitors: 99, ..block(&shared, in_one) });
    let strays = block(&stray, beside);
    list_blocks(&mut client, N0, vec![zeros_word, strays], vec![]);
    list_blocks(&mut client, N1, vec![ones_word], vec![]);
    let asked = about_visits(&mut client);
    assert_same(&asked, &[visit_sent(N0, &shared), visit_sent(N1, &shared), visit_sent(N0, &stray)]);
    admit_all(&mut client, &asked, T);
    drain(&mut client);
    assert_eq!(client.blocks().len(), 2);
    assert!(client.blocks().contains(&zeros_word));
    client.tick(T + 10_000);
    assert_eq!(drain(&mut client), [], "nothing is waiting, and the client has forgotten when it asked");

    // The list is set: what the node on slot 0 listed there was not its to list. The stray
    // block is gone and the visit to it over. The shared one is as the other node describes it, and
    // the visit goes on there.
    client.set_world(World::plain(world_of_three()));
    assert_same(
        &drain(&mut client),
        &[seen(ones_word), block_gone(&stray), leave_sent(N0, &shared), leave_sent(N0, &stray), visit_over(&stray)],
    );
    assert_eq!(client.blocks(), [ones_word]);
    assert_eq!(client.visits(), [VisitView { host: shared.key.public(), status: VisitStatus::Visiting }]);
    client.tick(T + 10_001);
    assert_eq!(drain(&mut client), []);

    // The list changes to one by which the node on slot 0 alone arbitrates every district: now the other
    // node's word is dropped. The node on slot 0 has never listed its two blocks gone, so they are
    // there again as it described them. The visit to the one the other node has granted goes on there
    // until this one has.
    client.set_world(World::plain(vec![challenge(N0).0]));
    assert_same(&drain(&mut client), &[seen(zeros_word), seen(strays)]);
    assert_eq!(client.blocks().len(), 2);
    assert!(client.blocks().contains(&zeros_word) && client.blocks().contains(&strays));
    // Both are near, and the next tick asks for both.
    assert_eq!(status(&client, &shared), Some(VisitStatus::Visiting));
    assert_eq!(status(&client, &stray), Some(VisitStatus::Waiting));
    assert_eq!(client.next_deadline_ms(), Some(0), "work is due now");
    client.tick(T + 10_003);
    let asked = about_visits(&mut client);
    assert_same(&asked, &[visit_sent(N0, &shared), visit_sent(N0, &stray)]);
    admit_all(&mut client, &asked, T + 10_004);
    assert_same(&drain(&mut client), &[leave_sent(N1, &shared), visit_started(&stray)]);
    assert_eq!(client.visits().len(), 2);

    // With no list again, every node's word is taken as before.
    client.set_world(World::plain(vec![]));
    assert_eq!(drain(&mut client), []);
    assert_eq!(client.blocks().len(), 2);
}

#[test]
fn a_worlds_list_that_grows_brings_back_what_a_node_listed_in_the_districts_it_now_arbitrates() {
    let host = device(2);
    let in_one = bounds_owned_by(N1, 0);
    let listed = block(&host, in_one);

    // The application knows of one node at first. By that list the node on slot 0 alone
    // arbitrates every district, so what the node on slot 1 lists does not count.
    let mut client = client(1);
    client.set_world(World::plain(vec![challenge(N0).0]));
    sign_in_with(&mut client, N0, QUIET, T);
    sign_in_with(&mut client, N1, QUIET, T);
    client.set_pose(standing_by(in_one, 5.0), T);
    drain(&mut client);
    list_blocks(&mut client, N1, vec![listed], vec![]);
    assert_eq!(drain(&mut client), []);
    assert_eq!((client.blocks(), client.visits()), (vec![], vec![]));

    // The node has told the client of the block and will tell it only of changes. So when the
    // list is completed, the client goes by what it was told then.
    client.set_world(World::plain(world()));
    assert_eq!(drain(&mut client), [seen(listed)]);
    assert_eq!(client.blocks(), [listed]);
    assert_eq!(status(&client, &host), Some(VisitStatus::Waiting));
    assert_eq!(client.next_deadline_ms(), Some(0), "work is due now");
    client.tick(T + 1);
    assert_eq!(about_visits(&mut client), [visit_sent(N1, &host)]);

    // What a node lists gone while its word does not count does not come back either.
    client.set_world(World::plain(vec![challenge(N0).0]));
    assert_eq!(drain(&mut client), [block_gone(&host), leave_sent(N1, &host)]);
    list_blocks(&mut client, N1, vec![], vec![host.key.public()]);
    client.set_world(World::plain(world()));
    assert_eq!(drain(&mut client), []);
    assert_eq!((client.blocks(), client.visits()), (vec![], vec![]));
}

/// A client in the world of two, signed in to both nodes, standing in the block `bounds_owned_by` gives
/// for the node on `first`, with no outputs pending.
fn visitor_between_two_nodes(first: NodeSlot) -> Client {
    let mut client = client(1);
    client.set_world(World::plain(world()));
    sign_in(&mut client, N0, T);
    sign_in(&mut client, N1, T);
    client.set_pose(standing_by(bounds_owned_by(first, 0), 5.0), T);
    drain(&mut client);
    client
}

#[test]
fn a_block_is_shown_as_its_first_node_describes_it_and_the_same_from_the_second_is_no_news() {
    let host = device(2);
    // The first node is the one on the higher slot.
    let b = bounds_owned_by(N1, 0);
    let (firsts, seconds) = (block(&host, b), Block { max_visitors: 3, ..block(&host, b) });
    let news = |client: &mut Client| -> Vec<ClientOutput> {
        let about = |output: &ClientOutput| {
            matches!(output, ClientOutput::Event(ClientEvent::BlockSeen { .. } | ClientEvent::BlockGone { .. }))
        };
        drain(client).into_iter().filter(about).collect()
    };

    let mut client = visitor_between_two_nodes(N1);
    list_blocks(&mut client, N0, vec![seconds], vec![]);
    assert_eq!(news(&mut client), [seen(seconds)]);
    list_blocks(&mut client, N1, vec![firsts], vec![]);
    assert_eq!(news(&mut client), [seen(firsts)]);
    list_blocks(&mut client, N0, vec![firsts], vec![]);
    assert_eq!(news(&mut client), []);

    // Either node may go, and be back, and nobody sees anything.
    for slot in [N0, N1] {
        client.node_disconnected(slot, T);
        assert_eq!(news(&mut client), []);
        sign_in(&mut client, slot, T);
        list_blocks(&mut client, slot, vec![firsts], vec![]);
        assert_eq!(news(&mut client), []);
    }
    list_blocks(&mut client, N1, vec![], vec![host.key.public()]);
    assert_eq!(news(&mut client), [], "the second still lists it");
    list_blocks(&mut client, N0, vec![], vec![host.key.public()]);
    assert_eq!(news(&mut client), [block_gone(&host)]);
}

#[test]
fn where_the_two_nodes_gave_the_same_ground_to_two_hosts_the_first_is_believed() {
    let (incumbent, newcomer, neighbour) = (device(2), device(3), device(4));
    let b = bounds_owned_by(N0, 0);
    let overlapping = BlockBounds { min: [b.min[0] + 5, b.min[1]], ..b };
    let beside = BlockBounds { min: [b.min[0] + 30, b.min[1]], ..b };
    let mut client = visitor_between_two_nodes(N0);

    // The first node was started again and has granted the ground to a newcomer. A neighbour that is
    // clear of it stands at the second as before.
    list_blocks(&mut client, N1, vec![block(&incumbent, b), block(&neighbour, beside)], vec![]);
    admit(&mut client, N1, &incumbent, T);
    assert_eq!(status(&client, &incumbent), Some(VisitStatus::Visiting));
    drain(&mut client);
    list_blocks(&mut client, N0, vec![block(&newcomer, overlapping)], vec![]);
    assert_same(
        &drain(&mut client),
        &[
            seen(block(&newcomer, overlapping)),
            block_gone(&incumbent),
            leave_sent(N1, &incumbent),
            visit_over(&incumbent),
            visit_sent(N0, &newcomer),
        ],
    );
    assert_same_blocks(&client, &[block(&newcomer, overlapping), block(&neighbour, beside)]);

    // The newcomer goes, or the first node does: what the second lists counts again.
    list_blocks(&mut client, N0, vec![], vec![newcomer.key.public()]);
    assert_same_blocks(&client, &[block(&incumbent, b), block(&neighbour, beside)]);
    list_blocks(&mut client, N0, vec![block(&newcomer, overlapping)], vec![]);
    assert_same_blocks(&client, &[block(&newcomer, overlapping), block(&neighbour, beside)]);
    client.node_disconnected(N0, T);
    assert_same_blocks(&client, &[block(&incumbent, b), block(&neighbour, beside)]);

    // It moves clear of the incumbent within the district, which frees the ground it had.
    sign_in(&mut client, N0, T);
    list_blocks(&mut client, N0, vec![block(&newcomer, overlapping)], vec![]);
    let clear = BlockBounds { min: [b.min[0] + 54, b.min[1]], ..b };
    list_blocks(&mut client, N0, vec![block(&newcomer, clear)], vec![]);
    let all = [block(&incumbent, b), block(&neighbour, beside), block(&newcomer, clear)];
    assert_same_blocks(&client, &all);

    // The same host at both is nobody in its own way, also with another box at each.
    list_blocks(&mut client, N0, vec![block(&incumbent, overlapping)], vec![newcomer.key.public()]);
    assert_eq!(client.blocks().iter().find(|seen| seen.host == incumbent.key.public()).unwrap().bounds, overlapping);
}

#[track_caller]
fn assert_same_blocks(client: &Client, expected: &[Block]) {
    let shown = client.blocks();
    assert!(shown.len() == expected.len() && expected.iter().all(|block| shown.contains(block)), "{shown:?}");
}

#[test]
fn a_visit_both_nodes_refuse_is_reported_with_the_reason_of_the_districts_first() {
    let host = device(2);
    for first in [N0, N1] {
        let mut client = visitor_between_two_nodes(first);
        let listed = block(&host, bounds_owned_by(first, 0));
        for slot in [N0, N1] {
            list_blocks(&mut client, slot, vec![listed], vec![]);
        }
        drain(&mut client);
        let reason = |slot| if slot == first { VisitRefusal::Incompatible } else { VisitRefusal::Full };
        turn_away(&mut client, N0, &host, reason(N0), T);
        assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
        turn_away(&mut client, N1, &host, reason(N1), T);
        assert_eq!(about_visits(&mut client), [visit_refused(&host, VisitRefusal::Incompatible)]);
        assert_eq!(status(&client, &host), Some(VisitStatus::Refused(VisitRefusal::Incompatible)));
    }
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

/// A client that knows the world and hosts a live block, held by the node on slot 0, with no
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

    // Giving the block up ends every visit, and the links stay.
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
            event(ClientEvent::BlockSuspended),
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
    let mut client = client_near_a_block(&host);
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
    let mut client = client_near_a_block(&host);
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
    let there = block(&host, box_ahead());
    let mut client = client_on_a_visit(&host);
    introduce(&mut client, N0, &host, false, false, T);
    join(&mut client, &host, T);
    drain(&mut client);
    assert_eq!((client.is_joined(key), client.is_visiting(key)), (true, true));

    // Only that node listed the host and its block, so the link and the block go with it.
    client.node_disconnected(N0, T + 1_000);
    assert_eq!(
        drain(&mut client),
        [
            event(ClientEvent::NodeLost { node: N0, reason: NodeLostReason::Disconnected }),
            ClientOutput::CloseLink { peer: key },
            peer_left(&host),
            block_gone(&host),
            visit_over(&host),
        ]
    );
    assert_eq!((client.is_joined(key), client.is_visiting(key)), (false, false));

    // Back at the node and told of the block again, it asks, is admitted and is linked again.
    sign_in(&mut client, N0, T + 6_000);
    list_blocks_at(&mut client, N0, vec![there], vec![], T + 6_000);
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

// ---------------------------------------------------------------------------------------------
// Programs
// ---------------------------------------------------------------------------------------------

fn program(payload: &[u8]) -> PeerReliable {
    PeerReliable::Program { payload: payload.to_vec() }
}

fn program_sent(peer: &DeviceIdentity, payload: &[u8]) -> ClientOutput {
    ClientOutput::SendReliable { peer: peer.key.public(), message: program(payload) }
}

fn peer_program(peer: &DeviceIdentity, payload: &[u8]) -> ClientOutput {
    event(ClientEvent::PeerProgram { peer: peer.key.public(), payload: payload.to_vec() })
}

/// A payload of `len` bytes. With four bytes or more, `n` tells it from another.
fn payload(n: usize, len: usize) -> Vec<u8> {
    let mut bytes = (n as u32).to_le_bytes().to_vec();
    bytes.resize(len, 0x2e);
    bytes
}

/// What a sender's two buckets hold when full: 120 messages and 128 KiB.
const BURST: usize = 120;
const BURST_BYTES: usize = 128 * 1024;
/// What a receiver's two buckets hold when full: twelve seconds of both rates.
const ALLOWED: usize = 720;
const ALLOWED_BYTES: usize = 768 * 1024;

/// A client that hosts a live block, as [`hosting_client`], with `device(2)` joined and a
/// visitor of the block, and no outputs pending. The link joined at `T`. With no pose and nothing
/// waiting it has no deadline.
fn host_with_a_visitor() -> (Client, DeviceIdentity) {
    let visitor = device(2);
    (host_with(&visitor), visitor)
}

/// The same host with `visitor` as its joined visitor.
fn host_with(visitor: &DeviceIdentity) -> Client {
    let mut host = hosting_client();
    tell_of_visitor(&mut host, N0, visitor, T);
    introduce(&mut host, N0, visitor, false, false, T);
    join(&mut host, visitor, T);
    drain(&mut host);
    assert!(host.is_joined(visitor.key.public()) && host.is_visitor(visitor.key.public()));
    assert_eq!(host.next_deadline_ms(), None);
    host
}

/// How many programs were passed up among `outputs`.
fn passed_up(outputs: &[ClientOutput]) -> usize {
    outputs.iter().filter(|output| matches!(output, ClientOutput::Event(ClientEvent::PeerProgram { .. }))).count()
}

/// A client on a visit to the block of `device(2)`, as [`client_on_a_visit`], with that host
/// joined and no outputs pending. The link joined at `T`. It has a pose, so it announces and
/// sends poses.
fn visitor_with_its_host() -> (Client, DeviceIdentity) {
    let host = device(2);
    let mut client = client_on_a_visit(&host);
    introduce(&mut client, N0, &host, false, false, T);
    join(&mut client, &host, T);
    drain(&mut client);
    assert!(client.is_joined(host.key.public()) && client.is_visiting(host.key.public()));
    (client, host)
}

/// What the client did about programs and scenes and about the link they travel on, leaving out
/// announces, poses, visits and the rest.
fn about_programs(client: &mut Client) -> Vec<ClientOutput> {
    let wanted = |output: &ClientOutput| {
        matches!(
            output,
            ClientOutput::SendReliable { .. }
                | ClientOutput::CloseLink { .. }
                | ClientOutput::OpenLink { .. }
                | ClientOutput::Event(
                    ClientEvent::PeerProgram { .. }
                        | ClientEvent::PeerScene { .. }
                        | ClientEvent::PeerJoined { .. }
                        | ClientEvent::PeerLeft { .. }
                )
        )
    };
    drain(client).into_iter().filter(wanted).collect()
}

/// The payloads of the `Program`s among `outputs`, in order.
fn programs_sent(outputs: &[ClientOutput]) -> Vec<Vec<u8>> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::SendReliable { message: PeerReliable::Program { payload }, .. } => Some(payload.clone()),
            _ => None,
        })
        .collect()
}

/// Ticks every millisecond over `from..=to` and returns when each `Program` went out.
fn program_times(client: &mut Client, from: u64, to: u64) -> Vec<u64> {
    let mut times = Vec::new();
    for now in from..=to {
        client.tick(now);
        times.extend(programs_sent(&drain(client)).iter().map(|_| now));
    }
    times
}

#[test]
fn a_program_is_taken_only_for_a_joined_peer_that_is_the_other_end_of_a_visit() {
    // A host: its joined visitor may be sent one, and nobody else.
    let (mut host, visitor) = host_with_a_visitor();
    let (bystander, opening, stranger) = (device(3), device(4), device(5));
    introduce(&mut host, N0, &bystander, true, true, T);
    join(&mut host, &bystander, T);
    // A visitor the node has told of whose link is not joined yet.
    tell_of_visitor(&mut host, N0, &opening, T);
    introduce(&mut host, N0, &opening, false, false, T);
    host.link_opened(opening.key.public(), T);
    drain(&mut host);

    assert_eq!(host.send_program(visitor.key.public(), b"to my visitor".to_vec(), T + 1), ProgramSend::Queued);
    let outputs = drain(&mut host);
    assert_eq!(outputs, [program_sent(&visitor, b"to my visitor")], "the link was quiet, so it goes at once");
    let ClientOutput::SendReliable { message, .. } = &outputs[0] else { panic!("a reliable message") };
    assert!(message.encode().len() <= PeerReliable::MAX_LEN);
    assert_eq!(PeerReliable::decode(&message.encode()).as_ref(), Ok(message));

    for other in [&bystander, &opening, &stranger, &device(1)] {
        assert_eq!(host.send_program(other.key.public(), b"no".to_vec(), T + 1), ProgramSend::NotLinked);
    }
    assert_eq!(drain(&mut host), []);
    assert_eq!(host.next_deadline_ms(), Some(T + 15_000), "only the link that is opening has a deadline");

    // A visitor: the joined host of the block it visits may be sent one, and nobody else.
    let (mut client, host) = visitor_with_its_host();
    introduce(&mut client, N0, &bystander, true, true, T);
    join(&mut client, &bystander, T);
    drain(&mut client);
    assert_eq!(client.send_program(host.key.public(), b"to my host".to_vec(), T + 1), ProgramSend::Queued);
    assert_eq!(about_programs(&mut client), [program_sent(&host, b"to my host")]);
    for other in [&bystander, &stranger] {
        assert_eq!(client.send_program(other.key.public(), b"no".to_vec(), T + 1), ProgramSend::NotLinked);
    }
    assert_eq!(about_programs(&mut client), []);

    // A visit that is asked for and not answered, or refused, is not a visit yet.
    let host = device(2);
    let mut asking = client_near_a_block(&host);
    introduce(&mut asking, N0, &host, true, true, T);
    join(&mut asking, &host, T);
    assert_eq!(walk(&mut asking, 15.0, T), [visit_sent(N0, &host)]);
    assert_eq!(asking.send_program(host.key.public(), b"early".to_vec(), T), ProgramSend::NotLinked);
    turn_away(&mut asking, N0, &host, VisitRefusal::Full, T + 10);
    assert_eq!(asking.send_program(host.key.public(), b"refused".to_vec(), T + 10), ProgramSend::NotLinked);
    assert_eq!(programs_sent(&drain(&mut asking)), Vec::<Vec<u8>>::new());
}

#[test]
fn a_program_is_passed_up_unread_from_the_other_end_of_a_visit_whatever_it_carries() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    // Nothing about the payload is the client's to judge: none at all, one byte, the longest.
    for (step, payload) in [vec![], vec![0], b"hello".to_vec(), vec![0xff; MAX_PROGRAM_PAYLOAD_LEN]].iter().enumerate()
    {
        // Through the wire encoding, as it arrives.
        let arrived = PeerReliable::decode(&program(payload).encode()).unwrap();
        host.link_reliable(key, arrived, T + 1_000 * step as u64);
        assert_eq!(drain(&mut host), [peer_program(&visitor, payload)]);
    }
    // Nothing is kept of them and nothing is due because of them.
    assert_eq!(host.next_deadline_ms(), None);

    let (mut client, host) = visitor_with_its_host();
    client.link_reliable(host.key.public(), program(b"from my host"), T + 1);
    assert_eq!(about_programs(&mut client), [peer_program(&host, b"from my host")]);
}

#[test]
fn a_program_that_comes_before_the_nodes_word_of_the_visit_is_dropped_and_is_no_error() {
    // At a host. The two were linked before the visit, and the visitor heard the node first:
    // its program is here before the node has told the host of it.
    let visitor = device(2);
    let key = visitor.key.public();
    let mut host = hosting_client();
    introduce(&mut host, N0, &visitor, true, true, T);
    join(&mut host, &visitor, T);
    drain(&mut host);
    let before = host.peers();
    host.link_reliable(key, program(b"too early"), T + 10);
    assert_eq!(drain(&mut host), [], "dropped: nothing is reported, answered or closed");
    assert_eq!(host.peers(), before);
    assert_eq!(host.send_program(key, b"to nobody yet".to_vec(), T + 10), ProgramSend::NotLinked);
    // The node's word arrives. Nothing was held back for it, and the next one is passed up.
    tell_of_visitor(&mut host, N0, &visitor, T + 20);
    assert_eq!(drain(&mut host), [visitor_joined(&visitor)]);
    host.link_reliable(key, program(b"in time"), T + 30);
    assert_eq!(drain(&mut host), [peer_program(&visitor, b"in time")]);

    // At a visitor. The host heard the node first: its program is here before the node's
    // answer to the visit.
    let host = device(2);
    let key = host.key.public();
    let mut client = client_near_a_block(&host);
    introduce(&mut client, N0, &host, true, true, T);
    join(&mut client, &host, T);
    assert_eq!(walk(&mut client, 15.0, T), [visit_sent(N0, &host)]);
    client.link_reliable(key, program(b"too early"), T + 10);
    assert_eq!(about_programs(&mut client), []);
    assert!(client.is_joined(key));
    admit(&mut client, N0, &host, T + 20);
    assert_eq!(about_visits(&mut client), [visit_started(&host)]);
    client.link_reliable(key, program(b"in time"), T + 30);
    assert_eq!(about_programs(&mut client), [peer_program(&host, b"in time")]);
}

#[test]
fn a_program_that_comes_after_the_nodes_word_that_the_visit_is_over_is_dropped_and_is_no_error() {
    // At a host: the visitor's program was on its way when the node said the visitor had left.
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    tell_visitor_left(&mut host, N0, &visitor, T + 10);
    assert_eq!(drain(&mut host), [visitor_left(&visitor)]);
    host.link_reliable(key, program(b"too late"), T + 20);
    assert_eq!(drain(&mut host), []);
    assert!(host.is_joined(key), "the link stands until the node no longer introduces the two");
    assert_eq!(host.send_program(key, b"to nobody now".to_vec(), T + 20), ProgramSend::NotLinked);
    // It is a visitor again on the link that stood: programs pass again.
    tell_of_visitor(&mut host, N0, &visitor, T + 30);
    host.link_reliable(key, program(b"back"), T + 40);
    assert_eq!(drain(&mut host), [visitor_joined(&visitor), peer_program(&visitor, b"back")]);
    // The host gives its block up: every visit ends with the claim.
    host.release(T + 50);
    host.link_reliable(key, program(b"too late"), T + 60);
    assert_eq!(drain(&mut host), [release_sent(N0), visitor_left(&visitor)]);

    // At a visitor: the host's program was on its way when the node ended the visit...
    let (mut client, host) = visitor_with_its_host();
    let key = host.key.public();
    end_visit(&mut client, N0, &host, T + 10);
    assert_eq!(about_visits(&mut client), [visit_over(&host)]);
    client.link_reliable(key, program(b"too late"), T + 20);
    assert_eq!(about_programs(&mut client), []);
    assert!(client.is_joined(key));
    assert_eq!(client.send_program(key, b"to nobody now".to_vec(), T + 20), ProgramSend::NotLinked);

    // ...or when the visitor walked away, which only the visitor knows at that moment.
    let (mut client, host) = visitor_with_its_host();
    assert_eq!(walk(&mut client, 0.0, T + 10), [leave_sent(N0, &host), visit_over(&host)]);
    client.link_reliable(host.key.public(), program(b"too late"), T + 20);
    assert_eq!(about_programs(&mut client), []);
    assert!(client.is_joined(host.key.public()));
}

/// A host and a visitor of its block, each a real client. The test plays the node and the
/// transport between them, and decides which of the two hears the node first.
struct Ends {
    host: Client,
    visitor: Client,
}

impl Ends {
    /// The two are linked, as two peers near each other are, and the visitor has asked to visit
    /// the host's block. The node has not said anything of the visit to either.
    fn linked_and_asking() -> Self {
        let mut host = hosting_client();
        let mut visitor = client(2);
        let there = block(&device(1), bounds_owned_by(N0, 0));
        sign_in(&mut visitor, N0, T);
        visitor.set_pose(standing_by(there.bounds, -2.0), T);
        list_blocks(&mut visitor, N0, vec![there], vec![]);
        assert!(drain(&mut visitor).contains(&visit_sent(N0, &device(1))));
        introduce(&mut host, N0, &device(2), true, true, T);
        introduce(&mut visitor, N0, &device(1), true, true, T);
        join(&mut host, &device(2), T);
        join(&mut visitor, &device(1), T);
        drain(&mut host);
        drain(&mut visitor);
        Self { host, visitor }
    }

    /// Carries what `from` has to send on the link to `to`, through the wire encoding, and
    /// returns the programs `to` passed up. Whatever else `to` had to say is thrown away.
    fn carry(from: &mut Client, to: &mut Client, now: u64) -> Vec<Vec<u8>> {
        for output in drain(from) {
            if let ClientOutput::SendReliable { peer, message } = output {
                assert_eq!(peer, to.key());
                to.link_reliable(from.key(), PeerReliable::decode(&message.encode()).unwrap(), now);
            }
        }
        let passed_up = |output| match output {
            ClientOutput::Event(ClientEvent::PeerProgram { peer, payload }) => {
                assert_eq!(peer, from.key());
                Some(payload)
            }
            _ => None,
        };
        drain(to).into_iter().filter_map(passed_up).collect()
    }
}

#[test]
fn whichever_end_hears_of_a_visit_first_its_programs_are_dropped_until_the_other_has_heard_too() {
    let none = Vec::<Vec<u8>>::new();
    let (host_key, visitor_key) = (device(1).key.public(), device(2).key.public());

    // The visitor hears first. What it sends meanwhile is lost, and no error at the host.
    let mut ends = Ends::linked_and_asking();
    admit(&mut ends.visitor, N0, &device(1), T + 10);
    assert_eq!(ends.host.send_program(visitor_key, b"h1".to_vec(), T + 11), ProgramSend::NotLinked);
    assert_eq!(ends.visitor.send_program(host_key, b"v1".to_vec(), T + 11), ProgramSend::Queued);
    assert_eq!(Ends::carry(&mut ends.visitor, &mut ends.host, T + 12), none);
    tell_of_visitor(&mut ends.host, N0, &device(2), T + 20);
    assert_eq!(ends.visitor.send_program(host_key, b"v2".to_vec(), T + 21), ProgramSend::Queued);
    assert_eq!(Ends::carry(&mut ends.visitor, &mut ends.host, T + 22), [b"v2".to_vec()]);
    assert_eq!(ends.host.send_program(visitor_key, b"h2".to_vec(), T + 23), ProgramSend::Queued);
    assert_eq!(Ends::carry(&mut ends.host, &mut ends.visitor, T + 24), [b"h2".to_vec()]);

    // The visit ends at the visitor first: it walks away. What the host sends until the node
    // has told it is lost, and no error at the visitor.
    ends.visitor.set_pose(standing_on(-500.0, 6.0), T + 30);
    assert_eq!(ends.host.send_program(visitor_key, b"h3".to_vec(), T + 31), ProgramSend::Queued);
    assert_eq!(Ends::carry(&mut ends.host, &mut ends.visitor, T + 32), none);
    tell_visitor_left(&mut ends.host, N0, &device(2), T + 40);
    assert_eq!(ends.host.send_program(visitor_key, b"h4".to_vec(), T + 41), ProgramSend::NotLinked);
    assert!(ends.host.is_joined(visitor_key) && ends.visitor.is_joined(host_key), "nobody closed the link");

    // The host hears first. What it sends meanwhile is lost, and no error at the visitor.
    let mut ends = Ends::linked_and_asking();
    tell_of_visitor(&mut ends.host, N0, &device(2), T + 10);
    assert_eq!(ends.visitor.send_program(host_key, b"v1".to_vec(), T + 11), ProgramSend::NotLinked);
    assert_eq!(ends.host.send_program(visitor_key, b"h1".to_vec(), T + 11), ProgramSend::Queued);
    assert_eq!(Ends::carry(&mut ends.host, &mut ends.visitor, T + 12), none);
    admit(&mut ends.visitor, N0, &device(1), T + 20);
    assert_eq!(ends.host.send_program(visitor_key, b"h2".to_vec(), T + 21), ProgramSend::Queued);
    assert_eq!(Ends::carry(&mut ends.host, &mut ends.visitor, T + 22), [b"h2".to_vec()]);
    assert_eq!(ends.visitor.send_program(host_key, b"v2".to_vec(), T + 23), ProgramSend::Queued);
    assert_eq!(Ends::carry(&mut ends.visitor, &mut ends.host, T + 24), [b"v2".to_vec()]);

    // The visit ends at the host first: it gives its block up. What the visitor sends until
    // the node has told it is lost, and no error at the host.
    ends.host.release(T + 30);
    assert_eq!(ends.visitor.send_program(host_key, b"v3".to_vec(), T + 31), ProgramSend::Queued);
    assert_eq!(Ends::carry(&mut ends.visitor, &mut ends.host, T + 32), none);
    end_visit(&mut ends.visitor, N0, &device(1), T + 40);
    assert_eq!(ends.visitor.send_program(host_key, b"v4".to_vec(), T + 41), ProgramSend::NotLinked);
    assert!(ends.host.is_joined(visitor_key) && ends.visitor.is_joined(host_key), "nobody closed the link");
}

#[test]
fn a_burst_goes_out_at_once_and_what_is_beyond_it_at_sixty_messages_a_second() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    // The link has been quiet for a while. What a sender may have saved up and a full queue are
    // handed over in one go: the first go out at once and the rest wait.
    let handed: Vec<Vec<u8>> = (0..BURST + PROGRAM_QUEUE_MESSAGES).map(|n| payload(n, 16)).collect();
    for payload in &handed {
        assert_eq!(host.send_program(key, payload.clone(), T + 500), ProgramSend::Queued);
    }
    assert_eq!(programs_sent(&drain(&mut host)), handed[..BURST]);
    assert_eq!(host.next_deadline_ms(), Some(T + 500 + 17), "a sixtieth of a second, to the millisecond above");

    // One message for each sixtieth of a second, each at the first millisecond it may go.
    let times = program_times(&mut host, T + 500, T + 3_000);
    let expected: Vec<u64> =
        (1..=PROGRAM_QUEUE_MESSAGES as u64).map(|nth| T + 500 + (nth * 1000).div_ceil(60)).collect();
    assert_eq!(times, expected);
    assert_eq!(times.iter().filter(|at| **at <= T + 1_500).count(), 60);
    assert_eq!(times.last(), Some(&(T + 1_567)));
    assert_eq!(host.next_deadline_ms(), None, "nothing waits");

    // In order, each once.
    let mut again = host_with_a_visitor().0;
    for payload in &handed {
        again.send_program(key, payload.clone(), T + 500);
    }
    again.tick(T + 1_000);
    again.tick(T + 9_000);
    assert_eq!(programs_sent(&drain(&mut again)), handed);
}

#[test]
fn large_payloads_go_out_at_sixty_four_kibibytes_a_second() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    assert_eq!(PROGRAM_BYTES_PER_S, 64 * 1024);
    // Eight of the longest are what the bucket of bytes holds. The next four wait a quarter of a
    // second each, though the bucket of messages has room for dozens.
    assert_eq!(8 * MAX_PROGRAM_PAYLOAD_LEN, BURST_BYTES);
    for n in 0..12 {
        assert_eq!(host.send_program(key, payload(n, MAX_PROGRAM_PAYLOAD_LEN), T + 500), ProgramSend::Queued);
    }
    assert_eq!(programs_sent(&drain(&mut host)).len(), 8);
    assert_eq!(host.next_deadline_ms(), Some(T + 750));
    assert_eq!(program_times(&mut host, T + 500, T + 5_000), [T + 750, T + 1_000, T + 1_250, T + 1_500]);

    // Payloads of four kibibytes: 32 at once, then 16 a second, which is fewer than the 60
    // messages a second would be. As many wait as the queue holds.
    let (mut host, _) = host_with_a_visitor();
    for n in 0..48 {
        assert_eq!(host.send_program(key, payload(n, 4096), T + 500), ProgramSend::Queued);
    }
    assert_eq!(programs_sent(&drain(&mut host)).len(), 32);
    let times = program_times(&mut host, T + 500, T + 3_000);
    // 4096 bytes at 65 536 a second are 62.5 ms, each to the millisecond above.
    let expected: Vec<u64> = (1..=16u64).map(|nth| T + 500 + (nth * 1000 * 4096).div_ceil(64 * 1024)).collect();
    assert_eq!(times, expected);
    assert_eq!((times[0], times[15]), (T + 500 + 63, T + 1_500));

    // A short one behind a long one waits for it: nothing overtakes.
    let (mut host, _) = host_with_a_visitor();
    for n in 0..9 {
        host.send_program(key, payload(n, MAX_PROGRAM_PAYLOAD_LEN), T + 500);
    }
    host.send_program(key, payload(9, 4), T + 500);
    assert_eq!(programs_sent(&drain(&mut host)).len(), 8);
    host.tick(T + 749);
    assert_eq!(drain(&mut host), []);
    host.tick(T + 750);
    assert_eq!(programs_sent(&drain(&mut host)), [payload(8, MAX_PROGRAM_PAYLOAD_LEN)]);
    // The long one took every byte there was, so the four bytes are a millisecond away.
    assert_eq!(host.next_deadline_ms(), Some(T + 751));
    host.tick(T + 751);
    assert_eq!(programs_sent(&drain(&mut host)), [payload(9, 4)]);
}

#[test]
fn a_sender_saves_up_two_seconds_of_both_rates_and_no_more_however_long_the_link_was_quiet() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    // Empty both buckets, then wait: a second gives 60 messages, an hour gives 120.
    for n in 0..BURST {
        host.send_program(key, payload(n, 16), T + 500);
    }
    assert_eq!(programs_sent(&drain(&mut host)).len(), BURST);
    for n in 0..BURST {
        host.send_program(key, payload(n, 16), T + 1_500);
    }
    assert_eq!(programs_sent(&drain(&mut host)).len(), 60);
    host.tick(T + 2_500);
    assert_eq!(programs_sent(&drain(&mut host)).len(), 60);
    for n in 0..BURST + PROGRAM_QUEUE_MESSAGES {
        host.send_program(key, payload(n, 16), T + 3_600_000);
    }
    assert_eq!(programs_sent(&drain(&mut host)).len(), BURST);

    // A late tick sends all that waits: a full queue is less than a sender may have saved up.
    host.tick(T + 7_200_000);
    assert_eq!(programs_sent(&drain(&mut host)).len(), PROGRAM_QUEUE_MESSAGES);
    assert_eq!(host.next_deadline_ms(), None);

    // A clock that steps back gives nothing, and does not hold the queue up once it runs on.
    for n in 0..BURST + 2 {
        host.send_program(key, payload(n, 16), T + 7_300_000);
    }
    assert_eq!(programs_sent(&drain(&mut host)).len(), BURST);
    host.tick(T + 7_000_000);
    assert_eq!(drain(&mut host), []);
    assert_eq!(host.next_deadline_ms(), Some(T + 7_000_017));
    assert_eq!(program_times(&mut host, T + 7_000_000, T + 7_000_100), [T + 7_000_017, T + 7_000_034]);
}

#[test]
fn the_next_deadline_wakes_the_caller_for_each_program_that_waits_and_for_nothing_else() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    // Small and large payloads mixed, so that now one bucket and now the other decides.
    let lens = [16, 2_000, 16, 16, 9_000, 1, 0, 700, MAX_PROGRAM_PAYLOAD_LEN, 16, 5_000, 16];
    for n in 0..BURST {
        host.send_program(key, payload(n, 16), T + 500);
    }
    let handed: Vec<Vec<u8>> = lens.iter().enumerate().map(|(n, len)| payload(n, *len)).collect();
    for payload in &handed {
        assert_eq!(host.send_program(key, payload.clone(), T + 500), ProgramSend::Queued);
    }
    assert_eq!(programs_sent(&drain(&mut host)).len(), BURST);

    let (mut now, mut sent) = (T + 500, Vec::new());
    while let Some(due) = host.next_deadline_ms() {
        assert!(due > now, "deadline {due} is not after {now}: the caller would spin");
        host.tick(due - 1);
        assert_eq!(drain(&mut host), [], "work was due before the deadline at {}", due - T);
        host.tick(due);
        let outputs = programs_sent(&drain(&mut host));
        assert!(!outputs.is_empty(), "the deadline at {} had no work behind it", due - T);
        sent.extend(outputs);
        now = due;
    }
    assert_eq!(sent, handed);

    // The same beside everything else a client has deadlines for: a visitor that announces and
    // sends its host poses, and is handed programs in batches now and then.
    let (mut client, host) = visitor_with_its_host();
    let key = host.key.public();
    let (mut now, mut handed, mut sent, mut steps) = (T, 0, 0, 0);
    while now < T + 30_000 {
        let due = client.next_deadline_ms().expect("there is always a heartbeat to come");
        assert!(due > now, "deadline {due} is not after {now}: the caller would spin");
        client.tick(due - 1);
        assert_eq!(drain(&mut client), [], "work was due before the deadline at {}", due - T);
        client.tick(due);
        let outputs = drain(&mut client);
        assert!(!outputs.is_empty(), "the deadline at {} had no work behind it", due - T);
        sent += programs_sent(&outputs).len();
        now = due;
        steps += 1;
        if steps % 40 == 0 {
            for _ in 0..BURST + 40 {
                handed += usize::from(client.send_program(key, payload(handed, 50), now) == ProgramSend::Queued);
            }
            sent += programs_sent(&drain(&mut client)).len();
            assert!(client.next_deadline_ms().is_some_and(|next| next > now), "an input at {now} left work due");
        }
    }
    client.tick(now + 10_000);
    sent += programs_sent(&drain(&mut client)).len();
    assert!(handed > 300 && sent == handed, "handed {handed}, sent {sent}");
}

#[test]
fn a_queue_takes_sixty_four_messages_or_sixty_four_kibibytes_and_refuses_what_is_beyond() {
    assert_eq!((PROGRAM_QUEUE_MESSAGES, PROGRAM_QUEUE_BYTES), (64, 64 * 1024));
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();

    // By messages: the burst goes out, 64 wait, and the next is refused and not kept.
    for n in 0..BURST + PROGRAM_QUEUE_MESSAGES {
        assert_eq!(host.send_program(key, payload(n, 8), T + 500), ProgramSend::Queued, "payload {n}");
    }
    assert_eq!(host.send_program(key, payload(999, 8), T + 500), ProgramSend::Full);
    assert_eq!(host.send_program(key, vec![], T + 500), ProgramSend::Full, "an empty one is a message too");
    assert_eq!(programs_sent(&drain(&mut host)).len(), BURST);
    // When one has gone there is room for one. The caller need not have ticked: what the time
    // since allows goes out first.
    assert_eq!(host.send_program(key, payload(1_000, 8), T + 516), ProgramSend::Full);
    assert_eq!(host.send_program(key, payload(1_001, 8), T + 517), ProgramSend::Queued);
    assert_eq!(programs_sent(&drain(&mut host)), [payload(BURST, 8)]);
    assert_eq!(host.send_program(key, payload(1_002, 8), T + 517), ProgramSend::Full);
    // The refused ones never go out.
    host.tick(T + 60_000);
    host.tick(T + 120_000);
    let rest = programs_sent(&drain(&mut host));
    assert_eq!(rest.len(), PROGRAM_QUEUE_MESSAGES);
    assert_eq!(rest.last(), Some(&payload(1_001, 8)));
    assert!(!rest.contains(&payload(999, 8)) && !rest.contains(&payload(1_000, 8)));

    // By bytes: eight of the longest go out, four wait, and a single byte more is refused.
    let (mut host, _) = host_with_a_visitor();
    for n in 0..12 {
        assert_eq!(host.send_program(key, payload(n, MAX_PROGRAM_PAYLOAD_LEN), T + 500), ProgramSend::Queued);
    }
    assert_eq!(host.send_program(key, payload(12, 1), T + 500), ProgramSend::Full);
    assert_eq!(host.send_program(key, vec![], T + 500), ProgramSend::Queued, "no bytes are no bytes too many");
    assert_eq!(programs_sent(&drain(&mut host)).len(), 8);
}

#[test]
fn a_payload_longer_than_a_program_may_carry_is_refused_whoever_it_is_for() {
    let (mut host, visitor) = host_with_a_visitor();
    let (key, stranger) = (visitor.key.public(), device(9).key.public());
    let longest = vec![7; MAX_PROGRAM_PAYLOAD_LEN];
    let too_long = vec![7; MAX_PROGRAM_PAYLOAD_LEN + 1];
    assert_eq!(host.send_program(key, too_long.clone(), T + 1), ProgramSend::TooLong);
    assert_eq!(host.send_program(stranger, too_long, T + 1), ProgramSend::TooLong);
    assert_eq!(drain(&mut host), []);
    assert_eq!(host.send_program(key, longest.clone(), T + 1), ProgramSend::Queued);
    assert_eq!(drain(&mut host), [program_sent(&visitor, &longest)]);
    assert_eq!(host.next_deadline_ms(), None);
}

/// A host with a whole burst of programs sent to its visitor and `waiting` more in the queue,
/// handed over at `T + 500`. The first of those that wait is due at `T + 517`.
fn host_with_programs_waiting(waiting: usize) -> (Client, DeviceIdentity) {
    let (mut host, visitor) = host_with_a_visitor();
    for n in 0..BURST + waiting {
        assert_eq!(host.send_program(visitor.key.public(), payload(n, 8), T + 500), ProgramSend::Queued);
    }
    assert_eq!(programs_sent(&drain(&mut host)).len(), BURST);
    assert_eq!(host.next_deadline_ms(), Some(T + 517));
    (host, visitor)
}

#[test]
fn what_waits_is_dropped_when_the_link_closes_and_a_new_link_starts_with_nothing_waiting() {
    type Close = fn(&mut Client, PeerKey);
    let closes: [(Close, bool); 4] = [
        (|host, key| host.link_closed(key, T + 510), false),
        (|host, key| host.link_protocol_error(key, T + 510), true),
        (|host, key| host.close_peer(key, T + 510), true),
        // Its own program message beyond what a receiver allows closes it as well.
        (|host, key| host.link_reliable(key, program(&[0; MAX_PROGRAM_PAYLOAD_LEN + 1]), T + 510), true),
    ];
    for (close, tells_transport) in closes {
        let (mut host, visitor) = host_with_programs_waiting(20);
        let key = visitor.key.public();
        close(&mut host, key);
        let mut expected = vec![peer_left(&visitor)];
        if tells_transport {
            expected.insert(0, ClientOutput::CloseLink { peer: key });
        }
        assert_eq!(drain(&mut host), expected);
        assert_eq!(host.send_program(key, b"no link".to_vec(), T + 520), ProgramSend::NotLinked);
        // Nothing of the queue is left: only the retry of the link is due.
        assert_eq!(host.next_deadline_ms(), Some(T + 510 + 2_000));
        host.tick(T + 2_510);
        assert_eq!(
            drain(&mut host),
            [ClientOutput::OpenLink { peer: key, initiator: is_initiator(&host.key(), &key) }]
        );
        // The link is open again while the visit stood. Nothing is sent again on it, and the
        // sender starts with what it may have saved up.
        join(&mut host, &visitor, T + 2_600);
        assert_eq!(about_programs(&mut host).last(), Some(&peer_joined(&visitor)));
        assert_eq!(host.next_deadline_ms(), None);
        host.tick(T + 60_000);
        assert_eq!(drain(&mut host), []);
        for n in 0..BURST + 1 {
            assert_eq!(host.send_program(key, payload(500 + n, 8), T + 2_600), ProgramSend::Queued);
        }
        let fresh: Vec<Vec<u8>> = (0..BURST).map(|n| payload(500 + n, 8)).collect();
        assert_eq!(programs_sent(&drain(&mut host)), fresh);
    }

    // The node no longer introduces the peer: the link and the queue go with it.
    let (mut host, visitor) = host_with_programs_waiting(20);
    tell_visitor_left(&mut host, N0, &visitor, T + 510);
    gone(&mut host, N0, &visitor, T + 510);
    drain(&mut host);
    assert_eq!(host.next_deadline_ms(), None);
}

#[test]
fn what_waits_is_dropped_when_the_visit_ends_and_is_not_sent_in_the_next() {
    let nothing = Vec::<Vec<u8>>::new();
    type End = fn(&mut Client, &DeviceIdentity);
    // At a host: the node says the visitor left, the host gives its block up, or the node that
    // held the claim is lost. A second node keeps the two linked through the last of these.
    let ends: [End; 3] = [
        |host, visitor| tell_visitor_left(host, N0, visitor, T + 510),
        |host, _| host.release(T + 510),
        |host, _| host.node_disconnected(N0, T + 510),
    ];
    for (which, end) in ends.into_iter().enumerate() {
        let (mut host, visitor) = host_with_programs_waiting(20);
        let key = visitor.key.public();
        sign_in(&mut host, N1, T + 500);
        introduce(&mut host, N1, &visitor, true, true, T + 500);
        drain(&mut host);
        end(&mut host, &visitor);
        let outputs = drain(&mut host);
        assert!(outputs.contains(&visitor_left(&visitor)), "{outputs:?}");
        assert!(host.is_joined(key), "end {which}: the link stands");
        assert_eq!(programs_sent(&outputs), nothing);
        host.tick(T + 60_000);
        assert_eq!(programs_sent(&drain(&mut host)), nothing, "end {which}");
        assert_eq!(host.send_program(key, b"no visit".to_vec(), T + 60_000), ProgramSend::NotLinked);
    }

    // The same peer is a visitor again on the link that stood: nothing of the visit before is
    // sent, and what is handed over now goes out.
    let (mut host, visitor) = host_with_programs_waiting(20);
    let key = visitor.key.public();
    tell_visitor_left(&mut host, N0, &visitor, T + 510);
    tell_of_visitor(&mut host, N0, &visitor, T + 520);
    assert_eq!(drain(&mut host), [visitor_left(&visitor), visitor_joined(&visitor)]);
    assert_eq!(host.next_deadline_ms(), None);
    host.tick(T + 600);
    assert_eq!(drain(&mut host), []);
    assert_eq!(host.send_program(key, b"for the new visit".to_vec(), T + 600), ProgramSend::Queued);
    assert_eq!(drain(&mut host), [program_sent(&visitor, b"for the new visit")]);

    // At a visitor: the node ends the visit, the avatar walks away, the block is listed gone,
    // or the node is lost while another keeps the link.
    let ends: [End; 4] = [
        |client, host| end_visit(client, N0, host, T + 510),
        |client, _| client.set_pose(standing_at(0.0), T + 510),
        |client, host| list_blocks_at(client, N0, vec![], vec![host.key.public()], T + 510),
        |client, _| client.node_disconnected(N0, T + 510),
    ];
    for (which, end) in ends.into_iter().enumerate() {
        let (mut client, host) = visitor_with_its_host();
        let key = host.key.public();
        sign_in_with(&mut client, N1, QUIET, T);
        introduce(&mut client, N1, &host, true, true, T);
        drain(&mut client);
        for n in 0..BURST + 20 {
            assert_eq!(client.send_program(key, payload(n, 8), T + 500), ProgramSend::Queued);
        }
        assert_eq!(programs_sent(&drain(&mut client)).len(), BURST);
        end(&mut client, &host);
        let outputs = drain(&mut client);
        assert!(outputs.contains(&visit_over(&host)), "end {which}: {outputs:?}");
        assert!(client.is_joined(key), "end {which}: the link stands");
        assert_eq!(programs_sent(&outputs), nothing);
        // The visit may start again when the host may be asked again, and nothing of the one
        // before is sent then either.
        for now in [T + 517, T + 1_000, T + 6_000, T + 60_000] {
            client.tick(now);
            assert_eq!(programs_sent(&drain(&mut client)), nothing, "end {which}");
        }
    }
}

#[test]
fn two_peers_that_visit_each_other_keep_what_waits_until_the_second_visit_ends() {
    // The client hosts a block the peer visits, and visits the block the peer hosts.
    let other = device(2);
    let key = other.key.public();
    let mut client = hosting_client();
    let theirs = bounds_owned_by(N0, 1);
    client.set_pose(standing_by(theirs, -2.0), T);
    list_blocks(&mut client, N0, vec![block(&other, theirs)], vec![]);
    assert!(drain(&mut client).contains(&visit_sent(N0, &other)));
    admit(&mut client, N0, &other, T);
    tell_of_visitor(&mut client, N0, &other, T);
    introduce(&mut client, N0, &other, false, false, T);
    join(&mut client, &other, T);
    drain(&mut client);
    assert!(client.is_visitor(key) && client.is_visiting(key));
    for n in 0..BURST + 10 {
        assert_eq!(client.send_program(key, payload(n, 8), T + 500), ProgramSend::Queued);
    }
    assert_eq!(programs_sent(&drain(&mut client)).len(), BURST);

    // One of the two visits ends: the peer is still the other end of a visit.
    tell_visitor_left(&mut client, N0, &other, T + 510);
    client.tick(T + 517);
    assert_eq!(programs_sent(&drain(&mut client)), [payload(BURST, 8)]);
    // The other ends too: the rest is dropped.
    end_visit(&mut client, N0, &other, T + 520);
    client.tick(T + 10_000);
    assert_eq!(programs_sent(&drain(&mut client)), Vec::<Vec<u8>>::new());
}

#[test]
fn a_scene_keeps_its_place_among_the_programs_handed_over_before_and_after_it() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    // With nothing waiting a scene goes at once, as it always did.
    assert!(host.send_scene(key, manifest(1), T + 400));
    assert_eq!(drain(&mut host), [scene_sent(&visitor, manifest(1))]);

    // The host reloads while programs for the content before are still waiting: it hands over
    // the scene and then the programs for the content after.
    for n in 0..BURST + 2 {
        assert_eq!(host.send_program(key, payload(n, 8), T + 500), ProgramSend::Queued);
    }
    assert!(host.send_scene(key, manifest(2), T + 500));
    assert_eq!(host.send_program(key, b"after".to_vec(), T + 500), ProgramSend::Queued);
    assert!(host.send_scene(key, None, T + 500));
    let at_once = drain(&mut host);
    assert_eq!(programs_sent(&at_once).len(), BURST);
    assert!(!at_once.contains(&scene_sent(&visitor, manifest(2))), "the scene waits its turn");

    // Each program goes when the rate allows, and a scene the moment nothing is ahead of it.
    host.tick(T + 516);
    assert_eq!(drain(&mut host), []);
    host.tick(T + 517);
    assert_eq!(drain(&mut host), [program_sent(&visitor, &payload(BURST, 8))]);
    host.tick(T + 534);
    assert_eq!(drain(&mut host), [program_sent(&visitor, &payload(BURST + 1, 8)), scene_sent(&visitor, manifest(2))]);
    assert_eq!(host.next_deadline_ms(), Some(T + 550));
    host.tick(T + 550);
    assert_eq!(drain(&mut host), [program_sent(&visitor, b"after"), scene_sent(&visitor, None)]);
    assert_eq!(host.next_deadline_ms(), None);

    // The other end is passed them in the order they arrive.
    let (mut client, host) = visitor_with_its_host();
    let key = host.key.public();
    for (step, message) in [program(b"old"), scene(manifest(2)), program(b"new"), scene(None)].into_iter().enumerate() {
        client.link_reliable(key, message, T + 10 + step as u64);
    }
    assert_eq!(
        about_programs(&mut client),
        [
            peer_program(&host, b"old"),
            peer_scene(&host, manifest(2)),
            peer_program(&host, b"new"),
            peer_scene(&host, None)
        ]
    );
}

#[test]
fn a_scene_that_waited_behind_programs_is_sent_at_once_when_the_visit_ends_and_lost_with_the_link() {
    // The visit ends: the programs are dropped, and the scenes go out in their order.
    let (mut host, visitor) = host_with_programs_waiting(5);
    let key = visitor.key.public();
    assert!(host.send_scene(key, manifest(3), T + 500));
    assert_eq!(host.send_program(key, b"between".to_vec(), T + 500), ProgramSend::Queued);
    assert!(host.send_scene(key, None, T + 500));
    assert_eq!(drain(&mut host), []);
    tell_visitor_left(&mut host, N0, &visitor, T + 510);
    assert_eq!(
        drain(&mut host),
        [visitor_left(&visitor), scene_sent(&visitor, manifest(3)), scene_sent(&visitor, None)]
    );
    assert_eq!(host.next_deadline_ms(), None);

    // The link closes: the scene is lost with it, as one on the wire would be.
    let (mut host, visitor) = host_with_programs_waiting(5);
    let key = visitor.key.public();
    assert!(host.send_scene(key, manifest(3), T + 500));
    host.link_closed(key, T + 510);
    assert_eq!(drain(&mut host), [peer_left(&visitor)]);
    assert!(!host.send_scene(key, manifest(3), T + 520), "and to a peer that is not joined none is sent");
    host.tick(T + 2_510);
    join(&mut host, &visitor, T + 2_600);
    assert_eq!(about_programs(&mut host).last(), Some(&peer_joined(&visitor)));
    host.tick(T + 60_000);
    assert_eq!(drain(&mut host), []);
}

#[test]
fn what_ten_seconds_of_a_stalled_link_deliver_in_one_moment_is_taken_and_one_message_more_closes_the_link() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    let closed = [ClientOutput::CloseLink { peer: key }, peer_left(&visitor)];

    // The sender had its burst saved up and went on at sixty a second for ten seconds, and the
    // link held all of it back and delivers it now, in one millisecond.
    assert_eq!(ALLOWED, BURST + 10 * 60);
    for n in 0..ALLOWED {
        host.link_reliable(key, program(&payload(n, 8)), T + 10_000);
    }
    let outputs = drain(&mut host);
    assert_eq!(outputs.len(), ALLOWED);
    assert_eq!(outputs.last(), Some(&peer_program(&visitor, &payload(ALLOWED - 1, 8))));
    assert!(host.is_joined(key));
    // The sender keeps to its rate from there: each arrives when it may have been sent.
    for nth in 1..=180u64 {
        host.link_reliable(key, program(b"on time"), T + 10_000 + (nth * 1000).div_ceil(60));
    }
    assert_eq!(drain(&mut host).len(), 180);
    // One more than that in the same millisecond is more than any stall of ten seconds explains.
    host.link_reliable(key, program(b"one too many"), T + 13_000);
    assert_eq!(drain(&mut host), closed);
    assert_eq!(host.next_deadline_ms(), Some(T + 13_000 + 2_000), "tried again like any link that broke the rules");
    // What still arrives from the link that is closed does not count.
    host.link_reliable(key, program(b"late"), T + 13_001);
    assert_eq!(drain(&mut host), []);

    // The same by bytes: forty-eight of the longest are what ten seconds and the burst give.
    let (mut host, _) = host_with_a_visitor();
    assert_eq!(ALLOWED_BYTES, BURST_BYTES + 10 * 64 * 1024);
    assert_eq!(ALLOWED_BYTES, 48 * MAX_PROGRAM_PAYLOAD_LEN);
    for n in 0..48 {
        host.link_reliable(key, program(&payload(n, MAX_PROGRAM_PAYLOAD_LEN)), T + 10_000);
    }
    assert_eq!(drain(&mut host).len(), 48);
    host.link_reliable(key, program(&[0]), T + 10_000);
    assert_eq!(drain(&mut host), closed);

    // An empty payload costs a message and no bytes.
    let (mut host, _) = host_with_a_visitor();
    for _ in 0..ALLOWED {
        host.link_reliable(key, program(&[]), T);
    }
    assert_eq!(drain(&mut host).len(), ALLOWED);
    host.link_reliable(key, program(&[]), T);
    assert_eq!(drain(&mut host), closed);
}

#[test]
fn a_sender_that_keeps_its_rates_is_never_cut_off_however_its_messages_bunch_up_within_ten_seconds() {
    // Two real clients. The host hands over as much as its client takes, for two minutes, and
    // the link delivers what the client sends in bunches: it holds everything back for up to
    // ten seconds, again and again.
    let mut ends = Ends::linked_and_asking();
    admit(&mut ends.visitor, N0, &device(1), T);
    tell_of_visitor(&mut ends.host, N0, &device(2), T);
    drain(&mut ends.host);
    drain(&mut ends.visitor);
    let (host_key, visitor_key) = (device(1).key.public(), device(2).key.public());
    let mut dice = Dice(0x5eed);
    let mut held: Vec<PeerReliable> = Vec::new();
    let (mut handed, mut taken, mut arrived) = (0usize, 0usize, 0usize);
    let mut deliver_at = T;
    for now in T..T + 120_000 {
        // Small payloads mostly, so that the bucket of messages decides, and large ones now and
        // then, so that the bucket of bytes does.
        let len = 4 + if dice.one_in(9) { dice.roll(MAX_PROGRAM_PAYLOAD_LEN as u64 - 3) } else { dice.roll(60) };
        handed += 1;
        if ends.host.send_program(visitor_key, payload(taken, len), now) == ProgramSend::Queued {
            taken += 1;
        }
        ends.host.tick(now);
        for output in drain(&mut ends.host) {
            if let ClientOutput::SendReliable { message, .. } = output {
                held.push(message);
            }
        }
        if now >= deliver_at {
            for message in held.drain(..) {
                ends.visitor.link_reliable(host_key, message, now);
            }
            deliver_at = now + dice.roll(10_000) as u64;
        }
        for output in drain(&mut ends.visitor) {
            match output {
                ClientOutput::Event(ClientEvent::PeerProgram { payload: bytes, .. }) => {
                    assert_eq!(bytes[..4], (arrived as u32).to_le_bytes(), "in order, each once");
                    arrived += 1;
                }
                ClientOutput::CloseLink { .. } => panic!("the visitor closed the link at {}", now - T),
                _ => {}
            }
        }
    }
    assert!(ends.visitor.is_joined(host_key));
    // The host was handed far more than the rates carry, and what was taken came through.
    assert!(handed > 10 * taken && taken > 1_000, "handed {handed}, taken {taken}");
    assert!(arrived + held.len() + PROGRAM_QUEUE_MESSAGES >= taken && arrived > 1_000, "arrived {arrived}");
}

#[test]
fn a_program_counts_against_its_sender_whether_or_not_it_is_dropped() {
    // A joined peer that is not the other end of a visit: each of its programs is dropped, and
    // each is counted. The one beyond what a receiver allows closes the link.
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    for n in 0..ALLOWED {
        client.link_reliable(key, program(&payload(n, 8)), T + 1);
    }
    assert_eq!(drain(&mut client), []);
    assert!(client.is_joined(key));
    client.link_reliable(key, program(b"one too many"), T + 1);
    assert_eq!(drain(&mut client), [ClientOutput::CloseLink { peer: key }, peer_left(&peer)]);

    // The count fills again with time: a second later there is room for sixty.
    let (mut client, peer) = client_with_joined_peer(true);
    for n in 0..ALLOWED {
        client.link_reliable(key, program(&payload(n, 8)), T + 1);
    }
    for n in 0..60 {
        client.link_reliable(key, program(&payload(n, 8)), T + 1_001);
    }
    assert_eq!(drain(&mut client), []);
    client.link_reliable(key, program(b"one too many"), T + 1_001);
    assert_eq!(drain(&mut client), [ClientOutput::CloseLink { peer: key }, peer_left(&peer)]);

    // A new link does not start the count afresh: 2 099 ms after the last message there is
    // room for what that time filled, which is 125 messages, and not for 720.
    client.tick(T + 3_001);
    join(&mut client, &peer, T + 3_100);
    drain(&mut client);
    for n in 0..125 {
        client.link_reliable(key, program(&payload(n, 8)), T + 3_100);
    }
    assert_eq!(drain(&mut client), []);
    assert!(client.is_joined(key));
    client.link_reliable(key, program(b"one too many"), T + 3_100);
    assert_eq!(drain(&mut client), [ClientOutput::CloseLink { peer: key }, peer_left(&peer)]);
}

#[test]
fn a_payload_longer_than_a_program_may_carry_closes_the_link_it_came_on() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    let too_long = program(&vec![1; MAX_PROGRAM_PAYLOAD_LEN + 1]);
    // It decodes, so the limit is the client's to apply.
    assert_eq!(PeerReliable::decode(&too_long.encode()), Ok(too_long.clone()));
    host.link_reliable(key, too_long.clone(), T + 1);
    assert_eq!(drain(&mut host), [ClientOutput::CloseLink { peer: key }, peer_left(&visitor)]);

    // From a peer that is not the other end of a visit it is the same error.
    let (mut client, peer) = client_with_joined_peer(true);
    client.link_reliable(peer.key.public(), too_long, T + 1);
    assert_eq!(drain(&mut client), [ClientOutput::CloseLink { peer: peer.key.public() }, peer_left(&peer)]);
}

#[test]
fn a_program_from_a_peer_that_is_not_joined_is_ignored_and_not_counted() {
    let mut host = hosting_client();
    let visitor = device(2);
    let key = visitor.key.public();
    let open_link = ClientOutput::OpenLink { peer: key, initiator: is_initiator(&host.key(), &key) };
    let own_hello = ClientOutput::SendReliable { peer: key, message: hello(&device(1)) };

    // From a peer that is not introduced, though the node has told of it as a visitor.
    tell_of_visitor(&mut host, N0, &visitor, T);
    host.link_reliable(key, program(b"no link"), T);
    assert_eq!(drain(&mut host), [visitor_joined(&visitor)]);

    // From one whose link is opening, before its `Hello` and after it, more than any receiver
    // allows: none of it counts, because nothing proves yet who sends it.
    introduce(&mut host, N0, &visitor, false, false, T);
    for _ in 0..2 * ALLOWED {
        host.link_reliable(key, program(b"before hello"), T + 1);
    }
    host.link_reliable(key, hello(&visitor), T + 2);
    for _ in 0..2 * ALLOWED {
        host.link_reliable(key, program(b"before open"), T + 3);
    }
    host.link_reliable(key, program(&vec![0; MAX_PROGRAM_PAYLOAD_LEN + 1]), T + 3);
    assert_eq!(drain(&mut host), [open_link]);

    // The join brings none of them back, and the peer has its whole allowance.
    host.link_opened(key, T + 4);
    assert_eq!(drain(&mut host), [own_hello, peer_joined(&visitor)]);
    for n in 0..ALLOWED {
        host.link_reliable(key, program(&payload(n, 8)), T + 4);
    }
    assert_eq!(drain(&mut host).len(), ALLOWED);
    assert!(host.is_joined(key));
}

#[test]
fn a_peer_that_cannot_read_a_program_closes_the_link_and_what_waited_goes_with_it_each_time() {
    // The other end cannot decode the first `Program`, as a peer of a version without it could
    // not: its driver reports a protocol error and its client closes the link. A node does not
    // introduce such a peer, so this is what would happen if one did.
    let mut ends = Ends::linked_and_asking();
    let (host_key, visitor_key) = (device(1).key.public(), device(2).key.public());
    admit(&mut ends.visitor, N0, &device(1), T);
    tell_of_visitor(&mut ends.host, N0, &device(2), T);
    drain(&mut ends.host);
    drain(&mut ends.visitor);

    for attempt in 0..3u64 {
        let now = T + 100 + attempt * 3_000;
        for n in 0..BURST + 5 {
            assert_eq!(ends.host.send_program(visitor_key, payload(n, 8), now), ProgramSend::Queued);
        }
        assert_eq!(programs_sent(&drain(&mut ends.host)).len(), BURST);
        // The visitor cannot decode the first of them.
        ends.visitor.link_protocol_error(host_key, now + 10);
        assert_eq!(
            about_programs(&mut ends.visitor),
            [ClientOutput::CloseLink { peer: host_key }, peer_left(&device(1))]
        );
        // The host's transport reports the link closed: the rest of the queue is dropped.
        ends.host.link_closed(visitor_key, now + 20);
        assert_eq!(drain(&mut ends.host), [peer_left(&device(2))]);
        assert_eq!(ends.host.next_deadline_ms(), Some(now + 20 + 2_000));
        assert_eq!(ends.host.send_program(visitor_key, b"no link".to_vec(), now + 30), ProgramSend::NotLinked);
        // Both open the link again after the retry delay, and it goes the same way.
        ends.host.tick(now + 2_020);
        ends.visitor.tick(now + 2_020);
        join(&mut ends.host, &device(2), now + 2_100);
        join(&mut ends.visitor, &device(1), now + 2_100);
        assert_eq!(about_programs(&mut ends.host).last(), Some(&peer_joined(&device(2))));
        drain(&mut ends.visitor);
    }
}

// ---------------------------------------------------------------------------------------------
// Programs: the count is the peer's, over every link and visit
// ---------------------------------------------------------------------------------------------

#[test]
fn a_peer_that_is_cut_off_and_links_again_in_a_loop_gets_through_what_the_rates_give_and_one_allowance() {
    // The visitor sends as much as the host takes, is cut off, and is back on a new link as soon
    // as the host opens one, for a minute: by messages with small payloads, and by bytes with
    // the longest.
    for (len, most, least) in
        [(8, ALLOWED + 60 * 60, ALLOWED + 56 * 60), (MAX_PROGRAM_PAYLOAD_LEN, 48 + 4 * 60, 48 + 4 * 56)]
    {
        let (mut host, visitor) = host_with_a_visitor();
        let key = visitor.key.public();
        let (mut through, mut links, mut now) = (0, 1, T);
        while now < T + 60_000 {
            while host.is_joined(key) {
                host.link_reliable(key, program(&payload(through, len)), now);
                through += passed_up(&drain(&mut host));
            }
            // The host opens the link again when its retry time has come, and it is up at once.
            now = host.next_deadline_ms().expect("the link is tried again");
            host.tick(now);
            join(&mut host, &visitor, now);
            assert_eq!(about_programs(&mut host).last(), Some(&peer_joined(&visitor)));
            links += 1;
        }
        assert_eq!(links, 31, "a new link every two seconds");
        assert!((least..=most).contains(&through), "{through} payloads of {len} bytes got through on {links} links");
    }

    // A peer that makes the offer need not wait for the host: its offer opens the link at once.
    // It is back twenty times a second for a minute, and gets through no more for that.
    let (eager, _) = smaller_and_larger(&device(1).key.public());
    let mut host = host_with(&eager);
    let (me, key) = (host.key(), eager.key.public());
    let (mut through, mut links) = (0, 1);
    for now in (T..T + 60_000).step_by(50) {
        if !host.is_joined(key) {
            deliver_signal(&mut host, N0, &eager, signed(&eager, &me, now, b"offer"), now);
            assert!(drain(&mut host).contains(&ClientOutput::OpenLink { peer: key, initiator: false }));
            join(&mut host, &eager, now);
            assert!(host.is_joined(key));
            links += 1;
        }
        while host.is_joined(key) {
            host.link_reliable(key, program(&payload(through, 8)), now);
            through += passed_up(&drain(&mut host));
        }
    }
    assert_eq!(links, 1_200);
    assert!((ALLOWED + 58 * 60..=ALLOWED + 60 * 60).contains(&through), "{through} got through on {links} links");
}

#[test]
fn a_visit_that_starts_again_and_a_peer_that_is_forgotten_and_introduced_again_keep_their_count() {
    let closed =
        |visitor: &DeviceIdentity| [ClientOutput::CloseLink { peer: visitor.key.public() }, peer_left(visitor)];
    /// A host whose visitor has sent it all a receiver takes, at `T + 1`.
    fn host_with_a_spent_visitor() -> (Client, DeviceIdentity) {
        let (mut host, visitor) = host_with_a_visitor();
        for n in 0..ALLOWED {
            host.link_reliable(visitor.key.public(), program(&payload(n, 8)), T + 1);
        }
        assert_eq!(passed_up(&drain(&mut host)), ALLOWED);
        (host, visitor)
    }

    // The visit ends and starts again on the link that stood: nothing more may come for that.
    let (mut host, visitor) = host_with_a_spent_visitor();
    let key = visitor.key.public();
    tell_visitor_left(&mut host, N0, &visitor, T + 2);
    tell_of_visitor(&mut host, N0, &visitor, T + 3);
    assert_eq!(drain(&mut host), [visitor_left(&visitor), visitor_joined(&visitor)]);
    host.link_reliable(key, program(b"one too many"), T + 3);
    assert_eq!(drain(&mut host), closed(&visitor));

    // The node takes the peer away and the client forgets it, all but its count. A second
    // later the peer is introduced again and its link joined: there is room for the sixty
    // messages that second filled, and for no more.
    let (mut host, visitor) = host_with_a_spent_visitor();
    gone(&mut host, N0, &visitor, T + 10);
    assert_eq!(drain(&mut host), closed(&visitor));
    assert_eq!(host.peers(), []);
    assert_eq!(host.allowances.len(), 1);
    introduce(&mut host, N0, &visitor, false, false, T + 1_010);
    join(&mut host, &visitor, T + 1_010);
    assert!(host.allowances.is_empty(), "the count is with the peer again");
    drain(&mut host);
    for n in 0..60 {
        host.link_reliable(key, program(&payload(n, 8)), T + 1_010);
    }
    assert_eq!(passed_up(&drain(&mut host)), 60);
    host.link_reliable(key, program(b"one too many"), T + 1_010);
    assert_eq!(drain(&mut host), closed(&visitor));

    // The count is remembered for the twelve seconds it takes to fill, and dropped by the first
    // tick after them. A peer that comes back then is counted as a new one is, as it would have
    // been with the count kept.
    let (mut host, visitor) = host_with_a_spent_visitor();
    gone(&mut host, N0, &visitor, T + 10);
    host.tick(T + 12_000);
    assert_eq!(host.allowances.len(), 1, "one millisecond short of full");
    assert_eq!(host.next_deadline_ms(), None, "and no deadline is set for forgetting it");
    host.tick(T + 12_001);
    assert!(host.allowances.is_empty());
    introduce(&mut host, N0, &visitor, false, false, T + 12_001);
    join(&mut host, &visitor, T + 12_001);
    drain(&mut host);
    for n in 0..ALLOWED {
        host.link_reliable(key, program(&payload(n, 8)), T + 12_001);
    }
    assert_eq!(passed_up(&drain(&mut host)), ALLOWED);
    host.link_reliable(key, program(b"one too many"), T + 12_001);
    assert_eq!(drain(&mut host), closed(&visitor));

    // A client that leaves remembers the count as well, and goes on from it when it is back.
    let (mut host, visitor) = host_with_a_spent_visitor();
    host.leave(T + 10);
    drain(&mut host);
    assert_eq!(host.allowances.len(), 1);
    sign_in(&mut host, N0, T + 15);
    introduce(&mut host, N0, &visitor, false, false, T + 15);
    join(&mut host, &visitor, T + 15);
    drain(&mut host);
    host.link_reliable(key, program(b"one too many"), T + 15);
    assert_eq!(drain(&mut host), closed(&visitor));

    // A peer that has sent nothing and was sent nothing leaves nothing to remember.
    let (mut host, visitor) = host_with_a_visitor();
    gone(&mut host, N0, &visitor, T + 10);
    assert!(host.allowances.is_empty());
}

#[test]
fn what_the_client_may_send_a_peer_is_kept_over_links_and_over_being_forgotten_like_what_it_takes() {
    // The host sends its visitor all it has saved up, at `T + 500`.
    let spent = || {
        let (mut host, visitor) = host_with_a_visitor();
        for n in 0..BURST {
            assert_eq!(host.send_program(visitor.key.public(), payload(n, 8), T + 500), ProgramSend::Queued);
        }
        assert_eq!(programs_sent(&drain(&mut host)).len(), BURST);
        (host, visitor)
    };
    // What goes out at once of `BURST` more payloads handed over at `now`, which may be more than
    // the queue takes of them.
    let at_once = |host: &mut Client, visitor: &DeviceIdentity, now: u64| {
        for n in 0..BURST {
            host.send_program(visitor.key.public(), payload(n, 8), now);
        }
        programs_sent(&drain(host)).len()
    };

    // The peer makes the offer and the link is up again 100 ms after the burst: the client has
    // saved up six messages since, and sends six.
    let (eager, _) = smaller_and_larger(&device(1).key.public());
    let mut host = host_with(&eager);
    assert_eq!(at_once(&mut host, &eager, T + 500), BURST);
    host.link_closed(eager.key.public(), T + 510);
    let offer = signed(&eager, &host.key(), 1, b"offer");
    deliver_signal(&mut host, N0, &eager, offer, T + 600);
    join(&mut host, &eager, T + 600);
    drain(&mut host);
    assert_eq!(at_once(&mut host, &eager, T + 600), 6);

    // The peer is forgotten and introduced again within the same 100 ms: the same six.
    let (mut host, visitor) = spent();
    gone(&mut host, N0, &visitor, T + 510);
    assert_eq!(host.allowances.len(), 1);
    introduce(&mut host, N0, &visitor, false, false, T + 600);
    join(&mut host, &visitor, T + 600);
    drain(&mut host);
    assert_eq!(at_once(&mut host, &visitor, T + 600), 6);

    // What the client may send is full again two seconds after the burst, and its count is
    // forgotten with the first tick from then on.
    let (mut host, visitor) = spent();
    gone(&mut host, N0, &visitor, T + 510);
    host.tick(T + 2_499);
    assert_eq!(host.allowances.len(), 1);
    host.tick(T + 2_500);
    assert!(host.allowances.is_empty());
    introduce(&mut host, N0, &visitor, false, false, T + 2_500);
    join(&mut host, &visitor, T + 2_500);
    drain(&mut host);
    assert_eq!(at_once(&mut host, &visitor, T + 2_500), BURST);
}

/// Identity `n` of more than a `u8` counts.
fn numbered(n: u16) -> DeviceIdentity {
    let mut seed = [0x33; 32];
    seed[..2].copy_from_slice(&n.to_le_bytes());
    RootKey::from_seed(&seed).device(&seed, NEVER)
}

#[test]
fn the_counts_of_forgotten_peers_are_remembered_for_so_many_and_the_fullest_is_given_up_first() {
    // Three peers more than the client remembers, all joined. Peer `n` sends `n + 1` programs,
    // so each has a count of its own, and the lower its number the sooner it is full again.
    let more = PROGRAM_PEERS_REMEMBERED + 3;
    let peers: Vec<DeviceIdentity> = (0..more as u16).map(numbered).collect();
    let (mut client, _) = client_with_joined_peer(true);
    for (n, peer) in peers.iter().enumerate() {
        introduce(&mut client, N0, peer, true, true, T);
        join(&mut client, peer, T);
        for _ in 0..=n {
            client.link_reliable(peer.key.public(), program(b"counted"), T + 1);
        }
        assert!(client.is_joined(peer.key.public()));
    }
    drain(&mut client);
    assert!(client.allowances.is_empty(), "nothing is remembered of a peer that is introduced");

    // The node takes them all away, in an order that is not that of their counts.
    let mut order: Vec<usize> = (0..more).collect();
    let mut dice = Dice(0xb0b);
    for n in (1..more).rev() {
        order.swap(n, dice.roll(n as u64 + 1));
    }
    for n in order {
        gone(&mut client, N0, &peers[n], T + 2);
        assert!(client.allowances.len() <= PROGRAM_PEERS_REMEMBERED);
    }
    assert_eq!(client.peers().len(), 1, "only the peer it began with is left");
    // The three whose counts were nearest to full are the ones not remembered.
    let remembered: Vec<usize> =
        (0..more).filter(|n| client.allowances.contains_key(&peers[*n].key.public())).collect();
    assert_eq!(remembered, (3..more).collect::<Vec<usize>>());

    // Each of those three is counted afresh, which gives it back the one, two or three messages
    // it had sent. One that is remembered goes on from its count.
    let kept = &peers[more - 1];
    for peer in [&peers[0], kept] {
        introduce(&mut client, N0, peer, true, true, T + 3);
        join(&mut client, peer, T + 3);
    }
    drain(&mut client);
    for _ in 0..ALLOWED - more {
        client.link_reliable(kept.key.public(), program(b"counted"), T + 3);
    }
    assert!(client.is_joined(kept.key.public()));
    client.link_reliable(kept.key.public(), program(b"one too many"), T + 3);
    assert!(!client.is_joined(kept.key.public()));
    for _ in 0..ALLOWED {
        client.link_reliable(peers[0].key.public(), program(b"counted"), T + 3);
    }
    assert!(client.is_joined(peers[0].key.public()));

    // Time empties the list: twelve seconds after the last message every count would be full.
    client.tick(T + 12_003);
    assert!(client.allowances.is_empty());
}

impl Ends {
    /// A host and a visitor of its block, both made with `config`, linked and both told of the
    /// visit by the node, with no outputs pending.
    fn on_a_visit(config: ClientConfig) -> Self {
        let mut host = Client::new(config, device(1));
        host.set_world(World::plain(vec![challenge(N0).0]));
        sign_in(&mut host, N0, T);
        let mine = bounds_owned_by(N0, 0);
        host.claim(mine, 16, T);
        grant(&mut host, N0, mine);
        let mut visitor = Client::new(config, device(2));
        sign_in(&mut visitor, N0, T);
        visitor.set_pose(standing_by(mine, -2.0), T);
        list_blocks(&mut visitor, N0, vec![block(&device(1), mine)], vec![]);
        admit(&mut visitor, N0, &device(1), T);
        tell_of_visitor(&mut host, N0, &device(2), T);
        introduce(&mut host, N0, &device(2), true, true, T);
        introduce(&mut visitor, N0, &device(1), true, true, T);
        join(&mut host, &device(2), T);
        join(&mut visitor, &device(1), T);
        drain(&mut host);
        drain(&mut visitor);
        assert!(host.is_joined(device(2).key.public()) && host.is_visitor(device(2).key.public()));
        assert!(visitor.is_joined(device(1).key.public()) && visitor.is_visiting(device(1).key.public()));
        Self { host, visitor }
    }
}

#[test]
fn a_sender_that_keeps_its_rates_is_never_cut_off_however_often_its_link_closes_and_opens_again() {
    // Two real clients that open a closed link again within a millisecond. The host hands over
    // as much as its client takes for a minute, and the link holds everything back for up to
    // ten seconds at a time, as in the test of a stalled link above. On top of that the link
    // breaks every 150 ms for a while and is open again a millisecond later, and what was held
    // back is lost with it; and the node takes each from the other and gives it back in the
    // same millisecond, again and again, so that each client forgets the other and is
    // introduced to it anew.
    let config = ClientConfig { link_retry_ms: 1, ..ClientConfig::default() };
    let mut ends = Ends::on_a_visit(config);
    let (host_key, visitor_key) = (device(1).key.public(), device(2).key.public());
    let mut dice = Dice(0xf1a9);
    let mut held: Vec<PeerReliable> = Vec::new();
    let (mut taken, mut sent, mut arrived, mut last) = (0usize, 0usize, 0usize, None);
    let (mut broken, mut forgotten) = (0, 0);
    let mut deliver_at = T;
    for now in T..T + 60_000 {
        let since = now - T;
        if !ends.host.is_joined(visitor_key) {
            // The link broke a millisecond ago: the retry time has come, and it is open again.
            ends.host.tick(now);
            ends.visitor.tick(now);
            join(&mut ends.host, &device(2), now);
            join(&mut ends.visitor, &device(1), now);
            drain(&mut ends.host);
            drain(&mut ends.visitor);
        }
        let now_and_then = since.is_multiple_of(150);
        let breaks = now_and_then && ((5_000..6_500).contains(&since) || (30_000..31_500).contains(&since));
        let forgets = now_and_then && ((12_000..13_500).contains(&since) || (40_000..41_500).contains(&since));
        if breaks {
            ends.host.link_closed(visitor_key, now);
            ends.visitor.link_closed(host_key, now);
            assert_eq!(drain(&mut ends.visitor), [peer_left(&device(1))]);
            held.clear();
            broken += 1;
        } else if forgets {
            gone(&mut ends.host, N0, &device(2), now);
            gone(&mut ends.visitor, N0, &device(1), now);
            introduce(&mut ends.host, N0, &device(2), true, true, now);
            introduce(&mut ends.visitor, N0, &device(1), true, true, now);
            join(&mut ends.host, &device(2), now);
            join(&mut ends.visitor, &device(1), now);
            drain(&mut ends.host);
            drain(&mut ends.visitor);
            held.clear();
            forgotten += 1;
        }
        assert_eq!(ends.host.is_joined(visitor_key), ends.visitor.is_joined(host_key));
        assert!(ends.host.is_joined(visitor_key) || breaks, "at {since}");
        let len = 4 + if dice.one_in(9) { dice.roll(MAX_PROGRAM_PAYLOAD_LEN as u64 - 3) } else { dice.roll(60) };
        if ends.host.send_program(visitor_key, payload(taken, len), now) == ProgramSend::Queued {
            taken += 1;
        }
        ends.host.tick(now);
        for output in drain(&mut ends.host) {
            if let ClientOutput::SendReliable { message, .. } = output {
                sent += 1;
                held.push(message);
            }
        }
        if now >= deliver_at {
            for message in held.drain(..) {
                ends.visitor.link_reliable(host_key, message, now);
            }
            deliver_at = now + dice.roll(10_000) as u64;
        }
        for output in drain(&mut ends.visitor) {
            match output {
                ClientOutput::Event(ClientEvent::PeerProgram { payload: bytes, .. }) => {
                    let number = u32::from_le_bytes(bytes[..4].try_into().unwrap());
                    assert!(last.is_none_or(|last| number > last), "in order, each at most once");
                    last = Some(number);
                    arrived += 1;
                }
                ClientOutput::CloseLink { .. } => panic!("the visitor closed the link at {since}"),
                _ => {}
            }
        }
    }
    assert_eq!((broken, forgotten), (20, 20));
    // Whatever the links did, the host sent no more than the rates give for a minute and the
    // one burst it had saved up: no new link and no new introduction gave it another. What it
    // took beyond that waited when a link closed and was dropped with it.
    assert!(sent <= BURST + 60 * 60, "sent {sent}");
    assert!(taken > sent && sent > 1_000 && arrived > 500, "taken {taken}, sent {sent}, arrived {arrived}");
}

#[test]
fn a_sender_made_anew_starts_full_and_five_such_bursts_in_a_row_are_what_a_receivers_slack_takes() {
    // The visitor's client sends all it has saved up and is then made anew, as a page that is
    // loaded again is: it remembers no count, so it starts with a full one. The host has kept
    // its count for the visitor's key. Everything happens in the same millisecond, so that no
    // time fills anything.
    let config = ClientConfig::default();
    let mut ends = Ends::on_a_visit(config);
    let (host_key, visitor_key) = (device(1).key.public(), device(2).key.public());
    let burst = |ends: &mut Ends, now: u64| {
        for n in 0..BURST + 1 {
            assert_eq!(ends.visitor.send_program(host_key, payload(n, 8), now), ProgramSend::Queued);
        }
        Ends::carry(&mut ends.visitor, &mut ends.host, now).len()
    };
    // The node at the host's end: the visitor's session ended and a new one began.
    let made_anew = |ends: &mut Ends, now: u64| {
        ends.visitor = Ends::on_a_visit(config).visitor;
        tell_visitor_left(&mut ends.host, N0, &device(2), now);
        gone(&mut ends.host, N0, &device(2), now);
        introduce(&mut ends.host, N0, &device(2), true, true, now);
        join(&mut ends.host, &device(2), now);
        tell_of_visitor(&mut ends.host, N0, &device(2), now);
        drain(&mut ends.host);
    };

    // The first burst and five more: 720 messages, which is all a receiver's buckets hold. The
    // slack of 600 is five bursts of 120.
    assert_eq!((ALLOWED - BURST) / BURST, 5);
    assert_eq!(burst(&mut ends, T + 100), BURST);
    for _ in 0..5 {
        made_anew(&mut ends, T + 100);
        assert_eq!(burst(&mut ends, T + 100), BURST);
        assert!(ends.host.is_joined(visitor_key));
    }
    // A sixth is more than the slack: its first message closes the link.
    made_anew(&mut ends, T + 100);
    assert_eq!(burst(&mut ends, T + 100), 0);
    assert!(!ends.host.is_joined(visitor_key));

    // A client that was down for the two seconds a burst takes to fill uses nothing of the
    // slack, however often it is made anew: after twenty times the host still takes what ten
    // seconds of a stalled link deliver in one moment.
    let mut ends = Ends::on_a_visit(config);
    let mut now = T + 100;
    assert_eq!(burst(&mut ends, now), BURST);
    for _ in 0..20 {
        now += 2_000;
        made_anew(&mut ends, now);
        assert_eq!(burst(&mut ends, now), BURST);
    }
    for n in 0..ALLOWED - BURST {
        ends.host.link_reliable(visitor_key, program(&payload(n, 8)), now);
    }
    assert_eq!(passed_up(&drain(&mut ends.host)), ALLOWED - BURST);
    assert!(ends.host.is_joined(visitor_key));
}

// ---------------------------------------------------------------------------------------------
// Poses to the host of a block the avatar is at
// ---------------------------------------------------------------------------------------------

/// The interval each pose among `outputs` says it is sent at.
fn pose_intervals(outputs: &[ClientOutput]) -> Vec<u16> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::SendDatagram { message, .. } => Some(posed(message).interval_ms),
            _ => None,
        })
        .collect()
}

/// A client with this setting, standing at the origin, told of `host`'s block in `box_ahead`
/// and joined to `host` with both flags false: the link is there for a visit alone. The client
/// is not a visitor yet. No outputs are pending.
fn client_linked_to_a_host(host_pose_m: Option<(f32, f32)>, host: &DeviceIdentity) -> Client {
    let mut client = Client::new(ClientConfig { host_pose_m, ..ClientConfig::default() }, device(1));
    sign_in_with(&mut client, N0, QUIET, T);
    client.set_pose(standing_at(0.0), T);
    list_blocks(&mut client, N0, vec![block(host, box_ahead())], vec![]);
    introduce(&mut client, N0, host, false, false, T);
    join(&mut client, host, T);
    drain(&mut client);
    client
}

/// Moves the avatar to `x`, level with the middle of `box_ahead`, and returns the intervals of
/// the poses that sends at once.
fn step_to(client: &mut Client, x: f32, now: u64) -> Vec<u16> {
    client.set_pose(standing_at(x), now);
    pose_intervals(&drain(client))
}

#[test]
fn a_visitor_at_the_box_sends_its_host_poses_at_the_fastest_interval_whatever_the_flags_say() {
    assert_eq!(ClientConfig::default().host_pose_m, Some((1.0, 3.0)));
    let host = device(2);
    let mut client = client_linked_to_a_host(ClientConfig::default().host_pose_m, &host);
    // `box_ahead` begins at x = 20. Five metres from it the client is a visitor, and the host,
    // which no node flagged, gets the slow trickle.
    assert_eq!(step_to(&mut client, 15.0, T + 10), []);
    admit(&mut client, N0, &host, T + 20);
    assert_eq!(pose_intervals(&drain(&mut client)), []);
    assert_eq!(step_to(&mut client, 18.9, T + 100), [], "a little more than a metre from the box");

    // Within a metre of the box: the fastest interval, told with a pose at once.
    assert_eq!(step_to(&mut client, 19.0, T + 200), [125]);
    let times = pose_times_restless(&mut client, T + 201, T + 1_200);
    assert_eq!((times[0], gaps(&times)), (T + 200 + 125, vec![125; 7]));
    // Inside it, and above its footprint however high: the same, with nothing sent ahead of time.
    assert_eq!(step_to(&mut client, 25.0, T + 1_201), []);
    client.set_pose(Pose { position: [49.0, 50.0, 31.0], ..standing_at(25.0) }, T + 1_202);
    assert_eq!(pose_intervals(&drain(&mut client)), []);
    assert_eq!(gaps(&pose_times_restless(&mut client, T + 1_203, T + 2_200)), vec![125; 7]);

    // Out again: it stays fast to three metres from the box, and is slow beyond.
    assert_eq!(step_to(&mut client, 18.0, T + 2_201), []);
    assert_eq!(step_to(&mut client, 17.0, T + 2_202), []);
    assert_eq!(gaps(&pose_times_restless(&mut client, T + 2_203, T + 3_200)), vec![125; 7]);
    assert_eq!(step_to(&mut client, 16.9, T + 3_201), [1000], "the change is told with a pose at once");
    assert_eq!(pose_times(&mut client, T + 3_202, T + 3_299), []);
    // Coming back, three metres is not near enough: it must come within one again.
    assert_eq!(step_to(&mut client, 17.5, T + 3_300), []);
    assert_eq!(step_to(&mut client, 19.5, T + 3_400), [125]);

    // The host's own avatar may be anywhere, and its flags anything: at the box it is the
    // fastest. Here the node flags `send` and the host stands far off, which alone gives the
    // slowest.
    introduce(&mut client, N0, &host, true, true, T + 3_500);
    client.link_datagram(host.key.public(), datagram(0, 500.0), T + 3_510);
    assert_eq!(pose_intervals(&drain(&mut client)), []);
    assert_eq!(gaps(&pose_times_restless(&mut client, T + 3_511, T + 4_500)), vec![125; 7]);
    // Away from the box the flags and the distance decide again.
    assert_eq!(step_to(&mut client, 16.0, T + 4_501), [1000]);
}

#[test]
fn the_fast_poses_to_a_host_are_for_a_visit_and_end_with_it() {
    let host = device(2);
    let key = host.key.public();

    // Standing in the box of a block is not enough: the client must be a visitor of it.
    let mut client = client_linked_to_a_host(Some((1.0, 3.0)), &host);
    assert_eq!(step_to(&mut client, 25.0, T + 10), []);
    assert_eq!(status(&client, &host), Some(VisitStatus::Asking));
    turn_away(&mut client, N0, &host, VisitRefusal::Full, T + 20);
    assert_eq!(pose_intervals(&drain(&mut client)), []);
    assert_eq!(gaps(&pose_times(&mut client, T + 21, T + 4_100)), vec![1000; 3]);
    // The node admits it where it stands: fast from that moment.
    client.tick(T + 5_020);
    assert!(drain(&mut client).contains(&visit_sent(N0, &host)));
    admit(&mut client, N0, &host, T + 5_030);
    assert_eq!(pose_intervals(&drain(&mut client)), [125]);

    // The node ends the visit: slow from that moment, though the avatar has not moved.
    end_visit(&mut client, N0, &host, T + 5_100);
    assert_eq!(pose_intervals(&drain(&mut client)), [1000]);
    assert_eq!(step_to(&mut client, 25.5, T + 5_200), []);

    // The host moves its block away from under the avatar: the visit stands for now, and the
    // avatar is no longer at the box.
    let mut client = client_linked_to_a_host(Some((1.0, 3.0)), &host);
    assert_eq!(step_to(&mut client, 25.0, T + 10), []);
    admit(&mut client, N0, &host, T + 20);
    assert_eq!(pose_intervals(&drain(&mut client)), [125]);
    let moved = block(&host, ground([35, 2], [10, 10]));
    list_blocks_at(&mut client, N0, vec![moved], vec![], T + 30);
    assert_eq!(pose_intervals(&drain(&mut client)), [1000]);
    assert!(client.is_visiting(key));
    // And back under it.
    list_blocks_at(&mut client, N0, vec![block(&host, box_ahead())], vec![], T + 40);
    assert_eq!(pose_intervals(&drain(&mut client)), [125]);

    // The link to the host opens while the avatar is at the box: the first pose says so.
    let mut client = Client::new(ClientConfig::default(), device(1));
    sign_in_with(&mut client, N0, QUIET, T);
    client.set_pose(standing_at(25.0), T);
    list_blocks(&mut client, N0, vec![block(&host, box_ahead())], vec![]);
    admit(&mut client, N0, &host, T);
    introduce(&mut client, N0, &host, false, false, T + 250);
    join(&mut client, &host, T + 300);
    assert_eq!(pose_intervals(&drain(&mut client)), [125]);
    // The link is lost and opens again: the same.
    client.link_closed(key, T + 400);
    client.tick(T + 2_400);
    join(&mut client, &host, T + 2_500);
    assert_eq!(pose_intervals(&drain(&mut client)), [125]);

    // The world's list changes so that the node's word about the block no longer counts: the
    // visit is over, and the next tick tells the host the slow interval.
    client.set_world(World::plain(vec![NodeId(Bytes32([0xee; 32]))]));
    assert_eq!(pose_intervals(&drain(&mut client)), [], "there is no clock to send by");
    assert!(client.next_deadline_ms().is_some_and(|due| due <= T + 2_500));
    client.tick(T + 2_501);
    assert_eq!(pose_intervals(&drain(&mut client)), [1000]);

    // A host does not send its visitors poses any faster for it: the rule is the visitor's.
    let (mut host_client, visitor) = host_with_a_visitor();
    let mine = bounds_owned_by(N0, 0);
    host_client.set_pose(standing_by(mine, 5.0), T + 10);
    assert_eq!(pose_intervals(&drain(&mut host_client)), [1000]);
    host_client.link_datagram(visitor.key.public(), datagram(0, mine.min[0] as f32 + 5.0), T + 20);
    assert_eq!(pose_intervals(&drain(&mut host_client)), []);
}

#[test]
fn with_the_setting_off_a_visitor_at_the_box_keeps_the_rule_of_flags_and_distance_exactly() {
    // The same walk into a box and out of it, the same node and the same host, by a client
    // with the setting off and by one that is no visitor at all: nothing about the poses of
    // the first differs from the second.
    let host = device(2);
    let walk_through = |visiting: bool| {
        let mut client = client_linked_to_a_host(None, &host);
        let mut log = Vec::new();
        for step in 0..300u64 {
            let now = T + 10 + step * 50;
            let x = 10.0 + step as f32 * 0.05;
            client.set_pose(standing_at(x), now);
            client.tick(now + 25);
            // The node flags the host and its avatar is heard of half way through, so that
            // both branches of the old rule are walked through.
            if step == 150 {
                introduce(&mut client, N0, &host, true, true, now + 26);
                let pose = standing_at(30.0);
                let heard = PeerDatagram::Pose { sequence: 0, time_ms: T, interval_ms: 125, pose };
                client.link_datagram(host.key.public(), heard, now + 27);
            }
            for output in drain(&mut client) {
                match output {
                    ClientOutput::SendNode { message: ClientToNode::Visit { .. }, .. } if visiting => {
                        admit(&mut client, N0, &host, now + 30);
                    }
                    ClientOutput::SendDatagram { .. } => log.push((now, output)),
                    _ => {}
                }
            }
        }
        assert_eq!(client.is_visiting(host.key.public()), visiting);
        log
    };
    let (as_visitor, as_passer_by) = (walk_through(true), walk_through(false));
    assert!(as_visitor.len() > 50, "{} poses", as_visitor.len());
    assert_eq!(as_visitor, as_passer_by);

    // With it on, the same walk sends the host more poses while the avatar is at the box.
    let mut client = client_linked_to_a_host(Some((1.0, 3.0)), &host);
    assert_eq!(step_to(&mut client, 15.0, T + 10), []);
    admit(&mut client, N0, &host, T + 20);
    drain(&mut client);
    assert_eq!(step_to(&mut client, 25.0, T + 30), [125]);
    // And with it off, the visitor in the box sends none ahead of the slow interval.
    let mut client = client_linked_to_a_host(None, &host);
    assert_eq!(step_to(&mut client, 15.0, T + 10), []);
    admit(&mut client, N0, &host, T + 20);
    drain(&mut client);
    assert_eq!(step_to(&mut client, 25.0, T + 30), []);
    assert_eq!(gaps(&pose_times(&mut client, T + 31, T + 4_100)), vec![1000; 3]);
}

#[test]
fn the_distances_of_the_setting_are_its_own_and_the_second_is_never_less_than_the_first() {
    let host = device(2);
    // Four metres to come in and six to stay in.
    let mut client = client_linked_to_a_host(Some((4.0, 6.0)), &host);
    assert_eq!(step_to(&mut client, 15.0, T + 10), []);
    admit(&mut client, N0, &host, T + 20);
    assert_eq!(pose_intervals(&drain(&mut client)), []);
    assert_eq!(step_to(&mut client, 16.0, T + 30), [125]);
    assert_eq!(step_to(&mut client, 14.0, T + 40), []);
    assert_eq!(step_to(&mut client, 13.9, T + 50), [1000]);

    // A second distance below the first counts as the first: in at two metres, out beyond two.
    let mut client = client_linked_to_a_host(Some((2.0, 0.5)), &host);
    assert_eq!(step_to(&mut client, 15.0, T + 10), []);
    admit(&mut client, N0, &host, T + 20);
    drain(&mut client);
    assert_eq!(step_to(&mut client, 18.0, T + 30), [125]);
    assert_eq!(step_to(&mut client, 17.9, T + 40), [1000]);
    assert_eq!(step_to(&mut client, 18.0, T + 50), [125]);
}

// ---------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------

/// Each pose among `outputs`: whom it goes to, its number, its interval and its section.
fn poses_out(outputs: &[ClientOutput]) -> Vec<(PeerKey, u16, u16, Option<Vec<u8>>)> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::SendDatagram { peer, message } => {
                let Posed { sequence, interval_ms, program, .. } = posed(message);
                Some((*peer, sequence, interval_ms, program))
            }
            _ => None,
        })
        .collect()
}

/// [`datagram`] with a section behind it.
fn datagram_with(sequence: u16, x: f32, program: &[u8]) -> PeerDatagram {
    PeerDatagram::PoseWith { sequence, time_ms: T, interval_ms: 125, pose: pose_at(x), program: program.to_vec() }
}

/// What the client says of the poses and sections among `outputs`, in order: where the pose is,
/// or the bytes.
fn heard(outputs: &[ClientOutput]) -> Vec<Result<f32, Vec<u8>>> {
    outputs
        .iter()
        .filter_map(|output| match output {
            ClientOutput::Event(ClientEvent::PeerPose { pose, .. }) => Some(Ok(pose.position[0])),
            ClientOutput::Event(ClientEvent::PeerSection { bytes, .. }) => Some(Err(bytes.clone())),
            _ => None,
        })
        .collect()
}

#[test]
fn a_section_goes_behind_every_pose_to_the_peers_it_names_and_to_no_other() {
    let peers = [device(2), device(3), device(4)];
    let keys = peers.each_ref().map(|peer| peer.key.public());
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    for peer in &peers[..2] {
        introduce(&mut client, N0, peer, true, false, T);
        join(&mut client, peer, T);
    }
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);

    // It names one who is joined, one who is not yet, and a stranger. It sends nothing itself.
    let section = Some(b"a section".to_vec());
    assert!(client.set_section(b"a section".to_vec(), &[keys[0], keys[2], device(9).key.public()], false, T + 100));
    assert_eq!(drain(&mut client), []);
    client.tick(T + 1_000);
    let mut sent = poses_out(&drain(&mut client));
    sent.sort_by_key(|(peer, ..)| keys.iter().position(|key| key == peer));
    assert_eq!(sent, [(keys[0], 1, 1000, section.clone()), (keys[1], 1, 1000, None)]);

    // The first pose to the third carries it as soon as that one is joined.
    introduce(&mut client, N0, &peers[2], true, false, T + 1_100);
    join(&mut client, &peers[2], T + 1_100);
    assert_eq!(poses_out(&drain(&mut client)), [(keys[2], 0, 1000, section)]);

    // The next call replaces the bytes and the names. The same bytes go out until then.
    assert!(client.set_section(b"another".to_vec(), &[keys[1]], false, T + 1_200));
    for (now, second) in [(T + 2_100, 2), (T + 3_100, 3)] {
        client.tick(now);
        let mut sent = poses_out(&drain(&mut client));
        sent.sort_by_key(|(peer, ..)| keys.iter().position(|key| key == peer));
        let another = Some(b"another".to_vec());
        assert_eq!(
            sent,
            [(keys[0], second, 1000, None), (keys[1], second, 1000, another), (keys[2], second - 1, 1000, None)]
        );
    }
}

#[test]
fn no_bytes_nobody_to_send_to_and_too_many_bytes_each_leave_plain_poses() {
    let (mut client, peer) = client_with_joined_peer(false);
    let key = peer.key.public();
    client.set_pose(pose_at(0.0), T);
    drain(&mut client);
    let next = |client: &mut Client, nth: u64| {
        client.tick(T + nth * 1_000);
        poses_out(&drain(client)).pop().expect("a pose each second").3.map(|bytes| bytes.len())
    };
    assert!(client.set_section(vec![7; MAX_SECTION_LEN], &[key], false, T + 1));
    assert_eq!(next(&mut client, 1), Some(888), "the longest there is");
    assert!(client.set_section(vec![], &[key], false, T + 1_001));
    assert_eq!(next(&mut client, 2), None);
    assert!(client.set_section(vec![7], &[], false, T + 2_001));
    assert_eq!(next(&mut client, 3), None);
    // One that is too long is refused, and takes the one before it away: what it would have
    // replaced is out of date.
    assert!(client.set_section(vec![7], &[key], false, T + 3_001));
    assert_eq!(next(&mut client, 4), Some(1));
    assert!(!client.set_section(vec![7; MAX_SECTION_LEN + 1], &[key], false, T + 4_001));
    assert_eq!(next(&mut client, 5), None);
    // With no pose there is nothing for a section to go behind.
    let (mut client, peer) = client_with_joined_peer(false);
    assert!(client.set_section(vec![7], &[peer.key.public()], false, T + 1));
    client.tick(T + 5_000);
    assert_eq!(drain(&mut client), []);
}

#[test]
fn a_section_comes_out_after_its_pose_and_one_sequence_counts_poses_with_and_without() {
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    client.link_datagram(key, datagram_with(10, 1.0, b"ten"), T);
    let pose = ClientEvent::PeerPose { peer: key, pose: pose_at(1.0), time_ms: T, interval_ms: 125 };
    let section = ClientEvent::PeerSection { peer: key, bytes: b"ten".to_vec() };
    assert_eq!(drain(&mut client), [event(pose), event(section)]);
    assert_eq!(client.peers()[0].pose, Some(pose_at(1.0)));

    // Each in turn: newer ones replace either kind, stale and repeated ones are dropped with
    // what they carry.
    let mut steps = vec![
        (datagram(9, 2.0), vec![]),
        (datagram(10, 2.0), vec![]),
        (datagram_with(10, 2.0, b"again"), vec![]),
        (datagram(11, 3.0), vec![Ok(3.0)]),
        (datagram_with(11, 4.0, b"stale"), vec![]),
        (datagram_with(13, 5.0, b"new"), vec![Ok(5.0), Err(b"new".to_vec())]),
        (datagram(12, 6.0), vec![]),
        (datagram(14, 7.0), vec![Ok(7.0)]),
    ];
    steps.push((datagram_with(15, 8.0, b"last"), vec![Ok(8.0), Err(b"last".to_vec())]));
    for (message, expected) in steps {
        client.link_datagram(key, message.clone(), T + 1);
        assert_eq!(heard(&drain(&mut client)), expected, "{message:?}");
    }

    // The sender numbers them so: the section comes and goes and the count goes on.
    let (mut client, peer) = client_with_joined_peer(false);
    client.set_pose(pose_at(0.0), T);
    for nth in 1..=5u64 {
        let bytes = if nth % 2 == 1 { vec![1] } else { vec![] };
        client.set_section(bytes, &[peer.key.public()], false, T + nth * 1_000 - 1);
        client.tick(T + nth * 1_000);
    }
    let sent: Vec<(u16, bool)> =
        poses_out(&drain(&mut client)).into_iter().map(|(_, n, _, section)| (n, section.is_some())).collect();
    assert_eq!(sent, [(0, false), (1, true), (2, false), (3, true), (4, false), (5, true)]);

    // From a peer that is not joined neither is passed on.
    let mut stranger = self::client(1);
    sign_in(&mut stranger, N0, T);
    introduce(&mut stranger, N0, &peer, true, true, T);
    drain(&mut stranger);
    stranger.link_datagram(peer.key.public(), datagram_with(0, 1.0, b"early"), T);
    assert_eq!(drain(&mut stranger), []);
}

#[test]
fn a_section_holds_off_the_quiet_and_interrupts_one_that_has_begun_for_whom_it_names_alone() {
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    let peers = [device(2), device(3)];
    let keys = peers.each_ref().map(|peer| peer.key.public());
    for peer in &peers {
        introduce(&mut client, N0, peer, true, true, T);
        join(&mut client, peer, T);
        client.link_datagram(peer.key.public(), datagram(0, 1.0), T);
    }
    // The avatar stands where it is all the while. When each is sent a pose, and with a section or not.
    let stand = |client: &mut Client, from: u64, to: u64| {
        let mut sent = [vec![], vec![]];
        for at in (from..=to).step_by(STEP as usize) {
            client.set_pose(pose_at(0.0), T + at);
            client.tick(T + at);
            for (peer, _, interval, section) in poses_out(&drain(client)) {
                assert_eq!(interval, 125);
                sent[keys.iter().position(|key| *key == peer).unwrap()].push((at, section.is_some()));
            }
        }
        sent
    };
    let every = |from: u64, to: u64, gap: usize, with: bool| (from..=to).step_by(gap).map(move |at| (at, with));
    let quiet: Vec<_> = every(0, 500, 125, false).chain([(1_500, false)]).collect();
    assert_eq!(stand(&mut client, 0, 2_000), [quiet.clone(), quiet]);

    // For the first there is a section: at once its pose comes at the interval again, and goes on so.
    client.set_section(vec![1], &[keys[0]], false, T + 2_000);
    assert_eq!(poses_out(&drain(&mut client)).len(), 1);
    let [first, second] = stand(&mut client, 2_025, 5_000);
    assert_eq!(first, every(2_125, 5_000, 125, true).collect::<Vec<_>>());
    assert_eq!(second, every(2_500, 5_000, 1_000, false).collect::<Vec<_>>());

    // It ends, and one that stood still all the while is in the quiet again.
    client.set_section(vec![], &[], false, T + 5_000);
    let [first, _] = stand(&mut client, 5_025, 8_500);
    assert_eq!(first, every(6_000, 8_500, 1_000, false).collect::<Vec<_>>());

    // Nor does it begin while there is one: the half second passes, and more.
    client.set_section(vec![1], &[keys[0]], false, T + 8_500);
    client.set_pose(pose_at(0.5), T + 8_500);
    drain(&mut client);
    client.set_pose(pose_at(0.0), T + 8_525);
    let [first, _] = stand(&mut client, 8_550, 12_000);
    assert!(
        first.len() == 28 && gaps(&first.iter().map(|(at, _)| *at).collect::<Vec<_>>()).iter().all(|gap| *gap == 125),
        "{first:?}"
    );
}

#[test]
fn a_section_that_rests_lets_the_quiet_begin_and_news_in_it_end_the_quiet_at_once() {
    let mut client = client(1);
    sign_in_with(&mut client, N0, QUIET, T);
    let peers = [device(2), device(3)];
    let keys = peers.each_ref().map(|peer| peer.key.public());
    for peer in &peers {
        introduce(&mut client, N0, peer, true, true, T);
        join(&mut client, peer, T);
        client.link_datagram(peer.key.public(), datagram(0, 1.0), T);
    }
    // The avatar stands where it is, and the section is handed over anew in every step, as a page does
    // whose clock is in it. When each is sent a pose with what the section says then.
    let stand = |client: &mut Client, says: u8, to: &[PeerKey], news: bool, from: u64, until: u64| {
        let mut sent = [vec![], vec![]];
        for at in (from..=until).step_by(STEP as usize) {
            client.set_section(vec![says], to, !(news && at == from), T + at);
            client.set_pose(pose_at(0.0), T + at);
            client.tick(T + at);
            for (peer, _, interval, section) in poses_out(&drain(client)) {
                assert_eq!(interval, 125);
                let with = section.is_some_and(|bytes| bytes == [says]);
                sent[keys.iter().position(|key| *key == peer).unwrap()].push((at, with));
            }
        }
        sent
    };
    let sent = |times: &[u64], with: bool| times.iter().map(|at| (*at, with)).collect::<Vec<_>>();
    // It rests one step after it was new, and half a second later the one it is for hears of it, and of
    // the avatar, as seldom as the other does of the avatar alone.
    let [first, second] = stand(&mut client, 1, &keys[..1], true, 0, 3_700);
    assert_eq!(first, sent(&[0, 125, 250, 375, 500, 625, 1_625, 2_625, 3_625], true));
    assert_eq!(second, sent(&[0, 125, 250, 375, 500, 1_500, 2_500, 3_500], false));
    // It says something else: one interval after the last pose, which is at once, for half a second, and to
    // nobody but whom it is for.
    let [first, second] = stand(&mut client, 2, &keys[..1], true, 3_725, 5_600);
    assert_eq!(first, sent(&[3_750, 3_875, 4_000, 4_125, 5_125], true));
    assert_eq!(second, sent(&[4_500, 5_500], false));
    // Somebody it was not for is told it as news, though it rests.
    let [first, second] = stand(&mut client, 2, &keys, false, 5_625, 7_400);
    assert_eq!(first, sent(&[6_125, 7_125], true));
    assert_eq!(second, sent(&[5_625, 5_750, 5_875, 6_000, 7_000], true));
}

/// What [`PeerDatagram::PoseWith`] allows a host: its visitors get poses at the fastest interval
/// for as long as there is a section for them.
#[test]
fn a_host_sends_a_visitor_poses_at_the_fastest_interval_only_while_it_has_a_section_for_it() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    host.set_pose(pose_at(0.0), T + 100);
    assert_eq!(pose_intervals(&drain(&mut host)), [1000], "no section, no flag, no position");

    // The change of interval is told with a pose at once, which carries the section.
    host.set_section(vec![1], &[key], false, T + 300);
    assert_eq!(poses_out(&drain(&mut host)), [(key, 1, 125, Some(vec![1]))]);
    let times = pose_times(&mut host, T + 301, T + 1_300);
    assert_eq!((times[0], gaps(&times)), (T + 425, vec![125; 7]));
    // New bytes are no reason to send: they wait for the next pose.
    host.set_section(vec![2], &[key], false, T + 1_310);
    assert_eq!(drain(&mut host), []);
    assert_eq!(host.next_deadline_ms(), Some(T + 1_425));
    host.tick(T + 1_425);
    assert_eq!(poses_out(&drain(&mut host)), [(key, 10, 125, Some(vec![2]))]);

    // The section ends: the slow interval again, told with one pose without it.
    host.set_section(vec![], &[], false, T + 1_600);
    assert_eq!(poses_out(&drain(&mut host)), [(key, 11, 1000, None)]);
    assert_eq!(gaps(&pose_times(&mut host, T + 1_601, T + 4_700)), [1000; 2]);

    // The visitor leaves while there is a section for it: the pose that is due tells it the
    // slow interval, and those after it keep to that. The section still goes to whom it names.
    host.set_section(vec![3], &[key], false, T + 5_000);
    assert_eq!(pose_intervals(&drain(&mut host)), [125]);
    tell_visitor_left(&mut host, N0, &visitor, T + 5_010);
    host.tick(T + 5_125);
    assert_eq!(poses_out(&drain(&mut host)), [(key, 16, 1000, Some(vec![3]))]);
    assert_eq!(pose_times(&mut host, T + 5_126, T + 7_200), [T + 6_125, T + 7_125]);
    // It comes back: fast again from there, though nothing else happens at the host.
    tell_of_visitor(&mut host, N0, &visitor, T + 7_210);
    assert_eq!(poses_out(&drain(&mut host)), []);
    assert_eq!(host.next_deadline_ms(), Some(T + 7_250));
    tell_visitor_left(&mut host, N0, &visitor, T + 7_220);
    tell_of_visitor(&mut host, N0, &visitor, T + 7_300);
    assert_eq!(pose_intervals(&drain(&mut host)), [125]);

    // A peer that is no visitor of the block is sent the section at the interval of its flags
    // and its distance, and so is the host of a block this client visits from afar.
    let (mut client, peer) = client_with_joined_peer(true);
    client.set_pose(pose_at(0.0), T);
    client.set_section(vec![4], &[peer.key.public()], false, T + 10);
    assert_eq!(pose_intervals(&drain(&mut client)), [1000]);
    let quarter = distance_in_tier(250);
    client.link_datagram(peer.key.public(), datagram(0, quarter), T + 20);
    assert_eq!(poses_out(&drain(&mut client)), [(peer.key.public(), 1, 250, Some(vec![4]))]);
    let (mut client, host) = visitor_with_its_host();
    client.set_section(vec![5], &[host.key.public()], false, T + 10);
    assert_eq!(gaps(&pose_times(&mut client, T + 11, T + 4_100)), [1000; 3]);
}

#[test]
fn a_section_that_comes_and_goes_all_the_time_never_sends_more_than_one_that_stays() {
    let (mut host, visitor) = host_with_a_visitor();
    let key = visitor.key.public();
    host.set_pose(pose_at(0.0), T);
    drain(&mut host);
    let mut times = Vec::new();
    for now in T + 500..=T + 10_500 {
        // A program that has something to say in every other tick of thirty a second.
        if now % 33 == 0 {
            let bytes = if now % 66 == 0 { vec![1] } else { vec![] };
            host.set_section(bytes, &[key], false, now);
        }
        host.tick(now);
        times.extend(poses_out(&drain(&mut host)).iter().map(|_| now));
    }
    assert!(gaps(&times).iter().all(|gap| *gap >= 125), "{:?}", gaps(&times));
    assert!(times.len() > 40, "{} poses", times.len());

    // Nor does a visitor that visits and leaves a hundred times a second get more out of it.
    let (mut host, visitor) = host_with_a_visitor();
    host.set_pose(pose_at(0.0), T);
    host.set_section(vec![1], &[visitor.key.public()], false, T);
    drain(&mut host);
    let mut times = Vec::new();
    for now in T + 500..=T + 10_500 {
        match now % 20 {
            0 => tell_visitor_left(&mut host, N0, &visitor, now),
            10 => tell_of_visitor(&mut host, N0, &visitor, now),
            _ => {}
        }
        host.tick(now);
        times.extend(poses_out(&drain(&mut host)).iter().map(|_| now));
    }
    assert!(gaps(&times).iter().all(|gap| *gap >= 125), "{:?}", gaps(&times));
    assert!(times.len() > 40, "{} poses", times.len());

    // The caller is woken for the pose that waits: 50 ms after a pose went out a section comes.
    let (mut host, visitor) = host_with_a_visitor();
    host.set_pose(pose_at(0.0), T);
    drain(&mut host);
    host.set_section(vec![1], &[visitor.key.public()], false, T + 50);
    assert_eq!(drain(&mut host), []);
    assert_eq!(host.next_deadline_ms(), Some(T + 125));
    host.tick(T + 125);
    assert_eq!(poses_out(&drain(&mut host)), [(visitor.key.public(), 1, 125, Some(vec![1]))]);
}

#[test]
fn a_flood_of_datagrams_is_dropped_without_a_word_and_the_link_stays() {
    let rate = u64::from(DATAGRAMS_PER_S);
    let burst = (rate * u64::from(DATAGRAM_BURST_MS) / 1000) as usize;
    assert_eq!((rate, burst), (16, 32));
    let (mut client, peer) = client_with_joined_peer(true);
    let key = peer.key.public();
    let mut sequence = 0u16;
    // How many of `count` new ones that arrive at `now` are passed on.
    let mut flood = |client: &mut Client, key: PeerKey, count: usize, now: u64| {
        for _ in 0..count {
            client.link_datagram(key, datagram_with(sequence, 1.0, &[7; MAX_SECTION_LEN]), now);
            sequence = sequence.wrapping_add(1);
        }
        let heard = heard(&drain(client));
        assert_eq!(heard.iter().filter(|one| one.is_ok()).count() * 2, heard.len(), "each with its section");
        heard.len() / 2
    };

    // Two seconds' worth at once, then sixteen a second however many come.
    assert_eq!(flood(&mut client, key, 1_000, T + 10), burst);
    assert_eq!(flood(&mut client, key, 1_000, T + 10 + 62), 0);
    assert_eq!(flood(&mut client, key, 1_000, T + 10 + 63), 1);
    let through: usize = (1..=1_000).map(|step| flood(&mut client, key, 5, T + 73 + step * 10)).sum();
    assert_eq!(through, 160, "ten seconds");
    assert!(client.is_joined(key), "the link stays");
    assert_eq!(drain(&mut client), []);

    // One that is stale counts as well: it was sent.
    let quiet = T + 20_000;
    for _ in 0..burst {
        client.link_datagram(key, datagram(0, 2.0), quiet);
    }
    assert_eq!(flood(&mut client, key, 10, quiet), 0);
    // And so does one whose place is no number.
    let quiet = quiet + 20_000;
    for nth in 0..burst as u16 {
        client.link_datagram(key, datagram(40_000 + nth, f32::NAN), quiet);
    }
    assert_eq!(flood(&mut client, key, 10, quiet), 0);
    // A clock that went back gives nothing, and the count goes on from there.
    assert_eq!(flood(&mut client, key, 10, quiet - 5_000), 0);
    assert_eq!(flood(&mut client, key, 10, quiet - 4_500), 8);

    // The count is the peer's over every link to it: back on a new link half a second after it
    // used all of it, it finds what that time filled. What it sends before it is joined is
    // ignored and not counted.
    let (eager, _) = smaller_and_larger(&device(1).key.public());
    let mut host = host_with(&eager);
    let key = eager.key.public();
    assert_eq!(flood(&mut host, key, 100, T + 10), burst);
    host.link_closed(key, T + 20);
    let offer = signed(&eager, &host.key(), 1, b"offer");
    deliver_signal(&mut host, N0, &eager, offer, T + 510);
    host.link_opened(key, T + 510);
    assert_eq!(flood(&mut host, key, 100, T + 510), 0);
    host.link_reliable(key, hello(&eager), T + 510);
    assert!(host.is_joined(key));
    assert_eq!(flood(&mut host, key, 100, T + 510), 8);

    // An honest peer sends eight a second. A link that holds them back for three seconds and
    // then delivers them in one moment, again and again, loses none.
    let (mut client, peer) = client_with_joined_peer(true);
    for nth in 1..=10 {
        assert_eq!(flood(&mut client, peer.key.public(), 24, T + nth * 3_000), 24);
    }
}

#[test]
fn a_full_block_costs_its_host_eight_poses_a_second_for_each_visitor_and_one_when_nothing_moves() {
    let mut host = host_client();
    let mine = bounds_owned_by(N0, 0);
    host.claim(mine, 32, T);
    grant(&mut host, N0, mine);
    let visitors: Vec<DeviceIdentity> = (10..42).map(device).collect();
    let keys: Vec<PeerKey> = visitors.iter().map(|visitor| visitor.key.public()).collect();
    for visitor in &visitors {
        tell_of_visitor(&mut host, N0, visitor, T);
        introduce(&mut host, N0, visitor, false, false, T);
        join(&mut host, visitor, T);
    }
    host.set_pose(pose_at(0.0), T);
    // How many datagrams go out over ten seconds and how many bytes they are, with the section
    // handed over in every tick of twenty a second.
    let mut ten_seconds = |from: u64, section: &[u8]| {
        host.set_section(section.to_vec(), &keys, false, from - 1_000);
        host.tick(from - 500);
        drain(&mut host);
        let (mut count, mut bytes) = (0, 0);
        for now in from..from + 10_000 {
            if now % 50 == 0 {
                host.set_section(section.to_vec(), &keys, false, now);
            }
            host.tick(now);
            for output in drain(&mut host) {
                let ClientOutput::SendDatagram { message, .. } = output else { continue };
                count += 1;
                bytes += message.encode().len();
            }
        }
        (count, bytes)
    };
    // The head of a section and the places of 32 things.
    let moving = vec![0xff; 17 + 32 * 11];
    let (fast, with) = ten_seconds(T + 10_000, &moving);
    let (slow, without) = ten_seconds(T + 30_000, &[]);
    assert_eq!((fast, slow), (32 * 80, 32 * 10));
    // A section costs its own length and the two bytes that say it, and nothing else.
    let pose = without / slow;
    assert!((with / fast).abs_diff(pose + 2 + moving.len()) <= 1, "{with} and {without} bytes");
}

#[test]
fn a_clock_that_is_set_back_does_not_silence_poses_until_it_has_caught_up() {
    let (mut host, visitor) = host_with_a_visitor();
    host.set_pose(pose_at(0.0), T);
    host.set_section(vec![1], &[visitor.key.public()], false, T);
    assert_eq!(pose_times(&mut host, T, T + 1_000).len(), 9);
    // An hour back: one goes with the next tick, and then they keep the interval again.
    let back = T - 3_600_000;
    let times = pose_times(&mut host, back, back + 1_000);
    assert_eq!((times[0], gaps(&times)), (back, vec![125; 8]));
    // It goes back while the pose that tells of a change of interval waits: the same.
    host.set_section(vec![], &[], false, back + 1_010);
    assert_eq!(drain(&mut host), []);
    let back = back - 5_000;
    assert_eq!(pose_times(&mut host, back, back + 2_500), [back, back + 1_000, back + 2_000]);
}

/// A source of numbers for the tests below that gives the same ones each run (xorshift).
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

/// One client's poses to another over a link that loses, doubles, reorders and holds back
/// datagrams, with a section that comes, goes and names others, a visitor that leaves and comes
/// back, and the numbers of the poses wrapping on the way.
#[test]
fn over_a_bad_link_every_newer_pose_is_heard_with_the_section_it_was_sent_with_and_no_other() {
    let stranger = device(9).key.public();
    let mut counts = [0usize; 3];
    for seed in 1..=20u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let (mut host, visitor) = host_with_a_visitor();
        let key = visitor.key.public();
        let Link::Joined(joined) = &mut host.peers.get_mut(&key).unwrap().link else { panic!("joined") };
        joined.next_sequence = 65_450;
        // Each end knows the other by the same key, which no datagram names.
        let (mut guest, _) = visitor_with_its_host();
        // The section the host was handed last, if it names the visitor.
        let mut section: Option<Vec<u8>> = None;
        // What is on its way: when it arrives, which pose it is, and the message.
        let mut way: Vec<(u64, usize, PeerDatagram)> = Vec::new();
        // What was sent: when, and the section with it.
        let mut sent: Vec<(u64, Option<Vec<u8>>)> = Vec::new();
        let (mut newest, mut held_until, mut now) = (None, T, T);
        for step in 0..4_000u32 {
            now += dice.roll(40) as u64;
            match dice.roll(40) {
                0..4 => {
                    let bytes = vec![step as u8; [0, 4, MAX_SECTION_LEN][dice.roll(3)]];
                    // Nobody, one of the two, or both.
                    let to = &[key, stranger, key][dice.roll(2)..][..dice.roll(3)];
                    assert!(host.set_section(bytes.clone(), to, false, now));
                    section = (!bytes.is_empty() && to.contains(&key)).then_some(bytes);
                }
                4 => tell_visitor_left(&mut host, N0, &visitor, now),
                5 => tell_of_visitor(&mut host, N0, &visitor, now),
                6 if dice.one_in(10) => held_until = now + 3_000,
                // Where the avatar is says which step it was.
                7..20 => host.set_pose(pose_at(step as f32), now),
                _ => host.tick(now),
            }
            for output in drain(&mut host) {
                let ClientOutput::SendDatagram { message, .. } = output else { continue };
                let with = posed(&message).program;
                assert_eq!(with, section, "seed {seed}, step {step}");
                assert!(sent.last().is_none_or(|(at, _)| now - at >= 125), "seed {seed}, step {step}");
                let copies = if dice.one_in(8) { 0 } else { 1 + usize::from(dice.one_in(10)) };
                for _ in 0..copies {
                    way.push((held_until.max(now) + dice.roll(400) as u64, sent.len(), message.clone()));
                }
                sent.push((now, with));
            }

            way.sort_by_key(|(at, ..)| *at);
            let arrived = way.partition_point(|(at, ..)| *at <= now);
            for (_, nth, message) in way.drain(..arrived) {
                let x = posed(&message).pose.position[0];
                guest.link_datagram(key, message, now);
                let mut expected = Vec::new();
                if newest.is_none_or(|newest| nth > newest) {
                    newest = Some(nth);
                    expected.push(Ok(x));
                    expected.extend(sent[nth].1.clone().map(Err));
                }
                assert_eq!(heard(&drain(&mut guest)), expected, "seed {seed}, step {step}, pose {nth}");
                counts[expected.len()] += 1;
            }
        }
        assert!(newest > Some(150), "past the wrap: {} sent", sent.len());
        assert!(host.is_joined(key) && guest.is_joined(key));
    }
    assert!(counts.iter().all(|count| *count > 1_000), "dropped, plain and with a section: {counts:?}");
}

/// What the events say stands now, as a second state machine beside the client would add them
/// up: who is joined, who is a visitor of the client's block, and whose block the client is a
/// visitor of.
#[derive(Default)]
struct Told {
    joined: BTreeSet<PeerKey>,
    visitors: BTreeSet<PeerKey>,
    visiting: BTreeSet<PeerKey>,
    /// The hosts a visit to which was reported started or refused, and not over since.
    reported: BTreeSet<PeerKey>,
    /// How many changes and scenes were told of, how many programs were passed up and how many
    /// were sent, so that the test can show it saw some.
    counts: [usize; 6],
    /// The number in the last program sent to each peer.
    sent: BTreeMap<PeerKey, u32>,
}

impl Told {
    /// Takes in the outputs of one step of the test, and checks what the docs of the events
    /// promise: each end follows its beginning, nothing begins twice, a scene and a pose come
    /// from a joined peer only, a program comes from and goes to a joined peer at the other end
    /// of a visit only, programs go out in the order they were handed over, and one step
    /// changes one thing at most once.
    fn take(&mut self, outputs: &[ClientOutput]) {
        let mut changed = Vec::new();
        for output in outputs {
            let event = match output {
                ClientOutput::Event(event) => event,
                ClientOutput::SendReliable { peer, message: PeerReliable::Program { payload } } => {
                    assert!(self.shares_visit(peer), "a program sent to a peer that is not the other end of a visit");
                    let number = u32::from_le_bytes(payload[..4].try_into().unwrap());
                    let before = self.sent.insert(*peer, number);
                    assert!(before.is_none_or(|before| before < number), "program {number} sent after {before:?}");
                    self.counts[5] += 1;
                    continue;
                }
                _ => continue,
            };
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
                ClientEvent::PeerProgram { peer, .. } => {
                    assert!(self.shares_visit(peer), "a program from a peer that is not the other end of a visit");
                    self.counts[4] += 1;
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

    /// Whether the events so far say that `peer` is joined and the other end of a visit: the
    /// two things a second state machine must know to tell whom a program may be sent to.
    fn shares_visit(&self, peer: &PeerKey) -> bool {
        self.joined.contains(peer) && (self.visitors.contains(peer) || self.visiting.contains(peer))
    }
}

#[test]
fn whatever_happens_the_events_add_up_to_what_the_point_queries_say() {
    let others: Vec<DeviceIdentity> = (2..7).map(device).collect();
    let keys: Vec<PeerKey> = others.iter().map(|other| other.key.public()).collect();
    // A row of small boxes along x, one for each of the others to host, all within reach of an
    // avatar somewhere between them.
    let boxes: Vec<BlockBounds> = (0..5).map(|n| ground([4 + 6 * n, 4], [2, 2])).collect();
    let mine = [bounds_owned_by(N0, 0), bounds_owned_by(N1, 0)];
    let worlds = [world(), vec![], vec![challenge(N0).0]];
    let mut counts = [0usize; 6];

    for seed in 1..=20u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut client = client(1);
        let mut told = Told::default();
        // What the client asked of each node and the node has not answered, oldest first.
        let mut visits_asked: BTreeMap<NodeSlot, VecDeque<PeerKey>> = BTreeMap::new();
        let mut claims_asked: BTreeMap<NodeSlot, VecDeque<BlockBounds>> = BTreeMap::new();
        // How many programs were handed to the client. Each carries its number.
        let mut handed = 0;
        let mut now = T;

        for step in 0..4_000 {
            now += dice.roll(1_500) as u64;
            let slot = [N0, N1][dice.roll(2)];
            let nth = dice.roll(others.len() as u64);
            let (other, key) = (&others[nth], keys[nth]);
            // The peer a program comes from or is for: one at the other end of a visit if the
            // events say there is one, most times, since such a peer is rare, and else any.
            let partner = keys.iter().copied().find(|key| told.shares_visit(key)).filter(|_| !dice.one_in(4));
            let program_key = partner.unwrap_or(key);
            match dice.roll(31) {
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
                14 | 15 => list_blocks_at(&mut client, slot, vec![block(other, boxes[nth])], vec![], now),
                16 if dice.one_in(2) => list_blocks_at(&mut client, slot, vec![], vec![key], now),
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
                25 if dice.one_in(8) => client.set_world(World::plain(worlds[dice.roll(3)].clone())),
                25 => assert_eq!(client.send_scene(key, manifest(step as u8), now), told.joined.contains(&key)),
                // Now and then a program is longer than any may be, which closes a joined link.
                26 if dice.one_in(30) => {
                    client.link_reliable(program_key, program(&[0; MAX_PROGRAM_PAYLOAD_LEN + 1]), now);
                }
                26 | 27 => client.link_reliable(program_key, program(&payload(step, dice.roll(200))), now),
                // One program, or more at once than a link carries at once. The client takes
                // them for exactly the peers the events say are joined and at the other end of
                // a visit.
                28 | 29 => {
                    let many = if dice.one_in(3) { 1 + dice.roll(150) } else { 1 };
                    for _ in 0..many {
                        let taken = client.send_program(program_key, payload(handed, 4 + dice.roll(1_000)), now);
                        let linked = told.shares_visit(&program_key);
                        assert_eq!(taken != ProgramSend::NotLinked, linked, "seed {seed}, step {step}");
                        assert_ne!(taken, ProgramSend::TooLong);
                        handed += 1;
                    }
                }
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
    // scenes and programs were passed up, and programs were sent.
    let [links, visitors, visits, scenes, programs, sent] = counts;
    assert!(links >= 100 && visitors >= 100 && visits >= 100 && scenes >= 100, "{counts:?}");
    assert!(programs >= 50 && sent >= 1_000, "{counts:?}");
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
    client.node_disconnected(N0, T);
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

        // Keep the world moving: the avatar walks for the first half and stands still for the
        // second, and the flaky link opens and breaks again.
        if counts[4] % 2 == 0 && now < T + 30_000 {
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
    // The near peer alone takes eight poses a second while the avatar walks, and one after that.
    assert!((30 * 13 + 30 * 3..30 * 16 + 30 * 6).contains(&posed), "{posed} poses");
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

mod areas;
mod crowd;
mod files;
mod friends;
mod hosting;
mod lists;
mod packed;
mod relay;
mod rooms;
mod routes;
mod schedules;
mod tiles;
mod versions;
mod words;
mod world;
