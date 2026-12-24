//! The node server's command line. Everything it does is in the `mv_node` library.

use std::net::SocketAddr;
use std::num::NonZeroU32;
use std::time::Duration;

use mv_node::{
    NodeOptions, NodeServer, PublishedList, avatar_config, bind_address, exterior_config, hex, node_id, parse_hex32,
    random32, relay_limits, world_file,
};
use mv_node_core::{AvatarConfig, ExteriorConfig, RelayLimits};
use mv_proto::World;

const USAGE: &str = "\
mv-node: a metaverse node

USAGE:
    mv-node [--bind <addr:port>] [--id <64 hex digits>] [--world-file <path>]
            [--world <64 hex digits> ...] [--max-relay <kB a second>]
            [--avatar-traffic <GB a month>] [--exterior-traffic <GB a month>] [--cdn-url <https address>]
            [--max-connections <n>] [--stats <seconds>]

Set DISCORD_WEBHOOK_URL on one node for Discord notifications when players enter and leave.
Keep this URL private.

OPTIONS:
    --bind <addr:port>       Listen for WebSocket (TCP) and STUN (UDP). A host name in place of the address
                             is looked up once, at the start, and the first address found is used
                             [default: 127.0.0.1:7700]
    --id <hex>               This node's 32-byte name, as published in the node list. It is any random
                             one, and has to stay the same: start the node once without this, keep the
                             id it prints, and give it here from then on [default: random]
    --world-file <path>      Read the names of the world's nodes, and its areas if it has any, from this
                             file, the world.json at the top of the repository. The list and the areas
                             decide which two nodes arbitrate block claims in which district, and the
                             rules a block keeps there, so every node, every host and every page goes by
                             the same ones. A file whose areas break a rule is refused whole. If the
                             file has a \"page\", the node follows the list published there, the
                             world.json beside the page: it reads it at the start and then
                             about every 2 minutes, and takes a changed one as it runs. A node that the
                             list does not name grants no new claims until it does. Without a reading
                             that is in order it keeps the list it has. Blocks that stand are left
                             alone by any change. The page has to be at an https address, or an http
                             one on this computer. A file without a \"page\" is read once, and is the
                             list, with this node added if it is missing. How a list is changed is in
                             docs/node.md [default: this node alone]
    --list-every <seconds>   How often a published list is read, give or take an eighth. It is for trying
                             out a change of a list of one's own [default: 120]
    --world <hex>            The name of another node on the world's list, for a list that is given by
                             hand and stays as it is; repeat it for each. It goes with a --world-file
                             without a \"page\", and with one that is followed it is refused
    --max-relay <kB>         The most to pass on for others in all, in kB (1000 bytes) a second: the traffic
                             of people who cannot connect directly, of which downloads get half, and the
                             messages that help them connect. Used all the time, each 100 comes to about
                             260 GB sent in a month of 30 days, so 1000 to 2600 GB and the default to
                             43 500 GB. What the node itself says to people comes on top. At least 100
                             [default: 16777, which is 16 MiB]
    --avatar-traffic <GB>    The most to send of people's avatar files in 30 days, in GB (1 000 000 000 bytes).
                             It is spread evenly over the month: 100 are 139 MB an hour, or some 750 avatars.
                             What is not used is saved up for a day at most. When it is used up, people
                             fetch from the file's other node. The files take up to 64 MB of memory. 0 to
                             hold none [default: 100]
    --exterior-traffic <GB>  The same for the exteriors of blocks, each of up to 16 kB, which take up to 32 MB of
                             memory. When it is used up, people have them of the block's other node, or slowly
                             over their connection, at no more than 43 GB a month in all. 0 to send them that
                             way alone [default: 50]
    --cdn-url <address>      Where a CDN of this node's avatar files and exteriors is, such as
                             https://cdn.example.com. Set the CDN up to fetch from this node's own
                             address: people then ask it first, and it asks this node once for each file.
                             It sees the internet address of everybody who looks at one of them. The address
                             begins with https:// and has no login, query or fragment. See docs/node.md
                             [default: none]
    --max-connections <n>    Connections accepted at once. Each takes about 30 kB of memory, and up to 90 kB
                             if it means harm: 500 for a computer with 256 MB [default: 20000]
    --stats <seconds>        Print a line of counters this often; 0 turns it off [default: 10]
";

