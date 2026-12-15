//! Hosting handed over from the bot to the host written for Node, `mv-host`: what the bot keeps,
//! and the cases the Node host passes if it can be taken for the bot it replaces.
//!
//! The first cases need nothing but the bot. They are about what the bot does for the hand-over:
//! the key file `mv-bot key` prints, which makes a host the bot of a seed to everybody else, and
//! the scene a bot holds from memory, which is how a bot of the swarm hosts now that the folder is
//! the Node host's business.
//!
//! The others start the Node host as a child process (see `common/node_host.rs`, whose docs say
//! what is expected of it) with a node inside the test and bots around it. Most mirror a case that
//! a hosting bot passes, named above it, and keep that case's steps, its names and its numbers, so
//! the two can be read side by side: where the bot's case hands its bot a scene, this writes a
//! folder, and where the bot's case asks the host's handle, this asks the Node host's status or
//! reads the events it printed. The rest are about what only this host does: it reads a folder,
//! checks the program in it and reads it again when it changes. They are ignored unless asked for,
//! because they need Node, the built WASM and `apps/host`:
//!
//! ```text
//! cargo test -p mv-bot --test node_host -- --ignored
//! ```
//!
//! What a Node host is known to do otherwise than a bot, and no case holds against it: it visits
//! nothing, it serves a reading of its folder only if the folder stayed as it was through the
//! check, and its certificate lasts 30 days.

mod common;

use std::os::unix::fs::PermissionsExt;
use std::process::Command;
use std::time::{Duration, Instant};

use common::node_host::*;
use common::*;
use mv_bot::{Bot, BotEvent, BotHandle, HostPlan, MemoryScene, Movement, bounds_around, parse_hex32};
use mv_client_core::{VisitStatus, VisitView};
use mv_content::{Progress, SceneStatus, SceneView};
use mv_node::NodeHandle;
use mv_proto::mv_identity::RootKey;
use mv_proto::{BLOB_CHUNK_LEN, BlobRef, Block, BlockBounds, Manifest, PeerKey, ProgramFile, VisitRefusal};

// The program of `content.rs`, word for word: these cases are held beside the cases there. Its frame
// starts in the middle of the block's floor, and what it draws fits a block eight metres on a side and
// four high.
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
/// A lamp whose author made a slip: the file loads, and the outside fails when it runs, in line 4.
const BROKEN_LAMP: &[u8] =
    b"// a lamp\nconst size = [1, 2, 1];\nexport function lamp(mesh) {\n  mesh.rod([0, 0, 0], [0, size.y, 0], 1);\n}\n";
/// What the writer says of the slip in [`BROKEN_LAMP`].
const BROKEN_LAMPS_MESSAGE: &str = "rod(): b must be [x, y, z] with three finite numbers, and is [0, undefined, 0]";
/// A lamp that runs and is too tall for a block five metres high: it is drawn, and what is drawn is
/// refused.
const TALL_LAMP: &[u8] =
    b"// a tall lamp\nexport function lamp(mesh) {\n  mesh.rod([0, 0, 0], [0, 7, 0], 0.5, 0xffc040);\n}\n";

/// The file that says what a block folder holds.
const BLOCK_FILE: &str = "block.json";

/// Where the large file and the lamp are among a scene's blobs.
const BIG: usize = 1;
const THE_LAMP: usize = 2;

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
    fn complete(&self, host: PeerKey) -> Vec<SceneView> {
        let blobs = self.blobs.len() as u32;
        let progress = Progress { blobs, blobs_total: blobs, bytes: self.len(), bytes_total: self.len() };
        let status = SceneStatus::Complete;
        vec![SceneView { host, manifest: self.name, status, stalled: false, progress }]
    }

    /// The scene as a bot is handed it in memory: the manifest and every blob.
    fn in_memory(&self) -> MemoryScene {
        MemoryScene { manifest: self.manifest.clone(), blobs: self.blobs.clone() }
    }
}

/// What the folder of a block of `size` must load as, whose lamp is the file `lamp` and whose large
/// file is `big`. It is worked out by hand, from the bytes alone: the files in the order of their paths'
/// bytes, the blobs in the order in which those files first name them, and the main file by its place
/// among the files.
fn scene_in(size: [u16; 3], lamp: &[u8], big: &[u8]) -> Expected {
    let blobs = vec![MAIN.to_vec(), big.to_vec(), lamp.to_vec(), PILLAR.to_vec()];
    let file = |path: &str, blob| ProgramFile { path: path.to_owned(), blob };
    let manifest = Manifest {
        size,
        blobs: blobs.iter().map(|blob| BlobRef::of(blob).expect("a blob of an allowed length")).collect(),
        files: vec![file("main.js", 0), file("parts/big.bin", 1), file("parts/lamp.js", 2), file("pillar.js", 3)],
        main: 0,
    };
    let encoded = manifest.encode().expect("a valid manifest");
    let name = BlobRef::of(&encoded).expect("a manifest is a blob");
    Expected { manifest, encoded, name, blobs }
}

/// [`scene_in`] for the block of these cases, ten metres on a side and five high: the scene of
/// `scene_of` in `content.rs`.
fn scene_of(lamp: &[u8], big: &[u8]) -> Expected {
    scene_in([10, 5, 10], lamp, big)
}

/// What `block.json` says of the folder of a block of `size`. The files are not named in the order a
/// manifest has them in.
fn block_file(size: [u16; 3]) -> String {
    let [x, y, z] = size;
    format!(
        r#"{{
  "size": [{x}, {y}, {z}],
  "main": "main.js",
  "files": ["pillar.js", "main.js", "parts/lamp.js", "parts/big.bin"]
}}
"#
    )
}

/// Writes the folder [`scene_in`] describes and returns what it must load as. Files that are as they
/// were are not written again.
fn write_scene_in(folder: &Folder, size: [u16; 3], lamp: &[u8], big: &[u8]) -> Expected {
    let block = block_file(size);
    // `block.json` last: a host that looks in between sees the old folder with a new file, not a folder
    // that names a file that is not there yet.
    let files = [
        ("pillar.js", PILLAR),
        ("main.js", MAIN),
        ("parts/lamp.js", lamp),
        ("parts/big.bin", big),
        (BLOCK_FILE, block.as_bytes()),
    ];
    for (file, bytes) in files {
        if std::fs::read(folder.path().join(file)).ok().as_deref() != Some(bytes) {
            folder.write(file, bytes);
        }
    }
    scene_in(size, lamp, big)
}

/// [`write_scene_in`] for the block of these cases, ten metres on a side and five high.
fn write_scene(folder: &Folder, lamp: &[u8], big: &[u8]) -> Expected {
    write_scene_in(folder, [10, 5, 10], lamp, big)
}

/// The one line `errors` holds, read as the verdict of the host's check. Panics if it is not one line,
/// or no verdict.
fn the_verdict(errors: &[String]) -> Verdict {
    let [line] = errors else { panic!("one line for the one outside: {errors:?}") };
    Verdict::read(line).unwrap_or_else(|| panic!("no verdict of the check: {line:?}"))
}

/// Whether `errors` is one line about `file` of the folder: `<file>: <what is wrong with it>`.
fn is_one_line_about(errors: &[String], file: &str) -> bool {
    let [line] = errors else { return false };
    line.strip_prefix(file).and_then(|rest| rest.strip_prefix(": ")).is_some_and(|what| !what.is_empty())
}

/// Several hundred KiB that are not a whole number of chunks.
fn big_blob(seed: u64) -> Vec<u8> {
    noise(seed, 43 * BLOB_CHUNK_LEN + 123)
}

/// The first four bytes of a blob's name, in hex.
fn short_name(blob: &BlobRef) -> String {
    blob.hash[..4].iter().map(|byte| format!("{byte:02x}")).collect()
}

