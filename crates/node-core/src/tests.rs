//! Tests that drive the node directly with hand-built messages.

use std::collections::{BTreeMap, BTreeSet};

use mv_identity::{DeviceIdentity, RootKey};
use mv_proto::{DOMAIN_SIGNAL, MAX_NODE_MESSAGE_LEN, Message, signal_message};

use super::*;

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
    }
}

fn config() -> NodeConfig {
    NodeConfig { interest: interest_config(), ..NodeConfig::new(node_id()) }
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
    ClientToNode::Auth {
        version: PROTOCOL_VERSION,
        cert: device.cert.clone(),
        signature: device.key.sign(DOMAIN_NODE_AUTH, &auth_message(&node, &nonce)),
    }
}

/// Connects and signs in, and checks the node says `Welcome` and nothing else.
fn sign_in(node: &mut Node, device: &DeviceIdentity, conn: u64, now: u64) {
    let nonce = connect(node, conn, now);
    node.received(ConnId(conn), auth(device, node_id(), nonce), now);
    assert_eq!(drain(node), [send(conn, NodeToClient::Welcome(config().session))]);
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
    assert_eq!(node.stats(), NodeStats { connections: 2, sessions: 0, placed: 0 });
}

#[test]
fn a_valid_auth_is_answered_with_welcome_and_the_session_rules() {
    let mut node = node();
    let alice = device(1);
    let nonce = connect(&mut node, 1, T0);
    node.received(ConnId(1), auth(&alice, node_id(), nonce), T0 + 20);
    assert_eq!(
        drain(&mut node),
        [send(
            1,
            NodeToClient::Welcome(SessionParams {
                announce_min_interval_ms: 100,
                announce_max_interval_ms: 2_000,
                session_ttl_ms: 10_000,
            })
        )]
    );
    assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 1, placed: 0 });
}

#[test]
fn an_unsupported_version_is_rejected_before_anything_else_is_checked() {
    let mut node = node();
    let alice = device(1);
    let nonce = connect(&mut node, 1, T0);
    let ClientToNode::Auth { mut cert, signature, .. } = auth(&alice, node_id(), nonce) else { unreachable!() };
    cert.not_after_ms = 0;
    node.received(ConnId(1), ClientToNode::Auth { version: PROTOCOL_VERSION + 1, cert, signature }, T0);
    assert_eq!(drain(&mut node), [reject(1, RejectReason::UnsupportedVersion), close(1)]);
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
    node.received(ConnId(1), ClientToNode::Auth { version: PROTOCOL_VERSION, cert, signature }, T0);
    assert_eq!(drain(&mut node), [reject(1, RejectReason::BadCertificate), close(1)]);
}

#[test]
fn a_signature_that_is_not_the_devices_over_this_nodes_challenge_is_rejected() {
    let alice = device(1);
    let mallory = device(2);
    let with_signature =
        |signature| ClientToNode::Auth { version: PROTOCOL_VERSION, cert: alice.cert.clone(), signature };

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
        assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 0, placed: 0 });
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
        [bye(1, ByeReason::Replaced), close(1), send(3, NodeToClient::Welcome(config().session))]
    );
    assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 1, placed: 0 });
}

