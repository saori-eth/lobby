//! Content over the whole stack: a hosting bot serves the scene it was handed in memory, and the bots
//! that visit its block fetch it over real WebRTC links on 127.0.0.1.
//!
//! Each test writes the files of its program itself and works out by hand, from what it wrote, the
//! manifest a host publishes for them. So what a visitor ends up holding is checked against the files.

mod common;

use std::time::Duration;

use common::*;
use mv_bot::{BotEvent, BotHandle, MemoryScene, Movement};
use mv_content::{Progress, SceneStatus, SceneView};
use mv_proto::{BLOB_CHUNK_LEN, BlobRef, Manifest, ProgramFile};

// A program of four files: its main file draws two pillars and a lamp, each from a file of its own, and
// a large file rides along. A bot runs none of it, and the files are a program all the same, so that the
// cases of a host that does run it can be given the same bytes.
const MAIN: &[u8] = concat!(
    "// two pillars and a lamp\n",
    "import { pillar } from './pillar.js';\n",
    "import { lamp } from './parts/lamp.js';\n",
    "export function outside(mesh) {\n",
    "  mesh.push(-3, 0, -3);\n",
    "  pillar(mesh);\n",
    "  mesh.pop();\n",
    "  mesh.push(3, 0, -3);\n",
    "  pillar(mesh);\n",
    "  mesh.pop();\n",
    "  lamp(mesh);\n",
    "}\n"
)
.as_bytes();
const PILLAR: &[u8] = b"// a pillar\nexport function pillar(mesh) {\n  mesh.box(0, 1.5, 0, 0.5, 3, 0.5);\n}\n";
const LAMP: &[u8] = b"// a lamp\nexport function lamp(mesh) {\n  mesh.rod([0, 0, 0], [0, 2, 0], 0.5, 0xffc040);\n}\n";
const BRIGHTER_LAMP: &[u8] = concat!(
    "// a brighter lamp\n",
    "export function lamp(mesh) {\n",
    "  mesh.rod([0, 0, 0], [0, 2, 0], 0.5, { colour: 0xffc040, kind: 'glow' });\n",
    "}\n"
)
.as_bytes();

/// A scene as a host publishes it: its manifest, the manifest's bytes and name, and the bytes of every
/// blob in the manifest's order.
struct Expected {
    manifest: Manifest,
    encoded: Vec<u8>,
    name: BlobRef,
    blobs: Vec<Vec<u8>>,
}

impl Expected {
    /// The bytes of all the blobs the manifest lists, added up.
    fn len(&self) -> u64 {
        self.blobs.iter().map(|blob| blob.len() as u64).sum()
    }

    /// How a visitor that holds all of it shows the scene of `host`.
    fn complete(&self, host: &BotHandle) -> Vec<SceneView> {
        let blobs = self.blobs.len() as u32;
        let progress = Progress { blobs, blobs_total: blobs, bytes: self.len(), bytes_total: self.len() };
        let status = SceneStatus::Complete;
        vec![SceneView { host: host.key(), manifest: self.name, status, stalled: false, progress }]
    }

    /// The scene as a bot is handed it: the manifest and every blob it lists.
    fn in_memory(&self) -> MemoryScene {
        MemoryScene { manifest: self.manifest.clone(), blobs: self.blobs.clone() }
    }

    /// The scene as a bot that holds the blobs of the scene in force is handed it: the manifest and
    /// only the blobs at `places` of it.
    fn in_memory_with_only(&self, places: &[usize]) -> MemoryScene {
        let blobs = places.iter().map(|place| self.blobs[*place].clone()).collect();
        MemoryScene { manifest: self.manifest.clone(), blobs }
    }
}

