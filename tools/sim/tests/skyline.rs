//! Full-size claims, simultaneous cold readers, then no changes. Measure
//! only architecture traffic (encoded application messages, excluding TCP/TLS).
use mv_identity::{Bytes32, RootKey};
use mv_node_core::{ConnId, Node, NodeConfig, NodeOutput};
use mv_proto::{
    BlockBounds, ClientToNode, DOMAIN_NODE_AUTH, Facade, FacadeDelta, Message, NODE_VERSION, NodeId, NodeToClient,
    auth_message,
};
use std::{collections::BTreeSet, time::Instant};

fn sign_in(node: &mut Node, id: u64, now: u64) {
    let mut seed = [0; 32];
    seed[..8].copy_from_slice(&id.to_le_bytes());
    let identity = RootKey::from_seed(&seed).device(&seed, u64::MAX);
    let conn = ConnId(id);
    node.connected(conn, now);
    let Some(NodeOutput::Send { message: NodeToClient::Challenge { node: n, nonce }, .. }) = node.poll_output() else {
        panic!("no challenge")
    };
    node.received(
        conn,
        ClientToNode::Auth {
            version: NODE_VERSION,
            cert: identity.cert,
            signature: identity.key.sign(DOMAIN_NODE_AUTH, &auth_message(&n, &nonce)),
        },
        now,
    );
    assert!(matches!(node.poll_output(), Some(NodeOutput::Send { message: NodeToClient::Welcome(_), .. })));
    assert!(matches!(node.poll_output(), Some(NodeOutput::Send { message: NodeToClient::Avatars(_), .. })));
}

