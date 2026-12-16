//! Program messages in the simulator: a host and its visitors that send each other the payloads
//! of a block's program over a network, with a node whose word about a visit reaches the two
//! ends at different times. The rules themselves are tested where they are written
//! (`mv-client-core`); these scenarios are about two clients and a node keeping in step, and
//! about the poses a host gets from a visitor at its block.

use mv_proto::BlockBounds;
use mv_sim::{Action, ClientId, ClientSpec, Movement, NodeLinkConfig, PeerLinkConfig, Report, Sim, SimConfig, What};

fn bounds(min: [i32; 2], size: [u16; 2]) -> BlockBounds {
    BlockBounds { min, size, height: 8 }
}

/// Far from every block in these scenarios, and from everybody else: where a host's avatar
/// stands when it should not be near its own block.
const AWAY: [f32; 3] = [-900.0, 0.0, -900.0];

/// The block every scenario here has: 20 m square, from (200, 200).
fn plot() -> BlockBounds {
    bounds([200, 200], [20, 20])
}

/// A place level with the middle of [`plot`] and `metres` outside its wall at x = 200.
fn outside(metres: f32) -> [f32; 3] {
    [200.0 - metres, 0.0, 210.0]
}

/// A place inside [`plot`]. `nth` tells one from another.
fn inside(nth: u32) -> [f32; 3] {
    [205.0 + nth as f32 * 2.0, 0.0, 210.0]
}

/// Fails with the whole report if the run disagrees with the truth or had any anomaly. A link
/// closed for too many programs is an anomaly.
fn assert_clean(report: &Report) {
    assert_eq!(report.violations(), 0, "the run disagrees with the truth:\n{report}");
    let anomalies = &report.anomalies;
    let bad = anomalies.decode_errors
        + anomalies.oversize_messages
        + anomalies.sends_without_link
        + anomalies.opens_over_open_link
        + anomalies.busy_loops
        + anomalies.announces_too_soon
        + anomalies.announces_too_late
        + anomalies.unusable_signals
        + anomalies.protocol_errors
        + anomalies.sessions_expired
        + anomalies.rejected
        + anomalies.program_floods;
    assert_eq!(bad, 0, "the run had anomalies:\n{report}");
}

/// Hands `from` a payload of `len` bytes for `to` every `every_ms`, over `from_ms..to_ms`.
fn send_steadily(sim: &mut Sim, from: ClientId, to: ClientId, len: u32, every_ms: u64, from_ms: u64, to_ms: u64) {
    let mut at = from_ms;
    while at < to_ms {
        sim.schedule(at, Action::SendProgram { from, to, len });
        at += every_ms;
    }
}

/// When `client` dropped a program from `from`, in milliseconds since the start.
fn drops(sim: &Sim, client: ClientId, from: ClientId) -> Vec<u64> {
    sim.events()
        .iter()
        .filter(|event| event.client == client && event.what == What::ProgramDropped(from))
        .map(|event| event.at_ms)
        .collect()
}

/// When `client` logged `what`, the first time at or after `from_ms`.
fn when(sim: &Sim, client: ClientId, what: What, from_ms: u64) -> u64 {
    let found =
        sim.events().iter().find(|event| event.client == client && event.what == what && event.at_ms >= from_ms);
    found.unwrap_or_else(|| panic!("client {client:?} never logged {what:?} from {from_ms}")).at_ms
}

