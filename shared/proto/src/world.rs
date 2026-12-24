//! The world's ground: which nodes arbitrate each district, and the rules a block keeps there.
//!
//! A world is its list of nodes and, optionally, its areas. An area is a rectangle of whole districts that the
//! world's file hands to a few of its nodes ("area nodes"), with rules of its own for the blocks in it: how far a
//! block keeps from the avenues ([`GroundRules::margin`]), how far from other blocks ([`GroundRules::gap`]) and how
//! long a side may be ([`GroundRules::max_side`]). The ground that no area holds is open ground: its districts are
//! arbitrated by the nodes that are in no area, the open nodes, and its rules are [`GroundRules::OPEN`]. A world
//! with areas keeps at least one open node ([`WorldError::NoOpenNode`]): were open ground arbitrated by the nodes of
//! the areas, everybody near it would be connected to nodes of areas far away.
//!
//! A world with no areas is the world as it was before there were any: every district is arbitrated by two of all
//! the nodes ([`district_nodes`]), and every block keeps the open rules. Every node and every peer must hold the
//! same world, as they must hold the same list (see [`district_nodes`]): a world file whose areas some read and
//! others do not is two worlds.
//!
//! Areas are a rectangle each so that every edge between two of them, or between one and open ground, runs along
//! an avenue. A block never leaves its district, so the rules of one area never meet those of another.

use std::collections::BTreeSet;

use crate::{
    BLOCK_GAP_M, BLOCK_MARGIN_M, BLOCK_MAX_HEIGHT_M, BLOCK_MAX_SIDE_CENTRAL_M, BLOCK_MAX_SIDE_M, BlockBounds,
    BoundsError, DISTRICT_SIZE_M, District, DistrictNodes, NodeId, avatar_nodes, district_nodes,
};

/// The most areas a world holds.
pub const MAX_AREAS: usize = 64;
/// The most nodes an area is handed to.
pub const MAX_AREA_NODES: usize = 8;
/// The most districts an area spans along x or along z: 64 districts are 16 km.
pub const MAX_AREA_SPAN: i32 = 64;
/// The least and the most an area's [`GroundRules::margin`] may be, in metres. The least keeps an avenue of
/// at least twice it between two districts.
pub const AREA_MARGIN_M: (u16, u16) = (4, 64);
/// The least and the most an area's [`GroundRules::gap`] may be, in metres.
pub const AREA_GAP_M: (u16, u16) = (4, 64);

/// The rules a block keeps in a district.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct GroundRules {
    /// How far a block keeps from every edge of its district, in metres: half the avenue on that side.
    pub margin: u16,
    /// The least ground between two blocks of the same district, in metres: a lane.
    pub gap: u16,
    /// The longest a block may be along x or along z, in metres. At most the district less its margins.
    pub max_side: u16,
}

impl GroundRules {
    /// The rules of open ground, and of an area that gives none of its own.
    pub const OPEN: Self = Self { margin: BLOCK_MARGIN_M as u16, gap: BLOCK_GAP_M as u16, max_side: BLOCK_MAX_SIDE_M };

    /// The longest side the margin leaves room for: the district less the margin at both edges.
    pub fn room(margin: u16) -> u16 {
        (DISTRICT_SIZE_M as u16).saturating_sub(margin.saturating_mul(2))
    }

    /// Whether an area may have these rules: the margin and the gap within their ranges ([`AREA_MARGIN_M`],
    /// [`AREA_GAP_M`]) and a side of at least a metre that fits between the margins.
    pub fn check(&self) -> Result<(), WorldError> {
        let within = |value: u16, (least, most): (u16, u16)| (least..=most).contains(&value);
        if !within(self.margin, AREA_MARGIN_M) {
            return Err(WorldError::Margin(self.margin));
        }
        if !within(self.gap, AREA_GAP_M) {
            return Err(WorldError::Gap(self.gap));
        }
        if self.max_side == 0 || self.max_side > Self::room(self.margin) {
            return Err(WorldError::MaxSide { max_side: self.max_side, room: Self::room(self.margin) });
        }
        Ok(())
    }
}

