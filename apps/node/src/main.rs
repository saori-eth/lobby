//! The node server's command line. Everything it does is in the `mv_node` library.

use std::net::SocketAddr;
use std::time::Duration;

use mv_node::{NodeOptions, NodeServer, hex, node_id, parse_hex32, random32, world_nodes};

const USAGE: &str = "\
mv-node: a metaverse node

USAGE:
    mv-node [--bind <addr:port>] [--id <64 hex digits>] [--world-file <path>]
            [--world <64 hex digits> ...] [--max-connections <n>] [--stats <seconds>]

OPTIONS:
    --bind <addr:port>       Listen for WebSocket (TCP) and STUN (UDP) [default: 127.0.0.1:7700]
    --id <hex>               This node's 32-byte name, as published in the node list. It is any random
                             one, and has to stay the same: start the node once without this, keep the
                             id it prints, and give it here from then on [default: random]
    --world-file <path>      Read the names of the world's nodes from this file, the world.json at the
                             top of the repository. This node's own may be among them. The list decides
                             which node arbitrates block claims in which cell, so every node, every
                             host and every page must have the same one [default: this node alone]
    --world <hex>            The name of another node on the world's list, beside those of the file;
                             repeat it for each
    --max-connections <n>    Connections accepted at once [default: 20000]
    --stats <seconds>        Print a line of counters this often; 0 turns it off [default: 10]
";

struct Args {
    bind: SocketAddr,
    id: Option<[u8; 32]>,
    world: Vec<[u8; 32]>,
    world_file: Option<String>,
    max_connections: usize,
    stats: u64,
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args {
        bind: "127.0.0.1:7700".parse().unwrap(),
        id: None,
        world: Vec::new(),
        world_file: None,
        max_connections: 20_000,
        stats: 10,
    };
    let mut words = std::env::args().skip(1);
    while let Some(flag) = words.next() {
        let mut value = || words.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--bind" => args.bind = value()?.parse().map_err(|e| format!("--bind: {e}"))?,
            "--id" => args.id = Some(parse_hex32(&value()?).ok_or("--id must be 64 hex digits")?),
            "--world" => args.world.push(parse_hex32(&value()?).ok_or("--world must be 64 hex digits")?),
            "--world-file" => args.world_file = Some(value()?),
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
