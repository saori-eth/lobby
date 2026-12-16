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
    for (i, j) in [(0, 1), (1, 2), (0, 2)] {
        allow(&mut node, &peers[i], &peers[j]);
    }
    (node, peers.each_ref().map(key))
}

fn allow(n: &mut Node, a: &DeviceIdentity, b: &DeviceIdentity) {
    let (a, b) = if key(a) < key(b) { (a, b) } else { (b, a) };
    let mut request = [RELAY_PREFIX, &[1, 1], &[0; 32]].concat();
    let s = signal(a, b, NOW, std::mem::take(&mut request));
    let reply = [RELAY_PREFIX, &[1, 2], &s.signature.0.0, &[0; 48]].concat();
    n.signal(key(a), key(b), s);
    n.signal(key(b), key(a), signal(b, a, NOW, reply));
    assert_eq!(drain(n).len(), 2);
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
        (RelayLimits { peer: 256, peer_queue: 256, ..RelayLimits::default() }, 1, 2),
        (RelayLimits { peer: 256, peer_queue: 256, ..RelayLimits::default() }, 3, 1),
        (RelayLimits { total: 256, total_queue: 256, ..RelayLimits::default() }, 3, 1),
        (RelayLimits { peer_blob: 256, ..RelayLimits::default() }, 1, 2),
        (RelayLimits { total_blob: 256, ..RelayLimits::default() }, 3, 1),
    ] {
        let (mut n, keys) = world(limits);
        let to = keys[to_index];
        put(&mut n, 1, keys[1], Blob, 0);
        put(&mut n, id, to, Blob, 1);
        if limits.peer_blob == 256 || limits.total_blob == 256 {
            // A bandwidth cap delays reliable bytes without losing the link.
            assert_eq!(sent(&mut n), [(2, Blob, 0)]);
            put(&mut n, id, to, Control, 0);
            n.tick(NOW + 2);
            assert_eq!(sent(&mut n), [(to_index as u64 + 1, Control, 0)]);
            n.tick(NOW + 1000);
            assert_eq!(sent(&mut n), [(to_index as u64 + 1, Blob, 1)]);
            continue;
        }
        assert!(
            matches!(n.poll_output(),Some(NodeOutput::Send{conn,message:NodeToClient::RelayBusy{peer,..}}) if conn==ConnId(id) && peer==to)
        );
        assert!(matches!(n.poll_output(), Some(NodeOutput::Send { message: NodeToClient::RelayBusy { .. }, .. })));
        assert_eq!(sent(&mut n), [(2, Blob, 0)]);
        allow(&mut n, &device(id as u8), &device(to_index as u8 + 1));
        n.tick(NOW + 1000);
        put(&mut n, id, to, Blob, 2);
        assert_eq!(sent(&mut n).len(), 1);
    }
}

#[test]
fn queued_bytes_remain_bounded_across_refills_and_departure_purges_them() {
    let (mut n, [a, b, _]) =
        world(RelayLimits { peer: 512, total: 512, peer_queue: 512, total_queue: 512, ..RelayLimits::default() });
    put(&mut n, 1, b, Blob, 0);
    put(&mut n, 2, a, Control, 0);
    n.tick(NOW + 1000);
    put(&mut n, 1, b, Control, 1);
    assert!(
        matches!(n.poll_output(),Some(NodeOutput::Send{conn:ConnId(1),message:NodeToClient::RelayBusy{peer,..}}) if peer==b)
    );
    assert!(matches!(
        n.poll_output(),
        Some(NodeOutput::Send { conn: ConnId(2), message: NodeToClient::RelayBusy { .. } })
    ));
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
    let s = signal(&device(1), &device(2), NOW, [RELAY_PREFIX, &[1, 3], &[0; 80]].concat());
    for _ in 0..300 {
        n.received(ConnId(1), ClientToNode::Signal { to: b, signal: s.clone() }, NOW);
    }
    assert!(drain(&mut n).is_empty());
    n.received(ConnId(3), ClientToNode::Signal { to: b, signal: s }, NOW);
    assert!(drain(&mut n).is_empty());
    put(&mut n, 1, b, Pose, u64::MAX);
    assert_eq!(drain(&mut n), [bye(1, ByeReason::ProtocolError), close(1)]);
}

