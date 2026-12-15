//! A block's host run as a child process: `mv-host`, the host written for Node, started on a block
//! folder the way its author starts it, watched through the lines it prints and asked through its
//! control socket. It stands where a hosting bot stands in the other tests, so a case about serving
//! a scene can be written once against a bot and once against it. A bot is handed its scene in
//! memory; this host reads a folder, checks the program in it and watches it, which no bot does.
//!
//! Nothing of the host is linked into the test: all that is known of it comes over its standard
//! output and its control socket, as an author's own tools would learn it.
//!
//! # What is needed
//!
//! * `node`, or the program the variable `MV_HOST_NODE` names;
//! * `apps/host/bin/mv-host.mjs` of this repository, or the file `MV_HOST_SCRIPT` names, with
//!   whatever it imports (the built WASM among it);
//! * the built `mv-bot`, which cargo builds for these tests: it prints the host's key file.
//!
//! # What is expected of the host
//!
//! The host is started as
//!
//! ```text
//! node mv-host.mjs run <folder> --node <id>@<ws url> [--node ...] --corner <x,z> --at <x,z>
//!      --max-visitors <n> --key <file> --rtc-bind 127.0.0.1 --json --control <socket path>
//! ```
//!
//! with the repository as its working directory and nothing on its standard input. Every value is a
//! word of its own after its flag, and a value may begin with a minus sign, as in `--at -30,30`.
//!
//! **The folder** holds a file `block.json` and the files of one program:
//!
//! ```json
//! { "size": [10, 5, 10], "main": "main.js", "files": ["main.js", "parts/lamp.js"] }
//! ```
//!
//! `size` is the block's box in whole metres, wide (x), high (y) and deep (z), and must be there.
//! `main` is `main.js` if left out, and `files` is the main file alone if left out and must hold it.
//! Any other member is refused. Only `block.json` and the files it names are read, each a plain file
//! inside the folder: a link is refused wherever it points.
//!
//! **The block** the host claims has the corner `--corner` gives, in whole metres, and from there the
//! size `block.json` gives: `[x, y, z]` is `x` metres along x, `z` along z and `y` high. `--at` is
//! where the host stands.
//!
//! **The manifest** of a folder that loads has the folder's files in the order of their paths' bytes,
//! each blob once in the order in which those files first name it, the main file by its place among
//! the files, and `block.json`'s size.
//!
//! **The check.** The host serves a folder only if its program's `outside` runs and what it draws
//! passes the check every visitor makes. A folder it does not serve it says one line about for each
//! thing that is wrong:
//!
//! * `block.json: <what>` or `<path of a file>: <what>` for a folder that does not load;
//! * `outside: FAILED while running (<kind>)` for a program whose outside fails, as it is or
//!   followed by `: <file>:<line>:<column>: <message>`;
//! * `outside: REFUSED after building (<code>)` for a drawing that does not pass, as it is or
//!   followed by `: <what the refusal says>`.
//!
//! [`Verdict`] reads the last two.
//!
//! **Standard output** carries one JSON object a line and nothing else ([`HostEvent`]): a number
//! `t`, Unix milliseconds, a string `event`, and the event's own members. The harness reads these
//! members and no others:
//!
//! | `event` | Members read |
//! |---|---|
//! | `started`, `node-ready`, `node-lost`, `block-live`, `block-suspended`, `stopping` | none |
//! | `block-refused` | `reason`: `out-of-bounds`, `not-owner`, `identity-hosting` or `taken` |
//! | `scene-loaded` | `manifest`: the name of the manifest now in force, 64 hex digits |
//! | `folder-failed` | `lines`: strings, what is wrong, as above; `inForce`: the manifest still in force, 64 hex digits, or null or absent if there is none |
//! | `visitor-joined`, `visitor-left` | `peer`: the visitor's key, 64 hex digits |
//! | `program-started`, `program-ended`, `program-log` | none: what the program's host half does and writes |
//!
//! **The control socket** is a Unix stream socket at the path given. A request is one connection:
//! the harness writes one JSON object and a newline, reads one line, and closes.
//!
//! * `{"cmd":"status"}` is answered with [`HostStatus`], as one object on one line.
//! * `{"cmd":"reload"}` is answered once the folder has been read and checked, with [`Outcome`]:
//!   `{"ok":true,"manifest":<64 hex digits>,"changed":<bool>}`, or
//!   `{"ok":false,"errors":[<string>...],"inForce":<64 hex digits>}` with `inForce` null or absent
//!   if no scene is in force.
//!
//! The socket answers `status` before the host has signed in anywhere: the harness takes the first
//! answer as the sign that the host runs.
//!
//! **Stopping.** Sent the terminate signal, the host packs its block up, leaves, prints `stopping`
//! as its last line and exits with status 0.
//!
//! **`mv-host key --key <file>`** exits with status 0 and prints the identity and the device key the
//! file gives, each as 64 lowercase hex digits somewhere in its standard output, and neither seed.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use mv_bot::{NodeAddr, parse_hex32};
use mv_proto::mv_identity::{Bytes32, DevicePublicKey, IdentityId};
use mv_proto::{BlockBounds, PeerKey};
use serde::Deserialize;
use serde_json::{Map, Value};

