//! Tests that drive the node directly with hand-built messages.

use std::collections::{BTreeMap, BTreeSet};

use mv_identity::{DeviceIdentity, RootKey};
use mv_proto::{BLOCK_MARGIN_M, CELL_SIZE_M, DISTRICT_SIZE_M, District};
use mv_proto::{DOMAIN_SIGNAL, DistrictNodes, MAX_NODE_MESSAGE_LEN, Message, district_nodes, signal_message};

use super::*;
mod areas;
mod avatars;
mod lists;
mod skyline;

/// A plausible wall-clock time to start from.
const T0: u64 = 1_800_000_000_000;

fn node_id() -> NodeId {
    NodeId(Bytes32([9; 32]))
}

/// Interest settings the tests spell out, so they do not move with the crate's defaults.
fn interest_config() -> InterestConfig {
    InterestConfig {
        cell_size: 32.0,
        enter_distance: 50.0,
        leave_distance: 60.0,
        max_selected: 8,
        switch_margin: 1.0,
        max_observers: 32,
        max_links: usize::MAX,
    }
}

/// A node that has no sign of life to send for as long as a test runs, so that its deadlines and outputs
/// are those of what is tested. Signs of life have tests of their own, in `versions`.
fn config() -> NodeConfig {
    NodeConfig { interest: interest_config(), alive_interval_ms: u32::MAX, ..NodeConfig::new(node_id()) }
}

fn node() -> Node {
    Node::new(config(), [7; 32])
}

/// Device `n` of person `n`, with a certificate that never expires.
fn device(n: u8) -> DeviceIdentity {
    RootKey::from_seed(&[n; 32]).device(&[n ^ 0x80; 32], u64::MAX)
}

fn key(device: &DeviceIdentity) -> PeerKey {
    device.key.public()
}

fn drain(node: &mut Node) -> Vec<NodeOutput> {
    std::iter::from_fn(|| node.poll_output()).collect()
}

fn send(conn: u64, message: NodeToClient) -> NodeOutput {
    NodeOutput::Send { conn: ConnId(conn), message }
}

fn close(conn: u64) -> NodeOutput {
    NodeOutput::Close { conn: ConnId(conn) }
}

fn bye(conn: u64, reason: ByeReason) -> NodeOutput {
    send(conn, NodeToClient::Bye(reason))
}

fn reject(conn: u64, reason: RejectReason) -> NodeOutput {
    send(conn, NodeToClient::Reject(reason))
}

/// A `Peers` message as it should reach `conn`.
fn peers(conn: u64, updates: Vec<PeerUpdate>, gone: Vec<PeerKey>) -> NodeOutput {
    send(conn, NodeToClient::Peers { updates, gone })
}

fn update(of: &DeviceIdentity, receive: bool, send: bool) -> PeerUpdate {
    PeerUpdate { peer: key(of), identity: of.id(), receive, send }
}

/// Opens a connection and returns the nonce it was challenged with.
fn connect(node: &mut Node, conn: u64, now: u64) -> Bytes32 {
    node.connected(ConnId(conn), now);
    match drain(node).as_slice() {
        [NodeOutput::Send { conn: to, message: NodeToClient::Challenge { node: id, nonce } }] => {
            assert_eq!((*to, *id), (ConnId(conn), node_id()));
            *nonce
        }
        other => panic!("expected one challenge, got {other:?}"),
    }
}

/// The `Auth` a well-behaved device sends for this challenge.
fn auth(device: &DeviceIdentity, node: NodeId, nonce: Bytes32) -> ClientToNode {
    auth_at(NODE_VERSION, device, node, nonce)
}

/// The same from a device that offers `version`.
fn auth_at(version: u16, device: &DeviceIdentity, node: NodeId, nonce: Bytes32) -> ClientToNode {
    ClientToNode::Auth {
        version,
        cert: device.cert.clone(),
        signature: device.key.sign(DOMAIN_NODE_AUTH, &auth_message(&node, &nonce)),
    }
}

/// What a node with the default setup says of avatar files to every session, right after `Welcome`.
fn told_of_avatars(conn: u64) -> NodeOutput {
    send(conn, NodeToClient::Avatars(mv_proto::NodeAvatars { holds: true, address: None }))
}

/// What the node says to a session of this version that signs in on `conn`: that it is welcome, and from version 5 on
/// how the node holds avatar files.
fn welcome_at(version: u16, conn: u64) -> Vec<NodeOutput> {
    let avatars = (version >= mv_proto::AVATARS_VERSION).then(|| told_of_avatars(conn));
    [send(conn, NodeToClient::Welcome(config().session))].into_iter().chain(avatars).collect()
}

fn welcome(conn: u64) -> Vec<NodeOutput> {
    welcome_at(NODE_VERSION, conn)
}

/// Connects and signs in, and checks the node says that it is welcome and nothing else.
fn sign_in(node: &mut Node, device: &DeviceIdentity, conn: u64, now: u64) {
    let nonce = connect(node, conn, now);
    node.received(ConnId(conn), auth(device, node_id(), nonce), now);
    assert_eq!(drain(node), welcome(conn));
}

fn announce(node: &mut Node, conn: u64, position: Vec3, now: u64) {
    node.received(ConnId(conn), ClientToNode::Announce { position, velocity: [0.0; 3] }, now);
}

/// A properly signed signal from one device to another.
fn signal(from: &DeviceIdentity, to: &DeviceIdentity, counter: u64, payload: Vec<u8>) -> Signal {
    let signature = from.key.sign(DOMAIN_SIGNAL, &signal_message(&key(from), &key(to), counter, &payload));
    Signal { counter, payload, signature }
}

fn send_signal(node: &mut Node, conn: u64, to: &DeviceIdentity, signal: &Signal, now: u64) {
    node.received(ConnId(conn), ClientToNode::Signal { to: key(to), signal: signal.clone() }, now);
}

/// Outputs in a fixed order whatever the keys are: by connection, keeping each connection's own
/// order.
fn by_conn(mut outputs: Vec<NodeOutput>) -> Vec<NodeOutput> {
    outputs.sort_by_key(|output| match output {
        NodeOutput::Send { conn, .. } | NodeOutput::Close { conn } => *conn,
    });
    outputs
}

/// Signs `a` in on connection 1 and `b` on connection 2, five metres apart, and runs the flush
/// that introduces them. Returns the time of that flush.
fn introduce(node: &mut Node, a: &DeviceIdentity, b: &DeviceIdentity) -> u64 {
    sign_in(node, a, 1, T0);
    sign_in(node, b, 2, T0);
    announce(node, 1, [0.0, 0.0, 0.0], T0);
    announce(node, 2, [5.0, 0.0, 0.0], T0);
    node.tick(T0 + 250);
    assert_eq!(
        by_conn(drain(node)),
        [peers(1, vec![update(b, true, true)], vec![]), peers(2, vec![update(a, true, true)], vec![])]
    );
    T0 + 250
}

// ---------------------------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------------------------

#[test]
fn a_new_connection_is_challenged_with_the_nodes_name_and_a_nonce_of_its_own() {
    let mut node = node();
    let first = connect(&mut node, 1, T0);
    let second = connect(&mut node, 2, T0);
    assert_ne!(first, second);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 2, sessions: 0, placed: 0, blocks: 0, visits: 0, ..NodeStats::default() }
    );
}

#[test]
fn a_valid_auth_is_answered_with_welcome_and_the_session_rules() {
    let mut node = node();
    let alice = device(1);
    let nonce = connect(&mut node, 1, T0);
    node.received(ConnId(1), auth(&alice, node_id(), nonce), T0 + 20);
    assert_eq!(
        drain(&mut node),
        [
            send(
                1,
                NodeToClient::Welcome(SessionParams {
                    announce_min_interval_ms: 500,
                    announce_max_interval_ms: 2_000,
                    session_ttl_ms: 10_000,
                })
            ),
            told_of_avatars(1),
        ]
    );
    assert_eq!(
        node.stats(),
        NodeStats { connections: 1, sessions: 1, placed: 0, blocks: 0, visits: 0, ..NodeStats::default() }
    );
}

#[test]
fn an_unsupported_version_is_rejected_before_anything_else_is_checked() {
    let mut node = node();
    let alice = device(1);
    for (conn, version) in [(1, NODE_VERSION_OLDEST - 1), (2, NODE_VERSION + 1)] {
        let nonce = connect(&mut node, conn, T0);
        let ClientToNode::Auth { mut cert, signature, .. } = auth(&alice, node_id(), nonce) else { unreachable!() };
        cert.not_after_ms = 0;
        node.received(ConnId(conn), ClientToNode::Auth { version, cert, signature }, T0);
        assert_eq!(drain(&mut node), [reject(conn, RejectReason::UnsupportedVersion), close(conn)], "{version}");
    }
    assert_eq!(node.stats(), NodeStats::default());
}

#[test]
fn an_expired_forged_or_malformed_certificate_is_rejected() {
    let alice = device(1);
    let expired = RootKey::from_seed(&[1; 32]).device(&[2; 32], T0 - 1);
    let mut extended = RootKey::from_seed(&[1; 32]).device(&[2; 32], T0 - 1);
    extended.cert.not_after_ms = u64::MAX;
    let mut other_root = device(1);
    other_root.cert.root = RootKey::from_seed(&[3; 32]).public().clone();
    let mut malformed = device(1);
    malformed.cert.signature.ml_dsa.pop();

    for (conn, bad) in [expired, extended, other_root, malformed].iter().enumerate() {
        let mut node = node();
        let conn = conn as u64;
        let nonce = connect(&mut node, conn, T0);
        node.received(ConnId(conn), auth(bad, node_id(), nonce), T0);
        assert_eq!(drain(&mut node), [reject(conn, RejectReason::BadCertificate), close(conn)], "certificate {conn}");
        assert_eq!(node.stats(), NodeStats::default());
    }

    // A bad certificate is reported even when the signature is bad too: the certificate is
    // checked first.
    let mut node = node();
    let nonce = connect(&mut node, 1, T0);
    let ClientToNode::Auth { mut cert, .. } = auth(&alice, node_id(), nonce) else { unreachable!() };
    cert.not_after_ms -= 1;
    let signature = alice.key.sign(DOMAIN_NODE_AUTH, b"something else");
    node.received(ConnId(1), ClientToNode::Auth { version: NODE_VERSION, cert, signature }, T0);
    assert_eq!(drain(&mut node), [reject(1, RejectReason::BadCertificate), close(1)]);
}

#[test]
fn a_signature_that_is_not_the_devices_over_this_nodes_challenge_is_rejected() {
    let alice = device(1);
    let mallory = device(2);
    let with_signature = |signature| ClientToNode::Auth { version: NODE_VERSION, cert: alice.cert.clone(), signature };

    let mut node = node();
    let nonce = connect(&mut node, 1, T0);
    let other_nonce = connect(&mut node, 2, T0);
    let attempts = [
        // Signed for another connection's challenge: a replayed `Auth`.
        auth(&alice, node_id(), other_nonce),
        // Signed for another node.
        auth(&alice, NodeId(Bytes32([8; 32])), nonce),
        // Signed by a device the certificate does not name.
        with_signature(mallory.key.sign(DOMAIN_NODE_AUTH, &auth_message(&node_id(), &nonce))),
        // Signed for another purpose.
        with_signature(alice.key.sign(DOMAIN_SIGNAL, &auth_message(&node_id(), &nonce))),
    ];
    for (index, attempt) in attempts.into_iter().enumerate() {
        let conn = 10 + index as u64;
        // Every attempt gets its own connection, but they all answer connection 1's challenge.
        let mut node = Node::new(config(), [7; 32]);
        assert_eq!(connect(&mut node, 1, T0), nonce);
        let _ = connect(&mut node, conn, T0);
        node.received(ConnId(1), attempt, T0);
        assert_eq!(drain(&mut node), [reject(1, RejectReason::BadSignature), close(1)], "attempt {index}");
        assert_eq!(
            node.stats(),
            NodeStats { connections: 1, sessions: 0, placed: 0, blocks: 0, visits: 0, ..NodeStats::default() }
        );
    }
}

#[test]
fn a_full_node_rejects_new_devices_but_lets_a_signed_in_device_reconnect() {
    let mut node = Node::new(NodeConfig { max_sessions: 1, ..config() }, [7; 32]);
    let (alice, bob) = (device(1), device(2));
    sign_in(&mut node, &alice, 1, T0);

    let nonce = connect(&mut node, 2, T0);
    node.received(ConnId(2), auth(&bob, node_id(), nonce), T0);
    assert_eq!(drain(&mut node), [reject(2, RejectReason::Full), close(2)]);

    let nonce = connect(&mut node, 3, T0);
    node.received(ConnId(3), auth(&alice, node_id(), nonce), T0);
    assert_eq!(
        drain(&mut node),
        [bye(1, ByeReason::Replaced), close(1), send(3, NodeToClient::Welcome(config().session)), told_of_avatars(3)]
    );
    assert_eq!(
        node.stats(),
        NodeStats { connections: 1, sessions: 1, placed: 0, blocks: 0, visits: 0, ..NodeStats::default() }
    );
}

#[test]
fn several_devices_of_one_person_are_signed_in_side_by_side_and_introduced() {
    let mut node = node();
    let root = RootKey::from_seed(&[1; 32]);
    let (desktop, headset) = (root.device(&[2; 32], u64::MAX), root.device(&[3; 32], u64::MAX));
    assert_eq!(desktop.id(), headset.id());
    introduce(&mut node, &desktop, &headset);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 2, sessions: 2, placed: 2, blocks: 0, visits: 0, ..NodeStats::default() }
    );
}

#[test]
fn a_connection_that_does_not_sign_in_is_closed_at_the_auth_timeout() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let nonce = connect(&mut node, 1, T0);
    sign_in(&mut node, &bob, 2, T0);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000));

    announce(&mut node, 2, [0.0; 3], T0 + 9_000);
    node.tick(T0 + 9_999);
    assert_eq!(drain(&mut node), []);
    node.tick(T0 + 10_000);
    // Only the silent connection is closed, and without a word: it never signed in.
    assert_eq!(drain(&mut node), [close(1)]);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 1, sessions: 1, placed: 1, blocks: 0, visits: 0, ..NodeStats::default() }
    );

    // An `Auth` that was already on the wire arrives too late and is ignored.
    node.received(ConnId(1), auth(&alice, node_id(), nonce), T0 + 10_001);
    node.disconnected(ConnId(1), T0 + 10_002);
    assert_eq!(drain(&mut node), []);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 1, sessions: 1, placed: 1, blocks: 0, visits: 0, ..NodeStats::default() }
    );
}

// ---------------------------------------------------------------------------------------------
// Protocol errors
// ---------------------------------------------------------------------------------------------

#[test]
fn anything_but_auth_before_welcome_closes_the_connection_without_a_word() {
    let (alice, bob) = (device(1), device(2));
    let early = [
        ClientToNode::Announce { position: [0.0; 3], velocity: [0.0; 3] },
        ClientToNode::Signal { to: key(&bob), signal: signal(&alice, &bob, 1, b"offer".to_vec()) },
        ClientToNode::Bye,
    ];
    for message in early {
        let mut node = node();
        let nonce = connect(&mut node, 1, T0);
        node.received(ConnId(1), message, T0);
        assert_eq!(drain(&mut node), [close(1)]);
        assert_eq!(node.stats(), NodeStats::default());
        assert_eq!(node.next_deadline_ms(), None);

        // The connection is gone for good: signing in on it no longer works.
        node.received(ConnId(1), auth(&alice, node_id(), nonce), T0);
        assert_eq!(drain(&mut node), []);
    }
}

#[test]
fn a_second_auth_ends_the_session_with_bye_protocol_error() {
    let mut node = node();
    let alice = device(1);
    let nonce = connect(&mut node, 1, T0);
    node.received(ConnId(1), auth(&alice, node_id(), nonce), T0);
    node.received(ConnId(1), auth(&alice, node_id(), nonce), T0);
    assert_eq!(
        drain(&mut node),
        [
            send(1, NodeToClient::Welcome(config().session)),
            told_of_avatars(1),
            bye(1, ByeReason::ProtocolError),
            close(1)
        ]
    );
    assert_eq!(node.stats(), NodeStats::default());
}

#[test]
fn undecodable_input_closes_the_connection_with_bye_only_if_it_was_signed_in() {
    let mut node = node();
    sign_in(&mut node, &device(1), 1, T0);
    connect(&mut node, 2, T0);

    node.protocol_error(ConnId(1), T0);
    assert_eq!(drain(&mut node), [bye(1, ByeReason::ProtocolError), close(1)]);
    node.protocol_error(ConnId(2), T0);
    assert_eq!(drain(&mut node), [close(2)]);
    node.protocol_error(ConnId(3), T0);
    assert_eq!(drain(&mut node), []);
    assert_eq!(node.stats(), NodeStats::default());
}

#[test]
fn a_position_that_is_not_a_finite_number_ends_the_session_with_bye_protocol_error() {
    for bad in [[f32::NAN, 0.0, 0.0], [0.0, f32::INFINITY, 0.0], [0.0, 0.0, f32::NEG_INFINITY]] {
        let mut node = node();
        let (alice, bob) = (device(1), device(2));
        let flushed = introduce(&mut node, &alice, &bob);

        announce(&mut node, 1, bad, flushed + 500);
        assert_eq!(drain(&mut node), [bye(1, ByeReason::ProtocolError), close(1)]);
        assert_eq!(
            node.stats(),
            NodeStats { connections: 1, sessions: 1, placed: 1, blocks: 0, visits: 0, ..NodeStats::default() }
        );

        node.tick(flushed + 750);
        assert_eq!(drain(&mut node), [peers(2, vec![], vec![key(&alice)])]);
    }
}

// ---------------------------------------------------------------------------------------------
// Sessions ending
// ---------------------------------------------------------------------------------------------