#[test]
fn a_host_and_its_visitors_send_each_other_programs_in_order_and_nobody_else_is_sent_one() {
    let mut sim = Sim::new(SimConfig { seed: 61, ..SimConfig::default() });
    sim.add_node();
    // The host's avatar is far from its block: only the visits link it to the two guests.
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot()));
    let guests = [sim.add_client(ClientSpec::at(inside(0))), sim.add_client(ClientSpec::at(inside(1)))];
    // Thirty metres from the box: near enough to be linked to the guests, too far to visit.
    let passer_by = sim.add_client(ClientSpec::at(outside(30.0)));
    sim.run_until(5_000);
    for guest in guests {
        assert!(sim.client(guest).is_joined_to(host) && sim.client(host).is_joined_to(guest));
        assert!(sim.client(guest).is_joined_to(passer_by));
    }
    assert!(sim.client(guests[0]).is_joined_to(guests[1]));
    assert!(!sim.client(host).is_joined_to(passer_by));

    // Ten seconds in which everybody is handed payloads for everybody, of every size up to the
    // largest, slower than the rates so that all of them are carried.
    for (nth, guest) in guests.into_iter().enumerate() {
        send_steadily(&mut sim, host, guest, 40 + 300 * nth as u32, 100, 5_000, 15_000);
        send_steadily(&mut sim, guest, host, 9, 50, 5_000, 15_000);
        send_steadily(&mut sim, guest, passer_by, 100, 500, 5_000, 15_000);
        send_steadily(&mut sim, passer_by, guest, 100, 500, 5_000, 15_000);
    }
    send_steadily(&mut sim, host, guests[0], 16 * 1024, 2_500, 5_010, 15_000);
    send_steadily(&mut sim, guests[0], guests[1], 100, 500, 5_000, 15_000);
    send_steadily(&mut sim, host, passer_by, 100, 500, 5_000, 15_000);
    send_steadily(&mut sim, passer_by, host, 100, 500, 5_000, 15_000);
    sim.run_until(17_000);

    // Between the host and each guest, both ways, each payload was taken, sent and passed up.
    for (nth, guest) in guests.into_iter().enumerate() {
        let to_guest = 100 + if nth == 0 { 4 } else { 0 };
        assert_eq!(sim.client(host).pair(guest).programs_sent, to_guest);
        assert_eq!(sim.client(guest).pair(host).programs, to_guest);
        assert_eq!(sim.client(guest).pair(host).programs_sent, 200);
        assert_eq!(sim.client(host).pair(guest).programs, 200);
        // A guest was taken nothing from for the passer-by or the other guest, though it is
        // linked to both, and was passed nothing from them.
        let counters = sim.client(guest).counters();
        assert_eq!((counters.programs_taken, counters.programs_tx, counters.programs_rx), (200, 200, to_guest));
        assert_eq!(counters.programs_not_linked, if nth == 0 { 40 } else { 20 });
        assert_eq!((counters.programs_full, counters.programs_too_long, counters.programs_dropped), (0, 0, 0));
    }
    let counters = sim.client(host).counters();
    assert_eq!((counters.programs_taken, counters.programs_tx, counters.programs_rx), (204, 204, 400));
    assert_eq!((counters.programs_not_linked, counters.programs_full, counters.programs_dropped), (20, 0, 0));
    let counters = sim.client(passer_by).counters();
    assert_eq!((counters.programs_taken, counters.programs_tx, counters.programs_rx), (0, 0, 0));
    assert_eq!(counters.programs_not_linked, 60);

    // The simulator read the number in every payload passed up and counted what each client
    // sent against the two rates: nothing out of order, to or from a stranger, or too fast.
    let report = sim.report();
    assert_eq!(report.truth.programs_out_of_order + report.truth.programs_over_rate, 0, "{report}");
    assert_eq!(report.truth.programs_from_strangers + report.truth.programs_to_strangers, 0, "{report}");
    assert_clean(&report);
}

