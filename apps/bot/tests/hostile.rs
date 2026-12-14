//! A bot against a node and a peer that misbehave. Both are played by the test itself: the node
//! is a bare WebSocket server that says what the test tells it to, and the peer is a bare
//! `mv-rtc` socket. Nothing they send may stop the bot or keep it from carrying on afterwards.
//!
//! The same peer, speaking the protocol by hand, is also the proof that a hosting bot serves its
//! scene as `mv-proto` rules and not merely as another bot happens to read it.

mod common;

use std::time::{Duration, Instant};

use common::*;
use mv_bot::folder::SCENE_FILE;
use mv_bot::{BotConfig, BotEvent, BotHandle, HostPlan, LeftCause, NodeAddr, bot_identity};
use mv_client_core::NodeLostReason;
use mv_node::node_id;
use mv_proto::mv_identity::{Bytes32, DeviceIdentity};
use mv_proto::{
    BLOB_CHUNK_LEN, BlobRef, Blueprint, ByeReason, ClientToNode, DOMAIN_SIGNAL, Entity, MAX_NODE_MESSAGE_LEN, Manifest,
    Message, NodeToClient, PeerBlob, PeerReliable, PeerUpdate, SessionParams, Signal, is_initiator, root_from_values,
    signal_message, verify_chunk,
};
use mv_rtc::{LinkEvent, Links, RtcConfig};
use mv_ws::{Server, ServerConfig, ServerEvent};

const RULES: SessionParams =
    SessionParams { announce_min_interval_ms: 100, announce_max_interval_ms: 2_000, session_ttl_ms: 10_000 };

/// A node and a peer under the test's control, and the one bot they deal with.
struct Stage {
    server: Server,
    /// The bot's current connection, once it has connected.
    conn: Option<u64>,
    /// How many connections the bot has made.
    connections: u64,
    /// Whether the test answers the bot's sign-in by itself. Off while a test wants to answer otherwise.
    welcomes: bool,
    /// The peer the test plays.
    rogue: DeviceIdentity,
    links: Links,
    /// The counter of the last signal the rogue peer sent.
    counter: u64,
    /// What the rogue peer's link has reported, signalling aside.
    link_events: Vec<LinkEvent>,
    bot: BotHandle,
}

impl Stage {
    async fn new(seed: u64) -> Stage {
        Stage::with(seed, |_| {}).await
    }

    /// A stage whose bot is configured as usual and then as `change` has it.
    async fn with(seed: u64, change: impl FnOnce(&mut BotConfig)) -> Stage {
        let config = ServerConfig::new("127.0.0.1:0".parse().unwrap(), MAX_NODE_MESSAGE_LEN);
        let server = Server::bind(config).await.unwrap();
        let node = NodeAddr { id: node_id([42; 32]), url: format!("ws://{}", server.local_addr()) };
        let mut config = BotConfig::new(vec![node], seed, 0);
        // Short waits, so that the bot's second and third attempts come quickly.
        config.client.link_retry_ms = 100;
        config.reconnect_min = Duration::from_millis(50);
        change(&mut config);
        let links = Links::bind(RtcConfig { bind: "127.0.0.1:0".parse().unwrap(), ..RtcConfig::default() }).await;
        Stage {
            server,
            conn: None,
            connections: 0,
            welcomes: true,
            rogue: bot_identity(seed, 99, u64::MAX),
            links: links.unwrap(),
            counter: 0,
            link_events: Vec::new(),
            bot: start(config).await,
        }
    }

    fn say(&mut self, message: NodeToClient) {
        self.server.send(self.conn.expect("the bot is connected"), message.encode());
    }

    fn rogue_key(&self) -> mv_proto::PeerKey {
        self.rogue.key.public()
    }

    /// Sends the bot a signal from the rogue peer, properly signed whatever the payload.
    fn signal_bot(&mut self, payload: Vec<u8>) {
        self.counter += 1;
        let message = signal_message(&self.rogue_key(), &self.bot.key(), self.counter, &payload);
        let signature = self.rogue.key.sign(DOMAIN_SIGNAL, &message);
        let signal = Signal { counter: self.counter, payload, signature };
        self.say(NodeToClient::Signal { from: self.rogue_key(), signal });
    }

