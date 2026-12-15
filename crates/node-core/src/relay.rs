//! Bounded relay scheduling. Charge both endpoints and the node before enqueue.
//! A byte charge includes a conservative allowance for the wire envelope and queue
//! metadata, so tiny frames cannot escape the memory or work limits.

use super::{ConnId, Node, NodeOutput, NodeToClient, PeerKey};
use mv_proto::{RelayClass, RelayFrame};
use std::collections::{BTreeMap, VecDeque};

/// Byte budgets with one second of burst. A peer's share covers both directions.
/// Blob bytes count against both the general and download budgets.
#[derive(Clone, Copy, Debug)]
pub struct RelayLimits {
    /// Per peer per second.
    pub peer: u32,
    /// Per node per second.
    pub total: u32,
    /// Download subset per peer per second.
    pub peer_blob: u32,
    /// Download subset per node per second.
    pub total_blob: u32,
}

impl Default for RelayLimits {
    fn default() -> Self {
        Self { peer: 512 * 1024, total: 16 * 1024 * 1024, peer_blob: 256 * 1024, total_blob: 8 * 1024 * 1024 }
    }
}

// Debt in thousandths of a byte. Replenish lazily and only commit on success.
#[derive(Default, Clone, Copy)]
struct Bucket {
    at: u64,
    debt: u64,
}

impl Bucket {
    fn charged(self, now: u64, limit: u32, cost: u64) -> Option<Self> {
        let rate = u64::from(limit);
        let remaining = self.debt.saturating_sub(now.saturating_sub(self.at).saturating_mul(rate));
        let debt = remaining + cost * 1000;
        (debt <= rate * 1000).then_some(Self { at: now, debt })
    }
}

#[derive(Default, Clone, Copy)]
pub(super) struct Quota {
    bytes: Bucket,
    blobs: Bucket,
    signals: Bucket,
    queued: u64,
}

impl Quota {
    fn reserve(mut self, now: u64, limit: u32, blob_limit: u32, cost: u64, blob: bool) -> Option<Self> {
        self.queued += cost;
        if self.queued > u64::from(limit) {
            return None;
        }
        self.bytes = self.bytes.charged(now, limit, cost)?;
        if blob {
            self.blobs = self.blobs.charged(now, blob_limit, cost)?;
        }
        Some(self)
    }
}

struct Pending {
    from: PeerKey,
    frame: RelayFrame,
}
impl Pending {
    fn cost(&self) -> u64 {
        self.frame.ciphertext.len() as u64 + 128
    }
}

#[derive(Default)]
struct Queue {
    control: VecDeque<Pending>,
    poses: VecDeque<Pending>,
    blobs: VecDeque<Pending>,
}

impl Queue {
    fn pop(&mut self) -> Option<Pending> {
        self.control.pop_front().or_else(|| self.poses.pop_front()).or_else(|| self.blobs.pop_front())
    }
    fn empty(&self) -> bool {
        self.control.is_empty() && self.poses.is_empty() && self.blobs.is_empty()
    }
}

#[derive(Default)]
pub(super) struct Relay {
    total: Quota,
    queues: BTreeMap<PeerKey, Queue>,
    ready: VecDeque<PeerKey>,
    pub(super) retry: Option<u64>,
}

impl Node {
    fn introduced(&self, from: PeerKey, to: PeerKey) -> bool {
        self.sessions.get(&from).is_some_and(|s| s.introduced.contains_key(&to))
            && self.sessions.get(&to).is_some_and(|s| s.introduced.contains_key(&from))
    }

    // Signed setup messages are small and go with coordination. Bound the work
    // even for an introduced device that never completes a handshake.
    pub(super) fn admit_handshake(&mut self, from: PeerKey, to: PeerKey) -> bool {
        let Some(a) = self.sessions[&from].quota.signals.charged(self.now_ms, 256, 1) else { return false };
        let Some(b) = self.sessions[&to].quota.signals.charged(self.now_ms, 256, 1) else { return false };
        let Some(total) = self.relay.total.signals.charged(self.now_ms, 16384, 1) else { return false };
        self.sessions.get_mut(&from).unwrap().quota.signals = a;
        self.sessions.get_mut(&to).unwrap().quota.signals = b;
        self.relay.total.signals = total;
        true
    }