#[test]
fn a_device_that_signs_in_again_replaces_its_old_session_and_must_announce_again() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);

    let now = flushed + 1_000;
    let nonce = connect(&mut node, 3, now);
    node.received(ConnId(3), auth(&alice, node_id(), nonce), now);
    assert_eq!(
        drain(&mut node),
        [bye(1, ByeReason::Replaced), close(1), send(3, NodeToClient::Welcome(config().session)), told_of_avatars(3)]
    );
    assert_eq!(
        node.stats(),
        NodeStats { connections: 2, sessions: 2, placed: 1, blocks: 0, visits: 0, ..NodeStats::default() }
    );

    // The old connection has nothing more to say, and its closing does not hurt the new session.
    announce(&mut node, 1, [1.0, 0.0, 0.0], now);
    node.disconnected(ConnId(1), now);
    assert_eq!(drain(&mut node), []);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 2, sessions: 2, placed: 1, blocks: 0, visits: 0, ..NodeStats::default() }
    );

    // Bob hears that the old Alice is gone, and nothing of the new one until she announces.
    node.tick(now + 250);
    assert_eq!(drain(&mut node), [peers(2, vec![], vec![key(&alice)])]);

    announce(&mut node, 3, [1.0, 0.0, 0.0], now + 300);
    node.tick(now + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [peers(2, vec![update(&alice, true, true)], vec![]), peers(3, vec![update(&bob, true, true)], vec![])]
    );
}

#[test]
fn a_peer_that_leaves_and_is_back_before_the_flush_is_gone_and_then_introduced_afresh() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);

    // Alice's device restarts: it signs in again and announces from where it stood, all within
    // one flush interval. Bob must still close his link to the old session and open a new one.
    let now = flushed + 1_000;
    let nonce = connect(&mut node, 3, now);
    node.received(ConnId(3), auth(&alice, node_id(), nonce), now);
    announce(&mut node, 3, [0.0, 0.0, 0.0], now + 10);
    drain(&mut node);

    node.tick(now + 250);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            peers(2, vec![], vec![key(&alice)]),
            peers(2, vec![update(&alice, true, true)], vec![]),
            peers(3, vec![update(&bob, true, true)], vec![]),
        ]
    );
}

#[test]
fn a_session_without_announces_expires_and_the_survivors_hear_gone() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    introduce(&mut node, &alice, &bob);

    // Bob keeps announcing without moving; Alice falls silent after her announce at T0.
    for step in 1..=4 {
        announce(&mut node, 2, [5.0, 0.0, 0.0], T0 + step * 2_000);
        node.tick(T0 + step * 2_000);
        assert_eq!(drain(&mut node), []);
    }
    node.tick(T0 + 9_999);
    assert_eq!(drain(&mut node), []);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000));
    node.tick(T0 + 10_000);
    assert_eq!(drain(&mut node), [bye(1, ByeReason::Expired), close(1)]);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 1, sessions: 1, placed: 1, blocks: 0, visits: 0, ..NodeStats::default() }
    );

    // Bob learns at the next flush, not before.
    node.tick(T0 + 10_249);
    assert_eq!(drain(&mut node), []);
    node.tick(T0 + 10_250);
    assert_eq!(drain(&mut node), [peers(2, vec![], vec![key(&alice)])]);
}

#[test]
fn a_session_that_never_announces_expires_one_ttl_after_welcome() {
    let mut node = node();
    sign_in(&mut node, &device(1), 1, T0);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000));
    node.tick(T0 + 9_999);
    assert_eq!(drain(&mut node), []);
    node.tick(T0 + 10_000);
    assert_eq!(drain(&mut node), [bye(1, ByeReason::Expired), close(1)]);
    // It was never placed, so nobody needs telling and no flush is scheduled.
    assert_eq!(node.next_deadline_ms(), None);
    assert_eq!(node.stats(), NodeStats::default());
}

#[test]
fn a_peer_that_says_bye_is_dropped_at_once_and_the_survivors_hear_gone() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);

    node.received(ConnId(1), ClientToNode::Bye, flushed + 100);
    assert_eq!(drain(&mut node), [close(1)]);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 1, sessions: 1, placed: 1, blocks: 0, visits: 0, ..NodeStats::default() }
    );
    node.tick(flushed + 350);
    assert_eq!(drain(&mut node), [peers(2, vec![], vec![key(&alice)])]);
}

#[test]
fn a_peer_whose_connection_drops_is_forgotten_and_the_survivors_hear_gone() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);

    node.disconnected(ConnId(1), flushed + 100);
    node.disconnected(ConnId(1), flushed + 101);
    assert_eq!(drain(&mut node), []);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 1, sessions: 1, placed: 1, blocks: 0, visits: 0, ..NodeStats::default() }
    );
    node.tick(flushed + 350);
    assert_eq!(drain(&mut node), [peers(2, vec![], vec![key(&alice)])]);
}

// ---------------------------------------------------------------------------------------------
// Introductions
// ---------------------------------------------------------------------------------------------

#[test]
fn two_peers_near_each_other_are_introduced_at_the_flush_and_not_before() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    sign_in(&mut node, &alice, 1, T0);
    sign_in(&mut node, &bob, 2, T0);

    announce(&mut node, 1, [0.0, 0.0, 0.0], T0 + 40);
    announce(&mut node, 2, [5.0, 0.0, 0.0], T0 + 90);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 2, sessions: 2, placed: 2, blocks: 0, visits: 0, ..NodeStats::default() }
    );
    assert_eq!(drain(&mut node), []);

    // The flush comes one interval after the first change.
    assert_eq!(node.next_deadline_ms(), Some(T0 + 290));
    node.tick(T0 + 289);
    assert_eq!(drain(&mut node), []);
    node.tick(T0 + 290);

    // Each hears of the other, wanting poses both ways, in the order of the receivers' keys.
    let to_alice = peers(1, vec![update(&bob, true, true)], vec![]);
    let to_bob = peers(2, vec![update(&alice, true, true)], vec![]);
    let expected = if key(&alice) < key(&bob) { [to_alice, to_bob] } else { [to_bob, to_alice] };
    assert_eq!(drain(&mut node), expected);

    // Nothing is repeated while nothing changes.
    announce(&mut node, 1, [0.0, 0.0, 0.0], T0 + 2_000);
    announce(&mut node, 2, [6.0, 0.0, 0.0], T0 + 2_000);
    node.tick(T0 + 2_250);
    assert_eq!(drain(&mut node), []);
}

#[test]
fn the_flags_say_which_way_poses_flow_when_selection_is_one_sided() {
    // With room for one selected peer each, the three pick their nearest: Alice and Bob pick
    // each other, and Carol picks Bob, who does not pick her back.
    let interest = InterestConfig { max_selected: 1, ..interest_config() };
    let mut node = Node::new(NodeConfig { interest, ..config() }, [7; 32]);
    let (alice, bob, carol) = (device(1), device(2), device(3));
    sign_in(&mut node, &alice, 1, T0);
    sign_in(&mut node, &bob, 2, T0);
    sign_in(&mut node, &carol, 3, T0);
    announce(&mut node, 1, [0.0, 0.0, 0.0], T0);
    announce(&mut node, 2, [10.0, 0.0, 0.0], T0);
    announce(&mut node, 3, [30.0, 0.0, 0.0], T0);
    node.tick(T0 + 250);

    let mut to_bob = vec![update(&alice, true, true), update(&carol, false, true)];
    to_bob.sort_by_key(|update| update.peer);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            peers(1, vec![update(&bob, true, true)], vec![]),
            peers(2, to_bob, vec![]),
            peers(3, vec![update(&bob, true, false)], vec![]),
        ]
    );

    // Carol and Bob are introduced, so signalling passes between them; Carol and Alice are not.
    let to_bob = signal(&carol, &bob, 1, b"offer".to_vec());
    send_signal(&mut node, 3, &bob, &to_bob, T0 + 300);
    send_signal(&mut node, 3, &alice, &signal(&carol, &alice, 1, b"offer".to_vec()), T0 + 300);
    assert_eq!(drain(&mut node), [send(2, NodeToClient::Signal { from: key(&carol), signal: to_bob })]);
}

#[test]
fn peers_that_move_apart_hear_gone() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);

    announce(&mut node, 1, [10_000.0, 0.0, 0.0], flushed + 1_000);
    assert_eq!(drain(&mut node), []);
    node.tick(flushed + 1_250);
    assert_eq!(by_conn(drain(&mut node)), [peers(1, vec![], vec![key(&bob)]), peers(2, vec![], vec![key(&alice)])]);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 2, sessions: 2, placed: 2, blocks: 0, visits: 0, ..NodeStats::default() }
    );
}

#[test]
fn only_where_a_peer_stands_at_the_flush_counts() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    sign_in(&mut node, &alice, 1, T0);
    sign_in(&mut node, &bob, 2, T0);

    // Alice passes Bob and is far away again before the flush: they are never introduced.
    announce(&mut node, 2, [5.0, 0.0, 0.0], T0);
    announce(&mut node, 1, [0.0, 0.0, 0.0], T0);
    announce(&mut node, 1, [10_000.0, 0.0, 0.0], T0 + 100);
    node.tick(T0 + 250);
    assert_eq!(drain(&mut node), []);

    // She comes near, and they are. Then she steps away and back within one interval, which
    // changes nothing.
    announce(&mut node, 1, [0.0, 0.0, 0.0], T0 + 1_000);
    node.tick(T0 + 1_250);
    assert_eq!(drain(&mut node).len(), 2);
    announce(&mut node, 1, [10_000.0, 0.0, 0.0], T0 + 2_000);
    announce(&mut node, 1, [0.0, 0.0, 0.0], T0 + 2_100);
    node.tick(T0 + 2_250);
    assert_eq!(drain(&mut node), []);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 2, sessions: 2, placed: 2, blocks: 0, visits: 0, ..NodeStats::default() }
    );
}

#[test]
fn the_latest_announce_counts_however_soon_it_follows_the_one_before() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);

    // Alice steps aside, then 1 ms later is far away. Announces can bunch up on the network, so
    // the node keeps the last one it heard before the flush.
    announce(&mut node, 1, [1.0, 0.0, 0.0], flushed + 1_000);
    announce(&mut node, 1, [10_000.0, 0.0, 0.0], flushed + 1_001);
    node.tick(flushed + 1_250);
    assert_eq!(by_conn(drain(&mut node)), [peers(1, vec![], vec![key(&bob)]), peers(2, vec![], vec![key(&alice)])]);
}

#[test]
fn every_announce_keeps_the_session_alive() {
    let mut node = node();
    sign_in(&mut node, &device(1), 1, T0);
    announce(&mut node, 1, [0.0; 3], T0);
    announce(&mut node, 1, [1.0, 0.0, 0.0], T0 + 50);
    node.tick(T0 + 10_049);
    assert_eq!(drain(&mut node), []);
    node.tick(T0 + 10_050);
    assert_eq!(drain(&mut node), [bye(1, ByeReason::Expired), close(1)]);
}

// ---------------------------------------------------------------------------------------------
// Signalling
// ---------------------------------------------------------------------------------------------

#[test]
fn a_signal_is_passed_on_unchanged_between_introduced_peers_only() {
    let mut node = node();
    let (alice, bob, carol, stranger) = (device(1), device(2), device(3), device(4));
    sign_in(&mut node, &alice, 1, T0);
    sign_in(&mut node, &bob, 2, T0);
    sign_in(&mut node, &carol, 3, T0);
    announce(&mut node, 1, [0.0, 0.0, 0.0], T0);
    announce(&mut node, 2, [5.0, 0.0, 0.0], T0);
    announce(&mut node, 3, [5_000.0, 0.0, 0.0], T0);
    let offer = signal(&alice, &bob, T0, b"offer".to_vec());

    // Near each other, but not yet told so: dropped.
    send_signal(&mut node, 1, &bob, &offer, T0 + 100);
    assert_eq!(drain(&mut node), []);

    node.tick(T0 + 250);
    assert_eq!(drain(&mut node).len(), 2);

    // Introduced: passed on, and it still verifies at the far end.
    send_signal(&mut node, 1, &bob, &offer, T0 + 300);
    let answer = signal(&bob, &alice, T0, b"answer".to_vec());
    send_signal(&mut node, 2, &alice, &answer, T0 + 310);
    assert_eq!(
        drain(&mut node),
        [
            send(2, NodeToClient::Signal { from: key(&alice), signal: offer.clone() }),
            send(1, NodeToClient::Signal { from: key(&bob), signal: answer }),
        ]
    );
    assert_eq!(offer.verify(&key(&alice), &key(&bob)), Ok(()));

    // To a peer that is signed in but not introduced, to one the node has never seen, to
    // oneself: all dropped, and the session is not punished for it.
    send_signal(&mut node, 1, &carol, &signal(&alice, &carol, T0, b"offer".to_vec()), T0 + 320);
    send_signal(&mut node, 1, &stranger, &signal(&alice, &stranger, T0, b"offer".to_vec()), T0 + 320);
    send_signal(&mut node, 1, &alice, &signal(&alice, &alice, T0, b"offer".to_vec()), T0 + 320);
    assert_eq!(drain(&mut node), []);
    assert_eq!(
        node.stats(),
        NodeStats { connections: 3, sessions: 3, placed: 3, blocks: 0, visits: 0, ..NodeStats::default() }
    );
}

#[test]
fn a_signal_over_the_size_limit_is_dropped_and_one_at_the_limit_is_passed_on() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);

    let too_long = signal(&alice, &bob, 1, vec![0; MAX_SIGNAL_PAYLOAD_LEN + 1]);
    send_signal(&mut node, 1, &bob, &too_long, flushed + 10);
    assert_eq!(drain(&mut node), []);

    let longest = signal(&alice, &bob, 2, vec![0; MAX_SIGNAL_PAYLOAD_LEN]);
    send_signal(&mut node, 1, &bob, &longest, flushed + 20);
    assert_eq!(drain(&mut node), [send(2, NodeToClient::Signal { from: key(&alice), signal: longest })]);
}

#[test]
fn signalling_follows_what_the_peers_were_last_told_not_where_they_now_stand() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);
    let candidate = signal(&alice, &bob, 1, b"candidate".to_vec());

    // Alice has moved away, but neither has been told yet: still passed on.
    announce(&mut node, 1, [10_000.0, 0.0, 0.0], flushed + 1_000);
    send_signal(&mut node, 1, &bob, &candidate, flushed + 1_010);
    assert_eq!(drain(&mut node), [send(2, NodeToClient::Signal { from: key(&alice), signal: candidate.clone() })]);

    // Once both have heard `gone`, it is dropped.
    node.tick(flushed + 1_250);
    assert_eq!(drain(&mut node).len(), 2);
    send_signal(&mut node, 1, &bob, &candidate, flushed + 1_260);
    assert_eq!(drain(&mut node), []);
}

#[test]
fn a_signal_for_a_device_that_signed_in_again_waits_for_the_new_introduction() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    let flushed = introduce(&mut node, &alice, &bob);

    let now = flushed + 1_000;
    let nonce = connect(&mut node, 3, now);
    node.received(ConnId(3), auth(&alice, node_id(), nonce), now);
    announce(&mut node, 3, [0.0, 0.0, 0.0], now);
    drain(&mut node);

    // Bob still believes he is introduced to Alice, but that was her old session.
    let offer = signal(&bob, &alice, 1, b"offer".to_vec());
    send_signal(&mut node, 2, &alice, &offer, now + 10);
    assert_eq!(drain(&mut node), []);

    node.tick(now + 250);
    drain(&mut node);
    send_signal(&mut node, 2, &alice, &offer, now + 260);
    assert_eq!(drain(&mut node), [send(3, NodeToClient::Signal { from: key(&bob), signal: offer })]);
}

// ---------------------------------------------------------------------------------------------
// Deadlines
// ---------------------------------------------------------------------------------------------

#[test]
fn an_idle_node_has_no_deadline_and_an_unmoved_peer_schedules_no_flush() {
    let mut node = node();
    assert_eq!(node.next_deadline_ms(), None);
    node.tick(T0);
    assert_eq!(drain(&mut node), []);

    sign_in(&mut node, &device(1), 1, T0);
    announce(&mut node, 1, [3.0, 0.0, 4.0], T0);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 250));
    node.tick(T0 + 250);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000));

    // Standing still: the announce renews the session and asks for no recomputation.
    announce(&mut node, 1, [3.0, 0.0, 4.0], T0 + 2_000);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 12_000));
    assert_eq!(drain(&mut node), []);
}

#[test]
fn every_deadline_is_real_work_and_ticking_at_it_always_makes_progress() {
    let mut node = node();
    let (alice, bob, carol) = (device(1), device(2), device(3));
    connect(&mut node, 9, T0 + 3_000); // never signs in
    sign_in(&mut node, &alice, 1, T0 + 3_000);
    sign_in(&mut node, &bob, 2, T0 + 3_100);
    sign_in(&mut node, &carol, 3, T0 + 3_200); // never announces
    announce(&mut node, 1, [0.0, 0.0, 0.0], T0 + 3_300);
    announce(&mut node, 2, [5.0, 0.0, 0.0], T0 + 3_400);
    node.tick(T0 + 3_550);
    assert_eq!(drain(&mut node).len(), 2, "Alice and Bob are introduced");
    announce(&mut node, 2, [6.0, 0.0, 0.0], T0 + 5_000);

    // From here nobody says anything more. Follow the deadlines until the node is empty.
    let mut log = Vec::new();
    let mut previous = 0;
    while let Some(deadline) = node.next_deadline_ms() {
        assert!(deadline > previous, "deadline {deadline} does not move past {previous}");
        assert!(log.len() < 16, "the node keeps asking to be woken");
        previous = deadline;

        // A moment early there is nothing to do, and the deadline stands.
        let before = node.stats();
        node.tick(deadline - 1);
        assert_eq!(drain(&mut node), []);
        assert_eq!((node.next_deadline_ms(), node.stats()), (Some(deadline), before));

        // On time the deadline is spent, and the next one is later.
        node.tick(deadline);
        assert!(node.next_deadline_ms().is_none_or(|next| next > deadline));
        log.push((deadline - T0, drain(&mut node)));
    }

    assert_eq!(node.stats(), NodeStats::default());
    assert_eq!(
        log,
        [
            // Bob's move is recomputed and changes nobody's introductions.
            (5_250, vec![]),
            (13_000, vec![close(9)]),
            (13_200, vec![bye(3, ByeReason::Expired), close(3)]),
            (13_300, vec![bye(1, ByeReason::Expired), close(1)]),
            (13_550, vec![peers(2, vec![], vec![key(&alice)])]),
            (15_000, vec![bye(2, ByeReason::Expired), close(2)]),
            // The last peer left interest; the flush that notes it has nobody to tell.
            (15_250, vec![]),
        ]
    );
}

