//! A headless client, alone or as a swarm.
//!
//! A bot is the real thing with the screen left off: the client state machine of
//! `mv-client-core` and the content state machine of `mv-content`, WebSocket connections to nodes
//! (`mv-ws`), WebRTC links to peers (`mv-rtc`) and a made-up avatar that stands or walks. All
//! protocol behaviour is in the two state machines; this crate only carries bytes to and from
//! them and between them, tells them the time, moves the avatar, and reads a hosting bot's block
//! folder.
//!
//! * [`Bot::spawn`] starts one bot on a task of its own and returns a [`BotHandle`] to watch it,
//!   move it and stop it.
//! * [`Swarm::spawn`] starts many in one process and adds their counters up.
//! * [`bot_identity`] says which identity and device key a bot has: both follow from a seed and
//!   the bot's index, so runs can be repeated. [`bot_seeds`] gives the two secrets they are made
//!   from, which the command `mv-bot key` prints as a host's key file: a host that is given that
//!   file is the bot of that seed to everybody else.
//! * [`folder`] says what a block folder is, and reads one into the manifest and blobs a host
//!   serves, or into a list of what is wrong with it.
//! * [`validate`] builds and places every entity of a folder as a visitor would, with no
//!   browser, and is the command `mv-bot validate`.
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
//!   the bot claims a block at and whose word about a block it takes, so a bot must be given
//!   every node of its world (see [`BotConfig::nodes`]).
//! * **Links.** One UDP socket for all links. `mv-rtc` and `mv-client-core` expect slightly
//!   different things of each other; the private `links` module sits between them and its docs
//!   list every difference.
//! * **Time.** Unix milliseconds from the wall clock at start plus the time elapsed since, so the
//!   client never sees time go backwards.
//! * **Hosting.** A bot given a [`HostPlan`] claims a block around where it stands, and if the
//!   plan says so packs it up after a while and places it again where it has walked to.
//! * **Visiting.** The client asks to visit the blocks the avatar comes near, and leaves them
//!   again, by itself. It also waits by itself before it asks a host again, so a bot can stand
//!   near a block it is not visiting. The bot only counts how that goes, and shows which blocks
//!   it visits, asks for or waits to ask for ([`BotHandle::visits`]) and who visits its own
//!   ([`BotHandle::visitors`]).
//! * **Content.** What is in blocks is the business of `mv-content`, a second state machine that
//!   the bot runs beside the client: it is told of the client's events, and what it asks for is
//!   carried out (a `Scene` goes through the client, the messages of a link's `blob` channel go
//!   to and from `mv-rtc`, and a peer that breaks the rules of that channel has its link closed
//!   through the client). The bot tells it how much a link's `blob` channel has queued after it
//!   writes to the link and when `mv-rtc` says the queue has run low, which is all the pacing
//!   there is. As a visitor the bot fetches the scene of every block it visits and keeps it in
//!   memory; nothing is drawn. [`BotHandle::scenes`] shows how far each has got.
//! * **A block folder.** A hosting bot given one ([`BotConfig::block_dir`]) serves what the
//!   folder declares: a scene file and the files it names, as the [`folder`] module describes.
//!   It looks at the folder once a second and reads it again when one of those files has
//!   changed. Looking and reading wait for the file system, so they run on a thread for blocking
//!   work and the bot's own task goes on meanwhile; one look runs at a time. A folder that loads
//!   is then checked as `mv-bot validate` checks it ([`validate`]): every entity is built and
//!   placed as a visitor would. A folder that passes becomes the block's scene and every visitor
//!   is pointed at it. One that does not load or does not pass leaves the last good scene in
//!   force, and what is wrong with it is written to standard error, once for each state of the
//!   folder, and shown by [`BotHandle::folder_errors`].
//! * **A scene in memory.** A bot can also be handed its scene as a [`MemoryScene`], a manifest
//!   and the bytes of its blobs: at its start ([`BotConfig::scene`]) and while it runs
//!   ([`BotHandle::set_scene`]). Nothing is read from disk and nothing is built or checked: the
//!   scene is in force as it is given, if the content machine takes it.
//! * **What a handle shows.** The task writes everything a [`BotHandle`] reads at the end of each
//!   pass of its loop, in one go: the counters, the lists and the log are handed over as one value
//!   and written under one hold of the lock, and the task has no other way to write them. So they
//!   always agree with each other, and a test may wait for one and then read another.
//! * **Leaving.** [`BotHandle::stop`] has the client say Bye to every node and close every link,
//!   and waits until that is sent.

mod bot;
mod clock;
pub mod folder;
mod hosting;
mod links;
mod movement;
mod stats;
mod swarm;
pub mod validate;
mod watch;

pub use bot::{Bot, BotConfig, BotHandle, MemoryScene, NodeAddr, Vanish, bot_identity, bot_seeds, parse_hex32};
pub use hosting::{HostPlan, bounds_around};
pub use movement::{HEAD_HEIGHT, Movement, Mover, Rng};
pub use stats::{BotEvent, BotStats, LeftCause, LogEntry, PeerInfo};
pub use swarm::{Summary, Swarm};