/// The scene of the program whose lamp is the file `lamp` and whose large file is `big`, for the block
/// of a bot made with [`hosting_at`], which is ten metres on a side and five high.
///
/// The manifest is written out by hand: the files in the order of their paths' bytes, the blobs in the
/// order in which those files first name them, and the main file by its place among the files.
fn scene_of(lamp: &[u8], big: &[u8]) -> Expected {
    let blobs = vec![MAIN.to_vec(), big.to_vec(), lamp.to_vec(), PILLAR.to_vec()];
    let file = |path: &str, blob| ProgramFile { path: path.to_owned(), blob };
    let manifest = Manifest {
        size: [10, 5, 10],
        blobs: blobs.iter().map(|blob| BlobRef::of(blob).expect("a blob of an allowed length")).collect(),
        files: vec![file("main.js", 0), file("parts/big.bin", 1), file("parts/lamp.js", 2), file("pillar.js", 3)],
        main: 0,
    };
    let encoded = manifest.encode().expect("a valid manifest");
    let name = BlobRef::of(&encoded).expect("a manifest is a blob");
    Expected { manifest, encoded, name, blobs }
}

/// Where the large file and the lamp are among a scene's blobs.
const BIG: usize = 1;
const THE_LAMP: usize = 2;

/// Several hundred KiB that are not a whole number of chunks.
fn big_blob(seed: u64) -> Vec<u8> {
    noise(seed, 43 * BLOB_CHUNK_LEN + 123)
}

/// What each bot shows of content, one line a bot, after what `describe` says of it.
fn describe_content(bots: &[&BotHandle]) -> String {
    let content = bots.iter().map(|bot| {
        let stats = bot.stats();
        format!(
            "bot {} content: scene {:?} loads {} | sent {} scenes, serving {} | scenes {:?} known {} complete {} \
             refused {} | blob bytes out {} in {} refused sends {}\n",
            bot.index(),
            bot.scene().map(|scene| short_name(&scene)),
            stats.scene_loads,
            stats.scenes_sent,
            stats.serving_now,
            bot.scenes()
                .iter()
                .map(|scene| format!("{} {:?} {:?}", short_name(&scene.manifest), scene.status, scene.progress))
                .collect::<Vec<_>>(),
            stats.scenes_known,
            stats.scenes_complete,
            stats.scenes_refused,
            stats.blob_bytes_sent,
            stats.blob_bytes_received,
            stats.blob_sends_refused,
        )
    });
    describe(bots) + &content.collect::<String>()
}

