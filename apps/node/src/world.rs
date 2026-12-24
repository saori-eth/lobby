//! The world's published list of nodes, the areas of a world file, and the thread that follows the list.
//!
//! A world file that names the world's `page` goes by the list published there: the `world.json` beside
//! the page. It is read again and again while the node runs, so that a change of the list reaches every
//! node, every host and every page without any of them being started again. Whoever runs the page decides
//! the list, and https says that it is them: nothing in the list is signed.
//!
//! The same file may hand out areas ([`mv_proto::Area`]): rectangles of districts, each arbitrated by some
//! of the listed nodes, with rules of their own for the blocks in them. Whoever runs the page decides them
//! as they decide the list, and a node takes them with it. They are written so, in `areas` beside `nodes`:
//!
//! ```json
//! "areas": [
//!   { "name": "harbour", "districts": [2, 0, 5, 3], "nodes": ["<64 hex digits>"],
//!     "rules": { "margin": 20, "gap": 30, "maxSide": 216 } }
//! ]
//! ```
//!
//! `districts` are the first district's x and z and the last one's, both in the area; `nodes` are names on
//! the file's list. `rules` may be left out, and so may each of its members: the margin is then 12 m, the gap
//! 10 m and the longest side what the margin leaves room for. An area has no other members. Pages and hosts
//! read the same shape (`packages/engine/extras/world/WorldList.ts`), and every other rule is [`World::new`]'s: a
//! file that some take and others do not would be two worlds. A file that breaks one is refused whole.
//!
//! Reading it may take seconds, and so may the lookup of the page's name. So a thread of its own does
//! that, and the node's loop only takes what comes of it.

use std::collections::BTreeSet;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::Duration;

use mv_proto::{Area, District, GroundRules, NodeId, World};
use serde_json::{Map, Value};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};
use ureq::http::Uri;
use ureq::tls::{RootCerts, TlsConfig};

use crate::{hex, names, node_id, parse_hex32, parse_world, random32};

/// The most nodes a published list may name.
const MAX_NODES: usize = 64;
/// The most bytes a published list may have.
const MAX_LEN: u64 = 64 * 1024;
/// How soon a list that has never been read yet is asked for again, and twice as long after each failure up
/// to the usual wait. A node that starts together with the page's server, or before it, has the list soon
/// after.
const FIRST_RETRY: Duration = Duration::from_secs(5);

/// Where the world's list of nodes is published, and how it is read there.
#[derive(Clone, Debug)]
pub struct PublishedList {
    url: String,
    /// Over https every step of the way. If not, the address is on this computer.
    https: bool,
    /// How long from one reading to the next, give or take an eighth at random, so that those who go by
    /// the list do not all ask at once. Default 2 minutes. It is less until the list was read once.
    pub every: Duration,
    /// The most one reading may take in all. Default 10 seconds.
    pub patience: Duration,
}

impl PublishedList {
    /// The list that the world file `text` says to follow: `world.json` beside its `page`. `None` if the
    /// file names no page, and is all there is to go by. A page that cannot be followed is an error, in
    /// words for a person: its address has to be https, or http on this computer itself.
    pub fn of_world_file(text: &str) -> Result<Option<Self>, String> {
        let Some(page) = parse_world(text)?.get("page").cloned() else { return Ok(None) };
        let refused = || format!("its page {page} is neither an https address nor an http one on this computer");
        let uri: Uri = page.as_str().and_then(|page| page.parse().ok()).ok_or_else(refused)?;
        let (Some(scheme), Some(host), Some(authority)) = (uri.scheme_str(), uri.host(), uri.authority()) else {
            return Err(refused());
        };
        let https = scheme == "https";
        if !https && !(scheme == "http" && is_this_computer(host)) {
            return Err(refused());
        }
        let folder = uri.path().rsplit_once('/').map_or("", |(folder, _)| folder);
        Ok(Some(Self {
            url: format!("{scheme}://{authority}{folder}/world.json"),
            https,
            every: Duration::from_secs(120),
            patience: Duration::from_secs(10),
        }))
    }

    /// The address the list is read at.
    pub fn url(&self) -> &str {
        &self.url
    }

    /// Reads the list once. Blocks for as long as [`PublishedList::patience`] at the most.
    fn read(&self, agent: &ureq::Agent) -> Result<World, String> {
        let mut answer = agent.get(&self.url).call().map_err(|error| error.to_string())?;
        if answer.status() != 200 {
            return Err(format!("it was answered with status {}", answer.status().as_u16()));
        }
        let text = answer.body_mut().with_config().limit(MAX_LEN).read_to_string();
        published_world(&text.map_err(|error| error.to_string())?)
    }

