//! The node server's command line. Everything it does is in the `mv_node` library.

use std::net::SocketAddr;
use std::time::Duration;

use mv_node::{NodeOptions, NodeServer, hex, node_id, parse_hex32, random32};

const USAGE: &str = "\
mv-node: a metaverse node

USAGE:
    mv-node [--bind <addr:port>] [--id <64 hex digits>] [--world <64 hex digits> ...]
            [--max-connections <n>] [--stats <seconds>]

OPTIONS:
    --bind <addr:port>       Address to listen on for WebSocket connections [default: 127.0.0.1:7700]
    --id <hex>               This node's 32-byte name, as published in the node list [default: random]
    --world <hex>            The name of another node on the world's list; repeat it for each. The list
                             decides which node arbitrates bubble claims in which cell, so every node
                             and every host must be given the same one [default: this node alone]
    --max-connections <n>    Connections accepted at once [default: 20000]
    --stats <seconds>        Print a line of counters this often; 0 turns it off [default: 10]
";

struct Args {
    bind: SocketAddr,
    id: Option<[u8; 32]>,
    world: Vec<[u8; 32]>,
    max_connections: usize,
    stats: u64,
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args {
        bind: "127.0.0.1:7700".parse().unwrap(),
        id: None,
        world: Vec::new(),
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