/// A rectangle of districts that the world hands to some of its nodes, with rules of its own.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Area {
    /// What the world's file calls it, for people to read: 1 to 32 of `a` to `z`, `0` to `9` and `-`.
    pub name: String,
    /// The district with the lowest x and z in it.
    pub first: District,
    /// The district with the highest x and z in it. Both corners belong to the area.
    pub last: District,
    /// The nodes that arbitrate its districts, each on the world's list, none twice.
    pub nodes: Vec<NodeId>,
    /// The rules of its blocks.
    pub rules: GroundRules,
}

impl Area {
    /// Whether `district` is in the area.
    pub fn contains(&self, district: District) -> bool {
        (self.first.x..=self.last.x).contains(&district.x) && (self.first.z..=self.last.z).contains(&district.z)
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.first.x <= other.last.x
            && other.first.x <= self.last.x
            && self.first.z <= other.last.z
            && other.first.z <= self.last.z
    }

    fn holds_central(&self) -> bool {
        self.first.x <= 0 && self.last.x >= -1 && self.first.z <= 0 && self.last.z >= -1
    }
}

/// Why a world's areas are not allowed. A program that reads a world file says which area it was, by name.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum WorldError {
    /// More areas than [`MAX_AREAS`].
    #[error("a world has at most {MAX_AREAS} areas")]
    TooManyAreas,
    /// A name that is not 1 to 32 of `a` to `z`, `0` to `9` and `-`.
    #[error("an area's name is 1 to 32 of a to z, 0 to 9 and -")]
    Name,
    /// Two areas with the same name.
    #[error("two areas are called {0}")]
    SameName(String),
    /// The first district is not the lowest along x and z.
    #[error("{0}: the first district of an area has the lowest x and z")]
    Corners(String),
    /// Wider than [`MAX_AREA_SPAN`] districts.
    #[error("{0}: an area spans at most {MAX_AREA_SPAN} districts each way")]
    TooLarge(String),
    /// It holds one of the four districts at the start of the world, which stay open ground.
    #[error("{0}: the four districts around the start of the world are in no area")]
    Central(String),
    /// Two areas share a district.
    #[error("{0} and {1} share ground")]
    Overlap(String, String),
    /// An area with no nodes, or more than [`MAX_AREA_NODES`].
    #[error("{0}: an area has 1 to {MAX_AREA_NODES} nodes")]
    NodeCount(String),
    /// A node of an area is not on the world's list, or comes twice in it.
    #[error("{0}: each of its nodes is on the world's list, and comes once")]
    Unlisted(String),
    /// A node is in more than one area.
    #[error("{0}: a node is in one area at most")]
    TwoAreas(String),
    /// Every node is in an area, and none is left for open ground.
    #[error("a world with areas keeps at least one node in no area, for open ground")]
    NoOpenNode,
    /// A margin outside [`AREA_MARGIN_M`].
    #[error("a margin is 4 to 64 m, and this one is {0}")]
    Margin(u16),
    /// A gap outside [`AREA_GAP_M`].
    #[error("a gap is 4 to 64 m, and this one is {0}")]
    Gap(u16),
    /// A longest side that is zero or does not fit between the margins.
    #[error("the longest side is 1 to {room} m with this margin, and is {max_side}")]
    MaxSide {
        /// The side given.
        max_side: u16,
        /// The most the margin leaves room for.
        room: u16,
    },
}

/// The world's list of nodes and its areas. See the module's docs.
#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct World {
    nodes: Vec<NodeId>,
    areas: Vec<Area>,
    /// The nodes that arbitrate open ground: those in no area, which is all of them in a world with none.
    open: Vec<NodeId>,
}

impl World {
    /// A world of these nodes and no areas.
    pub fn plain(nodes: Vec<NodeId>) -> Self {
        Self { open: nodes.clone(), nodes, areas: Vec::new() }
    }

