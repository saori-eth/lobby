//! Links between real `Links` instances over UDP on 127.0.0.1, with signalling relayed in memory by the test.

use std::collections::HashMap;
use std::future::poll_fn;
use std::net::SocketAddr;
use std::task::Poll;
use std::time::{Duration, Instant};

use mv_rtc::{LinkEvent, Links, MAX_DATAGRAM_LEN, MAX_RELIABLE_LEN, PeerKey, RtcConfig};

/// Longer than anything here should ever take, so a test that hangs fails instead of running forever, and a slow
/// machine does not fail a test that is merely slow.
const PATIENCE: Duration = Duration::from_secs(60);

/// The key of instance number `index`.
fn key(index: usize) -> PeerKey {
    [index as u8 + 1; 32]
}

/// A key no instance has: signalling for it goes nowhere.
const NOBODY: PeerKey = [0xee; 32];

fn config(connect_timeout: Duration) -> RtcConfig {
    RtcConfig { bind: "127.0.0.1:0".parse().unwrap(), advertise: None, connect_timeout }
}

/// Several `Links` instances and the relay between them. Instance `i` is known to the others as `key(i)`.
struct World {
    nodes: Vec<Links>,
    /// Which instance to poll first next time, so that a busy instance cannot keep the others from being driven.
    turn: usize,
    /// Signalling payloads to deliver nowhere, by the instance that sent them.
    cut: Vec<usize>,
    /// Every `Closed` seen so far, counted by (instance, peer).
    closed: HashMap<(usize, PeerKey), usize>,
}

impl World {
    async fn new(count: usize) -> World {
        World::with_timeout(count, PATIENCE).await
    }

    async fn with_timeout(count: usize, connect_timeout: Duration) -> World {
        let mut nodes = Vec::new();
        for _ in 0..count {
            nodes.push(Links::bind(config(connect_timeout)).await.unwrap());
        }
        World { nodes, turn: 0, cut: Vec::new(), closed: HashMap::new() }
    }

    /// Waits for the next event from any instance and returns it with the instance's number.
    ///
    /// Signalling is relayed on the way and not returned. Every call starts a `next_event` on every instance and
    /// drops all of them when one completes, so all of this file leans on `next_event` being cancel-safe.
    async fn next(&mut self) -> (usize, LinkEvent) {
        tokio::time::timeout(PATIENCE, self.next_unbounded()).await.expect("an event within the patience of the test")
    }

    async fn next_unbounded(&mut self) -> (usize, LinkEvent) {
        loop {
            let count = self.nodes.len();
            let start = self.turn % count;
            self.turn += 1;
            let (index, event) = {
                let mut waits: Vec<_> =
                    self.nodes.iter_mut().enumerate().map(|(i, node)| (i, Box::pin(node.next_event()))).collect();
                waits.rotate_left(start);
                poll_fn(|cx| {
                    for (index, wait) in &mut waits {
                        if let Poll::Ready(event) = wait.as_mut().poll(cx) {
                            return Poll::Ready((*index, event));
                        }
                    }
                    Poll::Pending
                })
                .await
            };
            match event {
                LinkEvent::Signal { peer, payload } => {
                    let to = (0..count).find(|&i| key(i) == peer);
                    if let Some(to) = to.filter(|_| !self.cut.contains(&index)) {
                        self.nodes[to].signal(key(index), &payload);
                    }
                }
                LinkEvent::Closed { peer } => {
                    *self.closed.entry((index, peer)).or_default() += 1;
                    return (index, event);
                }
                other => return (index, other),
            }
        }
    }

    /// Waits for the next event that `wanted` accepts, discarding the others.
    async fn until(&mut self, mut wanted: impl FnMut(usize, &LinkEvent) -> bool) -> (usize, LinkEvent) {
        loop {
            let (index, event) = self.next().await;
            if wanted(index, &event) {
                return (index, event);
            }
        }
    }