#[test]
fn refused_replacement_keeps_the_last_admitted_pose() {
    let (mut n, [_, b, _]) = world(RelayLimits { peer: 512, ..Default::default() });
    for i in 0..3 {
        put(&mut n, 1, b, Pose, i);
    }
    assert_eq!(sent(&mut n), [(2, Pose, 1)]);
}
#[test]
fn no_consent_no_bytes_and_no_charge_to_the_recipient() {
    let (mut n, [a, b, c]) = world(RelayLimits { peer: 256, ..Default::default() });
    n.forget_relay(a, b);
    for i in 0..1000 {
        put(&mut n, 1, b, Control, i);
    }
    put(&mut n, 2, c, Control, 0);
    assert_eq!(sent(&mut n), [(3, Control, 0)]);
}
#[test]
fn blocked_recipient_expires_without_stopping_another_link() {
    let (mut n, [_, b, c]) = world(RelayLimits::default());
    put(&mut n, 1, b, Blob, 0);
    assert!(n.poll_output_when(|_| false).is_none());
    // A phone that changes cells stands still for seconds and reads on.
    n.tick(NOW + 4500);
    assert!(n.poll_output_when(|_| false).is_none());
    n.tick(NOW + 5001);
    assert_eq!(drain(&mut n).len(), 2);
    put(&mut n, 1, c, Control, 0);
    assert_eq!(sent(&mut n), [(3, Control, 0)]);
}
#[test]
fn signing_back_in_does_not_refill_the_device_budget() {
    let (mut n, [_, b, c]) = world(RelayLimits { peer: 256, ..Default::default() });
    put(&mut n, 1, b, Blob, 0);
    drain(&mut n);
    n.disconnected(ConnId(1), NOW);
    sign_in(&mut n, &device(1), 4, NOW);
    announce(&mut n, 4, [0.; 3], NOW);
    n.tick(NOW + 250);
    drain(&mut n);
    allow(&mut n, &device(1), &device(3));
    put(&mut n, 4, c, Control, 1);
    assert!(n.poll_output().is_none(), "reconnecting did not erase the debt");
    n.tick(NOW + 1000);
    assert_eq!(sent(&mut n), [(3, Control, 1)]);
}

fn busy_for(o: &NodeOutput, id: u64, p: PeerKey) -> bool {
    matches!(o, NodeOutput::Send { conn, message: NodeToClient::RelayBusy { peer, .. } } if *conn == ConnId(id) && *peer == p)
}
fn big(n: &mut Node, id: u64, to: PeerKey, class: RelayClass, sequence: u64) {
    let frame = RelayFrame { class, sequence, ciphertext: vec![4; 16384 + 16] };
    n.received(ConnId(id), ClientToNode::Relay { to, frame }, n.now_ms);
}

