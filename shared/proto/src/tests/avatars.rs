use super::*;

fn node(byte: u8) -> NodeId {
    NodeId(Bytes32([byte; 32]))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[test]
fn the_messages_for_avatar_files_keep_their_indices_and_a_part_fits_a_message() {
    let file = BlobRef { hash: [7; 32], len: MAX_AVATAR_LEN };
    let offer = ClientToNode::AvatarOffer(Some(file));
    assert_eq!((offer.encode()[..2].to_vec(), offer.encode().len()), (vec![21, 1], 37));
    assert_eq!(ClientToNode::decode(&offer.encode()), Ok(offer));
    assert_eq!(ClientToNode::AvatarOffer(None).encode(), [21, 0]);

    let last = avatar_parts(file) - 1;
    let part = ClientToNode::AvatarPart { hash: file.hash, index: last as u8, bytes: vec![9; BLOB_CHUNK_LEN] };
    assert_eq!((part.encode()[0], part.encode().len()), (22, BLOB_CHUNK_LEN + 37));
    assert!(part.encode().len() <= MAX_NODE_MESSAGE_LEN);
    assert_eq!(ClientToNode::decode(&part.encode()), Ok(part));

    assert_eq!(NodeToClient::Avatars(NodeAvatars::default()).encode(), [25, 0, 0]);
    let told = NodeAvatars { holds: true, address: Some("https://avatars.example.com".into()) };
    let told = NodeToClient::Avatars(told);
    assert_eq!(told.encode()[..3], [25, 1, 1]);
    assert_eq!(NodeToClient::decode(&told.encode()), Ok(told));

    use AvatarRefusal::*;
    let refused = [HoldsNone, Length, TooOften, Busy, Mismatch].map(AvatarAnswer::Refused);
    for (place, answer) in [AvatarAnswer::Send, AvatarAnswer::Have].into_iter().chain(refused).enumerate() {
        let message = NodeToClient::AvatarAnswer { hash: [3; 32], answer };
        let encoded = message.encode();
        assert_eq!(encoded[0], 26);
        assert_eq!(encoded[33..], if place < 2 { vec![place as u8] } else { vec![2, place as u8 - 2] });
        assert_eq!(NodeToClient::decode(&encoded), Ok(message));
    }
}

#[test]
fn a_file_has_one_path_and_no_other_is_read_as_one() {
    let hash = *blake3::hash(b"hello").as_bytes();
    let path = avatar_path(&hash);
    assert_eq!(path, "/avatars/ea8f163db38682925e4491c5e58d4bb3506ef8c14eb78a86e908c5624a67200f.bin");
    assert_eq!(avatar_from_path(&path), Some(hash));
    let name = hex(&hash);
    for other in [
        format!("/avatars/{name}"),
        format!("/avatars/{name}.bin?again=1"),
        format!("/avatars/{name}.bin/"),
        format!("/avatars/{}.bin", name.to_uppercase()),
        format!("/avatars/{}.bin", &name[1..]),
        format!("/avatars/0{name}.bin"),
        format!("/avatars//{name}.bin"),
        format!("/avatarsx/{name}.bin"),
        format!("avatars/{name}.bin"),
        format!("/avatars/{}.bin", name.replace('e', "g")),
        format!("/avatars/{}é.bin", &name[2..]),
        "/avatars".into(),
        "/avatars/".into(),
        "/".into(),
    ] {
        assert_eq!(avatar_from_path(&other), None, "{other}");
    }
}

#[test]
fn a_file_is_1_byte_to_256_kib_in_parts_of_16_kib() {
    assert_eq!(MAX_AVATAR_LEN, 262_144);
    let of = |len| BlobRef { hash: [0; 32], len };
    assert_eq!([0, 1, MAX_AVATAR_LEN, MAX_AVATAR_LEN + 1].map(is_avatar_len), [false, true, true, false]);
    assert_eq!([1, 16_384, 16_385, 186_000, MAX_AVATAR_LEN].map(|len| avatar_parts(of(len))), [1, 1, 2, 12, 16]);
}

#[test]
fn fixed_nodes_and_a_fixed_file_give_the_key_the_hashes_and_the_order_that_avatar_nodes_documents() {
    // The steps of `avatar_nodes` as its docs give them, written out the way another implementation would.
    let key = blake3::derive_key("mv/avatar-holder/v1", &[]);
    let name = *blake3::hash(b"hello").as_bytes();
    let hash = |byte: u8| {
        let input = [[byte; 32], name].concat();
        hex(blake3::keyed_hash(&key, &input).as_bytes())
    };
    let docs = include_str!("../avatars.rs");
    let documented = |what: &str, value: &str| {
        let row = format!("/// | {what} | `{value}` |");
        assert!(docs.contains(&row), "the docs of `avatar_nodes` lack the row {row}");
    };
    documented("the file's name", &hex(&name));
    documented("the key", &hex(&key));
    for byte in 1..=4 {
        documented(&format!("the hash of node `0{byte}`"), &hash(byte));
    }
    let mut ranked: Vec<u8> = (1..=4).collect();
    ranked.sort_by_key(|byte| std::cmp::Reverse(hash(*byte)));
    let order =
        format!("Of the four, node `0{}` is the first for the file, and `0{}` the second.", ranked[0], ranked[1]);
    assert!(docs.contains(&order), "the docs of `avatar_nodes` lack: {order}");
    let nodes: Vec<NodeId> = (1..=4).map(node).collect();
    assert_eq!(avatar_nodes(&name, &nodes), [node(ranked[0]), node(ranked[1])]);
}

#[test]
fn the_nodes_of_a_file_do_not_depend_on_the_order_of_the_list_and_files_are_spread_over_all() {
    let nodes: Vec<NodeId> = (1..=5).map(node).collect();
    let mut backwards = nodes.clone();
    backwards.reverse();
    let mut firsts = std::collections::BTreeMap::new();
    for file in 0..1000u32 {
        let name = *blake3::hash(&file.to_le_bytes()).as_bytes();
        let both = avatar_nodes(&name, &nodes);
        assert_eq!(both.len(), 2);
        assert_eq!(avatar_nodes(&name, &backwards), both);
        *firsts.entry(both[0]).or_insert(0) += 1;
        // One node fewer, whichever, leaves at least one of the two, and the second takes the place of the first.
        for away in &nodes {
            let fewer: Vec<NodeId> = nodes.iter().copied().filter(|node| node != away).collect();
            let left = avatar_nodes(&name, &fewer);
            assert_eq!(left[0], if *away == both[0] { both[1] } else { both[0] });
        }
    }
    assert!(firsts.len() == 5 && firsts.values().all(|count| (130..=270).contains(count)), "{firsts:?}");
    let name = [1; 32];
    assert_eq!(avatar_nodes(&name, &[]), []);
    assert_eq!(avatar_nodes(&name, &nodes[..1]), nodes[..1]);
    assert_eq!(avatar_nodes(&name, &[nodes[0], nodes[0]]), nodes[..1]);
}

#[test]
fn the_nodes_of_an_area_hold_no_avatar_files() {
    let nodes: Vec<NodeId> = (1..=6).map(node).collect();
    let area = Area {
        name: "harbour".into(),
        first: District { x: 2, z: 0 },
        last: District { x: 5, z: 3 },
        nodes: nodes[..3].to_vec(),
        rules: GroundRules::OPEN,
    };
    let world = World::new(nodes.clone(), vec![area]).unwrap();
    for file in 0..50u32 {
        let name = *blake3::hash(&file.to_le_bytes()).as_bytes();
        assert_eq!(world.avatar_nodes(&name), avatar_nodes(&name, &nodes[3..]));
        assert_eq!(World::plain(nodes.clone()).avatar_nodes(&name), avatar_nodes(&name, &nodes));
    }
}

#[test]
fn the_address_of_a_cache_is_https_and_has_no_login_query_or_fragment() {
    let longest = format!("https://{}", "a".repeat(MAX_AVATAR_ADDRESS_LEN - 8));
    for good in ["https://avatars.example.com", "https://a.example:8443/of/world", "https://[::1]:8443", &longest] {
        assert!(is_avatar_address(good), "{good}");
    }
    let wrong = [
        "",
        "https://",
        "https:///a",
        "http://avatars.example.com",
        "wss://avatars.example.com",
        "https://me:secret@avatars.example.com",
        "https://me@avatars.example.com",
        "https://avatars.example.com/",
        "https://avatars.example.com?a=b",
        "https://avatars.example.com/a#b",
        "https://avatars.example.com/a b",
        "https://avatars.example.com/a\nb",
        &(longest.clone() + "a"),
    ];
    for address in wrong {
        assert!(!is_avatar_address(address), "{address}");
    }
}