#[test]
fn programs_sent_while_only_one_end_knows_of_a_visit_are_dropped_and_no_link_is_closed_for_them() {
    // The node's word takes long and a different time to each client, and the links between
    // peers are fast: what one end sends on the strength of what it has heard arrives before
    // the other end has heard the same. With this seed the node is nearer to the host than to
    // some of the guests and farther from it than from others, which the end of the test checks.
    let config = SimConfig {
        seed: 67,
        node_link: NodeLinkConfig { latency_ms: (30, 600), jitter_ms: 5 },
        peer_link: PeerLinkConfig { latency_ms: (5, 10), jitter_ms: 2, ..PeerLinkConfig::default() },
        ..SimConfig::default()
    };
    let mut sim = Sim::new(config);
    sim.add_node();
    // The host stands in its block, so interest links it to the guests before any visit.
    let mut guests: Vec<ClientId> =
        (0..3).map(|nth| sim.add_client(ClientSpec::at(outside(30.0 + nth as f32)))).collect();
    let host = sim.add_client(ClientSpec::at(inside(0)).hosting(plot()));
    guests.extend((3..6).map(|nth| sim.add_client(ClientSpec::at(outside(30.0 + nth as f32)))));
    sim.run_until(6_000);
    for guest in &guests {
        assert!(sim.client(*guest).is_joined_to(host) && sim.client(host).is_joined_to(*guest));
        assert_eq!(sim.client(*guest).visits(), []);
    }

    // Both ends of every pair are handed a payload every 40 ms from here to the end, which the
    // rates carry. Their clients take one only while they hold the other to be the other end
    // of a visit.
    for guest in &guests {
        send_steadily(&mut sim, host, *guest, 12, 40, 6_000, 30_000);
        send_steadily(&mut sim, *guest, host, 12, 40, 6_005, 30_000);
    }
    // The guests walk in at 8 s, out at 14 s and in again at 20 s, and at 25 s the host gives
    // its block up under them.
    for (nth, guest) in guests.iter().enumerate() {
        sim.schedule(8_000, Action::Teleport(*guest, inside(1 + nth as u32)));
        sim.schedule(14_000, Action::Teleport(*guest, outside(30.0 + nth as f32)));
        sim.schedule(20_000, Action::Teleport(*guest, inside(1 + nth as u32)));
    }
    sim.schedule(25_000, Action::Release(host));
    sim.run_until(32_000);

    let (mut guest_first, mut host_first) = (0, 0);
    for guest in &guests {
        // When each end heard of each change.
        let started = when(&sim, *guest, What::VisitStarted(host), 8_000);
        let joined = when(&sim, host, What::VisitorJoined(*guest), 8_000);
        let left = when(&sim, host, What::VisitorLeft(*guest), 14_000);
        let ended = when(&sim, *guest, What::VisitOver(host), 25_000);
        let (at_host, at_guest) = (drops(&sim, host, *guest), drops(&sim, *guest, host));
        let within = |times: &[u64], from: u64, to: u64| times.iter().filter(|at| (from..to).contains(at)).count();

        // The start. Whichever end heard first sent programs the other dropped until it had
        // heard too, give or take the few milliseconds a message is on its way.
        if started + 100 < joined {
            guest_first += 1;
            assert!(within(&at_host, started, joined + 20) >= 2, "{guest:?}: {started} {joined} {at_host:?}");
        }
        if joined + 100 < started {
            host_first += 1;
            assert!(within(&at_guest, joined, started + 20) >= 2, "{guest:?}: {joined} {started} {at_guest:?}");
        }
        // The guest walks away at 14 s and knows it at once. The host goes on sending until
        // the node has told it, and the guest drops what comes.
        assert!(left > 14_060, "the host heard at {left}");
        assert!(within(&at_guest, 14_000, left + 20) >= 2, "{guest:?}: {left} {at_guest:?}");
        // The host gives the block up at 25 s and knows it at once. The guest goes on sending
        // until the node has told it, and the host drops what comes.
        assert!(ended > 25_060, "the guest heard at {ended}");
        assert!(within(&at_host, 25_000, ended + 20) >= 2, "{guest:?}: {ended} {at_host:?}");

        // Nothing was dropped at any other time: while both ends knew of the visit every
        // payload was passed up, and while neither did none was sent.
        let (first, second) = (started.min(joined), when(&sim, *guest, What::VisitStarted(host), 20_000));
        let second_joined = when(&sim, host, What::VisitorJoined(*guest), 20_000);
        let windows = [
            (first, started.max(joined) + 20),
            (14_000, left + 20),
            (second.min(second_joined), second.max(second_joined) + 20),
            (25_000, ended + 20),
        ];
        for at in at_host.iter().chain(&at_guest) {
            assert!(windows.iter().any(|(from, to)| (*from..*to).contains(at)), "{guest:?}: a drop at {at}");
        }
        // The link stood through all of it.
        let pair = sim.client(*guest).pair(host);
        assert_eq!((pair.joins, pair.lefts), (1, 0), "{guest:?}");
        let passed_up = (pair.programs, sim.client(host).pair(*guest).programs);
        assert!(passed_up.0 > 200 && passed_up.1 > 200, "{guest:?}: {passed_up:?}");
    }
    // The run had the race both ways round.
    assert!(guest_first >= 1 && host_first >= 1, "{guest_first} guests heard first, the host {host_first} times");

    // Every payload was taken or refused for want of a visit, and none for want of room.
    let refused: u64 = guests.iter().map(|guest| sim.client(*guest).counters().programs_not_linked).sum();
    assert!(refused > 1_000 && sim.client(host).counters().programs_not_linked > 1_000);
    assert_eq!(sim.client(host).counters().programs_full, 0);

    let report = sim.report();
    assert_eq!(report.anomalies.program_floods, 0, "{report}");
    assert_clean(&report);
}