fn crowd(count: u8, at: impl Fn(usize) -> f32) -> (Node, Vec<DeviceIdentity>) {
    let mut n = Node::new(NodeConfig { relay: RelayLimits::default(), ..NodeConfig::new(config().id) }, [7; 32]);
    let devs: Vec<_> = (1..=count).map(device).collect();
    for (i, d) in devs.iter().enumerate() {
        sign_in(&mut n, d, i as u64 + 1, T0);
        announce(&mut n, i as u64 + 1, [at(i), 0., 0.], T0);
    }
    n.tick(NOW);
    drain(&mut n);
    (n, devs)
}
// victim=0, partner=1, attackers 2.. ; every link has a full handshake (victim's client answers by itself).
fn contested(attackers: usize, class: RelayClass, honest: RelayClass) -> (u32, u32) {
    let (mut n, devs) = crowd(2 + attackers as u8, |i| i as f32);
    let v = key(&devs[0]);
    allow(&mut n, &devs[0], &devs[1]);
    for a in 0..attackers {
        allow(&mut n, &devs[0], &devs[a + 2]);
    }
    let (mut cut, mut ok) = (0, 0);
    let mut again = vec![];
    for step in 0..78u64 {
        n.tick(NOW + step * 125);
        for a in 0..attackers as u64 {
            if class != Pose {
                for s in 0..3 {
                    big(&mut n, a + 3, v, class, step * 3 + s);
                }
            }
            for s in 0..if class == Pose { 130 } else { 40 } {
                put(&mut n, a + 3, v, class, s);
            }
        }
        if honest == Blob {
            big(&mut n, 2, v, Blob, step)
        } else {
            put(&mut n, 2, v, honest, step)
        };
        for o in drain(&mut n) {
            if busy_for(&o, 2, v) {
                cut += 1;
                again.push(1);
            }
            for a in 0..attackers {
                if busy_for(&o, a as u64 + 3, v) {
                    again.push(a + 2);
                }
            }
            if matches!(&o, NodeOutput::Send { conn: ConnId(1), message: NodeToClient::Relay { from, .. } } if *from == key(&devs[1]))
            {
                ok += 1;
            }
        }
        // attackers and partner both reopen (bounded by the pair's setup bucket)
        if step % 4 == 0 {
            for i in again.drain(..) {
                reopen(&mut n, &devs[0], &devs[i]);
            }
        }
    }
    (cut, ok)
}
fn reopen(n: &mut Node, a: &DeviceIdentity, b: &DeviceIdentity) {
    let (a, b) = if key(a) < key(b) { (a, b) } else { (b, a) };
    let now = n.now_ms;
    let s = signal(a, b, now, [RELAY_PREFIX, &[1, 1], &[0; 32]].concat());
    let reply = [RELAY_PREFIX, &[1, 2], &s.signature.0.0, &[0; 48]].concat();
    n.signal(key(a), key(b), s);
    n.signal(key(b), key(a), signal(b, a, now, reply));
}

#[test]
fn neighbours_cannot_exhaust_another_links_reserve() {
    for load in [Control, Blob, Pose] {
        for ordinary in [Control, Pose, Blob] {
            let (cuts, delivered) = contested(3, load, ordinary);
            assert_eq!(cuts, 0, "{load:?} vs {ordinary:?}");
            assert!(delivered > 30, "{load:?} vs {ordinary:?}: {delivered}");
        }
    }
}

// Each receiver releases a chunk of the sender's window on delivery. No
// sender can put more than four 16 KiB chunks in flight on a link.
fn downloads(pairs: usize, shared: bool) {
    let (mut n, devs) = crowd(if shared { 3 } else { 2 * pairs as u8 }, |i| {
        if shared { i as f32 } else { (i / 2) as f32 * 1000. + (i % 2) as f32 }
    });
    let mut sent = vec![0u64; pairs];
    let mut received = sent.clone();
    let mut sources = std::collections::BTreeMap::new();
    for p in 0..pairs {
        let (a, b) = if shared { (p + 1, 0) } else { (p * 2, p * 2 + 1) };
        sources.insert(key(&devs[a]), p);
        allow(&mut n, &devs[a], &devs[b]);
    }
    for tick in 0..8000 {
        n.tick(NOW + tick);
        if tick % 85 == 0 {
            for p in 0..pairs {
                if sent[p] < 70 && sent[p] - received[p] < 4 {
                    let (a, b) = if shared { (p + 1, 0) } else { (p * 2, p * 2 + 1) };
                    big(&mut n, a as u64 + 1, key(&devs[b]), Blob, sent[p]);
                    sent[p] += 1;
                }
            }
        }
        for output in drain(&mut n) {
            match output {
                NodeOutput::Send { message: NodeToClient::Relay { from, frame }, .. } => {
                    let p = sources[&from];
                    assert_eq!(frame.sequence, received[p]);
                    received[p] += 1;
                }
                NodeOutput::Send { message: NodeToClient::RelayBusy { .. }, .. } => panic!("cut a paced link"),
                _ => {}
            }
        }
        if tick == 5500 {
            assert!(received.iter().all(|&count| count > 28), "starvation: {received:?}");
        }
    }
    assert_eq!(received, vec![70; pairs]);
}
#[test]
fn paced_uploads_wait_for_visitor_and_node_credit() {
    downloads(2, true);
    downloads(60, false);
}

