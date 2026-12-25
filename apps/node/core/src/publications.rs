//! How often a host may change what its block looks like from outside: the rule is in `exteriors.rs` of [`mv_proto`].
//!
//! What everybody near a block fetches comes out of what the node may send for all blocks, so one host could use that up
//! by changing its own all the time. Changes are counted by identity and outlive the session: neither signing in again nor
//! giving the block up and claiming it anew gets round the limit. A host that comes back with what it had, or moves its
//! block, pays nothing.
//!
//! What comes too soon is not refused, since the host would not know. It waits, so whoever saves often ends with their
//! last save shown, a little late. What waits counts for the room of the drawings ([`ExteriorConfig::room`]).
//!
//! [`ExteriorConfig::room`]: super::ExteriorConfig

use std::collections::{BTreeMap, BTreeSet};

use mv_identity::IdentityId;
use mv_proto::{EXTERIOR_CHANGE_EVERY_MS, EXTERIOR_CHANGES};

use super::avatars::Allowance;

/// The most identities whose changes are remembered. With more, those who would be forgotten first go early.
const REMEMBERED: usize = 65_536;

/// A block's preview and its drawing, as [`ClientToNode::PublishExterior`](mv_proto::ClientToNode::PublishExterior) has
/// them.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Publication {
    pub(super) parts: Vec<u8>,
    pub(super) bytes: Vec<u8>,
}

impl Publication {
    fn name(&self) -> [u8; 32] {
        let mut hasher = blake3::Hasher::new();
        hasher.update(&(self.parts.len() as u64).to_le_bytes()).update(&self.parts).update(&self.bytes);
        *hasher.finalize().as_bytes()
    }
}

#[derive(Default)]
struct Host {
    changes: Allowance<EXTERIOR_CHANGES, EXTERIOR_CHANGE_EVERY_MS>,
    /// What it published last.
    last: [u8; 32],
    /// What waits, and since when it may be published.
    waiting: Option<(u64, Publication)>,
}

/// The hosts that published something lately.
#[derive(Default)]
pub(super) struct Publications {
    hosts: BTreeMap<IdentityId, Host>,
    /// When each has all its changes back and is forgotten.
    full: BTreeSet<(u64, IdentityId)>,
    /// When what waits may be published.
    due: BTreeSet<(u64, IdentityId)>,
    /// How many bytes the drawings that wait are.
    taken: usize,
}

impl Publications {
    /// What is to be published of this now: all of it, or nothing if it has to wait. A drawing of more than `room` bytes
    /// is left out of what waits, as it is of what is held.
    pub(super) fn offer(
        &mut self,
        owner: IdentityId,
        mut new: Publication,
        room: usize,
        now: u64,
    ) -> Option<Publication> {
        self.forget(now);
        // It takes the place of what waited.
        self.withdraw(owner);
        let name = new.name();
        let host = self.hosts.entry(owner).or_default();
        if host.last == name {
            return Some(new);
        }
        if host.changes.left(now) {
            self.change(owner, name, now);
            return Some(new);
        }
        if self.taken + new.bytes.len() > room {
            new.bytes = Vec::new();
        }
        let due_ms = host.changes.next_ms();
        self.taken += new.bytes.len();
        host.waiting = Some((due_ms, new));
        self.due.insert((due_ms, owner));
        None
    }

    /// The next one whose time has come.
    pub(super) fn next(&mut self, now: u64) -> Option<(IdentityId, Publication)> {
        let &(_, owner) = self.due.first().filter(|(due_ms, _)| *due_ms <= now)?;
        let new = self.withdraw(owner)?;
        self.change(owner, new.name(), now);
        Some((owner, new))
    }

    /// Nothing of this identity waits any more: its block has gone or stands elsewhere.
    pub(super) fn withdraw(&mut self, owner: IdentityId) -> Option<Publication> {
        let (due_ms, publication) = self.hosts.get_mut(&owner)?.waiting.take()?;
        self.due.remove(&(due_ms, owner));
        self.taken -= publication.bytes.len();
        Some(publication)
    }

    pub(super) fn due_ms(&self) -> Option<u64> {
        self.due.first().map(|(due_ms, _)| *due_ms)
    }

    /// How many bytes the drawings that wait are.
    pub(super) fn taken(&self) -> usize {
        self.taken
    }

    fn change(&mut self, owner: IdentityId, name: [u8; 32], now: u64) {
        let host = self.hosts.entry(owner).or_default();
        self.full.remove(&(host.changes.full_ms, owner));
        host.changes.take(now);
        host.last = name;
        self.full.insert((host.changes.full_ms, owner));
    }

    fn forget(&mut self, now: u64) {
        while let Some(&(full_ms, owner)) = self.full.first()
            && (full_ms <= now || self.full.len() > REMEMBERED)
        {
            self.withdraw(owner);
            self.full.pop_first();
            self.hosts.remove(&owner);
        }
    }
}
