//! Peer links for the client state machine: `mv-rtc` made to keep the rules `mv-client-core` sets
//! for a link transport.
//!
//! The two crates were written apart and do not quite fit. [`PeerLinks`] is the piece between
//! them, and each difference it bridges is listed here.
//!
//! **A close is confirmed late.** `mv-rtc` reports [`LinkEvent::Closed`] exactly once for every
//! link it was asked to open, also when the caller closed or replaced the link itself, and it
//! reports it in a later call to `next_event`. `mv-client-core` wants to hear nothing more about a
//! link after it said `CloseLink`, and reads a close that arrives after the next `OpenLink` as the
//! new link failing. So [`PeerLinks`] remembers how many links to a peer it has given up and
//! swallows everything `mv-rtc` still reports for them: `mv-rtc` queues events in order, so all
//! that comes before the last such `Closed` belongs to a link that is gone.
//!
//! **A second offer ends a link.** `mv-client-core` asks that a link opened with
//! `initiator: false` "stays ready to take an offer for as long as it is open", because the side
//! that makes the offer may give an attempt up and start another while this side still holds the
//! old one. `mv-rtc` ends a link that is sent a second offer, and the offer is lost with it; the
//! two sides then wait out a full link timeout before they try again. [`PeerLinks`] takes the new
//! offer instead:
//!
//! * if the old link never opened, the client has seen nothing of it, so it is replaced quietly
//!   and the new offer answered at once;
//! * if the old link had opened, the client has said hello on it and must start again. The link
//!   is reported closed, the offer is kept, and when the client opens the link again (after its
//!   retry delay) the kept offer is answered.
//!
//! What is not bridged: `mv-rtc` cannot tell an answer meant for an earlier attempt from one meant
//! for the current link. It takes a late one as the answer to its current offer, and the true
//! answer then ends the link. The client retries after its usual delay, so the cost is one lost
//! attempt; telling the two apart would need the attempt named in the signalling itself.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use mv_rtc::{LinkEvent, Links, PeerKey};

/// A link the client is holding.
struct Held {
    /// Whether this side makes the offer.
    initiator: bool,
    /// Whether an offer has been given to the link (only for the side that takes one).
    offered: bool,
    /// Whether the link has been reported open to the client.
    opened: bool,
}

/// What became of a signalling payload given to [`PeerLinks::signal`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Signalled {
    /// It was passed on, or there was nothing to pass it to.
    Taken,
    /// It was a new offer for a link that had already opened. The link is gone: the caller must
    /// tell the client it closed. The offer is kept for the link the client opens next.
    Closed,
}

/// Counts of what [`PeerLinks`] had to bridge.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Bridged {
    /// Offers that arrived for a link that had already taken one.
    pub(crate) second_offers: u64,
    /// Events `mv-rtc` reported for links the client had already given up.
    pub(crate) late_events: u64,
}

/// Many peer links over one UDP socket, behaving as `mv-client-core` expects of a transport.
pub(crate) struct PeerLinks {
    links: Links,
    /// The links the client holds: opened by it and neither closed by it nor reported closed.
    held: HashMap<PeerKey, Held>,
    /// For each peer, how many `Closed` events `mv-rtc` still owes for links given up.
    given_up: HashMap<PeerKey, u32>,
    /// Offers kept for the link the client opens next, and when each arrived.
    kept_offers: HashMap<PeerKey, (Vec<u8>, Instant)>,
    /// How long a kept offer stays usable.
    keep_offers_for: Duration,
    bridged: Bridged,
}

impl PeerLinks {
    /// Wraps a bound [`Links`].
    ///
    /// `keep_offers_for` is how long an offer kept for the client's next attempt stays usable. It
    /// should cover the client's retry delay with a little to spare and no more: the peer that
    /// made the offer gives its own attempt up after its link timeout, and may have started yet
    /// another by then.
    pub(crate) fn new(links: Links, keep_offers_for: Duration) -> Self {
        Self {
            links,
            held: HashMap::new(),
            given_up: HashMap::new(),
            kept_offers: HashMap::new(),
            keep_offers_for,
            bridged: Bridged::default(),
        }
    }