use super::PATIENCE;

/// The variable that names the program Node's host is run with. Without it, `node` is.
pub const NODE_VARIABLE: &str = "MV_HOST_NODE";

/// The variable that names the host's script. Without it, `apps/host/bin/mv-host.mjs` of this
/// repository is.
pub const SCRIPT_VARIABLE: &str = "MV_HOST_SCRIPT";

/// How long one answer of the control socket to `status` may take. A host that is alive answers
/// at once.
const ANSWER_WITHIN: Duration = Duration::from_secs(10);

/// How often the harness asks again while it waits.
const ASK_EVERY: Duration = Duration::from_millis(5);

/// This repository, which the host's script lies in and is run from.
pub fn repository() -> PathBuf {
    let bot = Path::new(env!("CARGO_MANIFEST_DIR"));
    bot.ancestors().nth(2).expect("the bot lies in apps/bot of the repository").to_owned()
}

/// The program the host is run with: what [`NODE_VARIABLE`] names, or `node`.
pub fn node_program() -> OsString {
    std::env::var_os(NODE_VARIABLE).unwrap_or_else(|| "node".into())
}

/// The host's script: what [`SCRIPT_VARIABLE`] names, or `apps/host/bin/mv-host.mjs` of this
/// repository.
pub fn host_script() -> PathBuf {
    std::env::var_os(SCRIPT_VARIABLE).map_or_else(|| repository().join("apps/host/bin/mv-host.mjs"), PathBuf::from)
}

/// The built `mv-bot`: it prints a host's key file.
pub fn bot_program() -> &'static str {
    env!("CARGO_BIN_EXE_mv-bot")
}

/// The host's script, if it is there. Panics, saying what is missing and how to name another, if
/// it is not: every case that needs the host fails here first, with nothing else started.
fn script_that_is_there() -> PathBuf {
    let script = host_script();
    assert!(
        script.is_file(),
        "the Node host is not there: {} is no file. These cases run apps/host of this repository. To run another \
         host, name its script with {SCRIPT_VARIABLE} (and another node with {NODE_VARIABLE})",
        script.display()
    );
    script
}

/// A command that runs the host's script with Node, in the repository. Panics if the script is
/// not there.
fn host_command() -> Command {
    let script = script_that_is_there();
    let mut command = Command::new(node_program());
    command.arg(script).current_dir(repository());
    command
}

/// Bytes as lowercase hex digits, two for each: how the host writes a key, an identity and the
/// name of a manifest.
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The 32 bytes that `digits` name, which the host wrote as `what`. Panics if they are not 64 hex
/// digits.
fn unhex(digits: &str, what: &str) -> [u8; 32] {
    parse_hex32(digits).unwrap_or_else(|| panic!("the host writes {what} as {digits:?}, which is not 64 hex digits"))
}

/// A host's key file, of a test's own. It holds secrets, and is removed when the test is over.
pub struct KeyFile(PathBuf);

impl KeyFile {
    /// Where the file is.
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for KeyFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Writes the key file of the host that is bot `index` of `seed`, as `mv-bot key` prints it, to a
/// file of the test's own that only this user can read. `name` is the test's own, as for a
/// [`Folder`](super::Folder).
pub fn write_key_file(name: &str, seed: u64, index: u32) -> KeyFile {
    let printed = Command::new(bot_program())
        .args(["key", "--seed", &seed.to_string(), "--index", &index.to_string()])
        .output()
        .expect("mv-bot runs");
    assert!(printed.status.success(), "mv-bot key failed: {}", String::from_utf8_lossy(&printed.stderr));
    let path = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("host-{name}.key"));
    // A run that was killed may have left one behind, and `mode` applies only to a file that is made.
    let _ = std::fs::remove_file(&path);
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path);
    let file = file.as_mut().expect("the key file can be made");
    file.write_all(&printed.stdout).expect("the key file can be written");
    KeyFile(path)
}

