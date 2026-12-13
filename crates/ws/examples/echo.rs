//! A WebSocket server that sends every frame straight back to the client it came from.
//!
//! Run it with `cargo run -p mv-ws --example echo -- [ADDRESS] [PING_MS]`. `ADDRESS` is where to
//! listen (the default is `127.0.0.1:0`, any free local port). `PING_MS` is the ping interval in
//! milliseconds (the default is the usual 20 seconds). The first line it prints is the URL it is
//! listening on, for example `ws://127.0.0.1:40123`.
//!
//! `tests/browser/echo.mjs` uses it to check the server against a real browser.

use std::net::SocketAddr;
use std::time::Duration;

use mv_ws::{Server, ServerConfig, ServerEvent};

/// The longest frame the echo server accepts.
const MAX_FRAME_LEN: usize = 64 * 1024;

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let bind: SocketAddr = match std::env::args().nth(1) {
        Some(arg) => arg.parse().map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?,
        None => SocketAddr::from(([127, 0, 0, 1], 0)),
    };
    let mut config = ServerConfig::new(bind, MAX_FRAME_LEN);
    if let Some(arg) = std::env::args().nth(2) {
        let millis = arg.parse().map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
        config.ping_interval = Duration::from_millis(millis);
    }
    let mut server = Server::bind(config).await?;
    println!("ws://{}", server.local_addr());

    loop {
        match server.next_event().await {
            ServerEvent::Connected { conn, remote } => println!("{conn} connected from {remote}"),
            ServerEvent::Frame { conn, bytes } => {
                // A false result means the connection is going away; `Disconnected` will say so.
                server.send(conn, bytes);
            }
            ServerEvent::Disconnected { conn } => println!("{conn} disconnected"),
        }
    }
}
