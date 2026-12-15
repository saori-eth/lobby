//! A node started inside the test process, spoken to over a real WebSocket on 127.0.0.1.

use std::time::Duration;

use mv_node::{NodeOptions, NodeServer, node_id};
use mv_proto::mv_identity::RootKey;
use mv_proto::{
    BlockBounds, ClientToNode, DOMAIN_NODE_AUTH, MAX_NODE_MESSAGE_LEN, Message, NodeToClient, PROTOCOL_VERSION,
    RejectReason, auth_message,
};
use mv_ws::{Client, ClientConfig};

/// Longer than anything here should take, so a hang fails the test instead of stalling it.
const PATIENCE: Duration = Duration::from_secs(30);

async fn connect(url: &str) -> Client {
    Client::connect(ClientConfig::new(url, MAX_NODE_MESSAGE_LEN)).await.expect("the node accepts a connection")
}

async fn next_message(client: &mut Client) -> Option<NodeToClient> {
    let frame = tokio::time::timeout(PATIENCE, client.next_frame()).await.expect("the node answers in time")?;
    Some(NodeToClient::decode(&frame).expect("the node sends valid messages"))
}

#[tokio::test]
async fn a_node_on_port_zero_reports_its_address_and_challenges_with_its_own_name() {
    let id = node_id([7; 32]);
    let server = NodeServer::bind(NodeOptions::new("127.0.0.1:0".parse().unwrap(), id)).await.unwrap();
    assert_ne!(server.local_addr().port(), 0);
    assert_eq!(server.id(), id);
    let node = server.spawn();
    assert_eq!(node.url(), format!("ws://{}", node.local_addr()));

    let mut client = connect(&node.url()).await;
    match next_message(&mut client).await {
        Some(NodeToClient::Challenge { node: named, .. }) => assert_eq!(named, id),
        other => panic!("expected a challenge, got {other:?}"),
    }
    node.stop().await;
}

#[tokio::test]
async fn two_starts_of_the_same_node_never_issue_the_same_nonce() {
    let mut nonces = Vec::new();
    for _ in 0..2 {
        let options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
        let node = NodeServer::bind(options).await.unwrap().spawn();
        let mut client = connect(&node.url()).await;
        match next_message(&mut client).await {
            Some(NodeToClient::Challenge { nonce, .. }) => nonces.push(nonce),
            other => panic!("expected a challenge, got {other:?}"),
        }
        node.stop().await;
    }
    assert_ne!(nonces[0], nonces[1]);
}

#[tokio::test]
async fn bytes_that_are_not_a_message_close_the_connection_and_leave_the_node_serving() {
    let options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    let node = NodeServer::bind(options).await.unwrap().spawn();

    let mut rude = connect(&node.url()).await;
    assert!(matches!(next_message(&mut rude).await, Some(NodeToClient::Challenge { .. })));
    assert!(rude.send(vec![0xff; 40]));
    assert_eq!(next_message(&mut rude).await, None, "the node hangs up on garbage");

    // A message that is valid but out of turn is refused the same way.
    let mut early = connect(&node.url()).await;
    assert!(matches!(next_message(&mut early).await, Some(NodeToClient::Challenge { .. })));
    assert!(early.send(ClientToNode::Bye.encode()));
    assert_eq!(next_message(&mut early).await, None, "the node hangs up on a message before sign-in");

    let mut polite = connect(&node.url()).await;
    assert!(matches!(next_message(&mut polite).await, Some(NodeToClient::Challenge { .. })));
    assert!(node.counters().frames_in >= 2);
    node.stop().await;
}

/// Signs a peer in: a connection on which the node has sent its challenge and its welcome.
async fn sign_in(url: &str, seed: u8) -> Client {
    let identity = RootKey::from_seed(&[seed; 32]).device(&[seed; 32], u64::MAX);
    let mut client = connect(url).await;
    let Some(NodeToClient::Challenge { node, nonce }) = next_message(&mut client).await else {
        panic!("expected a challenge");
    };
    let signature = identity.key.sign(DOMAIN_NODE_AUTH, &auth_message(&node, &nonce));
    let auth = ClientToNode::Auth { version: PROTOCOL_VERSION, cert: identity.cert.clone(), signature };
    assert!(client.send(auth.encode()));
    assert!(matches!(next_message(&mut client).await, Some(NodeToClient::Welcome(_))));
    client
}