    /// What the list is read with.
    fn agent(&self) -> ureq::Agent {
        // The roots come with the program, since a small image has none of its own.
        let tls = TlsConfig::builder().root_certs(RootCerts::WebPki);
        let config = ureq::Agent::config_builder()
            .tls_config(tls.build())
            .timeout_global(Some(self.patience))
            .max_idle_connections(0)
            .user_agent("mv-node");
        // A redirect is followed from https to https. One on this computer itself is not followed at all:
        // nobody needs it, and it could lead away from here without https. Nor is this computer asked by
        // way of a proxy.
        let config = if self.https { config.https_only(true) } else { config.max_redirects(0).proxy(None) };
        config.build().new_agent()
    }
}

/// Whether `host`, as it stands in an address, is this computer itself.
fn is_this_computer(host: &str) -> bool {
    let ip = host.trim_start_matches('[').trim_end_matches(']').parse::<std::net::IpAddr>();
    host.eq_ignore_ascii_case("localhost") || ip.is_ok_and(|ip| ip.is_loopback())
}

/// Reads the world from the text of a published list: its nodes, in the order of their names, and its areas.
/// It is a world file (see [`crate::world_file`]), and held to more than the one that the person who runs
/// the node chose: it names from 1 to 64 nodes, none twice, each with an address ([`is_address`]).
fn published_world(text: &str) -> Result<World, String> {
    let world = parse_world(text)?;
    let listed = names(&world)?;
    if !(1..=MAX_NODES).contains(&listed.len()) {
        return Err(format!("it lists {} nodes, and not from 1 to {MAX_NODES}", listed.len()));
    }
    for (index, node) in world["nodes"].as_array().into_iter().flatten().enumerate() {
        if !node["url"].as_str().is_some_and(is_address) {
            let index = index + 1;
            return Err(format!("the \"url\" of node {index} of its list is not an address with wss:// or ws://"));
        }
    }
    let nodes: BTreeSet<NodeId> = listed.iter().copied().collect();
    if nodes.len() < listed.len() {
        return Err("it lists a node twice".into());
    }
    world_of(nodes.into_iter().collect(), &world)
}

/// The members an area has in a world file, and those of its rules. It has no others.
const AREA_MEMBERS: [&str; 4] = ["name", "districts", "nodes", "rules"];
const RULES_MEMBERS: [&str; 3] = ["margin", "gap", "maxSide"];

/// The world of `nodes` and of the areas of the world file `file` (see the module's docs), if they keep every
/// rule of [`World::new`]. What is wrong is said in words for a person.
pub(crate) fn world_of(nodes: Vec<NodeId>, file: &Value) -> Result<World, String> {
    let areas = match file.get("areas") {
        None => Vec::new(),
        Some(Value::Array(areas)) => {
            let area = |(index, area): (usize, &Value)| {
                read_area(area).map_err(|error| format!("area {}: {error}", index + 1))
            };
            areas.iter().enumerate().map(area).collect::<Result<_, _>>()?
        }
        Some(_) => return Err("its \"areas\" are not a list".into()),
    };
    World::new(nodes, areas).map_err(|error| format!("its areas break a rule: {error}"))
}