#[test]
fn a_late_tick_does_everything_that_was_due() {
    let mut node = node();
    let (alice, bob) = (device(1), device(2));
    connect(&mut node, 9, T0);
    introduce(&mut node, &alice, &bob);

    node.tick(T0 + 60_000);
    let outputs = drain(&mut node);
    assert!(outputs.contains(&close(9)));
    assert!(outputs.contains(&bye(1, ByeReason::Expired)) && outputs.contains(&close(1)));
    assert!(outputs.contains(&bye(2, ByeReason::Expired)) && outputs.contains(&close(2)));
    assert_eq!(outputs.len(), 5, "both sessions ended in the same tick, so neither is told of the other");
    assert_eq!(node.stats(), NodeStats::default());

    // One flush remains, to recompute interest now that they have left. It has nobody to tell.
    assert_eq!(node.next_deadline_ms(), Some(T0 + 60_250));
    node.tick(T0 + 60_250);
    assert_eq!(drain(&mut node), []);
    assert_eq!(node.next_deadline_ms(), None);
}

#[test]
fn time_never_runs_backwards_inside_the_node() {
    let mut node = node();
    sign_in(&mut node, &device(1), 1, T0);
    // A call stamped earlier than one already seen happens at the latest time seen.
    announce(&mut node, 1, [0.0; 3], T0 - 5_000);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 250));
    node.tick(T0 - 1);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 250));
}

// ---------------------------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------------------------

fn bounds(min: [i32; 2], size: [u16; 2]) -> BlockBounds {
    BlockBounds { min, size, height: 8 }
}

fn claim(node: &mut Node, conn: u64, bounds: BlockBounds, now: u64) {
    node.received(ConnId(conn), ClientToNode::Claim { bounds, max_visitors: 16 }, now);
}

fn claimed(conn: u64, bounds: BlockBounds) -> NodeOutput {
    send(conn, NodeToClient::Claimed { bounds })
}

fn refused(conn: u64, bounds: BlockBounds, reason: ClaimRefusal) -> NodeOutput {
    send(conn, NodeToClient::ClaimRefused { bounds, reason })
}

fn block(host: &DeviceIdentity, bounds: BlockBounds) -> Block {
    Block { host: key(host), owner: host.id(), bounds, max_visitors: 16 }
}

/// A `Blocks` message as it should reach `conn`.
fn blocks(conn: u64, updates: Vec<Block>, gone: Vec<PeerKey>) -> NodeOutput {
    send(conn, NodeToClient::Blocks { updates, gone })
}

/// What the node has to say about blocks, leaving out the `Peers` messages a test here does not
/// care for.
fn drain_blocks(node: &mut Node) -> Vec<NodeOutput> {
    let about_blocks =
        |output: &NodeOutput| !matches!(output, NodeOutput::Send { message: NodeToClient::Peers { .. }, .. });
    by_conn(drain(node).into_iter().filter(about_blocks).collect())
}

/// Signs `host` in on connection 1 and `viewer` on connection 2, standing in the same cell, and
/// runs the flush that places them. Returns the time of that flush.
fn host_and_viewer(node: &mut Node, host: &DeviceIdentity, viewer: &DeviceIdentity) -> u64 {
    sign_in(node, host, 1, T0);
    sign_in(node, viewer, 2, T0);
    announce(node, 1, [10.0, 0.0, 10.0], T0);
    announce(node, 2, [40.0, 0.0, 40.0], T0);
    node.tick(T0 + 250);
    drain(node);
    T0 + 250
}

#[test]
fn a_claim_is_answered_at_once_and_peers_in_view_hear_of_the_block_at_the_flush() {
    let mut node = node();
    let (host, viewer) = (device(1), device(2));
    let t = host_and_viewer(&mut node, &host, &viewer);

    let b = bounds([12, 12], [20, 12]);
    claim(&mut node, 1, b, t + 10);
    assert_eq!(drain(&mut node), [claimed(1, b)]);
    assert_eq!(node.stats().blocks, 1);
    assert_eq!(node.next_deadline_ms(), Some(t + 260));

    // The viewer hears; the host, who has its answer, does not.
    node.tick(t + 260);
    assert_eq!(drain_blocks(&mut node), [blocks(2, vec![block(&host, b)], vec![])]);
}

#[test]
fn a_claim_needs_no_position_and_a_peer_without_one_is_told_of_no_blocks() {
    let mut node = node();
    let (host, other) = (device(1), device(2));
    sign_in(&mut node, &host, 1, T0);
    sign_in(&mut node, &other, 2, T0);

    let b = bounds([12, 12], [20, 12]);
    claim(&mut node, 1, b, T0);
    assert_eq!(drain(&mut node), [claimed(1, b)]);
    node.tick(T0 + 250);
    assert_eq!(drain(&mut node), []);

    // Once the other says where it is, it hears of what is there.
    announce(&mut node, 2, [0.0, 0.0, 0.0], T0 + 300);
    node.tick(T0 + 550);
    assert_eq!(drain_blocks(&mut node), [blocks(2, vec![block(&host, b)], vec![])]);
}

#[test]
fn bounds_that_break_the_rules_are_refused_as_out_of_bounds() {
    let mut node = node();
    sign_in(&mut node, &device(1), 1, T0);
    let across_an_edge = bounds([250, 12], [10, 10]);
    let too_tall = BlockBounds { min: [12, 12], size: [10, 10], height: 101 };
    let empty = bounds([12, 12], [0, 10]);
    for bad in [across_an_edge, too_tall, empty] {
        claim(&mut node, 1, bad, T0);
        assert_eq!(drain(&mut node), [refused(1, bad, ClaimRefusal::OutOfBounds)]);
    }
    assert_eq!(node.stats().blocks, 0);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "a refused claim schedules no flush");
}

#[test]
fn a_node_grants_claims_in_the_districts_it_is_the_first_or_the_second_of_and_in_no_others() {
    let nodes: Vec<NodeId> = [node_id(), NodeId(Bytes32([8; 32])), NodeId(Bytes32([7; 32]))].into();
    let district = |wanted: fn(&DistrictNodes) -> bool| {
        let mut districts = (0..64).map(|x| District { x, z: 0 });
        districts.find(|district| wanted(&district_nodes(*district, &nodes).unwrap())).expect("a district of each kind")
    };
    let first = district(|both| both.first == node_id());
    let second = district(|both| both.second == Some(node_id()));
    let neither = district(|both| !both.includes(node_id()));

    let mut node = Node::new(NodeConfig { world: World::plain(nodes.clone()), ..config() }, [7; 32]);
    let inside = |district: District| bounds([district.x * 256 + 12, 12], [10, 10]);
    for (conn, district) in [(1, first), (2, second)] {
        sign_in(&mut node, &device(conn), conn.into(), T0);
        claim(&mut node, conn.into(), inside(district), T0);
        assert_eq!(drain(&mut node), [claimed(conn.into(), inside(district))]);
    }
    claim(&mut node, 1, inside(neither), T0);
    assert_eq!(drain(&mut node), [refused(1, inside(neither), ClaimRefusal::NotOwner)]);
    assert_eq!(node.stats().blocks, 2, "what the peer held stands");

    // Bad bounds are refused as such wherever they are.
    let bad = bounds([neither.x * 256, 12], [10, 10]);
    claim(&mut node, 1, bad, T0);
    assert_eq!(drain(&mut node), [refused(1, bad, ClaimRefusal::OutOfBounds)]);
}

/// The list of the node of these tests and `others`.
fn list_with(others: &[u8]) -> Vec<NodeId> {
    [node_id()].into_iter().chain(others.iter().map(|name| NodeId(Bytes32([*name; 32])))).collect()
}

/// A district that the node of these tests arbitrates by `before` and not by `after`.
fn lost_district(before: &[NodeId], after: &[NodeId]) -> District {
    let ours =
        |district, nodes: &[NodeId]| district_nodes(district, nodes).is_some_and(|both| both.includes(node_id()));
    let mut districts = (0..64).map(|x| District { x, z: 0 });
    districts
        .find(|district| ours(*district, before) && !ours(*district, after))
        .expect("a district that changes hands")
}

#[test]
fn a_claim_that_is_granted_stands_when_the_list_gives_its_district_to_others() {
    let (before, after) = (list_with(&[8]), list_with(&[7, 8]));
    let district = lost_district(&before, &after);
    let at = |x: i32| bounds([district.x * 256 + 8 + x, 12], [10, 10]);
    let mut node = Node::new(NodeConfig { world: World::plain(before), ..config() }, [7; 32]);
    let (host, viewer) = (device(1), device(2));
    sign_in(&mut node, &host, 1, T0);
    claim(&mut node, 1, at(4), T0);
    assert_eq!(drain(&mut node), [claimed(1, at(4))]);

    node.set_world(World::plain(after.clone()));
    assert_eq!(node.config().world.nodes(), after);
    node.tick(T0 + 250);
    assert_eq!(drain(&mut node), [], "nobody is told of the list");

    // Another box in the same district is a matter for the district's nodes of now, and the one it holds is not.
    claim(&mut node, 1, at(5), T0 + 300);
    assert_eq!(drain(&mut node), [refused(1, at(5), ClaimRefusal::NotOwner)]);
    claim(&mut node, 1, at(4), T0 + 300);
    assert_eq!(drain(&mut node), [claimed(1, at(4))]);

    // Who comes later is told of the block, and the block goes on keeping others off its ground.
    sign_in(&mut node, &viewer, 2, T0 + 400);
    announce(&mut node, 2, [(district.x * 256) as f32, 0.0, 0.0], T0 + 400);
    node.tick(T0 + 650);
    assert_eq!(drain_blocks(&mut node), [blocks(2, vec![block(&host, at(4))], vec![])]);

    // Once given up it is gone: the same box is a new claim.
    node.received(ConnId(1), ClientToNode::Release, T0 + 700);
    claim(&mut node, 1, at(4), T0 + 700);
    assert_eq!(drain(&mut node), [refused(1, at(4), ClaimRefusal::NotOwner)]);
}

#[test]
fn new_claims_are_judged_by_the_list_the_node_has_last_been_given() {
    let (two, three) = (list_with(&[8]), list_with(&[7, 8]));
    let district = lost_district(&two, &three);
    let box_there = bounds([district.x * 256 + 12, 12], [10, 10]);
    let mut node = Node::new(NodeConfig { world: World::plain(three), ..config() }, [7; 32]);
    sign_in(&mut node, &device(1), 1, T0);
    claim(&mut node, 1, box_there, T0);
    assert_eq!(drain(&mut node), [refused(1, box_there, ClaimRefusal::NotOwner)]);

    node.set_world(World::plain(two));
    claim(&mut node, 1, box_there, T0);
    assert_eq!(drain(&mut node), [claimed(1, box_there)]);
}

#[test]
fn a_node_taken_off_the_list_grants_nothing_new_until_it_is_put_back() {
    let mut node = node();
    let (held, free) = (bounds([12, 12], [10, 10]), bounds([40, 40], [10, 10]));
    sign_in(&mut node, &device(1), 1, T0);
    sign_in(&mut node, &device(2), 2, T0);
    claim(&mut node, 1, held, T0);
    assert_eq!(drain(&mut node), [claimed(1, held)]);

    let listed = node.config().world.nodes().to_vec();
    node.set_world(World::plain(vec![NodeId(Bytes32([8; 32]))]));
    claim(&mut node, 2, free, T0);
    assert_eq!(drain(&mut node), [refused(2, free, ClaimRefusal::NotOwner)]);
    assert_eq!(node.stats().blocks, 1);

    node.set_world(World::plain(listed));
    claim(&mut node, 2, held, T0);
    claim(&mut node, 2, free, T0);
    assert_eq!(drain(&mut node), [refused(2, held, ClaimRefusal::Taken), claimed(2, free)]);
}

#[test]
fn the_earlier_claim_wins_and_a_later_one_must_keep_the_gap() {
    let mut node = node();
    let (first, second) = (device(1), device(2));
    let t = host_and_viewer(&mut node, &first, &second);

    let held = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, held, t);
    for near in [bounds([14, 14], [4, 4]), bounds([17, 17], [20, 20]), bounds([31, 12], [5, 5])] {
        claim(&mut node, 2, near, t + 1);
        assert!(drain(&mut node).contains(&refused(2, near, ClaimRefusal::Taken)), "{near:?}");
    }
    let clear = bounds([32, 12], [5, 5]);
    claim(&mut node, 2, clear, t + 2);
    assert_eq!(drain(&mut node), [claimed(2, clear)]);
    assert_eq!(node.stats().blocks, 2);

    node.tick(t + 250);
    assert_eq!(
        drain_blocks(&mut node),
        [blocks(1, vec![block(&second, clear)], vec![]), blocks(2, vec![block(&first, held)], vec![])]
    );
}

#[test]
fn a_change_that_runs_into_a_neighbour_fails_and_leaves_the_block_as_it_was() {
    let mut node = node();
    let (a, b, viewer) = (device(1), device(2), device(3));
    let t = host_and_viewer(&mut node, &a, &b);
    sign_in(&mut node, &viewer, 3, t);
    announce(&mut node, 3, [20.0, 0.0, 50.0], t);

    let (of_a, of_b) = (bounds([12, 12], [10, 10]), bounds([38, 12], [10, 10]));
    claim(&mut node, 1, of_a, t);
    claim(&mut node, 2, of_b, t);
    node.tick(t + 250);
    drain(&mut node);

    // Growing towards the neighbour: fine while the gap is kept, refused past it.
    let grown = bounds([12, 12], [16, 10]);
    let too_far = bounds([12, 12], [17, 10]);
    claim(&mut node, 1, too_far, t + 300);
    assert_eq!(drain(&mut node), [refused(1, too_far, ClaimRefusal::Taken)]);
    node.tick(t + 550);
    assert_eq!(drain_blocks(&mut node), [], "nothing changed, so nobody is told anything");

    claim(&mut node, 1, grown, t + 600);
    assert_eq!(drain(&mut node), [claimed(1, grown)]);
    node.tick(t + 850);
    assert_eq!(
        drain_blocks(&mut node),
        [blocks(2, vec![block(&a, grown)], vec![]), blocks(3, vec![block(&a, grown)], vec![])]
    );
}

#[test]
fn a_host_may_move_its_block_over_where_it_was_and_into_another_cell() {
    let mut node = node();
    let (host, viewer) = (device(1), device(2));
    let t = host_and_viewer(&mut node, &host, &viewer);

    let first = bounds([12, 12], [10, 10]);
    let shifted = bounds([14, 14], [10, 10]);
    let next_cell = bounds([70, 12], [10, 10]);
    claim(&mut node, 1, first, t);
    claim(&mut node, 1, shifted, t + 1);
    assert_eq!(drain(&mut node), [claimed(1, first), claimed(1, shifted)]);
    assert_eq!(node.stats().blocks, 1);
    node.tick(t + 250);
    assert_eq!(drain_blocks(&mut node), [blocks(2, vec![block(&host, shifted)], vec![])]);

    claim(&mut node, 1, next_cell, t + 300);
    assert_eq!(drain(&mut node), [claimed(1, next_cell)]);
    node.tick(t + 550);
    assert_eq!(drain_blocks(&mut node), [blocks(2, vec![block(&host, next_cell)], vec![])]);

    // The ground it left is free for somebody else.
    claim(&mut node, 2, first, t + 600);
    assert_eq!(drain(&mut node), [claimed(2, first)]);
}

#[test]
fn a_claim_repeated_unchanged_is_granted_again_and_tells_nobody() {
    let mut node = node();
    let (host, viewer) = (device(1), device(2));
    let t = host_and_viewer(&mut node, &host, &viewer);
    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, t);
    node.tick(t + 250);
    drain(&mut node);

    claim(&mut node, 1, b, t + 300);
    assert_eq!(drain(&mut node), [claimed(1, b)]);
    assert_eq!(node.next_deadline_ms(), Some(t + 10_000 - 250), "no flush is scheduled");

    // A new visitor cap is a change, and is passed on.
    node.received(ConnId(1), ClientToNode::Claim { bounds: b, max_visitors: 4 }, t + 400);
    assert_eq!(drain(&mut node), [claimed(1, b)]);
    node.tick(t + 650);
    assert_eq!(drain_blocks(&mut node), [blocks(2, vec![Block { max_visitors: 4, ..block(&host, b) }], vec![])]);
}

#[test]
fn an_identity_has_one_block_whichever_of_its_devices_holds_it() {
    let mut node = node();
    let root = RootKey::from_seed(&[1; 32]);
    let (desktop, headset) = (root.device(&[2; 32], u64::MAX), root.device(&[3; 32], u64::MAX));
    sign_in(&mut node, &desktop, 1, T0);
    sign_in(&mut node, &headset, 2, T0);

    let (here, there) = (bounds([12, 12], [10, 10]), bounds([200, 200], [10, 10]));
    claim(&mut node, 1, here, T0);
    claim(&mut node, 2, there, T0);
    assert_eq!(drain(&mut node), [claimed(1, here), refused(2, there, ClaimRefusal::IdentityHosting)]);

    // Once the first device lets go, the other may claim.
    node.received(ConnId(1), ClientToNode::Release, T0 + 1);
    claim(&mut node, 2, there, T0 + 2);
    assert_eq!(drain(&mut node), [claimed(2, there)]);
    assert_eq!(node.stats().blocks, 1);
}

