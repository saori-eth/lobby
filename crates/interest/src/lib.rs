//! Who receives whose updates, by distance.
//!
//! A node puts every peer's position into an [`Interest`] and calls [`Interest::flush`] once per tick. For
//! each member the result names the members it *selects* (it receives their poses) and the members that
//! *observe* it (it sends them its pose). The node introduces exactly those pairs to each other. A client
//! then calls [`pose_interval_ms`] for each of its observers to decide how often to send.
//!
//! The crate is pure logic. It does no I/O, reads no clock and uses no randomness, and the same calls always
//! give the same answers.
//!
//! # The rule
//!
//! The rule and its numbers ([`InterestConfig::default`]) are ported from the rule for players in
//! `ServerInterest` of blockspace-engine (GPL-3.0-only), which is *the reference* wherever these docs name
//! one. There a server sends every player's movement; here the peers send their own.
//!
//! - Members are indexed in a grid of 64 m cells on x and z, so a member only looks at the cells near it.
//! - A member starts to want another when their 3D distance is at most 128 m, and keeps wanting it until the
//!   distance exceeds 144 m. Both limits are inclusive. The gap stops flicker at the boundary.
//! - A member wants at most its 32 nearest. One it already wants counts as 8 m nearer than it is, so a
//!   newcomer must be clearly closer to take a place. Equal candidates are ordered by key.
//! - Work is incremental: a move, join or leave marks the members it can affect, and `flush` recomputes only
//!   those.
//!
//! # The one deviation: an observer cap
//!
//! In the reference a server sends every pose, so any number of members may observe one target. Here each
//! peer uploads its own pose to every observer, so the number of observers is capped too. `flush` applies
//! three steps:
//!
//! 1. `want(A)` is what the reference would select for A: the nearest `max_selected` members in range, by
//!    the rule above. What A wanted after the previous flush is what counts as "already wanted", whether or
//!    not it was granted.
//! 2. `grant(B)` is the nearest `max_observers` of the members that want B. One that B granted after the
//!    previous flush counts as `switch_margin` nearer than it is, and equal candidates are ordered by key.
//! 3. `selected(A)` is every B in `want(A)` that has A in `grant(B)`, and `observers(B)` is `grant(B)`. So B
//!    is in `selected(A)` exactly when A is in `observers(B)`.
//!
//! There is no refill: when B refuses A, A has one selected member fewer. It does not pick another instead.
//! With `max_observers` set to `usize::MAX` the result is the reference's.
//!
//! # Example
//!
//! ```
//! use mv_interest::{Interest, InterestConfig, pose_interval_ms};
//!
//! let mut interest = Interest::new(InterestConfig::default());
//! interest.upsert("ada", [0.0, 0.0, 0.0]);
//! interest.upsert("bob", [100.0, 0.0, 0.0]);
//! let changes = interest.flush();
//! assert_eq!(changes[0].member, "ada");
//! assert_eq!(changes[0].selected_added, ["bob"]);
//! assert_eq!(interest.observers("bob"), ["ada"]);
//! // 100 m apart: bob sends ada one pose per second.
//! assert_eq!(pose_interval_ms(100.0, None), 1000);
//! ```

use std::collections::{BTreeMap, BTreeSet};
use std::mem;

/// A position in metres. `y` is up; the cell grid uses `x` and `z`.
pub type Vec3 = [f32; 3];

/// The numbers of the interest rule. [`InterestConfig::default`] gives the reference's values plus the
/// observer cap.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InterestConfig {
    /// Side of a grid cell in metres. Only affects speed, not results. Default 64.
    pub cell_size: f32,
    /// A member starts to want another at this 3D distance or less, in metres. Default 128.
    pub enter_distance: f32,
    /// A member stops wanting another beyond this 3D distance, in metres. Must not be less than
    /// `enter_distance`. Default 144.
    pub leave_distance: f32,
    /// The most members one member wants, and so the most it selects. Default 32.
    pub max_selected: usize,
    /// How many metres nearer an already wanted target, or an already granted observer, counts than it is.
    /// Default 8.
    pub switch_margin: f32,
    /// The most observers one member has, which is the most peers it uploads its pose to. Not in the
    /// reference. Default 64.
    pub max_observers: usize,
}

