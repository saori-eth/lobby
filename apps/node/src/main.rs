//! The node server's command line. Everything it does is in the `mv_node` library.

use std::net::SocketAddr;
use std::time::Duration;

use mv_node::{NodeOptions, NodeServer, bind_address, hex, node_id, parse_hex32, random32, relay_limits, world_nodes};
use mv_node_core::RelayLimits;

const USAGE: &str = "\
mv-node: a metaverse node

USAGE:
    mv-node [--bind <addr:port>] [--id <64 hex digits>] [--world-file <path>]
            [--world <64 hex digits> ...] [--max-relay <kB a second>]
            [--max-connections <n>] [--stats <seconds>]

OPTIONS:
    --bind <addr:port>       Listen for WebSocket (TCP) and STUN (UDP). A host name in place of the address
                             is looked up once, at the start, and the first address found is used
                             [default: 127.0.0.1:7700]
    --id <hex>               This node's 32-byte name, as published in the node list. It is any random
                             one, and has to stay the same: start the node once without this, keep the
                             id it prints, and give it here from then on [default: random]
    --world-file <path>      Read the names of the world's nodes from this file, the world.json at the
                             top of the repository. This node's own may be among them. The list decides
                             which node arbitrates block claims in which cell, so every node, every
                             host and every page must have the same one [default: this node alone]
    --world <hex>            The name of another node on the world's list, beside those of the file;
                             repeat it for each
    --max-relay <kB>         The most to pass on for others in all, in kB (1000 bytes) a second: the traffic
                             of people who cannot connect directly, of which downloads get half, and the
                             messages that help them connect. Used all the time, each 100 comes to about
                             260 GB sent in a month of 30 days, so 1000 to 2600 GB and the default to
                             43 500 GB. What the node itself says to people comes on top. At least 100
                             [default: 16777, which is 16 MiB]
    --max-connections <n>    Connections accepted at once. Each takes about 30 kB of memory, and up to 90 kB
                             if it means harm: 500 for a computer with 256 MB [default: 20000]
    --stats <seconds>        Print a line of counters this often; 0 turns it off [default: 10]
";

struct Args {
    bind: SocketAddr,
    id: Option<[u8; 32]>,
    world: Vec<[u8; 32]>,
    world_file: Option<String>,
    relay: RelayLimits,
    max_connections: usize,
    stats: u64,
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args {
        bind: "127.0.0.1:7700".parse().unwrap(),
        id: None,
        world: Vec::new(),
        world_file: None,
        relay: RelayLimits::default(),
        max_connections: 20_000,
        stats: 10,
    };
    let mut words = std::env::args().skip(1);
    while let Some(flag) = words.next() {
        let mut value = || words.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--bind" => args.bind = bind_address(&value()?).map_err(|e| format!("--bind: {e}"))?,
            "--id" => args.id = Some(parse_hex32(&value()?).ok_or("--id must be 64 hex digits")?),
            "--world" => args.world.push(parse_hex32(&value()?).ok_or("--world must be 64 hex digits")?),
            "--world-file" => args.world_file = Some(value()?),
            "--max-relay" => {
                let kilobytes = value()?.parse().map_err(|e| format!("{flag}: {e}"))?;
                args.relay = relay_limits(kilobytes).map_err(|e| format!("{flag}: {e}"))?;
            }
            "--max-connections" => args.max_connections = value()?.parse().map_err(|e| format!("{flag}: {e}"))?,
            "--stats" => args.stats = value()?.parse().map_err(|e| format!("--stats: {e}"))?,
            "-h" | "--help" => return Err(String::new()),
            other => return Err(format!("unknown argument {other}")),
        }
    }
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
    options.config.nodes.extend(args.world.into_iter().map(node_id));
    if let Some(path) = args.world_file {
        let nodes =
            std::fs::read_to_string(&path).map_err(|error| error.to_string()).and_then(|text| world_nodes(&text));
        let nodes = nodes.unwrap_or_else(|error| {
            eprintln!("error: --world-file {path}: {error}");
            std::process::exit(1);
        });
        if !nodes.contains(&options.config.id) {
            let id = hex(&options.config.id.0.0);
            eprintln!("warning: {path} does not list this node ({id}), so nobody who goes by that file comes here");
        }
        options.config.nodes.extend(nodes);
    }
    options.config.relay = args.relay;
    options.max_connections = args.max_connections;
    options.stats_every = (args.stats > 0).then(|| Duration::from_secs(args.stats));
    let server = match NodeServer::bind(options).await {
        Ok(server) => server,
        Err(error) => {
            eprintln!("error: cannot listen on {}: {error}", args.bind);
            std::process::exit(1);
        }
    };

    println!("mv-node listening on {} id {}", server.url(), hex(&server.id().0.0));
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
