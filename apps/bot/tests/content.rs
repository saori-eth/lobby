//! Content over the whole stack: a hosting bot serves a bubble folder from disk, and the bots that visit
//! its bubble fetch it over real WebRTC links on 127.0.0.1.
//!
//! Each test writes its folder itself and works out by hand, from what it wrote, the manifest the folder
//! must load as. So what a visitor ends up holding is checked against the files, not against what the
//! host's loader made of them.

mod common;

use std::time::Duration;

use common::*;
use mv_bot::folder::SCENE_FILE;
use mv_bot::{BotEvent, BotHandle, Movement};
use mv_content::{Progress, SceneStatus, SceneView};
use mv_proto::{BLOB_CHUNK_LEN, BlobRef, Blueprint, Entity, Manifest};

// A host serves only a folder whose modules build, so these are modules: each fills its box.
const PILLAR: &[u8] =
    b"// a pillar\nexport function build(mesh, { size }) {\n  mesh.box(0, size[1] / 2, 0, size[0], size[1], size[2]);\n}\n";
const LAMP: &[u8] =
    b"// a lamp\nexport function build(mesh, { size }) {\n  mesh.rod([0, 0, 0], [0, size[1], 0], size[0] / 2, 0xffc040);\n}\n";
const BRIGHTER_LAMP: &[u8] = b"// a brighter lamp\nexport function build(mesh, { size }) {\n  mesh.rod([0, 0, 0], [0, size[1], 0], size[0] / 2, { colour: 0xffc040, kind: 'glow' });\n}\n";
/// A lamp whose author made a slip: the module is a file that loads, and its build fails.
const BROKEN_LAMP: &[u8] =
    b"// a lamp\nexport function build(mesh, { size }) {\n  mesh.rod([0, 0, 0], [0, size.y, 0], 1);\n}\n";

/// What a folder must load as: its manifest, the manifest's bytes and name, and the bytes of every blob
/// in the manifest's order.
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
}

/// Writes a folder of three things: two pillars, and a lamp at `lamp_at` whose module is `lamp` and which
/// reads the file `big`. Returns what the folder must load as. Files that are as they were are not
/// written again.
fn write_scene(folder: &Folder, lamp: &[u8], big: &[u8], lamp_at: [f32; 3]) -> Expected {
    let scene = format!(
        r#"{{
  "entities": [
    {{ "id": 3, "module": "parts/lamp.js", "assets": ["parts/big.bin"], "position": {lamp_at:?},
      "size": [1, 2, 1], "params": {{ "colour": "amber" }} }},
    {{ "id": 1, "module": "pillar.js", "position": [2, 0, 2], "size": [0.5, 3, 0.5] }},
    {{ "id": 2, "module": "pillar.js", "position": [8, 0, 2], "size": [0.5, 3, 0.5] }}
  ]
}}"#
    );
    for (file, bytes) in [("pillar.js", PILLAR), ("parts/lamp.js", lamp), ("parts/big.bin", big)] {
        if std::fs::read(folder.path().join(file)).ok().as_deref() != Some(bytes) {
            folder.write(file, bytes);
        }
    }
    // The scene file last: a host that looks in between sees the old scene with a new file, not a scene
    // that names a file that is not there yet.
    folder.write(SCENE_FILE, scene.as_bytes());

    let entity = |id, blueprint, position, size, params: &[u8]| Entity {
        id,
        blueprint,
        position,
        rotation: [0.0, 0.0, 0.0, 1.0],
        scale: 1.0,
        size,
        params: params.to_vec(),
    };
    let blobs = vec![PILLAR.to_vec(), lamp.to_vec(), big.to_vec()];
    let manifest = Manifest {
        blobs: blobs.iter().map(|blob| BlobRef::of(blob).expect("a blob of an allowed length")).collect(),
        blueprints: vec![Blueprint { render: 0, assets: vec![] }, Blueprint { render: 1, assets: vec![2] }],
        entities: vec![
            entity(1, 0, [2.0, 0.0, 2.0], [0.5, 3.0, 0.5], b""),
            entity(2, 0, [8.0, 0.0, 2.0], [0.5, 3.0, 0.5], b""),
            entity(3, 1, lamp_at, [1.0, 2.0, 1.0], br#"{"colour":"amber"}"#),
        ],
    };
    let encoded = manifest.encode().expect("a valid manifest");
    let name = BlobRef::of(&encoded).expect("a manifest is a blob");
    Expected { manifest, encoded, name, blobs }
}

