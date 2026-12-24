//! Which nodes the client is to be connected to ([`Client::wanted_nodes`]). See the crate docs under *Which
//! nodes to connect to*.

use std::collections::BTreeSet;

use mv_proto::{CELL_SIZE_M, NodeId, Pose};

use crate::{Client, off_list};

#[cfg(doc)]
use mv_proto::World;

/// How far from the avatar, in metres over the ground, a district lies whose nodes the client keeps
/// connected: the arbiters of every district within this are the
/// nodes that tell it of the people and blocks around it.
///
/// A node tells a peer of the blocks in the cells up to two away from the cell it stands in, each way
/// (`block_view_cells` in the node's config), and of the people within 144 m. Cells and districts are
/// aligned, so a district holding a block the node tells of has a point within two cells along each
/// axis, 181 m away at most. This is those two cells and one of slack: 192 m.
pub const PRESENCE_M: f32 = 3.0 * CELL_SIZE_M as f32;

impl Client {
    /// The nodes the caller is to keep connected, as the world is now: it connects to one when it is
    /// among them and closes the connection to one that has not been among them for a while (30 s), so
    /// that an avatar walking along the edge of an area does not make it connect and close again and
    /// again. A connection it closes is reported with [`Client::node_disconnected`] like any other, and
    /// whatever that node listed, held or admitted the client to goes as with any lost node.
    ///
    /// In a world with no areas it is every node of the world's list: the client connects to all of them,
    /// as it always has. In a world with areas it is the nodes of every district within
    /// [`PRESENCE_M`] of the avatar, by [`World::nodes_near`], with those of no place before
    /// [`Client::set_pose`] has been called. The previews of districts farther away come by tiles over HTTP
    /// ([`ClientOutput::FetchSkyline`](crate::ClientOutput)), never by a session. In either kind of world it also
    /// holds the nodes the client needs whatever its pose: the two that arbitrate the district of the
    /// block it hosts or asks to host, and each node that holds that block; the two that hold its person's avatar
    /// file ([`Client::set_avatar`]), which may have to be sent to them again; the nodes of the blocks it
    /// visits, asks to visit or waits to ask for, and each node at which it holds such a visit; each node
    /// that carries an open relay; and each node it is connected to that is off the world's list, whose
    /// connection the client ends itself ([`NodeLostReason::Removed`](crate::NodeLostReason)). With
    /// no list set it is every node the client is connected to: nobody can tell which are wanted.
    pub fn wanted_nodes(&self) -> BTreeSet<NodeId> {
        if self.world.nodes().is_empty() {
            return self.nodes.values().map(|node| node.id).collect();
        }
        let mut wanted = match self.world.is_plain() {
            true => self.world.nodes().iter().copied().collect(),
            false => self.presence_near(),
        };
        wanted.extend(self.needed_nodes());
        wanted
    }

    /// The nodes of the districts within [`PRESENCE_M`] of the avatar, or none before there is a pose.
    fn presence_near(&self) -> BTreeSet<NodeId> {
        self.ground_position().map(|at| self.world.nodes_near(at, PRESENCE_M)).unwrap_or_default()
    }

    /// Where the avatar stands, as `[x, z]`, once there is a pose.
    pub(crate) fn ground_position(&self) -> Option<[f32; 2]> {
        self.pose.as_ref().map(|Pose { position, .. }| [position[0], position[2]])
    }

    /// The nodes the client needs whatever its pose. See [`Client::wanted_nodes`].
    fn needed_nodes(&self) -> BTreeSet<NodeId> {
        let mut needed = BTreeSet::new();
        if let Some(wanted) = &self.wanted {
            needed.insert(wanted.nodes.first);
            needed.extend(wanted.nodes.second);
        }
        needed.extend(self.avatars.own().into_iter().flat_map(|file| self.world.avatar_nodes(&file.hash)));
        for host in self.visits.keys() {
            let block = self.blocks.get(host);
            if let Some(both) = block.and_then(|block| self.world.district_nodes(block.bounds.district())) {
                needed.insert(both.first);
                needed.extend(both.second);
            }
        }
        for (slot, node) in &self.nodes {
            let holds_visit = node.visits.values().any(|at| at.held());
            if node.held.is_some() || holds_visit || self.relays_over(*slot) || off_list(self.world.nodes(), node.id) {
                needed.insert(node.id);
            }
        }
        needed
    }
}