    /// Waits for the next `Opened` or `Closed` from any instance.
    async fn next_end(&mut self) -> LinkEvent {
        self.until(|_, event| matches!(event, LinkEvent::Closed { .. } | LinkEvent::Opened { .. })).await.1
    }

    /// Opens a link between instances `a` (the initiator) and `b` and waits until both report it open.
    async fn connect(&mut self, a: usize, b: usize) {
        self.nodes[a].open(key(b), true);
        self.nodes[b].open(key(a), false);
        let (mut a_open, mut b_open) = (false, false);
        while !(a_open && b_open) {
            match self.next().await {
                (index, LinkEvent::Opened { peer }) if index == a && peer == key(b) => a_open = true,
                (index, LinkEvent::Opened { peer }) if index == b && peer == key(a) => b_open = true,
                (index, event @ LinkEvent::Closed { .. }) => panic!("instance {index} reported {event:?}"),
                _ => {}
            }
        }
    }

    /// How many times instance `index` has reported `Closed` for its link to instance `peer`.
    fn closed_count(&self, index: usize, peer: usize) -> usize {
        self.closed.get(&(index, key(peer))).copied().unwrap_or(0)
    }
}

/// A message of `len` bytes whose content depends on `seed`, so that a mix-up or damage shows.
fn message(seed: u32, len: usize) -> Vec<u8> {
    let mut state = seed.wrapping_mul(2_654_435_761).wrapping_add(1);
    (0..len)
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        })
        .collect()
}

/// Sends numbered datagrams from `from` to `to` until `wanted` different ones have arrived, checking each that
/// does. A datagram may be lost, so this keeps sending instead of waiting for any particular one.
async fn datagrams_get_through(world: &mut World, from: usize, to: usize, wanted: usize) {
    let started = Instant::now();
    let mut seen = std::collections::HashSet::new();
    let mut number: u32 = 0;
    while seen.len() < wanted {
        assert!(started.elapsed() < PATIENCE, "only {} of {wanted} datagrams arrived", seen.len());
        let mut bytes = number.to_be_bytes().to_vec();
        bytes.extend(message(number, 200));
        // False means dropped before sending, which an unreliable channel is allowed to do.
        world.nodes[from].send_datagram(key(to), &bytes);
        number += 1;

        // Give this one a moment to arrive, then send the next whether it did or not.
        let arrival = tokio::time::timeout(Duration::from_millis(100), async {
            loop {
                match world.next_unbounded().await {
                    (index, LinkEvent::Datagram { peer, bytes }) if index == to && peer == key(from) => return bytes,
                    (index, event @ LinkEvent::Closed { .. }) => panic!("instance {index} reported {event:?}"),
                    _ => {}
                }
            }
        })
        .await;
        if let Ok(bytes) = arrival {
            let got = u32::from_be_bytes(bytes[..4].try_into().unwrap());
            assert!(got < number, "datagram {got} was never sent");
            assert_eq!(bytes[4..], message(got, 200), "datagram {got} arrived damaged");
            seen.insert(got);
        }
    }
}

/// Sends `messages` reliably from `from` to `to` and checks they arrive whole and in order.
async fn reliable_bytes_arrive_in_order(world: &mut World, from: usize, to: usize, messages: &[Vec<u8>]) {
    for bytes in messages {
        assert!(world.nodes[from].send_reliable(key(to), bytes), "an open link takes a reliable message");
    }
    for (number, expected) in messages.iter().enumerate() {
        let (_, event) = world
            .until(|index, event| {
                if let LinkEvent::Closed { .. } = event {
                    panic!("instance {index} reported {event:?}");
                }
                index == to && matches!(event, LinkEvent::Reliable { .. })
            })
            .await;
        let LinkEvent::Reliable { peer, bytes } = event else { unreachable!() };
        assert_eq!(peer, key(from));
        assert!(bytes == *expected, "message {number} of {} bytes arrived out of order or damaged", expected.len());
    }
}