/// What each bot shows of content, one line a bot, after what `describe` says of it, and then what each
/// Node host shows and has printed.
fn describe_all(bots: &[&BotHandle], hosts: &[&NodeHost]) -> String {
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
    let hosts = hosts.iter().map(|host| host.describe());
    describe(bots) + &content.collect::<String>() + &hosts.collect::<String>()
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

/// Whether `bot` has joined exactly the Node host and these other bots, each with the identity its
/// certificate must prove.
fn has_joined_host_and(bot: &BotHandle, host: &NodeHost, others: &[&BotHandle]) -> bool {
    let mut all = vec![(host.key(), host.identity())];
    all.extend(others.iter().map(|other| (other.key(), other.identity())));
    has_joined_exactly(bot, &all)
}

/// Whether `bot` is a visitor of the block `host` hosts, and neither visits nor asks to visit another.
fn visits_only(bot: &BotHandle, host: PeerKey) -> bool {
    bot.visits() == [VisitView { host, status: VisitStatus::Visiting }]
}

/// What `bot`'s log says of its visits to other blocks, oldest first.
fn visit_log(bot: &BotHandle) -> Vec<BotEvent> {
    let about_a_visit = |event: &BotEvent| {
        matches!(event, BotEvent::VisitStarted { .. } | BotEvent::VisitRefused { .. } | BotEvent::VisitOver { .. })
    };
    bot.log().into_iter().map(|entry| entry.event).filter(about_a_visit).collect()
}

/// When `bot`'s log first has `event`.
fn logged_at(bot: &BotHandle, event: BotEvent) -> Option<Instant> {
    bot.log().into_iter().find(|entry| entry.event == event).map(|entry| entry.at)
}

// --- The bot's side: nothing but the bot is needed. ---

#[test]
fn the_key_file_mv_bot_prints_makes_the_identity_and_the_device_key_the_bot_of_that_seed_has() {
    for (words, seed, index) in [
        (&["key", "--seed", "7004"][..], 7004, 0),
        (&["key", "--seed", "7004", "--index", "0"], 7004, 0),
        (&["key", "--index", "3", "--seed", "12"], 12, 3),
    ] {
        let printed = Command::new(bot_program()).args(words).output().expect("mv-bot runs");
        assert_eq!(printed.status.code(), Some(0), "{words:?}");
        assert_eq!(String::from_utf8_lossy(&printed.stderr), "", "{words:?}");

        // Standard output is the key file and nothing else: two lines, each a label, one space and 64
        // lowercase hex digits. They are secrets, so a failure here says how they look and not what they are.
        let text = String::from_utf8(printed.stdout).expect("the command writes text");
        let lines: Vec<&str> = text.split('\n').collect();
        let [root, device, ""] = lines[..] else { panic!("{words:?} printed {} lines, not two", lines.len() - 1) };
        let seed_of = |line: &str, label: &str| {
            let digits = line.strip_prefix(label).unwrap_or_else(|| panic!("a line does not begin with {label:?}"));
            assert!(
                digits.bytes().all(|digit| !digit.is_ascii_uppercase()),
                "the digits after {label:?} are lowercase"
            );
            parse_hex32(digits)
                .unwrap_or_else(|| panic!("{label:?} is followed by {} bytes, not 64 hex digits", digits.len()))
        };
        let (root, device) = (seed_of(root, "root "), seed_of(device, "device "));

        // A host makes its identity of the two as its key file says: a root key from the first, and a
        // device key from the second that the root key certifies. That is the bot, by the test's own
        // account of who the bot is.
        let host = RootKey::from_seed(&root).device(&device, 0);
        assert_eq!((host.key.public(), host.id()), expected(seed, index), "{words:?}");
    }

    // Called wrongly it prints nothing where a key file is read from, and fails.
    for wrong in [&["key"][..], &["key", "--seed"], &["key", "--seed", "x"], &["key", "--seed", "1", "--node", "x"]] {
        let printed = Command::new(bot_program()).args(wrong).output().expect("mv-bot runs");
        assert_eq!((printed.status.code(), printed.stdout.len()), (Some(2), 0), "{wrong:?}");
        assert!(String::from_utf8_lossy(&printed.stderr).starts_with("error: "), "{wrong:?}");
    }

    // The harness keeps the file as a key file is kept: for its owner alone.
    let file = write_key_file("key-file-mode", 7004, 0);
    let mode = std::fs::metadata(file.path()).expect("the key file is there").permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
    let path = file.path().to_owned();
    drop(file);
    assert!(!path.exists(), "the key file outlived the test that made it");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_serves_the_scene_it_is_given_in_memory_and_then_the_one_it_is_handed_with_no_folder_at_all() {
    let node = start_node(21).await;
    let nodes = [addr_of(&node)];
    let big = big_blob(21);
    // What the folder of the other cases loads as, with no folder written.
    let first = scene_of(LAMP, &big);
    let mut config = hosting_at(&nodes, 4800, 0, [30.0, 30.0], 16);
    config.scene = Some(first.in_memory());
    let host = start(config).await;
    let mut config = standing(&nodes, 4800, 1, [28.0, 30.0]);
    config.client.visit_retry_ms = 20;
    let guest = start(config).await;
    let both = [&host, &guest];
    let look = || describe_all(&both, &[]);

    until("the guest holds the scene", || guest.scenes() == first.complete(host.key()), look).await;
    holds_all_of(&host, &first).await;
    holds_all_of(&guest, &first).await;
    let served = host.stats();
    assert_eq!((served.scene_loads, served.scenes_sent, served.serving_now), (1, 1, 1));
    assert_eq!(scene_log(&host), [BotEvent::SceneLoaded { manifest: first.name }]);
    let before = guest.stats();

    // Another scene is handed over while the bot runs: the lamp's file is rewritten. Only the new file is
    // given, since the bot holds the rest from the scene in force.
    let second = scene_of(BRIGHTER_LAMP, &big);
    let handed = MemoryScene { manifest: second.manifest.clone(), blobs: vec![BRIGHTER_LAMP.to_vec()] };
    assert_eq!(host.set_scene(handed).await.expect("the scene is taken"), second.name);
    // The handle shows it the moment the call returns.
    assert_eq!(host.scene(), Some(second.name));
    assert_eq!(scene_log(&host).last(), Some(&BotEvent::SceneLoaded { manifest: second.name }));
    until("the guest holds the second scene", || guest.scenes() == second.complete(host.key()), look).await;
    holds_all_of(&host, &second).await;
    holds_all_of(&guest, &second).await;

    // As with an edit of a folder: the guest fetched the new manifest and the new file, far less than
    // one chunk of the large blob, over the link it had, and was never told the scene was gone.
    let after = guest.stats();
    let fetched = after.blob_bytes_received - before.blob_bytes_received;
    let changed = (second.encoded.len() + BRIGHTER_LAMP.len()) as u64;
    assert!((changed..changed + 1024).contains(&fetched), "{fetched} bytes fetched for {changed} that changed");
    assert_eq!((after.scenes_refused, after.left), (0, 0));
    assert!(!scene_log(&guest).contains(&BotEvent::SceneGone { host: host.key() }), "{:?}", scene_log(&guest));

    // The scene in force handed over again is no new scene: nothing is counted and nobody is told.
    assert_eq!(host.set_scene(second.in_memory()).await.expect("the scene is taken"), second.name);
    // Nor is a scene the content machine does not take, here one with a blob its manifest does not list.
    let not_listed = MemoryScene { manifest: first.manifest.clone(), blobs: vec![b"listed nowhere".to_vec()] };
    let refused = host.set_scene(not_listed.clone()).await.expect_err("a blob that is not listed");
    assert_eq!(refused.kind(), std::io::ErrorKind::InvalidInput, "{refused}");
    stays(
        "the second scene is in force and was named once",
        Duration::from_millis(500),
        || {
            let stats = host.stats();
            host.scene() == Some(second.name)
                && guest.scenes() == second.complete(host.key())
                && (stats.scene_loads, stats.scenes_sent) == (2, 2)
        },
        look,
    )
    .await;

    // A bot given such a scene at its start does not start.
    let mut config = standing(&nodes, 4800, 2, [0.0, 0.0]);
    config.scene = Some(not_listed);
    let refused = Bot::spawn(config).await.err().expect("a bot with a scene that cannot be served");
    assert_eq!(refused.kind(), std::io::ErrorKind::InvalidInput, "{refused}");
}

#[test]
fn the_harness_reads_a_status_a_verdict_and_an_event_as_the_node_host_is_to_write_them() {
    let (key, identity, scene) = ("ab".repeat(32), "cd".repeat(32), "ef".repeat(32));
    let status = serde_json::json!({
        "key": key,
        "identity": identity,
        "nodes": [{ "id": "01".repeat(32), "url": "ws://127.0.0.1:7700", "ready": true }],
        "block": { "box": [25, 25, 10, 10, 5], "maxVisitors": 16, "live": true },
        "scene": scene,
        "files": 4,
        "outside": { "drawn": true, "vertices": 24, "triangles": 12, "ms": 3.5, "reach": [4.5, 0, 4.5, 5.5, 1, 5.5] },
        "folderErrors": ["block.json: cannot be read"],
        "visitors": [key],
        "serving": 1,
        "links": { "open": 2, "opening": 0 },
        "counters": {
            "sceneLoads": 1, "sceneLoadFailures": 2, "scenesSent": 3,
            "blobBytesSent": 4, "blobBytesReceived": 5, "blobSendsRefused": 6
        },
        "more": "a member the harness does not know is no error"
    });
    let read: HostStatus = serde_json::from_value(status.clone()).expect("a status as the contract writes it");
    assert_eq!((read.block.place, read.block.max_visitors, read.block.live), ([25, 25, 10, 10, 5], 16, true));
    assert_eq!((read.scene.as_deref(), read.serving, read.links.open), (Some(scene.as_str()), 1, 2));
    assert_eq!((read.counters.scene_load_failures, read.counters.blob_sends_refused), (2, 6));
    assert!(read.nodes[0].ready);
    let outside = read.outside.expect("the outside of a status");
    assert_eq!((read.files, outside.drawn, outside.vertices, outside.triangles), (4, true, Some(24), Some(12)));
    assert_eq!(outside.reach, Some([4.5, 0.0, 4.5, 5.5, 1.0, 5.5]));
    // A host with no scene in force says null, or says nothing of it.
    let (mut null, mut absent) = (status.clone(), status.clone());
    null["scene"] = serde_json::Value::Null;
    absent.as_object_mut().unwrap().remove("scene");
    for status in [null, absent] {
        assert_eq!(serde_json::from_value::<HostStatus>(status).expect("a status").scene, None);
    }
    // A scene whose program draws nothing for the street says so and no more, and no scene has no outside.
    let (mut none, mut null) = (status.clone(), status.clone());
    none["outside"] = serde_json::json!({ "drawn": false });
    null["outside"] = serde_json::Value::Null;
    let none: HostStatus = serde_json::from_value(none).expect("a status");
    assert_eq!(none.outside.map(|outside| (outside.drawn, outside.vertices, outside.reach)), Some((false, None, None)));
    assert_eq!(serde_json::from_value::<HostStatus>(null).expect("a status").outside, None);
    // One that leaves a member out that the harness reads is told which.
    let mut short = status.clone();
    short.as_object_mut().unwrap().remove("folderErrors");
    let wrong = serde_json::from_value::<HostStatus>(short).expect_err("a status without its folder's errors");
    assert!(wrong.to_string().contains("folderErrors"), "{wrong}");

    let hash = parse_hex32(&scene).unwrap();
    let loaded = serde_json::json!({ "ok": true, "manifest": scene, "changed": true });
    assert_eq!(Outcome::read(&loaded), Ok(Outcome::Loaded { manifest: hash, changed: true }));
    let lines = vec!["outside: FAILED while running (not-finite)".to_owned()];
    let refused = serde_json::json!({ "ok": false, "errors": lines, "inForce": scene });
    assert_eq!(Outcome::read(&refused), Ok(Outcome::Refused { errors: lines.clone(), in_force: Some(hash) }));
    let nothing_in_force = serde_json::json!({ "ok": false, "errors": lines });
    assert_eq!(Outcome::read(&nothing_in_force), Ok(Outcome::Refused { errors: lines.clone(), in_force: None }));
    assert!(Outcome::read(&serde_json::json!({ "error": "unknown command" })).is_err());

    let failed = format!(r#"{{"t":1797206400000,"event":"folder-failed","lines":["a: b"],"inForce":"{scene}"}}"#);
    let event = HostEvent::read(&failed).expect("an event as the contract writes it");
    assert_eq!(
        (event.t, event.event.as_str(), event.name("inForce")),
        (1_797_206_400_000.0, "folder-failed", Some(hash))
    );
    let joined = HostEvent::read(&format!(r#"{{"t":1,"event":"visitor-joined","peer":"{key}"}}"#)).unwrap();
    assert_eq!(joined.peer().0.0, parse_hex32(&key).unwrap());
    let refused = HostEvent::read(r#"{"t":2,"event":"block-refused","reason":"taken"}"#).unwrap();
    assert_eq!(refused.text("reason"), Some("taken"));
    // A line that is no event is kept apart, and fails the case when the host is stopped.
    for line in ["mv-host: started", r#"{"event":"started"}"#, r#"{"t":1}"#, "[1]", ""] {
        assert_eq!(HostEvent::read(line), None, "{line:?}");
    }

    // A verdict of the host's check is read with its reason or alone.
    let alone = Verdict::read(&lines[0]).expect("a verdict");
    assert_eq!(
        (alone.what.as_str(), alone.code.as_str(), &alone.reason),
        ("FAILED while running", "not-finite", &None)
    );
    let message = "rod(): b must be [x, y, z]";
    let whole = Verdict::read(&format!("{}: parts/lamp.js:4:8: {message}", lines[0])).expect("a verdict");
    let reason = format!("parts/lamp.js:4:8: {message}");
    assert_eq!(whole, Verdict { reason: Some(reason), ..alone.clone() });
    assert!(alone.is_at("parts/lamp.js", 4, message) && whole.is_at("parts/lamp.js", 4, message));
    assert!(!whole.is_at("parts/lamp.js", 3, message) && !whole.is_at("main.js", 4, message));
    assert!(!whole.is_at("parts/lamp.js", 4, "another message"));
    let refused = Verdict::read("outside: REFUSED after building (mesh-outside): a vertex lies outside").unwrap();
    let reason = Some("a vertex lies outside");
    assert_eq!(
        (refused.what.as_str(), refused.code.as_str(), refused.reason.as_deref()),
        ("REFUSED after building", "mesh-outside", reason)
    );
    for other in [
        "outside: ok",
        "outside: FAILED while running",
        "outside: FAILED while running ()",
        "outside: FAILED while running (not-finite) and more",
        "outside: FAILED while running (not-finite): ",
        "outside: BROKEN (not-finite)",
        "block.json: cannot be read",
        "FAILED while running (not-finite)",
    ] {
        assert_eq!(Verdict::read(other), None, "{other:?}");
    }
    // A line about a file of the folder is held to the file it names.
    assert!(is_one_line_about(&["block.json: cannot be read".to_owned()], BLOCK_FILE));
    for other in [&["parts/lamp.js: is a link".to_owned()][..], &["block.json: ".to_owned()], &lines, &[]] {
        assert!(!is_one_line_about(other, BLOCK_FILE), "{other:?}");
    }
}

// --- The Node host's side. ---

/// A Node host that is bot 0 of `seed`, stands at 30, 30 in a block of ten metres on a side and serves
/// `folder`, and a guest that stands inside the block and may ask to visit it again after 20 ms. It is
/// `host_and_guest` of `content.rs` with the host a child process. `name` is the host's own (see
/// [`NodeHost::start`]).
async fn host_and_guest(name: &str, node: &NodeHandle, seed: u64, folder: &Folder) -> (NodeHost, BotHandle) {
    let nodes = [addr_of(node)];
    let host = NodeHost::start(name, HostSetup::around(&folder.path(), &nodes, seed, 0, [30.0, 30.0])).await;
    let mut config = standing(&nodes, seed, 1, [28.0, 30.0]);
    config.client.visit_retry_ms = 20;
    (host, start(config).await)
}

/// Not mirrored from a case of the bot's: the least a host does, for whoever builds one to pass first.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn a_node_host_starts_claims_its_block_serves_its_folder_answers_and_leaves_when_told() {
    let node = start_node(20).await;
    let folder = Folder::new("nh-starts");
    let expected = write_scene(&folder, LAMP, &noise(20, 3 * BLOB_CHUNK_LEN));
    let setup = HostSetup::around(&folder.path(), &[addr_of(&node)], 4900, 0, [30.0, 30.0]);
    let host = NodeHost::start("starts", setup).await;
    let bounds = BlockBounds { min: [25, 25], size: [10, 10], height: 5 };
    until(
        "the host's block is live and it serves its folder",
        || host.hosting() == Some(bounds) && host.scene() == Some(expected.name.hash),
        || host.describe(),
    )
    .await;

    let status = host.status();
    let nodes: Vec<(&str, &str, bool)> =
        status.nodes.iter().map(|node| (node.id.as_str(), node.url.as_str(), node.ready)).collect();
    assert_eq!(nodes, [(hex(&node.id().0.0).as_str(), node.url().as_str(), true)]);
    assert_eq!((status.key, status.identity), (hex(&host.key().0.0), hex(host.identity().as_bytes())));
    // The scene is the folder's four files, and its outside, which the host ran before it served them, draws.
    let outside = status.outside.expect("the outside of the scene in force");
    assert_eq!((status.files, outside.drawn), (4, true));
    assert!(outside.vertices > Some(0) && outside.triangles > Some(0), "{outside:?}");
    let reach = outside.reach.expect("the reach of what was drawn");
    assert!((0..3).all(|axis| reach[axis] >= 0.0 && reach[axis] < reach[axis + 3]), "{reach:?}");
    assert!(reach[3] <= 10.0 && reach[4] <= 5.0 && reach[5] <= 10.0, "{reach:?}");
    assert_eq!((status.folder_errors, status.visitors, status.serving), (Vec::<String>::new(), Vec::new(), 0));
    let counted = HostCounters {
        scene_loads: 1,
        scene_load_failures: 0,
        scenes_sent: 0,
        blob_bytes_sent: 0,
        blob_bytes_received: 0,
        blob_sends_refused: 0,
    };
    assert_eq!(status.counters, counted);
    assert_eq!((node.counters().now.sessions, node.counters().now.blocks), (1, 1));

    // Asked to read a folder that is as it was, it says so.
    let verdict = tokio::task::block_in_place(|| host.reload());
    assert_eq!(verdict, Outcome::Loaded { manifest: expected.name.hash, changed: false });
    assert_eq!(host.counters(), counted);

    // Told to stop it packs up and leaves, and says so last. Its events came in the order things happen in.
    let events = host.stop().await;
    let place = |event: &str| events.iter().position(|printed| printed.event == event);
    let order = ["started", "node-ready", "block-live", "stopping"].map(|event| place(event).expect(event));
    assert!(order.is_sorted(), "{events:?}");
    assert_eq!(place("started"), Some(0));
    let loaded: Vec<_> = events.iter().filter(|event| event.event == "scene-loaded").collect();
    assert_eq!(loaded.iter().map(|event| event.name("manifest")).collect::<Vec<_>>(), [Some(expected.name.hash)]);
    assert!(events.windows(2).all(|pair| pair[0].t <= pair[1].t), "the events' times run forwards");
    until(
        "the node holds neither its session nor its block",
        || (node.counters().now.sessions, node.counters().now.blocks) == (0, 0),
        String::new,
    )
    .await;
}

/// Mirrors `two_bots_near_each_other_join_prove_who_they_are_and_exchange_poses_at_the_fast_rate` of
/// `e2e.rs`, as far as it is about who the two are: alice is the Node host.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn a_node_host_given_the_key_file_of_a_seed_is_that_bot_to_its_peers_by_key_and_by_proven_identity() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let folder = Folder::new("nh-identity");
    write_scene(&folder, LAMP, &noise(1, 100));
    // Who the host must be, worked out from the seed alone.
    let (alice_is, bob_is) = (expected(7004, 0), expected(7004, 1));

    // `mv-host key` reads the file `mv-bot key` printed and says the same, and gives no secret away.
    let key_file = write_key_file("identity-said", 7004, 0);
    let said = host_key(&key_file);
    let text = String::from_utf8_lossy(&said.stdout).into_owned();
    let file = std::fs::read_to_string(key_file.path()).expect("the key file is there");
    drop(key_file);
    assert_eq!(said.status.code(), Some(0), "{}", String::from_utf8_lossy(&said.stderr));
    assert!(text.contains(&hex(&alice_is.0.0.0)), "mv-host key does not print the bot's device key: {text}");
    assert!(text.contains(&hex(alice_is.1.as_bytes())), "mv-host key does not print the bot's identity: {text}");
    for line in file.lines() {
        let seed = line.split(' ').nth(1).expect("a line of a key file is a label and a seed");
        assert!(!text.contains(seed), "mv-host key prints a seed of the key file");
    }

    let alice = NodeHost::start("identity", HostSetup::around(&folder.path(), &nodes, 7004, 0, [30.0, 30.0])).await;
    let bob = start(standing(&nodes, 7004, 1, [33.0, 34.0])).await;
    assert_eq!((alice.key(), alice.identity()), alice_is);
    assert_eq!((bob.key(), bob.identity()), bob_is);
    assert_ne!(alice_is.1, bob_is.1);

    until(
        "bob has joined the host with its proven identity",
        || has_joined_exactly(&bob, &[alice_is]) && alice.status().links.open == 1,
        || describe_all(&[&bob], &[&alice]),
    )
    .await;
    // Bob sees the host stand where it was told to, as a bot stands.
    until("bob has the host's pose", || bob.joined()[0].pose.is_some(), || describe_all(&[&bob], &[&alice])).await;
    let pose = bob.joined().remove(0).pose.unwrap();
    assert_eq!(pose.position, [30.0, 0.0, 30.0]);
    assert_eq!(pose.head.position, [30.0, mv_bot::HEAD_HEIGHT, 30.0]);
    assert!(pose.left_hand.is_none() && pose.right_hand.is_none());
    assert_eq!((bob.stats().left, bob.stats().link_failures, bob.stats().undecodable), (0, 0, 0));
}

/// Mirrors `a_visitor_ends_up_holding_exactly_the_scenes_manifest_and_every_blob_and_a_bystander_nothing`
/// of `content.rs`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn a_visitor_of_a_node_host_ends_up_holding_exactly_the_folders_scene_and_a_bystander_nothing() {
    let node = start_node(1).await;
    let folder = Folder::new("nh-visitor-holds-all");
    let expected = write_scene(&folder, LAMP, &big_blob(1));
    assert!(expected.blobs[BIG].len() > 512 * 1024, "one blob of several hundred KiB");
    let (host, guest) = host_and_guest("holds-all", &node, 4000, &folder).await;
    // 20 m from the box: near enough to join the host, too far to visit its block.
    let bystander = start(standing(&[addr_of(&node)], 4000, 2, [30.0, 5.0])).await;
    let bots = [&guest, &bystander];
    let look = || describe_all(&bots, &[&host]);

    until("the host serves the folder", || host.scene() == Some(expected.name.hash), look).await;
    assert_eq!(host.folder_errors(), Vec::<String>::new());
    let took = until(
        "the guest holds the whole scene and all three have joined each other",
        || {
            guest.scenes() == expected.complete(host.key())
                && has_joined_host_and(&guest, &host, &[&bystander])
                && has_joined_host_and(&bystander, &host, &[&guest])
                && host.status().links == HostLinks { open: 2, opening: 0 }
        },
        look,
    )
    .await;
    println!("a visitor held a scene of {} bytes {} after it was looked for", expected.len(), ms(took));

    // Byte for byte what the files hold.
    holds_all_of(&guest, &expected).await;

    // What crossed the link is the scene and the little it takes to ask for it and to check it: the name of
    // each chunk of the large blob, and a few bytes before each chunk.
    until(
        "the host has counted what the guest received",
        || host.counters().blob_bytes_sent == guest.stats().blob_bytes_received,
        look,
    )
    .await;
    let (served, fetched) = (host.status(), guest.stats());
    let scene_len = expected.len() + expected.encoded.len() as u64;
    assert!(fetched.blob_bytes_received > scene_len, "{} of {scene_len}", fetched.blob_bytes_received);
    assert!(fetched.blob_bytes_received < scene_len + 4096, "{} for {scene_len}", fetched.blob_bytes_received);
    assert_eq!(fetched.blob_bytes_sent, served.counters.blob_bytes_received, "the guest's requests");
    assert!((1..1024).contains(&fetched.blob_bytes_sent), "{} bytes of requests", fetched.blob_bytes_sent);
    assert_eq!((served.counters.blob_sends_refused, fetched.blob_sends_refused), (0, 0));
    let counted = served.counters;
    assert_eq!((counted.scene_loads, counted.scene_load_failures, counted.scenes_sent, served.serving), (1, 0, 1, 1));
    assert_eq!((fetched.scenes_known, fetched.scenes_complete, fetched.scenes_refused), (1, 1, 0));
    assert_eq!((fetched.scenes_sent, fetched.serving_now), (0, 0), "the guest hosts nothing");
    assert_eq!(host.scene_log(), [SceneNote::Loaded(expected.name.hash)]);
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
        let serving = host.counters();
        bystander.visits().is_empty()
            && bystander.scenes().is_empty()
            && bystander.joined().iter().any(|peer| peer.peer == host.key())
            && (stats.blob_bytes_received, stats.blob_bytes_sent, stats.scenes_known) == (0, 0, 0)
            && serving.scenes_sent == 1
            && serving.blob_bytes_sent == served.counters.blob_bytes_sent
    };
    stays("a bot that is no visitor gets nothing", Duration::from_secs(2), nothing_for_the_bystander, look).await;
    assert_eq!(bystander.blob(expected.name.hash).await, None);
    assert_eq!(bystander.blob(expected.manifest.blobs[BIG].hash).await, None);
    assert_eq!(scene_log(&bystander), []);
    assert_eq!(host.visitors(), [guest.key()]);
    for bot in bots {
        assert_eq!(bot.stats().left, 0, "nobody's link was closed on the way");
    }
}

/// Mirrors `a_new_scene_reaches_the_visitor_which_fetches_only_what_changed` of `content.rs`: where the
/// bot of that case is handed a new scene, a file of this host's folder is edited.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn editing_a_node_hosts_folder_reaches_the_visitor_which_fetches_only_what_changed() {
    let node = start_node(2).await;
    let folder = Folder::new("nh-edit-reaches-visitor");
    let big = big_blob(2);
    let first = write_scene(&folder, LAMP, &big);
    let (host, guest) = host_and_guest("edit", &node, 4100, &folder).await;
    let look = || describe_all(&[&guest], &[&host]);
    until("the guest holds the first scene", || guest.scenes() == first.complete(host.key()), look).await;
    let before = guest.stats();

    // The lamp's file is rewritten. The main file, the pillar and the large file stay as they are.
    let second = write_scene(&folder, BRIGHTER_LAMP, &big);
    assert_ne!(second.name, first.name);
    for same in [0, BIG, 3] {
        assert_eq!(second.manifest.blobs[same], first.manifest.blobs[same]);
    }
    assert_ne!(second.manifest.blobs[THE_LAMP], first.manifest.blobs[THE_LAMP]);
    let took = until(
        "the host serves the edited folder and the guest holds it",
        || host.scene() == Some(second.name.hash) && guest.scenes() == second.complete(host.key()),
        look,
    )
    .await;
    println!("an edit of the folder had reached the visitor {} after it was written", ms(took));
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
    assert_eq!(after.left, 0, "the link stayed open through the reload");
    assert_eq!(host.counters().scene_load_failures, 0);
    assert_eq!(host.folder_errors(), Vec::<String>::new());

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
    assert_eq!(host.scene_log(), [SceneNote::Loaded(first.name.hash), SceneNote::Loaded(second.name.hash)]);
}

/// Mirrors `a_visitor_that_leaves_and_comes_back_fetches_nothing_it_already_holds` of `content.rs`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn a_visitor_that_leaves_a_node_host_and_comes_back_fetches_nothing_it_already_holds() {
    let node = start_node(3).await;
    let folder = Folder::new("nh-leave-and-return");
    let expected = write_scene(&folder, LAMP, &big_blob(3));
    let (host, guest) = host_and_guest("return", &node, 4200, &folder).await;
    let look = || describe_all(&[&guest], &[&host]);
    until("the guest holds the scene", || guest.scenes() == expected.complete(host.key()), look).await;
    until(
        "the host has counted what the guest received",
        || host.counters().blob_bytes_sent == guest.stats().blob_bytes_received,
        look,
    )
    .await;
    let (served, fetched) = (host.counters(), guest.stats());
    let guests_bytes = || (guest.stats().blob_bytes_sent, guest.stats().blob_bytes_received);
    let hosts_bytes = || (host.counters().blob_bytes_sent, host.counters().blob_bytes_received);

    // Out of the block, to where the guest still sees it and stays linked to the host: the visit is over
    // and so is the scene. What was fetched is kept.
    guest.set_movement(Movement::Stand { at: [30.0, 5.0] });
    until(
        "the visit is over and the scene with it",
        || guest.visits().is_empty() && guest.scenes().is_empty() && host.visitors().is_empty(),
        look,
    )
    .await;
    assert_eq!(scene_log(&guest).last(), Some(&BotEvent::SceneGone { host: host.key() }));
    assert_eq!(guest.stats().left, 0, "the link outlived the visit");
    assert_eq!(host.status().serving, 0);
    holds_all_of(&guest, &expected).await;

    // Back in. The scene is whole at once, and not a byte crosses the blob channel either way.
    guest.set_movement(Movement::Stand { at: [28.0, 30.0] });
    until("the guest holds the scene again", || guest.scenes() == expected.complete(host.key()), look).await;
    assert_eq!(guests_bytes(), (fetched.blob_bytes_sent, fetched.blob_bytes_received));
    assert_eq!(hosts_bytes(), (served.blob_bytes_sent, served.blob_bytes_received));
    assert_eq!((guest.stats().scenes_known, guest.stats().scenes_complete), (2, 2));
    until("the host has named its scene a second time", || host.counters().scenes_sent == 2, look).await;

    // And away so far that the link to the host is closed, and back: a new link, the scene named anew, and
    // still nothing to fetch.
    guest.set_movement(Movement::Stand { at: [630.0, 30.0] });
    until(
        "host and guest have left each other",
        || {
            guest.stats().introduced_now == 0
                && guest.peers().is_empty()
                && guest.scenes().is_empty()
                && host.status().links == HostLinks { open: 0, opening: 0 }
        },
        look,
    )
    .await;
    guest.set_movement(Movement::Stand { at: [28.0, 30.0] });
    until(
        "the guest holds the scene over a new link",
        || guest.scenes() == expected.complete(host.key()) && has_joined_host_and(&guest, &host, &[]),
        look,
    )
    .await;
    assert!(guest.stats().joined >= 2, "the link was not a new one");
    assert_eq!(guests_bytes(), (fetched.blob_bytes_sent, fetched.blob_bytes_received));
    assert_eq!(hosts_bytes(), (served.blob_bytes_sent, served.blob_bytes_received));
    assert_eq!((guest.stats().scenes_known, guest.stats().scenes_complete, guest.stats().scenes_refused), (3, 3, 0));
    holds_all_of(&guest, &expected).await;
    assert_eq!((guest.stats().blob_sends_refused, host.counters().blob_sends_refused), (0, 0));
}

