//! A bot against a node and a peer that misbehave. Both are played by the test itself: the node
//! is a bare WebSocket server that says what the test tells it to, and the peer is a bare
//! `mv-rtc` socket. Nothing they send may stop the bot or keep it from carrying on afterwards.

mod common;

use std::time::{Duration, Instant};

use common::*;
use mv_bot::{BotConfig, BotEvent, BotHandle, LeftCause, NodeAddr, bot_identity};
use mv_client_core::NodeLostReason;
use mv_node::node_id;
use mv_proto::mv_identity::{Bytes32, DeviceIdentity};
use mv_proto::{
    ByeReason, ClientToNode, DOMAIN_SIGNAL, MAX_NODE_MESSAGE_LEN, Message, NodeToClient, PeerReliable, PeerUpdate,
    SessionParams, Signal, is_initiator, signal_message,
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
        let config = ServerConfig::new("127.0.0.1:0".parse().unwrap(), MAX_NODE_MESSAGE_LEN);
        let server = Server::bind(config).await.unwrap();
        let node = NodeAddr { id: node_id([42; 32]), url: format!("ws://{}", server.local_addr()) };
        let mut config = BotConfig::new(vec![node], seed, 0);
        // Short waits, so that the bot's second and third attempts come quickly.
        config.client.link_retry_ms = 100;
        config.reconnect_min = Duration::from_millis(50);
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

    /// Plays node and peer until `done` says so: challenges and welcomes the bot, and carries signalling
    /// between the bot and the rogue peer's link.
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