/// The previous version cannot acknowledge relayed blob bytes. Keep its peers out of this world.
#[tokio::test]
async fn a_peer_that_speaks_the_version_before_is_refused_and_one_that_speaks_this_version_is_welcomed() {
    assert_eq!(PROTOCOL_VERSION, 5);
    let options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    let node = NodeServer::bind(options).await.unwrap().spawn();

    for version in [PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1] {
        let identity = RootKey::from_seed(&[3; 32]).device(&[3; 32], u64::MAX);
        let mut client = connect(&node.url()).await;
        let Some(NodeToClient::Challenge { node: name, nonce }) = next_message(&mut client).await else {
            panic!("expected a challenge");
        };
        // Everything about it is in order but the version.
        let signature = identity.key.sign(DOMAIN_NODE_AUTH, &auth_message(&name, &nonce));
        assert!(client.send(ClientToNode::Auth { version, cert: identity.cert.clone(), signature }.encode()));
        let answer = next_message(&mut client).await;
        assert_eq!(answer, Some(NodeToClient::Reject(RejectReason::UnsupportedVersion)), "version {version}");
        assert_eq!(next_message(&mut client).await, None, "and the node ends the connection");
    }

    // The same device with this version is let in.
    let mut welcomed = sign_in(&node.url(), 3).await;
    assert!(welcomed.send(ClientToNode::Bye.encode()));
    node.stop().await;
}

/// Checks what a node counts, over real sockets, each count read the moment a peer has the answer it
/// tells of.
///
/// That the node shows its counters before it sends is not checked here. With the order the other way
/// round this test still passed every time it was tried: the node's task is hardly ever caught between
/// sending and counting, though this test runs on several threads, unlike the others here, so that it
/// could be. The order is checked where it is made, by the test of one pass of the node's loop in the
/// crate itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn whatever_a_peer_has_heard_from_a_node_its_counters_already_tell_of() {
    let options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    let node = NodeServer::bind(options).await.unwrap().spawn();

    // Nothing here waits for a counter: the node shows its counters before it sends, so each is right by
    // the time a peer can know what it counts.
    let mut first = sign_in(&node.url(), 1).await;
    let counters = node.counters();
    assert_eq!((counters.now.connections, counters.now.sessions, counters.now.placed), (1, 1, 0));
    assert_eq!((counters.frames_in, counters.frames_out), (1, 2), "one Auth in, a Challenge and a Welcome out");

    let bounds = BlockBounds { min: [2, 2], size: [10, 10], height: 5 };
    assert!(first.send(ClientToNode::Claim { bounds, max_visitors: 4 }.encode()));
    assert_eq!(next_message(&mut first).await, Some(NodeToClient::Claimed { bounds }));
    let counters = node.counters();
    assert_eq!((counters.now.sessions, counters.now.blocks, counters.now.visits), (1, 1, 0));
    assert_eq!((counters.frames_in, counters.frames_out), (2, 3));

    // Two peers a few metres apart are introduced to each other in one flush, which sends two frames. The
    // first to read its own finds both counted, and the block it is told of with them.
    let mut second = sign_in(&node.url(), 2).await;
    let here = |x: f32| ClientToNode::Announce { position: [x, 0.0, 40.0], velocity: [0.0; 3] };
    assert!(first.send(here(40.0).encode()) && second.send(here(43.0).encode()));
    let mut told = Vec::new();
    while !matches!(told.last(), Some(NodeToClient::Peers { .. })) {
        told.push(next_message(&mut second).await.expect("the node keeps the connection"));
    }
    let counters = node.counters();
    assert_eq!((counters.now.sessions, counters.now.placed, counters.now.blocks), (2, 2, 1));
    // Out so far: three frames to the first peer and two to sign the second in, then at the flush the
    // block to the second peer and each peer to the other.
    assert_eq!((counters.frames_in, counters.frames_out), (5, 8), "the second peer was told {told:?}");
    node.stop().await;
}

