use super::*;
use mv_proto::{Facade, FacadeDelta};

const SOLID: [u8; 6] = [0, 128, 255, 63, 0, 255];

/// A client that watches, stands in the box and is signed in to these nodes in the newest version, in a
/// world of the three test nodes, with no outputs pending.
fn watcher(slots: &[NodeSlot], bounds: BlockBounds) -> Client {
    let mut client = client(1);
    client.set_world(World::plain(world_of_three()));
    client.set_pose(pose_at(bounds.min[0] as f32), T);
    client.watch_skyline(32);
    for slot in slots {
        welcome(&mut client, *slot, PARAMS, T);
    }
    drain(&mut client);
    client
}

fn facade(bounds: BlockBounds, solids: usize) -> Facade {
    Facade { bounds, parts: SOLID.repeat(solids) }
}

fn set(bounds: BlockBounds, solids: usize) -> FacadeDelta {
    FacadeDelta::Set(facade(bounds, solids))
}

fn extend(bounds: BlockBounds, solids: usize) -> FacadeDelta {
    FacadeDelta::Extend(bounds.min, SOLID.repeat(solids))
}

/// What the client does when this node sends these in one batch.
fn send(client: &mut Client, slot: NodeSlot, items: &[FacadeDelta]) -> Vec<ClientOutput> {
    let batch = items.iter().flat_map(FacadeDelta::encode).collect();
    client.node_received(slot, NodeToClient::Skyline(batch), T);
    drain(client)
}

fn told(facade: Facade) -> Vec<ClientOutput> {
    vec![event(ClientEvent::Facade { facade, detail: None })]
}

/// The previews among these outputs, as the number of solids in each.
fn previews(outputs: &[ClientOutput]) -> Vec<(BlockBounds, usize)> {
    let preview = |output: &ClientOutput| match output {
        ClientOutput::Event(ClientEvent::Facade { facade, .. }) => Some((facade.bounds, facade.parts.len() / 6)),
        _ => None,
    };
    outputs.iter().filter_map(preview).collect()
}

#[test]
fn a_preview_needs_a_subscription_an_allowed_box_whole_solids_and_a_node_that_decides_there() {
    let bounds = bounds_between(N0, N1, 0);
    let mut c = client(1);
    c.set_world(World::plain(world_of_three()));
    c.set_pose(pose_at(bounds.min[0] as f32), T);
    for slot in [N0, N1, N2] {
        welcome(&mut c, slot, PARAMS, T);
    }
    drain(&mut c);
    assert_eq!(send(&mut c, N0, &[set(bounds, 1)]), []);
    c.watch_skyline(32);
    let asked = [N0, N1, N2].map(|node| ClientOutput::SendNode { node, message: ClientToNode::WatchSkyline(32) });
    assert_eq!(drain(&mut c), asked);
    c.watch_skyline(32);
    assert_eq!(drain(&mut c), [], "it is asked for once");

    assert_eq!(send(&mut c, N2, &[set(bounds, 1)]), [], "the third node decides nothing there");
    assert_eq!(send(&mut c, N0, &[set(BlockBounds { height: 501, ..bounds }, 1)]), []);
    for parts in [vec![], vec![0; 6], vec![255; 6], vec![255; 7], SOLID.repeat(7), SOLID.repeat(37)] {
        assert_eq!(send(&mut c, N0, &[FacadeDelta::Set(Facade { bounds, parts })]), []);
    }
    assert_eq!(send(&mut c, N0, &[set(bounds, 1)]), told(facade(bounds, 1)));
    // Whose word counts changes with the list, and nobody need say anything again.
    c.set_world(World::plain(vec![challenge(N2).0]));
    assert_eq!(previews(&drain(&mut c)), [], "the third still says the same");
    c.set_world(World::plain(vec![NodeId(Bytes32([9; 32]))]));
    assert_eq!(previews(&drain(&mut c)), [(bounds, 0)]);
    c.set_world(World::plain(world_of_three()));
    assert_eq!(previews(&drain(&mut c)), [(bounds, 1)]);
}

