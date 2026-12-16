//! Bound storage at enqueue and charge bandwidth when forwarding.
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
    /// Bytes held per peer, both directions. Not a rate. Every link a peer may
    /// have must fit its whole upload window here, or honest links cut each other.
    pub peer_queue: u32,
    /// Bytes held per node.
    pub total_queue: u32,
}

impl Default for RelayLimits {
    fn default() -> Self {
        Self {
            peer: 512 * 1024,
            total: 16 * 1024 * 1024,
            peer_blob: 256 * 1024,
            total_blob: 8 * 1024 * 1024,
            peer_queue: 4 * 1024 * 1024,
            total_queue: 64 * 1024 * 1024,
        }
    }
}

impl RelayLimits {
    /// The lowest [`RelayLimits::total`] with which the relay still works for a few pairs. Below
    /// 75 000 the longest control message never fits, and the node ends the link that sends one.
    /// At this value four pairs that move about and whose programs send 8 kB a second each still
    /// finish downloads. The poses of eight people who all need the relay take more than this.
    pub const MIN_TOTAL: u32 = 100_000;

    /// The default limits with another total, half of it for downloads as in the default. `None` for
    /// less than [`RelayLimits::MIN_TOTAL`].
    ///
    /// The node then holds at most 16 seconds of the total, within the defaults for one peer and for the
    /// node: an upload window of 64 KiB for each of as many pairs as it can carry the poses of, at 4 kB a
    /// second. A small node need not have the memory for more.
    pub fn with_total(total: u32) -> Option<Self> {
        let default = Self::default();
        let total_queue = total.saturating_mul(16).clamp(default.peer_queue, default.total_queue);
        (total >= Self::MIN_TOTAL).then_some(Self { total, total_blob: total / 2, total_queue, ..default })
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

// How long a writer may stand still before the largest pair waiting for it gives way.
const BLOCKED_MS: u64 = 5000;
// A waiting frame keeps its claim on a peer's credit only while the scheduler
// still tries it, which it does every 2 ms.
const CLAIM_MS: u64 = 100;

// The frame whose turn it is at one peer, short of nothing but that peer's
// credit. Others may pass only with credit beyond what it needs, or small
// frames would spend every bit of credit before a chunk could ever be paid.
// The node's own credit has one too, and there `other` is the recipient.
#[derive(Clone, Copy)]
struct Claim {
    other: PeerKey,
    start: u64,
    cost: u64,
    blob: bool,
    at: u64,
}

#[derive(Default, Clone, Copy)]
pub(super) struct Quota {
    bytes: Bucket,
    ordinary: Bucket,
    excess: Bucket,
    excess_blobs: Bucket,
    pose_input: Bucket,
    blobs: Bucket,
    signals: Bucket,
    signals_in: Bucket,
    plain_in: Bucket,
    visits: Bucket,
    queued: u64,
    // Fair queueing by bytes among this peer's links, whatever class they use.
    // A link that was idle starts here and cannot save up turns.
    turn: u64,
    claim: Option<Claim>,
}

impl Quota {
    // Keep capacity for compliant flows even when many pairs run above
    // their fair share together. This applies at both endpoints and the node.
    fn excess(mut self, now: u64, limits: (u32, u32), cost: u64, blob: bool) -> Option<Self> {
        self.excess = self.excess.charged(now, (limits.0 / 2).max(65536), cost)?;
        if blob {
            self.excess_blobs = self.excess_blobs.charged(now, (limits.1 / 2).max(65536), cost)?;
        }
        Some(self)
    }

    fn reserve(mut self, now: u64, limit: u32, blob_limit: u32, cost: u64, blob: bool, ordinary: bool) -> Option<Self> {
        // A heavy stream may not spend the last eighth. Each pair has
        // a small separate allowance for control and another for movement.
        if ordinary && limit >= 65536 {
            self.ordinary = self.ordinary.charged(now, limit - limit / 8, cost)?;
        }
        self.bytes = self.bytes.charged(now, limit, cost)?;
        if blob {
            self.blobs = self.blobs.charged(now, blob_limit, cost)?;
        }
        Some(self)
    }

    // Whether the node's credit still pays for the frame that claims it, if there is one.
    fn spares(self, claim: Option<Claim>, now: u64, limits: RelayLimits, blob: bool) -> bool {
        claim.is_none_or(|c| self.reserve(now, limits.total, limits.total_blob, c.cost, blob && c.blob, true).is_some())
    }
}

fn cost_of(frame: &RelayFrame) -> u64 {
    frame.ciphertext.len() as u64 + 128
}

// One entry per sender in a lane. Poses only ever use the head. A paced
// stream can wait without scanning or reordering all its buffered packets.
struct Stream {
    from: PeerKey,
    head: RelayFrame,
    tail: VecDeque<RelayFrame>,
}

#[derive(Default)]
struct Queue {
    control: VecDeque<Stream>,
    poses: VecDeque<Stream>,
    blobs: VecDeque<Stream>,
    pose_next: bool,
}

impl Queue {
    fn take(&mut self, class: RelayClass, i: usize) -> Option<(PeerKey, RelayFrame)> {
        let lane = self.lane(class);
        let Stream { from, head, mut tail } = lane.remove(i)?;
        if let Some(next) = tail.pop_front() {
            lane.push_back(Stream { from, head: next, tail });
        }
        Some((from, head))
    }
    fn lane(&mut self, class: RelayClass) -> &mut VecDeque<Stream> {
        match class {
            RelayClass::Control => &mut self.control,
            RelayClass::Pose => &mut self.poses,
            RelayClass::Blob => &mut self.blobs,
        }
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
    // The last frame tried was refused because the whole node is out of credit.
    node_short: bool,
    pub(super) retry: Option<u64>,
}

#[derive(Default)]
struct Route {
    request: Option<[u8; 16]>,
    accepted: bool,
    expected: Option<(u8, [u8; 64])>,
    setup: Bucket,
    requests: Bucket,
    plain: Bucket,
    // Ordinary bytes forwarded, as each end counts them. In key order.
    served: [u64; 2],
    pose_input: Bucket,
    control: Bucket,
    poses: Bucket,
    rate: Quota,
    offered: Bucket,
    excess_until: u64,
    queued: u64,
}
fn pair(a: PeerKey, b: PeerKey) -> (PeerKey, PeerKey) {
    (a.min(b), a.max(b))
}
impl Relay {
    pub(super) fn remember(&mut self, peer: PeerKey, mut quota: Quota, now: u64) {
        quota.queued = 0;
        quota.claim = None;
        if [quota.bytes, quota.signals, quota.signals_in, quota.pose_input].iter().all(|b| b.debt == 0) {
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
        use mv_proto::RelaySignal::*;
        let key = pair(from, to);
        let route = self.relay.routes.entry(key).or_default();
        let kind = signal.relay_signal();
        // Withdrawal is idempotent and consumes an outstanding request.
        // Neither a busy recipient nor a spent setup bucket may trap the link.
        if let Some(Close(tag)) = kind
            && route.request == Some(tag)
        {
            route.request = None;
            route.accepted = false;
            route.expected = None;
            self.purge_relay(from, to);
            return true;
        }

        let valid = match kind {
            Some(Request(tag)) => from == key.0 && route.request != Some(tag),
            Some(Reply(previous)) => from == key.1 && route.expected == Some((2, previous)),
            Some(Finish(previous)) => from == key.0 && route.expected == Some((3, previous)),
            Some(Ready(previous)) => from == key.1 && route.expected == Some((4, previous)),
            _ => false,
        };
        let sender = &mut self.sessions.get_mut(&from).unwrap().quota;
        let Some(sent) = sender.signals.charged(self.now_ms, 256, 1) else { return false };
        sender.signals = sent;
        if !valid {
            return false;
        }
        let Some(setup) = route.setup.charged(self.now_ms, 16, 1) else { return false };
        // Anybody can make up a request, the node does not check signatures. Keep
        // them from using up what the recipient needs to set up its own links.
        let mut requests = route.requests;
        if matches!(kind, Some(Request(_))) {
            let Some(next) = requests.charged(self.now_ms, 4, 1) else { return false };
            requests = next;
        }
        let Some(inbound) = self.sessions[&to].quota.signals_in.charged(self.now_ms, 256, 1) else { return false };
        let Some(total) = self.relay.total.signals.charged(self.now_ms, 16384, 1) else { return false };
        self.sessions.get_mut(&to).unwrap().quota.signals_in = inbound;
        self.relay.total.signals = total;
        route.setup = setup;
        route.requests = requests;
        let signature = signal.signature.0.0;
        match kind {
            Some(Request(tag)) => {
                route.request = Some(tag);
                route.accepted = false;
                route.expected = Some((2, signature));
                self.purge_relay(from, to);
            }
            Some(Reply(_)) => {
                route.accepted = true;
                route.expected = Some((3, signature));
            }
            Some(Finish(_)) => route.expected = Some((4, signature)),
            Some(Ready(_)) => route.expected = None,
            _ => unreachable!(),
        }
        true
    }

    // A signal that sets up no relay is passed on too, so it spends the credit of
    // ordinary traffic, or a pair could send around the limits. It does not wait
    // for credit and gives way to every frame that does.
    pub(super) fn pay_for_signal(&mut self, from: PeerKey, to: PeerKey, signal: &mv_proto::Signal) -> bool {
        let (now, limits) = (self.now_ms, self.config.relay);
        let cost = signal.payload.len() as u64 + 192;
        // One pair may not use up what others connect with, and nobody may be sent more than
        // their writer holds, since a full one ends their connection.
        let route = self.relay.routes.entry(pair(from, to)).or_default();
        let Some(plain) = route.plain.charged(now, 32 * 1024, cost) else { return false };
        let Some(inbound) = self.sessions[&to].quota.plain_in.charged(now, 512, 1) else { return false };
        let sender = &mut self.sessions.get_mut(&from).unwrap().quota;
        let Some(paid) = sender.reserve(now, limits.peer, limits.peer_blob, cost, false, true) else { return false };
        let node = self.relay.total;
        let claim = node.claim.filter(|c| now.saturating_sub(c.at) <= CLAIM_MS);
        let total = node.reserve(now, limits.total, limits.total_blob, cost, false, true);
        let Some(total) = total.filter(|q| q.spares(claim, now, limits, false)) else { return false };
        *sender = paid;
        self.relay.total = total;
        route.plain = plain;
        self.sessions.get_mut(&to).unwrap().quota.plain_in = inbound;
        true
    }

    // The host of a block hears of everybody who comes and goes. Somebody who does so without end
    // would fill the host's writer, and the block would be gone.
    pub(super) fn may_visit(&mut self, peer: PeerKey) -> bool {
        let quota = &mut self.sessions.get_mut(&peer).unwrap().quota;
        let Some(visits) = quota.visits.charged(self.now_ms, 32, 1) else { return false };
        quota.visits = visits;
        true
    }

    fn refuse(&mut self, from: PeerKey, to: PeerKey) {
        let r = self.relay.routes.get_mut(&pair(from, to)).unwrap();
        let Some(attempt) = r.request.take() else { return };
        r.expected = None;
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
        let expired: Vec<_> = self
            .relay
            .blocked
            .iter()
            .filter_map(|(&p, &at)| (now.saturating_sub(at) >= BLOCKED_MS).then_some(p))
            .collect();
        for to in expired {
            self.relay.blocked.remove(&to);
            // One bulky stream must not take all the other links with it.
            if let Some(q) = self.relay.queues.get(&to)
                && let Some(p) = q
                    .control
                    .iter()
                    .chain(&q.blobs)
                    .chain(&q.poses)
                    .max_by_key(|p| self.relay.routes[&pair(p.from, to)].queued)
            {
                self.refuse(p.from, to);
            }
        }
    }

    fn introduced(&self, from: PeerKey, to: PeerKey) -> bool {
        self.sessions.get(&from).is_some_and(|s| s.introduced.contains_key(&to))
            && self.sessions.get(&to).is_some_and(|s| s.introduced.contains_key(&from))
    }

    // Rate and memory are independent. Charge tokens at dispatch, so a packet
    // held for lack of credit backpressures just that sender via the blob ACK.
    fn spend(&mut self, from: PeerKey, to: PeerKey, class: RelayClass, cost: u64, reserved_only: bool) -> bool {
        let limits = self.config.relay;
        let key = pair(from, to);
        let route = self.relay.routes.get_mut(&key).unwrap();
        let now = self.now_ms;
        let reserve = match class {
            RelayClass::Control => route.control.charged(now, 8192, cost),
            RelayClass::Pose => route.poses.charged(now, 4096, cost),
            RelayClass::Blob => None,
        };
        let blob = class == RelayClass::Blob;
        let ordinary = reserve.is_none();
        if reserved_only && ordinary {
            return false;
        }
        let Some(pair_rate) = route.rate.reserve(now, 256 * 1024, 256 * 1024, cost, blob, ordinary) else {
            return false;
        };
        let charge = |quota: Quota, rate, download| {
            let q = quota.reserve(now, rate, download, cost, blob, ordinary)?;
            if ordinary && route.excess_until > now { q.excess(now, (rate, download), cost, blob) } else { Some(q) }
        };
        let mut paid = [None, None];
        let mut short = [false; 2];
        let mut passed_over = false;
        for (i, (p, other)) in [(from, to), (to, from)].into_iter().enumerate() {
            let quota = self.sessions[&p].quota;
            let end = usize::from(p == key.1);
            let start = route.served[end].max(quota.turn);
            let claim = quota.claim.filter(|c| c.other != other && now.saturating_sub(c.at) <= CLAIM_MS);
            let Some(mut q) = charge(quota, limits.peer, limits.peer_blob) else {
                let credit = |q: Quota| q.reserve(now, limits.peer, limits.peer_blob, cost, blob, ordinary);
                short[i] = credit(quota).is_none() && claim.is_none_or(|c| c.start > start);
                passed_over |= !short[i];
                continue;
            };
            if ordinary {
                if let Some(c) = claim.filter(|c| c.start < start)
                    && q.reserve(now, limits.peer, limits.peer_blob, c.cost, blob && c.blob, true).is_none()
                {
                    passed_over = true;
                    continue;
                }
                // Time stands still for a frame that waits, so it keeps its place.
                q.turn = claim.map_or(start, |c| c.start.min(start)).max(quota.turn);
                if quota.claim.is_some_and(|c| c.other == other) {
                    q.claim = None;
                }
            }
            paid[i] = Some((q, end, start + cost));
        }
        let [Some(a), Some(b)] = paid else {
            for (i, (p, other)) in [(from, to), (to, from)].into_iter().enumerate() {
                let start = route.served[usize::from(p == key.1)];
                let quota = &mut self.sessions.get_mut(&p).unwrap().quota;
                if ordinary && short[i] && !passed_over {
                    quota.claim = Some(Claim { other, start: start.max(quota.turn), cost, blob, at: now });
                } else if quota.claim.is_some_and(|c| c.other == other) {
                    quota.claim = None;
                }
            }
            return false;
        };
        let node = self.relay.total;
        let claim = node.claim.filter(|c| c.other != to && now.saturating_sub(c.at) <= CLAIM_MS);
        let total = charge(node, limits.total, limits.total_blob);
        let Some(mut total) = total.filter(|q| !ordinary || q.spares(claim, now, limits, blob)) else {
            let short = node.reserve(now, limits.total, limits.total_blob, cost, blob, ordinary).is_none();
            self.relay.node_short = short;
            if ordinary && claim.is_none() {
                self.relay.total.claim = short.then_some(Claim { other: to, start: 0, cost, blob, at: now });
            }
            return false;
        };
        if ordinary {
            total.claim.take_if(|c| c.other == to && c.blob == blob);
        }
        if let Some(bucket) = reserve {
            if class == RelayClass::Pose {
                route.poses = bucket;
            } else {
                route.control = bucket;
            }
        }
        route.rate = pair_rate;
        for (p, (quota, end, served)) in [(from, a), (to, b)] {
            self.sessions.get_mut(&p).unwrap().quota = quota;
            if ordinary {
                route.served[end] = served;
            }
        }
        self.relay.total = total;
        true
    }

    // If a hard memory limit really is reached, shed the largest contributor
    // to that particular queue. Never evict a lighter pair for a heavier one.
    fn make_room(&mut self, from: PeerKey, to: PeerKey, class: RelayClass, cost: u64) -> bool {
        let limits = self.config.relay;
        let key = pair(from, to);
        let route = &self.relay.routes[&key];
        let heavy = class == RelayClass::Blob || cost > 8192;
        let cap = |limit: u32| u64::from(if heavy && limit >= 65536 { limit - limit / 8 } else { limit });
        let local = cap(limits.peer_queue);
        let global = cap(limits.total_queue);
        if route.queued + cost > 128 * 1024
            || cost > local.min(global).min(cap(limits.peer.min(limits.total)))
            || (class == RelayClass::Blob && cost > u64::from(limits.peer_blob.min(limits.total_blob)))
        {
            return false;
        }
        let wanted = route.queued + cost;
        loop {
            let full = [from, to].into_iter().find(|p| self.sessions[p].quota.queued + cost > local);
            if full.is_none() && self.relay.total.queued + cost <= global {
                break;
            }
            if class == RelayClass::Pose {
                return false;
            }
            let largest = self
                .relay
                .routes
                .iter()
                .filter(|((a, b), r)| r.queued > wanted && full.is_none_or(|p| *a == p || *b == p))
                .max_by_key(|(_, r)| r.queued)
                .map(|(&k, _)| k);
            let Some((a, b)) = largest else { return false };
            self.refuse(a, b);
        }
        self.relay.total.queued += cost;
        self.relay.routes.get_mut(&key).unwrap().queued += cost;
        self.sessions.get_mut(&from).unwrap().quota.queued += cost;
        self.sessions.get_mut(&to).unwrap().quota.queued += cost;
        true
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
        let cost = cost_of(&frame);
        let mut replace = None;
        if class == RelayClass::Pose {
            // Count every attempt, including a replacement or a refused pose,
            // against the sender. Only work actually forwarded costs the recipient.
            let sender = &mut self.sessions.get_mut(&from).unwrap().quota;
            let Some(debt) = sender.pose_input.charged(self.now_ms, self.config.relay.peer, cost) else { return };
            sender.pose_input = debt;
            let route = self.relay.routes.get_mut(&pair(from, to)).unwrap();
            let Some(debt) = route.pose_input.charged(self.now_ms, 16 * 1024, cost) else { return };
            route.pose_input = debt;
            replace = self.relay.queues.get(&to).and_then(|q| q.poses.iter().position(|p| p.from == from));
        }
        // Measure offered load, including bytes that wait for credit. Give
        // a paced upload room for acknowledgements, poses and a 64 KiB burst.
        // Reopening a route does not clear its recent demand.
        let route = self.relay.routes.get_mut(&pair(from, to)).unwrap();
        let rate = 224 * 1024;
        route.offered = route
            .offered
            .charged(self.now_ms, rate, cost)
            .unwrap_or(Bucket { at: self.now_ms, debt: u64::from(rate) * 1000 });
        if route.offered.debt > 65536 * 1000 {
            route.excess_until = self.now_ms.saturating_add(1000);
        }
        let old = replace.map_or(0, |i| cost_of(&self.relay.queues[&to].poses[i].head));
        if !self.make_room(from, to, class, cost.saturating_sub(old)) {
            if class != RelayClass::Pose {
                self.refuse(from, to);
            }
            return;
        }
        if let Some(i) = replace {
            self.relay.queues.get_mut(&to).unwrap().poses[i].head = frame;
            if cost < old {
                self.release_bytes(from, to, old - cost);
            }
            return;
        }
        let q = self.relay.queues.entry(to).or_insert_with(|| {
            self.relay.ready.push_back(to);
            Queue::default()
        });
        let lane = q.lane(class);
        if let Some(stream) = lane.iter_mut().find(|s| s.from == from) {
            stream.tail.push_back(frame);
        } else {
            lane.push_back(Stream { from, head: frame, tail: VecDeque::new() });
        }
    }

    fn next_packet(&mut self, to: PeerKey, q: &mut Queue) -> Option<(PeerKey, RelayFrame)> {
        use RelayClass::*;
        // A slow writer may only get one turn every few hundred ms. Give
        // reserved traffic priority even if bulky control data is waiting, and
        // alternate, so control from many links cannot hold back all movement.
        for class in if q.pose_next { [Pose, Control] } else { [Control, Pose] } {
            let waiting = q.lane(class).iter().position(|s| self.spend(s.from, to, class, cost_of(&s.head), true));
            if let Some(i) = waiting {
                q.pose_next = class == Control;
                return q.take(class, i);
            }
        }
        // Share the rest by bytes. A link cannot get more by calling its
        // traffic control, only choose what goes first within its share.
        let quota = &self.sessions[&to].quota;
        let mut waiting = vec![];
        for class in [Control, Pose, Blob] {
            for (i, s) in q.lane(class).iter().enumerate() {
                let key = pair(s.from, to);
                let start = self.relay.routes[&key].served[usize::from(to == key.1)].max(quota.turn);
                waiting.push((start, class, i, s.from, cost_of(&s.head)));
            }
        }
        waiting.sort_by_key(|&(start, class, i, ..)| (start, class as u8, i));
        self.relay.node_short = false;
        for (_, class, i, from, cost) in waiting {
            if self.spend(from, to, class, cost, false) {
                return q.take(class, i);
            }
            // Nobody else waiting here may pass a frame that only the node holds up.
            if self.relay.node_short {
                break;
            }
        }
        None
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
            let mut q = self.relay.queues.remove(&to).unwrap();
            let pending = self.next_packet(to, &mut q);
            if !q.empty() {
                self.relay.queues.insert(to, q);
                self.relay.ready.push_back(to);
            }
            if let Some((from, frame)) = pending {
                self.release_bytes(from, to, cost_of(&frame));
                if self.introduced(from, to) {
                    return Some(NodeOutput::Send { conn, message: NodeToClient::Relay { from, frame } });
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
            if let Some(session) = self.sessions.get_mut(&to) {
                session.quota.claim.take_if(|c| c.other == from);
            }
            let Some(q) = self.relay.queues.get_mut(&to) else { continue };
            let mut bytes = 0;
            for queue in [&mut q.control, &mut q.poses, &mut q.blobs] {
                queue.retain(|p| {
                    if p.from != from {
                        return true;
                    }
                    bytes += cost_of(&p.head) + p.tail.iter().map(cost_of).sum::<u64>();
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