#[test]
fn waiting_poses_keep_their_position() {
    let (mut n, [_, b, _]) = world(RelayLimits::default());
    put(&mut n, 1, b, Pose, 0);
    put(&mut n, 3, b, Pose, 1);
    put(&mut n, 1, b, Pose, 2);
    assert_eq!(sent(&mut n), [(2, Pose, 2), (2, Pose, 1)]);
}

#[test]
fn rejected_poses_consume_only_the_senders_input_allowance() {
    let (mut n, [a, b, c]) = world(RelayLimits::default());
    for i in 0..2048 {
        put(&mut n, 1, b, Pose, i);
    }
    put(&mut n, 1, c, Pose, 2049);
    put(&mut n, 2, c, Pose, 2050);
    assert_eq!(sent(&mut n), [(2, Pose, 63), (3, Pose, 2050)]);
    put(&mut n, 3, a, Control, 0);
    assert_eq!(sent(&mut n), [(1, Control, 0)]);
}

#[test]
fn malformed_handshakes_cost_only_the_sender_and_close_bypasses_limits() {
    let (mut n, devs) = crowd(18, |i| i as f32);
    let (a, b) = if key(&devs[0]) < key(&devs[1]) { (&devs[0], &devs[1]) } else { (&devs[1], &devs[0]) };
    for sender in &devs[2..] {
        let junk = signal(sender, a, NOW, [RELAY_PREFIX, &[1, 3], &[0; 80]].concat());
        for _ in 0..16 {
            n.signal(key(sender), key(a), junk.clone());
        }
    }
    assert!(drain(&mut n).is_empty());
    let request = signal(a, b, NOW, [RELAY_PREFIX, &[1, 1], &[0; 32]].concat());
    let tag = request.signature.0.0;
    n.signal(key(a), key(b), request);
    assert_eq!(drain(&mut n).len(), 1);
    let mut bad = tag;
    bad[63] ^= 1;
    let reply = |prev: [u8; 64]| signal(b, a, NOW, [RELAY_PREFIX, &[1, 2], &prev, &[0; 48]].concat());
    n.signal(key(b), key(a), reply(bad));
    assert!(drain(&mut n).is_empty());
    n.signal(key(b), key(a), reply(tag));
    assert_eq!(drain(&mut n).len(), 1);
    let junk = signal(a, b, NOW, [RELAY_PREFIX, &[1, 4], &[0; 80]].concat());
    for _ in 0..256 {
        n.signal(key(a), key(b), junk.clone());
    }
    assert!(drain(&mut n).is_empty());
    let close = signal(a, b, NOW + 1, [RELAY_PREFIX, &[1, 5], &tag[..16]].concat());
    n.signal(key(a), key(b), close.clone());
    n.signal(key(a), key(b), close);
    assert_eq!(drain(&mut n).len(), 1);
}

#[test]
fn at_memory_capacity_the_heaviest_pair_yields() {
    for limits in [
        RelayLimits { peer_queue: 1024, ..Default::default() },
        RelayLimits { total_queue: 1024, ..Default::default() },
    ] {
        let (mut n, [a, b, _]) = world(limits);
        for i in 0..4 {
            put(&mut n, 1, b, Control, i);
        }
        put(&mut n, 3, b, Control, 0);
        let out = drain(&mut n);
        assert!(out.iter().any(|o| busy_for(o, 1, b)));
        assert!(out.iter().any(|o| busy_for(o, 2, a)));
        assert!(matches!(out.last(), Some(NodeOutput::Send { conn: ConnId(2), message: NodeToClient::Relay { .. } })));
    }
}

