//! A node takes the exteriors of blocks from their hosts and hands them out over plain HTTP on the same port: real TCP on
//! 127.0.0.1.

mod common;
#[path = "common/http.rs"]
mod http;

use mv_node::{NodeHandle, NodeOptions, NodeServer, exterior_config, node_id};
use mv_proto::{BlobRef, BlockBounds, ClientToNode, Facade, Message, NodeToClient, blob_path};
use mv_ws::Client;

use common::{next_message, sign_in};
use http::{get, request};

const NEVER_KEPT: Option<&str> = Some("no-store");

async fn node(change: impl FnOnce(&mut NodeOptions)) -> NodeHandle {
    let mut options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    change(&mut options);
    NodeServer::bind(options).await.unwrap().spawn()
}

/// Claims a block and publishes this exterior. It claims the same box again: the answer to that comes after the node has
/// taken the exterior.
async fn publish(host: &mut Client, bytes: &[u8]) -> String {
    let bounds = BlockBounds { min: [300, 20], size: [40, 40], height: 20 };
    for message in [
        ClientToNode::Claim { bounds, max_visitors: 4 },
        ClientToNode::PublishExterior([0, 128, 255, 63, 0, 255].to_vec(), bytes.to_vec()),
        ClientToNode::Claim { bounds, max_visitors: 4 },
    ] {
        assert!(host.send(message.encode()));
    }
    for _ in 0..2 {
        assert_eq!(next_message(host).await, Some(NodeToClient::Claimed { bounds }));
    }
    blob_path(&BlobRef::of(bytes).unwrap().hash)
}

#[tokio::test]
async fn a_node_hands_out_the_exteriors_of_the_blocks_it_holds() {
    let node = node(|_| {}).await;
    let addr = node.local_addr();
    let bytes: Vec<u8> = (0..Facade::EXTERIOR_BYTES).map(|at| (at * 31 % 251) as u8).collect();
    let mut host = sign_in(&node.url(), 1).await;
    let path = publish(&mut host, &bytes).await;

    let found = get(addr, &path, None).await;
    assert_eq!(found.status, 200);
    assert!(found.body == bytes);
    for (name, value) in [
        ("content-type", "application/octet-stream"),
        ("content-length", "16384"),
        ("x-content-type-options", "nosniff"),
        ("cache-control", "public, max-age=31536000, immutable"),
        ("access-control-allow-origin", "*"),
    ] {
        assert_eq!(found.header(name), Some(value), "{name}");
    }
    let head = request(addr, &format!("HEAD {path} HTTP/1.1\r\nHost: x\r\n\r\n")).await;
    assert_eq!((head.status, head.body.len(), head.header("content-length")), (200, 0, Some("16384")));

    // Nothing but the one path of a file, and never an answer that a cache may keep.
    let others = ["/blobs".into(), path.replace(".bin", ""), format!("{path}?1"), blob_path(&[1; 32])];
    for path in &others {
        let answer = get(addr, path, None).await;
        assert_eq!((answer.status, answer.header("cache-control")), (404, NEVER_KEPT), "{path}");
    }
    let counters = node.counters();
    assert_eq!((counters.now.exteriors, counters.now.exterior_bytes), (1, bytes.len()));
    assert_eq!((counters.blob_requests, counters.blobs_missing, counters.avatar_bytes_out), (6, 4, 0));
    assert_eq!((counters.exteriors_refused, counters.exterior_bytes_out), (0, bytes.len() as u64));

    // It has the next in place of this one.
    let next = publish(&mut host, &bytes[1..]).await;
    assert_eq!(get(addr, &path, None).await.status, 404);
    assert_eq!(get(addr, &next, None).await.status, 200);
    node.stop().await;
}

#[tokio::test]
async fn a_node_with_no_traffic_for_exteriors_gives_none_over_http() {
    let node = node(|options| options.config.exteriors = exterior_config(Some(0)).unwrap()).await;
    let mut host = sign_in(&node.url(), 1).await;
    let path = publish(&mut host, &[5; 100]).await;
    let answer = get(node.local_addr(), &path, None).await;
    assert_eq!((answer.status, answer.header("cache-control")), (503, NEVER_KEPT));
    node.stop().await;
}