#[test]
fn several_devices_of_one_person_are_signed_in_side_by_side_and_introduced() {
    let mut node = node();
    let root = RootKey::from_seed(&[1; 32]);
    let (desktop, headset) = (root.device(&[2; 32], u64::MAX), root.device(&[3; 32], u64::MAX));
    assert_eq!(desktop.id(), headset.id());
    introduce(&mut node, &desktop, &headset);
    assert_eq!(node.stats(), NodeStats { connections: 2, sessions: 2, placed: 2 });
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
    assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 1, placed: 1 });

    // An `Auth` that was already on the wire arrives too late and is ignored.
    node.received(ConnId(1), auth(&alice, node_id(), nonce), T0 + 10_001);
    node.disconnected(ConnId(1), T0 + 10_002);
    assert_eq!(drain(&mut node), []);
    assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 1, placed: 1 });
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
        [send(1, NodeToClient::Welcome(config().session)), bye(1, ByeReason::ProtocolError), close(1)]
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
        assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 1, placed: 1 });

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
        [bye(1, ByeReason::Replaced), close(1), send(3, NodeToClient::Welcome(config().session))]
    );
    assert_eq!(node.stats(), NodeStats { connections: 2, sessions: 2, placed: 1 });

    // The old connection has nothing more to say, and its closing does not hurt the new session.
    announce(&mut node, 1, [1.0, 0.0, 0.0], now);
    node.disconnected(ConnId(1), now);
    assert_eq!(drain(&mut node), []);
    assert_eq!(node.stats(), NodeStats { connections: 2, sessions: 2, placed: 1 });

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
    assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 1, placed: 1 });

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
    assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 1, placed: 1 });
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
    assert_eq!(node.stats(), NodeStats { connections: 1, sessions: 1, placed: 1 });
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
    assert_eq!(node.stats(), NodeStats { connections: 2, sessions: 2, placed: 2 });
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
    assert_eq!(node.stats(), NodeStats { connections: 2, sessions: 2, placed: 2 });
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
    assert_eq!(node.stats(), NodeStats { connections: 2, sessions: 2, placed: 2 });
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
    assert_eq!(node.stats(), NodeStats { connections: 3, sessions: 3, placed: 3 });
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
    assert_eq!(peers_messages(vec![], vec![]), []);

    let full: Vec<PeerUpdate> = (0..MAX_PEERS_ENTRIES as u32).map(fake_update).collect();
    let one = peers_messages(full.clone(), vec![]);
    assert_eq!(one, [NodeToClient::Peers { updates: full, gone: vec![] }]);
    assert!(one[0].encode().len() <= MAX_NODE_MESSAGE_LEN);

    let updates: Vec<PeerUpdate> = (0..2_000).map(fake_update).collect();
    let gone: Vec<PeerKey> = (5_000..6_000).map(fake_key).collect();
    let messages = peers_messages(updates.clone(), gone.clone());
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
    let messages = peers_messages(vec![fake_update(1), fake_update(2)], vec![fake_key(2), fake_key(3)]);
    assert_eq!(
        messages,
        [
            NodeToClient::Peers { updates: vec![], gone: vec![fake_key(2), fake_key(3)] },
            NodeToClient::Peers { updates: vec![fake_update(1), fake_update(2)], gone: vec![] },
        ]
    );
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

/// A simulated client: enough of the peer's side to follow what the node tells it.
struct Client {
    device: DeviceIdentity,
    /// Its connection while it is signed in.
    conn: Option<u64>,
    position: Vec3,
    /// The peers it has been introduced to, as it understands the `Peers` messages so far.
    view: BTreeMap<PeerKey, Known>,
}

/// A node with a crowd of simulated clients that wander, leave and come back.
struct World {
    node: Node,
    clients: Vec<Client>,
    rng: Rng,
    now: u64,
    next_conn: u64,
    nonces: BTreeMap<u64, Bytes32>,
    /// Connections that are over: the node closed them, or was told they dropped.
    closed: BTreeSet<u64>,
    /// Every output so far, encoded, for comparing runs.
    transcript: Vec<Vec<u8>>,
    /// How often each kind of thing happened, to show the run exercised them.
    introductions: usize,
    partings: usize,
    flushes_checked: usize,
}

impl World {
    fn new(node_seed: [u8; 32], walk_seed: u64, clients: u8) -> Self {
        let interest = InterestConfig { max_selected: 3, max_observers: 5, ..interest_config() };
        let root = RootKey::from_seed(&[42; 32]);
        let clients = (0..clients)
            .map(|n| Client {
                // A few devices share one person, the rest are a person each.
                device: if n < 3 { root.device(&[n; 32], u64::MAX) } else { device(n) },
                conn: None,
                position: [0.0; 3],
                view: BTreeMap::new(),
            })
            .collect();
        Self {
            node: Node::new(NodeConfig { interest, ..config() }, node_seed),
            clients,
            rng: Rng(walk_seed),
            now: T0,
            next_conn: 1,
            nonces: BTreeMap::new(),
            closed: BTreeSet::new(),
            transcript: Vec::new(),
            introductions: 0,
            partings: 0,
            flushes_checked: 0,
        }
    }