/// Runs `mv-host key --key <key_file>` and returns what it gave. Panics if the host is not there.
pub fn host_key(key_file: &KeyFile) -> Output {
    host_command().arg("key").arg("--key").arg(key_file.path()).output().expect("node runs: is it installed?")
}

/// How a host is started: everything `mv-host run` is told on its command line.
#[derive(Clone, Debug)]
pub struct HostSetup {
    /// The block folder it serves.
    pub folder: PathBuf,
    /// The nodes of its world, all of them.
    pub nodes: Vec<NodeAddr>,
    /// With `index`, which bot's identity and device key it has: its key file is the one
    /// `mv-bot key` prints for them.
    pub seed: u64,
    /// Which bot of the seed.
    pub index: u32,
    /// The box it is to claim: its corner is given to the host, and its size must be the one the
    /// folder's `block.json` gives.
    pub place: BlockBounds,
    /// Where it stands, as `[x, z]`.
    pub at: [f32; 2],
    /// The most visitors it says it serves.
    pub max_visitors: u16,
}

impl HostSetup {
    /// A host that is bot `index` of `seed`, stands at `at` and claims a box ten metres on a side
    /// and five high around it, for 16 visitors: the block of a bot made with
    /// [`hosting_at`](super::hosting_at). The folder's `block.json` must give the size `[10, 5, 10]`.
    pub fn around(folder: &Path, nodes: &[NodeAddr], seed: u64, index: u32, at: [f32; 2]) -> HostSetup {
        let place = mv_bot::bounds_around(at, [10, 10], 5);
        HostSetup { folder: folder.to_owned(), nodes: nodes.to_vec(), seed, index, place, at, max_visitors: 16 }
    }
}

/// One line the host printed: something that happened to it.
#[derive(Clone, Debug, PartialEq)]
pub struct HostEvent {
    /// When, in Unix milliseconds by the host's clock.
    pub t: f64,
    /// What: `started`, `node-ready`, `node-lost`, `block-live`, `block-refused`,
    /// `block-suspended`, `scene-loaded`, `folder-failed`, `visitor-joined`, `visitor-left`,
    /// `program-started`, `program-ended`, `program-log` or `stopping`.
    pub event: String,
    /// The line's other members.
    pub members: Map<String, Value>,
}

impl HostEvent {
    /// Reads a line of the host's standard output. `None` if it is not an object with a number
    /// `t` and a string `event`.
    pub fn read(line: &str) -> Option<HostEvent> {
        let Value::Object(mut members) = serde_json::from_str(line).ok()? else { return None };
        let t = members.remove("t")?.as_f64()?;
        let Value::String(event) = members.remove("event")? else { return None };
        Some(HostEvent { t, event, members })
    }

    /// The member `name`, if it is a string.
    pub fn text(&self, name: &str) -> Option<&str> {
        self.members.get(name)?.as_str()
    }

    /// The member `name` read as 64 hex digits, if it is there and not null. Panics if it is
    /// anything but 64 hex digits.
    pub fn name(&self, name: &str) -> Option<[u8; 32]> {
        let member = self.members.get(name).filter(|member| !member.is_null())?;
        let digits = member.as_str().unwrap_or_else(|| panic!("`{name}` of a {} is no string: {member}", self.event));
        Some(unhex(digits, name))
    }

    /// The peer the event is about. Panics if it names none.
    pub fn peer(&self) -> PeerKey {
        let peer = self.name("peer").unwrap_or_else(|| panic!("a {} names no `peer`: {:?}", self.event, self.members));
        DevicePublicKey(Bytes32(peer))
    }
}

/// What the host says of its scene: see [`NodeHost::scene_log`].
#[derive(Clone, Debug, PartialEq)]
pub enum SceneNote {
    /// `scene-loaded`: the folder was read into a new scene, which is in force. The name of its
    /// manifest.
    Loaded([u8; 32]),
    /// `folder-failed`: the folder was read and could not be used.
    Failed {
        /// What is wrong with it, one line for each error.
        lines: Vec<String>,
        /// The name of the manifest that stays in force, if there is one.
        in_force: Option<[u8; 32]>,
    },
}