/// Not mirrored from a case of the bot's, which reads no folder. It is the like of
/// `a_scene_that_is_not_taken_leaves_the_last_good_scene_until_one_is` of `content.rs`, for a folder.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn a_node_hosts_folder_that_stops_loading_keeps_the_last_good_scene_until_it_loads_again() {
    let node = start_node(4).await;
    let folder = Folder::new("nh-corrupted-keeps-last-good");
    let big = big_blob(4);
    let good = write_scene(&folder, LAMP, &big);
    let (host, guest) = host_and_guest("stops-loading", &node, 4300, &folder).await;
    let look = || describe_all(&[&guest], &[&host]);
    until("the guest holds the scene", || guest.scenes() == good.complete(host.key()), look).await;
    let good_block_file = std::fs::read(folder.path().join(BLOCK_FILE)).unwrap();

    // `block.json` is cut off in the middle.
    folder.write(BLOCK_FILE, &good_block_file[..good_block_file.len() / 2]);
    until("the host says what is wrong", || !host.folder_errors().is_empty(), look).await;
    let errors = host.folder_errors();
    assert!(is_one_line_about(&errors, BLOCK_FILE), "{errors:?}");
    assert_eq!(host.counters().scene_load_failures, 1);
    let failed = SceneNote::Failed { lines: errors, in_force: Some(good.name.hash) };
    assert_eq!(host.scene_log(), [SceneNote::Loaded(good.name.hash), failed]);
    let the_good_scene_stands = |failures: u64| {
        let counted = host.counters();
        host.scene() == Some(good.name.hash)
            && guest.scenes() == good.complete(host.key())
            && (counted.scene_loads, counted.scene_load_failures, counted.scenes_sent) == (1, failures, 1)
    };
    stays(
        "the last good scene is served and the failure is reported once",
        Duration::from_millis(2500),
        || the_good_scene_stands(1),
        look,
    )
    .await;

    // `block.json` is whole again but a file it names is gone: another failure, named by that file.
    folder.remove("parts/lamp.js");
    folder.write(BLOCK_FILE, &good_block_file);
    until("the host says a file is missing", || is_one_line_about(&host.folder_errors(), "parts/lamp.js"), look).await;
    stays("the last good scene is still served", Duration::from_millis(1500), || the_good_scene_stands(2), look).await;

    // Somebody who arrives while the folder is broken gets the last good scene, all of it.
    let mut config = standing(&[addr_of(&node)], 4300, 2, [32.0, 30.0]);
    config.client.visit_retry_ms = 20;
    let late = start(config).await;
    let look = || describe_all(&[&guest, &late], &[&host]);
    until("a later guest holds the good scene", || late.scenes() == good.complete(host.key()), look).await;
    holds_all_of(&late, &good).await;
    assert!(is_one_line_about(&host.folder_errors(), "parts/lamp.js"), "the folder is still broken");

    // The file is put back, rewritten: the folder loads again, as a new scene that reaches both guests.
    let mended = write_scene(&folder, BRIGHTER_LAMP, &big);
    until(
        "the mended folder is served and both guests hold it",
        || {
            host.scene() == Some(mended.name.hash)
                && host.folder_errors().is_empty()
                && guest.scenes() == mended.complete(host.key())
                && late.scenes() == mended.complete(host.key())
        },
        look,
    )
    .await;
    holds_all_of(&guest, &mended).await;
    holds_all_of(&late, &mended).await;
    assert_eq!(host.counters().scene_load_failures, 2);
    assert_eq!((guest.stats().scenes_refused, late.stats().scenes_refused), (0, 0));
    assert_eq!(host.scene_log().last(), Some(&SceneNote::Loaded(mended.name.hash)));
}