#[test]
fn an_identity_still_has_one_block_after_its_host_changes_the_claim() {
    let mut node = node();
    let root = RootKey::from_seed(&[1; 32]);
    let (desktop, headset) = (root.device(&[2; 32], u64::MAX), root.device(&[3; 32], u64::MAX));
    sign_in(&mut node, &desktop, 1, T0);
    sign_in(&mut node, &headset, 2, T0);

    let (here, grown, there) = (bounds([12, 12], [10, 10]), bounds([12, 12], [20, 20]), bounds([200, 200], [10, 10]));
    claim(&mut node, 1, here, T0);
    claim(&mut node, 1, grown, T0 + 1);
    claim(&mut node, 2, there, T0 + 2);
    assert_eq!(
        drain(&mut node),
        [claimed(1, here), claimed(1, grown), refused(2, there, ClaimRefusal::IdentityHosting)]
    );
    assert_eq!(node.stats().blocks, 1);

    // And once the host lets go of the changed claim, the other device may claim.
    node.received(ConnId(1), ClientToNode::Release, T0 + 3);
    claim(&mut node, 2, there, T0 + 4);
    assert_eq!(drain(&mut node), [claimed(2, there)]);
}

#[test]
fn a_second_device_of_a_hosting_identity_is_refused_as_such_even_where_the_ground_is_taken() {
    let mut node = node();
    let root = RootKey::from_seed(&[1; 32]);
    let (desktop, headset) = (root.device(&[2; 32], u64::MAX), root.device(&[3; 32], u64::MAX));
    let stranger = device(9);
    sign_in(&mut node, &desktop, 1, T0);
    sign_in(&mut node, &headset, 2, T0);
    sign_in(&mut node, &stranger, 3, T0);

    let (held, strangers) = (bounds([12, 12], [10, 10]), bounds([40, 40], [10, 10]));
    claim(&mut node, 1, held, T0);
    claim(&mut node, 3, strangers, T0);
    assert_eq!(drain(&mut node), [claimed(1, held), claimed(3, strangers)]);

    // Both refusals apply to each of these. The protocol gives the identity's first.
    for taken in [bounds([12, 12], [10, 10]), bounds([42, 42], [10, 10])] {
        claim(&mut node, 2, taken, T0 + 1);
        assert_eq!(drain(&mut node), [refused(2, taken, ClaimRefusal::IdentityHosting)], "{taken:?}");
    }
}

#[test]
fn a_release_frees_the_ground_and_the_peers_that_knew_the_block_hear_gone() {
    let mut node = node();
    let (host, viewer) = (device(1), device(2));
    let t = host_and_viewer(&mut node, &host, &viewer);
    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, t);
    node.tick(t + 250);
    drain(&mut node);

    node.received(ConnId(1), ClientToNode::Release, t + 300);
    assert_eq!(drain(&mut node), [], "a release is not answered");
    assert_eq!(node.stats().blocks, 0);
    node.tick(t + 550);
    assert_eq!(drain_blocks(&mut node), [blocks(2, vec![], vec![key(&host)])]);

    // Releasing nothing is ignored.
    node.received(ConnId(1), ClientToNode::Release, t + 600);
    assert_eq!(drain(&mut node), []);
    assert_eq!(node.next_deadline_ms(), Some(t + 10_000 - 250));

    claim(&mut node, 2, b, t + 700);
    assert_eq!(drain(&mut node), [claimed(2, b)]);
}

#[test]
fn a_block_ends_with_its_hosts_session_however_that_ends() {
    for ending in 0..4 {
        let mut node = node();
        let (host, viewer) = (device(1), device(2));
        let t = host_and_viewer(&mut node, &host, &viewer);
        let b = bounds([12, 12], [10, 10]);
        claim(&mut node, 1, b, t);
        node.tick(t + 250);
        drain(&mut node);

        let mut now = t + 300;
        match ending {
            0 => node.received(ConnId(1), ClientToNode::Bye, now),
            1 => node.disconnected(ConnId(1), now),
            2 => {
                // Only the viewer keeps announcing, so only the host expires.
                announce(&mut node, 2, [40.0, 0.0, 40.0], t + 5_000);
                now = t + 10_000;
                node.tick(now);
            }
            _ => {
                // The same device signs in again: a new session, which holds nothing.
                let nonce = connect(&mut node, 3, now);
                node.received(ConnId(3), auth(&host, node_id(), nonce), now);
            }
        }
        assert_eq!(node.stats().blocks, 0, "ending {ending}");
        node.tick(now + 250);
        assert!(drain(&mut node).contains(&blocks(2, vec![], vec![key(&host)])), "ending {ending}");
        claim(&mut node, 2, b, now + 300);
        assert_eq!(drain(&mut node), [claimed(2, b)], "ending {ending}");
    }
}

#[test]
fn a_peer_hears_of_blocks_as_it_walks_into_view_and_gone_as_it_walks_away() {
    let mut node = node();
    let (host, walker) = (device(1), device(2));
    sign_in(&mut node, &host, 1, T0);
    sign_in(&mut node, &walker, 2, T0);
    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, T0);
    drain(&mut node);

    // The block is in cell (0, 0). Three cells away is out of view, two is in.
    let mut now = T0;
    let mut walk_to = |node: &mut Node, x: f32| {
        now += 1_000;
        announce(node, 2, [x, 0.0, 5.0], now);
        node.tick(now + 250);
        drain_blocks(node)
    };
    assert_eq!(walk_to(&mut node, 3.0 * 64.0 + 1.0), []);
    assert_eq!(walk_to(&mut node, 3.0 * 64.0 - 1.0), [blocks(2, vec![block(&host, b)], vec![])]);
    assert_eq!(walk_to(&mut node, 20.0), [], "moving within view says nothing more");
    assert_eq!(walk_to(&mut node, -2.0 * 64.0 + 1.0), []);
    assert_eq!(walk_to(&mut node, -2.0 * 64.0 - 1.0), [blocks(2, vec![], vec![key(&host)])]);
}

#[test]
fn a_peer_far_from_a_block_hears_nothing_of_it() {
    let mut node = node();
    let (host, far) = (device(1), device(2));
    sign_in(&mut node, &host, 1, T0);
    sign_in(&mut node, &far, 2, T0);
    announce(&mut node, 2, [1_000.0, 0.0, 0.0], T0);
    node.tick(T0 + 250);

    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, T0 + 300);
    node.tick(T0 + 550);
    node.received(ConnId(1), ClientToNode::Release, T0 + 600);
    node.tick(T0 + 850);
    assert_eq!(drain(&mut node), [claimed(1, b)]);
}

#[test]
fn a_claim_made_and_released_between_two_flushes_is_never_announced() {
    let mut node = node();
    let (host, viewer) = (device(1), device(2));
    let t = host_and_viewer(&mut node, &host, &viewer);
    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, t);
    node.received(ConnId(1), ClientToNode::Release, t + 100);
    node.tick(t + 250);
    assert_eq!(drain(&mut node), [claimed(1, b)]);
}

#[test]
fn a_block_changed_and_changed_back_between_two_flushes_tells_nobody_and_ends_no_visit() {
    let mut node = node();
    let (host, visitor, viewer) = (device(1), device(2), device(3));
    let (b, t) = block_in_view(&mut node, &host, &[&visitor, &viewer], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    // Moved out of everybody's view, moved within it, grown, and closed to new visitors: each
    // time the host puts the block back as it was before the flush.
    let mut now = t + 300;
    for (changed, max_visitors) in
        [(bounds_in_cell(10), 16), (bounds_in_cell(1), 16), (bounds([12, 12], [30, 30]), 16), (b, 0)]
    {
        node.received(ConnId(1), ClientToNode::Claim { bounds: changed, max_visitors }, now);
        claim(&mut node, 1, b, now + 10);
        assert_eq!(drain(&mut node), [claimed(1, changed), claimed(1, b)]);
        assert_eq!(node.next_deadline_ms(), Some(now + 250));

        // Only what the block is at the flush counts, and that is what everybody was told.
        node.tick(now + 250);
        assert_eq!(drain(&mut node), [], "{changed:?} with room for {max_visitors}");
        assert_eq!(node.stats().visits, 1);
        assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "no further flush is due");
        now += 1_000;
    }

    // The visitor is a visitor still, and a change that lasts reaches both peers as ever.
    visit(&mut node, 2, &host, now);
    assert_eq!(drain(&mut node), [visiting(2, &host)]);
    let grown = bounds([12, 12], [30, 30]);
    claim(&mut node, 1, grown, now + 10);
    node.tick(now + 260);
    assert_eq!(
        by_conn(drain(&mut node)),
        [claimed(1, grown), blocks(2, vec![block(&host, grown)], vec![]), blocks(3, vec![block(&host, grown)], vec![])]
    );
}

#[test]
fn a_block_that_hops_across_cells_between_two_flushes_is_told_only_where_it_was_and_where_it_is() {
    let mut node = node();
    let (host, near_first, near_second, near_third) = (device(1), device(2), device(3), device(4));
    sign_in(&mut node, &host, 1, T0);
    // Three peers ten cells apart, each in view of one of the three cells the block stands in.
    for (conn, watcher) in (2..).zip([&near_first, &near_second, &near_third]) {
        sign_in(&mut node, watcher, conn, T0);
        announce(&mut node, conn, [(conn - 2) as f32 * 640.0 + 30.0, 0.0, 30.0], T0);
    }
    let (first, second, third) = (bounds_in_cell(0), bounds_in_cell(10), bounds_in_cell(20));
    claim(&mut node, 1, first, T0);
    node.tick(T0 + 250);
    assert_eq!(drain(&mut node), [claimed(1, first), blocks(2, vec![block(&host, first)], vec![])]);

    // From the first cell through the second to the third. The peer near the second never knew
    // the block and is not to know it now, so it hears nothing.
    claim(&mut node, 1, second, T0 + 300);
    claim(&mut node, 1, third, T0 + 310);
    assert_eq!(drain(&mut node), [claimed(1, second), claimed(1, third)]);
    node.tick(T0 + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [blocks(2, vec![], vec![key(&host)]), blocks(4, vec![block(&host, third)], vec![])]
    );

    // And on through the first to the second. Now it is the peer near the first that hears
    // nothing, although the block stood in its view for a moment.
    claim(&mut node, 1, first, T0 + 600);
    claim(&mut node, 1, second, T0 + 610);
    assert_eq!(drain(&mut node), [claimed(1, first), claimed(1, second)]);
    node.tick(T0 + 850);
    assert_eq!(
        by_conn(drain(&mut node)),
        [blocks(3, vec![block(&host, second)], vec![]), blocks(4, vec![], vec![key(&host)])]
    );
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "no further flush is due");
}

#[test]
fn a_change_of_the_visitor_cap_alone_tells_each_peer_in_view_once() {
    let mut node = node();
    let (host, a, b) = (device(1), device(2), device(3));
    // The host stands in view of its own block too, and is told nothing of it.
    let (held, t) = block_in_view(&mut node, &host, &[&a, &b], 16);
    let with_cap = |max_visitors| Block { max_visitors, ..block(&host, held) };
    let cap = |node: &mut Node, max_visitors, now| {
        node.received(ConnId(1), ClientToNode::Claim { bounds: held, max_visitors }, now);
    };

    cap(&mut node, 4, t + 10);
    assert_eq!(drain(&mut node), [claimed(1, held)]);
    node.tick(t + 260);
    assert_eq!(by_conn(drain(&mut node)), [blocks(2, vec![with_cap(4)], vec![]), blocks(3, vec![with_cap(4)], vec![])]);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "no further flush is due");

    // Several changes before one flush are one change to those who are told.
    for (max_visitors, now) in [(5, t + 300), (0, t + 310), (6, t + 320)] {
        cap(&mut node, max_visitors, now);
    }
    assert_eq!(drain(&mut node), [claimed(1, held), claimed(1, held), claimed(1, held)]);
    node.tick(t + 550);
    assert_eq!(by_conn(drain(&mut node)), [blocks(2, vec![with_cap(6)], vec![]), blocks(3, vec![with_cap(6)], vec![])]);
    node.tick(t + 5_000);
    assert_eq!(drain(&mut node), []);
}

#[test]
fn a_peer_that_changes_cell_as_the_blocks_near_it_change_hears_it_all_in_one_message() {
    let mut node = node();
    let (leaving, changing, arriving, walker, stayer) = (device(1), device(2), device(3), device(4), device(5));
    for (conn, host) in (1..).zip([&leaving, &changing, &arriving]) {
        sign_in(&mut node, host, conn, T0);
    }
    sign_in(&mut node, &walker, 4, T0);
    sign_in(&mut node, &stayer, 5, T0);
    // Both in view of cells (0, 0) and (1, 0), and too far apart to be introduced.
    announce(&mut node, 4, [5.0, 0.0, 5.0], T0);
    announce(&mut node, 5, [5.0, 0.0, -60.0], T0);
    let (of_leaving, of_changing) = (bounds_in_cell(0), bounds_in_cell(1));
    claim(&mut node, 1, of_leaving, T0);
    claim(&mut node, 2, of_changing, T0);
    node.tick(T0 + 250);
    let mut both = vec![block(&leaving, of_leaving), block(&changing, of_changing)];
    both.sort_by_key(|block| block.host);
    assert_eq!(
        by_conn(drain(&mut node)),
        [claimed(1, of_leaving), claimed(2, of_changing), blocks(4, both.clone(), vec![]), blocks(5, both, vec![])]
    );

    // All before one flush: the walker goes three cells along, which takes the first block out
    // of its view; that block changes its cap, the second grows, and a third appears in the
    // cell at the far edge of the walker's new view.
    announce(&mut node, 4, [3.0 * 64.0 + 5.0, 0.0, 5.0], T0 + 300);
    let closed = Block { max_visitors: 0, ..block(&leaving, of_leaving) };
    let grown = bounds([74, 12], [30, 30]);
    let of_arriving = bounds_in_cell(5);
    node.received(ConnId(1), ClientToNode::Claim { bounds: of_leaving, max_visitors: 0 }, T0 + 310);
    claim(&mut node, 2, grown, T0 + 320);
    claim(&mut node, 3, of_arriving, T0 + 330);
    assert_eq!(drain(&mut node), [claimed(1, of_leaving), claimed(2, grown), claimed(3, of_arriving)]);

    // Each peer gets one message with everything in it, each block once, sorted by host.
    let mut for_walker = vec![block(&changing, grown), block(&arriving, of_arriving)];
    let mut for_stayer = vec![closed, block(&changing, grown)];
    for_walker.sort_by_key(|block| block.host);
    for_stayer.sort_by_key(|block| block.host);
    node.tick(T0 + 550);
    assert_eq!(by_conn(drain(&mut node)), [blocks(4, for_walker, vec![key(&leaving)]), blocks(5, for_stayer, vec![])]);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "no further flush is due");
}

#[test]
fn a_flush_looks_at_nobody_for_a_block_that_is_what_it_was_and_only_at_the_peers_in_view_of_one_that_is_not() {
    let mut node = node();
    let (host, neighbour, near, far) = (device(1), device(2), device(3), device(4));
    for (conn, peer) in (1..).zip([&host, &neighbour, &near, &far]) {
        sign_in(&mut node, peer, conn, T0);
    }
    announce(&mut node, 3, [30.0, 0.0, 30.0], T0);
    announce(&mut node, 4, [640.0, 0.0, 30.0], T0);
    let (held, beside) = (bounds([12, 12], [10, 10]), bounds([40, 40], [10, 10]));
    claim(&mut node, 1, held, T0);
    claim(&mut node, 2, beside, T0);
    node.tick(T0 + 250);
    drain(&mut node);
    assert!(node.changed_hosts.is_empty());

    // Moved to where the far peer would see it, and back. The node remembers that the host
    // changed its claim, finds the block to be what everybody was told, and has nobody to tell.
    claim(&mut node, 1, bounds_in_cell(10), T0 + 300);
    claim(&mut node, 1, held, T0 + 310);
    assert_eq!(node.changed_hosts.keys().collect::<Vec<_>>(), [&key(&host)]);
    assert_eq!(node.block_viewers(node.changed_hosts.clone(), Vec::new()), BTreeMap::new());
    node.tick(T0 + 550);
    assert_eq!(drain(&mut node), [claimed(1, bounds_in_cell(10)), claimed(1, held)]);
    assert!(node.changed_hosts.is_empty());

    // Changed for good, it is looked at for the peer in view of it and for nobody else, and it
    // alone: the neighbour's block, which that peer is told of too, is not gone over again.
    node.received(ConnId(1), ClientToNode::Claim { bounds: held, max_visitors: 4 }, T0 + 600);
    assert_eq!(
        node.block_viewers(node.changed_hosts.clone(), Vec::new()),
        BTreeMap::from([(key(&near), vec![key(&host)])])
    );
    node.tick(T0 + 850);
    assert_eq!(
        drain(&mut node),
        [claimed(1, held), blocks(3, vec![Block { max_visitors: 4, ..block(&host, held) }], vec![])]
    );
}

#[test]
fn a_claim_before_signing_in_closes_the_connection() {
    let mut node = node();
    connect(&mut node, 1, T0);
    claim(&mut node, 1, bounds([12, 12], [10, 10]), T0);
    assert_eq!(drain(&mut node), [close(1)]);
    assert_eq!(node.stats().blocks, 0);
}

// ---------------------------------------------------------------------------------------------
// Visits
// ---------------------------------------------------------------------------------------------

/// Where a visitor stands in these tests: in view of cell (0, 0), and too far from a host at
/// `HOST_AT` for interest to introduce the two.
const VISITOR_AT: Vec3 = [150.0, 0.0, 10.0];
const HOST_AT: Vec3 = [10.0, 0.0, 10.0];
/// Places for several visitors: each in view of cell (0, 0), and out of reach of the others and
/// of the host.
const VISITOR_SPOTS: [Vec3; 4] = [VISITOR_AT, [150.0, 0.0, 110.0], [-100.0, 0.0, 10.0], [-100.0, 0.0, 110.0]];

fn visit(node: &mut Node, conn: u64, host: &DeviceIdentity, now: u64) {
    node.received(ConnId(conn), ClientToNode::Visit { host: key(host) }, now);
}

