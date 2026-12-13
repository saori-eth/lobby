//! Opens one link and echoes whatever arrives on each channel back on the same channel.
//!
//! Signalling travels over standard input and output, one payload per line, in the format the `mv-rtc`
//! documentation describes. Whatever sits at the other end of those pipes relays the lines to the peer: for the
//! browser check in `tests/browser/interop.mjs` that is a script driving a web page.
//!
//! ```text
//! cargo run -p mv-rtc --example echo -- [answer|offer] [bind address]
//! ```
//!
//! - `answer` (the default) waits for the peer's offer; `offer` makes the offer itself.
//! - The bind address defaults to `127.0.0.1:0`.
//!
//! A line that says just `close` is not signalling: it tells this process to close the link.
//!
//! Progress is reported on standard error. The process ends when the link closes: with success if it had opened,
//! with failure if it never did.

use std::io::{BufRead, Write};
use std::process::ExitCode;
use std::time::Duration;

use mv_rtc::{LinkEvent, Links, PeerKey, RtcConfig};

/// The one peer of this process. The name means nothing: there is only one link.
const PEER: PeerKey = [1; 32];

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let initiator = match args.next().as_deref() {
        None | Some("answer") => false,
        Some("offer") => true,
        Some(other) => {
            eprintln!("echo: expected `answer` or `offer`, got `{other}`");
            return ExitCode::FAILURE;
        }
    };
    let bind = match args.next().as_deref().unwrap_or("127.0.0.1:0").parse() {
        Ok(bind) => bind,
        Err(error) => {
            eprintln!("echo: bad bind address: {error}");
            return ExitCode::FAILURE;
        }
    };

    let config = RtcConfig { bind, advertise: None, connect_timeout: Duration::from_secs(30) };
    let mut links = match Links::bind(config).await {
        Ok(links) => links,
        Err(error) => {
            eprintln!("echo: cannot bind {bind}: {error}");
            return ExitCode::FAILURE;
        }
    };
    eprintln!("echo: bound {}, advertising {}", links.local_addr(), links.advertised_addr());
    links.open(PEER, initiator);

    // Standard input is read on a thread of its own. A read that is waiting for a line cannot be interrupted,
    // and on a runtime thread it would keep the process from ending when the link closes.
    let (lines, mut input) = tokio::sync::mpsc::unbounded_channel::<String>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if lines.send(line).is_err() {
                break;
            }
        }
    });

    let mut input_open = true;
    let mut opened = false;
    loop {
        tokio::select! {
            line = input.recv(), if input_open => match line {
                Some(line) if line.trim().is_empty() => {}
                Some(line) if line.trim() == "close" => links.close(PEER),
                Some(line) => links.signal(PEER, line.trim().as_bytes()),
                // No more signalling will come. The link, if it is up, does not need any.
                None => input_open = false,
            },
            event = links.next_event() => match event {
                LinkEvent::Signal { payload, .. } => {
                    // A payload is JSON on one line: serde escapes the line breaks inside the description.
                    let mut output = std::io::stdout().lock();
                    let written = output.write_all(&payload).and_then(|()| output.write_all(b"\n"));
                    if let Err(error) = written.and_then(|()| output.flush()) {
                        eprintln!("echo: cannot write signalling: {error}");
                        return ExitCode::FAILURE;
                    }
                }
                LinkEvent::Opened { .. } => {
                    opened = true;
                    eprintln!("echo: opened");
                }
                LinkEvent::Reliable { peer, bytes } => {
                    let echoed = links.send_reliable(peer, &bytes);
                    eprintln!("echo: reliable {} bytes, echoed: {echoed}", bytes.len());
                }
                LinkEvent::Datagram { peer, bytes } => {
                    let echoed = links.send_datagram(peer, &bytes);
                    eprintln!("echo: datagram {} bytes, echoed: {echoed}", bytes.len());
                }
                LinkEvent::Closed { .. } => {
                    eprintln!("echo: closed");
                    return if opened { ExitCode::SUCCESS } else { ExitCode::FAILURE };
                }
            },
        }
    }
}