#[test]
fn what_both_nodes_send_is_told_once_and_stays_while_either_of_them_does() {
    let bounds = bounds_between(N0, N1, 0);
    for (early, late) in [(N0, N1), (N1, N0)] {
        let mut c = watcher(&[N0, N1], bounds);
        assert_eq!(send(&mut c, early, &[set(bounds, 6)]), told(facade(bounds, 6)));
        assert_eq!(send(&mut c, late, &[set(bounds, 6)]), []);
        // Whichever is further along is shown.
        assert_eq!(send(&mut c, late, &[extend(bounds, 30)]), told(facade(bounds, 36)));
        assert_eq!(send(&mut c, early, &[extend(bounds, 30)]), []);
        c.node_disconnected(early, T);
        assert_eq!(previews(&drain(&mut c)), []);
        // It comes back with nothing, and begins again without a flicker.
        welcome(&mut c, early, PARAMS, T);
        drain(&mut c);
        assert_eq!(send(&mut c, early, &[set(bounds, 6)]), []);
        assert_eq!(send(&mut c, late, &[FacadeDelta::Remove(bounds.min)]), told(facade(bounds, 6)));
        assert_eq!(send(&mut c, late, &[set(bounds, 6), extend(bounds, 30)]), told(facade(bounds, 36)));
        c.node_disconnected(early, T);
        assert_eq!(previews(&drain(&mut c)), []);
        c.node_disconnected(late, T);
        assert_eq!(previews(&drain(&mut c)), [(bounds, 0)]);
    }
}

#[test]
fn the_first_node_is_believed_where_the_two_differ() {
    let bounds = bounds_between(N0, N1, 0);
    let other = BlockBounds { min: [bounds.min[0] + 5, bounds.min[1]], ..bounds };
    let beside = BlockBounds { min: [bounds.min[0] + 20, bounds.min[1]], ..bounds };
    let taller = BlockBounds { height: bounds.height + 1, ..bounds };
    let mut c = watcher(&[N0, N1], bounds);

    // Another box at the same corner, and a preview that is not the beginning of the second's.
    assert_eq!(send(&mut c, N1, &[set(taller, 6)]), told(facade(taller, 6)));
    assert_eq!(send(&mut c, N0, &[set(bounds, 2)]), told(facade(bounds, 2)));
    assert_eq!(send(&mut c, N1, &[extend(taller, 30)]), []);
    let round = Facade { bounds, parts: [0, 128, 255, 127, 0, 255].repeat(6) };
    assert_eq!(send(&mut c, N1, &[FacadeDelta::Set(round.clone())]), []);
    assert_eq!(send(&mut c, N0, &[FacadeDelta::Remove(bounds.min)]), told(round));
    assert_eq!(send(&mut c, N1, &[FacadeDelta::Remove(bounds.min)]), told(facade(bounds, 0)));

    // A box in the way of the first's is not shown, one beside it is.
    assert_eq!(previews(&send(&mut c, N1, &[set(other, 1), set(beside, 1)])), [(other, 1), (beside, 1)]);
    assert_eq!(previews(&send(&mut c, N0, &[set(bounds, 1)])), [(bounds, 1), (other, 0)]);
    c.node_disconnected(N0, T);
    assert_eq!(previews(&drain(&mut c)), [(bounds, 0), (other, 1)]);
}

/// The nodes that are sent this preview, in order.
fn published(outputs: &[ClientOutput], parts: &[u8]) -> Vec<NodeSlot> {
    let to = |output: &ClientOutput| match output {
        ClientOutput::SendNode { node, message: ClientToNode::PublishFacade(sent) } => {
            assert_eq!(sent, parts);
            Some(*node)
        }
        _ => None,
    };
    outputs.iter().filter_map(to).collect()
}