#[test]
fn a_light_pair_makes_progress_during_node_wide_overload() {
    const HEAVY: usize = 80;
    for class in [Control, Blob] {
        let (mut n, devs) = crowd((HEAVY + 1) as u8 * 2, |i| (i / 2) as f32 * 1000. + (i % 2) as f32);
        let pairs = devs.as_chunks::<2>().0;
        for [first, second] in pairs {
            allow(&mut n, first, second);
        }
        let mut delivered = 0;
        for step in 0..40 {
            n.tick(NOW + step * 125);
            for (p, dev) in pairs.iter().enumerate() {
                let source = 2 * p as u64 + 1;
                if p == HEAVY {
                    big(&mut n, source, key(&dev[1]), class, step);
                } else {
                    for i in 0..2 {
                        big(&mut n, source, key(&dev[1]), class, step * 2 + i);
                    }
                }
            }
            for output in drain(&mut n) {
                match output {
                    NodeOutput::Send { conn, message: NodeToClient::RelayBusy { .. } } if conn.0 % 2 == 1 => {
                        let p = conn.0 as usize / 2;
                        assert_ne!(p, HEAVY, "cut the light {class:?} pair at step {step}");
                        reopen(&mut n, &devs[p * 2], &devs[p * 2 + 1]);
                    }
                    NodeOutput::Send { conn, message: NodeToClient::Relay { .. } } if conn.0 == devs.len() as u64 => {
                        delivered += 1
                    }
                    _ => {}
                }
            }
        }
        assert!(delivered >= 30, "{class:?} delivered {delivered}");
    }
}

#[test]
fn a_slow_writer_serves_reserved_traffic_before_bulk_control() {
    let (mut n, [_, b, _]) = world(RelayLimits::default());
    for seq in 0..3 {
        big(&mut n, 1, b, Control, seq);
    }
    put(&mut n, 3, b, Pose, 0);
    put(&mut n, 3, b, Control, 0);
    assert_eq!(sent(&mut n), [(2, Control, 0), (2, Pose, 0), (2, Control, 0), (2, Control, 1), (2, Control, 2)]);
}

// Device 1 hosts and device 0 downloads as the real client does, in a 64 KiB window. Attackers
// each keep up a steady flood to one of the two. Returns chunks, poses and cuts of the honest link.
fn flooded_download(attackers: usize, class: RelayClass, size: usize, victim: usize) -> (u64, u32, u32) {
    let (mut n, devs) = crowd(2 + attackers as u8, |i| i as f32);
    let to = key(&devs[victim]);
    allow(&mut n, &devs[0], &devs[1]);
    for attacker in &devs[2..] {
        allow(&mut n, &devs[victim], attacker);
    }
    let cost = size as u64 + 128;
    let mut waiting = vec![0u64; attackers];
    let (mut sent, mut chunks, mut poses, mut cuts) = (0, 0, 0, 0);
    for t in 0..10_000 {
        n.tick(NOW + t);
        if t % 1000 == 999 {
            for i in 0..devs.len() {
                announce(&mut n, i as u64 + 1, [i as f32, 0., 0.], NOW + t);
            }
        }
        for (a, waiting) in waiting.iter_mut().enumerate() {
            // 200 KiB/s stays below what the node calls excess.
            if t % (cost * 1000).div_ceil(200 * 1024) == 0 && *waiting + cost < 60 * 1024 {
                *waiting += cost;
                let frame = RelayFrame { class, sequence: 0, ciphertext: vec![4; size] };
                n.received(ConnId(a as u64 + 3), ClientToNode::Relay { to, frame }, NOW + t);
            }
        }
        if t % 85 == 0 && sent - chunks < 4 {
            big(&mut n, 2, key(&devs[0]), Blob, sent);
            sent += 1;
        }
        if t % 125 == 0 {
            put(&mut n, 2, key(&devs[0]), Pose, t);
        }
        for output in drain(&mut n) {
            cuts += u32::from(busy_for(&output, 1, key(&devs[1])));
            let NodeOutput::Send { message: NodeToClient::Relay { from, frame }, .. } = output else { continue };
            match devs.iter().position(|d| key(d) == from).unwrap() {
                1 if frame.class == Blob => chunks += 1,
                1 => poses += 1,
                a => waiting[a - 2] -= cost,
            }
        }
    }
    (chunks, poses, cuts)
}

