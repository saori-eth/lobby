//! Signed signals and actual Noise transport between two clients.
use super::*;

use mv_proto::{
    RELAY_PREFIX,
    RelayClass::{self, *},
    RelayFrame,
};

fn pair() -> (Client, Client) {
    let (mut a, mut b) = (client(1), client(2));
    if !is_initiator(&a.key(), &b.key()) {
        std::mem::swap(&mut a, &mut b);
    }
    sign_in(&mut a, N0, T);
    sign_in(&mut b, N0, T);
    introduce(&mut a, N0, &b.identity, true, true, T);
    introduce(&mut b, N0, &a.identity, true, true, T);
    drain(&mut a);
    drain(&mut b);
    (a, b)
}

fn arm(a: &mut Client, b: &mut Client, now: u64) {
    assert!(a.start_relay(b.key(), N0, now));
    assert!(b.start_relay(a.key(), N0, now));
    assert!(!a.start_relay(b.key(), N0, now));
    assert!(!b.start_relay(a.key(), N0, now));
    assert!(drain(b).is_empty());
}

fn take(c: &mut Client) -> Signal {
    let [ClientOutput::SendNode { node: N0, message: ClientToNode::Signal { signal, .. } }]: [ClientOutput; 1] =
        drain(c).try_into().unwrap()
    else {
        panic!("one handshake signal")
    };
    assert!(signal.payload.starts_with(RELAY_PREFIX));
    signal
}

fn step(a: &mut Client, b: &mut Client, now: u64) {
    let signal = take(a);
    deliver_signal(b, N0, &a.identity, signal.clone(), now);
    deliver_signal(b, N0, &a.identity, signal, now);
}

fn connect(a: &mut Client, b: &mut Client, now: u64) {
    arm(a, b, now);
    for _ in 0..2 {
        step(a, b, now);
        step(b, a, now);
    }
    assert_eq!(a.poll_relay(), Some(RelayEvent::Opened(b.key())));
    assert_eq!(b.poll_relay(), Some(RelayEvent::Opened(a.key())));
}

fn seal(a: &mut Client, b: &Client, class: RelayClass, bytes: &[u8]) -> RelayFrame {
    let now = T + 100;
    assert!(a.send_relay_at(b.key(), class, bytes, now));
    if a.relay_upload.deadline().is_some() {
        a.tick(now + 100);
    }
    let [ClientOutput::SendNode { node: N0, message: ClientToNode::Relay { frame, .. } }]: [ClientOutput; 1] =
        drain(a).try_into().unwrap()
    else {
        panic!("one frame")
    };
    frame
}

fn receive(b: &mut Client, a: &Client, frame: RelayFrame) -> Option<RelayEvent> {
    b.node_received(N0, NodeToClient::Relay { from: a.key(), frame }, T);
    b.poll_relay()
}

#[test]
fn simultaneous_start_and_duplicates_open_once_and_authenticate_each_channel() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    for class in [Control, Pose, Blob] {
        let data = vec![0xab; class.max_plaintext()];
        let frame = seal(&mut a, &b, class, &data);
        assert_eq!(frame.sequence, 0);
        assert!(
            ClientToNode::Relay { to: b.key(), frame: frame.clone() }.encode().len() <= mv_proto::MAX_NODE_MESSAGE_LEN
        );
        assert_ne!(&frame.ciphertext[..data.len()], data);
        let mut bad = frame.clone();
        bad.ciphertext[0] ^= 1;
        assert_eq!(receive(&mut b, &a, bad), None);
        assert_eq!(receive(&mut a, &b, frame.clone()), None);
        assert_eq!(receive(&mut b, &a, frame.clone()), Some(RelayEvent::Message(a.key(), class, data)));
        assert_eq!(receive(&mut b, &a, frame), None);
    }
}