#[tokio::test]
async fn two_instances_open_a_link_and_carry_bytes_both_ways() {
    let mut world = World::new(2).await;
    world.connect(0, 1).await;

    // Small ones, ones the size of a real first message, and the largest allowed.
    let messages: Vec<Vec<u8>> = vec![
        b"hello".to_vec(),
        message(1, 6 * 1024),
        message(2, 5400),
        message(3, 1),
        message(4, MAX_RELIABLE_LEN),
        b"bye".to_vec(),
    ];
    reliable_bytes_arrive_in_order(&mut world, 0, 1, &messages).await;
    reliable_bytes_arrive_in_order(&mut world, 1, 0, &messages).await;

    datagrams_get_through(&mut world, 0, 1, 20).await;
    datagrams_get_through(&mut world, 1, 0, 20).await;
}

#[tokio::test]
async fn empty_and_oversized_messages_are_refused_and_the_link_stays_up() {
    let mut world = World::new(2).await;
    world.connect(0, 1).await;

    assert!(!world.nodes[0].send_reliable(key(1), &vec![0; MAX_RELIABLE_LEN + 1]));
    assert!(!world.nodes[0].send_datagram(key(1), &vec![0; MAX_DATAGRAM_LEN + 1]));
    assert!(!world.nodes[0].send_reliable(key(1), b""));
    assert!(!world.nodes[0].send_datagram(key(1), b""));
    assert!(world.nodes[0].send_datagram(key(1), &vec![7; MAX_DATAGRAM_LEN]));

    reliable_bytes_arrive_in_order(&mut world, 0, 1, &[b"still here".to_vec()]).await;
}

#[tokio::test]
async fn a_burst_far_larger_than_the_send_buffer_arrives_whole_and_in_order() {
    let mut world = World::new(2).await;
    world.connect(0, 1).await;

    // About 2.4 MB at once, against a send buffer of 128 KiB.
    let messages: Vec<Vec<u8>> = (0..400).map(|number| message(number, 6 * 1024)).collect();
    reliable_bytes_arrive_in_order(&mut world, 0, 1, &messages).await;
}

#[tokio::test]
async fn nothing_can_be_sent_before_a_link_is_open_or_to_a_peer_without_one() {
    let mut world = World::new(2).await;
    assert!(!world.nodes[0].send_reliable(key(1), b"too early"));
    assert!(!world.nodes[0].send_datagram(key(1), b"too early"));

    world.nodes[0].open(key(1), true);
    assert!(!world.nodes[0].send_reliable(key(1), b"too early"));
    assert!(!world.nodes[0].send_datagram(key(1), b"too early"));

    world.nodes[1].open(key(0), false);
    world.until(|index, event| index == 0 && matches!(event, LinkEvent::Opened { .. })).await;
    assert!(world.nodes[0].send_reliable(key(1), b"now"));
}

#[tokio::test]
async fn closing_one_side_closes_both_exactly_once() {
    let mut world = World::new(2).await;
    world.connect(0, 1).await;

    world.nodes[0].close(key(1));
    while world.closed_count(0, 1) == 0 || world.closed_count(1, 0) == 0 {
        world.next().await;
    }
    assert!(!world.nodes[0].send_reliable(key(1), b"gone"));
    assert!(!world.nodes[1].send_reliable(key(0), b"gone"));

    // Closing what is already closed does nothing.
    world.nodes[0].close(key(1));
    world.nodes[1].close(key(0));

    // Run a whole second link between the same two. Any stray second `Closed` from the first link would be
    // reported somewhere along the way.
    world.connect(1, 0).await;
    reliable_bytes_arrive_in_order(&mut world, 0, 1, &[b"second link".to_vec()]).await;
    reliable_bytes_arrive_in_order(&mut world, 1, 0, &[b"second link".to_vec()]).await;
    assert_eq!(world.closed_count(0, 1), 1);
    assert_eq!(world.closed_count(1, 0), 1);

    // And the side that did not make the offer can close too.
    world.nodes[0].close(key(1));
    while world.closed_count(0, 1) < 2 || world.closed_count(1, 0) < 2 {
        world.next().await;
    }
    assert_eq!(world.closed_count(0, 1), 2);
    assert_eq!(world.closed_count(1, 0), 2);
}

