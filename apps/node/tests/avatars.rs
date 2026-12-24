//! A node takes people's avatar files over their connections and hands them out over plain HTTP on the same port: real
//! TCP on 127.0.0.1.

mod common;
#[path = "common/http.rs"]
mod http;

use std::net::SocketAddr;

use mv_node::{NodeHandle, NodeOptions, NodeServer, avatar_config, exterior_config, node_id};
use mv_proto::{
    AvatarAnswer, AvatarRefusal, BLOB_CHUNK_LEN, BlobRef, ClientToNode, Message, NODE_VERSION, NodeAvatars,
    NodeToClient, blob_path,
};
use mv_ws::Client;

use common::{next_message, offer, sign_in};
use http::{Answer, get, request};

const NEVER_KEPT: Option<&str> = Some("no-store");

async fn node(change: impl FnOnce(&mut NodeOptions)) -> NodeHandle {
    let mut options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([7; 32]));
    change(&mut options);
    NodeServer::bind(options).await.unwrap().spawn()
}

fn file(seed: u8, len: usize) -> (BlobRef, Vec<u8>) {
    let bytes: Vec<u8> = (0..len).map(|at| (at * 31 % 251) as u8 ^ seed).collect();
    (BlobRef::of(&bytes).unwrap(), bytes)
}

/// Signs in and reads what the node says of avatar files, which comes first.
async fn join(url: &str, seed: u8) -> (Client, NodeAvatars) {
    let (mut client, answer) = offer(url, seed, NODE_VERSION).await;
    assert!(matches!(answer, Some(NodeToClient::Welcome(_))), "{answer:?}");
    match next_message(&mut client).await {
        Some(NodeToClient::Avatars(told)) => (client, told),
        other => panic!("expected what the node says of avatar files, not {other:?}"),
    }
}

async fn answer(client: &mut Client, file: BlobRef) -> AvatarAnswer {
    match next_message(client).await {
        Some(NodeToClient::AvatarAnswer { hash, answer }) if hash == file.hash => answer,
        other => panic!("expected an answer about the file, not {other:?}"),
    }
}

async fn send_parts(client: &mut Client, file: BlobRef, bytes: &[u8]) -> AvatarAnswer {
    for (index, bytes) in bytes.chunks(BLOB_CHUNK_LEN).enumerate() {
        let part = ClientToNode::AvatarPart { hash: file.hash, index: index as u8, bytes: bytes.to_vec() };
        assert!(client.send(part.encode()));
    }
    answer(client, file).await
}

async fn give(client: &mut Client, file: BlobRef, bytes: &[u8]) {
    assert!(client.send(ClientToNode::AvatarOffer(Some(file)).encode()));
    assert_eq!(answer(client, file).await, AvatarAnswer::Send);
    assert_eq!(send_parts(client, file, bytes).await, AvatarAnswer::Have);
}

async fn fetch(addr: SocketAddr, file: BlobRef) -> Answer {
    get(addr, &blob_path(&file.hash), None).await
}

#[tokio::test]
async fn a_node_takes_a_file_from_its_owner_and_hands_it_to_everybody() {
    let node = node(|_| {}).await;
    let addr = node.local_addr();
    let (mut owner, told) = join(&node.url(), 1).await;
    assert_eq!(told, NodeAvatars { holds: true, address: None });

    let (wanted, bytes) = file(1, 186_000);
    let missing = fetch(addr, wanted).await;
    assert_eq!((missing.status, missing.header("cache-control")), (404, NEVER_KEPT));
    give(&mut owner, wanted, &bytes).await;

    let found = fetch(addr, wanted).await;
    assert_eq!(found.status, 200);
    assert!(found.body == bytes);
    for (name, value) in [
        ("content-type", "application/octet-stream"),
        ("content-length", "186000"),
        ("x-content-type-options", "nosniff"),
        ("cache-control", "public, max-age=31536000, immutable"),
        ("access-control-allow-origin", "*"),
    ] {
        assert_eq!(found.header(name), Some(value), "{name}");
    }
    let path = blob_path(&wanted.hash);
    let head = request(addr, &format!("HEAD {path} HTTP/1.1\r\nHost: x\r\n\r\n")).await;
    assert_eq!((head.status, head.body.len(), head.header("content-length")), (200, 0, Some("186000")));

    // Nothing but the one path of a file, and never an answer that a cache may keep.
    let name = &path["/blobs/".len()..path.len() - 4];
    let others = [
        "/blobs".into(),
        "/blobs/".into(),
        format!("/blobs/{name}"),
        format!("{path}?1"),
        format!("/blobs/{}.bin", name.to_uppercase()),
        format!("/blobs/x/../{name}.bin"),
    ];
    for path in &others {
        let answer = get(addr, path, None).await;
        assert_eq!((answer.status, answer.header("cache-control")), (404, NEVER_KEPT), "{path}");
    }
    let post = request(addr, &format!("POST {path} HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n")).await;
    assert_eq!((post.status, post.header("cache-control")), (405, NEVER_KEPT));

    let counters = node.counters();
    assert_eq!((counters.now.avatars, counters.blob_requests), (1, 3 + others.len() as u64));
    assert_eq!((counters.blobs_missing, counters.avatars_refused), (1 + others.len() as u64, 0));
    assert_eq!(counters.avatar_bytes_out, 186_000);
    assert_eq!(counters.tile_requests, 0);
    node.stop().await;
}