#[test]
fn a_host_handed_more_than_the_rates_carry_sends_at_the_rates_and_is_never_cut_off() {
    // Links between peers that hold messages back for up to three seconds, so that what was
    // sent evenly arrives in bunches.
    let config = SimConfig {
        seed: 63,
        peer_link: PeerLinkConfig { latency_ms: (20, 60), jitter_ms: 3_000, ..PeerLinkConfig::default() },
        ..SimConfig::default()
    };
    let mut sim = Sim::new(config);
    sim.add_node();
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot()));
    let guest = sim.add_client(ClientSpec::at(inside(0)));
    sim.run_until(20_000);
    assert!(sim.client(guest).is_joined_to(host) && sim.client(host).is_joined_to(guest));

    // Five hundred small payloads in one instant: the client takes what it may have saved up
    // and what its queue holds, and refuses the rest.
    for _ in 0..500 {
        sim.schedule(20_000, Action::SendProgram { from: host, to: guest, len: 24 });
    }
    sim.run_until(20_001);
    let counters = sim.client(host).counters();
    assert_eq!((counters.programs_taken, counters.programs_full, counters.programs_tx), (124, 376, 60));
    // The 64 that wait go out at 30 a second.
    sim.run_until(21_001);
    assert_eq!(sim.client(host).counters().programs_tx, 90);
    sim.run_until(22_200);
    assert_eq!(sim.client(host).counters().programs_tx, 124);

    // A minute of a hundred small payloads a second from the host, and of long ones from the
    // guest as fast as they are taken.
    send_steadily(&mut sim, host, guest, 24, 10, 30_000, 90_000);
    send_steadily(&mut sim, guest, host, 8 * 1024, 100, 30_000, 90_000);
    sim.run_until(100_000);
    let (at_host, at_guest) = (sim.client(host).counters(), sim.client(guest).counters());
    // Thirty messages a second for a minute, and what was saved up and what waited at the end.
    let small = at_host.programs_taken - 124;
    assert!((1_800..=1_800 + 60 + 64).contains(&small), "{small} small payloads taken");
    // Two long ones a second for a minute, and likewise.
    assert!((120..=120 + 4 + 8).contains(&at_guest.programs_taken), "{} long payloads taken", at_guest.programs_taken);
    assert!(at_host.programs_full > 3_000 && at_guest.programs_full > 300);
    // Everything that was taken was sent and passed up at the other end, in order.
    assert_eq!((at_host.programs_tx, at_guest.programs_rx), (at_host.programs_taken, at_host.programs_taken));
    assert_eq!((at_guest.programs_tx, at_host.programs_rx), (at_guest.programs_taken, at_guest.programs_taken));
    assert_eq!(at_host.programs_dropped + at_guest.programs_dropped, 0);

    // Neither client sent faster than a sender may, by the simulator's own count, and neither
    // took the other's bunches for a flood.
    let report = sim.report();
    assert_eq!(report.truth.programs_over_rate + report.truth.programs_out_of_order, 0, "{report}");
    assert_eq!(report.anomalies.program_floods, 0, "{report}");
    assert_eq!((sim.client(host).pair(guest).lefts, sim.client(guest).pair(host).lefts), (0, 0));
    assert_clean(&report);
}