#[tokio::test]
async fn dropping_an_instance_closes_its_links_at_the_other_end_at_once() {
    let mut world = World::new(3).await;
    world.connect(0, 1).await;
    world.connect(2, 1).await;

    let started = Instant::now();
    drop(world.nodes.remove(1));
    let mut closed = Vec::new();
    while closed.len() < 2 {
        if let (index, LinkEvent::Closed { peer }) = world.next().await {
            assert_eq!(peer, key(1));
            closed.push(index);
        }
    }
    closed.sort();
    // The instances left are now numbered 0 and 1.
    assert_eq!(closed, [0, 1]);
    // Without a goodbye this takes over twenty seconds, until the connectivity checks give up.
    assert!(started.elapsed() < Duration::from_secs(10), "noticed only after {:?}", started.elapsed());
}

#[tokio::test]
async fn a_link_whose_peer_never_answers_closes_after_the_timeout() {
    let timeout = Duration::from_millis(400);
    let mut world = World::with_timeout(1, timeout).await;

    for initiator in [true, false] {
        let started = Instant::now();
        world.nodes[0].open(NOBODY, initiator);
        let (_, event) = world.next().await;
        assert_eq!(event, LinkEvent::Closed { peer: NOBODY });
        assert!(started.elapsed() >= timeout, "closed after only {:?}", started.elapsed());
        assert!(!world.nodes[0].send_reliable(NOBODY, b"gone"));
    }
    assert_eq!(world.closed[&(0, NOBODY)], 2);
}

#[tokio::test]
async fn a_link_whose_answer_never_arrives_closes_on_both_sides_after_the_timeout() {
    let mut world = World::with_timeout(2, Duration::from_millis(400)).await;
    // Instance 1 gets the offer and answers, but its answer is lost on the way.
    world.cut.push(1);
    world.nodes[0].open(key(1), true);
    world.nodes[1].open(key(0), false);
    while world.closed_count(0, 1) == 0 || world.closed_count(1, 0) == 0 {
        if let (index, event @ LinkEvent::Opened { .. }) = world.next().await {
            panic!("instance {index} reported {event:?}");
        }
    }
    assert_eq!(world.closed_count(0, 1), 1);
    assert_eq!(world.closed_count(1, 0), 1);
}

#[tokio::test]
async fn one_instance_holds_links_to_eight_others_at_once_all_carrying_data() {
    let mut world = World::new(9).await;

    // Instance 0 is the hub. It makes the offer to half of the others and takes the offer from the rest.
    for other in 1..=8 {
        let hub_offers = other % 2 == 0;
        world.nodes[0].open(key(other), hub_offers);
        world.nodes[other].open(key(0), !hub_offers);
    }
    let mut open = std::collections::HashSet::new();
    while open.len() < 16 {
        match world.next().await {
            (index, LinkEvent::Opened { peer }) => {
                open.insert((index, peer));
            }
            (index, event @ LinkEvent::Closed { .. }) => panic!("instance {index} reported {event:?}"),
            _ => {}
        }
    }

    // Everything is queued at once, in both directions on all eight links, and then collected.
    for other in 1..=8 {
        for number in 0..10 {
            assert!(world.nodes[other].send_reliable(key(0), &message((other * 100 + number) as u32, 3000)));
            assert!(world.nodes[0].send_reliable(key(other), &message((other * 1000 + number) as u32, 3000)));
        }
    }
    let mut received: HashMap<(usize, PeerKey), Vec<Vec<u8>>> = HashMap::new();
    let mut total = 0;
    while total < 160 {
        match world.next().await {
            (index, LinkEvent::Reliable { peer, bytes }) => {
                received.entry((index, peer)).or_default().push(bytes);
                total += 1;
            }
            (index, event @ LinkEvent::Closed { .. }) => panic!("instance {index} reported {event:?}"),
            _ => {}
        }
    }
    for other in 1..=8 {
        let to_hub: Vec<_> = (0..10).map(|number| message((other * 100 + number) as u32, 3000)).collect();
        let from_hub: Vec<_> = (0..10).map(|number| message((other * 1000 + number) as u32, 3000)).collect();
        assert!(received[&(0, key(other))] == to_hub, "the hub got instance {other}'s messages, in order");
        assert!(received[&(other, key(0))] == from_hub, "instance {other} got the hub's messages, in order");
    }

    for other in 1..=8 {
        datagrams_get_through(&mut world, 0, other, 3).await;
        datagrams_get_through(&mut world, other, 0, 3).await;
    }

    // Closing one link leaves the other seven working.
    world.nodes[3].close(key(0));
    while world.closed_count(0, 3) == 0 || world.closed_count(3, 0) == 0 {
        world.next().await;
    }
    for other in (1..=8).filter(|&other| other != 3) {
        reliable_bytes_arrive_in_order(&mut world, other, 0, &[message(other as u32, 100)]).await;
        reliable_bytes_arrive_in_order(&mut world, 0, other, &[message(other as u32, 100)]).await;
    }
    assert_eq!(world.closed.values().sum::<usize>(), 2);
}