/// What the host answers to `status`.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStatus {
    /// Its device key, its name among peers: 64 hex digits.
    pub key: String,
    /// The identity it acts for: 64 hex digits.
    pub identity: String,
    /// The nodes it was given, in the order it was given them.
    pub nodes: Vec<HostNode>,
    /// Its block.
    pub block: HostBlock,
    /// The name of the manifest in force, 64 hex digits. Null or absent while there is none.
    pub scene: Option<String>,
    /// How many files the scene in force holds. 0 while there is none.
    pub files: u64,
    /// What the outside of the scene in force draws, as the host's check found it. Null or absent while
    /// there is none.
    pub outside: Option<HostOutside>,
    /// What was wrong with the folder when it was last read, one line for each thing that is
    /// wrong. Empty if it loaded and passed the check.
    pub folder_errors: Vec<String>,
    /// The visitors of its block: the key of each, 64 hex digits, in any order.
    pub visitors: Vec<String>,
    /// How many visitors it serves its scene to now: those that are joined, while a scene is in
    /// force. It is `serving_now` of a bot's counters.
    pub serving: u64,
    /// Its links to peers.
    pub links: HostLinks,
    /// What it counts, each named after the counter of a bot that counts the same.
    pub counters: HostCounters,
}

/// The outside in a host's status: what the program draws for the street.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct HostOutside {
    /// Whether the program draws an outside at all. The other members are there only if it does.
    pub drawn: bool,
    /// The vertices of what it draws.
    pub vertices: Option<u64>,
    /// The triangles of what it draws.
    pub triangles: Option<u64>,
    /// The least box that holds what it draws, in metres from the block's corner: the low corner and
    /// then the high one, each as x, y, z.
    pub reach: Option<[f64; 6]>,
}

/// One node in a host's status.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct HostNode {
    /// The node's name: 64 hex digits.
    pub id: String,
    /// Where it listens.
    pub url: String,
    /// Whether the host is signed in to it now.
    pub ready: bool,
}

/// The block in a host's status.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostBlock {
    /// The box it claims: `[x, z, width, depth, height]`, the corner it was given and the size
    /// its folder gives.
    #[serde(rename = "box")]
    pub place: [i32; 5],
    /// The most visitors it says it serves.
    pub max_visitors: u16,
    /// Whether a node holds its claim now.
    pub live: bool,
}

/// The links in a host's status.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub struct HostLinks {
    /// Links that are open.
    pub open: u64,
    /// Links that are being opened.
    pub opening: u64,
}

/// The counters in a host's status. Each is a total since the host started. All but
/// `scene_load_failures` count what the counter of the same name in a bot's
/// [`BotStats`](mv_bot::BotStats) counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCounters {
    /// `scene_loads`: times the folder was read into a scene other than the one in force.
    pub scene_loads: u64,
    /// Times the folder was read and could not be used. A bot reads no folder and has no such
    /// counter.
    pub scene_load_failures: u64,
    /// `scenes_sent`: `Scene` messages that name a manifest, sent to visitors.
    pub scenes_sent: u64,
    /// `blob_bytes_sent`: bytes sent to peers on the `blob` channel.
    pub blob_bytes_sent: u64,
    /// `blob_bytes_received`: bytes received from peers on the `blob` channel.
    pub blob_bytes_received: u64,
    /// `blob_sends_refused`: messages for the `blob` channel that the transport did not take.
    pub blob_sends_refused: u64,
}

/// What the host answers to `reload`: what became of reading the folder now.
#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    /// The folder loaded and passed the check, and its scene is in force.
    Loaded {
        /// The name of its manifest.
        manifest: [u8; 32],
        /// Whether that is another scene than the one in force before.
        changed: bool,
    },
    /// The folder does not load or does not pass the check. The scene in force stays.
    Refused {
        /// What is wrong with it, one line for each error.
        errors: Vec<String>,
        /// The name of the manifest that stays in force, if there is one.
        in_force: Option<[u8; 32]>,
    },
}