/// Not mirrored from a case of the bot's, which runs no program: the host's check of the outside.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn an_edit_that_breaks_the_outside_is_not_served_by_a_node_host_and_the_last_good_scene_stays() {
    let node = start_node(8).await;
    let folder = Folder::new("nh-broken-outside-keeps-last-good");
    let big = big_blob(8);
    let good = write_scene(&folder, LAMP, &big);
    let (host, guest) = host_and_guest("broken-outside", &node, 4700, &folder).await;
    let look = || describe_all(&[&guest], &[&host]);
    until("the guest holds the scene", || guest.scenes() == good.complete(host.key()), look).await;
    let the_good_scene_stands = |failures: u64| {
        let counted = host.counters();
        host.scene() == Some(good.name.hash)
            && guest.scenes() == good.complete(host.key())
            && (counted.scene_loads, counted.scene_load_failures, counted.scenes_sent) == (1, failures, 1)
    };

    // The lamp's file is edited into one that loads as a file and fails when the outside runs. The
    // folder is in order as a folder, so only the host's own check can know.
    folder.write("parts/lamp.js", BROKEN_LAMP);
    until("the host says what is wrong", || !host.folder_errors().is_empty(), look).await;
    let errors = host.folder_errors();
    let verdict = the_verdict(&errors);
    assert_eq!((verdict.what.as_str(), verdict.code.as_str()), ("FAILED while running", "not-finite"), "{errors:?}");
    // Where the author's slip is: the line of the lamp's file that calls the writer, and what the writer
    // says of the call.
    assert!(verdict.is_at("parts/lamp.js", 4, BROKEN_LAMPS_MESSAGE), "{errors:?}");
    stays(
        "the last good scene is served, to the guest too, and the failure is reported once",
        Duration::from_millis(2500),
        || the_good_scene_stands(1),
        look,
    )
    .await;
    let failed = SceneNote::Failed { lines: errors, in_force: Some(good.name.hash) };
    assert_eq!(host.scene_log(), [SceneNote::Loaded(good.name.hash), failed.clone()]);

    // The slip is mended into a lamp that runs and stands two metres out of the block's box: what the
    // outside draws does not pass the check every visitor makes, and is not served either.
    folder.write("parts/lamp.js", TALL_LAMP);
    until("the host says what is wrong now", || host.counters().scene_load_failures == 2, look).await;
    let errors = host.folder_errors();
    let verdict = the_verdict(&errors);
    assert_eq!(
        (verdict.what.as_str(), verdict.code.as_str()),
        ("REFUSED after building", "mesh-outside"),
        "{errors:?}"
    );
    stays("the last good scene is still served", Duration::from_millis(1500), || the_good_scene_stands(2), look).await;
    let refused = SceneNote::Failed { lines: errors, in_force: Some(good.name.hash) };
    assert_eq!(host.scene_log(), [SceneNote::Loaded(good.name.hash), failed, refused]);

    // The lamp is made to fit, and the folder is served again as a new scene.
    let mended = write_scene(&folder, BRIGHTER_LAMP, &big);
    until(
        "the mended folder is served",
        || {
            host.scene() == Some(mended.name.hash)
                && host.folder_errors().is_empty()
                && guest.scenes() == mended.complete(host.key())
        },
        look,
    )
    .await;
    holds_all_of(&guest, &mended).await;
}