#[tokio::test]
async fn stopping_a_node_drops_its_connections() {
    let options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    let node = NodeServer::bind(options).await.unwrap().spawn();
    let mut client = connect(&node.url()).await;
    assert!(matches!(next_message(&mut client).await, Some(NodeToClient::Challenge { .. })));
    node.stop().await;
    assert_eq!(next_message(&mut client).await, None);
}

#[tokio::test]
async fn a_plain_web_request_to_a_node_is_told_its_id_and_protocol() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let id = node_id([7; 32]);
    let node = NodeServer::bind(NodeOptions::new("127.0.0.1:0".parse().unwrap(), id)).await.unwrap().spawn();
    let mut stream = tokio::net::TcpStream::connect(node.local_addr()).await.unwrap();
    stream.write_all(b"GET / HTTP/1.1\r\nHost: x\r\nAccept: application/json\r\n\r\n").await.unwrap();
    let mut answer = String::new();
    tokio::time::timeout(PATIENCE, stream.read_to_string(&mut answer)).await.expect("the node answers").unwrap();

    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    let body = answer.split("\r\n\r\n").nth(1).expect("a body");
    assert!(body.contains(&format!("\"id\":\"{}\"", "07".repeat(32))), "{body}");
    assert!(body.contains(&format!("\"protocol\":{}", mv_proto::PROTOCOL_VERSION)), "{body}");
}

#[tokio::test]
async fn node_forwards_an_opaque_relay_frame_on_the_existing_websockets() {
    let mut options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    options.config.flush_interval_ms = 10;
    let node = NodeServer::bind(options).await.unwrap().spawn();
    let (mut a, mut b) = (sign_in(&node.url(), 1).await, sign_in(&node.url(), 2).await);
    for client in [&mut a, &mut b] {
        assert!(client.send(ClientToNode::Announce { position: [0.; 3], velocity: [0.; 3] }.encode()));
    }
    let Some(NodeToClient::Peers { updates, .. }) = next_message(&mut a).await else { panic!() };
    let to = updates[0].peer;
    let Some(NodeToClient::Peers { updates, .. }) = next_message(&mut b).await else { panic!() };
    let from = updates[0].peer;
    // The signed-in devices must agree on a route before the node admits traffic.
    let (first, second, x, y, i, j) =
        if from < to { (&mut a, &mut b, from, to, 1, 2) } else { (&mut b, &mut a, to, from, 2, 1) };
    let sign = |seed: u8, x, y, body: Vec<u8>| {
        let device = RootKey::from_seed(&[seed; 32]).device(&[seed; 32], u64::MAX);
        let signature = device.key.sign(mv_proto::DOMAIN_SIGNAL, &mv_proto::signal_message(&x, &y, 1, &body));
        mv_proto::Signal { counter: 1, payload: body, signature }
    };
    let request = sign(i, x, y, [mv_proto::RELAY_PREFIX, &[1, 1], &[0; 32]].concat());
    let reply = sign(j, y, x, [mv_proto::RELAY_PREFIX, &[1, 2], &request.signature.0.0, &[0; 48]].concat());
    assert!(first.send(ClientToNode::Signal { to: y, signal: request }.encode()));
    assert!(matches!(next_message(second).await, Some(NodeToClient::Signal { .. })));
    assert!(second.send(ClientToNode::Signal { to: x, signal: reply }.encode()));
    assert!(matches!(next_message(first).await, Some(NodeToClient::Signal { .. })));
    let frame = mv_proto::RelayFrame {
        class: mv_proto::RelayClass::Blob,
        sequence: 0,
        ciphertext: vec![9; mv_proto::MAX_PEER_BLOB_LEN + 16],
    };
    assert!(a.send(ClientToNode::Relay { to, frame: frame.clone() }.encode()));
    assert_eq!(next_message(&mut b).await, Some(NodeToClient::Relay { from, frame }));
    node.stop().await;
}

#[tokio::test]
async fn an_occupied_stun_port_is_reported_as_udp() {
    let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let address = socket.local_addr().unwrap();
    let options = NodeOptions::new(address, node_id([7; 32]));
    let Err(error) = NodeServer::bind(options).await else { panic!("bound an occupied UDP port") };
    assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);
    assert!(error.to_string().contains(&format!("UDP {address}")), "{error}");
}