#[test]
fn a_host_publishes_to_each_node_once_for_each_box_it_grants_and_each_change() {
    let mut c = client(1);
    c.set_world(World::plain(world_of_three()));
    let (b, parts) = (bounds_between(N0, N1, 0), SOLID.to_vec());
    for slot in [N0, N1, N2] {
        welcome(&mut c, slot, PARAMS, T);
    }
    c.set_facade(parts.clone());
    c.claim(b, 4, T);
    assert_eq!(published(&drain(&mut c), &parts), []);
    let granted = |c: &mut Client, slot, bounds| {
        c.node_received(slot, NodeToClient::Claimed { bounds }, T);
        drain(c)
    };
    assert_eq!(published(&granted(&mut c, N1, b), &parts), [N1]);
    assert_eq!(published(&granted(&mut c, N0, b), &parts), [N0]);
    c.set_facade(parts.clone());
    assert_eq!(drain(&mut c), []);

    // A node that comes back has forgotten it.
    c.node_disconnected(N0, T);
    welcome(&mut c, N0, PARAMS, T);
    assert_eq!(published(&drain(&mut c), &parts), []);
    assert_eq!(published(&granted(&mut c, N0, b), &parts), [N0]);

    // Another cap on visitors leaves the box, and with it the preview, as they are.
    c.claim(b, 5, T);
    drain(&mut c);
    for slot in [N0, N1] {
        assert_eq!(published(&granted(&mut c, slot, b), &parts), []);
    }
    // A change waits for the answer to a claim that is on its way, whatever the answer is.
    let wider = BlockBounds { size: [12, 10], ..b };
    c.claim(wider, 5, T);
    drain(&mut c);
    c.set_facade(Vec::new());
    assert_eq!(drain(&mut c), []);
    assert_eq!(published(&granted(&mut c, N0, wider), &[]), []);
    c.node_received(N1, NodeToClient::ClaimRefused { bounds: wider, reason: ClaimRefusal::Taken }, T);
    assert_eq!(published(&drain(&mut c), &[]), [N1]);
}

#[test]
fn refinement_needs_a_live_prefix_on_the_same_connection_and_is_applied_once() {
    let bounds = bounds_between(N0, N1, 0);
    let mut c = watcher(&[N0, N1], bounds);
    assert_eq!(send(&mut c, N0, &[extend(bounds, 30)]), []);
    assert_eq!(send(&mut c, N0, &[set(bounds, 6)]), told(facade(bounds, 6)));
    assert_eq!(send(&mut c, N1, &[extend(bounds, 30)]), [], "the other has sent no beginning");
    assert_eq!(send(&mut c, N0, &[extend(bounds, 31)]), []);
    for tail in [vec![0; 6], vec![]] {
        assert_eq!(send(&mut c, N0, &[FacadeDelta::Extend(bounds.min, tail)]), []);
    }
    c.node_received(N0, NodeToClient::Skyline(vec![0; 1022]), T);
    assert_eq!(drain(&mut c), []);
    assert_eq!(send(&mut c, N0, &[extend(bounds, 30)]), told(facade(bounds, 36)));
    assert_eq!(send(&mut c, N0, &[extend(bounds, 30)]), []);
    // A silhouette and its detail in one batch are told of together, or not at all if that is known.
    assert_eq!(send(&mut c, N0, &[set(bounds, 5)]), told(facade(bounds, 5)));
    assert_eq!(send(&mut c, N0, &[set(bounds, 6), extend(bounds, 30)]), told(facade(bounds, 36)));
    assert_eq!(send(&mut c, N0, &[set(bounds, 6), extend(bounds, 30)]), []);

    send(&mut c, N0, &[set(bounds, 6)]);
    c.node_disconnected(N0, T + 1);
    drain(&mut c);
    welcome(&mut c, N0, PARAMS, T + 2);
    assert!(drain(&mut c).contains(&ClientOutput::SendNode { node: N0, message: ClientToNode::WatchSkyline(32) }));
    assert_eq!(send(&mut c, N0, &[extend(bounds, 30)]), []);
}

