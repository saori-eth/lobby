//! The versions of sessions and of peers, and nodes that fall silent.
use super::*;

fn lost(slot: NodeSlot, reason: NodeLostReason) -> [ClientOutput; 2] {
    [event(ClientEvent::NodeLost { node: slot, reason }), ClientOutput::DisconnectNode { node: slot }]
}

/// The version the client offers when it connects to the node on `slot` now. The connection is left
/// waiting for the node's answer.
fn offered(client: &mut Client, slot: NodeSlot, now: u64) -> u16 {
    let (node, nonce) = challenge(slot);
    client.node_connected(slot, node, now);
    client.node_received(slot, NodeToClient::Challenge { node, nonce }, now);
    match &drain(client)[..] {
        [ClientOutput::SendNode { message: ClientToNode::Auth { version, .. }, .. }] => *version,
        outputs => panic!("expected one Auth, got {outputs:?}"),
    }
}

fn reject(client: &mut Client, slot: NodeSlot, reason: RejectReason) -> Vec<ClientOutput> {
    client.node_received(slot, NodeToClient::Reject(reason), T);
    drain(client)
}

/// A client signed in to these nodes in the newest version, with no outputs pending.
fn new_client(slots: &[NodeSlot]) -> Client {
    let mut client = client(1);
    for slot in slots {
        welcome(&mut client, *slot, PARAMS, T);
    }
    drain(&mut client);
    client
}

#[test]
// While the oldest version is the newest, as in release 1, the versions above the oldest are none.
#[allow(clippy::reversed_empty_ranges)]
fn a_node_that_refuses_a_version_is_offered_the_one_before_down_to_the_oldest_and_then_the_newest_again() {
    let mut client = client(1);
    let unsupported = RejectReason::UnsupportedVersion;
    for _ in 0..2 {
        for version in (NODE_VERSION_OLDEST + 1..=NODE_VERSION).rev() {
            assert_eq!(offered(&mut client, N0, T), version);
            assert_eq!(reject(&mut client, N0, unsupported), lost(N0, NodeLostReason::Older));
        }
        assert_eq!(offered(&mut client, N0, T), NODE_VERSION_OLDEST);
        // There is nothing lower, so this is a refusal like any other.
        assert_eq!(reject(&mut client, N0, unsupported), lost(N0, NodeLostReason::Rejected(unsupported)));
    }

    // Once it was welcomed in the oldest, the next connection begins at the newest too: the node may
    // have been updated.
    while offered(&mut client, N0, T) > NODE_VERSION_OLDEST {
        reject(&mut client, N0, unsupported);
    }
    client.node_received(N0, NodeToClient::Welcome(PARAMS), T);
    assert_eq!(client.node_version(N0), Some(NODE_VERSION_OLDEST));
    client.node_disconnected(N0, T);
    drain(&mut client);
    assert_eq!(client.node_version(N0), None);
    assert_eq!(offered(&mut client, N0, T), NODE_VERSION);
    assert_eq!(client.node_version(N0), None, "not signed in yet");
}

#[test]
fn what_one_node_refuses_is_not_held_against_another() {
    let mut client = client(1);
    offered(&mut client, N0, T);
    reject(&mut client, N0, RejectReason::UnsupportedVersion);
    assert_eq!(offered(&mut client, N1, T), NODE_VERSION);
    let lower = if NODE_VERSION > NODE_VERSION_OLDEST { NODE_VERSION - 1 } else { NODE_VERSION };
    assert_eq!(offered(&mut client, N0, T), lower);
    // Nor does any other refusal lower what is offered.
    reject(&mut client, N1, RejectReason::Full);
    assert_eq!(offered(&mut client, N1, T), NODE_VERSION);
}

#[test]
fn only_a_rejected_offer_is_followed_by_a_lower_one() {
    // A `Reject` before the challenge answers nothing the client offered.
    let mut early = client(1);
    early.node_connected(N0, challenge(N0).0, T);
    let reason = RejectReason::UnsupportedVersion;
    assert_eq!(reject(&mut early, N0, reason), lost(N0, NodeLostReason::Rejected(reason)));
    assert_eq!(offered(&mut early, N0, T), NODE_VERSION);
}