#[tokio::test]
async fn opening_a_peer_again_replaces_the_old_link_which_closes_first() {
    let mut world = World::new(2).await;
    world.connect(0, 1).await;

    // Both sides start over. Each must report the old link closed before anything about the new one.
    world.nodes[0].open(key(1), true);
    world.nodes[1].open(key(0), false);
    let (mut opened_0, mut opened_1) = (false, false);
    while !(opened_0 && opened_1) {
        match world.next().await {
            (0, LinkEvent::Opened { .. }) => {
                assert_eq!(world.closed_count(0, 1), 1, "the old link closes before the new one opens");
                opened_0 = true;
            }
            (1, LinkEvent::Opened { .. }) => {
                assert_eq!(world.closed_count(1, 0), 1, "the old link closes before the new one opens");
                opened_1 = true;
            }
            _ => {}
        }
    }
    reliable_bytes_arrive_in_order(&mut world, 0, 1, &[b"new link".to_vec()]).await;
    reliable_bytes_arrive_in_order(&mut world, 1, 0, &[b"new link".to_vec()]).await;
    assert_eq!(world.closed_count(0, 1), 1);
    assert_eq!(world.closed_count(1, 0), 1);
}

#[tokio::test]
async fn garbage_signalling_closes_the_link_without_panicking() {
    let mut world = World::new(2).await;

    // A real offer and a real answer, to damage in various ways.
    world.nodes[0].open(key(1), true);
    let (_, offer) = raw_signal(&mut world.nodes[0]).await;
    world.nodes[1].open(key(0), false);
    world.nodes[1].signal(key(0), &offer);
    let (_, answer) = raw_signal(&mut world.nodes[1]).await;
    world.nodes[0].close(key(1));
    world.nodes[1].close(key(0));
    assert_eq!(world.next().await.1, LinkEvent::Closed { peer: key(1) });
    assert_eq!(world.next().await.1, LinkEvent::Closed { peer: key(0) });
    let offer_text = String::from_utf8(offer.clone()).unwrap();
    let answer_text = String::from_utf8(answer.clone()).unwrap();

    // Payloads that must end the link, each with the side (initiator or not) it is fed to.
    let mut fatal: Vec<(bool, Vec<u8>)> = Vec::new();
    // Payloads that may or may not be acceptable. They only have to be survived.
    let mut doubtful: Vec<(bool, Vec<u8>)> = Vec::new();
    for initiator in [true, false] {
        for payload in [
            &b""[..],
            b"\0",
            b"garbage",
            b"{",
            b"{}",
            b"[]",
            b"null",
            b"42",
            br#"{"type":"offer"}"#,
            br#"{"type":"answer"}"#,
            br#"{"type":"offer","sdp":""}"#,
            br#"{"type":"answer","sdp":""}"#,
            br#"{"type":"offer","sdp":"garbage"}"#,
            br#"{"type":"answer","sdp":"garbage"}"#,
            br#"{"type":"offer","sdp":"v=0\r\n"}"#,
            br#"{"type":"answer","sdp":"v=0\r\n"}"#,
            br#"{"type":"offer","sdp":null}"#,
            br#"{"type":"rollback"}"#,
            br#"{"type":7}"#,
            &[0xff, 0xfe, 0xfd],
        ] {
            fatal.push((initiator, payload.to_vec()));
        }
        // A payload cut short at every tenth of its length.
        for tenth in 1..10 {
            fatal.push((initiator, offer[..offer.len() * tenth / 10].to_vec()));
            fatal.push((initiator, answer[..answer.len() * tenth / 10].to_vec()));
        }
        // A session description with each kind of line removed in turn, and one cut short at each tenth.
        for (text, name) in [(&offer_text, "offer"), (&answer_text, "answer")] {
            let sdp = sdp_of(text);
            let wrap = |sdp: &str| serde_json::to_vec(&serde_json::json!({"type": name, "sdp": sdp})).unwrap();
            let kinds: std::collections::BTreeSet<&str> =
                sdp.lines().map(|line| line.split(':').next().unwrap()).collect();
            for kind in kinds {
                let without: String = sdp
                    .lines()
                    .filter(|line| line.split(':').next().unwrap() != kind)
                    .flat_map(|line| [line, "\r\n"])
                    .collect();
                doubtful.push((initiator, wrap(&without)));
            }
            for tenth in 0..10 {
                doubtful.push((initiator, wrap(&sdp[..sdp.len() * tenth / 10])));
            }
        }
    }
    // Sent to the wrong side: an offer to the side that made one, an answer to the side that did not.
    fatal.push((true, offer.clone()));
    fatal.push((false, answer.clone()));

    // Each payload gets a link to a peer of its own, so a `Closed` can be told from any other link's.
    let nobody = |number: usize| -> PeerKey {
        let mut peer = NOBODY;
        peer[..8].copy_from_slice(&(number as u64).to_be_bytes());
        peer
    };
    for (number, (initiator, payload)) in fatal.iter().enumerate() {
        let started = Instant::now();
        world.nodes[0].open(nobody(number), *initiator);
        world.nodes[0].signal(nobody(number), payload);
        assert_eq!(world.next_end().await, LinkEvent::Closed { peer: nobody(number) }, "payload {number}");
        // It was the payload that closed the link, not the connect timeout.
        assert!(started.elapsed() < PATIENCE / 2, "payload {number} did not close its link");
    }
    for (number, (initiator, payload)) in doubtful.iter().enumerate() {
        let number = fatal.len() + number;
        world.nodes[0].open(nobody(number), *initiator);
        world.nodes[0].signal(nobody(number), payload);
        world.nodes[0].close(nobody(number));
        assert_eq!(world.next_end().await, LinkEvent::Closed { peer: nobody(number) }, "payload {number}");
    }

    // A second offer on a link that has taken one ends it, as does a second answer.
    world.nodes[1].open(key(0), false);
    world.nodes[1].signal(key(0), &offer);
    world.nodes[1].signal(key(0), &offer);
    assert_eq!(world.until(|index, event| index == 1 && matches!(event, LinkEvent::Closed { .. })).await.0, 1);

    // Payloads for peers without a link are ignored, whatever they are.
    world.nodes[0].signal(NOBODY, b"garbage");
    world.nodes[0].signal(NOBODY, &offer);
    world.nodes[0].signal(key(1), &answer);

    // After all that, the instance still makes working links.
    world.connect(0, 1).await;
    reliable_bytes_arrive_in_order(&mut world, 0, 1, &[b"still works".to_vec()]).await;
}