#[test]
fn a_block_the_first_node_lists_stands_in_the_way_of_the_seconds_previews() {
    let bounds = bounds_between(N0, N1, 0);
    let other = BlockBounds { min: [bounds.min[0] + 5, bounds.min[1]], ..bounds };
    // The first sends no previews: it is from before there were any.
    let mut c = client(1);
    c.set_world(World::plain(world_of_three()));
    c.set_pose(pose_at(bounds.min[0] as f32), T);
    c.watch_skyline(32);
    c.offers.insert(challenge(N0).0, 7);
    for slot in [N0, N1] {
        welcome(&mut c, slot, PARAMS, T);
    }
    drain(&mut c);
    let host = device(2);
    let block = Block { host: host.key.public(), owner: host.id(), bounds, max_visitors: 4 };
    let blocks = |updates, gone| NodeToClient::Blocks { updates, gone };
    assert_eq!(previews(&send(&mut c, N1, &[set(other, 1)])), [(other, 1)]);
    c.node_received(N0, blocks(vec![block], vec![]), T);
    assert_eq!(previews(&drain(&mut c)), [(other, 0)]);
    // The preview of that block itself counts.
    assert_eq!(previews(&send(&mut c, N1, &[set(bounds, 1)])), [(bounds, 1)]);
    c.node_received(N0, blocks(vec![], vec![block.host]), T);
    assert_eq!(previews(&drain(&mut c)), [(other, 1)]);
    c.node_received(N0, blocks(vec![block], vec![]), T);
    assert_eq!(previews(&drain(&mut c)), [(other, 0)]);
    c.node_disconnected(N0, T);
    assert_eq!(previews(&drain(&mut c)), [(other, 1)]);
    c.leave(T);
    let mut gone = previews(&drain(&mut c));
    gone.sort_by_key(|(bounds, _)| bounds.min);
    assert_eq!(gone, [(bounds, 0), (other, 0)]);
}

#[test]
fn only_a_requested_drawing_from_a_matching_node_can_refine_the_current_preview() {
    let bounds = bounds_between(N0, N1, 0);
    let mut c = watcher(&[N0, N1], bounds);
    let bytes = drawing_first_at(N0, 2048);
    let hash = mv_proto::BlobRef::of(&bytes).unwrap().hash;
    let get = |node| ClientOutput::SendNode { node, message: ClientToNode::GetExterior(bounds.min, hash) };
    for node in [N0, N1] {
        send(&mut c, node, &[set(bounds, 1), FacadeDelta::Detail(bounds.min, hash)]);
    }
    let answer = NodeToClient::Exterior(bounds.min, bytes.clone());
    c.node_received(N0, answer.clone(), T);
    assert!(drain(&mut c).is_empty());
    c.request_exterior(bounds.min, hash, false, T);
    assert_eq!(drain(&mut c), [get(N0)]);
    c.node_received(N1, answer.clone(), T);
    c.node_received(N0, NodeToClient::Exterior(bounds.min, vec![!bytes[0]; 2048]), T);
    assert!(drain(&mut c).is_empty());
    c.request_exterior(bounds.min, hash, true, T);
    assert_eq!(drain(&mut c), [get(N1)]);
    c.node_received(N1, answer.clone(), T);
    assert_eq!(drain(&mut c), [event(ClientEvent::Exterior { bounds, hash, bytes })]);
    c.node_received(N0, answer.clone(), T);
    assert!(drain(&mut c).is_empty());
    c.request_exterior(bounds.min, hash, false, T);
    assert_eq!(drain(&mut c), [get(N0)]);
    for node in [N0, N1] {
        send(&mut c, node, &[set(bounds, 1)]);
    }
    c.node_received(N0, answer, T);
    c.request_exterior(bounds.min, hash, false, T);
    assert!(drain(&mut c).is_empty());
}

#[test]
fn a_host_sends_only_the_preview_at_an_older_node() {
    let mut c = client(1);
    c.set_world(World::plain(world_of_three()));
    let bounds = bounds_between(N0, N1, 0);
    c.offers.insert(challenge(N0).0, 1);
    for slot in [N0, N1, N2] {
        welcome(&mut c, slot, PARAMS, T);
    }
    c.set_exterior(SOLID.to_vec(), vec![5; 2048]);
    c.claim(bounds, 4, T);
    drain(&mut c);
    c.node_received(N1, NodeToClient::Claimed { bounds }, T);
    let out = drain(&mut c);
    c.node_received(N0, NodeToClient::Claimed { bounds }, T);
    assert_eq!(published(&drain(&mut c), &SOLID), [N0]);
    assert!(out.contains(&ClientOutput::SendNode {
        node: N1,
        message: ClientToNode::PublishExterior(SOLID.to_vec(), vec![5; 2048])
    }));
    let longer = Facade::EXTERIOR_BYTES + 1;
    c.set_exterior(SOLID.to_vec(), vec![5; longer]);
    assert_eq!(published(&drain(&mut c), &SOLID), [N0, N1]);
}