#[test]
fn flooding_either_end_leaves_a_download_its_share() {
    for victim in [0, 1] {
        // A quarter of 448 KiB/s, or of 256 for downloads, in 16 KiB chunks over 10 s.
        for (class, size, share) in [(Control, 1000, 70), (Control, 16384, 70), (Blob, 1900, 40)] {
            let (chunks, poses, cuts) = flooded_download(3, class, size, victim);
            assert!(chunks * 10 >= share * 9, "{class:?} of {size} at {victim}: {chunks} chunks");
            assert_eq!((poses, cuts), (80, 0), "{class:?} of {size} at {victim}");
        }
    }
    // Many light links together hold far more than any one of them.
    for class in [Control, Blob] {
        let (chunks, poses, cuts) = flooded_download(16, class, 1900, 0);
        assert!(chunks >= 8, "{class:?}: {chunks} chunks");
        assert_eq!((poses, cuts), (80, 0), "{class:?}");
    }
}

#[test]
fn a_visitor_may_fill_a_window_from_every_neighbour() {
    let (mut n, devs) = crowd(33, |i| i as f32 / 10.);
    for host in &devs[1..] {
        allow(&mut n, &devs[0], host);
    }
    for host in 2..=33 {
        for sequence in 0..4 {
            big(&mut n, host, key(&devs[0]), Blob, sequence);
        }
    }
    let mut chunks = 0;
    for t in 0..10_000 {
        n.tick(NOW + t);
        if t % 1000 == 999 {
            for i in 0..devs.len() {
                announce(&mut n, i as u64 + 1, [i as f32 / 10., 0., 0.], NOW + t);
            }
        }
        for output in drain(&mut n) {
            match output {
                NodeOutput::Send { message: NodeToClient::Relay { .. }, .. } => chunks += 1,
                NodeOutput::Send { message: NodeToClient::RelayBusy { .. }, .. } => panic!("cut a paced link"),
                _ => {}
            }
        }
    }
    assert_eq!(chunks, 32 * 4);
}

#[test]
fn control_from_many_links_alternates_with_poses() {
    let (mut n, [_, b, _]) = world(RelayLimits::default());
    for sequence in 0..3 {
        put(&mut n, 1, b, Control, sequence);
    }
    put(&mut n, 3, b, Pose, 0);
    put(&mut n, 1, b, Pose, 1);
    assert_eq!(sent(&mut n), [(2, Control, 0), (2, Pose, 0), (2, Control, 1), (2, Pose, 1), (2, Control, 2)]);
}