/// The first four bytes of a blob's name, in hex.
fn short_name(blob: &BlobRef) -> String {
    blob.hash[..4].iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Checks that `bot` holds the manifest and every blob of `expected`, byte for byte.
async fn holds_all_of(bot: &BotHandle, expected: &Expected) {
    assert_eq!(bot.blob(expected.name.hash).await.as_ref(), Some(&expected.encoded), "the manifest's bytes");
    assert_eq!(Manifest::decode(&expected.encoded), Ok(expected.manifest.clone()));
    for (blob, bytes) in expected.manifest.blobs.iter().zip(&expected.blobs) {
        let held = bot.blob(blob.hash).await;
        assert!(held.as_ref() == Some(bytes), "blob {} of {} bytes is not held as it is", short_name(blob), blob.len);
    }
}

/// What `bot`'s log says of scenes, oldest first.
fn scene_log(bot: &BotHandle) -> Vec<BotEvent> {
    let about_a_scene = |event: &BotEvent| {
        matches!(
            event,
            BotEvent::SceneLoaded { .. }
                | BotEvent::SceneKnown { .. }
                | BotEvent::SceneComplete { .. }
                | BotEvent::SceneRefused { .. }
                | BotEvent::SceneStalled { .. }
                | BotEvent::SceneGone { .. }
        )
    };
    bot.log().into_iter().map(|entry| entry.event).filter(about_a_scene).collect()
}

/// A host that stands at 30, 30 in a block of ten metres on a side and serves `scene` from the start,
/// and a guest that stands inside the block and may ask to visit it again after 20 ms.
async fn host_and_guest(node: &mv_node::NodeHandle, seed: u64, scene: &Expected) -> (BotHandle, BotHandle) {
    let nodes = [addr_of(node)];
    let mut config = hosting_at(&nodes, seed, 0, [30.0, 30.0], 16);
    config.scene = Some(scene.in_memory());
    let host = start(config).await;
    let mut config = standing(&nodes, seed, 1, [28.0, 30.0]);
    config.client.visit_retry_ms = 20;
    (host, start(config).await)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_visitor_ends_up_holding_exactly_the_scenes_manifest_and_every_blob_and_a_bystander_nothing() {
    let node = start_node(1).await;
    let expected = scene_of(LAMP, &big_blob(1));
    assert!(expected.blobs[BIG].len() > 512 * 1024, "one blob of several hundred KiB");
    let (host, guest) = host_and_guest(&node, 4000, &expected).await;
    // 20 m from the box: near enough to join the host, too far to visit its block.
    let bystander = start(standing(&[addr_of(&node)], 4000, 2, [30.0, 5.0])).await;
    let all = [&host, &guest, &bystander];

    assert_eq!(host.scene(), Some(expected.name), "the host serves the scene it was started with");
    let took = until(
        "the guest holds the whole scene and all three have joined each other",
        || guest.scenes() == expected.complete(&host) && all_joined_each_other(&all),
        || describe_content(&all),
    )
    .await;
    println!("a visitor held a scene of {} bytes {} after it was looked for", expected.len(), ms(took));

    // Byte for byte what the files hold, the host's own copy and the guest's.
    holds_all_of(&host, &expected).await;
    holds_all_of(&guest, &expected).await;

    // What crossed the link is the scene and the little it takes to ask for it and to check it: the name of
    // each chunk of the large blob, and a few bytes before each chunk.
    until(
        "the host has counted what the guest received",
        || host.stats().blob_bytes_sent == guest.stats().blob_bytes_received,
        || describe_content(&all),
    )
    .await;
    let (served, fetched) = (host.stats(), guest.stats());
    let scene_len = expected.len() + expected.encoded.len() as u64;
    assert!(fetched.blob_bytes_received > scene_len, "{} of {scene_len}", fetched.blob_bytes_received);
    assert!(fetched.blob_bytes_received < scene_len + 4096, "{} for {scene_len}", fetched.blob_bytes_received);
    assert_eq!(fetched.blob_bytes_sent, served.blob_bytes_received, "the guest's requests");
    assert!((1..1024).contains(&fetched.blob_bytes_sent), "{} bytes of requests", fetched.blob_bytes_sent);
    assert_eq!((served.blob_sends_refused, fetched.blob_sends_refused), (0, 0));
    assert_eq!((served.scene_loads, served.scenes_sent, served.serving_now), (1, 1, 1));
    assert_eq!((fetched.scenes_known, fetched.scenes_complete, fetched.scenes_refused), (1, 1, 0));
    assert_eq!((fetched.scenes_sent, fetched.serving_now), (0, 0), "the guest hosts nothing");
    assert_eq!(scene_log(&host), [BotEvent::SceneLoaded { manifest: expected.name }]);
    assert_eq!(
        scene_log(&guest),
        [
            BotEvent::SceneKnown { host: host.key(), manifest: expected.name },
            BotEvent::SceneComplete { host: host.key() }
        ]
    );

    // The bystander is joined to the host and is no visitor: it is named no scene, asks for nothing and is
    // sent nothing, for as long as it stands there.
    let nothing_for_the_bystander = || {
        let stats = bystander.stats();
        bystander.visits().is_empty()
            && bystander.scenes().is_empty()
            && bystander.joined().iter().any(|peer| peer.peer == host.key())
            && (stats.blob_bytes_received, stats.blob_bytes_sent, stats.scenes_known) == (0, 0, 0)
            && host.stats().scenes_sent == 1
            && host.stats().blob_bytes_sent == served.blob_bytes_sent
    };
    stays("a bot that is no visitor gets nothing", Duration::from_secs(2), nothing_for_the_bystander, || {
        describe_content(&all)
    })
    .await;
    assert_eq!(bystander.blob(expected.name.hash).await, None);
    assert_eq!(bystander.blob(expected.manifest.blobs[BIG].hash).await, None);
    assert_eq!(scene_log(&bystander), []);
    for bot in all {
        assert_eq!(bot.stats().left, 0, "nobody's link was closed on the way");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_new_scene_reaches_the_visitor_which_fetches_only_what_changed() {
    let node = start_node(2).await;
    let big = big_blob(2);
    let first = scene_of(LAMP, &big);
    let (host, guest) = host_and_guest(&node, 4100, &first).await;
    let both = [&host, &guest];
    until("the guest holds the first scene", || guest.scenes() == first.complete(&host), || describe_content(&both))
        .await;
    let before = guest.stats();

    // The lamp's file is rewritten. The main file, the pillar and the large file stay as they are, and
    // the host is not handed them again: it holds them from the scene in force.
    let second = scene_of(BRIGHTER_LAMP, &big);
    assert_ne!(second.name, first.name);
    for same in [0, BIG, 3] {
        assert_eq!(second.manifest.blobs[same], first.manifest.blobs[same]);
    }
    let handed = std::time::Instant::now();
    let put = host.set_scene(second.in_memory_with_only(&[THE_LAMP])).await;
    assert_eq!(put.ok(), Some(second.name));
    assert_eq!(host.scene(), Some(second.name), "the handle shows the scene once it is put");
    until("the guest holds the new scene", || guest.scenes() == second.complete(&host), || describe_content(&both))
        .await;
    println!("a new scene had reached the visitor {} after the host was handed it", ms(handed.elapsed()));
    holds_all_of(&host, &second).await;
    holds_all_of(&guest, &second).await;

    // Only the new manifest and the new file were fetched: far less than one chunk, with the large blob
    // 43 chunks long.
    let after = guest.stats();
    let fetched = after.blob_bytes_received - before.blob_bytes_received;
    let changed = (second.encoded.len() + BRIGHTER_LAMP.len()) as u64;
    assert!(fetched >= changed, "{fetched} bytes fetched for {changed} that changed");
    assert!(fetched < 2 * changed + 1024, "{fetched} bytes fetched for {changed} that changed");
    assert!(fetched < BLOB_CHUNK_LEN as u64);
    assert_eq!(after.scenes_refused, 0);
    assert_eq!(after.left, 0, "the link stayed open through the change");
    assert_eq!(host.stats().scene_loads, 2);

    // The guest was told of the first scene and then of the second, and of no scene gone in between.
    assert_eq!(
        scene_log(&guest),
        [
            BotEvent::SceneKnown { host: host.key(), manifest: first.name },
            BotEvent::SceneComplete { host: host.key() },
            BotEvent::SceneKnown { host: host.key(), manifest: second.name },
            BotEvent::SceneComplete { host: host.key() }
        ]
    );
    assert_eq!(
        scene_log(&host),
        [BotEvent::SceneLoaded { manifest: first.name }, BotEvent::SceneLoaded { manifest: second.name }]
    );

    // The same scene handed over once more is the scene in force: nothing is counted, logged or sent.
    assert_eq!(host.set_scene(second.in_memory()).await.ok(), Some(second.name));
    stays(
        "a scene that is in force already changes nothing",
        Duration::from_secs(1),
        || {
            let stats = host.stats();
            (stats.scene_loads, stats.scenes_sent) == (2, 2) && guest.stats().scenes_known == 2
        },
        || describe_content(&both),
    )
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_visitor_that_leaves_and_comes_back_fetches_nothing_it_already_holds() {
    let node = start_node(3).await;
    let expected = scene_of(LAMP, &big_blob(3));
    let (host, guest) = host_and_guest(&node, 4200, &expected).await;
    let both = [&host, &guest];
    until("the guest holds the scene", || guest.scenes() == expected.complete(&host), || describe_content(&both)).await;
    until(
        "the host has counted what the guest received",
        || host.stats().blob_bytes_sent == guest.stats().blob_bytes_received,
        || describe_content(&both),
    )
    .await;
    let (served, fetched) = (host.stats(), guest.stats());
    let blob_bytes = |bot: &BotHandle| (bot.stats().blob_bytes_sent, bot.stats().blob_bytes_received);

    // Out of the block, to where the guest still sees it and stays linked to the host: the visit is over
    // and so is the scene. What was fetched is kept.
    guest.set_movement(Movement::Stand { at: [30.0, 5.0] });
    until(
        "the visit is over and the scene with it",
        || guest.visits().is_empty() && guest.scenes().is_empty() && host.visitors().is_empty(),
        || describe_content(&both),
    )
    .await;
    assert_eq!(scene_log(&guest).last(), Some(&BotEvent::SceneGone { host: host.key() }));
    assert_eq!(guest.stats().left, 0, "the link outlived the visit");
    assert_eq!(host.stats().serving_now, 0);
    holds_all_of(&guest, &expected).await;

    // Back in. The scene is whole at once, and not a byte crosses the blob channel either way.
    guest.set_movement(Movement::Stand { at: [28.0, 30.0] });
    until("the guest holds the scene again", || guest.scenes() == expected.complete(&host), || describe_content(&both))
        .await;
    assert_eq!(blob_bytes(&guest), (fetched.blob_bytes_sent, fetched.blob_bytes_received));
    assert_eq!(blob_bytes(&host), (served.blob_bytes_sent, served.blob_bytes_received));
    assert_eq!((guest.stats().scenes_known, guest.stats().scenes_complete), (2, 2));
    until("the host has named its scene a second time", || host.stats().scenes_sent == 2, || describe_content(&both))
        .await;

    // And away so far that the link to the host is closed, and back: a new link, the scene named anew, and
    // still nothing to fetch.
    guest.set_movement(Movement::Stand { at: [630.0, 30.0] });
    until(
        "host and guest have left each other",
        || {
            both.iter().all(|bot| bot.stats().introduced_now == 0 && bot.peers().is_empty())
                && guest.scenes().is_empty()
        },
        || describe_content(&both),
    )
    .await;
    guest.set_movement(Movement::Stand { at: [28.0, 30.0] });
    until(
        "the guest holds the scene over a new link",
        || guest.scenes() == expected.complete(&host) && all_joined_each_other(&both),
        || describe_content(&both),
    )
    .await;
    assert!(guest.stats().joined >= 2, "the link was not a new one");
    assert_eq!(blob_bytes(&guest), (fetched.blob_bytes_sent, fetched.blob_bytes_received));
    assert_eq!(blob_bytes(&host), (served.blob_bytes_sent, served.blob_bytes_received));
    assert_eq!((guest.stats().scenes_known, guest.stats().scenes_complete, guest.stats().scenes_refused), (3, 3, 0));
    holds_all_of(&guest, &expected).await;
    assert_eq!((guest.stats().blob_sends_refused, host.stats().blob_sends_refused), (0, 0));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_scene_that_is_not_taken_leaves_the_last_good_scene_until_one_is() {
    let node = start_node(4).await;
    let big = big_blob(4);
    let good = scene_of(LAMP, &big);
    let (host, guest) = host_and_guest(&node, 4300, &good).await;
    let both = [&host, &guest];
    until("the guest holds the scene", || guest.scenes() == good.complete(&host), || describe_content(&both)).await;

    // Three scenes that cannot be served. One lists a file the host is not handed and does not hold.
    let mended = scene_of(BRIGHTER_LAMP, &big);
    let said = |put: std::io::Result<BlobRef>| put.expect_err("the scene cannot be served").to_string();
    let lamp_missing = host.set_scene(mended.in_memory_with_only(&[])).await;
    assert_eq!(said(lamp_missing), "blob 2 of the manifest was not given and is not held");
    // One comes with bytes its manifest does not list.
    let mut with_more = mended.in_memory();
    with_more.blobs.push(b"not a file of the program".to_vec());
    assert_eq!(said(host.set_scene(with_more).await), "blob 4 of those given is not listed by the manifest");
    // And one has a manifest no visitor would take: its main file is none of its files.
    let mut no_main = mended.in_memory();
    no_main.manifest.main = 4;
    assert!(no_main.manifest.encode().is_err());
    assert!(host.set_scene(no_main).await.is_err());

    let the_good_scene_stands = || {
        let stats = host.stats();
        host.scene() == Some(good.name)
            && guest.scenes() == good.complete(&host)
            && (stats.scene_loads, stats.scenes_sent) == (1, 1)
    };
    stays(
        "the last good scene is served and the guest is told of no other",
        Duration::from_millis(1500),
        the_good_scene_stands,
        || describe_content(&both),
    )
    .await;
    assert_eq!(scene_log(&host), [BotEvent::SceneLoaded { manifest: good.name }]);
    // Nothing of a scene that was not taken is kept.
    assert_eq!(host.blob(mended.name.hash).await, None);
    assert_eq!(host.blob(mended.manifest.blobs[THE_LAMP].hash).await, None);

    // Somebody who arrives after that gets the last good scene, all of it.
    let mut config = standing(&[addr_of(&node)], 4300, 2, [32.0, 30.0]);
    config.client.visit_retry_ms = 20;
    let late = start(config).await;
    let all = [&host, &guest, &late];
    until("a later guest holds the good scene", || late.scenes() == good.complete(&host), || describe_content(&all))
        .await;
    holds_all_of(&late, &good).await;

    // The scene is handed over with the file that was missing: it is taken and reaches both guests.
    assert_eq!(host.set_scene(mended.in_memory_with_only(&[THE_LAMP])).await.ok(), Some(mended.name));
    until(
        "both guests hold the mended scene",
        || guest.scenes() == mended.complete(&host) && late.scenes() == mended.complete(&host),
        || describe_content(&all),
    )
    .await;
    holds_all_of(&guest, &mended).await;
    holds_all_of(&late, &mended).await;
    assert_eq!(host.stats().scene_loads, 2);
    assert_eq!((guest.stats().scenes_refused, late.stats().scenes_refused), (0, 0));
    assert_eq!(scene_log(&host).last(), Some(&BotEvent::SceneLoaded { manifest: mended.name }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_host_with_no_scene_has_an_empty_block_and_its_visitors_wait_for_nothing_until_it_is_handed_one() {
    let node = start_node(5).await;
    let nodes = [addr_of(&node)];
    // Two hosts with no scene. One of them is handed its first scene later.
    let bare = start(hosting_at(&nodes, 4400, 0, [30.0, 30.0], 16)).await;
    let later = start(hosting_at(&nodes, 4400, 1, [30.0, 100.0], 16)).await;
    let guest_of_bare = start(standing(&nodes, 4400, 2, [28.0, 30.0])).await;
    let guest_of_later = start(standing(&nodes, 4400, 3, [28.0, 100.0])).await;
    let all = [&bare, &later, &guest_of_bare, &guest_of_later];

    until(
        "each guest visits its host and is joined to it",
        || {
            bare.visitors() == [guest_of_bare.key()]
                && later.visitors() == [guest_of_later.key()]
                && guest_of_bare.joined().iter().any(|peer| peer.peer == bare.key())
                && guest_of_later.joined().iter().any(|peer| peer.peer == later.key())
        },
        || describe_content(&all),
    )
    .await;
    let empty = || {
        all.iter().all(|bot| {
            let stats = bot.stats();
            bot.scene().is_none()
                && bot.scenes().is_empty()
                && (stats.scenes_sent, stats.serving_now, stats.blob_bytes_sent, stats.blob_bytes_received)
                    == (0, 0, 0, 0)
                && (stats.scenes_known, stats.scene_loads) == (0, 0)
        })
    };
    stays("nobody serves, names or fetches a scene", Duration::from_secs(2), empty, || describe_content(&all)).await;

    // The block gets its first scene while the guest is already there.
    let expected = scene_of(LAMP, &noise(5, 3 * BLOB_CHUNK_LEN));
    assert_eq!(later.set_scene(expected.in_memory()).await.ok(), Some(expected.name));
    until(
        "the guest of the host that now has a scene holds it",
        || guest_of_later.scenes() == expected.complete(&later),
        || describe_content(&all),
    )
    .await;
    holds_all_of(&guest_of_later, &expected).await;
    assert_eq!(later.stats().serving_now, 1);
    assert_eq!(scene_log(&later), [BotEvent::SceneLoaded { manifest: expected.name }]);
    assert!(guest_of_bare.scenes().is_empty() && bare.scene().is_none());
}