#[test]
fn a_node_of_version_4_is_sent_the_preview_of_a_block_with_a_longer_drawing_than_it_takes() {
    let bounds = bounds_between(N0, N1, 0);
    for (len, whole) in [(Facade::EXTERIOR_BYTES_BEFORE, vec![N0, N1]), (Facade::EXTERIOR_BYTES, vec![N1])] {
        let mut c = client(1);
        c.set_world(World::plain(world_of_three()));
        c.offers.insert(challenge(N0).0, 4);
        for slot in [N0, N1, N2] {
            welcome(&mut c, slot, PARAMS, T);
        }
        c.set_exterior(SOLID.to_vec(), vec![5; len]);
        c.claim(bounds, 4, T);
        // The first node of the district is asked first, and the other once that one has granted it.
        c.node_received(N1, NodeToClient::Claimed { bounds }, T);
        c.node_received(N0, NodeToClient::Claimed { bounds }, T);
        let out = drain(&mut c);
        let drawn = |node| ClientOutput::SendNode {
            node,
            message: ClientToNode::PublishExterior(SOLID.to_vec(), vec![5; len]),
        };
        let with = [N0, N1].into_iter().filter(|node| out.contains(&drawn(*node))).collect::<Vec<_>>();
        assert_eq!(with, whole, "{len}");
        let bare = [N0, N1].into_iter().filter(|node| !whole.contains(node)).collect::<Vec<_>>();
        assert_eq!(published(&out, &SOLID), bare, "{len}");
    }
}

/// The fetches among these outputs: their numbers, the slot of the node, and whether its cache is asked.
fn fetches(outputs: &[ClientOutput]) -> Vec<(u32, NodeSlot, bool)> {
    let of = |output: &ClientOutput| match output {
        ClientOutput::FetchExterior { fetch, node, cache, .. } => {
            let slot = [N0, N1, N2].into_iter().find(|slot| challenge(*slot).0 == *node).unwrap();
            Some((*fetch, slot, cache.is_some()))
        }
        _ => None,
    };
    outputs.iter().filter_map(of).collect()
}

/// A drawing of this length that this node is asked for before the other, of N0 and N1.
fn drawing_first_at(first: NodeSlot, len: usize) -> Vec<u8> {
    let nodes = [N0, N1].map(|slot| challenge(slot).0);
    let at_first = |bytes: &Vec<u8>| {
        mv_proto::avatar_nodes(&mv_proto::BlobRef::of(bytes).unwrap().hash, &nodes)[0] == challenge(first).0
    };
    (0..=255).map(|byte| vec![byte; len]).find(at_first).unwrap()
}