impl Default for InterestConfig {
    fn default() -> Self {
        Self {
            cell_size: 64.0,
            enter_distance: 128.0,
            leave_distance: 144.0,
            max_selected: 32,
            switch_margin: 8.0,
            max_observers: 64,
        }
    }
}

/// What changed for one member in a [`Interest::flush`].
///
/// Apply the removals before the additions. A member that was removed and added again between two flushes is
/// a new member, so a survivor that had it before and has it again finds its key in both lists.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change<K> {
    /// The member this change is about.
    pub member: K,
    /// Members it now receives poses from. Sorted ascending.
    pub selected_added: Vec<K>,
    /// Members it no longer receives poses from. Sorted ascending.
    pub selected_removed: Vec<K>,
    /// Members it must now send its pose to. Sorted ascending.
    pub observers_added: Vec<K>,
    /// Members it must no longer send its pose to. Sorted ascending.
    pub observers_removed: Vec<K>,
}

impl<K> Change<K> {
    fn is_empty(&self) -> bool {
        self.selected_added.is_empty()
            && self.selected_removed.is_empty()
            && self.observers_added.is_empty()
            && self.observers_removed.is_empty()
    }
}

/// Column and row of a grid cell: `floor(x / cell_size)` and `floor(z / cell_size)`.
type Cell = (i32, i32);

/// How much further than `leave_distance` the grid looks, as a factor: one part in a million.
///
/// The distance test subtracts two `f32` coordinates, and that can round a gap a hair over the limit down to
/// the limit. Such a member passes the distance test while it sits just outside the exact reach, possibly in
/// the next cell. The slack is more than any such rounding, so the cells looked at always hold every member
/// the distance test accepts, and the grid never changes a result. The reference computes in doubles and
/// looks exactly `leave_distance` far.
const WINDOW_SLACK: f32 = 1.0 + 1.0 / (1 << 20) as f32;

#[derive(Clone, Debug)]
struct Member<K> {
    position: Vec3,
    cell: Cell,
    /// Step 1: the members this one would like to receive.
    want: BTreeSet<K>,
    /// The members that have this one in their `want`.
    wanters: BTreeSet<K>,
    /// Step 3: the wanted members that granted this one.
    selected: BTreeSet<K>,
    /// Step 2: the wanters this one granted.
    observers: BTreeSet<K>,
}

/// A member's `selected` and `observers` as of the last flush, kept from the first time either is touched
/// until the next flush reports the difference.
#[derive(Clone, Debug)]
struct Baseline<K> {
    selected: BTreeSet<K>,
    observers: BTreeSet<K>,
    /// Members that were selected and have been removed since. They are reported as removed even if a new
    /// member with the same key is selected in the same flush.
    selected_gone: Vec<K>,
    /// The same for observers.
    observers_gone: Vec<K>,
}

/// Who selects whom among a set of members with positions. See the [crate docs](crate) for the rule.
///
/// `K` is the member's stable ID. Its order breaks ties, so it must not change while the member is present.
///
/// [`upsert`](Self::upsert) and [`remove`](Self::remove) only record what happened; [`flush`](Self::flush)
/// does the work. Between flushes [`selected`](Self::selected) and [`observers`](Self::observers) answer as
/// of the last flush, except that a removed member is dropped from every answer at once.
#[derive(Clone, Debug)]
pub struct Interest<K> {
    config: InterestConfig,
    members: BTreeMap<K, Member<K>>,
    /// The members in each occupied cell, with a copy of their positions.
    cells: BTreeMap<Cell, Vec<(K, Vec3)>>,
    /// Members whose `want` may be out of date.
    stale_want: BTreeSet<K>,
    /// Members whose `observers` may be out of date.
    stale_grant: BTreeSet<K>,
    baselines: BTreeMap<K, Baseline<K>>,
}