    /// What has been bridged so far.
    pub(crate) fn bridged(&self) -> Bridged {
        self.bridged
    }

    /// The client said `OpenLink`.
    pub(crate) fn open(&mut self, peer: PeerKey, initiator: bool) {
        if self.held.remove(&peer).is_some() {
            // The client only opens a peer it holds no link to, so this should not happen. If it
            // does, `mv-rtc` replaces the link and reports the old one closed.
            self.give_up(peer);
        }
        self.links.open(peer, initiator);
        let mut held = Held { initiator, offered: false, opened: false };
        if let Some((offer, kept_at)) = self.kept_offers.remove(&peer)
            && !initiator
            && kept_at.elapsed() < self.keep_offers_for
        {
            held.offered = true;
            self.links.signal(peer, &offer);
        }
        self.held.insert(peer, held);
    }

    /// The client said `CloseLink`. Nothing more is reported for the link.
    pub(crate) fn close(&mut self, peer: PeerKey) {
        if self.held.remove(&peer).is_some() {
            self.give_up(peer);
            self.links.close(peer);
        }
    }

    /// The client handed over a signalling payload from `peer`.
    pub(crate) fn signal(&mut self, peer: PeerKey, payload: &[u8]) -> Signalled {
        let Some(held) = self.held.get_mut(&peer) else { return Signalled::Taken };
        if held.initiator || !is_offer(payload) {
            self.links.signal(peer, payload);
            return Signalled::Taken;
        }
        if !held.offered {
            held.offered = true;
            self.links.signal(peer, payload);
            return Signalled::Taken;
        }

        // A second offer: the other side has given its end of this link up and started again.
        self.bridged.second_offers += 1;
        if held.opened {
            self.held.remove(&peer);
            self.give_up(peer);
            self.links.close(peer);
            let lifetime = self.keep_offers_for;
            self.kept_offers.retain(|_, (_, kept_at)| kept_at.elapsed() < lifetime);
            self.kept_offers.insert(peer, (payload.to_vec(), Instant::now()));
            return Signalled::Closed;
        }
        self.give_up(peer);
        self.links.open(peer, false);
        self.links.signal(peer, payload);
        Signalled::Taken
    }

    /// Queues bytes on the reliable channel of a link the client holds. False if they were not
    /// taken.
    pub(crate) fn send_reliable(&mut self, peer: PeerKey, bytes: &[u8]) -> bool {
        self.held.contains_key(&peer) && self.links.send_reliable(peer, bytes)
    }

    /// Sends bytes on the unreliable channel of a link the client holds. False if they were
    /// dropped.
    pub(crate) fn send_datagram(&mut self, peer: PeerKey, bytes: &[u8]) -> bool {
        self.held.contains_key(&peer) && self.links.send_datagram(peer, bytes)
    }

    /// Queues one message on the `blob` channel of a link the client holds. False if it was not taken:
    /// the link is not open, or there is no room. See [`Links::send_blob`].
    pub(crate) fn send_blob(&mut self, peer: PeerKey, bytes: &[u8]) -> bool {
        self.held.contains_key(&peer) && self.links.send_blob(peer, bytes)
    }

    /// How many bytes are queued on the `blob` channel of a link the client holds: taken and not yet
    /// acknowledged by the peer. Zero if the client holds no link to `peer`.
    pub(crate) fn blob_queued(&self, peer: PeerKey) -> usize {
        if self.held.contains_key(&peer) { self.links.blob_queued(peer) } else { 0 }
    }