    /// Plays node and peer until `done` says so: challenges and welcomes the bot, lets every claim it makes
    /// stand, and carries signalling between the bot and the rogue peer's link.
    async fn play(&mut self, what: &str, mut done: impl FnMut(&Stage) -> bool) {
        let started = Instant::now();
        while !done(self) {
            assert!(started.elapsed() < PATIENCE, "gave up waiting until {what}\n{}", describe(&[&self.bot]));
            let turn = async {
                tokio::select! {
                    event = self.server.next_event() => Some(Ok(event)),
                    event = self.links.next_event() => Some(Err(event)),
                    () = tokio::time::sleep(Duration::from_millis(5)) => None,
                }
            };
            match turn.await {
                Some(Ok(ServerEvent::Connected { conn, .. })) => {
                    self.conn = Some(conn);
                    self.connections += 1;
                    if self.welcomes {
                        self.say(NodeToClient::Challenge { node: node_id([42; 32]), nonce: Bytes32([7; 32]) });
                    }
                }
                Some(Ok(ServerEvent::Frame { conn, bytes })) if Some(conn) == self.conn => {
                    match ClientToNode::decode(&bytes).expect("the bot sends valid messages") {
                        ClientToNode::Auth { .. } if self.welcomes => self.say(NodeToClient::Welcome(RULES)),
                        ClientToNode::Claim { bounds, .. } => self.say(NodeToClient::Claimed { bounds }),
                        ClientToNode::Signal { to, signal } if to == self.rogue_key() => {
                            signal.verify(&self.bot.key(), &to).expect("the bot signs its signals");
                            self.links.signal(self.bot.key().0.0, &signal.payload);
                        }
                        _ => {}
                    }
                }
                Some(Ok(ServerEvent::Disconnected { conn })) if Some(conn) == self.conn => self.conn = None,
                Some(Ok(_)) | None => {}
                Some(Err(LinkEvent::Signal { payload, .. })) => self.signal_bot(payload),
                Some(Err(event)) => self.link_events.push(event),
            }
        }
    }

    /// Waits until the bot has signed in on a connection of its own making.
    async fn signed_in(&mut self, sign_ins: u64) {
        self.play("the bot has signed in", |stage| stage.bot.stats().node_sign_ins == sign_ins).await;
    }

    /// Introduces the rogue peer to the bot and opens the rogue's end of the link.
    fn introduce(&mut self) {
        let update = PeerUpdate { peer: self.rogue_key(), identity: self.rogue.id(), receive: true, send: true };
        self.say(NodeToClient::Peers { updates: vec![update], gone: Vec::new() });
        self.open_rogue_link();
    }

    fn open_rogue_link(&mut self) {
        self.link_events.clear();
        self.links.open(self.bot.key().0.0, is_initiator(&self.rogue_key(), &self.bot.key()));
    }

    fn link_saw(&self, wanted: impl Fn(&LinkEvent) -> bool) -> bool {
        self.link_events.iter().any(wanted)
    }

    /// Waits until the rogue's link to the bot is open, opening it again if an attempt fails: the bot's
    /// retries and the rogue's do not start at the same moment.
    async fn link_open(&mut self) {
        let started = Instant::now();
        loop {
            self.play("the rogue's link opened or closed", |stage| {
                stage.link_saw(|event| matches!(event, LinkEvent::Opened { .. } | LinkEvent::Closed { .. }))
            })
            .await;
            if self.link_saw(|event| matches!(event, LinkEvent::Opened { .. })) {
                return;
            }
            assert!(started.elapsed() < PATIENCE, "the link never opened\n{}", describe(&[&self.bot]));
            self.open_rogue_link();
        }
    }

    /// Every `Scene` the bot has sent the rogue on the link it holds now, oldest first.
    fn scenes_named(&self) -> Vec<Option<BlobRef>> {
        let scene = |event: &LinkEvent| match event {
            LinkEvent::Reliable { bytes, .. } => {
                match PeerReliable::decode(bytes).expect("the bot sends valid messages") {
                    PeerReliable::Scene { manifest } => Some(manifest),
                    _ => None,
                }
            }
            _ => None,
        };
        self.link_events.iter().filter_map(scene).collect()
    }