fn leave(node: &mut Node, conn: u64, host: &DeviceIdentity, now: u64) {
    node.received(ConnId(conn), ClientToNode::Leave { host: key(host) }, now);
}

fn visiting(conn: u64, host: &DeviceIdentity) -> NodeOutput {
    send(conn, NodeToClient::Visiting { host: key(host) })
}

fn visit_refused(conn: u64, host: &DeviceIdentity, reason: VisitRefusal) -> NodeOutput {
    send(conn, NodeToClient::VisitRefused { host: key(host), reason })
}

fn visit_ended(conn: u64, host: &DeviceIdentity) -> NodeOutput {
    send(conn, NodeToClient::VisitEnded { host: key(host) })
}

fn visitor_joined(conn: u64, visitor: &DeviceIdentity) -> NodeOutput {
    send(conn, NodeToClient::VisitorJoined { peer: key(visitor) })
}

fn visitor_left(conn: u64, visitor: &DeviceIdentity) -> NodeOutput {
    send(conn, NodeToClient::VisitorLeft { peer: key(visitor) })
}

/// Signs `host` in on connection 1 and each of `visitors` on connections 2, 3, ..., has the host
/// claim a block for `max_visitors`, and runs the flush that tells the visitors of it. Nobody is
/// introduced to anybody. Returns the bounds and the time of that flush.
fn block_in_view(
    node: &mut Node,
    host: &DeviceIdentity,
    visitors: &[&DeviceIdentity],
    max_visitors: u16,
) -> (BlockBounds, u64) {
    sign_in(node, host, 1, T0);
    announce(node, 1, HOST_AT, T0);
    for (conn, visitor) in (2..).zip(visitors) {
        sign_in(node, visitor, conn, T0);
        announce(node, conn, VISITOR_SPOTS[conn as usize - 2], T0);
    }
    let b = bounds([12, 12], [10, 10]);
    node.received(ConnId(1), ClientToNode::Claim { bounds: b, max_visitors }, T0);
    assert_eq!(drain(node), [claimed(1, b)]);
    node.tick(T0 + 250);
    let told = drain(node);
    assert_eq!(told.len(), visitors.len());
    assert!(told.iter().all(|output| matches!(output, NodeOutput::Send { message: NodeToClient::Blocks { .. }, .. })));
    (b, T0 + 250)
}

#[test]
fn a_visit_is_answered_at_once_and_the_two_are_introduced_at_the_flush() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);

    // Until the visit, the node passes no signalling between the two.
    let hello = signal(&visitor, &host, 1, b"offer".to_vec());
    send_signal(&mut node, 2, &host, &hello, t + 5);
    assert_eq!(drain(&mut node), []);

    visit(&mut node, 2, &host, t + 10);
    assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &visitor)]);
    assert_eq!(node.stats().visits, 1);
    assert_eq!(node.next_deadline_ms(), Some(t + 260));

    // Neither is selected for the other, so both flags are false.
    node.tick(t + 260);
    assert_eq!(
        by_conn(drain(&mut node)),
        [peers(1, vec![update(&visitor, false, false)], vec![]), peers(2, vec![update(&host, false, false)], vec![])]
    );
    send_signal(&mut node, 2, &host, &hello, t + 300);
    assert_eq!(drain(&mut node), [send(1, NodeToClient::Signal { from: key(&visitor), signal: hello })]);

    // Asking again is granted again and changes nothing.
    visit(&mut node, 2, &host, t + 400);
    assert_eq!(drain(&mut node), [visiting(2, &host)]);
    assert_eq!(node.stats().visits, 1);
    node.tick(t + 1_000);
    assert_eq!(drain(&mut node), []);
}

#[test]
fn a_leave_is_not_answered_and_the_two_stop_being_introduced_at_the_flush() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    leave(&mut node, 2, &host, t + 300);
    assert_eq!(drain(&mut node), [visitor_left(1, &visitor)]);
    assert_eq!(node.stats().visits, 0);
    node.tick(t + 550);
    assert_eq!(by_conn(drain(&mut node)), [peers(1, vec![], vec![key(&visitor)]), peers(2, vec![], vec![key(&host)])]);

    // Leaving a block the peer is not a visitor of is ignored.
    leave(&mut node, 2, &host, t + 600);
    leave(&mut node, 1, &visitor, t + 600);
    assert_eq!(drain(&mut node), []);
}

#[test]
fn a_leave_by_a_peer_that_is_not_a_visitor_schedules_no_flush() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);
    let idle = node.next_deadline_ms();
    assert_eq!(idle, Some(T0 + 10_000), "only the sessions' expiry is waiting");

    leave(&mut node, 2, &host, t + 10);
    leave(&mut node, 1, &visitor, t + 10);
    leave(&mut node, 2, &device(3), t + 10);
    assert_eq!(drain(&mut node), []);
    assert_eq!(node.next_deadline_ms(), idle, "nothing changed, so no flush is due");
}

#[test]
fn a_visit_to_no_block_the_peer_was_told_of_is_refused() {
    let mut node = node();
    let (host, visitor, far, nobody) = (device(1), device(2), device(3), device(4));
    sign_in(&mut node, &host, 1, T0);
    sign_in(&mut node, &visitor, 2, T0);
    sign_in(&mut node, &far, 3, T0);
    announce(&mut node, 2, VISITOR_AT, T0);
    announce(&mut node, 3, [5_000.0, 0.0, 0.0], T0);
    node.tick(T0 + 250);
    drain(&mut node);
    let no_block = |conn, host| visit_refused(conn, host, VisitRefusal::NoBlock);

    // A peer that hosts nothing, a peer that is not signed in, and the visitor itself.
    visit(&mut node, 2, &host, T0 + 300);
    visit(&mut node, 2, &nobody, T0 + 300);
    visit(&mut node, 2, &visitor, T0 + 300);
    assert_eq!(drain(&mut node), [no_block(2, &host), no_block(2, &nobody), no_block(2, &visitor)]);

    // A block the node has not told the peer of yet, and one too far away to be told of.
    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, T0 + 400);
    visit(&mut node, 2, &host, T0 + 410);
    assert_eq!(drain(&mut node), [claimed(1, b), no_block(2, &host)]);
    node.tick(T0 + 650);
    drain(&mut node);
    visit(&mut node, 3, &host, T0 + 700);
    assert_eq!(drain(&mut node), [no_block(3, &host)]);

    // A host does not visit its own block.
    visit(&mut node, 1, &host, T0 + 700);
    assert_eq!(drain(&mut node), [no_block(1, &host)]);

    // A block that is gone, although the peer has not heard so yet.
    node.received(ConnId(1), ClientToNode::Release, T0 + 800);
    visit(&mut node, 2, &host, T0 + 810);
    assert_eq!(drain(&mut node), [no_block(2, &host)]);
    assert_eq!(node.stats().visits, 0);
}

/// A box in the cell `cells` along x from cell (0, 0). A visitor at `VISITOR_AT` stands in cell
/// (2, 0), so it is told of the blocks in cells 0 to 4 along x and of none in cell 5.
fn bounds_in_cell(cells: i32) -> BlockBounds {
    bounds([cells * 64 + 12, 12], [10, 10])
}

#[test]
fn blocks_are_shown_and_visited_as_far_as_the_node_is_set_to_show_them_and_no_farther() {
    // Not the default of 2: no cell, one cell and three cells around a peer, along x and along z.
    for (reach, along_z) in [(0u16, false), (1, false), (3, false), (0, true), (1, true), (3, true)] {
        let what = format!("a view of {reach} cells, along {}", if along_z { "z" } else { "x" });
        let mut node = Node::new(NodeConfig { block_view_cells: reach, ..config() }, [7; 32]);
        let (host, walker) = (device(1), device(2));
        sign_in(&mut node, &host, 1, T0);
        sign_in(&mut node, &walker, 2, T0);
        // In the cell this many along the axis from cell (0, 0): a box, and a place to stand.
        let box_in = |cells: i32| if along_z { bounds([12, cells * 64 + 12], [10, 10]) } else { bounds_in_cell(cells) };
        let spot_in = |cells: i32| {
            let along = cells as f32 * 64.0 + 40.0;
            if along_z { [40.0, 0.0, along] } else { [along, 0.0, 40.0] }
        };
        let (edge, home) = (i32::from(reach), box_in(0));
        claim(&mut node, 1, home, T0);
        assert_eq!(drain(&mut node), [claimed(1, home)]);
        let told = || blocks(2, vec![block(&host, home)], vec![]);
        let gone = || blocks(2, vec![], vec![key(&host)]);

        // The host never says where it is, so interest introduces nobody and only the view of
        // blocks decides what the walker hears.
        let mut now = T0;
        let mut walk_to = |node: &mut Node, cells: i32| {
            now += 300;
            announce(node, 2, spot_in(cells), now);
            node.tick(now + 250);
            drain_blocks(node)
        };
        assert_eq!(walk_to(&mut node, edge + 1), [], "{what}: one cell beyond the view");
        assert_eq!(walk_to(&mut node, edge), [told()], "{what}: the last cell in view");
        assert_eq!(walk_to(&mut node, -edge), [], "{what}: the last cell in view on the other side");
        assert_eq!(walk_to(&mut node, -edge - 1), [gone()], "{what}: one cell beyond it");
        assert_eq!(walk_to(&mut node, -edge), [told()], "{what}: and back");

        // The host moves the block one cell farther from the walker, which is one too many. The
        // walker has not heard that yet, but where the block now stands it is not told of it.
        let away = box_in(1);
        claim(&mut node, 1, away, now + 300);
        visit(&mut node, 2, &host, now + 310);
        assert_eq!(drain(&mut node), [claimed(1, away), visit_refused(2, &host, VisitRefusal::NoBlock)], "{what}");
        node.tick(now + 550);
        assert_eq!(drain_blocks(&mut node), [gone()], "{what}");

        // Back at the edge of the walker's view the block is told again, and can be visited.
        claim(&mut node, 1, home, now + 600);
        node.tick(now + 850);
        assert_eq!(drain_blocks(&mut node), [claimed(1, home), told()], "{what}");
        visit(&mut node, 2, &host, now + 900);
        assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &walker)], "{what}");
        node.tick(now + 1_150);
        drain(&mut node);

        // And the visit ends as the walker steps out of that view.
        announce(&mut node, 2, spot_in(-edge - 1), now + 1_200);
        node.tick(now + 1_450);
        assert_eq!(drain_blocks(&mut node), [visitor_left(1, &walker), gone(), visit_ended(2, &host)], "{what}");
        assert_eq!(node.stats().visits, 0, "{what}");
    }
}

#[test]
fn a_visit_to_a_block_given_up_and_claimed_elsewhere_before_the_flush_is_granted_if_it_is_still_in_view() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);

    // The visitor was told of a block that is gone, and has not been told of the new one. But a
    // block is named by its host, and this host's block is where the visitor will be told of it.
    let near = bounds_in_cell(4);
    node.received(ConnId(1), ClientToNode::Release, t + 10);
    claim(&mut node, 1, near, t + 20);
    visit(&mut node, 2, &host, t + 30);
    assert_eq!(drain(&mut node), [claimed(1, near), visiting(2, &host), visitor_joined(1, &visitor)]);

    node.tick(t + 260);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            peers(1, vec![update(&visitor, false, false)], vec![]),
            blocks(2, vec![block(&host, near)], vec![]),
            peers(2, vec![update(&host, false, false)], vec![]),
        ]
    );
    assert_eq!(node.stats().visits, 1);
}

#[test]
fn a_visit_to_a_block_given_up_and_claimed_out_of_view_before_the_flush_is_refused() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);

    // The visitor has not heard that the block it was told of is gone. The host's new one is
    // where the visitor will never be told of it, so there is nothing for it to visit.
    let far = bounds_in_cell(5);
    node.received(ConnId(1), ClientToNode::Release, t + 10);
    claim(&mut node, 1, far, t + 20);
    visit(&mut node, 2, &host, t + 30);
    assert_eq!(drain(&mut node), [claimed(1, far), visit_refused(2, &host, VisitRefusal::NoBlock)]);
    assert_eq!(node.stats().visits, 0);

    // The flush has nobody to introduce and no visit to end.
    node.tick(t + 260);
    assert_eq!(drain(&mut node), [blocks(2, vec![], vec![key(&host)])]);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "only the sessions' expiry is waiting");
}

#[test]
fn a_visit_to_a_block_its_host_moved_out_of_view_before_the_flush_is_refused() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);

    // The claim never lapsed, and the visitor has been told of this host's block and not that it
    // is gone. But where the block now stands the visitor is not told of it.
    let far = bounds_in_cell(5);
    claim(&mut node, 1, far, t + 10);
    visit(&mut node, 2, &host, t + 20);
    assert_eq!(drain(&mut node), [claimed(1, far), visit_refused(2, &host, VisitRefusal::NoBlock)]);
    assert_eq!(node.stats().visits, 0);
    node.tick(t + 260);
    assert_eq!(drain(&mut node), [blocks(2, vec![], vec![key(&host)])]);

    // Moved back into view, it can be visited as soon as the visitor has been told of it again.
    let back = bounds_in_cell(4);
    claim(&mut node, 1, back, t + 300);
    visit(&mut node, 2, &host, t + 310);
    assert_eq!(drain(&mut node), [claimed(1, back), visit_refused(2, &host, VisitRefusal::NoBlock)]);
    node.tick(t + 550);
    assert_eq!(drain(&mut node), [blocks(2, vec![block(&host, back)], vec![])]);
    visit(&mut node, 2, &host, t + 600);
    assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &visitor)]);
}

#[test]
fn a_peer_that_is_a_visitor_is_answered_visiting_even_after_the_block_moved_out_of_its_view() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    // Until the flush ends the visit, the peer is a visitor, and that is all the answer says.
    let far = bounds_in_cell(5);
    claim(&mut node, 1, far, t + 300);
    visit(&mut node, 2, &host, t + 310);
    assert_eq!(drain(&mut node), [claimed(1, far), visiting(2, &host)]);
    assert_eq!(node.stats().visits, 1);

    node.tick(t + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            visitor_left(1, &visitor),
            peers(1, vec![], vec![key(&visitor)]),
            blocks(2, vec![], vec![key(&host)]),
            visit_ended(2, &host),
            peers(2, vec![], vec![key(&host)]),
        ]
    );
    visit(&mut node, 2, &host, t + 600);
    assert_eq!(drain(&mut node), [visit_refused(2, &host, VisitRefusal::NoBlock)]);
}

#[test]
fn the_visitor_cap_is_applied_in_the_order_visitors_arrive_and_nobody_is_turned_out() {
    let mut node = node();
    let (host, a, b, c) = (device(1), device(2), device(3), device(4));
    let (block_bounds, t) = block_in_view(&mut node, &host, &[&a, &b, &c], 2);
    let full = |conn| visit_refused(conn, &host, VisitRefusal::Full);

    visit(&mut node, 2, &host, t);
    visit(&mut node, 3, &host, t + 1);
    visit(&mut node, 4, &host, t + 2);
    assert_eq!(
        drain(&mut node),
        [visiting(2, &host), visitor_joined(1, &a), visiting(3, &host), visitor_joined(1, &b), full(4)]
    );
    assert_eq!(node.stats().visits, 2);

    // A visitor that is in already is not counted against itself.
    visit(&mut node, 3, &host, t + 3);
    assert_eq!(drain(&mut node), [visiting(3, &host)]);

    // When one leaves there is room again, for whoever asks first.
    leave(&mut node, 2, &host, t + 10);
    visit(&mut node, 4, &host, t + 11);
    visit(&mut node, 2, &host, t + 12);
    assert_eq!(drain(&mut node), [visitor_left(1, &a), visiting(4, &host), visitor_joined(1, &c), full(2)]);

    // A host that lowers its cap keeps the visitors it has, and takes no more until enough left.
    node.received(ConnId(1), ClientToNode::Claim { bounds: block_bounds, max_visitors: 1 }, t + 20);
    assert_eq!(drain(&mut node), [claimed(1, block_bounds)]);
    assert_eq!(node.stats().visits, 2);
    leave(&mut node, 3, &host, t + 30);
    visit(&mut node, 2, &host, t + 31);
    assert_eq!(drain(&mut node), [visitor_left(1, &b), full(2)]);

    // A cap of zero admits nobody.
    node.received(ConnId(1), ClientToNode::Claim { bounds: block_bounds, max_visitors: 0 }, t + 40);
    leave(&mut node, 4, &host, t + 41);
    visit(&mut node, 4, &host, t + 42);
    assert_eq!(drain(&mut node), [claimed(1, block_bounds), visitor_left(1, &c), full(4)]);
}

#[test]
fn who_comes_and_goes_without_end_is_refused_before_the_hosts_writer_is_full() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);
    let mut told = 0;
    let mut refused = 0;
    for _ in 0..2000 {
        visit(&mut node, 2, &host, t + 10);
        leave(&mut node, 2, &host, t + 10);
        for output in drain(&mut node) {
            told += usize::from(matches!(output, NodeOutput::Send { conn: ConnId(1), .. }));
            refused += usize::from(output == visit_refused(2, &host, VisitRefusal::TooMany));
        }
    }
    // The host is told of each visit twice, as it begins and as it ends.
    assert_eq!((told, refused), (2 * 32, 2000 - 32));
    // A moment later the visitor may come in again.
    visit(&mut node, 2, &host, t + 100);
    assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &visitor)]);
}