    /// Drives all links and returns the next event the client should hear. Cancel-safe.
    ///
    /// Every event is for a link the client holds, and `Closed` means it holds it no longer.
    pub(crate) async fn next_event(&mut self) -> LinkEvent {
        loop {
            let event = self.links.next_event().await;
            let (peer, closed) = match &event {
                LinkEvent::Closed { peer } => (*peer, true),
                LinkEvent::Signal { peer, .. }
                | LinkEvent::Opened { peer }
                | LinkEvent::Reliable { peer, .. }
                | LinkEvent::Datagram { peer, .. }
                | LinkEvent::Blob { peer, .. }
                | LinkEvent::BlobLow { peer } => (*peer, false),
            };
            if let Some(owed) = self.given_up.get_mut(&peer) {
                // Events come out in the order they were made, so this one is from a link given
                // up, up to and including that link's `Closed`.
                self.bridged.late_events += 1;
                if closed {
                    *owed -= 1;
                    if *owed == 0 {
                        self.given_up.remove(&peer);
                    }
                }
                continue;
            }
            match self.held.get_mut(&peer) {
                Some(_) if closed => {
                    self.held.remove(&peer);
                }
                Some(held) => held.opened |= matches!(event, LinkEvent::Opened { .. }),
                // `mv-rtc` reports nothing for a link nobody opened.
                None => continue,
            }
            return event;
        }
    }

    /// Notes that the client's link to `peer` is given up: `mv-rtc` owes one more `Closed` for
    /// it. That holds whether the link is still in `mv-rtc`'s table (closing or replacing it
    /// queues the `Closed` now) or ended by itself a moment ago (its `Closed` is already queued).
    fn give_up(&mut self, peer: PeerKey) {
        *self.given_up.entry(peer).or_default() += 1;
    }
}

/// Whether a signalling payload is an offer. The format is `mv-rtc`'s: JSON with a `type` field.
fn is_offer(payload: &[u8]) -> bool {
    #[derive(serde::Deserialize)]
    struct Kind<'a> {
        #[serde(rename = "type", borrow)]
        kind: std::borrow::Cow<'a, str>,
    }
    serde_json::from_slice::<Kind<'_>>(payload).is_ok_and(|payload| payload.kind == "offer")
}

#[cfg(test)]
mod tests {
    use mv_rtc::RtcConfig;

    use super::*;

    /// Longer than anything here should take, so a hang fails the test instead of stalling it.
    const PATIENCE: Duration = Duration::from_secs(60);

    const ALICE: PeerKey = [1; 32];
    const BOB: PeerKey = [2; 32];

    async fn raw_links() -> Links {
        Links::bind(RtcConfig { bind: "127.0.0.1:0".parse().unwrap(), ..RtcConfig::default() }).await.unwrap()
    }

    async fn peer_links() -> PeerLinks {
        PeerLinks::new(raw_links().await, Duration::from_secs(5))
    }

    /// The next event from either end, with which end it came from (0 is alice, 1 is bob).
    async fn next(alice: &mut PeerLinks, bob: &mut PeerLinks) -> (usize, LinkEvent) {
        let both = async {
            tokio::select! {
                event = alice.next_event() => (0, event),
                event = bob.next_event() => (1, event),
            }
        };
        tokio::time::timeout(PATIENCE, both).await.expect("an event within the patience of the test")
    }

    /// Carries signalling between the two ends until `done` accepts an event, and returns every
    /// event seen on the way that was not signalling.
    async fn pump(
        alice: &mut PeerLinks,
        bob: &mut PeerLinks,
        mut done: impl FnMut(usize, &LinkEvent) -> bool,
    ) -> Vec<(usize, LinkEvent)> {
        let mut seen = Vec::new();
        loop {
            let (end, event) = next(alice, bob).await;
            if let LinkEvent::Signal { payload, .. } = &event {
                match end {
                    0 => assert_eq!(bob.signal(ALICE, payload), Signalled::Taken),
                    _ => assert_eq!(alice.signal(BOB, payload), Signalled::Taken),
                }
                continue;
            }
            let stop = done(end, &event);
            seen.push((end, event));
            if stop {
                return seen;
            }
        }
    }