    /// A world of these nodes and these areas, if the areas keep every rule of [`WorldError`].
    pub fn new(nodes: Vec<NodeId>, areas: Vec<Area>) -> Result<Self, WorldError> {
        if areas.len() > MAX_AREAS {
            return Err(WorldError::TooManyAreas);
        }
        let mut names = BTreeSet::new();
        let mut placed = BTreeSet::new();
        for (index, area) in areas.iter().enumerate() {
            let name = &area.name;
            let named = (1..=32).contains(&name.len())
                && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
            if !named {
                return Err(WorldError::Name);
            }
            if !names.insert(name.clone()) {
                return Err(WorldError::SameName(name.clone()));
            }
            if area.first.x > area.last.x || area.first.z > area.last.z {
                return Err(WorldError::Corners(name.clone()));
            }
            let span = |a: i32, b: i32| i64::from(b) - i64::from(a) + 1;
            if span(area.first.x, area.last.x) > i64::from(MAX_AREA_SPAN)
                || span(area.first.z, area.last.z) > i64::from(MAX_AREA_SPAN)
            {
                return Err(WorldError::TooLarge(name.clone()));
            }
            if area.holds_central() {
                return Err(WorldError::Central(name.clone()));
            }
            if let Some(other) = areas[..index].iter().find(|other| other.overlaps(area)) {
                return Err(WorldError::Overlap(other.name.clone(), name.clone()));
            }
            if area.nodes.is_empty() || area.nodes.len() > MAX_AREA_NODES {
                return Err(WorldError::NodeCount(name.clone()));
            }
            let mut own = BTreeSet::new();
            for node in &area.nodes {
                if !nodes.contains(node) || !own.insert(*node) {
                    return Err(WorldError::Unlisted(name.clone()));
                }
                if !placed.insert(*node) {
                    return Err(WorldError::TwoAreas(name.clone()));
                }
            }
            area.rules.check()?;
        }
        let open: Vec<NodeId> = nodes.iter().filter(|node| !placed.contains(*node)).copied().collect();
        if open.is_empty() && !areas.is_empty() {
            return Err(WorldError::NoOpenNode);
        }
        Ok(Self { nodes, areas, open })
    }

    /// Every node of the world, as its list gives them.
    pub fn nodes(&self) -> &[NodeId] {
        &self.nodes
    }

    /// The areas, as the world's file gives them.
    pub fn areas(&self) -> &[Area] {
        &self.areas
    }

    /// Whether the world has no areas.
    pub fn is_plain(&self) -> bool {
        self.areas.is_empty()
    }

    /// The area `district` is in, if it is in one.
    pub fn area_of(&self, district: District) -> Option<&Area> {
        self.areas.iter().find(|area| area.contains(district))
    }

    /// The rules of `district`, without the smaller side of the four districts at the start (see
    /// [`World::max_side_at`]).
    pub fn rules_at(&self, district: District) -> GroundRules {
        self.area_of(district).map_or(GroundRules::OPEN, |area| area.rules)
    }

    /// The longest side a block may have in `district`: its rules', or [`BLOCK_MAX_SIDE_CENTRAL_M`] in the four
    /// districts at the start of the world.
    pub fn max_side_at(&self, district: District) -> u16 {
        if district.is_central() { BLOCK_MAX_SIDE_CENTRAL_M } else { self.rules_at(district).max_side }
    }

    /// The nodes that arbitrate `district` ([`district_nodes`], out of its area's nodes or out of the open
    /// ones). `None` if the world has no nodes.
    pub fn district_nodes(&self, district: District) -> Option<DistrictNodes> {
        district_nodes(district, self.among(district))
    }

    /// The nodes that hold the avatar file named `hash` ([`avatar_nodes`], out of the nodes in no area): two, the first
    /// first, or as many as there are. The nodes of an area are left out: they are there for its ground, and whoever is
    /// elsewhere has nothing to do with them.
    pub fn avatar_nodes(&self, hash: &[u8; 32]) -> Vec<NodeId> {
        avatar_nodes(hash, &self.open)
    }