#[tokio::test]
async fn garbage_signalling_on_an_open_link_closes_it_on_both_sides() {
    let mut world = World::new(2).await;
    world.connect(0, 1).await;
    world.nodes[0].signal(key(1), b"garbage");
    while world.closed_count(0, 1) == 0 || world.closed_count(1, 0) == 0 {
        world.next().await;
    }
}

#[tokio::test]
async fn an_unusable_candidate_is_skipped_and_the_link_still_opens() {
    let mut world = World::new(2).await;
    world.nodes[0].open(key(1), true);
    world.nodes[1].open(key(0), false);
    for payload in [
        &br#"{"type":"candidate","candidate":"candidate:1 1 udp 2113937151 3f2a-11.local 50000 typ host"}"#[..],
        br#"{"type":"candidate","candidate":"nonsense"}"#,
        br#"{"type":"candidate","candidate":""}"#,
        br#"{"type":"candidate","candidate":null}"#,
        br#"{"type":"candidate"}"#,
        // A real address nobody listens on: one more path that leads nowhere.
        br#"{"type":"candidate","candidate":"candidate:1 1 udp 2113937151 127.0.0.1 9 typ host","sdpMid":"0"}"#,
    ] {
        world.nodes[0].signal(key(1), payload);
        world.nodes[1].signal(key(0), payload);
    }
    let mut open = 0;
    while open < 2 {
        match world.next().await {
            (_, LinkEvent::Opened { .. }) => open += 1,
            (index, event @ LinkEvent::Closed { .. }) => panic!("instance {index} reported {event:?}"),
            _ => {}
        }
    }
    reliable_bytes_arrive_in_order(&mut world, 0, 1, &[b"open".to_vec()]).await;
}