#[test]
fn class_and_sequence_are_authenticated_and_only_poses_can_skip() {
    for class in [Control, Blob, Pose] {
        let (mut a, mut b) = pair();
        connect(&mut a, &mut b, T);
        let first = seal(&mut a, &b, class, b"hello");
        let second = seal(&mut a, &b, class, b"later");
        let changed = RelayFrame { class: Pose, sequence: 42, ..first.clone() };
        assert_eq!(receive(&mut b, &a, changed), None);
        if class == Control {
            assert_eq!(receive(&mut b, &a, RelayFrame { class: Blob, ..first.clone() }), None);
        }
        if class == Pose {
            assert!(receive(&mut b, &a, second).is_some());
            assert_eq!(receive(&mut b, &a, first), None);
        } else {
            let forged_gap = RelayFrame { sequence: 42, ..first.clone() };
            assert_eq!(receive(&mut b, &a, forged_gap), None);
            assert_eq!(receive(&mut b, &a, second), Some(RelayEvent::Closed(a.key())));
            assert_eq!(receive(&mut b, &a, first), None);
        }
    }
}

#[test]
fn lost_handshake_steps_expire_and_retry_with_fresh_keys() {
    for dropped in 0..4 {
        let (mut a, mut b) = pair();
        arm(&mut a, &mut b, T);
        for i in 0..dropped {
            if i % 2 == 0 { step(&mut a, &mut b, T) } else { step(&mut b, &mut a, T) }
        }
        let stale = take(if dropped % 2 == 0 { &mut a } else { &mut b });
        assert!(a.poll_relay().is_none());
        a.tick(T + 5000);
        b.tick(T + 5000);
        assert_eq!(a.poll_relay(), Some(RelayEvent::Closed(b.key())));
        if dropped == 3 {
            let close = drain(&mut a)
                .into_iter()
                .find_map(|o| match o {
                    ClientOutput::SendNode { message: ClientToNode::Signal { signal, .. }, .. } => Some(signal),
                    _ => None,
                })
                .unwrap();
            deliver_signal(&mut b, N0, &a.identity, close, T + 5000);
            assert_eq!(b.poll_relay(), Some(RelayEvent::Opened(a.key())));
            assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
        }
        while b.poll_relay().is_some() {}
        drain(&mut a);
        drain(&mut b);
        connect(&mut a, &mut b, T + 5001);
        deliver_signal(&mut a, N0, &b.identity, stale, T + 5002);
        assert!(a.poll_relay().is_none());
    }
}

#[test]
fn wrong_peer_version_type_signature_and_stale_reply_never_advance_an_attempt() {
    let (mut a, mut b) = pair();
    arm(&mut a, &mut b, T);
    let request = take(&mut a);
    let stranger = device(3);
    let wrong = signed(&stranger, &b.key(), T, &request.payload);
    deliver_signal(&mut b, N0, &a.identity, wrong, T);
    for offset in [RELAY_PREFIX.len(), RELAY_PREFIX.len() + 1] {
        let mut bytes = request.payload.clone();
        bytes[offset] += 1;
        let invalid = signed(&a.identity, &b.key(), T + 100, &bytes);
        deliver_signal(&mut b, N0, &a.identity, invalid, T);
    }
    let mut forged = request.clone();
    forged.payload[RELAY_PREFIX.len() + 2] ^= 1;
    deliver_signal(&mut b, N0, &a.identity, forged, T);
    assert!(drain(&mut b).is_empty());
    deliver_signal(&mut b, N0, &a.identity, request, T);
    let old = take(&mut b);
    a.close_relay(b.key());
    b.close_relay(a.key());
    a.poll_relay();
    b.poll_relay();
    drain(&mut a);
    drain(&mut b);
    arm(&mut a, &mut b, T + 1);
    deliver_signal(&mut a, N0, &b.identity, old, T + 1);
    assert!(a.poll_relay().is_none());
    step(&mut a, &mut b, T + 1);
    step(&mut b, &mut a, T + 1);
    step(&mut a, &mut b, T + 1);
    step(&mut b, &mut a, T + 1);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Opened(b.key())));
}

#[test]
fn routes_use_node_ids_and_losing_the_route_forgets_the_keys() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    let frame = seal(&mut a, &b, Pose, b"old");
    sign_in(&mut b, N1, T);
    introduce(&mut b, N1, &a.identity, true, true, T);
    assert_eq!(b.relay_routes(a.key()), [N0, N1]);
    b.node_disconnected(N0, T);
    assert_eq!(b.relay_routes(a.key()), [N1]);
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
    a.close_relay(b.key());
    a.poll_relay();
    drain(&mut a);
    sign_in(&mut b, N0, T + 1);
    introduce(&mut b, N0, &a.identity, true, true, T + 1);
    drain(&mut b);
    connect(&mut a, &mut b, T + 1);
    assert_eq!(receive(&mut b, &a, frame), None);
    let fresh = seal(&mut a, &b, Pose, b"old");
    assert!(receive(&mut b, &a, fresh).is_some());
}