    /// The nodes the arbiters of `district` are chosen from: its area's, or the open ones.
    fn among(&self, district: District) -> &[NodeId] {
        self.area_of(district).map_or(self.open.as_slice(), |area| area.nodes.as_slice())
    }

    /// Checks `bounds` against the rules of the district its lowest corner is in, as
    /// [`BlockBounds::check`] does with the open rules, and returns that district.
    pub fn check(&self, bounds: &BlockBounds) -> Result<District, BoundsError> {
        if bounds.size[0] == 0 || bounds.size[1] == 0 || bounds.height == 0 {
            return Err(BoundsError::Empty);
        }
        if bounds.height > BLOCK_MAX_HEIGHT_M {
            return Err(BoundsError::TooTall);
        }
        let district = bounds.district();
        let rules = self.rules_at(district);
        let margin = i64::from(rules.margin);
        for (axis, number) in [district.x, district.z].into_iter().enumerate() {
            let start = i64::from(bounds.min[axis]) - i64::from(number) * i64::from(DISTRICT_SIZE_M);
            let end = start + i64::from(bounds.size[axis]);
            if start < margin || end > i64::from(DISTRICT_SIZE_M) - margin {
                return Err(BoundsError::OutsideDistrict);
            }
        }
        if district.is_central() && bounds.size.iter().any(|side| *side > BLOCK_MAX_SIDE_CENTRAL_M) {
            return Err(BoundsError::TooWideAtStart);
        }
        if bounds.size.iter().any(|side| *side > rules.max_side) {
            return Err(BoundsError::TooWide);
        }
        Ok(district)
    }

    /// Whether two blocks may stand as they do: in different districts always, and in the same one if they leave
    /// its rules' gap between them along x or along z.
    pub fn clear(&self, a: &BlockBounds, b: &BlockBounds) -> bool {
        a.district() != b.district() || a.clear_by(b, i64::from(self.rules_at(a.district()).gap))
    }

    /// The nodes that arbitrate any district within `radius` metres of `center` (`[x, z]`), over the ground: the
    /// nodes a peer there is to be connected to. In a world with no areas that is every node, as it always was.
    pub fn nodes_near(&self, center: [f32; 2], radius: f32) -> BTreeSet<NodeId> {
        if self.is_plain() || !(center[0].is_finite() && center[1].is_finite()) {
            return self.nodes.iter().copied().collect();
        }
        let mut near = BTreeSet::new();
        for district in districts_near(center, radius) {
            let among = self.among(district);
            // Of two nodes or fewer both arbitrate, and nodes that are all here already need no ranking: either
            // way no hash is worked out.
            if among.len() <= 2 || among.iter().all(|node| near.contains(node)) {
                near.extend(among.iter().copied());
            } else if let Some(both) = district_nodes(district, among) {
                near.insert(both.first);
                near.extend(both.second);
            }
        }
        near
    }
}

/// The districts that have a point within `radius` metres of `center` (`[x, z]`), over the ground, row by row. The
/// radius is held to 64 districts; a center that is not a number has none.
pub fn districts_near(center: [f32; 2], radius: f32) -> impl Iterator<Item = District> {
    let finite = center[0].is_finite() && center[1].is_finite();
    let radius = radius.clamp(0.0, 64.0 * DISTRICT_SIZE_M as f32);
    let size = DISTRICT_SIZE_M as f32;
    // A center that is not a number spans no district: the first is after the last.
    let span = move |middle: f32| {
        let (low, high) = match finite {
            true => (((middle - radius) / size).floor() as i32, ((middle + radius) / size).floor() as i32),
            false => (1, 0),
        };
        low..=high
    };
    span(center[0]).flat_map(move |x| span(center[1]).map(move |z| District { x, z })).filter(move |district| {
        // The district's nearest point to the center, and whether the circle reaches it.
        let nearest = |middle: f32, number: i32| middle.clamp(number as f32 * size, (number + 1) as f32 * size);
        let dx = nearest(center[0], district.x) - center[0];
        let dz = nearest(center[1], district.z) - center[1];
        dx * dx + dz * dz <= radius * radius
    })
}