#[test]
fn a_peer_visits_at_most_the_protocols_number_of_blocks_at_once() {
    let mut node = node();
    let visitor = device(100);
    sign_in(&mut node, &visitor, 100, T0);
    announce(&mut node, 100, VISITOR_AT, T0);
    // One more block than a peer may visit, in a grid in cell (0, 0). The last admits nobody.
    let hosts: Vec<DeviceIdentity> = (1..=MAX_VISITS as u8 + 1).map(device).collect();
    for (n, host) in hosts.iter().enumerate() {
        let conn = n as u64 + 1;
        sign_in(&mut node, host, conn, T0);
        let b = bounds([12 + 20 * (n as i32 % 4), 12 + 20 * (n as i32 / 4)], [10, 10]);
        let max_visitors = if n == MAX_VISITS { 0 } else { 16 };
        node.received(ConnId(conn), ClientToNode::Claim { bounds: b, max_visitors }, T0);
        assert_eq!(drain(&mut node), [claimed(conn, b)]);
    }
    node.tick(T0 + 250);
    drain(&mut node);

    for host in &hosts[..MAX_VISITS] {
        visit(&mut node, 100, host, T0 + 300);
    }
    assert_eq!(node.stats().visits, MAX_VISITS);
    drain(&mut node);

    // Too many comes before full.
    visit(&mut node, 100, &hosts[MAX_VISITS], T0 + 400);
    assert_eq!(drain(&mut node), [visit_refused(100, &hosts[MAX_VISITS], VisitRefusal::TooMany)]);
    leave(&mut node, 100, &hosts[0], T0 + 500);
    visit(&mut node, 100, &hosts[MAX_VISITS], T0 + 510);
    assert_eq!(
        drain(&mut node),
        [visitor_left(1, &visitor), visit_refused(100, &hosts[MAX_VISITS], VisitRefusal::Full)]
    );
}

#[test]
fn a_visit_ends_with_the_claim_and_the_visitor_is_told_at_once() {
    for ending in 0..3 {
        let mut node = node();
        let (host, visitor) = (device(1), device(2));
        let (b, t) = block_in_view(&mut node, &host, &[&visitor], 16);
        visit(&mut node, 2, &host, t);
        node.tick(t + 250);
        drain(&mut node);

        match ending {
            0 => node.received(ConnId(1), ClientToNode::Release, t + 300),
            1 => node.disconnected(ConnId(1), t + 300),
            _ => {
                // Given up and claimed again before the flush: a new claim has no visitors.
                node.received(ConnId(1), ClientToNode::Release, t + 300);
                claim(&mut node, 1, b, t + 301);
            }
        }
        let mut expected = vec![visit_ended(2, &host)];
        expected.extend((ending == 2).then(|| claimed(1, b)));
        assert_eq!(drain(&mut node), expected, "ending {ending}");
        assert_eq!(node.stats().visits, 0, "ending {ending}");

        node.tick(t + 550);
        let after = by_conn(drain(&mut node));
        match ending {
            0 => assert_eq!(
                after,
                [
                    peers(1, vec![], vec![key(&visitor)]),
                    blocks(2, vec![], vec![key(&host)]),
                    peers(2, vec![], vec![key(&host)])
                ]
            ),
            1 => assert_eq!(after, [blocks(2, vec![], vec![key(&host)]), peers(2, vec![], vec![key(&host)])]),
            // The block is as the visitor was told, so it hears nothing of it and may ask again.
            _ => {
                assert_eq!(after, [peers(1, vec![], vec![key(&visitor)]), peers(2, vec![], vec![key(&host)])]);
                visit(&mut node, 2, &host, t + 600);
                assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &visitor)]);
            }
        }
    }
}

#[test]
fn a_visit_ends_with_the_visitors_session_and_the_host_is_told_at_once() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 1);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    node.disconnected(ConnId(2), t + 300);
    assert_eq!(drain(&mut node), [visitor_left(1, &visitor)]);
    assert_eq!(node.stats().visits, 0);
    node.tick(t + 550);
    assert_eq!(drain(&mut node), [peers(1, vec![], vec![key(&visitor)])]);

    // Its place is free.
    let next = device(3);
    sign_in(&mut node, &next, 3, t + 600);
    announce(&mut node, 3, VISITOR_AT, t + 600);
    node.tick(t + 850);
    drain(&mut node);
    visit(&mut node, 3, &host, t + 900);
    assert_eq!(drain(&mut node), [visiting(3, &host), visitor_joined(1, &next)]);
}

#[test]
fn a_visit_ends_when_the_visitor_walks_out_of_view_of_the_block() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    // Three cells from the block's cell is out of view. The visit and the introduction that
    // rested on it end at the same flush, the visit first.
    announce(&mut node, 2, [3.0 * 64.0 + 1.0, 0.0, 10.0], t + 300);
    node.tick(t + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            visitor_left(1, &visitor),
            peers(1, vec![], vec![key(&visitor)]),
            blocks(2, vec![], vec![key(&host)]),
            visit_ended(2, &host),
            peers(2, vec![], vec![key(&host)]),
        ]
    );
    assert_eq!(node.stats().visits, 0);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "no further flush is due");
}

#[test]
fn a_visit_that_ends_at_the_flush_that_would_have_introduced_it_introduces_nobody() {
    for cause in 0..2 {
        let mut node = node();
        let (host, visitor) = (device(1), device(2));
        let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);
        visit(&mut node, 2, &host, t + 10);
        assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &visitor)]);

        // Before the flush the block leaves the visitor's view: its host moves it away, or the
        // visitor walks off.
        match cause {
            0 => claim(&mut node, 1, bounds_in_cell(5), t + 20),
            _ => announce(&mut node, 2, [-2.0 * 64.0 - 1.0, 0.0, 10.0], t + 20),
        }
        drain(&mut node);

        // Interest selects neither for the other, so with the visit over there is nobody to
        // introduce, and nothing is left for a later flush to take back.
        node.tick(t + 260);
        assert_eq!(
            by_conn(drain(&mut node)),
            [visitor_left(1, &visitor), blocks(2, vec![], vec![key(&host)]), visit_ended(2, &host)],
            "cause {cause}"
        );
        assert_eq!(node.stats().visits, 0, "cause {cause}");
        assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "cause {cause}: no further flush is due");
        send_signal(&mut node, 2, &host, &signal(&visitor, &host, 1, b"offer".to_vec()), t + 300);
        assert_eq!(drain(&mut node), [], "cause {cause}");
    }
}

#[test]
fn a_visit_carries_over_when_the_host_changes_its_claim() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    let moved = bounds([70, 12], [20, 10]);
    claim(&mut node, 1, moved, t + 300);
    assert_eq!(drain(&mut node), [claimed(1, moved)]);
    node.tick(t + 550);
    assert_eq!(drain(&mut node), [blocks(2, vec![block(&host, moved)], vec![])]);
    assert_eq!(node.stats().visits, 1);
    visit(&mut node, 2, &host, t + 600);
    assert_eq!(drain(&mut node), [visiting(2, &host)]);
}

#[test]
fn a_visit_ends_when_the_host_moves_its_block_out_of_the_visitors_view() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    // Two cells from where the visitor stands is in its view still, so the visit carries over.
    let near = bounds_in_cell(4);
    claim(&mut node, 1, near, t + 300);
    node.tick(t + 550);
    assert_eq!(drain(&mut node), [claimed(1, near), blocks(2, vec![block(&host, near)], vec![])]);
    assert_eq!(node.stats().visits, 1);

    // Three cells is not. The visitor is no longer told of the block, and a visit lasts only
    // while it is, whichever of the two moved.
    let far = bounds_in_cell(5);
    claim(&mut node, 1, far, t + 600);
    assert_eq!(drain(&mut node), [claimed(1, far)]);
    assert_eq!(node.stats().visits, 1, "the visit ends at the flush, when the visitor is told");
    node.tick(t + 850);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            visitor_left(1, &visitor),
            peers(1, vec![], vec![key(&visitor)]),
            blocks(2, vec![], vec![key(&host)]),
            visit_ended(2, &host),
            peers(2, vec![], vec![key(&host)]),
        ]
    );
    assert_eq!(node.stats().visits, 0);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "no further flush is due");

    // The two are strangers to the node again.
    send_signal(&mut node, 2, &host, &signal(&visitor, &host, 1, b"offer".to_vec()), t + 900);
    assert_eq!(drain(&mut node), []);
}

#[test]
fn a_block_moved_out_of_view_is_gone_for_the_peers_it_left_behind_and_their_visits_end() {
    let mut node = node();
    let (host, visitor, viewer) = (device(1), device(2), device(3));
    let (b, t) = block_in_view(&mut node, &host, &[&visitor, &viewer], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    // The two stand in cells (2, 0) and (2, 1). Ten cells along is far out of their view, and of
    // the view of anybody who could see where the block was.
    let far = bounds_in_cell(10);
    claim(&mut node, 1, far, t + 300);
    assert_eq!(drain(&mut node), [claimed(1, far)]);
    node.tick(t + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            visitor_left(1, &visitor),
            peers(1, vec![], vec![key(&visitor)]),
            blocks(2, vec![], vec![key(&host)]),
            visit_ended(2, &host),
            peers(2, vec![], vec![key(&host)]),
            blocks(3, vec![], vec![key(&host)]),
        ]
    );
    assert_eq!(node.stats().visits, 0);

    // The ground it left is free, and nobody there is told of a block that is not there.
    claim(&mut node, 2, b, t + 600);
    assert_eq!(drain(&mut node), [claimed(2, b)]);
    node.tick(t + 850);
    assert_eq!(
        drain_blocks(&mut node),
        [blocks(1, vec![block(&visitor, b)], vec![]), blocks(3, vec![block(&visitor, b)], vec![])]
    );
}

#[test]
fn a_visitor_whose_blocks_all_move_away_at_one_flush_hears_one_blocks_message_and_then_each_visit_ended() {
    let mut node = node();
    let (first, second, visitor) = (device(1), device(2), device(3));
    sign_in(&mut node, &first, 1, T0);
    sign_in(&mut node, &second, 2, T0);
    sign_in(&mut node, &visitor, 3, T0);
    announce(&mut node, 3, VISITOR_AT, T0);
    claim(&mut node, 1, bounds_in_cell(0), T0);
    claim(&mut node, 2, bounds_in_cell(1), T0);
    node.tick(T0 + 250);
    visit(&mut node, 3, &first, T0 + 300);
    visit(&mut node, 3, &second, T0 + 300);
    node.tick(T0 + 550);
    drain(&mut node);
    assert_eq!(node.stats().visits, 2);

    claim(&mut node, 1, bounds_in_cell(10), T0 + 600);
    claim(&mut node, 2, bounds_in_cell(11), T0 + 610);
    drain(&mut node);
    node.tick(T0 + 850);
    let mut hosts = vec![key(&first), key(&second)];
    hosts.sort();
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            visitor_left(1, &visitor),
            peers(1, vec![], vec![key(&visitor)]),
            visitor_left(2, &visitor),
            peers(2, vec![], vec![key(&visitor)]),
            blocks(3, vec![], hosts.clone()),
            send(3, NodeToClient::VisitEnded { host: hosts[0] }),
            send(3, NodeToClient::VisitEnded { host: hosts[1] }),
            peers(3, vec![], hosts),
        ]
    );
    assert_eq!(node.stats().visits, 0);
    assert_eq!(node.next_deadline_ms(), Some(T0 + 10_000), "no further flush is due");
}

#[test]
fn two_hosts_that_visit_each_other_stay_introduced_until_both_visits_are_over() {
    let mut node = node();
    let (a, b) = (device(1), device(2));
    sign_in(&mut node, &a, 1, T0);
    sign_in(&mut node, &b, 2, T0);
    // 140 m apart: each in view of the other's cell, and neither selected for the other.
    announce(&mut node, 1, HOST_AT, T0);
    announce(&mut node, 2, VISITOR_AT, T0);
    let (of_a, of_b) = (bounds_in_cell(0), bounds_in_cell(2));
    claim(&mut node, 1, of_a, T0);
    claim(&mut node, 2, of_b, T0);
    assert_eq!(drain(&mut node), [claimed(1, of_a), claimed(2, of_b)]);
    node.tick(T0 + 250);
    assert_eq!(
        by_conn(drain(&mut node)),
        [blocks(1, vec![block(&b, of_b)], vec![]), blocks(2, vec![block(&a, of_a)], vec![])]
    );

    visit(&mut node, 1, &b, T0 + 300);
    visit(&mut node, 2, &a, T0 + 310);
    assert_eq!(drain(&mut node), [visiting(1, &b), visitor_joined(2, &a), visiting(2, &a), visitor_joined(1, &b)]);
    assert_eq!(node.stats().visits, 2);
    node.tick(T0 + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [peers(1, vec![update(&b, false, false)], vec![]), peers(2, vec![update(&a, false, false)], vec![])]
    );

    // One visit ends. The other still keeps the two introduced, so neither hears anything more.
    leave(&mut node, 1, &b, T0 + 600);
    assert_eq!(drain(&mut node), [visitor_left(2, &a)]);
    assert_eq!(node.stats().visits, 1);
    node.tick(T0 + 850);
    assert_eq!(drain(&mut node), []);
    let hello = signal(&a, &b, 1, b"offer".to_vec());
    send_signal(&mut node, 1, &b, &hello, T0 + 900);
    assert_eq!(drain(&mut node), [send(2, NodeToClient::Signal { from: key(&a), signal: hello })]);

    // With the second visit over, so is the introduction.
    leave(&mut node, 2, &a, T0 + 1_000);
    assert_eq!(drain(&mut node), [visitor_left(1, &b)]);
    assert_eq!(node.stats().visits, 0);
    node.tick(T0 + 1_250);
    assert_eq!(by_conn(drain(&mut node)), [peers(1, vec![], vec![key(&b)]), peers(2, vec![], vec![key(&a)])]);
}

#[test]
fn a_visitor_of_a_host_that_signed_in_again_and_claimed_again_before_the_flush_is_introduced_afresh() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    let (b, t) = block_in_view(&mut node, &host, &[&visitor], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    drain(&mut node);

    // The host's device restarts and claims its ground again, and the visitor asks again, all
    // within one flush interval. The visit ended with the old session; the new one is granted
    // because the host's block stands where the visitor was told of it.
    let nonce = connect(&mut node, 3, t + 300);
    node.received(ConnId(3), auth(&host, node_id(), nonce), t + 300);
    claim(&mut node, 3, b, t + 310);
    visit(&mut node, 2, &host, t + 320);
    assert_eq!(
        drain(&mut node),
        [
            visit_ended(2, &host),
            bye(1, ByeReason::Replaced),
            close(1),
            send(3, NodeToClient::Welcome(config().session)),
            told_of_avatars(3),
            claimed(3, b),
            visiting(2, &host),
            visitor_joined(3, &visitor),
        ]
    );

    // The visitor must close its link to the old session before it opens one to the new. The
    // block is as the visitor was told, so nothing is said of it.
    node.tick(t + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [
            peers(2, vec![], vec![key(&host)]),
            peers(2, vec![update(&host, false, false)], vec![]),
            peers(3, vec![update(&visitor, false, false)], vec![]),
        ]
    );
}

#[test]
fn a_visitor_is_introduced_to_a_host_that_has_never_said_where_it_is() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    sign_in(&mut node, &host, 1, T0);
    sign_in(&mut node, &visitor, 2, T0);
    announce(&mut node, 2, VISITOR_AT, T0);
    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, T0);
    node.tick(T0 + 250);
    assert_eq!(drain(&mut node), [claimed(1, b), blocks(2, vec![block(&host, b)], vec![])]);

    visit(&mut node, 2, &host, T0 + 300);
    assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &visitor)]);
    node.tick(T0 + 550);
    assert_eq!(
        by_conn(drain(&mut node)),
        [peers(1, vec![update(&visitor, false, false)], vec![]), peers(2, vec![update(&host, false, false)], vec![])]
    );
    let hello = signal(&visitor, &host, 1, b"offer".to_vec());
    send_signal(&mut node, 2, &host, &hello, T0 + 600);
    assert_eq!(drain(&mut node), [send(1, NodeToClient::Signal { from: key(&visitor), signal: hello })]);

    // The host's first announce, far from the visitor, changes nothing between the two.
    announce(&mut node, 1, [10.0, 0.0, 5_000.0], T0 + 700);
    node.tick(T0 + 950);
    assert_eq!(drain(&mut node), []);
}

#[test]
fn a_block_whose_host_never_said_where_it_is_ends_with_the_hosts_session_too() {
    for ending in 0..3 {
        let mut node = node();
        let (host, visitor) = (device(1), device(2));
        sign_in(&mut node, &host, 1, T0);
        sign_in(&mut node, &visitor, 2, T0);
        announce(&mut node, 2, VISITOR_AT, T0);
        let b = bounds([12, 12], [10, 10]);
        claim(&mut node, 1, b, T0);
        node.tick(T0 + 250);
        visit(&mut node, 2, &host, T0 + 300);
        node.tick(T0 + 550);
        drain(&mut node);

        let mut now = T0 + 600;
        match ending {
            0 => node.received(ConnId(1), ClientToNode::Bye, now),
            1 => node.disconnected(ConnId(1), now),
            _ => {
                // Only the visitor keeps announcing. The host, which has sent no announce at all,
                // expires one `session_ttl_ms` after it signed in, and not a moment sooner.
                announce(&mut node, 2, VISITOR_AT, T0 + 5_000);
                node.tick(T0 + 9_999);
                assert_eq!(drain(&mut node), []);
                assert_eq!((node.stats().blocks, node.stats().visits), (1, 1));
                now = T0 + 10_000;
                node.tick(now);
            }
        }
        let mut expected = vec![visit_ended(2, &host)];
        match ending {
            0 => expected.push(close(1)),
            1 => {}
            _ => expected.extend([bye(1, ByeReason::Expired), close(1)]),
        }
        assert_eq!(drain(&mut node), expected, "ending {ending}");
        assert_eq!((node.stats().blocks, node.stats().visits), (0, 0), "ending {ending}");
        node.tick(now + 250);
        assert_eq!(
            drain(&mut node),
            [blocks(2, vec![], vec![key(&host)]), peers(2, vec![], vec![key(&host)])],
            "ending {ending}"
        );
        claim(&mut node, 2, b, now + 300);
        assert_eq!(drain(&mut node), [claimed(2, b)], "ending {ending}");
    }
}