#[test]
fn a_transport_that_sends_past_its_client_is_cut_off_at_what_a_stall_of_ten_seconds_explains() {
    let mut sim = Sim::new(SimConfig { seed: 64, ..SimConfig::default() });
    sim.add_node();
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot()));
    let guest = sim.add_client(ClientSpec::at(inside(0)));
    let other = sim.add_client(ClientSpec::at(inside(1)));
    sim.run_until(20_000);

    // 360 in one instant are what a sender that kept its rates may have had held up on the
    // way: the 60 it had saved up and ten seconds at 30 a second. The host takes them all.
    sim.schedule(20_000, Action::ForgeProgram { from: guest, to: host, count: 360, len: 16 });
    sim.run_until(22_000);
    assert_eq!(sim.client(host).pair(guest).programs, 360);
    assert_eq!(sim.report().anomalies.program_floods, 0);
    assert!(sim.client(host).is_joined_to(guest));

    // Two seconds later 60 more are due to such a sender, and 100 arrive: the host closes the
    // link at the sixty-first and passes up none after it.
    sim.schedule(22_000, Action::ForgeProgram { from: guest, to: host, count: 100, len: 16 });
    sim.run_until(22_500);
    let report = sim.report();
    assert_eq!(report.anomalies.program_floods, 1, "{report}");
    let passed_up = sim.client(host).pair(guest).programs;
    assert!((420..=424).contains(&passed_up), "{passed_up} passed up");
    assert!(!sim.client(host).is_joined_to(guest));
    assert_eq!(sim.client(host).pair(guest).lefts, 1);
    // Nothing else of the host's was touched: the other guest is linked as before.
    assert!(sim.client(host).is_joined_to(other));
    assert_eq!(sim.client(host).pair(other).lefts, 0);

    // The link is tried again like any link that broke the rules, the visit having stood, and
    // a guest that keeps to the rates on the new link is heard again.
    sim.run_until(30_000);
    assert!(sim.client(host).is_joined_to(guest) && sim.client(guest).is_joined_to(host));
    assert_eq!(sim.client(host).pair(guest).joins, 2);
    send_steadily(&mut sim, guest, host, 16, 100, 30_000, 35_000);
    send_steadily(&mut sim, host, guest, 16, 100, 30_000, 35_000);
    sim.run_until(36_000);
    assert_eq!(sim.client(host).pair(guest).programs, passed_up + 50);
    assert_eq!(sim.client(guest).pair(host).programs, 50);

    // A payload longer than any may be closes the link by itself.
    sim.schedule(36_000, Action::ForgeProgram { from: other, to: host, count: 1, len: 16 * 1024 + 1 });
    sim.run_until(36_500);
    assert_eq!(sim.report().anomalies.program_floods, 2);
    assert_eq!(sim.client(host).pair(other).programs, 0);
    assert!(!sim.client(host).is_joined_to(other) && sim.client(host).is_joined_to(guest));

    // The floods are the only thing held against the run.
    let report = sim.report();
    assert_eq!(report.violations(), 0, "{report}");
    assert_eq!(report.anomalies.protocol_errors + report.anomalies.decode_errors, 0, "{report}");
}

#[test]
fn a_flood_that_links_again_in_a_loop_gets_through_what_the_rates_give_for_a_minute_and_one_allowance() {
    // Clients that open a closed link again after 200 ms, so that a peer that is cut off is
    // back several times a second.
    let mut config = SimConfig { seed: 66, ..SimConfig::default() };
    config.client.link_retry_ms = 200;
    let mut sim = Sim::new(config);
    sim.add_node();
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot()));
    let guest = sim.add_client(ClientSpec::at(inside(0)));
    let other = sim.add_client(ClientSpec::at(inside(1)));
    sim.run_until(20_000);
    assert!(sim.client(host).is_joined_to(guest) && sim.client(host).is_joined_to(other));

    // For a minute the guest's transport sends the host 400 programs whenever their link is
    // open: more each time than a receiver takes from a peer it has never heard from.
    let (mut links, mut was_joined) = (0, false);
    while sim.now_ms() < 80_000 {
        let joined = sim.client(guest).is_joined_to(host) && sim.client(host).is_joined_to(guest);
        if joined {
            links += u32::from(!was_joined);
            sim.schedule(sim.now_ms(), Action::ForgeProgram { from: guest, to: host, count: 400, len: 16 });
        }
        was_joined = joined;
        sim.run_for(20);
    }
    sim.run_until(81_000);

    // The host closed the link each time, and each new link gave the guest only what the time
    // since the last had filled. In all it got through what thirty messages a second come to in
    // a minute and the 360 a receiver's buckets hold, and no more. With a count that began
    // afresh on every link it would have been 360 for each link.
    let report = sim.report();
    let floods = report.anomalies.program_floods;
    assert!(links >= 60 && floods >= u64::from(links) - 1, "{links} links, {floods} floods:\n{report}");
    let through = sim.client(host).pair(guest).programs + sim.client(host).counters().programs_dropped;
    assert!((360 + 30 * 50..=360 + 30 * 60).contains(&through), "{through} got through on {links} links");
    assert!(through < 360 * u64::from(links) / 4);

    // Nobody else paid for it: the other guest was linked throughout, and is heard as before.
    assert_eq!(sim.client(host).pair(other).lefts, 0);
    send_steadily(&mut sim, other, host, 16, 100, 81_000, 86_000);
    sim.run_until(87_000);
    assert_eq!(sim.client(host).pair(other).programs, 50);
    // The floods are the only thing held against the run, and what follows from them: a
    // visitor whose link its host keeps closing is a visitor without a link.
    let report = sim.report();
    assert_eq!(report.violations(), report.truth.visits_unlinked, "{report}");
    assert_eq!(report.anomalies.protocol_errors + report.anomalies.decode_errors, 0, "{report}");
}