    fn reserve(&mut self, from: PeerKey, to: PeerKey, cost: u64, blob: bool) -> Option<()> {
        let limits = self.config.relay;
        let charge = |peer| self.sessions[&peer].quota.reserve(self.now_ms, limits.peer, limits.peer_blob, cost, blob);
        let a = charge(from)?;
        let b = charge(to)?;
        self.relay.total = self.relay.total.reserve(self.now_ms, limits.total, limits.total_blob, cost, blob)?;
        self.sessions.get_mut(&from).unwrap().quota = a;
        self.sessions.get_mut(&to).unwrap().quota = b;
        Some(())
    }

    fn release_bytes(&mut self, from: PeerKey, to: PeerKey, cost: u64) {
        self.relay.total.queued -= cost;
        for peer in [from, to] {
            if let Some(session) = self.sessions.get_mut(&peer) {
                session.quota.queued -= cost;
            }
        }
    }

    pub(super) fn enqueue_relay(&mut self, from: PeerKey, to: PeerKey, frame: RelayFrame) {
        if !self.introduced(from, to) {
            return;
        }
        if !frame.valid() {
            self.protocol_violation(self.sessions[&from].conn, self.now_ms);
            return;
        }
        let class = frame.class;
        let pending = Pending { from, frame };
        // Drop a superseded update before charging its replacement. Even discarded movement counts against the rate.
        if class == RelayClass::Pose
            && let Some(q) = self.relay.queues.get_mut(&to)
            && let Some(i) = q.poses.iter().position(|p| p.from == from)
        {
            let old = q.poses.remove(i).unwrap();
            self.release_bytes(from, to, old.cost());
        }
        if self.reserve(from, to, pending.cost(), class == RelayClass::Blob).is_none() {
            if self.relay.queues.get(&to).is_some_and(Queue::empty) {
                self.relay.queues.remove(&to);
                self.relay.ready.retain(|p| *p != to);
            }
            if class != RelayClass::Pose {
                self.send(self.sessions[&from].conn, NodeToClient::RelayBusy { peer: to });
            }
            return;
        }
        let q = self.relay.queues.entry(to).or_insert_with(|| {
            self.relay.ready.push_back(to);
            Queue::default()
        });
        match class {
            RelayClass::Control => q.control.push_back(pending),
            RelayClass::Pose => q.poses.push_back(pending),
            RelayClass::Blob => q.blobs.push_back(pending),
        }
    }

    /// Coordination always goes first. The driver may withhold a recipient until
    /// its WebSocket writer is available. Other recipients continue round-robin.
    pub fn poll_output_when(&mut self, mut writable: impl FnMut(ConnId) -> bool) -> Option<NodeOutput> {
        if let Some(output) = self.outputs.pop_front() {
            return Some(output);
        }
        if self.relay.retry.is_some_and(|t| t > self.now_ms) {
            return None;
        }
        self.relay.retry = None;
        for _ in 0..self.relay.ready.len() {
            let to = self.relay.ready.pop_front()?;
            let conn = self.sessions[&to].conn;
            if !writable(conn) {
                self.relay.ready.push_back(to);
                continue;
            }
            let q = self.relay.queues.get_mut(&to).unwrap();
            let pending = q.pop();
            if q.empty() {
                self.relay.queues.remove(&to);
            } else {
                self.relay.ready.push_back(to);
            }
            if let Some(pending) = pending {
                let from = pending.from;
                self.release_bytes(from, to, pending.cost());
                if self.introduced(from, to) {
                    return Some(NodeOutput::Send {
                        conn,
                        message: NodeToClient::Relay { from, frame: pending.frame },
                    });
                }
            }
        }
        if !self.relay.ready.is_empty() {
            self.relay.retry = Some(self.now_ms.saturating_add(2));
        }
        None
    }

    // Remove both directions immediately. A new introduction of the same keys
    // must never inherit ciphertext or queued charges from an earlier visit.
    pub(super) fn forget_relay(&mut self, a: PeerKey, b: PeerKey) {
        for (from, to) in [(a, b), (b, a)] {
            let Some(q) = self.relay.queues.get_mut(&to) else { continue };
            let mut bytes = 0;
            for queue in [&mut q.control, &mut q.poses, &mut q.blobs] {
                queue.retain(|p| {
                    if p.from != from {
                        return true;
                    }
                    bytes += p.cost();
                    false
                });
            }
            if q.empty() {
                self.relay.queues.remove(&to);
                self.relay.ready.retain(|peer| *peer != to);
            }
            self.release_bytes(from, to, bytes);
        }
    }
}