impl<K: Copy + Ord + core::hash::Hash> Interest<K> {
    /// Creates an empty set of members.
    ///
    /// # Panics
    ///
    /// If the config cannot work: `cell_size` must be positive, `enter_distance` and `switch_margin` must
    /// not be negative, `leave_distance` must not be less than `enter_distance`, and all four must be finite.
    pub fn new(config: InterestConfig) -> Self {
        assert!(config.cell_size.is_finite() && config.cell_size > 0.0, "cell_size must be positive and finite");
        assert!(
            config.enter_distance.is_finite() && config.enter_distance >= 0.0,
            "enter_distance must be finite and not negative"
        );
        assert!(
            config.leave_distance.is_finite() && config.leave_distance >= config.enter_distance,
            "leave_distance must be finite and not less than enter_distance"
        );
        assert!(
            config.switch_margin.is_finite() && config.switch_margin >= 0.0,
            "switch_margin must be finite and not negative"
        );
        Self {
            config,
            members: BTreeMap::new(),
            cells: BTreeMap::new(),
            stale_want: BTreeSet::new(),
            stale_grant: BTreeSet::new(),
            baselines: BTreeMap::new(),
        }
    }

    /// The config this was created with.
    pub fn config(&self) -> &InterestConfig {
        &self.config
    }

    /// The number of members.
    pub fn len(&self) -> usize {
        self.members.len()
    }

    /// Whether there are no members.
    pub fn is_empty(&self) -> bool {
        self.members.is_empty()
    }

    /// Whether `key` is a member.
    pub fn contains(&self, key: K) -> bool {
        self.members.contains_key(&key)
    }

    /// Adds a member, or moves it if it is already present.
    ///
    /// Nothing is recomputed until the next [`flush`](Self::flush). Moving a member to where it already is
    /// does nothing. A member whose position is not finite is in range of nobody.
    pub fn upsert(&mut self, key: K, position: Vec3) {
        let cell = self.cell(position);
        let Some(member) = self.members.get_mut(&key) else {
            let member = Member {
                position,
                cell,
                want: BTreeSet::new(),
                wanters: BTreeSet::new(),
                selected: BTreeSet::new(),
                observers: BTreeSet::new(),
            };
            self.members.insert(key, member);
            self.cells.entry(cell).or_default().push((key, position));
            self.mark_nearby(position);
            self.stale_want.insert(key);
            return;
        };
        if member.position == position {
            return;
        }
        let (old_position, old_cell) = (member.position, member.cell);
        member.position = position;
        member.cell = cell;
        // Whoever wants the mover ranks it by distance. The reference marks the mover's observers here; a
        // refused wanter ranks the mover just the same, so all wanters are marked.
        // Whoever the mover wants ranks it as an observer by distance, and the mover ranks its own wanters.
        self.stale_want.extend(member.wanters.iter().copied());
        self.stale_grant.extend(member.want.iter().copied());
        self.stale_grant.insert(key);
        if cell == old_cell {
            let entry = self.cells.get_mut(&cell).and_then(|members| members.iter_mut().find(|entry| entry.0 == key));
            entry.expect("a member is listed in its cell").1 = position;
        } else {
            self.erase(key, old_cell);
            self.cells.entry(cell).or_default().push((key, position));
        }
        // Both ends matter: members near the old position may lose the mover, members near the new one may
        // gain it, including after a teleport across the whole grid.
        self.mark_nearby(old_position);
        self.mark_nearby(position);
        self.stale_want.insert(key);
    }