impl Outcome {
    /// Reads the host's answer to `reload`. Says what is wrong with an answer that is none.
    pub fn read(answer: &Value) -> Result<Outcome, String> {
        let name = |member: &str| -> Result<Option<[u8; 32]>, String> {
            match answer.get(member) {
                None | Some(Value::Null) => Ok(None),
                Some(Value::String(digits)) => {
                    parse_hex32(digits).map(Some).ok_or(format!("`{member}` is not 64 hex digits: {digits:?}"))
                }
                Some(other) => Err(format!("`{member}` is no string: {other}")),
            }
        };
        match answer.get("ok") {
            Some(Value::Bool(true)) => {
                let manifest = name("manifest")?.ok_or("a folder that loaded names no `manifest`")?;
                let changed = answer.get("changed").and_then(Value::as_bool).ok_or("`changed` is no boolean")?;
                Ok(Outcome::Loaded { manifest, changed })
            }
            Some(Value::Bool(false)) => {
                let lines = answer.get("errors").and_then(Value::as_array).ok_or("`errors` is no list")?;
                let line = |line: &Value| line.as_str().map(str::to_owned).ok_or("one of `errors` is no string");
                let errors = lines.iter().map(line).collect::<Result<Vec<_>, _>>()?;
                Ok(Outcome::Refused { errors, in_force: name("inForce")? })
            }
            _ => Err("`ok` is no boolean".to_owned()),
        }
    }
}

/// Everything a host has written so far, as its two readers keep it.
#[derive(Default)]
struct Printed {
    /// The lines of its standard output that are events, oldest first.
    events: Vec<HostEvent>,
    /// The lines of its standard output that are not: with `--json` there are to be none.
    not_events: Vec<String>,
    /// The lines of its standard error.
    errors: Vec<String>,
}

/// A running host: Node's, as a child process. Dropping it kills the child; [`NodeHost::stop`]
/// asks it to leave and waits.
///
/// What it shows is asked of the host each time, over its control socket: the methods named as a
/// [`BotHandle`](mv_bot::BotHandle)'s are show what the bot's show. They wait for the answer on the
/// thread they are called on, which is for a moment while the host is alive, so they are for a
/// test on a runtime of several threads.
pub struct NodeHost {
    name: String,
    setup: HostSetup,
    child: Mutex<Child>,
    control: PathBuf,
    key_file: KeyFile,
    key: PeerKey,
    identity: IdentityId,
    printed: Arc<Mutex<Printed>>,
    readers: Vec<JoinHandle<()>>,
}

impl NodeHost {
    /// Starts a host as `setup` says and returns once it answers on its control socket. `name` is
    /// the test's own: two hosts that run at once must not share one. It names the host's key
    /// file and its socket, so it is short.
    ///
    /// Panics if the host's script is not there, if Node cannot be started, and if the host ends
    /// or stays silent instead of answering.
    pub async fn start(name: &str, setup: HostSetup) -> NodeHost {
        let mut command = host_command();
        let key_file = write_key_file(name, setup.seed, setup.index);
        let control = control_path(name);
        let _ = std::fs::remove_file(&control);
        let [x, z] = setup.place.min;
        command.arg("run").arg(&setup.folder);
        for node in &setup.nodes {
            command.arg("--node").arg(format!("{}@{}", hex(&node.id.0.0), node.url));
        }
        command.arg("--corner").arg(format!("{x},{z}"));
        command.arg("--at").arg(format!("{},{}", setup.at[0], setup.at[1]));
        command.arg("--max-visitors").arg(setup.max_visitors.to_string());
        command.arg("--key").arg(key_file.path());
        command.args(["--rtc-bind", "127.0.0.1", "--json"]);
        command.arg("--control").arg(&control);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .unwrap_or_else(|error| panic!("{:?} could not be started: {error}. Is Node installed?", node_program()));

        let printed = Arc::new(Mutex::new(Printed::default()));
        let (out, err) = (child.stdout.take().expect("it is piped"), child.stderr.take().expect("it is piped"));
        let (events, errors) = (printed.clone(), printed.clone());
        let readers = vec![
            each_line(out, move |line| {
                let mut printed = lock(&events);
                match HostEvent::read(&line) {
                    Some(event) => printed.events.push(event),
                    None => printed.not_events.push(line),
                }
            }),
            each_line(err, move |line| lock(&errors).errors.push(line)),
        ];
        // The key and the identity are the host's to say, and are learnt below.
        let nobody = (DevicePublicKey(Bytes32([0; 32])), IdentityId(Bytes32([0; 32])));
        let mut host = NodeHost {
            name: name.to_owned(),
            setup,
            child: Mutex::new(child),
            control,
            key_file,
            key: nobody.0,
            identity: nobody.1,
            printed,
            readers,
        };

        let started = Instant::now();
        let status = loop {
            let unanswered = match host.ask("status", ANSWER_WITHIN) {
                Ok(answer) => break host.status_of(answer),
                Err(unanswered) => unanswered,
            };
            if let Some(ended) = host.ended() {
                panic!("the host {name} ended with {ended} before it answered\n{}", host.describe());
            }
            assert!(
                started.elapsed() < PATIENCE,
                "gave up waiting for the host {name} to answer on {}: {unanswered}\n{}",
                host.control.display(),
                host.describe()
            );
            tokio::time::sleep(ASK_EVERY).await;
        };
        host.key = DevicePublicKey(Bytes32(unhex(&status.key, "its key")));
        host.identity = IdentityId(Bytes32(unhex(&status.identity, "its identity")));
        host
    }