#[test]
fn a_drawing_is_looked_for_at_the_cache_the_node_the_other_node_and_then_on_a_connection() {
    let bounds = bounds_between(N0, N1, 0);
    let bytes = drawing_first_at(N0, Facade::EXTERIOR_BYTES);
    let hash = mv_proto::BlobRef::of(&bytes).unwrap().hash;
    let told = |c: &mut Client| {
        for node in [N0, N1] {
            send(c, node, &[set(bounds, 1), FacadeDelta::Drawing(bounds.min, hash, bytes.len() as u32)]);
        }
        drain(c);
    };
    let mut c = watcher(&[N0, N1], bounds);
    // A node that holds no avatar files may have a cache of drawings all the same.
    let address = Some("https://files.example".to_owned());
    c.node_received(N0, NodeToClient::Avatars(mv_proto::NodeAvatars { holds: false, address }), T);
    told(&mut c);
    let came = event(ClientEvent::Exterior { bounds, hash, bytes: bytes.clone() });

    // It is right at the first place.
    c.request_exterior(bounds.min, hash, false, T);
    let asked = fetches(&drain(&mut c));
    assert_eq!(asked[..], [(1, N0, true)]);
    c.exterior_fetched(1, 200, &bytes, T);
    assert_eq!(drain(&mut c), std::slice::from_ref(&came));
    c.exterior_fetched(1, 200, &bytes, T);
    assert!(drain(&mut c).is_empty());

    // One after the other fails: the cache has none, the node other bytes, the other node no answer.
    c.request_exterior(bounds.min, hash, false, T);
    for (number, place, status, body) in
        [(2, (N0, true), 404, vec![]), (3, (N0, false), 200, vec![!bytes[0]; bytes.len()]), (4, (N1, false), 0, vec![])]
    {
        assert_eq!(fetches(&drain(&mut c)), [(number, place.0, place.1)]);
        c.exterior_fetched(number, status, &body, T);
    }
    let get = |node| ClientOutput::SendNode { node, message: ClientToNode::GetExterior(bounds.min, hash) };
    assert_eq!(drain(&mut c), [get(N0)]);
    c.node_received(N0, NodeToClient::Exterior(bounds.min, bytes.clone()), T);
    assert_eq!(drain(&mut c), [came]);

    // The two that failed rest, and the cache, which only lacked it, does not. Asking again gives it up.
    c.request_exterior(bounds.min, hash, false, T + 1);
    assert_eq!(fetches(&drain(&mut c)), [(5, N0, true)]);
    c.request_exterior(bounds.min, hash, true, T + 2);
    assert_eq!(drain(&mut c), [get(N1)]);
    c.exterior_fetched(5, 200, &bytes, T + 3);
    assert!(drain(&mut c).is_empty());

    // A building that has changed is not told of, and not looked for any further.
    let mut c = watcher(&[N0, N1], bounds);
    told(&mut c);
    c.request_exterior(bounds.min, hash, false, T);
    assert_eq!(fetches(&drain(&mut c)), [(1, N0, false)]);
    for node in [N0, N1] {
        send(&mut c, node, &[set(bounds, 1)]);
    }
    drain(&mut c);
    c.exterior_fetched(1, 200, &bytes, T);
    c.request_exterior(bounds.min, hash, false, T);
    assert!(drain(&mut c).is_empty());
}

#[test]
fn a_node_that_says_a_wrong_length_of_a_drawing_leaves_the_places_to_others() {
    let bounds = bounds_between(N0, N1, 0);
    let bytes = vec![5; 3000];
    let hash = mv_proto::BlobRef::of(&bytes).unwrap().hash;
    let mut c = watcher(&[N0], bounds);
    send(&mut c, N0, &[set(bounds, 1), FacadeDelta::Drawing(bounds.min, hash, 2999)]);
    drain(&mut c);
    c.request_exterior(bounds.min, hash, false, T);
    c.exterior_fetched(1, 200, &bytes, T);
    drain(&mut c);
    c.request_exterior(bounds.min, hash, false, T);
    assert_eq!(fetches(&drain(&mut c)), [(2, N0, false)]);
    // One no drawing can have is not taken for one at all.
    let mut c = watcher(&[N0], bounds);
    let too_long = Facade::EXTERIOR_BYTES as u32 + 1;
    send(&mut c, N0, &[set(bounds, 1), FacadeDelta::Drawing(bounds.min, hash, too_long)]);
    c.request_exterior(bounds.min, hash, false, T);
    assert!(fetches(&drain(&mut c)).is_empty());
}