/// Not mirrored from a case of the bot's, which has no such command: `reload`, as an author's agent
/// uses it between two edits. It walks the folder through the states of the two cases above, and
/// through the other ways in which a folder does not load.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn asked_to_reload_a_node_host_reads_its_folder_now_and_gives_the_verdict() {
    let node = start_node(9).await;
    let folder = Folder::new("nh-reload");
    let big = noise(9, 3 * BLOB_CHUNK_LEN);
    let good = write_scene(&folder, LAMP, &big);
    let (host, guest) = host_and_guest("reload", &node, 4750, &folder).await;
    let look = || describe_all(&[&guest], &[&host]);
    let reload = || tokio::task::block_in_place(|| host.reload());
    // What the host says of a folder it does not serve, which leaves the good scene in force.
    let refused = |why: &str| {
        let Outcome::Refused { errors, in_force } = reload() else { panic!("{why} was served\n{}", look()) };
        assert_eq!(in_force, Some(good.name.hash), "{why}");
        assert_eq!((host.scene(), host.folder_errors()), (Some(good.name.hash), errors.clone()), "{why}");
        errors
    };
    until("the guest holds the scene", || guest.scenes() == good.complete(host.key()), look).await;
    assert_eq!(reload(), Outcome::Loaded { manifest: good.name.hash, changed: false });

    // An outside that fails: the verdict is what is wrong, and which scene stays.
    folder.write("parts/lamp.js", BROKEN_LAMP);
    let errors = refused("an outside that fails");
    let verdict = the_verdict(&errors);
    assert_eq!((verdict.what.as_str(), verdict.code.as_str()), ("FAILED while running", "not-finite"), "{errors:?}");
    assert!(verdict.is_at("parts/lamp.js", 4, BROKEN_LAMPS_MESSAGE), "{errors:?}");
    folder.write("parts/lamp.js", LAMP);
    assert_eq!(reload(), Outcome::Loaded { manifest: good.name.hash, changed: false });

    // A folder that does not load, in four ways. `block.json` is cut off in the middle.
    let good_block_file = std::fs::read(folder.path().join(BLOCK_FILE)).unwrap();
    folder.write(BLOCK_FILE, &good_block_file[..good_block_file.len() / 2]);
    let errors = refused("half a block.json");
    assert!(is_one_line_about(&errors, BLOCK_FILE), "{errors:?}");
    // It has a member that is none of `size`, `main` and `files`.
    folder.write(BLOCK_FILE, br#"{ "size": [10, 5, 10], "things": [] }"#);
    let errors = refused("a block.json with a member nobody knows");
    assert!(is_one_line_about(&errors, BLOCK_FILE), "{errors:?}");
    // It names files and its main file is none of them.
    folder.write(BLOCK_FILE, br#"{ "size": [10, 5, 10], "files": ["pillar.js", "parts/lamp.js"] }"#);
    let errors = refused("a block.json whose files do not hold the main file");
    assert!(is_one_line_about(&errors, BLOCK_FILE), "{errors:?}");
    // And a file it names is a link, here to a file with the very bytes: no link is followed, wherever
    // it points.
    let elsewhere = Folder::new("nh-reload-elsewhere");
    elsewhere.write("lamp.js", LAMP);
    folder.write(BLOCK_FILE, &good_block_file);
    folder.remove("parts/lamp.js");
    std::os::unix::fs::symlink(elsewhere.path().join("lamp.js"), folder.path().join("parts/lamp.js")).unwrap();
    let errors = refused("a folder with a link");
    assert!(is_one_line_about(&errors, "parts/lamp.js"), "{errors:?}");
    folder.remove("parts/lamp.js");
    assert_eq!(guest.scenes(), good.complete(host.key()), "the guest still holds the good scene");

    // Mended: the verdict names the new scene, which is in force when the answer comes. The host may have
    // looked by itself in between, so only a second answer is sure to say that nothing changed.
    let mended = write_scene(&folder, BRIGHTER_LAMP, &big);
    let Outcome::Loaded { manifest, .. } = reload() else { panic!("the mended folder was refused\n{}", look()) };
    assert_eq!(manifest, mended.name.hash);
    assert_eq!((host.scene(), host.folder_errors()), (Some(mended.name.hash), Vec::new()));
    assert_eq!(reload(), Outcome::Loaded { manifest: mended.name.hash, changed: false });
    until("the guest holds the mended scene", || guest.scenes() == mended.complete(host.key()), look).await;
    assert_eq!(host.scene_log().last(), Some(&SceneNote::Loaded(mended.name.hash)));

    // Left to defaults, `block.json` names the main file alone: a folder of one file, whose others are
    // not read though they lie there.
    let alone: &[u8] = b"export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n";
    folder.write("main.js", alone);
    folder.write(BLOCK_FILE, br#"{ "size": [10, 5, 10] }"#);
    let one_file = Manifest {
        size: [10, 5, 10],
        blobs: vec![BlobRef::of(alone).unwrap()],
        files: vec![ProgramFile { path: "main.js".to_owned(), blob: 0 }],
        main: 0,
    };
    let name = BlobRef::of(&one_file.encode().expect("a valid manifest")).unwrap();
    let Outcome::Loaded { manifest, .. } = reload() else { panic!("a folder of one file was refused\n{}", look()) };
    assert_eq!(manifest, name.hash);
    until(
        "the guest holds the scene of one file",
        || guest.scenes().first().map(|scene| scene.manifest) == Some(name),
        look,
    )
    .await;
    assert_eq!(guest.blob(name.hash).await.map(|bytes| Manifest::decode(&bytes)), Some(Ok(one_file)));
}

/// Mirrors `a_hosting_bot_claims_the_ground_it_stands_on_and_others_see_its_block_come_and_go` of
/// `e2e.rs`. Host and rival are both Node hosts, so the rival waits as a Node host waits before it claims
/// again: ten seconds, where the bot of that case waits 200 ms.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn a_node_host_claims_the_box_it_is_given_and_others_see_its_block_come_and_go() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let folder = Folder::new("nh-come-and-go");
    write_scene(&folder, LAMP, &noise(1, 100));
    let hosting = |index: u32, at: [f32; 2]| HostSetup::around(&folder.path(), &nodes, 300, index, at);

    let host = NodeHost::start("come-and-go", hosting(0, [30.0, 30.0])).await;
    let visitor = start(standing(&nodes, 300, 1, [20.0, 20.0])).await;
    until("the host's block is live", || host.hosting().is_some(), || describe_all(&[&visitor], &[&host])).await;
    let bounds = BlockBounds { min: [25, 25], size: [10, 10], height: 5 };
    assert_eq!(host.hosting(), Some(bounds));
    assert_eq!(node.counters().now.blocks, 1);

    // The visitor is told of it, with the host's key and the identity its key file gives.
    until("the visitor sees the block", || !visitor.blocks().is_empty(), || describe_all(&[&visitor], &[&host])).await;
    let seen = Block { host: host.key(), owner: host.identity(), bounds, max_visitors: 16 };
    assert_eq!(visitor.blocks(), [seen]);
    assert_eq!((host.key(), host.identity()), expected(300, 0));
    assert_eq!(visitor.stats().blocks_seen_now, 1);

    // A second host two metres away wants ground that is taken, and is refused.
    let rival = NodeHost::start("rival", hosting(2, [32.0, 32.0])).await;
    let refused =
        || rival.events_of("block-refused").iter().filter(|event| event.text("reason") == Some("taken")).count();
    until("the rival is refused", || refused() >= 1, || describe_all(&[&visitor], &[&host, &rival])).await;
    assert_eq!(rival.hosting(), None);
    assert_eq!(node.counters().now.blocks, 1);

    // The block lasts as long as its host: when the host leaves, the ground is free, the visitor
    // sees the block go, and the rival's next attempt is granted.
    host.stop().await;
    until("the rival's block is live", || rival.hosting().is_some(), || describe_all(&[&visitor], &[&rival])).await;
    let rivals =
        Block { host: rival.key(), owner: rival.identity(), bounds: rival.hosting().unwrap(), max_visitors: 16 };
    assert_eq!(rivals.bounds, BlockBounds { min: [27, 27], size: [10, 10], height: 5 });
    until(
        "the visitor sees only the rival's block",
        || visitor.blocks() == [rivals],
        || describe_all(&[&visitor], &[&rival]),
    )
    .await;
    assert!(refused() >= 1 && rival.events_of("block-live").len() == 1);
}

/// Mirrors `a_block_is_claimed_again_when_its_node_comes_back` of `e2e.rs`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn a_node_hosts_block_is_claimed_again_when_its_node_comes_back() {
    let node = start_node(1).await;
    let (addr, nodes) = (node.local_addr(), [addr_of(&node)]);
    let folder = Folder::new("nh-claimed-again");
    // A smaller block than in the other cases: the host claims the size its folder gives.
    let expected = write_scene_in(&folder, [8, 4, 8], LAMP, &noise(1, 100));
    let mut setup = HostSetup::around(&folder.path(), &nodes, 301, 0, [-30.0, 30.0]);
    setup.place = bounds_around(setup.at, [8, 8], 4);
    let host = NodeHost::start("claimed-again", setup).await;
    let visitor = start(standing(&nodes, 301, 1, [-20.0, 20.0])).await;
    let look = || describe_all(&[&visitor], &[&host]);
    until("the visitor sees the block", || visitor.blocks().len() == 1, look).await;
    let bounds = host.hosting().expect("a block others see is live");
    assert_eq!(bounds, BlockBounds { min: [-34, 26], size: [8, 8], height: 4 });
    assert_eq!(visitor.blocks()[0].bounds, bounds);
    // The size is part of what it serves.
    until("the host serves its folder", || host.scene() == Some(expected.name.hash), look).await;

    node.stop().await;
    until("both know the block is down", || host.hosting().is_none() && visitor.blocks().is_empty(), look).await;
    assert!(!host.events_of("block-suspended").is_empty());
    until("the host knows its node is gone", || !host.status().nodes[0].ready, look).await;

    // The node remembers nothing, so the claim is the host's to make again, and it does.
    let node = start_node_at(addr, 1).await;
    until("the block is live and seen again", || host.hosting() == Some(bounds) && visitor.blocks().len() == 1, look)
        .await;
    assert_eq!(node.counters().now.blocks, 1);
    assert_eq!(host.events_of("block-live").len(), 2, "the claim was granted twice");
    assert!(host.events_of("block-refused").is_empty());
}