/// One area as a world file has it, held to its shape alone: what it means is for [`World::new`] to judge.
fn read_area(area: &Value) -> Result<Area, String> {
    let area = area.as_object().ok_or("it is not an object")?;
    only(area, &AREA_MEMBERS)?;
    let name = area.get("name").and_then(Value::as_str).ok_or("its \"name\" is not text")?;
    let corners: Option<Vec<i32>> =
        area.get("districts").and_then(Value::as_array).filter(|corners| corners.len() == 4).and_then(|corners| {
            corners.iter().map(|number| whole(number, i32::MIN.into(), i32::MAX.into()).map(|n| n as i32)).collect()
        });
    let corners = corners.ok_or("its \"districts\" are not four whole numbers, [x0, z0, x1, z1]")?;
    let nodes = area.get("nodes").and_then(Value::as_array).ok_or("its \"nodes\" are not a list")?;
    let node = |(index, node): (usize, &Value)| {
        let id = node.as_str().and_then(parse_hex32).map(node_id);
        id.ok_or_else(|| format!("node {} of its \"nodes\" is not 64 hex digits", index + 1))
    };
    let nodes = nodes.iter().enumerate().map(node).collect::<Result<_, _>>()?;
    let empty = Map::new();
    let rules = match area.get("rules") {
        None => &empty,
        Some(rules) => rules.as_object().ok_or("its \"rules\" are not an object")?,
    };
    only(rules, &RULES_MEMBERS).map_err(|error| format!("its \"rules\": {error}"))?;
    let metres = |member: &str, default: u16| match rules.get(member) {
        None => Ok(default),
        Some(value) => {
            let metres = whole(value, 0, u16::MAX.into()).map(|n| n as u16);
            metres.ok_or_else(|| format!("its \"{member}\" is not a whole number of metres from 0 to 65535"))
        }
    };
    let margin = metres("margin", GroundRules::OPEN.margin)?;
    let gap = metres("gap", GroundRules::OPEN.gap)?;
    // A margin past half the district leaves no room at all, and is refused for itself.
    let max_side = metres("maxSide", GroundRules::room(margin.min(128)))?;
    Ok(Area {
        name: name.to_owned(),
        first: District { x: corners[0], z: corners[1] },
        last: District { x: corners[2], z: corners[3] },
        nodes,
        rules: GroundRules { margin, gap, max_side },
    })
}

/// Refuses an object with a member not in `members`.
fn only(object: &Map<String, Value>, members: &[&str]) -> Result<(), String> {
    match object.keys().find(|key| !members.contains(&key.as_str())) {
        // Written as JSON, so that whatever it holds is shown as text.
        Some(member) => Err(format!("it has a member {} that it may not have", Value::from(member.as_str()))),
        None => Ok(()),
    }
}

/// The whole number `value` is, if it is one from `least` to `most`. `2.0` and `2e0` are 2, as they are to a
/// page, which cannot tell them from `2`: a file that some take and others do not would be two worlds.
fn whole(value: &Value, least: i64, most: i64) -> Option<i64> {
    let exact = |number: f64| number.fract() == 0.0 && number.abs() < 2f64.powi(53);
    let number =
        value.as_i64().or_else(|| value.as_f64().filter(|number| exact(*number)).map(|number| number as i64))?;
    (least..=most).contains(&number).then_some(number)
}

/// Whether `url` has the form of a node's address: `ws://` or `wss://`, a host, which is a name, an IPv4
/// address or an IPv6 one in brackets, then a port and a path if there are any. A name's last part begins
/// with no digit. Hosts and pages hold the same list to the same form (`packages/engine/extras/world/WorldList.ts`):
/// a list that some take and others do not would be two lists.
fn is_address(url: &str) -> bool {
    url.strip_prefix("wss://").or_else(|| url.strip_prefix("ws://")).is_some_and(is_place)
}

/// Whether `rest`, what follows the `//` of an address, is a host, then a port and a path if there are any, as
/// [`is_address`] has them.
pub(crate) fn is_place(rest: &str) -> bool {
    let (place, path) = rest.split_at(rest.find(['/', '?']).unwrap_or(rest.len()));
    let (host, port) = match place.rsplit_once(':') {
        Some((host, port)) if !place.ends_with(']') => (host, port),
        _ => (place, "443"),
    };
    let is_digits = |text: &str| text.bytes().all(|byte| byte.is_ascii_digit());
    let is_part = |part: &str| {
        !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    };
    let is_host = if let Some(ip) = host.strip_prefix('[').and_then(|host| host.strip_suffix(']')) {
        ip.parse::<Ipv6Addr>().is_ok()
    } else if host.rsplit('.').next().is_some_and(|last| last.starts_with(|c: char| c.is_ascii_digit())) {
        host.parse::<Ipv4Addr>().is_ok()
    } else {
        host.split('.').all(is_part)
    };
    let in_path = |byte: u8| byte.is_ascii_alphanumeric() || b"_-.~!$&'()*+,;=:@%/?".contains(&byte);
    is_host && port.len() <= 5 && is_digits(port) && port.parse::<u16>().is_ok() && path.bytes().all(in_path)
}

/// The world a node goes by, as the thread that follows the published list knows it.
struct Held {
    url: String,
    /// The node's own name.
    id: NodeId,
    world: World,
    /// Whether the last reading came to nothing.
    failing: bool,
}