#[tokio::test]
async fn junk_packets_from_strangers_do_not_disturb_a_link() {
    let mut world = World::new(2).await;
    world.connect(0, 1).await;

    let stranger = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let target: SocketAddr = world.nodes[0].local_addr();
    let mut junk: Vec<Vec<u8>> = vec![Vec::new(), vec![0], vec![0xff; 1500]];
    // First bytes that look like each protocol sharing the port: STUN, DTLS, RTP and RTCP.
    for first in [0u8, 1, 20, 22, 23, 63, 64, 128, 144, 192, 200, 255] {
        for len in [1, 2, 12, 20, 21, 100, 1200] {
            let mut packet = message(u32::from(first) * 7 + len as u32, len);
            packet[0] = first;
            junk.push(packet);
        }
    }
    // A STUN binding request with a valid header and nothing else.
    let mut stun = vec![0x00, 0x01, 0x00, 0x00, 0x21, 0x12, 0xa4, 0x42];
    stun.extend(message(9, 12));
    junk.push(stun);
    for packet in &junk {
        stranger.send_to(packet, target).await.unwrap();
    }

    // The messages queue behind the junk in the socket, so their arrival shows the junk was read and survived.
    let messages: Vec<Vec<u8>> = (0..20).map(|number| message(number, 500)).collect();
    reliable_bytes_arrive_in_order(&mut world, 1, 0, &messages).await;
    reliable_bytes_arrive_in_order(&mut world, 0, 1, &messages).await;
    assert!(world.closed.is_empty());
}

#[tokio::test]
async fn cancelling_next_event_over_and_over_loses_nothing() {
    let mut world = World::new(2).await;
    world.connect(0, 1).await;
    let mut receiver = world.nodes.pop().unwrap();
    let mut sender = world.nodes.pop().unwrap();

    let messages: Vec<Vec<u8>> = (0..300).map(|number| message(number, 2000)).collect();
    for bytes in &messages {
        assert!(sender.send_reliable(key(1), bytes));
    }

    // Both ends are driven only through futures that are dropped a moment later, most of them mid-wait.
    let started = Instant::now();
    let mut arrived = Vec::new();
    let mut cancelled = 0;
    while arrived.len() < messages.len() {
        assert!(started.elapsed() < PATIENCE, "only {} of {} messages arrived", arrived.len(), messages.len());
        for (links, patience) in [(&mut sender, 1), (&mut receiver, 2)] {
            match tokio::time::timeout(Duration::from_millis(patience), links.next_event()).await {
                Ok(LinkEvent::Reliable { bytes, .. }) => arrived.push(bytes),
                Ok(event @ LinkEvent::Closed { .. }) => panic!("{event:?}"),
                Ok(_) => {}
                Err(_) => cancelled += 1,
            }
        }
    }
    assert!(arrived == messages, "every message arrived once and in order");
    assert!(cancelled > 0, "the test did cancel some waits");
}