/// Mirrors `a_full_block_refuses_a_second_visitor_and_admits_it_once_the_first_has_left` of `e2e.rs`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs node, the built WASM (scripts/build-wasm.sh), a built mv-bot and apps/host"]
async fn a_node_hosts_full_block_refuses_a_second_visitor_and_admits_it_once_the_first_has_left() {
    /// How long a refused visitor waits before it asks again here: less than the usual five seconds, to
    /// keep the test short.
    const RETRY: Duration = Duration::from_secs(2);
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let folder = Folder::new("nh-full-block");
    write_scene(&folder, LAMP, &noise(1, 100));
    // A block for one visitor, and two bots standing in it.
    let mut setup = HostSetup::around(&folder.path(), &nodes, 311, 0, [30.0, 30.0]);
    setup.max_visitors = 1;
    let host = NodeHost::start("full-block", setup).await;
    let standing_in_it = |index: u32, at: [f32; 2]| {
        let mut config = standing(&nodes, 311, index, at);
        config.client.visit_retry_ms = RETRY.as_millis() as u32;
        config
    };
    let first = start(standing_in_it(1, [28.0, 30.0])).await;
    until(
        "the first is a visitor",
        || visits_only(&first, host.key()) && host.visitors() == [first.key()],
        || describe_all(&[&first], &[&host]),
    )
    .await;
    let second = start(standing_in_it(2, [32.0, 30.0])).await;
    let bots = [&first, &second];
    let look = || describe_all(&bots, &[&host]);
    let refused = VisitView { host: host.key(), status: VisitStatus::Refused(VisitRefusal::Full) };
    until("the second is refused", || second.visits() == [refused], look).await;

    // The second asks again every two seconds, and every time the first keeps its place.
    let one_in = || {
        visits_only(&first, host.key())
            && host.visitors() == [first.key()]
            && second.visits() == [refused]
            && (second.stats().visits_refused, second.stats().visits_started, second.stats().visiting_now) == (1, 0, 0)
    };
    stays("exactly one is a visitor, and the other counts one refusal", RETRY * 2, one_in, look).await;
    until("the node counts one visit", || node.counters().now.visits == 1, look).await;
    // Full or not, the three stand within a few metres of each other, and so are joined all the same.
    until(
        "all three have joined each other",
        || has_joined_host_and(&first, &host, &[&second]) && has_joined_host_and(&second, &host, &[&first]),
        look,
    )
    .await;

    // The first walks away. The next time the second asks there is room.
    first.set_movement(Movement::WalkTo { to: [28.0, 0.0], speed: 10.0 });
    until(
        "the second has the first's place",
        || visits_only(&second, host.key()) && host.visitors() == [second.key()] && first.visits().is_empty(),
        look,
    )
    .await;
    let over = logged_at(&first, BotEvent::VisitOver { host: host.key() }).expect("the first left");
    let admitted = logged_at(&second, BotEvent::VisitStarted { host: host.key() }).expect("the second got in");
    let waited = admitted.checked_duration_since(over).expect("nobody is admitted before there is room");
    println!("full block: the second was admitted {} after the first left", ms(waited));
    // The slack is for a slow machine. Nothing else would bring the second in: the node keeps no queue.
    assert!(waited < RETRY + Duration::from_secs(5), "the second's next attempt was admitted, {waited:?} later");
    assert_eq!(
        visit_log(&second),
        [
            BotEvent::VisitRefused { host: host.key(), reason: VisitRefusal::Full },
            BotEvent::VisitStarted { host: host.key() }
        ]
    );
    assert_eq!((second.stats().visits_refused, second.stats().visits_started, second.stats().visiting_now), (1, 1, 1));
    assert_eq!((first.stats().visiting_now, host.visitors().len()), (0, 1));

    // The first comes back and is refused in its turn: nobody is turned out to make room.
    first.set_movement(Movement::WalkTo { to: [28.0, 30.0], speed: 10.0 });
    until("the first is refused", || first.visits() == [refused] && visits_only(&second, host.key()), look).await;
    // The second stops altogether, and its visit ends with its session.
    let second_was = second.key();
    second.stop().await;
    until(
        "the first is a visitor again",
        || visits_only(&first, host.key()) && host.visitors() == [first.key()],
        || describe_all(&[&first], &[&host]),
    )
    .await;
    assert_eq!(
        visit_log(&first),
        [
            BotEvent::VisitStarted { host: host.key() },
            BotEvent::VisitOver { host: host.key() },
            BotEvent::VisitRefused { host: host.key(), reason: VisitRefusal::Full },
            BotEvent::VisitStarted { host: host.key() }
        ]
    );
    assert_eq!(second_was, expected(311, 2).0);
    assert_eq!(
        host.visitor_log(),
        [(first.key(), true), (first.key(), false), (second_was, true), (second_was, false), (first.key(), true)]
    );
    assert_eq!((first.stats().visits_started, first.stats().visits_refused), (2, 1));
    assert_eq!(host.visitors().len(), 1);
}