#[test]
fn the_last_nonce_closes_the_link() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    super::super::relay::set_last_nonce(&mut a, b.key());
    assert!(a.send_relay(b.key(), Pose, b"last"));
    let Some(ClientOutput::SendNode { message: ClientToNode::Relay { frame, .. }, .. }) = a.poll_output() else {
        panic!()
    };
    assert_eq!(frame.sequence, (1 << 62) - 1);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Closed(b.key())));
    assert!(!a.send_relay(b.key(), Pose, b"again"));
    assert!(receive(&mut b, &a, frame).is_some());
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
}

#[test]
fn a_late_responder_uses_the_verified_request_despite_faster_direct_signals() {
    let (mut a, mut b) = pair();
    sign_in(&mut a, N1, T);
    sign_in(&mut b, N1, T);
    introduce(&mut a, N1, &b.identity, true, true, T);
    introduce(&mut b, N1, &a.identity, true, true, T);
    drain(&mut a);
    drain(&mut b);
    assert!(a.start_relay(b.key(), N0, T));
    let request = take(&mut a);
    let other = signed(&a.identity, &b.key(), T + 1, b"candidate");
    deliver_signal(&mut b, N1, &a.identity, other, T + 10);
    drain(&mut b);
    deliver_signal(&mut b, N0, &a.identity, request, T + 50);
    assert_eq!(b.requested_relay(a.key()), Some(N0));
    assert!(b.start_relay(a.key(), N0, T + 100));
    step(&mut b, &mut a, T + 150);
    step(&mut a, &mut b, T + 200);
    step(&mut b, &mut a, T + 250);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Opened(b.key())));
}
#[test]
fn stale_busy_is_scoped_to_the_route_and_a_signed_close_reaches_the_peer() {
    let (mut a, mut b) = pair();
    arm(&mut a, &mut b, T);
    let request = take(&mut a);
    let attempt = request.signature.0.0[..16].try_into().unwrap();
    deliver_signal(&mut b, N0, &a.identity, request, T);
    step(&mut b, &mut a, T);
    step(&mut a, &mut b, T);
    step(&mut b, &mut a, T);
    a.poll_relay();
    b.poll_relay();
    a.close_relay(b.key());
    step(&mut a, &mut b, T + 1);
    assert_eq!(a.poll_relay(), Some(RelayEvent::Closed(b.key())));
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
    connect(&mut a, &mut b, T + 2);
    a.node_received(N0, NodeToClient::RelayBusy { peer: b.key(), attempt }, T + 3);
    assert!(a.poll_relay().is_none());
    assert!(a.send_relay(b.key(), Pose, b"ok"));
}

#[test]
fn fresh_request_replaces_orphan_after_lost_close() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    a.close_relay(b.key());
    drain(&mut a);
    a.poll_relay();
    assert!(a.start_relay(b.key(), N0, T + 1));
    step(&mut a, &mut b, T + 1);
    assert_eq!(b.poll_relay(), Some(RelayEvent::Closed(a.key())));
    assert!(b.start_relay(a.key(), N0, T + 2));
    step(&mut b, &mut a, T + 2);
    step(&mut a, &mut b, T + 2);
    step(&mut b, &mut a, T + 2);
    assert!(matches!(a.poll_relay(), Some(RelayEvent::Opened(_))));
}