    /// Removes a member. Its former observers and targets learn of it in the next flush.
    ///
    /// The member is dropped from every [`selected`](Self::selected) and [`observers`](Self::observers)
    /// answer at once. Adding the same key again later adds a new member with no history. Removing a key
    /// that is not a member does nothing.
    pub fn remove(&mut self, key: K) {
        let Some(member) = self.members.remove(&key) else { return };
        self.erase(key, member.cell);
        self.stale_want.remove(&key);
        self.stale_grant.remove(&key);
        self.baselines.remove(&key);
        // Members near the gap may want someone else now, and the members it wanted have a free place.
        self.mark_nearby(member.position);
        for wanter in &member.wanters {
            self.stale_want.insert(*wanter);
            self.member_mut(*wanter).want.remove(&key);
        }
        for target in &member.want {
            self.stale_grant.insert(*target);
            self.member_mut(*target).wanters.remove(&key);
        }
        for target in &member.selected {
            let other = self.members.get_mut(target).expect("interest sets only name members");
            let baseline = remember(&mut self.baselines, *target, other);
            if baseline.observers.remove(&key) {
                baseline.observers_gone.push(key);
            }
            other.observers.remove(&key);
        }
        for observer in &member.observers {
            let other = self.members.get_mut(observer).expect("interest sets only name members");
            let baseline = remember(&mut self.baselines, *observer, other);
            if baseline.selected.remove(&key) {
                baseline.selected_gone.push(key);
            }
            other.selected.remove(&key);
        }
    }

    /// The position last given for `key`, or `None` if it is not a member.
    pub fn position(&self, key: K) -> Option<Vec3> {
        self.members.get(&key).map(|member| member.position)
    }

    /// Recomputes everything made stale since the last flush. Returns one [`Change`] per member whose
    /// selected or observers set changed, sorted by member, never including removed members (removal shows
    /// up as `*_removed` in the survivors' changes).
    ///
    /// A flush with nothing to do returns an empty list.
    pub fn flush(&mut self) -> Vec<Change<K>> {
        // Step 1: what each stale member wants. This depends only on positions and on what the member wanted
        // before, so the order of the work does not matter.
        for key in mem::take(&mut self.stale_want) {
            let Some(member) = self.members.get(&key) else { continue };
            let want = self.select(key, member);
            if want == member.want {
                continue;
            }
            let dropped: Vec<K> = member.want.difference(&want).copied().collect();
            let gained: Vec<K> = want.difference(&member.want).copied().collect();
            for target in dropped {
                self.member_mut(target).wanters.remove(&key);
                self.stale_grant.insert(target);
            }
            for target in gained {
                self.member_mut(target).wanters.insert(key);
                self.stale_grant.insert(target);
            }
            self.member_mut(key).want = want;
        }
        // Steps 2 and 3: whom each stale member grants. Every want is final by now, and a grant depends only
        // on the member's own wanters, so again the order does not matter.
        for key in mem::take(&mut self.stale_grant) {
            let Some(member) = self.members.get(&key) else { continue };
            let granted = self.grant(member);
            if granted == member.observers {
                continue;
            }
            let refused: Vec<K> = member.observers.difference(&granted).copied().collect();
            let admitted: Vec<K> = granted.difference(&member.observers).copied().collect();
            let member = self.members.get_mut(&key).expect("checked above");
            remember(&mut self.baselines, key, member);
            member.observers = granted;
            for observer in refused {
                let other = self.members.get_mut(&observer).expect("interest sets only name members");
                remember(&mut self.baselines, observer, other);
                other.selected.remove(&key);
            }
            for observer in admitted {
                let other = self.members.get_mut(&observer).expect("interest sets only name members");
                remember(&mut self.baselines, observer, other);
                other.selected.insert(key);
            }
        }
        // Report every touched member's difference from the last flush.
        let mut changes = Vec::new();
        for (key, baseline) in mem::take(&mut self.baselines) {
            let Some(member) = self.members.get(&key) else { continue };
            let change = Change {
                member: key,
                selected_added: member.selected.difference(&baseline.selected).copied().collect(),
                selected_removed: removed(&baseline.selected, &member.selected, baseline.selected_gone),
                observers_added: member.observers.difference(&baseline.observers).copied().collect(),
                observers_removed: removed(&baseline.observers, &member.observers, baseline.observers_gone),
            };
            if !change.is_empty() {
                changes.push(change);
            }
        }
        changes
    }

    /// The members `key` receives poses from: those it wants that granted it. Sorted ascending. Empty if
    /// `key` is not a member.
    pub fn selected(&self, key: K) -> Vec<K> {
        self.members.get(&key).map(|member| member.selected.iter().copied().collect()).unwrap_or_default()
    }

