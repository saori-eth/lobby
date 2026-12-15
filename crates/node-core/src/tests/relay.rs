use super::*;
use mv_proto::{
    RELAY_PREFIX,
    RelayClass::{self, *},
    RelayFrame,
};

const NOW: u64 = T0 + 250;
fn world(limits: RelayLimits) -> (Node, [PeerKey; 3]) {
    let mut node = Node::new(NodeConfig { relay: limits, ..config() }, [7; 32]);
    let peers = [device(1), device(2), device(3)];
    for (i, d) in peers.iter().enumerate() {
        sign_in(&mut node, d, i as u64 + 1, T0);
        announce(&mut node, i as u64 + 1, [i as f32, 0., 0.], T0);
    }
    node.tick(NOW);
    assert_eq!(drain(&mut node).len(), 3);
    (node, peers.each_ref().map(key))
}

fn put(n: &mut Node, id: u64, to: PeerKey, class: RelayClass, sequence: u64) {
    // Charge exactly 256 bytes.
    let frame = RelayFrame { class, sequence, ciphertext: vec![4; 128] };
    n.received(ConnId(id), ClientToNode::Relay { to, frame }, n.now_ms);
}

fn sent(n: &mut Node) -> Vec<(u64, RelayClass, u64)> {
    drain(n)
        .into_iter()
        .map(|o| match o {
            NodeOutput::Send { conn, message: NodeToClient::Relay { frame, .. } } => {
                (conn.0, frame.class, frame.sequence)
            }
            other => panic!("{other:?}"),
        })
        .collect()
}

#[test]
fn newest_pose_per_sender_control_first_and_fair_recipients() {
    let (mut n, [a, b, c]) = world(RelayLimits::default());
    put(&mut n, 1, b, Blob, 0);
    put(&mut n, 1, b, Pose, 1);
    put(&mut n, 1, b, Pose, 2);
    put(&mut n, 3, b, Pose, 3);
    put(&mut n, 1, b, Control, 0);
    put(&mut n, 2, c, Pose, 4);
    put(&mut n, 1, a, Control, 1);
    n.connected(ConnId(4), NOW);
    assert!(matches!(
        n.poll_output(),
        Some(NodeOutput::Send { conn: ConnId(4), message: NodeToClient::Challenge { .. } })
    ));
    assert_eq!(sent(&mut n), [(2, Control, 0), (3, Pose, 4), (2, Pose, 2), (2, Pose, 3), (2, Blob, 0)]);
}

#[test]
fn a_blocked_writer_does_not_delay_others_or_lose_coordination() {
    let (mut n, [_, b, c]) = world(RelayLimits::default());
    put(&mut n, 1, b, Blob, 0);
    put(&mut n, 1, c, Pose, 0);
    assert!(matches!(n.poll_output_when(|id| id != ConnId(2)), Some(NodeOutput::Send { conn: ConnId(3), .. })));
    assert!(n.poll_output_when(|_| false).is_none());
    assert_eq!(n.next_deadline_ms(), Some(NOW + 2));
    n.connected(ConnId(4), NOW);
    assert!(n.poll_output_when(|_| false).is_some());
    n.tick(NOW + 2);
    assert_eq!(sent(&mut n), [(2, Blob, 0)]);
}

#[test]
fn quotas_bound_both_ends_and_the_node_and_refill_after_a_second() {
    for (limits, id, to_index) in [
        (RelayLimits { peer: 256, ..RelayLimits::default() }, 1, 2),
        (RelayLimits { peer: 256, ..RelayLimits::default() }, 3, 1),
        (RelayLimits { total: 256, ..RelayLimits::default() }, 3, 1),
        (RelayLimits { peer_blob: 256, ..RelayLimits::default() }, 1, 2),
        (RelayLimits { total_blob: 256, ..RelayLimits::default() }, 3, 1),
    ] {
        let (mut n, keys) = world(limits);
        let to = keys[to_index];
        put(&mut n, 1, keys[1], Blob, 0);
        put(&mut n, id, to, Blob, 1);
        assert_eq!(n.poll_output(), Some(send(id, NodeToClient::RelayBusy { peer: to })));
        assert_eq!(sent(&mut n), [(2, Blob, 0)]);
        if limits.peer_blob == 256 || limits.total_blob == 256 {
            put(&mut n, id, to, Control, 0);
            assert_eq!(sent(&mut n).len(), 1);
        }
        n.tick(NOW + 1000);
        put(&mut n, id, to, Blob, 2);
        assert_eq!(sent(&mut n).len(), 1);
    }
}

#[test]
fn queued_bytes_remain_bounded_across_refills_and_departure_purges_them() {
    let (mut n, [a, b, _]) = world(RelayLimits { peer: 512, total: 512, ..RelayLimits::default() });
    put(&mut n, 1, b, Blob, 0);
    put(&mut n, 2, a, Control, 0);
    n.tick(NOW + 1000);
    put(&mut n, 1, b, Control, 1);
    assert_eq!(n.poll_output(), Some(send(1, NodeToClient::RelayBusy { peer: b })));
    n.disconnected(ConnId(1), NOW + 1000);
    assert!(drain(&mut n).is_empty());
    sign_in(&mut n, &device(1), 4, NOW + 1001);
    put(&mut n, 4, b, Pose, 0);
    assert!(drain(&mut n).is_empty());
    // The other session's quota must also have been released.
    put(&mut n, 3, b, Control, 0);
    assert_eq!(sent(&mut n), [(2, Control, 0)]);
}

#[test]
fn separation_purges_both_directions_and_stops_new_traffic() {
    let (mut n, [a, b, _]) = world(RelayLimits::default());
    put(&mut n, 1, b, Control, 0);
    put(&mut n, 2, a, Pose, 0);
    announce(&mut n, 1, [1000., 0., 0.], NOW);
    n.tick(NOW + 250);
    assert!(drain(&mut n).iter().all(|o| matches!(o, NodeOutput::Send { message: NodeToClient::Peers { .. }, .. })));
    put(&mut n, 2, a, Blob, 0);
    assert!(drain(&mut n).is_empty());
}

#[test]
fn handshake_admission_is_bounded_and_malformed_data_ends_the_sender() {
    let (mut n, [_, b, _]) = world(RelayLimits::default());
    let s = signal(&device(1), &device(2), NOW, RELAY_PREFIX.to_vec());
    for _ in 0..300 {
        n.received(ConnId(1), ClientToNode::Signal { to: b, signal: s.clone() }, NOW);
    }
    assert_eq!(drain(&mut n).len(), 256);
    put(&mut n, 1, b, Pose, u64::MAX);
    assert_eq!(drain(&mut n), [bye(1, ByeReason::ProtocolError), close(1)]);
}