#[test]
fn the_client_says_what_it_speaks_with_peers_first_of_all() {
    let mut client = client(1);
    client.set_world(World::plain(vec![challenge(N0).0]));
    client.set_pose(pose_at(0.0), T);
    client.claim(bounds([12, 12], [10, 10]), 16, T);
    offered(&mut client, N0, T);
    client.node_received(N0, NodeToClient::Welcome(PARAMS), T);
    let sent = |client: &mut Client| -> Vec<ClientToNode> {
        let message = |output| match output {
            ClientOutput::SendNode { message, .. } => Some(message),
            _ => None,
        };
        drain(client).into_iter().filter_map(message).collect()
    };
    let first = sent(&mut client);
    assert_eq!(first[0], ClientToNode::Speaks { version: PEER_VERSION, oldest: PEER_VERSION_OLDEST });
    let rest = &first[1..];
    assert!(matches!(rest, [ClientToNode::Announce { .. }, ClientToNode::Claim { .. }]), "{first:?}");
    assert_eq!(client.node_version(N0), Some(NODE_VERSION));
}

#[test]
fn what_only_a_session_is_told_is_a_protocol_error_before_the_welcome() {
    for message in [NodeToClient::Alive, NodeToClient::Versions { peers: vec![] }, NodeToClient::Skyline(vec![])] {
        let mut client = client(1);
        offered(&mut client, N0, T);
        client.node_received(N0, message.clone(), T);
        assert_eq!(drain(&mut client), lost(N0, NodeLostReason::ProtocolError));

        let mut client = new_client(&[N0]);
        client.node_received(N0, message, T);
        assert_eq!(drain(&mut client), []);
    }
}

#[test]
fn the_version_between_two_peers_is_the_lower_and_the_least_any_node_says() {
    let told = |client: &mut Client, slot: NodeSlot, peer: &DeviceIdentity, version: u16| {
        let peers = vec![PeerVersion { peer: peer.key.public(), version }];
        client.node_received(slot, NodeToClient::Versions { peers }, T);
    };
    let (peer, other) = (device(2), device(3));
    let key = peer.key.public();
    let mut client = new_client(&[N0, N1]);
    sign_in(&mut client, N2, T);
    assert_eq!(client.agreed_version(&key), None);

    // Without a word it speaks what the client does, and a newer one speaks that with this client.
    introduce(&mut client, N0, &peer, true, true, T);
    assert_eq!(client.agreed_version(&key), Some(PEER_VERSION));
    gone(&mut client, N0, &peer, T);
    assert_eq!(client.agreed_version(&key), None);
    told(&mut client, N0, &peer, PEER_VERSION + 3);
    introduce(&mut client, N0, &peer, true, true, T);
    assert_eq!(client.agreed_version(&key), Some(PEER_VERSION));
    gone(&mut client, N0, &peer, T);

    // An older one, as long as it is introduced by the node that said so. An update keeps it.
    told(&mut client, N0, &peer, PEER_VERSION - 1);
    introduce(&mut client, N0, &peer, true, true, T);
    introduce(&mut client, N1, &peer, true, true, T);
    introduce(&mut client, N2, &peer, true, true, T);
    introduce(&mut client, N0, &peer, false, true, T);
    assert_eq!(client.agreed_version(&key), Some(PEER_VERSION - 1));
    gone(&mut client, N0, &peer, T);
    assert_eq!(client.agreed_version(&key), Some(PEER_VERSION));
    introduce(&mut client, N0, &peer, true, true, T);
    assert_eq!(client.agreed_version(&key), Some(PEER_VERSION), "what was said went with the introduction");

    // It is about the peers of the next `Peers` and no others.
    told(&mut client, N0, &other, PEER_VERSION - 1);
    gone(&mut client, N0, &peer, T);
    introduce(&mut client, N0, &other, true, true, T);
    assert_eq!(client.agreed_version(&other.key.public()), Some(PEER_VERSION));
}

// ---------------------------------------------------------------------------------------------
// Silence
// ---------------------------------------------------------------------------------------------

/// Ticks at every deadline and no more than three seconds apart until `to`, and returns everything
/// the client did and how long after `from`.
fn run(client: &mut Client, from: u64, to: u64) -> Vec<(u64, ClientOutput)> {
    let mut outputs = Vec::new();
    let mut now = from;
    while now < to {
        now = client.next_deadline_ms().map_or(to, |at_ms| at_ms.max(now + 1)).min(to).min(now + 3_000);
        client.tick(now);
        outputs.extend(drain(client).into_iter().map(|output| (now - from, output)));
    }
    outputs
}

#[test]
fn a_node_that_says_nothing_for_fifteen_seconds_is_lost() {
    let mut client = new_client(&[N0]);
    assert!(client.next_deadline_ms().is_some_and(|at_ms| at_ms > T && at_ms <= T + 3_000), "it listens");
    let [first, second] = lost(N0, NodeLostReason::Silent);
    assert_eq!(run(&mut client, T, T + 60_000), [(15_000, first), (15_000, second)]);
    assert_eq!(client.next_deadline_ms(), None);
}