#[test]
fn simultaneous_skyline_readers() {
    const READERS: usize = 16;
    const HOSTS: usize = 1000;
    let mut config = NodeConfig::new(NodeId(Bytes32([2; 32])));
    config.session.session_ttl_ms = 120_000;
    let mut node = Node::new(config, [1; 32]);
    let publication = ClientToNode::PublishFacade([0, 128, 255, 63, 0, 255].repeat(Facade::MAX_BYTES / 6)).encode();
    assert!(publication.len() <= 220);
    for i in 0..HOSTS {
        let conn = ConnId(i as u64);
        sign_in(&mut node, conn.0, 0);
        let bounds = BlockBounds {
            min: [(i as i32 % 32 - 16) * 64 + 12, (i as i32 / 32 - 16) * 64 + 12],
            size: [20, 20],
            height: 60,
        };
        node.received(conn, ClientToNode::Claim { bounds, max_visitors: 1 }, 0);
        assert!(matches!(node.poll_output(), Some(NodeOutput::Send { message: NodeToClient::Claimed { .. }, .. })));
        node.received(conn, ClientToNode::decode(&publication).unwrap(), 0);
        assert!(node.poll_output().is_none());
    }
    for i in HOSTS..HOSTS + READERS {
        sign_in(&mut node, i as u64, 0);
        let c = ConnId(i as u64);
        node.received(c, ClientToNode::WatchSkyline(32), 0);
        node.received(c, ClientToNode::Announce { position: [0.; 3], velocity: [0.; 3] }, 0);
    }
    let mut seen = vec![BTreeSet::new(); READERS];
    let mut wire = [0; READERS];
    let mut upgraded = vec![BTreeSet::new(); READERS];
    let mut peak = 0;
    let mut first = [None; READERS];
    let mut arrived = [None; READERS];
    let mut done = 0;
    let mut slices = 0;
    let timer = Instant::now();
    for turn in 0..400 {
        let now = 125 * turn;
        node.tick(now);
        let mut batch = [0; READERS];
        while let Some(out) = node.poll_output() {
            if let NodeOutput::Send { conn, message: message @ NodeToClient::Skyline(_) } = out {
                let idx = conn.0 as usize - HOSTS;
                let bytes = message.encode();
                batch[idx] += bytes.len();
                wire[idx] += bytes.len();
                let NodeToClient::Skyline(items) = NodeToClient::decode(&bytes).unwrap() else { panic!() };
                let items = FacadeDelta::batch(&items).unwrap();
                if first[idx].is_none() {
                    assert!(items.iter().any(|f| matches!(f, FacadeDelta::Extend(_, _))));
                    assert!(items.iter().filter(|f| matches!(f, FacadeDelta::Set(_))).count() >= 10);
                    first[idx] = Some(now);
                }
                for item in items {
                    match item {
                        FacadeDelta::Set(f) => {
                            assert_eq!(f.parts.len(), 36);
                            assert!(seen[idx].insert(f.bounds.min), "unchanged prefix resent");
                        }
                        FacadeDelta::Extend(key, tail) => {
                            assert_eq!(tail.len(), 180);
                            assert!(seen[idx].contains(&key));
                            assert!(upgraded[idx].insert(key), "unchanged tail resent");
                        }
                        FacadeDelta::Arrival(percent) => {
                            assert!(arrived[idx].is_none() && percent <= 100);
                            if percent == 100 {
                                // All 29 cells within three cell widths have their tails.
                                assert_eq!(
                                    upgraded[idx]
                                        .iter()
                                        .filter(|[x, z]| x.div_euclid(64).pow(2) + z.div_euclid(64).pow(2) <= 9)
                                        .count(),
                                    29
                                );
                                assert!(seen[idx].len() < HOSTS);
                                arrived[idx] = Some(now);
                            }
                        }
                        _ => panic!("nothing left the view"),
                    }
                }
            }
        }
        assert!(batch.iter().all(|b| *b <= 1024));
        let total = batch.iter().sum::<usize>();
        assert!(total <= 8192);
        peak = peak.max(total);
        if total > 0 {
            done = now;
            slices += 1;
        }
    }
    assert!(seen.iter().all(|set| set.len() == HOSTS));
    assert!(upgraded.iter().all(|set| set.len() == 50));
    assert!(first.iter().all(|t| t.is_some_and(|at| at <= 500)));
    assert!(done < 40_000, "quiet period");
    assert!(wire.iter().all(|n| *n < 64 * 1024));
    assert!(arrived.iter().all(Option::is_some));
    println!("Last neighbourhood ready at {} ms", arrived.into_iter().flatten().max().unwrap());
    println!("Latest first mixed batch {:?} ms", first.into_iter().flatten().max().unwrap());
    println!(
        "{} bytes once per host, {} bytes per cold viewer, {READERS} simultaneous, peak {peak} B/125ms, done {done}ms in {slices} active slices, {:?} elapsed",
        publication.len(),
        wire[0],
        timer.elapsed()
    );

    // The same readers cross one cell and return. All 1,000 prefixes
    // stay in range. Only newly near buildings may need a tail.
    let mut measure = |now: u64, x: f32| {
        for i in HOSTS..HOSTS + READERS {
            node.received(ConnId(i as u64), ClientToNode::Announce { position: [x, 0., 0.], velocity: [0.; 3] }, now);
        }
        let mut bytes = [0; READERS];
        for turn in 0..16 {
            node.tick(now + turn * 125);
            while let Some(out) = node.poll_output() {
                if let NodeOutput::Send { conn, message: message @ NodeToClient::Skyline(_) } = out {
                    bytes[conn.0 as usize - HOSTS] += message.encode().len();
                    let NodeToClient::Skyline(items) = message else { unreachable!() };
                    assert!(FacadeDelta::batch(&items).unwrap().iter().all(|d| matches!(d, FacadeDelta::Extend(_, _))));
                }
            }
        }
        assert!(bytes.iter().all(|b| *b == bytes[0]));
        bytes[0]
    };
    let forward = measure(50_000, 65.);
    let back = measure(52_000, 0.);
    assert!(forward > 0 && forward < 3_000);
    assert_eq!(back, 0);
    println!("One cell forward {forward} bytes, return {back} bytes");
    node.received(ConnId(0), ClientToNode::Release, 54_000);
    let mut removals = 0;
    for turn in 0..8 {
        node.tick(54_000 + turn * 125);
        while let Some(out) = node.poll_output() {
            if let NodeOutput::Send { message: NodeToClient::Skyline(items), .. } = out {
                assert!(matches!(&FacadeDelta::batch(&items).unwrap()[..], [FacadeDelta::Remove(_)]));
                removals += 1;
            }
        }
    }
    assert_eq!(removals, READERS);
    let bounds = BlockBounds { min: [-1012, -1012], size: [20, 20], height: 60 };
    node.received(ConnId(0), ClientToNode::Claim { bounds, max_visitors: 1 }, 55_000);
    node.received(ConnId(0), ClientToNode::decode(&publication).unwrap(), 55_000);
    while node.poll_output().is_some() {}

    // Drop all subscriptions and rejoin with the same identity, once at
    // each horizon. A reconnect starts from a clean stream.
    for i in HOSTS..HOSTS + READERS {
        node.disconnected(ConnId(i as u64), 55_000);
    }
    node.tick(55_500);
    while node.poll_output().is_some() {}
    for (now, radius) in [(56_000, 32), (70_000, 12)] {
        let conn = ConnId(HOSTS as u64);
        sign_in(&mut node, conn.0, now);
        node.received(conn, ClientToNode::WatchSkyline(radius), now);
        node.received(conn, ClientToNode::Announce { position: [0.; 3], velocity: [0.; 3] }, now);
        let (mut bytes, mut buildings, mut upgrades, mut last) = (0, 0, 0, 0);
        for turn in 0..100 {
            node.tick(now + 125 * turn);
            while let Some(out) = node.poll_output() {
                if let NodeOutput::Send { message: message @ NodeToClient::Skyline(_), .. } = out {
                    bytes += message.encode().len();
                    last = 125 * turn;
                    let NodeToClient::Skyline(items) = message else { unreachable!() };
                    for record in FacadeDelta::batch(&items).unwrap() {
                        match record {
                            FacadeDelta::Arrival(100) => println!("Solo neighbourhood ready at {} ms", 125 * turn),
                            FacadeDelta::Arrival(_) => {}
                            FacadeDelta::Set(_) => buildings += 1,
                            FacadeDelta::Extend(..) => upgrades += 1,
                            _ => panic!("new session inherited prior state"),
                        }
                    }
                }
            }
        }
        println!(
            "Solo at radius {radius}: {buildings} silhouettes, {upgrades} upgrades, {bytes} bytes, complete at {last} ms"
        );
        assert_eq!(upgrades, 50);
        if radius == 32 {
            assert_eq!(buildings, HOSTS);
            assert_eq!(bytes, wire[0]);
        } else {
            assert!(buildings < HOSTS && bytes < wire[0]);
        }
        node.disconnected(conn, now + 13_000);
        node.tick(now + 13_500);
        while node.poll_output().is_some() {}
    }
}