    /// The members `key` sends its pose to: those that have `key` in their [`selected`](Self::selected).
    /// Sorted ascending. Empty if `key` is not a member.
    pub fn observers(&self, key: K) -> Vec<K> {
        self.members.get(&key).map(|member| member.observers.iter().copied().collect()).unwrap_or_default()
    }

    /// Step 1 for one member, the reference's `select`: the nearest `max_selected` members in range, where
    /// one already wanted stays in range up to `leave_distance` and counts as `switch_margin` nearer.
    fn select(&self, key: K, member: &Member<K>) -> BTreeSet<K> {
        let mut candidates = Vec::new();
        for (other, position) in self.nearby(member.position) {
            if other == key {
                continue;
            }
            let distance = distance(member.position, position);
            let (limit, advantage) = if member.want.contains(&other) {
                (self.config.leave_distance, self.config.switch_margin)
            } else {
                (self.config.enter_distance, 0.0)
            };
            // Written so that a distance that is not a number is out of range.
            if distance <= limit {
                candidates.push((distance - advantage, other));
            }
        }
        nearest(candidates, self.config.max_selected)
    }

    /// Step 2 for one member: the nearest `max_observers` of its wanters, where one already granted counts as
    /// `switch_margin` nearer.
    fn grant(&self, member: &Member<K>) -> BTreeSet<K> {
        if member.wanters.len() <= self.config.max_observers {
            return member.wanters.clone();
        }
        let candidates = member
            .wanters
            .iter()
            .map(|wanter| {
                let position = self.members.get(wanter).expect("interest sets only name members").position;
                let advantage = if member.observers.contains(wanter) { self.config.switch_margin } else { 0.0 };
                (distance(member.position, position) - advantage, *wanter)
            })
            .collect();
        nearest(candidates, self.config.max_observers)
    }

    fn member_mut(&mut self, key: K) -> &mut Member<K> {
        self.members.get_mut(&key).expect("interest sets only name members")
    }

    /// The cell that holds `position`. Coordinates too large for an `i32` cell number all land in the
    /// outermost cell, which costs speed there and changes no result.
    fn cell(&self, position: Vec3) -> Cell {
        let size = self.config.cell_size;
        ((position[0] / size).floor() as i32, (position[2] / size).floor() as i32)
    }

    /// The cells that can hold a member within `leave_distance` of `position`: first and last column, first
    /// and last row. This is the reference's `nearby`, with the reach widened by [`WINDOW_SLACK`].
    fn window(&self, position: Vec3) -> (Cell, Cell) {
        let size = self.config.cell_size;
        let reach = self.config.leave_distance * WINDOW_SLACK;
        let first = |value: f32| ((value - reach) / size).floor() as i32;
        let last = |value: f32| ((value + reach) / size).floor() as i32;
        ((first(position[0]), last(position[0])), (first(position[2]), last(position[2])))
    }

    /// Every member in the cells around `position`, with its position.
    fn nearby(&self, position: Vec3) -> impl Iterator<Item = (K, Vec3)> + '_ {
        let (columns, rows) = self.window(position);
        (columns.0..=columns.1)
            .flat_map(move |column| self.cells.range((column, rows.0)..=(column, rows.1)))
            .flat_map(|(_, members)| members.iter().copied())
    }

    /// Marks every member in the cells around `position` for a new `want`.
    fn mark_nearby(&mut self, position: Vec3) {
        let (columns, rows) = self.window(position);
        for column in columns.0..=columns.1 {
            for members in self.cells.range((column, rows.0)..=(column, rows.1)).map(|(_, members)| members) {
                self.stale_want.extend(members.iter().map(|entry| entry.0));
            }
        }
    }

    fn erase(&mut self, key: K, cell: Cell) {
        let members = self.cells.get_mut(&cell).expect("a member's cell exists");
        let index = members.iter().position(|entry| entry.0 == key).expect("a member is listed in its cell");
        members.swap_remove(index);
        if members.is_empty() {
            self.cells.remove(&cell);
        }
    }
}