    fn client_on(&self, conn: u64) -> Option<usize> {
        self.clients.iter().position(|client| client.conn == Some(conn))
    }

    fn client_with(&self, peer: PeerKey) -> usize {
        self.clients.iter().position(|client| key(&client.device) == peer).expect("a key the node made up")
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
            let Some(message) = message else {
                self.closed.insert(conn);
                if let Some(index) = self.client_on(conn) {
                    self.clients[index].conn = None;
                    self.clients[index].view.clear();
                }
                continue;
            };
            match message {
                NodeToClient::Challenge { nonce, .. } => {
                    self.nonces.insert(conn, nonce);
                }
                NodeToClient::Peers { updates, gone } => {
                    let index = self.client_on(conn).expect("Peers for a connection that is not signed in");
                    assert!(!updates.is_empty() || !gone.is_empty(), "an empty Peers message");
                    assert!(updates.is_sorted_by_key(|update| update.peer) && gone.is_sorted());
                    for update in updates {
                        assert!(update.receive || update.send, "an update with both flags false");
                        let other = self.client_with(update.peer);
                        assert_eq!(update.identity, self.clients[other].device.id());
                        let session = self.clients[other].conn.expect("introduced to a peer that is not signed in");
                        let known = Known { receive: update.receive, send: update.send, session };
                        match self.clients[index].view.insert(update.peer, known) {
                            None => self.introductions += 1,
                            Some(old) => {
                                assert_ne!((old.receive, old.send), (known.receive, known.send), "a repeated update");
                                assert_eq!(old.session, session, "a new session was introduced without gone first");
                            }
                        }
                    }
                    for peer in gone {
                        assert!(self.clients[index].view.remove(&peer).is_some(), "gone for a peer never introduced");
                        self.partings += 1;
                    }
                }
                NodeToClient::Welcome(_) | NodeToClient::Bye(_) => {}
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
        self.node.received(ConnId(conn), auth(&self.clients[index].device, node_id(), nonce), self.now);
        // A device that was still signed in is replaced; its client starts over.
        self.clients[index].conn = Some(conn);
        self.clients[index].view.clear();
        self.clients[index].position = [self.rng.spread(80.0), 0.0, self.rng.spread(80.0)];
        self.pump();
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
                    self.clients[index].conn = None;
                    self.clients[index].view.clear();
                }
                2 => self.sign_in(index),
                3 => self.node.protocol_error(ConnId(conn), self.now),
                _ => {
                    let position = &mut self.clients[index].position;
                    position[0] = (position[0] + self.rng.spread(4.0)).clamp(-80.0, 80.0);
                    position[2] = (position[2] + self.rng.spread(4.0)).clamp(-80.0, 80.0);
                    let announce = ClientToNode::Announce { position: *position, velocity: [0.0; 3] };
                    self.node.received(ConnId(conn), announce, self.now);
                }
            }
            self.pump();
        }
        let flush_due = self.node.flush_at_ms.is_some_and(|at| at <= self.now);
        self.node.tick(self.now);
        self.pump();
        if flush_due {
            self.check_views();
        }
    }

    /// Right after a flush, every client's view must be exactly what interest says, and the two
    /// ends of every introduction must agree.
    fn check_views(&mut self) {
        self.flushes_checked += 1;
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
            }
        }
    }
}

#[test]
fn a_wandering_crowd_always_ends_each_flush_knowing_exactly_what_interest_decided() {
    let mut world = World::new([7; 32], 1, 14);
    for _ in 0..1_500 {
        world.step();
    }
    assert!(world.flushes_checked > 300, "{} flushes", world.flushes_checked);
    assert!(world.introductions > 200, "{} introductions", world.introductions);
    assert!(world.partings > 200, "{} partings", world.partings);
}

#[test]
fn the_same_inputs_and_seed_give_byte_identical_outputs() {
    let run = |node_seed: [u8; 32], walk_seed: u64| {
        let mut world = World::new(node_seed, walk_seed, 10);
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
