//! A node started inside the test process, spoken to over a real WebSocket on 127.0.0.1.

use std::time::Duration;

use mv_node::{NodeOptions, NodeServer, node_id};
use mv_proto::{ClientToNode, MAX_NODE_MESSAGE_LEN, Message, NodeToClient};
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