impl Held {
    /// Takes in what came of one reading. Returns the world if it is another than the one held, and what
    /// there is to tell the person who runs the node: each change once, and nothing while all is as it was.
    fn heard(&mut self, read: Result<World, String>) -> (Option<World>, Vec<String>) {
        let url = &self.url;
        let world = match read {
            Ok(world) => world,
            Err(_) if self.failing => return (None, Vec::new()),
            Err(error) => {
                self.failing = true;
                let line = format!(
                    "warning: the list of nodes at {url} cannot be read, so the one held stays, and it is tried again: {error}"
                );
                return (None, vec![line]);
            }
        };
        let mut lines = Vec::new();
        if std::mem::take(&mut self.failing) {
            lines.push(format!("the list of nodes at {url} can be read again"));
        }
        if same(&world, &self.world) {
            return (None, lines);
        }
        let names: BTreeSet<NodeId> = world.nodes().iter().copied().collect();
        let of_it = if names.contains(&self.id) {
            "this one among them".to_owned()
        } else {
            format!("and not this one ({}), which grants no new claims", hex(&self.id.0.0))
        };
        let mut line = format!("took the list of nodes at {url}: {} in all, {of_it}", names.len());
        if !world.is_plain() {
            let area = |area: &Area| {
                let ours = if area.nodes.contains(&self.id) { " (this one's)" } else { "" };
                format!("{}{ours}", area.name)
            };
            let areas: Vec<String> = world.areas().iter().map(area).collect();
            line +=
                &format!(", and {} area{}: {}", areas.len(), if areas.len() == 1 { "" } else { "s" }, areas.join(", "));
        }
        lines.push(line);
        self.world = world.clone();
        (Some(world), lines)
    }
}

/// Whether two worlds are the same but for the order of their nodes and of their areas.
fn same(a: &World, b: &World) -> bool {
    let nodes = |world: &World| world.nodes().iter().copied().collect::<BTreeSet<_>>();
    let areas = |world: &World| {
        let mut areas = world.areas().to_vec();
        areas.iter_mut().for_each(|area| area.nodes.sort());
        areas.sort_by(|a, b| a.name.cmp(&b.name));
        areas
    };
    nodes(a) == nodes(b) && areas(a) == areas(b)
}

/// The worlds a running node is to take, one after the other. The thread behind it ends when this is
/// dropped, at the latest when the reading it is at is over.
pub(crate) struct Following {
    lists: UnboundedReceiver<World>,
    _running: Sender<()>,
}

impl Following {
    /// Follows `list` for the node `id`, which goes by `world` as it starts: reads it at once and then
    /// again and again. Nothing is ever read if there is no `list`.
    pub(crate) fn new(list: Option<PublishedList>, id: NodeId, world: &World) -> Self {
        let (taken, lists) = unbounded_channel();
        let (running, stopped) = channel::<()>();
        if let Some(list) = list {
            let mut held = Held { url: list.url.clone(), id, world: world.clone(), failing: false };
            std::thread::spawn(move || {
                let agent = list.agent();
                let mut pace = Pace { every: list.every, retry: FIRST_RETRY };
                loop {
                    let read = list.read(&agent);
                    let wait = pace.next_wait(read.is_ok());
                    let (world, lines) = held.heard(read);
                    for line in lines {
                        println!("{line}");
                    }
                    if world.is_some_and(|world| taken.send(world).is_err()) {
                        return;
                    }
                    if stopped.recv_timeout(wait) != Err(RecvTimeoutError::Timeout) {
                        return;
                    }
                }
            });
        }
        Self { lists, _running: running }
    }

    /// The next world to take. `None` if there will be none any more.
    pub(crate) async fn next(&mut self) -> Option<World> {
        self.lists.recv().await
    }
}

/// How long to wait from one reading to the next.
struct Pace {
    /// The usual wait.
    every: Duration,
    /// The wait after the next failure, if that is shorter: see [`FIRST_RETRY`].
    retry: Duration,
}

impl Pace {
    /// The wait after a reading that came to something (`read`) or to nothing: the usual one, or a shorter
    /// one as long as none has come to anything, give or take an eighth at random.
    fn next_wait(&mut self, read: bool) -> Duration {
        if read {
            self.retry = self.every;
        }
        let wait = self.retry.min(self.every);
        self.retry = wait * 2;
        wait.mul_f64(0.875 + 0.25 * f64::from(random32()[0]) / 255.0)
    }
}

#[cfg(test)]
#[path = "tests/world.rs"]
mod tests;