struct Args {
    bind: SocketAddr,
    id: Option<[u8; 32]>,
    world: Vec<[u8; 32]>,
    world_file: Option<String>,
    list_every: Option<NonZeroU32>,
    relay: RelayLimits,
    avatars: AvatarConfig,
    exteriors: ExteriorConfig,
    max_connections: usize,
    stats: u64,
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args {
        bind: "127.0.0.1:7700".parse().unwrap(),
        id: None,
        world: Vec::new(),
        world_file: None,
        list_every: None,
        relay: RelayLimits::default(),
        avatars: AvatarConfig::default(),
        exteriors: ExteriorConfig::default(),
        max_connections: 20_000,
        stats: 10,
    };
    let (mut avatar_traffic, mut exterior_traffic, mut cdn_url) = (None, None, None);
    let mut words = std::env::args().skip(1);
    while let Some(flag) = words.next() {
        let mut value = || words.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--bind" => args.bind = bind_address(&value()?).map_err(|e| format!("--bind: {e}"))?,
            "--id" => args.id = Some(parse_hex32(&value()?).ok_or("--id must be 64 hex digits")?),
            "--world" => args.world.push(parse_hex32(&value()?).ok_or("--world must be 64 hex digits")?),
            "--world-file" => args.world_file = Some(value()?),
            "--list-every" => args.list_every = Some(value()?.parse().map_err(|e| format!("{flag}: {e}"))?),
            "--max-relay" => {
                let kilobytes = value()?.parse().map_err(|e| format!("{flag}: {e}"))?;
                args.relay = relay_limits(kilobytes).map_err(|e| format!("{flag}: {e}"))?;
            }
            "--avatar-traffic" => avatar_traffic = Some(value()?.parse().map_err(|e| format!("{flag}: {e}"))?),
            "--exterior-traffic" => exterior_traffic = Some(value()?.parse().map_err(|e| format!("{flag}: {e}"))?),
            "--cdn-url" => cdn_url = Some(value()?),
            "--max-connections" => args.max_connections = value()?.parse().map_err(|e| format!("{flag}: {e}"))?,
            "--stats" => args.stats = value()?.parse().map_err(|e| format!("--stats: {e}"))?,
            "-h" | "--help" => return Err(String::new()),
            other => return Err(format!("unknown argument {other}")),
        }
    }
    args.avatars = avatar_config(avatar_traffic, cdn_url.as_deref())?;
    args.exteriors = exterior_config(exterior_traffic)?;
    Ok(args)
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args = match parse_args() {
        Ok(args) => args,
        Err(message) => {
            if !message.is_empty() {
                eprintln!("error: {message}\n");
            }
            eprint!("{USAGE}");
            std::process::exit(if message.is_empty() { 0 } else { 2 });
        }
    };

    let mut options = NodeOptions::new(args.bind, node_id(args.id.unwrap_or_else(random32)));
    let (mut nodes, mut areas) = (vec![options.config.id], Vec::new());
    if let Some(path) = args.world_file {
        let refuse = |error: String| -> ! {
            eprintln!("error: --world-file {path}: {error}");
            std::process::exit(1);
        };
        let text = std::fs::read_to_string(&path).unwrap_or_else(|error| refuse(error.to_string()));
        let world = world_file(&text).unwrap_or_else(|error| refuse(error));
        options.follow = PublishedList::of_world_file(&text).unwrap_or_else(|error| {
            eprintln!("warning: {path} is gone by as it is, and no published list is followed: {error}");
            None
        });
        if let (Some(list), Some(seconds)) = (&mut options.follow, args.list_every) {
            list.every = Duration::from_secs(seconds.get().into());
        }
        if options.follow.is_some() && !args.world.is_empty() {
            refuse("it has a \"page\", whose list is followed, so --world cannot add to it. Leave one out".into());
        }
        if !world.nodes().contains(&options.config.id) {
            let id = hex(&options.config.id.0.0);
            eprintln!("warning: {path} does not list this node ({id}), so nobody who goes by that file comes here");
        }
        if options.follow.is_some() {
            // By the file alone, as everybody else who has it: if it leaves this node out, so does this node.
            nodes = world.nodes().to_vec();
        } else {
            nodes.extend(world.nodes());
        }
        areas = world.areas().to_vec();
    }
    nodes.extend(args.world.into_iter().map(node_id));
    // More nodes on the list break none of the rules that the areas kept without them.
    options.config.world = World::new(nodes, areas).unwrap_or_else(|error| {
        eprintln!("error: {error}");
        std::process::exit(1);
    });
    if args.avatars.traffic == 0 && args.exteriors.traffic == 0 && args.avatars.address.is_some() {
        eprintln!(
            "warning: --cdn-url is of no use with --avatar-traffic 0 and --exterior-traffic 0, and nobody is told of it"
        );
    }
    options.config.avatars = args.avatars;
    options.config.exteriors = args.exteriors;
    options.config.relay = args.relay;
    options.max_connections = args.max_connections;
    options.stats_every = (args.stats > 0).then(|| Duration::from_secs(args.stats));
    let followed = options.follow.as_ref().map(|list| list.url().to_owned());
    let mut server = match NodeServer::bind(options).await {
        Ok(server) => server,
        Err(error) => {
            eprintln!("error: cannot listen on {}: {error}", args.bind);
            std::process::exit(1);
        }
    };

    if let Ok(url) = std::env::var("DISCORD_WEBHOOK_URL")
        && !url.is_empty()
    {
        match server.discord(url) {
            Ok(()) => eprintln!("Discord activity notifications enabled"),
            Err(error) => eprintln!("warning: {error}, Discord activity notifications disabled"),
        }
    }
    println!("mv-node listening on {} id {}", server.url(), hex(&server.id().0.0));
    if let Some(url) = followed {
        println!("following the list of nodes at {url}");
    }
    server.run(stop_signal()).await;
    println!("mv-node stopping");
}

/// Resolves when the process is asked to stop: Ctrl-C, or the terminate signal a service manager
/// sends.
async fn stop_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