// The node cannot tell a made-up request from a real one.
#[test]
fn requests_from_neighbours_leave_room_for_ones_own_handshakes() {
    let (mut n, mut devs) = crowd(32, |i| i as f32 / 10.);
    devs.sort_by_key(key);
    let ids: std::collections::BTreeMap<_, _> = n.sessions.iter().map(|(p, s)| (*p, s.conn)).collect();
    let (victim, friend) = (&devs[30], &devs[31]);
    for t in 0..3000 {
        n.tick(NOW + t);
        if t % 1000 == 999 {
            for &conn in ids.values() {
                announce(&mut n, conn.0, [conn.0 as f32 / 10., 0., 0.], NOW + t);
            }
            drain(&mut n);
        }
        if t % 20 == 0 {
            for attacker in &devs[..30] {
                let mut made_up = signal(friend, victim, 1, [RELAY_PREFIX, &[1, 1], &[0; 32]].concat());
                made_up.signature.0.0[..8].copy_from_slice(&t.to_le_bytes());
                n.received(ids[&key(attacker)], ClientToNode::Signal { to: key(victim), signal: made_up }, NOW + t);
            }
            drain(&mut n);
        }
        if t % 500 == 499 {
            let request = signal(victim, friend, NOW + t, [RELAY_PREFIX, &[1, 1], &[0; 32]].concat());
            let reply = [RELAY_PREFIX, &[1, 2], &request.signature.0.0, &[0; 48]].concat();
            let reply = signal(friend, victim, NOW + t, reply);
            n.received(ids[&key(victim)], ClientToNode::Signal { to: key(friend), signal: request }, NOW + t);
            n.received(ids[&key(friend)], ClientToNode::Signal { to: key(victim), signal: reply }, NOW + t);
            assert_eq!(drain(&mut n).len(), 2, "at {t}");
        }
    }
}

#[test]
fn the_lowest_total_still_carries_the_longest_messages() {
    assert!(RelayLimits::with_total(RelayLimits::MIN_TOTAL - 1).is_none());
    let lowest = RelayLimits::with_total(RelayLimits::MIN_TOTAL).unwrap();
    let default = RelayLimits::default();
    assert_eq!((lowest.total_blob, lowest.peer, lowest.total_queue), (50_000, default.peer, default.peer_queue));
    assert_eq!(RelayLimits::with_total(1_000_000).unwrap().total_queue, 16_000_000);
    let same = RelayLimits::with_total(default.total).unwrap();
    assert_eq!((same.total_blob, same.total_queue), (default.total_blob, default.total_queue));
    for class in [Control, Blob] {
        let (mut n, [_, b, _]) = world(lowest);
        let frame = RelayFrame { class, sequence: 0, ciphertext: vec![4; class.max_plaintext() + 16] };
        n.received(ConnId(1), ClientToNode::Relay { to: b, frame }, NOW);
        // A message of more than 64 KiB counts as excess for a second, and there is less for that.
        let mut passed = sent(&mut n);
        n.tick(NOW + 1001);
        passed.extend(sent(&mut n));
        assert_eq!(passed, [(2, class, 0)]);
    }
}