    /// Everything the bot has sent the rogue on the `blob` channel of the link it holds now, oldest first.
    fn blob_answers(&self) -> Vec<PeerBlob> {
        let answer = |event: &LinkEvent| match event {
            LinkEvent::Blob { bytes, .. } => Some(PeerBlob::decode(bytes).expect("the bot sends valid messages")),
            _ => None,
        };
        self.link_events.iter().filter_map(answer).collect()
    }

    /// Sends the bot a message on the `blob` channel.
    fn ask(&mut self, message: PeerBlob) {
        assert!(self.links.send_blob(self.bot.key().0.0, &message.encode()), "the rogue's link takes the message");
    }

    /// Waits until the bot has sent `count` messages on the `blob` channel of this link, and returns them.
    async fn answers(&mut self, count: usize) -> Vec<PeerBlob> {
        self.play("the bot answered on the blob channel", |stage| stage.blob_answers().len() >= count).await;
        self.blob_answers()
    }

    /// Waits until the bot has closed the link the rogue holds.
    async fn link_closed(&mut self) {
        self.play("the bot closed the link", |stage| stage.link_saw(|event| matches!(event, LinkEvent::Closed { .. })))
            .await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_that_talks_nonsense_is_dropped_and_tried_again() {
    let mut stage = Stage::new(3000).await;
    stage.signed_in(1).await;

    // A message that is valid but out of turn.
    stage.say(NodeToClient::Welcome(RULES));
    stage.signed_in(2).await;
    // Bytes that are no message at all.
    stage.server.send(stage.conn.unwrap(), vec![0xff; 12]);
    stage.signed_in(3).await;
    // A frame of no bytes, and one as long as a frame may be.
    stage.server.send(stage.conn.unwrap(), Vec::new());
    stage.signed_in(4).await;
    stage.server.send(stage.conn.unwrap(), vec![0; MAX_NODE_MESSAGE_LEN]);
    stage.signed_in(5).await;

    let stats = stage.bot.stats();
    assert_eq!(stats.undecodable, 3);
    assert_eq!(stats.node_losses, 4);
    assert_eq!(stats.node_reconnects, 4);
    let reasons: Vec<_> = stage
        .bot
        .log()
        .iter()
        .filter_map(|entry| match entry.event {
            BotEvent::NodeLost { reason, .. } => Some(reason),
            _ => None,
        })
        .collect();
    assert_eq!(reasons, [NodeLostReason::ProtocolError; 4]);

    // A node that claims another name is not signed in to, however often the bot comes back.
    stage.welcomes = false;
    stage.say(NodeToClient::Bye(ByeReason::ShuttingDown));
    for _ in 0..3 {
        let before = stage.connections;
        stage.play("the bot connects again", |stage| stage.connections > before && stage.conn.is_some()).await;
        stage.say(NodeToClient::Challenge { node: node_id([43; 32]), nonce: Bytes32([7; 32]) });
    }
    assert_eq!(stage.bot.stats().node_sign_ins, 5);
    assert_eq!(stage.bot.stats().nodes_ready_now, 0);

    // And once the node behaves, the bot is back.
    stage.welcomes = true;
    stage.signed_in(6).await;
    assert_eq!(stage.bot.stats().nodes_ready_now, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_peer_that_talks_nonsense_is_dropped_and_the_bot_carries_on() {
    let mut stage = Stage::new(3100).await;
    stage.signed_in(1).await;
    let hello = PeerReliable::Hello { cert: stage.rogue.cert.clone() }.encode();
    let bot = stage.bot.key().0.0;

    // Nonsense where the hello should be.
    stage.introduce();
    stage.link_open().await;
    assert!(stage.links.send_reliable(bot, &[0xff, 0xff, 0xff]));
    stage.link_closed().await;
    assert_eq!(stage.bot.stats().undecodable, 1);

    // A hello that is the bot's own certificate, not the rogue's.
    stage.open_rogue_link();
    stage.link_open().await;
    let stolen = stage.link_events.iter().find_map(|event| match event {
        LinkEvent::Reliable { bytes, .. } => Some(bytes.clone()),
        _ => None,
    });
    let stolen = match stolen {
        Some(bytes) => bytes,
        None => {
            stage
                .play("the bot's hello arrived", |stage| stage.link_saw(|e| matches!(e, LinkEvent::Reliable { .. })))
                .await;
            stage
                .link_events
                .iter()
                .find_map(|event| match event {
                    LinkEvent::Reliable { bytes, .. } => Some(bytes.clone()),
                    _ => None,
                })
                .unwrap()
        }
    };
    assert!(stage.links.send_reliable(bot, &stolen));
    stage.link_closed().await;
    assert_eq!(stage.bot.stats().joined, 0, "somebody else's certificate proves nothing");

    // A proper hello, and then nonsense where a pose should be.
    stage.open_rogue_link();
    stage.link_open().await;
    assert!(stage.links.send_reliable(bot, &hello));
    stage.play("the bot joined the rogue", |stage| stage.bot.stats().joined_now == 1).await;
    assert_eq!(stage.bot.joined()[0].identity, Some(stage.rogue.id()));
    assert!(stage.links.send_datagram(bot, &[0x00, 0x01]));
    stage.link_closed().await;
    stage.play("the bot saw the rogue leave", |stage| stage.bot.stats().left == 1).await;
    let left = stage.bot.log().into_iter().find_map(|entry| match entry.event {
        BotEvent::PeerLeft { cause, .. } => Some(cause),
        _ => None,
    });
    assert_eq!(left, Some(LeftCause::LinkError));
    assert_eq!(stage.bot.stats().undecodable, 2);

    // Signalling that is signed but means nothing closes the attempt it arrives in, no more.
    stage.open_rogue_link();
    stage.link_open().await;
    let failures = stage.bot.stats().link_failures;
    stage.signal_bot(b"not json".to_vec());
    stage.link_closed().await;
    stage.play("the bot counted the failed attempt", |stage| stage.bot.stats().link_failures > failures).await;
    stage.signal_bot(vec![0xff; 2000]);
    stage.signal_bot(Vec::new());

    // After all that the bot still joins the peer once it behaves.
    stage.open_rogue_link();
    stage.link_open().await;
    assert!(stage.links.send_reliable(bot, &hello));
    stage.play("the bot joined the rogue again", |stage| stage.bot.stats().joined_now == 1).await;
    assert_eq!(stage.bot.stats().nodes_ready_now, 1);
    assert_eq!(stage.bot.stats().node_losses, 0, "none of it cost the bot its node");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_host_serves_its_scene_to_a_visitor_that_checks_every_byte_and_to_nobody_else() {
    // A folder of one thing whose module reads a file of ten chunks and a bit.
    let folder = Folder::new("served-by-the-rules");
    let module = b"// a thing\n// PLACEHOLDER: how a module is called is not settled yet.\nexport {};\n".to_vec();
    let big = noise(6, 10 * BLOB_CHUNK_LEN + 77);
    folder.write("thing.js", &module);
    folder.write("big.bin", &big);
    let scene = br#"{"entities": [{"id": 7, "module": "thing.js", "assets": ["big.bin"], "position": [5, 0, 5], "size": [1, 1, 1]}]}"#;
    folder.write(SCENE_FILE, scene);
    // What that folder must load as, worked out by hand.
    let blob_of = |bytes: &[u8]| BlobRef::of(bytes).expect("a blob of an allowed length");
    let (module_blob, big_blob) = (blob_of(&module), blob_of(&big));
    let entity = Entity {
        id: 7,
        blueprint: 0,
        position: [5.0, 0.0, 5.0],
        rotation: [0.0, 0.0, 0.0, 1.0],
        scale: 1.0,
        size: [1.0, 1.0, 1.0],
        params: Vec::new(),
    };
    let manifest = Manifest {
        blobs: vec![module_blob, big_blob],
        blueprints: vec![Blueprint { render: 0, assets: vec![1] }],
        entities: vec![entity],
    };
    let encoded = manifest.encode().expect("a valid manifest");
    let name = blob_of(&encoded);
    assert!(encoded.len() <= BLOB_CHUNK_LEN, "the manifest is one chunk, checked with its name alone");

    let mut stage = Stage::with(3200, |config| {
        config.hosting = Some(HostPlan { side: [10, 10], height: [5, 5], ..HostPlan::default() });
        config.bubble_dir = Some(folder.path());
    })
    .await;
    stage.signed_in(1).await;
    stage
        .play("the bot hosts and serves the folder", |stage| {
            stage.bot.stats().hosting_now == 1 && stage.bot.scene() == Some(name)
        })
        .await;
    let hello = PeerReliable::Hello { cert: stage.rogue.cert.clone() }.encode();
    let bot = stage.bot.key().0.0;
    let rogue = stage.rogue_key();

    // Before its hello a peer is nobody: a request it sends is not even counted. Were it counted, the
    // request with a lower id below would break the protocol and close the link.
    stage.introduce();
    stage.link_open().await;
    let early = PeerBlob::Get { id: 9, blob: name, first: 0 };
    stage.ask(early.clone());
    let early_len = early.encode().len() as u64;
    stage.play("the bot received the early request", |stage| stage.bot.stats().blob_bytes_received == early_len).await;
    assert!(stage.links.send_reliable(bot, &hello));
    stage.play("the bot joined the rogue", |stage| stage.bot.stats().joined_now == 1).await;

    // Joined and no visitor: the bot names it no scene, and says of the manifest and of each blob that it
    // is missing, as it would of a blob it has never heard of.
    stage.ask(PeerBlob::Get { id: 1, blob: name, first: 0 });
    stage.ask(PeerBlob::GetHashes { id: 2, blob: big_blob });
    stage.ask(PeerBlob::Get { id: 3, blob: module_blob, first: 0 });
    assert_eq!(stage.answers(3).await, [1, 2, 3].map(|id| PeerBlob::Missing { id }));
    assert_eq!(stage.scenes_named(), [], "a peer that is no visitor is named no scene");
    assert_eq!(stage.bot.stats().scenes_sent, 0);

    // The node says the rogue is a visitor: now it is named the scene, once.
    stage.say(NodeToClient::VisitorJoined { peer: rogue });
    stage.play("the bot named its scene", |stage| !stage.scenes_named().is_empty()).await;
    assert_eq!(stage.scenes_named(), [Some(name)]);
    assert_eq!(stage.bot.visitors(), [rogue]);

    // The manifest, checked against the name the `Scene` gave.
    stage.ask(PeerBlob::Get { id: 4, blob: name, first: 0 });
    let answers = stage.answers(4).await;
    let PeerBlob::Chunk { id: 4, index: 0, data } = &answers[3] else { panic!("not the manifest: {:?}", answers[3]) };
    assert!(verify_chunk(0, data, &name.hash, name.len));
    assert_eq!(data, &encoded, "the manifest is the folder's, byte for byte");
    assert_eq!(Manifest::decode(data), Ok(manifest));

    // The large blob, asked for as a requester may: its values and its bytes back to back. The values
    // come first and merge to the blob's name, and every chunk is checked against its value on arrival.
    stage.ask(PeerBlob::GetHashes { id: 5, blob: big_blob });
    stage.ask(PeerBlob::Get { id: 6, blob: big_blob, first: 0 });
    let chunks = big_blob.chunk_count() as usize;
    assert_eq!(chunks, 11);
    let answers = stage.answers(4 + 1 + chunks).await;
    let PeerBlob::Hashes { id: 5, values } = &answers[4] else { panic!("not the values: {:?}", answers[4]) };
    assert_eq!(root_from_values(values, big_blob.len), Some(big_blob.hash));
    let mut fetched = Vec::new();
    for (index, answer) in answers[5..].iter().enumerate() {
        let PeerBlob::Chunk { id: 6, index: sent, data } = answer else {
            panic!("not a chunk of the blob: {answer:?}")
        };
        assert_eq!(*sent as usize, index, "the chunks come in order");
        assert!(verify_chunk(*sent, data, &values[index], big_blob.len), "chunk {index} is not the blob's");
        fetched.extend_from_slice(data);
    }
    assert!(fetched == big, "the chunks put together are the file");

    // From a chunk in the middle to the end, as a requester asks that holds the chunks before it. The
    // small blob comes whole in one chunk.
    stage.ask(PeerBlob::Get { id: 7, blob: big_blob, first: 9 });
    stage.ask(PeerBlob::Get { id: 8, blob: module_blob, first: 0 });
    let answers = stage.answers(4 + 1 + chunks + 3).await;
    let tail = &answers[4 + 1 + chunks..];
    let chunk = |id, index: u32, bytes: &[u8]| PeerBlob::Chunk { id, index, data: bytes.to_vec() };
    assert!(
        tail == [
            chunk(7, 9, &big[9 * BLOB_CHUNK_LEN..10 * BLOB_CHUNK_LEN]),
            chunk(7, 10, &big[10 * BLOB_CHUNK_LEN..]),
            chunk(8, 0, &module)
        ],
        "the end of the large blob and the small one"
    );
    // A blob of the right name and the wrong length is not the host's blob.
    stage.ask(PeerBlob::Get { id: 10, blob: BlobRef { len: module_blob.len + 1, ..module_blob }, first: 0 });
    assert_eq!(stage.answers(answers.len() + 1).await.last(), Some(&PeerBlob::Missing { id: 10 }));
    let served = answers.len() + 1;

    // The visit ends: nothing is said, and from then on everything is missing again.
    stage.say(NodeToClient::VisitorLeft { peer: rogue });
    stage.play("the bot knows the visit is over", |stage| stage.bot.visitors().is_empty()).await;
    stage.ask(PeerBlob::Get { id: 11, blob: name, first: 0 });
    assert_eq!(stage.answers(served + 1).await.last(), Some(&PeerBlob::Missing { id: 11 }));
    assert_eq!(stage.scenes_named(), [Some(name)], "a host says nothing when a visit ends");
    let stats = stage.bot.stats();
    assert_eq!((stats.scenes_sent, stats.serving_now, stats.joined_now, stats.left), (1, 0, 1, 0));
    assert_eq!(stats.blob_sends_refused, 0);

    // An id that is not higher than the one before breaks the protocol, and the bot closes the link.
    stage.ask(PeerBlob::Get { id: 11, blob: name, first: 0 });
    stage.link_closed().await;
    stage.play("the bot saw the rogue leave", |stage| stage.bot.stats().left == 1).await;

    // So do bytes that are no message. The rogue is a visitor this time, and is named the scene on the new
    // link before it spoils it.
    stage.say(NodeToClient::VisitorJoined { peer: rogue });
    stage.open_rogue_link();
    stage.link_open().await;
    assert!(stage.links.send_reliable(bot, &hello));
    stage.play("the bot named its scene on the new link", |stage| !stage.scenes_named().is_empty()).await;
    assert_eq!(stage.scenes_named(), [Some(name)]);
    assert!(stage.links.send_blob(bot, &[0xff, 0xff, 0xff]));
    stage.link_closed().await;
    stage.play("the bot saw the rogue leave again", |stage| stage.bot.stats().left == 2).await;
    let causes: Vec<_> = stage
        .bot
        .log()
        .into_iter()
        .filter_map(|entry| match entry.event {
            BotEvent::PeerLeft { cause, .. } => Some(cause),
            _ => None,
        })
        .collect();
    assert_eq!(causes, [LeftCause::LinkError; 2]);

    // After all that the bot still hosts, still serves its folder, and serves the rogue once it behaves.
    stage.open_rogue_link();
    stage.link_open().await;
    assert!(stage.links.send_reliable(bot, &hello));
    stage.play("the bot named its scene a third time", |stage| !stage.scenes_named().is_empty()).await;
    stage.ask(PeerBlob::Get { id: 1, blob: module_blob, first: 0 });
    assert_eq!(stage.answers(1).await, [chunk(1, 0, &module)]);
    let stats = stage.bot.stats();
    assert_eq!((stats.hosting_now, stats.scenes_sent, stats.serving_now, stats.node_losses), (1, 3, 1, 0));
    assert_eq!(stage.bot.scene(), Some(name));
}