#[test]
fn a_visit_keeps_two_peers_introduced_when_interest_no_longer_selects_them() {
    let mut node = node();
    let (host, visitor) = (device(1), device(2));
    // 42 m apart: selected for each other.
    let t = host_and_viewer(&mut node, &host, &visitor);
    let b = bounds([12, 12], [10, 10]);
    claim(&mut node, 1, b, t);
    node.tick(t + 250);
    drain(&mut node);

    // They are introduced already, so the visit changes nothing in what they are told.
    visit(&mut node, 2, &host, t + 300);
    assert_eq!(drain(&mut node), [visiting(2, &host), visitor_joined(1, &visitor)]);
    node.tick(t + 550);
    assert_eq!(drain(&mut node), []);

    // The host walks off. Without the visit the two would hear `gone`; with it only the flags go.
    announce(&mut node, 1, [10.0, 0.0, 5_000.0], t + 600);
    node.tick(t + 850);
    assert_eq!(
        by_conn(drain(&mut node)),
        [peers(1, vec![update(&visitor, false, false)], vec![]), peers(2, vec![update(&host, false, false)], vec![])]
    );

    // And once the visit is over, so is the introduction.
    leave(&mut node, 2, &host, t + 900);
    assert_eq!(drain(&mut node), [visitor_left(1, &visitor)]);
    node.tick(t + 1_150);
    assert_eq!(by_conn(drain(&mut node)), [peers(1, vec![], vec![key(&visitor)]), peers(2, vec![], vec![key(&host)])]);
}

#[test]
fn a_node_that_everybody_has_left_holds_nothing() {
    let mut node = node();
    let (host, visitor, walker) = (device(1), device(2), device(3));
    let (_, t) = block_in_view(&mut node, &host, &[&visitor, &walker], 16);
    visit(&mut node, 2, &host, t);
    node.tick(t + 250);
    // One walks through a few cells first, so it has stood in more than one.
    announce(&mut node, 3, [300.0, 0.0, 300.0], t + 300);
    node.tick(t + 550);

    node.disconnected(ConnId(2), t + 600);
    node.received(ConnId(3), ClientToNode::Bye, t + 600);
    node.received(ConnId(1), ClientToNode::Bye, t + 600);
    node.tick(t + 850);
    drain(&mut node);

    assert_eq!(node.stats(), NodeStats::default());
    assert_eq!(node.next_deadline_ms(), None);
    assert_eq!(node.interest.len(), 0);
    assert!(node.members.is_empty() && node.expiries.is_empty() && node.auth_deadlines.is_empty());
    assert!(node.alives.is_empty());
    assert!(node.moved.is_empty() && node.touched.is_empty() && node.changed_hosts.is_empty());
    assert!(node.watchers.is_empty(), "peers still listed as standing in a cell: {:?}", node.watchers);
    assert!(node.visitors.is_empty());
}

#[test]
fn a_visit_before_signing_in_closes_the_connection() {
    let mut node = node();
    connect(&mut node, 1, T0);
    visit(&mut node, 1, &device(2), T0);
    assert_eq!(drain(&mut node), [close(1)]);
}

// ---------------------------------------------------------------------------------------------
// Message packing
// ---------------------------------------------------------------------------------------------

/// A made-up key; `peers_messages` never checks that keys are real.
fn fake_key(n: u32) -> PeerKey {
    let mut bytes = [0xff; 32];
    bytes[..4].copy_from_slice(&n.to_be_bytes());
    mv_identity::DevicePublicKey(Bytes32(bytes))
}

fn fake_update(n: u32) -> PeerUpdate {
    PeerUpdate { peer: fake_key(n), identity: IdentityId(Bytes32([0xff; 32])), receive: true, send: true }
}

#[test]
fn a_long_list_of_peers_is_split_into_messages_that_fit_the_size_limit() {
    assert_eq!(peers_messages(vec![], vec![], vec![]), []);

    let full: Vec<PeerUpdate> = (0..MAX_PEERS_ENTRIES as u32).map(fake_update).collect();
    let one = peers_messages(full.clone(), vec![], vec![]);
    assert_eq!(one, [NodeToClient::Peers { updates: full, gone: vec![] }]);
    assert!(one[0].encode().len() <= MAX_NODE_MESSAGE_LEN);

    let updates: Vec<PeerUpdate> = (0..2_000).map(fake_update).collect();
    let gone: Vec<PeerKey> = (5_000..6_000).map(fake_key).collect();
    let messages = peers_messages(updates.clone(), gone.clone(), vec![]);
    assert!(messages.len() > 1);
    let (mut updates_seen, mut gone_seen) = (Vec::new(), Vec::new());
    for message in messages {
        assert!(message.encode().len() <= MAX_NODE_MESSAGE_LEN);
        let NodeToClient::Peers { updates, gone } = message else { unreachable!() };
        updates_seen.extend(updates);
        gone_seen.extend(gone);
    }
    assert_eq!((updates_seen, gone_seen), (updates, gone));
}

#[test]
fn a_peer_that_is_both_gone_and_new_is_gone_in_an_earlier_message() {
    let messages = peers_messages(vec![fake_update(1), fake_update(2)], vec![fake_key(2), fake_key(3)], vec![]);
    assert_eq!(
        messages,
        [
            NodeToClient::Peers { updates: vec![], gone: vec![fake_key(2), fake_key(3)] },
            NodeToClient::Peers { updates: vec![fake_update(1), fake_update(2)], gone: vec![] },
        ]
    );
}

#[test]
fn a_long_list_of_blocks_is_split_into_messages_that_fit_the_size_limit() {
    assert_eq!(blocks_messages(vec![], vec![]), []);

    // The largest a block encodes to: every number at the far end of its range.
    let fake_block = |n: u32| Block {
        host: fake_key(n),
        owner: IdentityId(Bytes32([0xff; 32])),
        bounds: BlockBounds { min: [i32::MIN, i32::MIN], size: [u16::MAX, u16::MAX], height: u16::MAX },
        max_visitors: u16::MAX,
    };
    let full: Vec<Block> = (0..MAX_BLOCKS_ENTRIES as u32).map(fake_block).collect();
    let one = blocks_messages(full.clone(), vec![]);
    assert_eq!(one, [NodeToClient::Blocks { updates: full, gone: vec![] }]);
    assert!(one[0].encode().len() <= MAX_NODE_MESSAGE_LEN);

    let updates: Vec<Block> = (0..1_500).map(fake_block).collect();
    let gone: Vec<PeerKey> = (5_000..6_000).map(fake_key).collect();
    let messages = blocks_messages(updates.clone(), gone.clone());
    assert!(messages.len() > 1);
    let (mut updates_seen, mut gone_seen) = (Vec::new(), Vec::new());
    for message in messages {
        assert!(message.encode().len() <= MAX_NODE_MESSAGE_LEN);
        let NodeToClient::Blocks { updates, gone } = message else { unreachable!() };
        assert!(updates_seen.is_empty() || gone.is_empty(), "gone hosts come first");
        updates_seen.extend(updates);
        gone_seen.extend(gone);
    }
    assert_eq!((updates_seen, gone_seen), (updates, gone));
}

// ---------------------------------------------------------------------------------------------
// Many peers
// ---------------------------------------------------------------------------------------------

/// A small repeatable random stream (SplitMix64).
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// A whole number below `n`.
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }

    /// A number between `-range` and `range`.
    fn spread(&mut self, range: f32) -> f32 {
        (self.below(2_001) as f32 / 1_000.0 - 1.0) * range
    }
}

/// What a simulated client knows about one peer it was told of.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Known {
    receive: bool,
    send: bool,
    /// The connection the peer was signed in on when this client first heard of it.
    session: u64,
}

/// A simulated client: enough of the peer's side to follow what the node tells it. Everything
/// below `position` is what it believes of its session, from the messages it got and the ones it
/// sent, and is forgotten with the session.
struct Client {
    device: DeviceIdentity,
    /// What it says in `Speaks`, if it says anything: a peer says it once per session, right after `Welcome`.
    says: Option<Versions>,
    /// The versions it was told of in a `Versions` whose `Peers` has not come yet.
    told: BTreeMap<PeerKey, u16>,
    /// When it was last sent anything.
    heard_ms: u64,
    /// Its connection while it is signed in.
    conn: Option<u64>,
    position: Vec3,
    /// The cell of the last position it announced before the latest flush: where the node takes
    /// it to stand.
    cell: Option<Cell>,
    /// Whether it has announced since it signed in.
    announced: bool,
    /// The peers it has been introduced to, as it understands the `Peers` messages so far.
    view: BTreeMap<PeerKey, Known>,
    /// The block it holds: its last claim that was answered `Claimed`, unless it released it.
    claim: Option<Block>,
    /// The visitor cap in the last claim it sent, which `Claimed` does not repeat.
    asked_max_visitors: u16,
    /// The blocks it has been told of, as it understands the `Blocks` messages so far.
    blocks: BTreeMap<PeerKey, Block>,
    /// The hosts it visits: answered `Visiting`, and neither left nor told `VisitEnded` since.
    visiting: BTreeSet<PeerKey>,
    /// The visitors of its own block, from `VisitorJoined` and `VisitorLeft`.
    visitors: BTreeSet<PeerKey>,
}

impl Client {
    /// What it speaks with other peers.
    fn speaks(&self) -> Versions {
        self.says.unwrap_or(Versions { newest: 1, oldest: 1 })
    }

    /// Its session is over: it holds no connection and believes nothing.
    fn forget(&mut self) {
        assert!(self.told.is_empty(), "Versions without the Peers it belongs to");
        self.conn = None;
        self.cell = None;
        self.announced = false;
        self.view.clear();
        self.claim = None;
        self.blocks.clear();
        self.visiting.clear();
        self.visitors.clear();
    }
}

/// How long the crowd's node leaves a session without a message.
const CROWD_ALIVE_MS: u32 = 1_000;

/// A node with a crowd of simulated clients that speak several versions and wander, claim ground, visit each
/// other's blocks, leave and come back.
struct Crowd {
    node: Node,
    clients: Vec<Client>,
    rng: Rng,
    now: u64,
    next_conn: u64,
    nonces: BTreeMap<u64, Bytes32>,
    /// Connections that are over: the node closed them, or was told they dropped.
    closed: BTreeSet<u64>,
    /// The answer the protocol gives to the claim or visit just sent, and the connection it is
    /// due on, until it arrives.
    awaited: Option<(u64, NodeToClient)>,
    /// Whether the node is being ticked at a time a flush is due.
    flushing: bool,
    /// Every output so far, encoded, for comparing runs.
    transcript: Vec<Vec<u8>>,
    /// How often each kind of thing happened, to show the run exercised them.
    seen: BTreeMap<&'static str, usize>,
}

impl Crowd {
    fn new(node_seed: [u8; 32], walk_seed: u64, clients: u8) -> Self {
        let interest = InterestConfig { max_selected: 3, max_observers: 5, ..interest_config() };
        let root = RootKey::from_seed(&[42; 32]);
        let clients = (0..clients)
            .map(|n| {
                let says = match n % 5 {
                    0 | 1 => None,
                    2 => Some(Versions { newest: 2, oldest: 2 }),
                    _ => Some(Versions { newest: 2, oldest: 1 }),
                };
                Client {
                    // A few devices share one person, the rest are a person each.
                    device: if n < 3 { root.device(&[n; 32], u64::MAX) } else { device(n) },
                    says,
                    told: BTreeMap::new(),
                    heard_ms: 0,
                    conn: None,
                    position: [0.0; 3],
                    cell: None,
                    announced: false,
                    view: BTreeMap::new(),
                    claim: None,
                    asked_max_visitors: 0,
                    blocks: BTreeMap::new(),
                    visiting: BTreeSet::new(),
                    visitors: BTreeSet::new(),
                }
            })
            .collect();
        Self {
            node: Node::new(NodeConfig { interest, alive_interval_ms: CROWD_ALIVE_MS, ..config() }, node_seed),
            clients,
            rng: Rng(walk_seed),
            now: T0,
            next_conn: 1,
            nonces: BTreeMap::new(),
            closed: BTreeSet::new(),
            awaited: None,
            flushing: false,
            transcript: Vec::new(),
            seen: BTreeMap::new(),
        }
    }

    fn client_on(&self, conn: u64) -> Option<usize> {
        self.clients.iter().position(|client| client.conn == Some(conn))
    }

    fn client_with(&self, peer: PeerKey) -> usize {
        self.clients.iter().position(|client| key(&client.device) == peer).expect("a key the node made up")
    }

    /// Notes that one more of `what` happened.
    fn tally(&mut self, what: &'static str) {
        *self.seen.entry(what).or_default() += 1;
    }

    /// How often `what` happened.
    fn seen(&self, what: &str) -> usize {
        self.seen.get(what).copied().unwrap_or(0)
    }

    /// Whether a peer standing in `from` is to be told of a block in this box: whether the box reaches into
    /// the square of cells around it.
    fn in_view(&self, from: Cell, bounds: &BlockBounds) -> bool {
        let reach = i32::from(self.node.config().block_view_cells);
        let overlap = |axis: usize, middle: i32| {
            let (low, high) = ((middle - reach) * CELL_SIZE_M, (middle + reach + 1) * CELL_SIZE_M);
            bounds.min[axis] < high && bounds.min[axis] + i32::from(bounds.size[axis]) > low
        };
        overlap(0, from.x) && overlap(1, from.z)
    }

    /// Whether `visitor` visits `host`'s block, by the visitor's account.
    fn visits(&self, visitor: PeerKey, host: PeerKey) -> bool {
        self.clients[self.client_with(visitor)].visiting.contains(&host)
    }

    /// Delivers everything the node has output to the clients.
    fn pump(&mut self) {
        while let Some(output) = self.node.poll_output() {
            let (conn, message) = match &output {
                NodeOutput::Send { conn, message } => {
                    self.transcript.push([&conn.0.to_le_bytes()[..], &message.encode()].concat());
                    (conn.0, Some(message.clone()))
                }
                NodeOutput::Close { conn } => {
                    self.transcript.push(conn.0.to_le_bytes().to_vec());
                    (conn.0, None)
                }
            };
            assert!(!self.closed.contains(&conn), "an output for connection {conn} after it was closed");
            let on = self.client_on(conn);
            let Some(message) = message else {
                self.closed.insert(conn);
                if let Some(index) = on {
                    self.clients[index].forget();
                }
                continue;
            };
            // Only these are sent to a connection that is not signed in, or is no longer.
            match message {
                NodeToClient::Challenge { nonce, .. } => {
                    self.nonces.insert(conn, nonce);
                    continue;
                }
                NodeToClient::Welcome(_) | NodeToClient::Avatars(_) | NodeToClient::Bye(_) => continue,
                _ => {}
            }
            let index = on.unwrap_or_else(|| panic!("{message:?} for a connection that is not signed in"));
            let me = key(&self.clients[index].device);
            let quiet_ms = self.now - std::mem::replace(&mut self.clients[index].heard_ms, self.now);
            match message {
                NodeToClient::Alive => {
                    assert!(quiet_ms >= CROWD_ALIVE_MS.into(), "a sign of life {quiet_ms} ms after a message");
                    self.tally("signs of life");
                }
                NodeToClient::Versions { peers } => {
                    assert!(!peers.is_empty() && self.clients[index].told.is_empty());
                    for other in peers {
                        assert_ne!(other.version, self.clients[index].speaks().newest, "told of its own version");
                        self.clients[index].told.insert(other.peer, other.version);
                        self.tally("versions told");
                    }
                }
                NodeToClient::Peers { updates, gone } => {
                    assert!(!updates.is_empty() || !gone.is_empty(), "an empty Peers message");
                    assert!(updates.is_sorted_by_key(|update| update.peer) && gone.is_sorted());
                    for update in updates {
                        if !update.receive && !update.send {
                            let visit = self.visits(me, update.peer) || self.visits(update.peer, me);
                            assert!(visit, "an update with both flags false for two peers that no visit joins");
                            self.tally("introductions for a visit alone");
                        }
                        let other = self.client_with(update.peer);
                        assert_eq!(update.identity, self.clients[other].device.id());
                        let session = self.clients[other].conn.expect("introduced to a peer that is not signed in");
                        let known = Known { receive: update.receive, send: update.send, session };
                        match self.clients[index].view.insert(update.peer, known) {
                            None => {
                                let mine = self.clients[index].speaks();
                                let told = self.clients[index].told.remove(&update.peer);
                                let theirs = self.clients[other].speaks();
                                assert!(mine.compatible(theirs), "introduced to a peer it cannot speak with");
                                assert_eq!(told.unwrap_or(mine.newest), theirs.newest);
                                self.tally("introductions");
                            }
                            Some(old) => {
                                assert_ne!((old.receive, old.send), (known.receive, known.send), "a repeated update");
                                assert_eq!(old.session, session, "a new session was introduced without gone first");
                            }
                        }
                    }
                    for peer in gone {
                        assert!(self.clients[index].view.remove(&peer).is_some(), "gone for a peer never introduced");
                        self.tally("partings");
                    }
                    assert!(self.clients[index].told.is_empty(), "told the version of a peer it is not introduced to");
                }
                NodeToClient::Blocks { updates, gone } => {
                    assert!(!updates.is_empty() || !gone.is_empty(), "an empty Blocks message");
                    assert!(updates.is_sorted_by_key(|block| block.host) && gone.is_sorted());
                    assert!(updates.iter().all(|block| !gone.contains(&block.host)), "a block both new and gone");
                    for block in updates {
                        assert_ne!(block.host, me, "told of its own block");
                        let old = self.clients[index].blocks.insert(block.host, block);
                        assert_ne!(old, Some(block), "a repeated block");
                        self.tally(if old.is_some() { "blocks changed" } else { "blocks told" });
                    }
                    for host in gone {
                        assert!(self.clients[index].blocks.remove(&host).is_some(), "gone for a block never told of");
                        self.tally("blocks gone");
                    }
                }
                NodeToClient::Claimed { bounds } => {
                    assert_eq!(self.awaited.take(), Some((conn, message)), "not the answer the protocol gives");
                    let client = &mut self.clients[index];
                    let max_visitors = client.asked_max_visitors;
                    client.claim = Some(Block { host: me, owner: client.device.id(), bounds, max_visitors });
                }
                NodeToClient::Visiting { host } => {
                    assert_eq!(self.awaited.take(), Some((conn, message)), "not the answer the protocol gives");
                    self.clients[index].visiting.insert(host);
                }
                NodeToClient::ClaimRefused { .. } | NodeToClient::VisitRefused { .. } => {
                    assert_eq!(self.awaited.take(), Some((conn, message)), "not the answer the protocol gives");
                }
                NodeToClient::VisitEnded { host } => {
                    assert!(
                        self.clients[index].visiting.remove(&host),
                        "VisitEnded for a visit the peer does not hold"
                    );
                    // At a flush the node ends a visit only because the visitor is no longer told
                    // of the block; at any other time only because the claim is over.
                    self.tally(if self.flushing { "visits ended out of view" } else { "visits ended with the claim" });
                }
                NodeToClient::VisitorJoined { peer } => {
                    assert!(self.clients[index].claim.is_some(), "a visitor for a peer that hosts nothing");
                    assert!(self.clients[index].visitors.insert(peer), "VisitorJoined for a visitor it has");
                }
                NodeToClient::VisitorLeft { peer } => {
                    assert!(self.clients[index].visitors.remove(&peer), "VisitorLeft for a visitor it does not have");
                }
                other => panic!("unexpected {other:?}"),
            }
        }
    }

