//! Who holds which bubble.

use std::collections::{BTreeMap, BTreeSet};

use mv_identity::IdentityId;
use mv_proto::{Bubble, BubbleBounds, Cell, PeerKey};

/// Every claim the node holds, found by host, by cell and by the identity that owns it.
///
/// This only keeps the books. The rules of [`mv_proto::ClientToNode::Claim`] are applied by the
/// node, which asks the questions here in the order the protocol gives.
#[derive(Default)]
pub(crate) struct Claims {
    /// Every claim, by the peer that holds it. Each holds one at most.
    by_host: BTreeMap<PeerKey, Bubble>,
    /// The hosts with a claim in each cell that has any. A claim is wholly inside one cell (see
    /// [`BubbleBounds`]), so a cell's entry is all there is to check a new claim in it against.
    by_cell: BTreeMap<Cell, BTreeSet<PeerKey>>,
    /// The host holding each identity's claim.
    by_owner: BTreeMap<IdentityId, PeerKey>,
}

impl Claims {
    /// How many claims are held.
    pub(crate) fn len(&self) -> usize {
        self.by_host.len()
    }

    /// The claim `host` holds.
    pub(crate) fn get(&self, host: &PeerKey) -> Option<&Bubble> {
        self.by_host.get(host)
    }

    /// The peer that holds `owner`'s claim.
    pub(crate) fn host_for(&self, owner: &IdentityId) -> Option<PeerKey> {
        self.by_owner.get(owner).copied()
    }

    /// Whether `bounds` are clear of every claim held by a peer other than `host`. `bounds` must
    /// have passed [`BubbleBounds::check`].
    pub(crate) fn is_clear(&self, host: &PeerKey, bounds: &BubbleBounds) -> bool {
        self.in_cell(bounds.cell()).all(|other| other.host == *host || bounds.clear_of(&other.bounds))
    }

    /// The claims in `cell`, by host.
    pub(crate) fn in_cell(&self, cell: Cell) -> impl Iterator<Item = &Bubble> {
        self.by_cell.get(&cell).into_iter().flatten().map(|host| &self.by_host[host])
    }

    /// Records a claim, in place of the one its host held if it held one, and returns that one.
    pub(crate) fn insert(&mut self, bubble: Bubble) -> Option<Bubble> {
        let previous = self.remove(&bubble.host);
        self.by_cell.entry(bubble.bounds.cell()).or_default().insert(bubble.host);
        self.by_owner.insert(bubble.owner, bubble.host);
        self.by_host.insert(bubble.host, bubble);
        previous
    }

    /// Drops the claim `host` holds, and returns it.
    pub(crate) fn remove(&mut self, host: &PeerKey) -> Option<Bubble> {
        let bubble = self.by_host.remove(host)?;
        let cell = bubble.bounds.cell();
        if let Some(hosts) = self.by_cell.get_mut(&cell) {
            hosts.remove(host);
            if hosts.is_empty() {
                self.by_cell.remove(&cell);
            }
        }
        self.by_owner.remove(&bubble.owner);
        Some(bubble)
    }
}