    /// Opens the link from both ends and waits until both report it open.
    async fn connect(alice: &mut PeerLinks, bob: &mut PeerLinks) {
        alice.open(BOB, true);
        bob.open(ALICE, false);
        let mut open = [false, false];
        pump(alice, bob, |end, event| {
            assert!(!matches!(event, LinkEvent::Closed { .. }), "end {end} reported {event:?}");
            open[end] |= matches!(event, LinkEvent::Opened { .. });
            open == [true, true]
        })
        .await;
    }

    #[test]
    fn offers_are_told_from_other_payloads() {
        assert!(is_offer(br#"{"type":"offer","sdp":"v=0\r\n"}"#));
        assert!(is_offer(br#"{"sdp":"v=0\r\n","type":"offer"}"#));
        assert!(!is_offer(br#"{"type":"answer","sdp":"v=0\r\n"}"#));
        assert!(!is_offer(br#"{"type":"candidate","candidate":""}"#));
        assert!(!is_offer(b"offer"));
        assert!(!is_offer(b""));
        assert!(!is_offer(&[0xff, 0x00, 0x7b]));
    }

    /// The mismatch itself, shown on `mv-rtc` alone: its `Closed` for a link the caller closed
    /// comes out after the caller has opened the next link to the same peer. Fed to the client as
    /// it comes, that `Closed` would be taken for the new link.
    #[tokio::test]
    async fn mv_rtc_alone_reports_the_close_of_an_old_link_after_the_next_one_is_opened() {
        let mut links = raw_links().await;
        links.open(BOB, false);
        links.close(BOB);
        links.open(BOB, false);
        let event = tokio::time::timeout(PATIENCE, links.next_event()).await.unwrap();
        assert_eq!(event, LinkEvent::Closed { peer: BOB });
    }

    #[tokio::test]
    async fn nothing_is_reported_for_a_link_the_client_closed_even_after_it_opens_the_next() {
        let (mut alice, mut bob) = (peer_links().await, peer_links().await);
        // Alice opens and closes twice before anything is polled: an offer and a `Closed` are queued for each.
        for _ in 0..2 {
            alice.open(BOB, true);
            alice.close(BOB);
        }
        connect(&mut alice, &mut bob).await;
        assert_eq!(alice.bridged().late_events, 4, "two offers and two closes of links given up");

        // The new link carries data: no stale `Closed` took it down on the way.
        assert!(alice.send_reliable(BOB, b"hello"));
        let seen =
            pump(&mut alice, &mut bob, |end, event| end == 1 && matches!(event, LinkEvent::Reliable { .. })).await;
        assert_eq!(seen.last().unwrap().1, LinkEvent::Reliable { peer: ALICE, bytes: b"hello".to_vec() });
    }

    #[tokio::test]
    async fn a_link_the_peer_closes_is_reported_closed_once_and_can_be_opened_again() {
        let (mut alice, mut bob) = (peer_links().await, peer_links().await);
        connect(&mut alice, &mut bob).await;
        bob.close(ALICE);
        let seen = pump(&mut alice, &mut bob, |_, event| matches!(event, LinkEvent::Closed { .. })).await;
        assert_eq!(seen.last().unwrap(), &(0, LinkEvent::Closed { peer: BOB }));
        assert!(!alice.send_reliable(BOB, b"too late"));
        // Closing what is already closed owes nothing, so the next link is not mistaken for an old one.
        alice.close(BOB);
        connect(&mut alice, &mut bob).await;
    }

    /// The second mismatch, shown on `mv-rtc` alone: a link that has taken an offer is ended by
    /// the next one, where the client's rules want it to take it.
    #[tokio::test]
    async fn mv_rtc_alone_ends_a_link_that_is_sent_a_second_offer() {
        let (mut first, mut second, mut taker) = (raw_links().await, raw_links().await, raw_links().await);
        async fn offer(links: &mut Links) -> Vec<u8> {
            links.open(BOB, true);
            match tokio::time::timeout(PATIENCE, links.next_event()).await.unwrap() {
                LinkEvent::Signal { payload, .. } => payload,
                other => panic!("expected an offer, got {other:?}"),
            }
        }
        let first_offer = offer(&mut first).await;
        let second_offer = offer(&mut second).await;

        taker.open(ALICE, false);
        taker.signal(ALICE, &first_offer);
        assert!(matches!(taker.next_event().await, LinkEvent::Signal { .. }), "the first offer is answered");
        taker.signal(ALICE, &second_offer);
        assert_eq!(taker.next_event().await, LinkEvent::Closed { peer: ALICE }, "the second ends the link");
    }

    /// The third mismatch, shown on `mv-rtc` alone, and not bridged. The client's rules say a signal
    /// "may belong to an earlier attempt" and that the transport ignores what it cannot use. `mv-rtc`
    /// cannot tell which offer an answer was made for: it takes a late answer to an earlier offer as
    /// the answer to the current one, and the true answer, when it comes, ends the link.
    #[tokio::test]
    async fn mv_rtc_alone_ends_a_link_that_was_given_the_answer_to_an_earlier_offer() {
        let (mut alice, mut bob) = (raw_links().await, raw_links().await);
        async fn signal_from(links: &mut Links) -> Vec<u8> {
            loop {
                match tokio::time::timeout(PATIENCE, links.next_event()).await.unwrap() {
                    LinkEvent::Signal { payload, .. } => return payload,
                    // The close of the link alice gave up comes out on the way.
                    LinkEvent::Closed { .. } => {}
                    other => panic!("expected signalling, got {other:?}"),
                }
            }
        }
        // The first attempt: bob answers, and alice gives up before his answer reaches her.
        alice.open(BOB, true);
        bob.open(ALICE, false);
        bob.signal(ALICE, &signal_from(&mut alice).await);
        let late_answer = signal_from(&mut bob).await;
        alice.close(BOB);

        // The second attempt: bob starts again too and answers the new offer, but his late answer gets there first.
        alice.open(BOB, true);
        let second_offer = signal_from(&mut alice).await;
        bob.close(ALICE);
        bob.open(ALICE, false);
        bob.signal(ALICE, &second_offer);
        let true_answer = signal_from(&mut bob).await;
        alice.signal(BOB, &late_answer);
        alice.signal(BOB, &true_answer);
        let event = tokio::time::timeout(PATIENCE, alice.next_event()).await.unwrap();
        assert_eq!(event, LinkEvent::Closed { peer: BOB }, "the true answer ends the link");
    }

    #[tokio::test]
    async fn a_second_offer_for_a_link_that_never_opened_is_answered_on_a_fresh_link() {
        let (mut alice, mut bob) = (peer_links().await, peer_links().await);
        // Alice's first attempt: bob takes the offer and answers, the answer is lost on the way, and alice gives
        // the attempt up. (Were the answer to reach her next attempt instead, it would end that one: see
        // `mv_rtc_alone_ends_a_link_that_was_given_the_answer_to_an_earlier_offer`.)
        alice.open(BOB, true);
        bob.open(ALICE, false);
        let (_, first_offer) = next(&mut alice, &mut bob).await;
        let LinkEvent::Signal { payload, .. } = first_offer else { panic!("expected an offer") };
        assert_eq!(bob.signal(ALICE, &payload), Signalled::Taken);
        let lost = tokio::time::timeout(PATIENCE, bob.next_event()).await.unwrap();
        assert!(matches!(lost, LinkEvent::Signal { .. }), "expected bob's answer, got {lost:?}");
        alice.close(BOB);

        // Her second attempt reaches bob while he still holds the link from the first.
        alice.open(BOB, true);
        let mut open = [false, false];
        pump(&mut alice, &mut bob, |end, event| {
            assert!(!matches!(event, LinkEvent::Closed { .. }), "end {end} reported {event:?}");
            open[end] |= matches!(event, LinkEvent::Opened { .. });
            open == [true, true]
        })
        .await;
        assert_eq!(bob.bridged().second_offers, 1);
    }

    #[tokio::test]
    async fn a_second_offer_for_an_open_link_closes_it_and_is_answered_when_the_link_is_opened_again() {
        let (mut alice, mut bob) = (peer_links().await, peer_links().await);
        connect(&mut alice, &mut bob).await;

        // Alice loses her end without bob hearing of it (her goodbye is lost with her socket), and offers
        // again from a new one.
        std::mem::forget(std::mem::replace(&mut alice, peer_links().await));
        alice.open(BOB, true);
        let (_, offer) = next(&mut alice, &mut bob).await;
        let LinkEvent::Signal { payload, .. } = offer else { panic!("expected an offer, got {offer:?}") };

        assert_eq!(bob.signal(ALICE, &payload), Signalled::Closed, "the client must be told its link is gone");
        assert!(!bob.send_reliable(ALICE, b"into the void"));

        // The client retries a little later; the kept offer is answered and the link opens.
        bob.open(ALICE, false);
        let mut open = [false, false];
        pump(&mut alice, &mut bob, |end, event| {
            assert!(!matches!(event, LinkEvent::Closed { .. }), "end {end} reported {event:?}");
            open[end] |= matches!(event, LinkEvent::Opened { .. });
            open == [true, true]
        })
        .await;
        assert_eq!(bob.bridged().second_offers, 1);
    }

    #[tokio::test]
    async fn a_kept_offer_that_has_grown_old_is_not_answered() {
        let (mut alice, mut bob) = (peer_links().await, PeerLinks::new(raw_links().await, Duration::ZERO));
        connect(&mut alice, &mut bob).await;
        std::mem::forget(std::mem::replace(&mut alice, peer_links().await));
        alice.open(BOB, true);
        let (_, offer) = next(&mut alice, &mut bob).await;
        let LinkEvent::Signal { payload, .. } = offer else { panic!("expected an offer, got {offer:?}") };
        assert_eq!(bob.signal(ALICE, &payload), Signalled::Closed);

        // Bob keeps offers for no time at all, so by the time his client opens again the offer is too old:
        // the new link waits for a fresh one and answers nothing.
        bob.open(ALICE, false);
        assert!(tokio::time::timeout(Duration::from_millis(100), bob.next_event()).await.is_err());
        // The fresh one is then taken like any first offer.
        assert_eq!(bob.signal(ALICE, &payload), Signalled::Taken);
        assert!(matches!(bob.next_event().await, LinkEvent::Signal { .. }), "it is answered");
    }

    #[tokio::test]
    async fn signalling_and_sends_for_a_peer_without_a_link_are_dropped() {
        let mut alice = peer_links().await;
        assert_eq!(alice.signal(BOB, br#"{"type":"offer","sdp":"v=0\r\n"}"#), Signalled::Taken);
        assert_eq!(alice.signal(BOB, b"garbage"), Signalled::Taken);
        assert!(!alice.send_reliable(BOB, b"x"));
        assert!(!alice.send_datagram(BOB, b"x"));
        alice.close(BOB);
        assert!(tokio::time::timeout(Duration::from_millis(50), alice.next_event()).await.is_err());
    }

    #[tokio::test]
    async fn garbage_signalled_to_a_link_closes_it_and_the_close_is_reported() {
        let mut alice = peer_links().await;
        alice.open(BOB, false);
        assert_eq!(alice.signal(BOB, b"garbage"), Signalled::Taken);
        let event = tokio::time::timeout(PATIENCE, alice.next_event()).await.unwrap();
        assert_eq!(event, LinkEvent::Closed { peer: BOB });
    }
}