// Four pairs far apart, under the lowest total. Three move and download 256 KiB each, in a 64 KiB
// window as the real client does. The fourth floods with short messages of the one class, or with
// signals, each as soon as it may.
#[test]
fn under_the_lowest_total_poses_pass_and_downloads_go_on_beside_a_flood() {
    const SECONDS: u64 = 30;
    for flood in [None, Some(Control), Some(Blob)] {
        let (mut n, devs) = crowd(8, |i| (i / 2) as f32 * 1000. + (i % 2) as f32);
        n.config.relay = RelayLimits::with_total(RelayLimits::MIN_TOTAL).unwrap();
        let pairs = devs.as_chunks::<2>().0;
        for [a, b] in pairs {
            allow(&mut n, a, b);
        }
        let (mut started, mut chunks, mut poses, mut held, mut passed) = ([0; 3], [0; 3], 0, 0, 0);
        for t in 0..SECONDS * 1000 {
            n.tick(NOW + t);
            for i in 0..devs.len() {
                if t % 1000 == 999 {
                    announce(&mut n, i as u64 + 1, [(i / 2) as f32 * 1000. + (i % 2) as f32, 0., 0.], NOW + t);
                }
                if t % 125 == 0 && i < 6 {
                    put(&mut n, i as u64 + 1, key(&devs[i ^ 1]), Pose, t);
                }
            }
            for p in 0..3 {
                if started[p] < 16 && started[p] - chunks[p] < 4 {
                    big(&mut n, p as u64 * 2 + 1, key(&pairs[p][1]), Blob, started[p]);
                    started[p] += 1;
                }
            }
            let [from, to] = &pairs[3];
            match flood {
                Some(class) if held < 32 => {
                    let frame = RelayFrame { class, sequence: t, ciphertext: vec![4; 1900] };
                    n.received(ConnId(7), ClientToNode::Relay { to: key(to), frame }, NOW + t);
                    held += 1;
                }
                Some(_) => {}
                None => send_signal(&mut n, 7, to, &signal(from, to, t, vec![4; 4000]), NOW + t),
            }
            for output in drain(&mut n) {
                let NodeOutput::Send { conn, message } = output else { panic!("closed") };
                match message {
                    NodeToClient::Relay { frame, .. } => {
                        passed += frame.ciphertext.len() as u64;
                        match frame.class {
                            Pose => poses += 1,
                            _ if conn == ConnId(8) => held -= 1,
                            _ => chunks[conn.0 as usize / 2 - 1] += 1,
                        }
                    }
                    NodeToClient::Signal { signal, .. } => passed += signal.payload.len() as u64,
                    NodeToClient::RelayBusy { .. } => panic!("cut a link beside {flood:?}"),
                    _ => {}
                }
            }
        }
        assert_eq!((poses, chunks), (6 * 8 * SECONDS, [16; 3]), "beside {flood:?}");
        // The second beyond is the burst.
        assert!(passed <= u64::from(RelayLimits::MIN_TOTAL) * (SECONDS + 1), "beside {flood:?}: {passed}");
        assert!(passed > 1_500_000, "beside {flood:?} the flood was no flood: {passed}");
    }
}

// What a stranger next to somebody can send through the node without being asked: signals. `out` counts
// those that come through to the second and to the fourth, who waits for an honest one now and then.
#[test]
fn a_flood_of_signals_neither_fills_a_writer_nor_stops_other_pairs() {
    for length in [0, 200, 4000] {
        let (mut n, devs) = crowd(4, |i| (i / 2) as f32 * 1000. + (i % 2) as f32);
        n.config.relay = RelayLimits::with_total(500_000).unwrap();
        let (flood, honest) = (vec![4; length], vec![5; 600]);
        let mut out = [0; 2];
        for t in 0..1000 {
            n.tick(NOW + t);
            for _ in 0..20 {
                send_signal(&mut n, 1, &devs[1], &signal(&devs[0], &devs[1], t, flood.clone()), NOW + t);
            }
            if t % 50 == 0 {
                send_signal(&mut n, 3, &devs[3], &signal(&devs[2], &devs[3], t, honest.clone()), NOW + t);
            }
            for output in drain(&mut n) {
                match output {
                    NodeOutput::Send { conn: ConnId(2), message: NodeToClient::Signal { .. } } => out[0] += 1,
                    NodeOutput::Send { conn: ConnId(4), message: NodeToClient::Signal { .. } } => out[1] += 1,
                    _ => {}
                }
            }
        }
        // A writer holds 1024 messages (crates/ws). A pair has a second's credit saved up and earns another.
        assert!(out[0] <= 2 * 32 * 1024 / (length + 192), "{length}: {out:?}");
        assert_eq!(out[1], 20, "{length}");
    }
}

#[test]
fn several_who_flood_one_person_cannot_fill_their_writer() {
    let (mut n, devs) = crowd(12, |i| i as f32);
    let mut got = 0;
    for t in 0..1000 {
        n.tick(NOW + t);
        for (i, from) in devs.iter().enumerate().skip(1) {
            send_signal(&mut n, i as u64 + 1, &devs[0], &signal(from, &devs[0], t, Vec::new()), NOW + t);
        }
        got += drain(&mut n)
            .iter()
            .filter(|o| matches!(o, NodeOutput::Send { conn: ConnId(1), message: NodeToClient::Signal { .. } }))
            .count();
    }
    assert!((512..=1024).contains(&got), "{got}");
}