#[test]
fn a_host_and_a_guest_whose_link_breaks_ten_times_are_never_taken_for_a_flood() {
    // Links that hold messages back for up to 300 ms, and clients that open a closed link again
    // after 100 ms: a link that breaks is joined again well within the two seconds a burst
    // takes to fill.
    let mut config = SimConfig {
        seed: 68,
        peer_link: PeerLinkConfig { latency_ms: (20, 60), jitter_ms: 300, ..PeerLinkConfig::default() },
        ..SimConfig::default()
    };
    config.client.link_retry_ms = 100;
    let mut sim = Sim::new(config);
    sim.add_node();
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot()));
    let guest = sim.add_client(ClientSpec::at(inside(0)));
    sim.run_until(20_000);
    assert!(sim.client(guest).is_joined_to(host) && sim.client(host).is_joined_to(guest));

    // Both are handed far more than the rates carry, from before the first break to after the
    // last: small payloads from the host, long ones from the guest. Each client sends all it
    // may at every moment, on whatever link there is.
    send_steadily(&mut sim, host, guest, 24, 10, 20_000, 50_000);
    send_steadily(&mut sim, guest, host, 8 * 1024, 100, 20_000, 50_000);
    // The link breaks ten times in eleven seconds, each time while it is joined.
    for nth in 0..10 {
        sim.schedule(25_000 + nth * 1_200, Action::BreakLink(host, guest));
    }
    sim.run_until(60_000);

    // The link was lost ten times and is up again: no end ever closed it for too many programs.
    assert!(sim.client(guest).is_joined_to(host) && sim.client(host).is_joined_to(guest));
    for (one, peer) in [(host, guest), (guest, host)] {
        let pair = sim.client(one).pair(peer);
        assert_eq!((pair.joins, pair.lefts), (11, 10), "{one:?}");
    }
    let report = sim.report();
    assert_eq!(report.anomalies.program_floods, 0, "{report}");
    // By the simulator's own count, which is kept over all eleven links, neither sent faster
    // than a sender may: a new link gave neither a burst it had not saved up.
    assert_eq!(report.truth.programs_over_rate + report.truth.programs_out_of_order, 0, "{report}");
    // Thirty seconds at the rates, what each had saved up at the start and what waited at the
    // end: 30 small payloads a second, 60 and 64, and 2 long ones a second, 4 and 8.
    let (at_host, at_guest) = (sim.client(host).counters(), sim.client(guest).counters());
    assert!((30 * 20..=30 * 30 + 60 + 64).contains(&at_host.programs_tx), "{}", at_host.programs_tx);
    assert!((2 * 20..=2 * 30 + 4 + 8).contains(&at_guest.programs_tx), "{}", at_guest.programs_tx);
    // What was sent while a link stood came through, apart from what a break caught on its way.
    assert!(at_guest.programs_rx > at_host.programs_tx * 3 / 4, "{} of {}", at_guest.programs_rx, at_host.programs_tx);
    assert!(at_host.programs_rx > at_guest.programs_tx * 3 / 4, "{} of {}", at_host.programs_rx, at_guest.programs_tx);
    assert_eq!(report.violations(), 0, "{report}");
    assert_eq!(report.anomalies.protocol_errors + report.anomalies.decode_errors, 0, "{report}");
}

