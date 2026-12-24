//! Relayed frames by the numbers each end gives its peers ([`ClientToNode::Route`]).

use super::relay::allow;
use super::*;
use mv_proto::{RelayClass, RelayFrame};

const NOW: u64 = T0 + 250;

/// Three devices signed in on connections 1 to 3, all introduced to each other, and every pair allowed to relay.
fn world() -> (Node, [DeviceIdentity; 3]) {
    let mut node = node();
    let devices = [device(1), device(2), device(3)];
    for (i, device) in devices.iter().enumerate() {
        let conn = i as u64 + 1;
        let nonce = connect(&mut node, conn, T0);
        node.received(ConnId(conn), auth(device, node_id(), nonce), T0);
        assert_eq!(drain(&mut node), welcome(conn));
        announce(&mut node, conn, [i as f32, 0., 0.], T0);
    }
    node.tick(NOW);
    assert_eq!(drain(&mut node).len(), 3, "an introduction each");
    for (i, j) in [(0, 1), (1, 2), (0, 2)] {
        allow(&mut node, &devices[i], &devices[j]);
    }
    (node, devices)
}

fn frame(sequence: u64) -> RelayFrame {
    RelayFrame { class: RelayClass::Pose, sequence, ciphertext: vec![4; 40] }
}

fn name(node: &mut Node, conn: u64, route: u16, peer: &DeviceIdentity) {
    node.received(ConnId(conn), ClientToNode::Route { route, peer: key(peer) }, node.now_ms);
}

fn on(node: &mut Node, conn: u64, route: u16, sequence: u64) {
    node.received(ConnId(conn), ClientToNode::RelayOn { route, frame: frame(sequence) }, node.now_ms);
}

fn by_key(node: &mut Node, conn: u64, to: &DeviceIdentity, sequence: u64) {
    node.received(ConnId(conn), ClientToNode::Relay { to: key(to), frame: frame(sequence) }, node.now_ms);
}

/// How each frame the node sends reached whom: by the receiver's number for the sender, or by the sender's key.
#[derive(Debug, PartialEq)]
enum Got {
    On(u64, u16, u64),
    From(u64, PeerKey, u64),
}

fn got(node: &mut Node) -> Vec<Got> {
    drain(node)
        .into_iter()
        .map(|output| match output {
            NodeOutput::Send { conn, message: NodeToClient::RelayOn { route, frame } } => {
                Got::On(conn.0, route, frame.sequence)
            }
            NodeOutput::Send { conn, message: NodeToClient::Relay { from, frame } } => {
                Got::From(conn.0, from, frame.sequence)
            }
            other => panic!("{other:?}"),
        })
        .collect()
}

fn names(node: &Node, device: &DeviceIdentity) -> usize {
    node.sessions[&key(device)].routes.len()
}

#[test]
fn a_frame_goes_by_the_numbers_each_end_gave_and_by_key_where_one_gave_none() {
    let (mut node, [a, b, c]) = world();
    name(&mut node, 1, 7, &b);
    name(&mut node, 2, 0, &a);
    on(&mut node, 1, 7, 1);
    assert_eq!(got(&mut node), [Got::On(2, 0, 1)]);
    // The other way, whether the sender uses its number or the key.
    on(&mut node, 2, 0, 2);
    assert_eq!(got(&mut node), [Got::On(1, 7, 2)]);
    by_key(&mut node, 2, &a, 3);
    assert_eq!(got(&mut node), [Got::On(1, 7, 3)]);
    // To and from one that was not named.
    by_key(&mut node, 3, &b, 4);
    assert_eq!(got(&mut node), [Got::From(2, key(&c), 4)]);
    name(&mut node, 3, 1, &b);
    on(&mut node, 3, 1, 5);
    assert_eq!(got(&mut node), [Got::From(2, key(&c), 5)]);
    // Nothing on a number that names nobody.
    on(&mut node, 1, 8, 6);
    assert_eq!(got(&mut node), []);
}

#[test]
fn a_number_names_one_peer_and_a_peer_has_one_number() {
    let (mut node, [a, b, c]) = world();
    name(&mut node, 2, 1, &a);
    name(&mut node, 3, 1, &a);
    name(&mut node, 1, 1, &b);
    name(&mut node, 1, 1, &c);
    on(&mut node, 1, 1, 1);
    assert_eq!(got(&mut node), [Got::On(3, 1, 1)], "the number names c now");
    by_key(&mut node, 2, &a, 2);
    assert_eq!(got(&mut node), [Got::From(1, key(&b), 2)], "b has no number any more");
    name(&mut node, 1, 2, &c);
    on(&mut node, 1, 1, 3);
    by_key(&mut node, 3, &a, 4);
    assert_eq!(got(&mut node), [Got::On(1, 2, 4)], "c has the new number and the old names nobody");
    assert_eq!(names(&node, &a), 1);
    // However many times it is named, a peer has one name, and only those introduced have any.
    for route in 0..MAX_ROUTES {
        name(&mut node, 1, route, &b);
        name(&mut node, 1, route, &device(9));
    }
    assert_eq!(names(&node, &a), 1);
    name(&mut node, 1, 0, &c);
    assert_eq!(names(&node, &a), 2);
    assert_eq!(drain(&mut node), []);
}

#[test]
fn a_number_out_of_range_is_a_protocol_error() {
    let (mut node, [_, b, _]) = world();
    name(&mut node, 1, MAX_ROUTES - 1, &b);
    assert_eq!(drain(&mut node), []);
    name(&mut node, 1, MAX_ROUTES, &b);
    assert_eq!(drain(&mut node), [bye(1, ByeReason::ProtocolError), close(1)]);
}

#[test]
fn a_name_goes_with_the_introduction() {
    let (mut node, [a, b, c]) = world();
    name(&mut node, 1, 4, &b);
    name(&mut node, 2, 5, &a);
    name(&mut node, 1, 6, &c);
    name(&mut node, 3, 7, &a);
    // B walks away from both, and they from it.
    announce(&mut node, 2, [10_000.0, 0.0, 0.0], NOW + 1_000);
    node.tick(NOW + 1_250);
    drain(&mut node);
    assert_eq!((names(&node, &a), names(&node, &b)), (1, 0));
    on(&mut node, 1, 4, 1);
    assert_eq!(got(&mut node), []);
    // C's session ends: a forgets its name at once, ahead of the flush that tells it so.
    node.disconnected(ConnId(3), NOW + 1_300);
    assert_eq!(names(&node, &a), 0);
    on(&mut node, 1, 6, 2);
    assert_eq!(drain(&mut node), []);
    // Back, introduced afresh, and by key until named again.
    announce(&mut node, 2, [1.0, 0.0, 0.0], NOW + 2_000);
    node.tick(NOW + 2_250);
    drain(&mut node);
    allow(&mut node, &a, &b);
    by_key(&mut node, 2, &a, 3);
    assert_eq!(got(&mut node), [Got::From(1, key(&b), 3)]);
}