/// Several hundred KiB that are not a whole number of chunks.
fn big_blob(seed: u64) -> Vec<u8> {
    noise(seed, 43 * BLOB_CHUNK_LEN + 123)
}

/// What each bot shows of content, one line a bot, after what `describe` says of it.
fn describe_content(bots: &[&BotHandle]) -> String {
    let content = bots.iter().map(|bot| {
        let stats = bot.stats();
        format!(
            "bot {} content: scene {:?} loads {} failures {} errors {:?} | sent {} scenes, serving {} | scenes {:?} \
             known {} complete {} refused {} | blob bytes out {} in {} refused sends {}\n",
            bot.index(),
            bot.scene().map(|scene| short_name(&scene)),
            stats.scene_loads,
            stats.scene_load_failures,
            bot.folder_errors(),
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
                | BotEvent::SceneLoadFailed
                | BotEvent::SceneKnown { .. }
                | BotEvent::SceneComplete { .. }
                | BotEvent::SceneRefused { .. }
                | BotEvent::SceneStalled { .. }
                | BotEvent::SceneGone { .. }
        )
    };
    bot.log().into_iter().map(|entry| entry.event).filter(about_a_scene).collect()
}

/// A host that stands at 30, 30 in a bubble of ten metres on a side and serves `folder`, and a guest that
/// stands inside the bubble and may ask to visit it again after 20 ms.
async fn host_and_guest(node: &mv_node::NodeHandle, seed: u64, folder: &Folder) -> (BotHandle, BotHandle) {
    let nodes = [addr_of(node)];
    let mut config = hosting_at(&nodes, seed, 0, [30.0, 30.0], 16);
    config.bubble_dir = Some(folder.path());
    let host = start(config).await;
    let mut config = standing(&nodes, seed, 1, [28.0, 30.0]);
    config.client.visit_retry_ms = 20;
    (host, start(config).await)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_visitor_ends_up_holding_exactly_the_folders_manifest_and_every_blob_and_a_bystander_nothing() {
    let node = start_node(1).await;
    let folder = Folder::new("visitor-holds-all");
    let expected = write_scene(&folder, LAMP, &big_blob(1), [5.0, 0.0, 5.0]);
    assert!(expected.blobs[2].len() > 512 * 1024, "one blob of several hundred KiB");
    let (host, guest) = host_and_guest(&node, 4000, &folder).await;
    // 20 m from the box: near enough to join the host, too far to visit its bubble.
    let bystander = start(standing(&[addr_of(&node)], 4000, 2, [30.0, 5.0])).await;
    let all = [&host, &guest, &bystander];

    until("the host serves the folder", || host.scene() == Some(expected.name), || describe_content(&all)).await;
    assert_eq!(host.folder_errors(), Vec::<String>::new());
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
    assert_eq!((served.scene_loads, served.scene_load_failures, served.scenes_sent, served.serving_now), (1, 0, 1, 1));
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
    assert_eq!(bystander.blob(expected.manifest.blobs[2].hash).await, None);
    assert_eq!(scene_log(&bystander), []);
    for bot in all {
        assert_eq!(bot.stats().left, 0, "nobody's link was closed on the way");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn editing_the_folder_reaches_the_visitor_which_fetches_only_what_changed() {
    let node = start_node(2).await;
    let folder = Folder::new("edit-reaches-visitor");
    let big = big_blob(2);
    let first = write_scene(&folder, LAMP, &big, [5.0, 0.0, 5.0]);
    let (host, guest) = host_and_guest(&node, 4100, &folder).await;
    let both = [&host, &guest];
    until("the guest holds the first scene", || guest.scenes() == first.complete(&host), || describe_content(&both))
        .await;
    let before = guest.stats();

    // The lamp is moved and its module rewritten. The pillars and the large file stay as they are.
    let second = write_scene(&folder, BRIGHTER_LAMP, &big, [6.5, 0.25, 4.0]);
    assert_ne!(second.name, first.name);
    assert_eq!(
        (second.manifest.blobs[0], second.manifest.blobs[2]),
        (first.manifest.blobs[0], first.manifest.blobs[2])
    );
    let took = until(
        "the host serves the edited folder and the guest holds it",
        || host.scene() == Some(second.name) && guest.scenes() == second.complete(&host),
        || describe_content(&both),
    )
    .await;
    println!("an edit of the folder had reached the visitor {} after it was written", ms(took));
    holds_all_of(&guest, &second).await;

    // Only the new manifest and the new module were fetched: far less than one chunk, with the large blob
    // 43 chunks long.
    let after = guest.stats();
    let fetched = after.blob_bytes_received - before.blob_bytes_received;
    let changed = (second.encoded.len() + BRIGHTER_LAMP.len()) as u64;
    assert!(fetched >= changed, "{fetched} bytes fetched for {changed} that changed");
    // The host may have looked between two of the test's writes and served a scene in between for a moment.
    assert!(fetched < 4 * changed + 1024, "{fetched} bytes fetched for {changed} that changed");
    assert!(fetched < BLOB_CHUNK_LEN as u64);
    assert_eq!(after.scenes_refused, 0);
    assert_eq!(after.left, 0, "the link stayed open through the reload");
    assert_eq!(host.stats().scene_load_failures, 0);
    assert_eq!(host.folder_errors(), Vec::<String>::new());

    // The guest was told of the first scene and then of the second, and of no scene gone in between.
    let log = scene_log(&guest);
    assert_eq!(
        log[..2],
        [BotEvent::SceneKnown { host: host.key(), manifest: first.name }, BotEvent::SceneComplete { host: host.key() }]
    );
    assert_eq!(
        log[log.len() - 2..],
        [
            BotEvent::SceneKnown { host: host.key(), manifest: second.name },
            BotEvent::SceneComplete { host: host.key() }
        ]
    );
    assert!(!log.contains(&BotEvent::SceneGone { host: host.key() }), "{log:?}");
    assert_eq!(scene_log(&host).last(), Some(&BotEvent::SceneLoaded { manifest: second.name }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_visitor_that_leaves_and_comes_back_fetches_nothing_it_already_holds() {
    let node = start_node(3).await;
    let folder = Folder::new("leave-and-return");
    let expected = write_scene(&folder, LAMP, &big_blob(3), [5.0, 0.0, 5.0]);
    let (host, guest) = host_and_guest(&node, 4200, &folder).await;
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

    // Out of the bubble, to where the guest still sees it and stays linked to the host: the visit is over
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
async fn a_folder_that_stops_loading_keeps_the_last_good_scene_until_it_loads_again() {
    let node = start_node(4).await;
    let folder = Folder::new("corrupted-keeps-last-good");
    let big = big_blob(4);
    let good = write_scene(&folder, LAMP, &big, [5.0, 0.0, 5.0]);
    let (host, guest) = host_and_guest(&node, 4300, &folder).await;
    let both = [&host, &guest];
    until("the guest holds the scene", || guest.scenes() == good.complete(&host), || describe_content(&both)).await;
    let good_scene_file = std::fs::read(folder.path().join(SCENE_FILE)).unwrap();

    // The scene file is cut off in the middle.
    folder.write(SCENE_FILE, &good_scene_file[..good_scene_file.len() / 2]);
    until("the host says what is wrong", || !host.folder_errors().is_empty(), || describe_content(&both)).await;
    let errors = host.folder_errors();
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(errors[0].starts_with("scene.json: not a scene file: "), "{errors:?}");
    assert_eq!(host.stats().scene_load_failures, 1);
    assert_eq!(scene_log(&host), [BotEvent::SceneLoaded { manifest: good.name }, BotEvent::SceneLoadFailed]);
    let the_good_scene_stands = |failures: u64| {
        let stats = host.stats();
        host.scene() == Some(good.name)
            && guest.scenes() == good.complete(&host)
            && (stats.scene_loads, stats.scene_load_failures, stats.scenes_sent) == (1, failures, 1)
    };
    stays(
        "the last good scene is served and the failure is reported once",
        Duration::from_millis(2500),
        || the_good_scene_stands(1),
        || describe_content(&both),
    )
    .await;

    // The scene file is whole again but a file it names is gone: another failure, named by that file.
    folder.remove("parts/lamp.js");
    folder.write(SCENE_FILE, &good_scene_file);
    until(
        "the host says a module is missing",
        || host.folder_errors().iter().any(|error| error.starts_with("parts/lamp.js: cannot be read")),
        || describe_content(&both),
    )
    .await;
    assert_eq!(host.folder_errors().len(), 1, "{:?}", host.folder_errors());
    stays(
        "the last good scene is still served",
        Duration::from_millis(1500),
        || the_good_scene_stands(2),
        || describe_content(&both),
    )
    .await;

    // Somebody who arrives while the folder is broken gets the last good scene, all of it.
    let mut config = standing(&[addr_of(&node)], 4300, 2, [32.0, 30.0]);
    config.client.visit_retry_ms = 20;
    let late = start(config).await;
    let all = [&host, &guest, &late];
    until("a later guest holds the good scene", || late.scenes() == good.complete(&host), || describe_content(&all))
        .await;
    holds_all_of(&late, &good).await;
    assert_eq!(host.folder_errors().len(), 1, "the folder is still broken");

    // The module is put back, rewritten: the folder loads again, as a new scene that reaches both guests.
    let mended = write_scene(&folder, BRIGHTER_LAMP, &big, [5.0, 0.0, 5.0]);
    until(
        "the mended folder is served and both guests hold it",
        || {
            host.scene() == Some(mended.name)
                && host.folder_errors().is_empty()
                && guest.scenes() == mended.complete(&host)
                && late.scenes() == mended.complete(&host)
        },
        || describe_content(&all),
    )
    .await;
    holds_all_of(&guest, &mended).await;
    holds_all_of(&late, &mended).await;
    assert_eq!(host.stats().scene_load_failures, 2);
    assert_eq!((guest.stats().scenes_refused, late.stats().scenes_refused), (0, 0));
    assert_eq!(scene_log(&host).last(), Some(&BotEvent::SceneLoaded { manifest: mended.name }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_edit_that_breaks_a_modules_build_is_not_served_and_the_last_good_scene_stays() {
    let node = start_node(8).await;
    let folder = Folder::new("broken-build-keeps-last-good");
    let big = big_blob(8);
    let good = write_scene(&folder, LAMP, &big, [5.0, 0.0, 5.0]);
    let (host, guest) = host_and_guest(&node, 4700, &folder).await;
    let both = [&host, &guest];
    until("the guest holds the scene", || guest.scenes() == good.complete(&host), || describe_content(&both)).await;

    // The lamp's module is edited into one that loads as a file and fails when it is built. The folder
    // is in order as a folder, so only the host's own check can know.
    folder.write("parts/lamp.js", BROKEN_LAMP);
    until("the host says what is wrong", || !host.folder_errors().is_empty(), || describe_content(&both)).await;
    let errors = host.folder_errors();
    assert_eq!(errors.len(), 1, "one line for the one entity that fails: {errors:?}");
    let expected = "entity 3 (parts/lamp.js): FAILED while running (not-finite): parts/lamp.js:3:27: rod(): b must be \
                    [x, y, z] with three finite numbers, and is [0, undefined, 0]";
    assert_eq!(errors[0], expected);
    stays(
        "the last good scene is served, to the guest too, and the failure is reported once",
        Duration::from_millis(2500),
        || {
            let stats = host.stats();
            host.scene() == Some(good.name)
                && guest.scenes() == good.complete(&host)
                && (stats.scene_loads, stats.scene_load_failures, stats.scenes_sent) == (1, 1, 1)
        },
        || describe_content(&both),
    )
    .await;
    assert_eq!(scene_log(&host), [BotEvent::SceneLoaded { manifest: good.name }, BotEvent::SceneLoadFailed]);

    // The slip is mended, and the folder is served again as a new scene.
    let mended = write_scene(&folder, BRIGHTER_LAMP, &big, [5.0, 0.0, 5.0]);
    until(
        "the mended folder is served",
        || {
            host.scene() == Some(mended.name)
                && host.folder_errors().is_empty()
                && guest.scenes() == mended.complete(&host)
        },
        || describe_content(&both),
    )
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_host_with_no_folder_or_one_that_never_loaded_has_an_empty_bubble_and_its_visitors_wait_for_nothing() {
    let node = start_node(5).await;
    let nodes = [addr_of(&node)];
    // One host is given no folder, the other a folder with nothing in it.
    let folder = Folder::new("never-loaded");
    let bare = start(hosting_at(&nodes, 4400, 0, [30.0, 30.0], 16)).await;
    let mut config = hosting_at(&nodes, 4400, 1, [30.0, 100.0], 16);
    config.bubble_dir = Some(folder.path());
    let broken = start(config).await;
    let guest_of_bare = start(standing(&nodes, 4400, 2, [28.0, 30.0])).await;
    let guest_of_broken = start(standing(&nodes, 4400, 3, [28.0, 100.0])).await;
    let all = [&bare, &broken, &guest_of_bare, &guest_of_broken];

    until(
        "each guest visits its host and is joined to it, and the empty folder is reported",
        || {
            bare.visitors() == [guest_of_bare.key()]
                && broken.visitors() == [guest_of_broken.key()]
                && guest_of_bare.joined().iter().any(|peer| peer.peer == bare.key())
                && guest_of_broken.joined().iter().any(|peer| peer.peer == broken.key())
                && !broken.folder_errors().is_empty()
        },
        || describe_content(&all),
    )
    .await;
    assert_eq!(broken.folder_errors(), ["scene.json: cannot be read: entity not found"]);
    assert_eq!(bare.folder_errors(), Vec::<String>::new());
    let empty = || {
        all.iter().all(|bot| {
            let stats = bot.stats();
            bot.scene().is_none()
                && bot.scenes().is_empty()
                && (stats.scenes_sent, stats.serving_now, stats.blob_bytes_sent, stats.blob_bytes_received)
                    == (0, 0, 0, 0)
                && (stats.scenes_known, stats.scene_loads) == (0, 0)
        }) && (bare.stats().scene_load_failures, broken.stats().scene_load_failures) == (0, 1)
    };
    stays("nobody serves, names or fetches a scene", Duration::from_secs(2), empty, || describe_content(&all)).await;

    // The folder gets its first scene while the guest is already there.
    let expected = write_scene(&folder, LAMP, &noise(5, 3 * BLOB_CHUNK_LEN), [5.0, 0.0, 5.0]);
    until(
        "the guest of the host whose folder now loads holds its scene",
        || guest_of_broken.scenes() == expected.complete(&broken) && broken.folder_errors().is_empty(),
        || describe_content(&all),
    )
    .await;
    holds_all_of(&guest_of_broken, &expected).await;
    assert_eq!(broken.stats().serving_now, 1);
    assert!(guest_of_bare.scenes().is_empty() && bare.scene().is_none());
}