/// A case here and the case it mirrors claim the same ground: the box [`HostSetup::around`] gives a
/// Node host is the box a bot made with [`hosting_at`] claims where it stands.
#[test]
fn the_node_host_of_these_cases_is_given_the_box_the_hosting_bot_of_the_mirrored_cases_claims() {
    let setup = HostSetup::around(std::path::Path::new("no folder is read"), &[], 1, 0, [30.0, 30.0]);
    let plan: HostPlan = hosting_at(&[], 1, 0, [30.0, 30.0], 16).hosting.expect("it hosts");
    assert_eq!((plan.side, plan.height, plan.max_visitors), ([10, 10], [5, 5], setup.max_visitors));
    assert_eq!(setup.place, bounds_around(setup.at, [plan.side[0], plan.side[0]], plan.height[0]));
    assert_eq!(setup.place, BlockBounds { min: [25, 25], size: [10, 10], height: 5 });
    // And the folder these cases write says that size, so the scene a Node host serves is the scene the
    // bot of the mirrored case is handed.
    let folder = Folder::new("nh-the-box");
    let written = write_scene(&folder, LAMP, b"big");
    assert_eq!(written.manifest.size, [setup.place.size[0], setup.place.height, setup.place.size[1]]);
    let block: serde_json::Value =
        serde_json::from_slice(&std::fs::read(folder.path().join(BLOCK_FILE)).unwrap()).expect("block.json is JSON");
    assert_eq!(block["size"], serde_json::json!([10, 5, 10]));
    assert_eq!(block["main"], "main.js");
    let mut named: Vec<&str> = block["files"].as_array().unwrap().iter().map(|file| file.as_str().unwrap()).collect();
    named.sort_unstable();
    let listed: Vec<&str> = written.manifest.files.iter().map(|file| file.path.as_str()).collect();
    assert_eq!(named, listed);
    assert_eq!(written.manifest.main_path(), "main.js");
    for file in &written.manifest.files {
        let bytes = std::fs::read(folder.path().join(&file.path)).expect("a file the manifest names is written");
        assert_eq!(BlobRef::of(&bytes), Some(written.manifest.blobs[usize::from(file.blob)]), "{}", file.path);
    }
}
