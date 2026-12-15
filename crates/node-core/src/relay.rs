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
    // One-second debt survives reconnect, including rapid session replacement.
    recent: BTreeMap<PeerKey, (u64, Quota)>,
    expiry: VecDeque<(u64, PeerKey)>,
    routes: BTreeMap<(PeerKey, PeerKey), Route>,
    blocked: BTreeMap<PeerKey, u64>,
    queues: BTreeMap<PeerKey, Queue>,
    ready: VecDeque<PeerKey>,
    pub(super) retry: Option<u64>,
}

#[derive(Default)]
struct Route {
    request: Option<[u8; 16]>,
    accepted: bool,
    setup: Bucket,
    bytes: Bucket,
    queued: u64,
}
fn pair(a: PeerKey, b: PeerKey) -> (PeerKey, PeerKey) {
    (a.min(b), a.max(b))
}
impl Relay {
    pub(super) fn remember(&mut self, peer: PeerKey, mut quota: Quota, now: u64) {
        quota.queued = 0;
        if quota.bytes.debt == 0 && quota.signals.debt == 0 {
            return;
        }
        self.recent.insert(peer, (now, quota));
        self.expiry.push_back((now, peer));
        self.prune(now);
    }
    fn prune(&mut self, now: u64) {
        while let Some(&(at, p)) = self.expiry.front() {
            if self.expiry.len() <= 65536 && now.saturating_sub(at) < 1000 {
                break;
            }
            self.expiry.pop_front();
            if self.recent.get(&p).is_some_and(|e| e.0 == at) {
                self.recent.remove(&p);
            }
        }
    }
    pub(super) fn resume(&mut self, peer: PeerKey, now: u64) -> Quota {
        self.prune(now);
        self.recent.remove(&peer).map(|e| e.1).unwrap_or_default()
    }
}

impl Node {
    pub(super) fn route_signal(&mut self, from: PeerKey, to: PeerKey, signal: &mv_proto::Signal) -> bool {
        use mv_proto::RelaySignal;
        let Some(kind) = signal.relay_signal() else { return false };
        let key = pair(from, to);
        let Some(rate) = self.relay.routes.entry(key).or_default().setup.charged(self.now_ms, 16, 1) else {
            return false;
        };
        if !self.admit_handshake(from, to) {
            return false;
        }
        self.relay.routes.get_mut(&key).unwrap().setup = rate;
        match kind {
            RelaySignal::Request(tag) if from == key.0 => {
                self.purge_relay(from, to);
                let r = self.relay.routes.get_mut(&key).unwrap();
                r.request = Some(tag);
                r.accepted = false;
            }
            RelaySignal::Reply(tag) if from == key.1 && self.relay.routes[&key].request == Some(tag) => {
                self.relay.routes.get_mut(&key).unwrap().accepted = true;
            }
            RelaySignal::Close(tag) if self.relay.routes[&key].request == Some(tag) => {
                self.purge_relay(from, to);
                let r = self.relay.routes.get_mut(&key).unwrap();
                r.request = None;
                r.accepted = false;
            }
            RelaySignal::Confirm if self.relay.routes[&key].accepted => {}
            _ => return false,
        }
        true
    }

    fn refuse(&mut self, from: PeerKey, to: PeerKey) {
        let r = self.relay.routes.get_mut(&pair(from, to)).unwrap();
        let Some(attempt) = r.request.take() else { return };
        r.accepted = false;
        self.purge_relay(from, to);
        for (a, b) in [(from, to), (to, from)] {
            self.send(self.sessions[&a].conn, NodeToClient::RelayBusy { peer: b, attempt });
        }
    }

    pub(super) fn expire_blocked(&mut self, now: u64) {
        if self.relay.retry.is_none_or(|t| t > now) {
            return;
        }
        let expired: Vec<_> =
            self.relay.blocked.iter().filter_map(|(&p, &at)| (now.saturating_sub(at) >= 1000).then_some(p)).collect();
        for to in expired {
            self.relay.blocked.remove(&to);
            while let Some(q) = self.relay.queues.get(&to) {
                let from = q.control.front().or(q.poses.front()).or(q.blobs.front()).unwrap().from;
                self.refuse(from, to);
            }
        }
    }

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
        let route = self.relay.routes.get_mut(&pair(from, to))?;
        let cap = limits.peer.clamp(65536, 256 * 1024);
        let bytes = route.bytes.charged(self.now_ms, cap, cost)?;
        if route.queued + cost > 128 * 1024 {
            return None;
        }
        let charge = |peer| self.sessions[&peer].quota.reserve(self.now_ms, limits.peer, limits.peer_blob, cost, blob);
        let a = charge(from)?;
        let b = charge(to)?;
        self.relay.total = self.relay.total.reserve(self.now_ms, limits.total, limits.total_blob, cost, blob)?;
        route.bytes = bytes;
        route.queued += cost;
        self.sessions.get_mut(&from).unwrap().quota = a;
        self.sessions.get_mut(&to).unwrap().quota = b;
        Some(())
    }

    fn release_bytes(&mut self, from: PeerKey, to: PeerKey, cost: u64) {
        self.relay.total.queued -= cost;
        if let Some(r) = self.relay.routes.get_mut(&pair(from, to)) {
            r.queued -= cost;
        }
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
        if !self.relay.routes.get(&pair(from, to)).is_some_and(|r| r.accepted) {
            return;
        }
        let class = frame.class;
        let pending = Pending { from, frame };
        // Charge the replacement before discarding a previously admitted pose.
        let old = if class == RelayClass::Pose {
            self.relay.queues.get(&to).and_then(|q| q.poses.iter().position(|p| p.from == from))
        } else {
            None
        };
        if self.reserve(from, to, pending.cost(), class == RelayClass::Blob).is_none() {
            if class != RelayClass::Pose {
                self.refuse(from, to);
            }
            return;
        }
        if let Some(i) = old {
            let previous = self.relay.queues.get_mut(&to).unwrap().poses.remove(i).unwrap();
            self.release_bytes(from, to, previous.cost());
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
                self.relay.blocked.entry(to).or_insert(self.now_ms);
                self.relay.ready.push_back(to);
                continue;
            }
            self.relay.blocked.remove(&to);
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
        self.purge_relay(a, b);
        self.relay.routes.remove(&pair(a, b));
    }
    fn purge_relay(&mut self, a: PeerKey, b: PeerKey) {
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
                self.relay.blocked.remove(&to);
            }
            self.release_bytes(from, to, bytes);
        }
    }
}