#[tokio::test]
async fn a_node_that_starts_again_gets_the_file_back_once_somebody_asks_for_it() {
    let (wanted, bytes) = file(1, 50_000);
    let lost = |options: &mut NodeOptions| options.config.avatars.room = 60_000;
    let node = node(lost).await;
    let addr = node.local_addr();
    let mut owner = sign_in(&node.url(), 1).await;
    give(&mut owner, wanted, &bytes).await;
    // Another file takes its room.
    let mut other = sign_in(&node.url(), 2).await;
    let (next, more) = file(2, 40_000);
    give(&mut other, next, &more).await;

    assert_eq!(fetch(addr, wanted).await.status, 404);
    assert_eq!(answer(&mut owner, wanted).await, AvatarAnswer::Send);
    assert_eq!(send_parts(&mut owner, wanted, &bytes).await, AvatarAnswer::Have);
    assert!(fetch(addr, wanted).await.body == bytes);
    node.stop().await;
}

#[tokio::test]
async fn a_node_that_has_sent_its_share_says_so_to_whoever_comes_next() {
    // An hour's share of 1 GB a month is 1.39 MB: seven files of 186 kB.
    let limited = |options: &mut NodeOptions| options.config.avatars = avatar_config(Some(1), None).unwrap();
    let node = node(limited).await;
    let mut owner = sign_in(&node.url(), 1).await;
    let (wanted, bytes) = file(1, 186_000);
    give(&mut owner, wanted, &bytes).await;
    let mut statuses = Vec::new();
    for _ in 0..9 {
        let answer = fetch(node.local_addr(), wanted).await;
        assert_eq!(answer.header("cache-control") == NEVER_KEPT, answer.status != 200);
        statuses.push(answer.status);
    }
    assert_eq!(statuses, [200, 200, 200, 200, 200, 200, 200, 503, 503]);
    let counters = node.counters();
    assert_eq!((counters.avatars_refused, counters.avatar_bytes_out), (2, 7 * 186_000));
    node.stop().await;
}

#[tokio::test]
async fn a_node_says_where_its_cache_is_and_one_that_holds_none_says_that() {
    let address = "https://cdn.example.com/";
    let with = async |avatars, exteriors| {
        node(|options| {
            options.config.avatars = avatar_config(Some(avatars), Some(address)).unwrap();
            options.config.exteriors = exterior_config(Some(exteriors)).unwrap();
        })
        .await
    };
    let (some, drawings, none) = (with(100, 0).await, with(0, 50).await, with(0, 0).await);
    let (_client, told) = join(&some.url(), 1).await;
    assert_eq!(told, NodeAvatars { holds: true, address: Some("https://cdn.example.com".into()) });
    // The same cache has the exteriors of blocks.
    let (_client, told) = join(&drawings.url(), 1).await;
    assert_eq!(told, NodeAvatars { holds: false, address: Some("https://cdn.example.com".into()) });
    let (mut client, told) = join(&none.url(), 1).await;
    assert_eq!(told, NodeAvatars { holds: false, address: None });
    let (wanted, _) = file(1, 100);
    assert!(client.send(ClientToNode::AvatarOffer(Some(wanted)).encode()));
    assert_eq!(answer(&mut client, wanted).await, AvatarAnswer::Refused(AvatarRefusal::HoldsNone));
    assert_eq!(fetch(none.local_addr(), wanted).await.status, 404);
    for node in [some, drawings, none] {
        node.stop().await;
    }
}

#[tokio::test]
async fn a_client_of_version_4_is_told_nothing_of_avatar_files() {
    let node = node(|_| {}).await;
    let (mut client, answer) = offer(&node.url(), 1, 4).await;
    assert!(matches!(answer, Some(NodeToClient::Welcome(_))), "{answer:?}");
    // The next it hears is the answer to what it says itself.
    let bounds = mv_proto::BlockBounds { min: [12, 12], size: [10, 10], height: 5 };
    assert!(client.send(ClientToNode::Claim { bounds, max_visitors: 4 }.encode()));
    assert_eq!(next_message(&mut client).await, Some(NodeToClient::Claimed { bounds }));
    node.stop().await;
}