/// How many poses `host` was passed from `guest` in the `ms` that follow, running the
/// simulation that long.
fn poses_in(sim: &mut Sim, host: ClientId, guest: ClientId, ms: u64) -> u64 {
    let before = sim.client(host).pair(guest).poses;
    sim.run_for(ms);
    sim.client(host).pair(guest).poses - before
}

#[test]
fn a_host_far_from_its_block_gets_a_visitors_poses_eight_times_a_second_while_it_is_at_the_box() {
    let mut sim = Sim::new(SimConfig { seed: 65, ..SimConfig::default() });
    sim.add_node();
    // The host's avatar is far away, so no node flags it for the guest or the guest for it:
    // by flags and distance alone each gets the other's pose once a second.
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot()));
    let guest = sim.add_client(ClientSpec::at(outside(5.0)).moving(Movement::Fidget));
    sim.run_until(10_000);
    let view = sim.client(guest).peer(host).expect("introduced for the visit");
    assert!(!view.send && !view.receive);

    // Five metres from the box: a visitor, and not at the box.
    let slow = poses_in(&mut sim, host, guest, 10_000);
    assert!((9..=11).contains(&slow), "{slow} poses in ten seconds");
    // Inside the box: eight a second.
    sim.schedule(sim.now_ms(), Action::Teleport(guest, inside(0)));
    sim.run_for(1_000);
    let fast = poses_in(&mut sim, host, guest, 10_000);
    assert!((78..=82).contains(&fast), "{fast} poses in ten seconds");
    // Half a metre outside the wall counts as at the box, and so does two and a half metres
    // for a guest that was at it.
    for metres in [0.5, 2.5] {
        sim.schedule(sim.now_ms(), Action::Teleport(guest, outside(metres)));
        sim.run_for(1_000);
        let fast = poses_in(&mut sim, host, guest, 10_000);
        assert!((78..=82).contains(&fast), "{fast} poses in ten seconds at {metres} m");
    }
    // Beyond three metres it is the slow trickle again, and coming back to two and a half
    // metres does not change that: it takes one metre.
    for metres in [3.5, 2.5] {
        sim.schedule(sim.now_ms(), Action::Teleport(guest, outside(metres)));
        sim.run_for(1_000);
        let slow = poses_in(&mut sim, host, guest, 10_000);
        assert!((9..=11).contains(&slow), "{slow} poses in ten seconds at {metres} m");
    }
    sim.schedule(sim.now_ms(), Action::Teleport(guest, outside(0.9)));
    sim.run_for(1_000);
    let fast = poses_in(&mut sim, host, guest, 10_000);
    assert!((78..=82).contains(&fast), "{fast} poses in ten seconds");

    // Once the guest stands still its place is no news, and one pose a second says so: no less,
    // and at the moment it moves again all eight.
    sim.schedule(sim.now_ms(), Action::SetMovement(guest, Movement::Still));
    sim.run_for(1_000);
    let quiet = poses_in(&mut sim, host, guest, 10_000);
    assert!((9..=11).contains(&quiet), "{quiet} poses in ten seconds while it stands still");
    assert_eq!(sim.client(host).visitors(), [sim.client(guest).key()], "and it is a visitor all the while");
    sim.schedule(sim.now_ms(), Action::SetMovement(guest, Movement::Fidget));
    let fast = poses_in(&mut sim, host, guest, 10_000);
    assert!((78..=82).contains(&fast), "{fast} poses in ten seconds");

    // The host sends the guest no more for it: the rule is the visitor's.
    let back = poses_in(&mut sim, guest, host, 10_000);
    assert!((9..=11).contains(&back), "{back} poses from the host in ten seconds");
    assert_clean(&sim.report());
}

#[test]
fn with_the_rule_switched_off_a_visitor_in_the_box_sends_its_host_the_slow_trickle() {
    let mut config = SimConfig { seed: 65, ..SimConfig::default() };
    config.client.host_pose_m = None;
    let mut sim = Sim::new(config);
    sim.add_node();
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot()));
    let guest = sim.add_client(ClientSpec::at(inside(0)));
    sim.run_until(10_000);
    assert!(sim.client(host).is_joined_to(guest));
    assert_eq!(sim.client(host).visitors(), [sim.client(guest).key()]);
    let slow = poses_in(&mut sim, host, guest, 10_000);
    assert!((9..=11).contains(&slow), "{slow} poses in ten seconds");
    assert_clean(&sim.report());
}