#[test]
fn a_cache_that_could_not_get_one_drawing_is_asked_for_the_next() {
    let bounds = bounds_between(N0, N1, 0);
    let other = BlockBounds { min: [bounds.min[0] + 40, bounds.min[1]], ..bounds };
    // What the cache answers, and whether that is about the one drawing only.
    for (status, one_drawing) in [(502, true), (503, true), (0, false), (429, false)] {
        let mut c = watcher(&[N0], bounds);
        let address = Some("https://files.example".to_owned());
        c.node_received(N0, NodeToClient::Avatars(mv_proto::NodeAvatars { holds: true, address }), T);
        let bytes = [vec![5; 3000], vec![6; 3000]];
        let hashes = bytes.each_ref().map(|bytes| mv_proto::BlobRef::of(bytes).unwrap().hash);
        for (bounds, hash) in [bounds, other].into_iter().zip(hashes) {
            send(&mut c, N0, &[set(bounds, 1), FacadeDelta::Drawing(bounds.min, hash, 3000)]);
        }
        drain(&mut c);
        c.request_exterior(bounds.min, hashes[0], false, T);
        assert_eq!(fetches(&drain(&mut c)), [(1, N0, true)]);
        c.exterior_fetched(1, status, &[], T);
        assert_eq!(fetches(&drain(&mut c)), [(2, N0, false)]);
        c.exterior_fetched(2, 200, &bytes[0], T);
        drain(&mut c);
        c.request_exterior(other.min, hashes[1], false, T);
        assert_eq!(fetches(&drain(&mut c)), [(3, N0, one_drawing)], "{status}");
    }
}

#[test]
fn the_two_nodes_of_a_block_share_the_first_requests_for_drawings() {
    let bounds = bounds_between(N0, N1, 0);
    for first in [N0, N1] {
        let bytes = drawing_first_at(first, 3000);
        let hash = mv_proto::BlobRef::of(&bytes).unwrap().hash;
        let mut c = watcher(&[N0, N1], bounds);
        for node in [N0, N1] {
            send(&mut c, node, &[set(bounds, 1), FacadeDelta::Drawing(bounds.min, hash, 3000)]);
        }
        drain(&mut c);
        c.request_exterior(bounds.min, hash, false, T);
        assert_eq!(fetches(&drain(&mut c)), [(1, first, false)]);
    }
}

#[test]
fn a_drawing_that_comes_late_on_a_connection_is_told_of_and_what_was_asked_for_since_is_asked_for_again() {
    let bounds = bounds_between(N0, N1, 0);
    let other = BlockBounds { min: [bounds.min[0] + 40, bounds.min[1]], ..bounds };
    let mut c = watcher(&[N0], bounds);
    let drawings = [(bounds, vec![5; 2048]), (other, vec![6; 2048])];
    let names = drawings.each_ref().map(|(_, bytes)| mv_proto::BlobRef::of(bytes).unwrap().hash);
    for ((bounds, _), hash) in drawings.iter().zip(names) {
        send(&mut c, N0, &[set(*bounds, 1), FacadeDelta::Detail(bounds.min, hash)]);
    }
    drain(&mut c);
    let get = |of: usize| ClientOutput::SendNode {
        node: N0,
        message: ClientToNode::GetExterior(drawings[of].0.min, names[of]),
    };
    let answer = |of: usize| NodeToClient::Exterior(drawings[of].0.min, drawings[of].1.clone());
    let came = |of: usize| {
        let (bounds, bytes) = drawings[of].clone();
        event(ClientEvent::Exterior { bounds, hash: names[of], bytes })
    };
    // Whoever asked for the first has given up on it and gone on to the second, of which the node takes no note.
    c.request_exterior(bounds.min, names[0], false, T);
    c.request_exterior(other.min, names[1], false, T + 12_000);
    assert_eq!(drain(&mut c), [get(0), get(1)]);
    c.node_received(N0, answer(0), T + 15_000);
    assert_eq!(drain(&mut c), [get(1), came(0)]);
    c.node_received(N0, answer(1), T + 16_000);
    assert_eq!(drain(&mut c), [came(1)]);
    // Each answers one request.
    c.node_received(N0, answer(0), T + 16_000);
    assert!(drain(&mut c).is_empty());
    // A building that has changed is not asked for again.
    c.request_exterior(bounds.min, names[0], false, T + 17_000);
    c.request_exterior(other.min, names[1], false, T + 29_000);
    send(&mut c, N0, &[set(other, 1)]);
    drain(&mut c);
    c.node_received(N0, answer(0), T + 30_000);
    assert_eq!(drain(&mut c), [came(0)]);
}