    /// The host's name among peers: its device public key, as it says itself.
    pub fn key(&self) -> PeerKey {
        self.key
    }

    /// The identity the host acts for, as it says itself.
    pub fn identity(&self) -> IdentityId {
        self.identity
    }

    /// The host's answer to `status`. Panics if it gives none, or one that is no status.
    pub fn status(&self) -> HostStatus {
        match self.ask("status", ANSWER_WITHIN) {
            Ok(answer) => self.status_of(answer),
            Err(error) => panic!("the host {} does not answer `status`: {error}\n{}", self.name, self.printed()),
        }
    }

    /// Has the host read its folder now, and returns the verdict it gives once it has: its answer
    /// to `reload`. Reading and checking a folder takes a while, and this waits for it.
    pub fn reload(&self) -> Outcome {
        let answer = match self.ask("reload", PATIENCE) {
            Ok(answer) => answer,
            Err(error) => panic!("the host {} does not answer `reload`: {error}\n{}", self.name, self.printed()),
        };
        Outcome::read(&answer)
            .unwrap_or_else(|wrong| panic!("the host {} answers `reload` with {answer}: {wrong}", self.name))
    }

    /// The box of the host's block, while it is live.
    pub fn hosting(&self) -> Option<BlockBounds> {
        let block = self.status().block;
        let [x, z, width, depth, height] = block.place;
        let side = |side: i32| u16::try_from(side).unwrap_or_else(|_| panic!("a block has no side of {side} m"));
        let place = BlockBounds { min: [x, z], size: [side(width), side(depth)], height: side(height) };
        assert_eq!(
            place, self.setup.place,
            "the host {} shows another box than the corner it was given and the size of its folder make",
            self.name
        );
        assert_eq!(block.max_visitors, self.setup.max_visitors, "the host {} shows another cap", self.name);
        block.live.then_some(place)
    }

    /// The name of the manifest of the scene in force for the host's block.
    pub fn scene(&self) -> Option<[u8; 32]> {
        self.status().scene.map(|scene| unhex(&scene, "its scene"))
    }

    /// What was wrong with the host's block folder when it was last read. Empty if it loaded and
    /// passed the check.
    pub fn folder_errors(&self) -> Vec<String> {
        self.status().folder_errors
    }

    /// The visitors of the host's block, sorted by key.
    pub fn visitors(&self) -> Vec<PeerKey> {
        let visitors = self.status().visitors;
        let mut visitors: Vec<PeerKey> =
            visitors.iter().map(|peer| DevicePublicKey(Bytes32(unhex(peer, "a visitor")))).collect();
        visitors.sort();
        visitors
    }

    /// The host's counters.
    pub fn counters(&self) -> HostCounters {
        self.status().counters
    }

    /// Everything the host has printed as events so far, oldest first.
    pub fn events(&self) -> Vec<HostEvent> {
        lock(&self.printed).events.clone()
    }

    /// The events of one kind the host has printed so far, oldest first.
    pub fn events_of(&self, event: &str) -> Vec<HostEvent> {
        self.events().into_iter().filter(|printed| printed.event == event).collect()
    }

