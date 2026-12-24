//! What the tests that speak to a node over a real WebSocket have in common.

use std::time::Duration;

use mv_proto::mv_identity::RootKey;
use mv_proto::{
    ClientToNode, DOMAIN_NODE_AUTH, MAX_NODE_MESSAGE_LEN, Message, NODE_VERSION, NodeToClient, auth_message,
};
use mv_ws::{Client, ClientConfig};

/// Longer than anything here should take, so a hang fails the test instead of stalling it.
pub const PATIENCE: Duration = Duration::from_secs(30);

pub async fn connect(url: &str) -> Client {
    Client::connect(ClientConfig::new(url, MAX_NODE_MESSAGE_LEN)).await.expect("the node accepts a connection")
}

pub async fn next_message(client: &mut Client) -> Option<NodeToClient> {
    let frame = tokio::time::timeout(PATIENCE, client.next_frame()).await.expect("the node answers in time")?;
    Some(NodeToClient::decode(&frame).expect("the node sends valid messages"))
}

/// Connects a peer that offers `version`, everything else about it being in order. Returns the connection
/// and the node's answer.
pub async fn offer(url: &str, seed: u8, version: u16) -> (Client, Option<NodeToClient>) {
    let identity = RootKey::from_seed(&[seed; 32]).device(&[seed; 32], u64::MAX);
    let mut client = connect(url).await;
    let Some(NodeToClient::Challenge { node, nonce }) = next_message(&mut client).await else {
        panic!("expected a challenge");
    };
    let signature = identity.key.sign(DOMAIN_NODE_AUTH, &auth_message(&node, &nonce));
    assert!(client.send(ClientToNode::Auth { version, cert: identity.cert.clone(), signature }.encode()));
    let answer = next_message(&mut client).await;
    (client, answer)
}

/// Signs a peer in: a connection on which the node has sent its challenge, its welcome and what it says of avatar
/// files.
pub async fn sign_in(url: &str, seed: u8) -> Client {
    let (mut client, answer) = offer(url, seed, NODE_VERSION).await;
    assert!(matches!(answer, Some(NodeToClient::Welcome(_))), "{answer:?}");
    let told = next_message(&mut client).await;
    assert!(matches!(told, Some(NodeToClient::Avatars(_))), "{told:?}");
    client
}