    fn sign_in(&mut self, index: usize) {
        let conn = self.next_conn;
        self.next_conn += 1;
        self.node.connected(ConnId(conn), self.now);
        self.pump();
        let nonce = self.nonces.remove(&conn).expect("no challenge");
        let says = self.clients[index].says;
        let auth = auth(&self.clients[index].device, node_id(), nonce);
        self.node.received(ConnId(conn), auth, self.now);
        if let Some(Versions { newest: version, oldest }) = says {
            self.node.received(ConnId(conn), ClientToNode::Speaks { version, oldest }, self.now);
        }
        // A device that was still signed in is replaced; its client starts over.
        self.clients[index].forget();
        self.clients[index].conn = Some(conn);
        self.clients[index].heard_ms = self.now;
        self.clients[index].position = [self.rng.spread(80.0), 0.0, self.rng.spread(80.0)];
        self.pump();
    }

    /// The client says where it is.
    fn announce(&mut self, index: usize, conn: u64) {
        self.clients[index].announced = true;
        let announce = ClientToNode::Announce { position: self.clients[index].position, velocity: [0.0; 3] };
        self.node.received(ConnId(conn), announce, self.now);
    }

    /// The client claims a box, or changes the claim it holds. The boxes are spread over more
    /// ground than the clients walk on, so that some are out of a client's view, and crowd the
    /// four cells in the middle, so that some run into each other. Now and then one breaks the
    /// rules.
    fn claim(&mut self, index: usize, conn: u64) {
        // 6 to 25 m on a side, or now and then so large that it reaches into several cells, and may
        // be too large for where it is. The corner is near the middle of the world half the time, else
        // anywhere in four by four districts, and as far from its district's edges as it has to be, or
        // now and then on the line.
        let rng = &mut self.rng;
        let side =
            |rng: &mut Rng| if rng.below(8) == 0 { 50 + rng.below(150) as u16 } else { 6 + rng.below(20) as u16 };
        let size = [side(rng), side(rng)];
        let corner = |rng: &mut Rng, side: u16| {
            let at = if rng.below(2) == 0 { rng.below(128) as i32 - 64 } else { rng.below(1024) as i32 - 512 };
            let edge = at.div_euclid(DISTRICT_SIZE_M) * DISTRICT_SIZE_M;
            let last = edge + DISTRICT_SIZE_M - BLOCK_MARGIN_M - i32::from(side);
            if rng.below(16) == 0 { edge } else { at.clamp(edge + BLOCK_MARGIN_M, last) }
        };
        let mut bounds = BlockBounds { min: [corner(rng, size[0]), corner(rng, size[1])], size, height: 8 };
        // A host often keeps its box and changes only the cap, or nothing at all.
        if let Some(held) = self.clients[index].claim
            && self.rng.below(4) == 0
        {
            bounds = held.bounds;
        }
        let max_visitors = self.rng.below(3) as u16;
        self.clients[index].asked_max_visitors = max_visitors;

        // What `ClientToNode::Claim` says of this claim, given the claims the clients hold.
        let (me, owner) = (key(&self.clients[index].device), self.clients[index].device.id());
        let others = || self.clients.iter().filter_map(|client| client.claim).filter(|other| other.host != me);
        let refusal = if bounds.check().is_err() {
            Some((ClaimRefusal::OutOfBounds, "claims out of bounds"))
        } else if others().any(|other| other.owner == owner) {
            Some((ClaimRefusal::IdentityHosting, "claims by a hosting identity"))
        } else if others().any(|other| !bounds.clear_of(&other.bounds)) {
            Some((ClaimRefusal::Taken, "claims of taken ground"))
        } else {
            None
        };
        let (answer, what) = match refusal {
            Some((reason, what)) => (NodeToClient::ClaimRefused { bounds, reason }, what),
            None if self.clients[index].claim.is_some() => (NodeToClient::Claimed { bounds }, "claims changed"),
            None => (NodeToClient::Claimed { bounds }, "claims"),
        };
        self.tally(what);
        self.awaited = Some((conn, answer));
        self.node.received(ConnId(conn), ClientToNode::Claim { bounds, max_visitors }, self.now);
    }

    /// The client gives up its claim, whether or not it holds one. With the claim it forgets its
    /// visitors: see `NodeToClient::VisitorJoined`.
    fn release(&mut self, index: usize, conn: u64) {
        if self.clients[index].claim.take().is_some() {
            self.clients[index].visitors.clear();
            self.tally("releases");
        }
        self.node.received(ConnId(conn), ClientToNode::Release, self.now);
    }

    /// One of the clients at random, signed in or not.
    fn anybody(&mut self) -> PeerKey {
        key(&self.clients[self.rng.below(self.clients.len() as u64) as usize].device)
    }

    /// The client asks to visit a block: mostly one it has been told of, otherwise anybody's,
    /// its own included.
    fn visit(&mut self, index: usize, conn: u64) {
        let told: Vec<PeerKey> = self.clients[index].blocks.keys().copied().collect();
        let host = match told.len() as u64 {
            choices if choices > 0 && self.rng.below(4) != 0 => told[self.rng.below(choices) as usize],
            _ => self.anybody(),
        };

        // What `ClientToNode::Visit` says of this request, given what the clients believe.
        let client = &self.clients[index];
        let standing = self.clients[self.client_with(host)].claim;
        let told = client.blocks.contains_key(&host);
        let in_view = |block: &Block| client.cell.is_some_and(|cell| self.in_view(cell, &block.bounds));
        let visitors = self.clients.iter().filter(|other| other.visiting.contains(&host)).count();
        let (answer, what) = if client.visiting.contains(&host) {
            (NodeToClient::Visiting { host }, "visits asked again")
        } else {
            let refusal = match standing.filter(|block| told && in_view(block)) {
                None if told && standing.is_some() => {
                    Some((VisitRefusal::NoBlock, "visits to a block moved out of view"))
                }
                None if told => Some((VisitRefusal::NoBlock, "visits to a block given up")),
                None => Some((VisitRefusal::NoBlock, "visits to no block told of")),
                Some(_) if !client.speaks().compatible(self.clients[self.client_with(host)].speaks()) => {
                    Some((VisitRefusal::Incompatible, "visits to an incompatible host"))
                }
                Some(_) if client.visiting.len() >= MAX_VISITS => Some((VisitRefusal::TooMany, "visits too many")),
                Some(block) if visitors >= usize::from(block.max_visitors) => {
                    Some((VisitRefusal::Full, "visits to a full block"))
                }
                Some(_) => None,
            };
            match refusal {
                Some((reason, what)) => (NodeToClient::VisitRefused { host, reason }, what),
                None => (NodeToClient::Visiting { host }, "visits"),
            }
        };
        self.tally(what);
        self.awaited = Some((conn, answer));
        self.node.received(ConnId(conn), ClientToNode::Visit { host }, self.now);
    }

    /// The client leaves a block: mostly one it visits, otherwise anybody's.
    fn leave(&mut self, index: usize, conn: u64) {
        let visiting: Vec<PeerKey> = self.clients[index].visiting.iter().copied().collect();
        let host = match visiting.len() as u64 {
            choices if choices > 0 && self.rng.below(4) != 0 => visiting[self.rng.below(choices) as usize],
            _ => self.anybody(),
        };
        if self.clients[index].visiting.remove(&host) {
            self.tally("leaves");
        }
        self.node.received(ConnId(conn), ClientToNode::Leave { host }, self.now);
    }

    /// One tenth of a second: every client does something, then the node ticks.
    fn step(&mut self) {
        self.now += 100;
        for index in 0..self.clients.len() {
            let Some(conn) = self.clients[index].conn else {
                if self.rng.below(10) == 0 {
                    self.sign_in(index);
                }
                continue;
            };
            match self.rng.below(200) {
                0 => self.node.received(ConnId(conn), ClientToNode::Bye, self.now),
                1 => {
                    self.node.disconnected(ConnId(conn), self.now);
                    self.closed.insert(conn);
                    self.clients[index].forget();
                }
                2 => self.sign_in(index),
                3 => self.node.protocol_error(ConnId(conn), self.now),
                4..=9 => self.claim(index, conn),
                10..=12 => self.release(index, conn),
                13..=24 => self.visit(index, conn),
                25..=28 => self.leave(index, conn),
                29 => {
                    // A jump to anywhere, as a teleport would be.
                    self.clients[index].position = [self.rng.spread(80.0), 0.0, self.rng.spread(80.0)];
                    self.announce(index, conn);
                }
                _ => {
                    let position = &mut self.clients[index].position;
                    position[0] = (position[0] + self.rng.spread(4.0)).clamp(-80.0, 80.0);
                    position[2] = (position[2] + self.rng.spread(4.0)).clamp(-80.0, 80.0);
                    self.announce(index, conn);
                }
            }
            self.pump();
            assert_eq!(self.awaited, None, "a claim or a visit was not answered at once");
            self.check_books();
        }
        self.flushing = self.node.flush_at_ms.is_some_and(|at| at <= self.now);
        self.node.tick(self.now);
        self.pump();
        self.check_books();
        for client in self.clients.iter().filter(|client| client.conn.is_some()) {
            assert!(self.now - client.heard_ms < CROWD_ALIVE_MS.into(), "a session left without a sign of life");
        }
        if std::mem::take(&mut self.flushing) {
            for client in &mut self.clients {
                client.cell = client.announced.then(|| Cell::at(client.position));
            }
            self.check_views();
        }
    }

    /// At every moment the clients' accounts of who holds which block and who visits whom must
    /// agree with each other and with the node's books: a claim and a visit are decided and
    /// answered at once, and a host hears of every visitor that comes or goes at once.
    fn check_books(&self) {
        let stats = self.node.stats();
        let claims: Vec<Block> = self.clients.iter().filter_map(|client| client.claim).collect();
        assert_eq!(stats.blocks, claims.len());
        assert_eq!(stats.visits, self.clients.iter().map(|client| client.visiting.len()).sum::<usize>());

        // Every claim is found in each cell it reaches into and nowhere else (the cells are those `claim`
        // spreads its boxes over), and under its owner.
        for cell in (-8..8).flat_map(|x| (-8..8).map(move |z| Cell { x, z })) {
            let there: BTreeSet<PeerKey> = self.node.claims.in_cell(cell).map(|block| block.host).collect();
            let ground = BlockBounds { min: [cell.x * 64, cell.z * 64], size: [64, 64], height: 1 };
            let touches = |axis: usize, b: &BlockBounds| {
                b.min[axis] < ground.min[axis] + 64 && b.min[axis] + i32::from(b.size[axis]) > ground.min[axis]
            };
            let wanted = claims.iter().filter(|block| touches(0, &block.bounds) && touches(1, &block.bounds));
            assert_eq!(there, wanted.map(|block| block.host).collect(), "{cell:?}");
        }
        for block in &claims {
            assert_eq!(self.node.claims.host_for(&block.owner), Some(block.host));
        }

        for client in &self.clients {
            let me = key(&client.device);
            // The host's account of its visitors is the visitors' accounts turned round.
            let visitors: BTreeSet<PeerKey> = self
                .clients
                .iter()
                .filter(|other| other.visiting.contains(&me))
                .map(|other| key(&other.device))
                .collect();
            assert_eq!(client.visitors, visitors);
            assert!(client.visiting.iter().all(|host| client.blocks.contains_key(host)), "visits a block not told of");

            assert_eq!(self.node.claims.get(&me), client.claim.as_ref());
            assert_eq!(self.node.visitors.get(&me).cloned().unwrap_or_default(), visitors);
            match self.node.sessions.get(&me) {
                Some(session) => assert_eq!(session.visiting, client.visiting),
                None => assert!(client.conn.is_none() && client.claim.is_none() && client.visiting.is_empty()),
            }
        }
    }

    /// Right after a flush, every client must have been introduced to exactly the peers interest
    /// selects and the peers a visit joins it to, the two ends of every introduction must agree,
    /// and every client must have been told of exactly the blocks in view of where it stands.
    fn check_views(&mut self) {
        self.tally("flushes");
        let online = self.clients.iter().filter(|client| client.conn.is_some()).count();
        assert_eq!(self.node.stats().sessions, online);
        // Interest holds exactly the sessions that have announced.
        assert_eq!(self.node.interest.len(), self.node.stats().placed);
        let named = |ids: Vec<SessionId>| -> Vec<PeerKey> {
            let mut peers: Vec<PeerKey> = ids.iter().map(|id| self.node.members[id]).collect();
            peers.sort();
            peers
        };
        for client in &self.clients {
            let me = key(&client.device);
            let Some(session) = self.node.sessions.get(&me) else {
                assert_eq!(client.conn, None);
                continue;
            };
            assert_eq!(client.conn, Some(session.conn.0));
            let receive: Vec<PeerKey> =
                client.view.iter().filter(|(_, known)| known.receive).map(|(peer, _)| *peer).collect();
            let send: Vec<PeerKey> =
                client.view.iter().filter(|(_, known)| known.send).map(|(peer, _)| *peer).collect();
            assert_eq!(receive, named(self.node.interest.selected(session.id)));
            assert_eq!(send, named(self.node.interest.observers(session.id)));
            for (peer, known) in &client.view {
                let other = &self.clients[self.client_with(*peer)];
                assert_eq!(other.conn, Some(known.session), "introduced to a session that has ended");
                let back = other.view.get(&me).expect("an introduction only one side knows of");
                assert_eq!((known.receive, known.send), (back.send, back.receive));
                // Beyond interest's pairs there are the visit pairs, and no others.
                let visit = client.visiting.contains(peer) || client.visitors.contains(peer);
                assert!(known.receive || known.send || visit, "introduced to a peer for no reason");
            }
            for peer in client.visiting.iter().chain(&client.visitors) {
                assert!(client.view.contains_key(peer), "a visitor and its host that are not introduced");
            }

            // The blocks: every claim but its own, in view of the cell the node takes it to be in.
            let in_view = |block: &Block| client.cell.is_some_and(|cell| self.in_view(cell, &block.bounds));
            let claims = self.clients.iter().filter_map(|other| other.claim);
            let wanted: BTreeMap<PeerKey, Block> =
                claims.filter(|block| block.host != me && in_view(block)).map(|block| (block.host, block)).collect();
            assert_eq!(client.blocks, wanted);
            assert_eq!((session.cell, &session.blocks), (client.cell, &client.blocks));
        }
        // The node lists each peer under the cell it stands in, and nobody else.
        let mut watchers: BTreeMap<Cell, BTreeSet<PeerKey>> = BTreeMap::new();
        for client in &self.clients {
            if let Some(cell) = client.cell {
                watchers.entry(cell).or_default().insert(key(&client.device));
            }
        }
        assert_eq!(self.node.watchers, watchers);
    }
}

#[test]
fn a_wandering_crowd_always_ends_each_flush_knowing_exactly_what_the_node_decided() {
    let mut world = Crowd::new([7; 32], 1, 14);
    for _ in 0..1_500 {
        world.step();
    }
    // The run means little unless all of this happened in it, and often.
    let at_least = [
        ("flushes", 300),
        ("introductions", 200),
        ("partings", 200),
        ("versions told", 50),
        ("signs of life", 20),
        ("introductions for a visit alone", 20),
        ("claims", 50),
        ("claims changed", 20),
        ("claims out of bounds", 5),
        ("claims by a hosting identity", 5),
        ("claims of taken ground", 5),
        ("releases", 20),
        ("blocks told", 100),
        ("blocks changed", 20),
        ("blocks gone", 100),
        ("visits", 50),
        ("visits asked again", 5),
        ("visits to no block told of", 20),
        ("visits to a block given up", 1),
        ("visits to a block moved out of view", 1),
        ("visits to a full block", 20),
        ("visits to an incompatible host", 20),
        ("leaves", 10),
        ("visits ended with the claim", 10),
        ("visits ended out of view", 5),
    ];
    for (what, least) in at_least {
        assert!(world.seen(what) >= least, "{what}: {} in {:?}", world.seen(what), world.seen);
    }
}

#[test]
fn the_same_inputs_and_seed_give_byte_identical_outputs() {
    let run = |node_seed: [u8; 32], walk_seed: u64| {
        let mut world = Crowd::new(node_seed, walk_seed, 10);
        for _ in 0..300 {
            world.step();
        }
        world.transcript
    };
    let first = run([7; 32], 5);
    assert!(first.len() > 200, "{} outputs", first.len());
    assert_eq!(first, run([7; 32], 5));
    // The seed matters (it drives the nonces), and so do the inputs.
    assert_ne!(first, run([8; 32], 5));
    assert_ne!(first, run([7; 32], 6));
}

mod crowd;
mod friends;
mod relay;
mod rooms;
mod routes;
mod versions;