#[test]
fn whatever_a_node_says_shows_that_it_is_there() {
    let mut client = new_client(&[N0]);
    let peer = device(2);
    let messages = [
        NodeToClient::Alive,
        NodeToClient::Blocks { updates: vec![], gone: vec![] },
        NodeToClient::Peers { updates: vec![], gone: vec![] },
        NodeToClient::VisitEnded { host: peer.key.public() },
    ];
    let mut now = T;
    for message in messages {
        assert_eq!(run(&mut client, now, now + 14_900), []);
        now += 14_900;
        client.node_received(N0, message, now);
    }
    let silent: Vec<u64> = run(&mut client, now, now + 60_000).iter().map(|(after, _)| *after).collect();
    assert_eq!(silent, [15_000; 2]);
}

#[test]
fn time_in_which_the_client_did_not_run_is_nobodys_silence() {
    // A page in the background is called once a minute, and hears the node's words all at once.
    let mut client = new_client(&[N0, N1]);
    for minute in 1..10 {
        client.tick(T + minute * 60_000);
        assert_eq!(drain(&mut client), []);
        client.node_received(N0, NodeToClient::Alive, T + minute * 60_000);
    }
    // Once it runs again the silence counts from there, for every node.
    let now = T + 540_000;
    assert_eq!(run(&mut client, now, now + 14_999), []);
    client.node_received(N0, NodeToClient::Alive, now + 14_999);
    assert_eq!(run(&mut client, now + 14_999, now + 15_000).len(), 2, "the other said nothing");
    assert_eq!((client.node_version(N0), client.node_version(N1)), (Some(NODE_VERSION), None));

    // A gap just within what counts as running does count.
    let mut client = new_client(&[N0]);
    for at in [5_000, 10_000] {
        client.tick(T + at);
        assert_eq!(drain(&mut client), []);
    }
    client.tick(T + 15_000);
    assert_eq!(drain(&mut client), lost(N0, NodeLostReason::Silent));
}

#[test]
fn a_clock_that_is_set_back_neither_loses_a_node_nor_keeps_one_that_is_dead() {
    let mut client = new_client(&[N0]);
    let back = T - 3_600_000;
    client.tick(back);
    assert_eq!(drain(&mut client), []);
    assert_eq!(run(&mut client, back, back + 14_999), []);
    assert_eq!(run(&mut client, back + 14_999, back + 15_000).len(), 2);
}

#[test]
fn a_connection_that_is_still_signing_in_is_not_timed_here() {
    let mut client = client(1);
    offered(&mut client, N0, T);
    assert_eq!(client.next_deadline_ms(), None);
    assert_eq!(run(&mut client, T, T + 60_000), []);
}

#[test]
fn standalone_hosts_never_downgrade_to_a_node_that_cannot_identify_them() {
    let mut client = Client::new(ClientConfig { direct_host: true, ..ClientConfig::default() }, device(1));
    let unsupported = RejectReason::UnsupportedVersion;
    for version in (3..=NODE_VERSION).rev() {
        assert_eq!(offered(&mut client, N0, T), version);
        let reason = if version == 3 { NodeLostReason::Rejected(unsupported) } else { NodeLostReason::Older };
        assert_eq!(reject(&mut client, N0, unsupported), lost(N0, reason));
    }
    assert_eq!(offered(&mut client, N0, T), NODE_VERSION);
}

#[test]
fn presence_only_goes_to_capable_nodes_with_the_chosen_statement() {
    let mut client = new_client(&[N0]);
    client.set_about(b"name".to_vec(), T);
    assert!(drain(&mut client).is_empty());
    client.set_presence(false, T);
    let presence = |statement: &[u8]| ClientOutput::SendNode {
        node: N0,
        message: ClientToNode::Presence { statement: statement.to_vec() },
    };
    assert_eq!(drain(&mut client), [presence(&[])]);
    while offered(&mut client, N1, T) >= mv_proto::PRESENCE_VERSION {
        reject(&mut client, N1, RejectReason::UnsupportedVersion);
    }
    client.node_received(N1, NodeToClient::Welcome(PARAMS), T);
    assert!(
        !drain(&mut client)
            .iter()
            .any(|o| matches!(o, ClientOutput::SendNode { message: ClientToNode::Presence { .. }, .. }))
    );
    client.set_presence(true, T);
    assert_eq!(drain(&mut client), [presence(b"name")]);
    client.set_about(vec![], T);
    assert_eq!(drain(&mut client), [presence(&[])]);
}