/// Keeps `member`'s sets as they are now, unless they were already kept since the last flush. Call it before
/// changing `selected` or `observers`.
fn remember<'a, K: Copy + Ord>(
    baselines: &'a mut BTreeMap<K, Baseline<K>>,
    key: K,
    member: &Member<K>,
) -> &'a mut Baseline<K> {
    baselines.entry(key).or_insert_with(|| Baseline {
        selected: member.selected.clone(),
        observers: member.observers.clone(),
        selected_gone: Vec::new(),
        observers_gone: Vec::new(),
    })
}

/// What was in `before` and is not in `now`, plus `gone`, sorted ascending. `gone` has no repeats and shares
/// no key with `before`.
fn removed<K: Copy + Ord>(before: &BTreeSet<K>, now: &BTreeSet<K>, mut gone: Vec<K>) -> Vec<K> {
    gone.extend(before.difference(now).copied());
    gone.sort_unstable();
    gone
}

/// The `limit` candidates with the lowest score. Equal scores are ordered by key, so the result does not
/// depend on the order of `candidates`.
fn nearest<K: Copy + Ord>(mut candidates: Vec<(f32, K)>, limit: usize) -> BTreeSet<K> {
    candidates.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    candidates.truncate(limit);
    candidates.into_iter().map(|(_, key)| key).collect()
}

/// The 3D distance between two positions in metres, as the interest rule measures it.
///
/// Uses only multiplication, addition and a square root, which give the same bits on every platform, so a
/// node and a browser agree on it.
pub fn distance(a: Vec3, b: Vec3) -> f32 {
    let (x, y, z) = (a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    (x * x + y * y + z * z).sqrt()
}

/// The slowest pose interval, which [`pose_interval_ms`] gives for a far receiver.
pub const POSE_INTERVAL_SLOWEST_MS: u32 = 1000;
/// The pose interval for a receiver at medium distance.
const POSE_INTERVAL_MEDIUM_MS: u32 = 250;
/// The pose interval for a near receiver.
const POSE_INTERVAL_FASTEST_MS: u32 = 125;
/// A pair moves to the fastest interval at this distance or less, and leaves it beyond the second.
const POSE_FASTEST_WITHIN: (f32, f32) = (32.0, 40.0);
/// A pair moves to the medium interval at this distance or less, and leaves it beyond the second.
const POSE_MEDIUM_WITHIN: (f32, f32) = (80.0, 88.0);

/// How often, in milliseconds, a sender should send its pose to a receiver `distance` metres away.
/// `previous` is the interval currently in use for that pair, for hysteresis. Returns 125, 250 or 1000.
///
/// The answer is the reference's: 125 within 32 m, or within 40 m if the pair is already at 125; 250 within
/// 80 m, or within 88 m if the pair is already at 250 or faster; otherwise 1000. A pair speeds up as soon as
/// it is near enough and slows down only 8 m further out, so the rate does not flicker at a boundary. All
/// limits are inclusive.
///
/// It is independent of who selects whom. Use [`distance`] to measure, and pass `None` for a new pair.
pub fn pose_interval_ms(distance: f32, previous: Option<u32>) -> u32 {
    let fastest =
        if previous == Some(POSE_INTERVAL_FASTEST_MS) { POSE_FASTEST_WITHIN.1 } else { POSE_FASTEST_WITHIN.0 };
    if distance <= fastest {
        return POSE_INTERVAL_FASTEST_MS;
    }
    let at_medium_or_faster = previous.is_some_and(|interval| interval <= POSE_INTERVAL_MEDIUM_MS);
    let medium = if at_medium_or_faster { POSE_MEDIUM_WITHIN.1 } else { POSE_MEDIUM_WITHIN.0 };
    if distance <= medium {
        return POSE_INTERVAL_MEDIUM_MS;
    }
    POSE_INTERVAL_SLOWEST_MS
}

#[cfg(test)]
mod tests;