#[tokio::test]
async fn a_link_can_be_driven_from_a_spawned_task() {
    // `Links` must be `Send` for this to compile, and `next_event` must be usable inside `select!`.
    let mut world = World::new(2).await;
    world.connect(0, 1).await;
    let mut b = world.nodes.pop().unwrap();
    let mut a = world.nodes.pop().unwrap();

    let (stop, mut stopped) = tokio::sync::mpsc::channel::<()>(1);
    let echo = tokio::spawn(async move {
        loop {
            tokio::select! {
                event = b.next_event() => match event {
                    LinkEvent::Reliable { peer, bytes } => assert!(b.send_reliable(peer, &bytes)),
                    LinkEvent::Closed { .. } => break,
                    _ => {}
                },
                Some(()) = stopped.recv() => b.close(key(0)),
            }
        }
    });

    assert!(a.send_reliable(key(1), b"echo me"));
    let reply = tokio::time::timeout(PATIENCE, async {
        loop {
            if let LinkEvent::Reliable { bytes, .. } = a.next_event().await {
                return bytes;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(reply, b"echo me");

    stop.send(()).await.unwrap();
    let closed = tokio::time::timeout(PATIENCE, async {
        loop {
            if let event @ LinkEvent::Closed { .. } = a.next_event().await {
                return event;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(closed, LinkEvent::Closed { peer: key(1) });
    tokio::time::timeout(PATIENCE, echo).await.unwrap().unwrap();
}

#[tokio::test]
async fn an_instance_bound_to_every_interface_advertises_a_usable_address() {
    let any = RtcConfig { bind: "0.0.0.0:0".parse().unwrap(), advertise: None, connect_timeout: PATIENCE };
    let links = Links::bind(any).await.unwrap();
    assert!(links.local_addr().ip().is_unspecified());
    assert!(!links.advertised_addr().ip().is_unspecified());
    assert_eq!(links.advertised_addr().port(), links.local_addr().port());

    let set = RtcConfig {
        bind: "0.0.0.0:0".parse().unwrap(),
        advertise: Some("127.0.0.1".parse().unwrap()),
        connect_timeout: PATIENCE,
    };
    let a = Links::bind(set.clone()).await.unwrap();
    let b = Links::bind(set).await.unwrap();
    assert!(a.advertised_addr().ip().is_loopback());

    // Two such instances, advertising loopback, connect.
    let mut world = World { nodes: vec![a, b], turn: 0, cut: vec![], closed: HashMap::new() };
    world.connect(0, 1).await;
    reliable_bytes_arrive_in_order(&mut world, 0, 1, &[b"over the wildcard socket".to_vec()]).await;

    let mismatch = RtcConfig {
        bind: "127.0.0.1:0".parse().unwrap(),
        advertise: Some("::1".parse().unwrap()),
        connect_timeout: PATIENCE,
    };
    assert!(Links::bind(mismatch).await.is_err());
}

/// Waits for the next signalling payload `links` wants sent, without relaying it.
async fn raw_signal(links: &mut Links) -> (PeerKey, Vec<u8>) {
    tokio::time::timeout(PATIENCE, async {
        loop {
            if let LinkEvent::Signal { peer, payload } = links.next_event().await {
                return (peer, payload);
            }
        }
    })
    .await
    .unwrap()
}

/// The session description text inside an offer or answer payload.
fn sdp_of(payload: &str) -> String {
    let value: serde_json::Value = serde_json::from_str(payload).unwrap();
    value["sdp"].as_str().unwrap().to_owned()
}