    /// What the host has printed of its scene, oldest first: every `scene-loaded` and
    /// `folder-failed`. A hosting bot's log says `SceneLoaded` where this says
    /// [`SceneNote::Loaded`].
    pub fn scene_log(&self) -> Vec<SceneNote> {
        let note = |event: HostEvent| match event.event.as_str() {
            "scene-loaded" => {
                Some(SceneNote::Loaded(event.name("manifest").expect("a scene that loaded has a manifest")))
            }
            "folder-failed" => {
                let lines = event.members.get("lines").and_then(Value::as_array).expect("`lines` is a list");
                let lines = lines.iter().map(|line| line.as_str().expect("a line is a string").to_owned()).collect();
                Some(SceneNote::Failed { lines, in_force: event.name("inForce") })
            }
            _ => None,
        };
        self.events().into_iter().filter_map(note).collect()
    }

    /// What the host has printed of its visitors, oldest first: for each `visitor-joined` the
    /// peer and true, for each `visitor-left` the peer and false.
    pub fn visitor_log(&self) -> Vec<(PeerKey, bool)> {
        let note = |event: HostEvent| match event.event.as_str() {
            "visitor-joined" => Some((event.peer(), true)),
            "visitor-left" => Some((event.peer(), false)),
            _ => None,
        };
        self.events().into_iter().filter_map(note).collect()
    }

    /// The host as it is now, for the message of a test that fails: its status, and everything it
    /// has printed.
    pub fn describe(&self) -> String {
        let status = match self.ask("status", ANSWER_WITHIN) {
            Ok(answer) => answer.to_string(),
            Err(error) => format!("no answer: {error}"),
        };
        format!("host {}: status {status}\n{}", self.name, self.printed())
    }

    /// Asks the host to leave, as an author does with Ctrl-C, and waits until it has. Returns
    /// everything it printed as events.
    ///
    /// Panics unless it exits with status 0, prints `stopping` as its last event, and has printed
    /// nothing but events on its standard output.
    pub async fn stop(mut self) -> Vec<HostEvent> {
        let pid = lock(&self.child).id().to_string();
        let sent = Command::new("kill").args(["-TERM", &pid]).status().expect("kill runs");
        assert!(sent.success(), "the host {} could not be sent the terminate signal\n{}", self.name, self.printed());
        let started = Instant::now();
        let ended = loop {
            if let Some(ended) = self.ended() {
                break ended;
            }
            assert!(started.elapsed() < PATIENCE, "the host {} did not stop\n{}", self.name, self.printed());
            tokio::time::sleep(ASK_EVERY).await;
        };
        // Both readers end when the host's output does, so everything it printed is here.
        for reader in self.readers.drain(..) {
            let _ = reader.join();
        }
        assert_eq!(ended.code(), Some(0), "the host {} ended with {ended}\n{}", self.name, self.printed());
        let (events, not_events) = {
            let printed = lock(&self.printed);
            (printed.events.clone(), printed.not_events.clone())
        };
        assert_eq!(not_events, Vec::<String>::new(), "with --json every line the host prints is an event");
        let last = events.last().map(|event| event.event.as_str());
        assert_eq!(last, Some("stopping"), "the host {} says so before it stops\n{}", self.name, self.printed());
        events
    }

    /// Ends the host where it stands, as when its process is killed: nothing is said to anybody.
    pub fn kill(self) {
        // Dropping it does that.
    }

    /// Sends one request to the control socket and returns the one line it is answered with, read
    /// as JSON. A request is a connection of its own.
    fn ask(&self, cmd: &str, within: Duration) -> Result<Value, String> {
        let asked = || -> std::io::Result<String> {
            let mut stream = UnixStream::connect(&self.control)?;
            stream.set_read_timeout(Some(within))?;
            stream.set_write_timeout(Some(within))?;
            stream.write_all(format!("{}\n", serde_json::json!({ "cmd": cmd })).as_bytes())?;
            let mut line = String::new();
            BufReader::new(stream).read_line(&mut line)?;
            Ok(line)
        };
        let line = asked().map_err(|error| error.to_string())?;
        if !line.ends_with('\n') {
            return Err(format!("the answer to `{cmd}` is no whole line: {line:?}"));
        }
        serde_json::from_str(&line).map_err(|error| format!("the answer to `{cmd}` is not JSON ({error}): {line:?}"))
    }

