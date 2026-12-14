//! A headless client, alone or as a swarm.
//!
//! A bot is the real thing with the screen left off: the client state machine of
//! `mv-client-core`, WebSocket connections to nodes (`mv-ws`), WebRTC links to peers (`mv-rtc`)
//! and a made-up avatar that stands or walks. All protocol behaviour is in the state machine; this
//! crate only carries bytes to and from it, tells it the time and moves the avatar.
//!
//! * [`Bot::spawn`] starts one bot on a task of its own and returns a [`BotHandle`] to watch it,
//!   move it and stop it.
//! * [`Swarm::spawn`] starts many in one process and adds their counters up.
//! * [`bot_identity`] says which identity and device key a bot has: both follow from a seed and
//!   the bot's index, so runs can be repeated.
//!
//! # What one bot does
//!
//! One task per bot runs one loop: take the next thing that happened (a frame from a node, an
//! event on a link, a step of the avatar, a timer), hand it to the client with the current time,
//! then do everything the client asks for, in the order it asks.
//!
//! * **Nodes.** One connection per configured node. A connection that ends, or that the client
//!   asks to drop, is opened again after a wait that starts at half a second, doubles with every
//!   failure up to ten seconds and starts over at a sign-in. The one exception is a node that says
//!   another connection of the same device replaced this one: the bot leaves that node alone,
//!   because taking the session back would start a tug of war between two copies of one bot.
//!   The nodes a bot is given are taken to be the world's whole list. That list decides which node
//!   the bot claims a bubble at and whose word about a bubble it takes, so a bot must be given
//!   every node of its world (see [`BotConfig::nodes`]).
//! * **Links.** One UDP socket for all links. `mv-rtc` and `mv-client-core` expect slightly
//!   different things of each other; the private `links` module sits between them and its docs
//!   list every difference.
//! * **Time.** Unix milliseconds from the wall clock at start plus the time elapsed since, so the
//!   client never sees time go backwards.
//! * **Hosting.** A bot given a [`HostPlan`] claims a bubble around where it stands, and if the
//!   plan says so packs it up after a while and places it again where it has walked to.
//! * **Visiting.** The client asks to visit the bubbles the avatar comes near, and leaves them
//!   again, by itself. It also waits by itself before it asks a host again, so a bot can stand
//!   near a bubble it is not visiting. The bot only counts how that goes, and shows which bubbles
//!   it visits, asks for or waits to ask for ([`BotHandle::visits`]) and who visits its own
//!   ([`BotHandle::visitors`]).
//! * **What a handle shows.** The task writes everything a [`BotHandle`] reads at the end of each
//!   pass of its loop, in one go: the counters, the lists and the log are handed over as one value
//!   and written under one hold of the lock, and the task has no other way to write them. So they
//!   always agree with each other, and a test may wait for one and then read another.
//! * **Leaving.** [`BotHandle::stop`] has the client say Bye to every node and close every link,
//!   and waits until that is sent.

mod bot;
mod clock;
mod hosting;
mod links;
mod movement;
mod stats;
mod swarm;

pub use bot::{Bot, BotConfig, BotHandle, NodeAddr, Vanish, bot_identity, parse_hex32};
pub use hosting::{HostPlan, bounds_around};
pub use movement::{HEAD_HEIGHT, Movement, Mover, Rng};
pub use stats::{BotEvent, BotStats, LeftCause, LogEntry, PeerInfo};
pub use swarm::{Summary, Swarm};
