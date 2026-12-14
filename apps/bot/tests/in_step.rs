//! Whether what a bot's handle shows is in step with itself, checked by reading it without pause while much
//! happens to the bot.
//!
//! This has a file, and so a test program, of its own because the reading keeps a processor busy: beside the
//! other end-to-end tests it would slow them just where they measure time.
//!
//! What this can and cannot find. A bot that showed one change in two parts, the counters and lists under
//! one hold of its lock and the log under the next, is caught only by a reader that gets in between the
//! two, which is luck: tried on such a bot, this test failed in about two runs of three. That fault is
//! ruled out by how the bot is built, not here: its task hands a whole pass of its loop over as one value,
//! and the crate's own tests check that all of the value is taken. What this test finds every time is a
//! fault that lasts: a list that is not brought up to date when the log says it changed, or a log that
//! lacks what a list shows, also when the same bubble, visit or visitor comes a second time.

mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use common::*;
use mv_bot::{BotEvent, BotHandle, LogEntry};
use mv_client_core::VisitStatus;

/// How often `bot` counted each kind of thing that is both counted and logged, by its counters.
fn counted(bot: &BotHandle) -> [u64; 8] {
    let stats = bot.stats();
    [
        stats.node_sign_ins,
        stats.node_losses,
        stats.joined,
        stats.left,
        stats.claims_granted,
        stats.claims_refused,
        stats.visits_started,
        stats.visits_refused,
    ]
}

/// The same, by a log of it.
fn logged(log: &[LogEntry]) -> [u64; 8] {
    let mut counts = [0; 8];
    for entry in log {
        let kind = match entry.event {
            BotEvent::NodeReady { .. } => 0,
            BotEvent::NodeLost { .. } => 1,
            BotEvent::PeerJoined { .. } => 2,
            BotEvent::PeerLeft { .. } => 3,
            BotEvent::BubbleLive { .. } => 4,
            BotEvent::BubbleRefused { .. } => 5,
            BotEvent::VisitStarted { .. } => 6,
            BotEvent::VisitRefused { .. } => 7,
            _ => continue,
        };
        counts[kind] += 1;
    }
    counts
}

/// One of the lists of a handle that show things whose beginning the log tells of.
#[derive(Clone, Copy, Debug)]
enum List {
    /// [`BotHandle::hosting`]: the bot's own bubble while it is live.
    Hosting,
    /// [`BotHandle::visits`]: the bubbles the bot is a visitor of.
    Visits,
    /// [`BotHandle::visitors`]: the visitors of the bot's own bubble.
    Visitors,
}

impl List {
    /// What the list shows of `bot` now, each thing named by the log entry that tells of its beginning.
    fn shown(self, bot: &BotHandle) -> Vec<BotEvent> {
        match self {
            List::Hosting => bot.hosting().map(|bounds| BotEvent::BubbleLive { bounds }).into_iter().collect(),
            List::Visits => {
                let visits = bot.visits();
                let visiting = visits.iter().filter(|visit| visit.status == VisitStatus::Visiting);
                visiting.map(|visit| BotEvent::VisitStarted { host: visit.host }).collect()
            }
            List::Visitors => bot.visitors().iter().map(|&peer| BotEvent::VisitorJoined { peer }).collect(),
        }
    }

    /// Whether `event` tells of the beginning of something this list shows.
    fn begins_with(self, event: BotEvent) -> bool {
        match self {
            List::Hosting => matches!(event, BotEvent::BubbleLive { .. }),
            List::Visits => matches!(event, BotEvent::VisitStarted { .. }),
            List::Visitors => matches!(event, BotEvent::VisitorJoined { .. }),
        }
    }
}

/// The log entry that tells of the end of what `begun` tells the beginning of. `None` for a bot's own
/// bubble: a bot that packs its bubble up logs nothing.
fn end_of(begun: BotEvent) -> Option<BotEvent> {
    match begun {
        BotEvent::VisitStarted { host } => Some(BotEvent::VisitOver { host }),
        BotEvent::VisitorJoined { peer } => Some(BotEvent::VisitorLeft { peer }),
        _ => None,
    }
}

/// How many entries of `log` are `event`.
fn told(log: &[LogEntry], event: BotEvent) -> usize {
    log.iter().filter(|entry| entry.event == event).count()
}