#[test]
fn replays_of_every_signal_never_cut_an_open_link() {
    let (mut a, mut b) = pair();
    let mut seen = vec![];
    for round in 0..3 {
        let now = T + round * 10;
        assert!(a.start_relay(b.key(), N0, now));
        assert!(b.start_relay(a.key(), N0, now));
        for i in 0..4 {
            let s = if i % 2 == 0 { take(&mut a) } else { take(&mut b) };
            let (from, to) = if i % 2 == 0 { (&mut a, &mut b) } else { (&mut b, &mut a) };
            deliver_signal(to, N0, &from.identity, s.clone(), now);
            seen.push((i % 2 == 0, s));
        }
        while a.poll_relay().is_some() {}
        while b.poll_relay().is_some() {}
        for (to_b, s) in &seen {
            if *to_b {
                deliver_signal(&mut b, N0, &a.identity, s.clone(), now);
            } else {
                deliver_signal(&mut a, N0, &b.identity, s.clone(), now);
            }
        }
        assert!(a.poll_relay().is_none() && b.poll_relay().is_none());
        for class in [Control, Blob, Pose] {
            let f = seal(&mut a, &b, class, b"ok");
            assert!(receive(&mut b, &a, f).is_some());
        }
        drain(&mut b); // the blob acknowledgement
        if round == 2 {
            break;
        }
        a.close_relay(b.key());
        let s = take(&mut a);
        deliver_signal(&mut b, N0, &a.identity, s.clone(), now);
        seen.push((true, s));
        while a.poll_relay().is_some() {}
        while b.poll_relay().is_some() {}
        a.tick(now + 2000);
        b.tick(now + 2000);
        drain(&mut a);
        drain(&mut b);
    }
}
#[test]
fn another_node_cannot_cut_a_link_it_does_not_carry() {
    let (mut a, mut b) = pair();
    sign_in(&mut a, N1, T);
    introduce(&mut a, N1, &b.identity, true, true, T);
    drain(&mut a);
    sign_in(&mut b, N1, T);
    introduce(&mut b, N1, &a.identity, true, true, T);
    drain(&mut b);
    // N1 withholds a request and its close, then the pair opens on N0.
    assert!(a.start_relay(b.key(), N1, T));
    let grab = |c: &mut Client| {
        drain(c)
            .into_iter()
            .filter_map(|o| match o {
                ClientOutput::SendNode { message: ClientToNode::Signal { signal, .. }, .. } => Some(signal),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let mut held = grab(&mut a);
    a.close_relay(b.key());
    held.extend(grab(&mut a));
    assert_eq!(held.len(), 2);
    while a.poll_relay().is_some() {}
    assert!(a.start_relay(b.key(), N0, T + 1));
    assert!(b.start_relay(a.key(), N0, T + 1));
    let mut tag = [0; 16];
    for i in 0..4 {
        let (f, t) = if i % 2 == 0 { (&mut a, &mut b) } else { (&mut b, &mut a) };
        let s = take(f);
        if i == 0 {
            tag = s.signature.0.0[..16].try_into().unwrap();
        }
        deliver_signal(t, N0, &f.identity, s, T + 1);
    }
    while a.poll_relay().is_some() {}
    while b.poll_relay().is_some() {}
    for s in held {
        deliver_signal(&mut b, N1, &a.identity, s.clone(), T + 2);
        deliver_signal(&mut b, N0, &a.identity, s, T + 2);
    }
    let keys = [a.key(), b.key()];
    for c in [&mut a, &mut b] {
        for p in keys {
            c.node_received(N1, NodeToClient::RelayBusy { peer: p, attempt: tag }, T + 2);
        }
        assert!(c.poll_relay().is_none());
    }
}

#[test]
fn only_fresh_authenticated_receipts_release_sealed_blob_bytes() {
    let (mut a, mut b) = pair();
    connect(&mut a, &mut b, T);
    let first = seal(&mut a, &b, Blob, &[1; 4096]);
    assert!(a.send_relay(b.key(), Blob, &[2; 2048]));
    assert_eq!(a.relay_queued(b.key()), 6144);
    assert!(receive(&mut b, &a, first.clone()).is_some());
    assert!(receive(&mut b, &a, first).is_none());
    let [ClientOutput::SendNode { message: ClientToNode::Relay { frame, .. }, .. }]: [ClientOutput; 1] =
        drain(&mut b).try_into().unwrap()
    else {
        panic!("expected exactly one receipt")
    };
    let mut bad = frame.clone();
    bad.ciphertext[0] ^= 1;
    assert_eq!(receive(&mut a, &b, bad), None);
    assert_eq!(a.relay_queued(b.key()), 6144);
    for _ in 0..2 {
        assert_eq!(receive(&mut a, &b, frame.clone()), None);
        assert_eq!(a.relay_queued(b.key()), 2048);
    }
    // An authenticated peer cannot acknowledge unsent bytes.
    let excess = seal(&mut b, &a, Control, &[0xfe, 0, 0, 0, 1]);
    assert_eq!(receive(&mut a, &b, excess), Some(RelayEvent::Closed(b.key())));
    assert_eq!(a.relay_queued(b.key()), 0);
}