    /// An answer to `status`, read. Panics, with the answer, if it is no status.
    fn status_of(&self, answer: Value) -> HostStatus {
        HostStatus::deserialize(&answer)
            .unwrap_or_else(|wrong| panic!("the host {} answers `status` with {answer}: {wrong}", self.name))
    }

    /// How the host's process ended, if it has.
    fn ended(&self) -> Option<std::process::ExitStatus> {
        lock(&self.child).try_wait().expect("the child can be asked")
    }

    /// Everything the host has printed, for the message of a test that fails.
    fn printed(&self) -> String {
        let printed = lock(&self.printed);
        let events: Vec<String> = printed
            .events
            .iter()
            .map(|event| format!("  {} {}", event.event, Value::Object(event.members.clone())))
            .collect();
        format!(
            "host {} printed {} events:\n{}\nother lines: {:?}\nstandard error:\n{}\n",
            self.name,
            events.len(),
            events.join("\n"),
            printed.not_events,
            printed.errors.join("\n")
        )
    }
}

impl Drop for NodeHost {
    fn drop(&mut self) {
        let mut child = lock(&self.child);
        let _ = child.kill();
        let _ = child.wait();
        // The key file goes with the field that holds it.
        let _ = std::fs::remove_file(&self.control);
    }
}

/// Where the control socket of the host `name` is. A socket's path is at most about a hundred
/// bytes, which the build's folder for test files can be longer than, so it lies in the user's
/// folder for such things, or in the system's for temporary files.
fn control_path(name: &str) -> PathBuf {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|dir| dir.is_dir());
    let path = runtime.unwrap_or_else(std::env::temp_dir).join(format!("mv-host-{}-{name}.sock", std::process::id()));
    assert!(path.as_os_str().len() < 100, "{} is too long a path for a socket", path.display());
    path
}

/// Hands every line of `from` to `each` on a thread of its own, until `from` ends.
fn each_line(from: impl Read + Send + 'static, mut each: impl FnMut(String) + Send + 'static) -> JoinHandle<()> {
    std::thread::spawn(move || {
        for line in BufReader::new(from).lines() {
            match line {
                Ok(line) => each(line),
                Err(_) => break,
            }
        }
    })
}

/// Locks, whether or not another thread panicked while holding the lock.
fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A line a host says about a folder whose program does not pass its check, taken apart: see
/// [`Verdict::read`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Verdict {
    /// What became of the outside: `FAILED while running` or `REFUSED after building`.
    pub what: String,
    /// The kind of failure, or the code of the refusal: what stands in the brackets.
    pub code: String,
    /// What follows the verdict on its line, if anything does: where and why.
    pub reason: Option<String>,
}

impl Verdict {
    /// Reads a line as `outside: FAILED while running (<kind>)` or `outside: REFUSED after building
    /// (<code>)`, which may be followed by `: ` and a reason. `None` for any other line.
    ///
    /// The check's report has the reason on a line of its own under the verdict, and a host may
    /// hand on the verdict with it or alone. So a case holds a host to the verdict, and to the
    /// reason only if there is one.
    pub fn read(line: &str) -> Option<Verdict> {
        let rest = line.strip_prefix("outside: ")?;
        let what =
            ["FAILED while running", "REFUSED after building"].into_iter().find(|what| rest.starts_with(what))?;
        let rest = rest[what.len()..].strip_prefix(" (")?;
        let (code, rest) = rest.split_once(')')?;
        let reason = match rest {
            "" => None,
            rest => Some(rest.strip_prefix(": ").filter(|reason| !reason.is_empty())?.to_owned()),
        };
        let a_code = !code.is_empty() && code.bytes().all(|byte| byte.is_ascii_lowercase() || byte == b'-');
        a_code.then(|| Verdict { what: what.to_owned(), code: code.to_owned(), reason })
    }

    /// Whether the reason, if there is one, is `<file>:<line>:<a column>: <message>`.
    pub fn is_at(&self, file: &str, line: u32, message: &str) -> bool {
        let Some(reason) = &self.reason else { return true };
        let column = reason.strip_prefix(&format!("{file}:{line}:")).and_then(|rest| rest.strip_suffix(message));
        let column = column.and_then(|rest| rest.strip_suffix(": "));
        column.is_some_and(|column| !column.is_empty() && column.bytes().all(|digit| digit.is_ascii_digit()))
    }
}