/// What a reader keeps of one bot from one look to the next: for each thing a list can show, named as
/// [`List::shown`] names it, how often the log had told of its beginning when its list last did not show
/// it.
type Absences = Vec<(BotEvent, usize)>;

/// Reads what `bot`'s handle shows two things at a time, one after the other, and panics unless the second
/// already tells of everything the first did. The bot may do anything in between, so the second may tell
/// of more.
///
/// The log is read before and after each other thing, so that each is checked against the log both ways
/// round. The log is taken to grow only: it keeps its newest few thousand entries, and this test ends long
/// before it holds that many.
fn look_for_disagreement(bot: &BotHandle, absences: &mut Absences) {
    // Everything is read before anything is checked, so that no time is lost between two reads: a bot that
    // showed one change in two parts would only be caught by a reader that gets in between them.
    let (before, counters, after) = (bot.log(), counted(bot), bot.log());
    let lists = [List::Hosting, List::Visits, List::Visitors].map(|list| (list, list.shown(bot), bot.log()));

    let (first, second) = (logged(&before), counters);
    assert!((0..8).all(|kind| second[kind] >= first[kind]), "the log says {first:?}, then the counters {second:?}");
    let (first, second) = (counters, logged(&after));
    assert!((0..8).all(|kind| second[kind] >= first[kind]), "the counters say {first:?}, then the log {second:?}");

    let mut before = after;
    for (list, shown, after) in lists {
        // The list, then the log. Whatever the list shows has begun since the list last did not show it, so
        // the log read after the list tells of one beginning more than the log read before that earlier
        // look did. This can fail each time a bubble is placed, a visit starts or a visitor joins, not only
        // the first time.
        for &begun in &shown {
            let absent_at = absences.iter().find(|(thing, _)| *thing == begun).map_or(0, |(_, told)| *told);
            assert!(told(&after, begun) > absent_at, "{list:?} shows what the log lacks the beginning of: {begun:?}");
        }

        // The log, then the list. What the log says began and did not end, and still says so after the
        // list was read, the list shows.
        let news = &after[before.len()..];
        let begun_before = before.iter().map(|entry| entry.event).filter(|&event| list.begins_with(event));
        for begun in begun_before.filter(|begun| !shown.contains(begun)) {
            if let Some(over) = end_of(begun) {
                let last = before.iter().rev().map(|entry| entry.event).find(|&event| event == begun || event == over);
                let news_of_it = news.iter().any(|entry| entry.event == begun || entry.event == over);
                assert!(last != Some(begun) || news_of_it, "the log tells of what {list:?} does not show: {begun:?}");
            }
            // The list did not show it when the log told of its beginning this often, or oftener.
            let told = told(&before, begun);
            match absences.iter_mut().find(|(thing, _)| *thing == begun) {
                Some(absence) => absence.1 = told,
                None => absences.push((begun, told)),
            }
        }
        before = after;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn whatever_a_handle_shows_first_what_it_shows_next_already_tells_of() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    // Two bots to which much happens: a bubble packed up and placed again about once a second, and a guest
    // that is let in, turned out and refused each time.
    let (host, guest) = a_host_that_keeps_packing_up_and_a_hasty_guest(&nodes, 317, Duration::from_millis(400)).await;
    let (host, guest) = (Arc::new(host), Arc::new(guest));

    // The end-to-end tests wait for one thing a handle shows and then read another. That is only sound if a
    // bot shows a list, its counters and its log entry together. So somebody reads them here as fast as a
    // thread can, all the while, and no pair may ever be found out of step.
    let done = Arc::new(AtomicBool::new(false));
    let watcher = {
        let (host, guest, done) = (host.clone(), guest.clone(), done.clone());
        tokio::task::spawn_blocking(move || {
            let mut looks = 0u64;
            let (mut of_host, mut of_guest) = (Absences::new(), Absences::new());
            while !done.load(Ordering::Relaxed) {
                look_for_disagreement(&host, &mut of_host);
                look_for_disagreement(&guest, &mut of_guest);
                looks += 1;
            }
            looks
        })
    };
    let both = [&*host, &*guest];
    until("the guest has visited five times", || guest.stats().visits_started >= 5, || describe(&both)).await;
    done.store(true, Ordering::Relaxed);
    let looks = watcher.await.expect("what a handle showed was out of step with itself");
    println!("in step: {looks} looks at two bots, the guest's log {} entries long", guest.log().len());
    assert!(looks > 100, "the two were hardly looked at: {looks} times");
}
