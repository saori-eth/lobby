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
//! Two kinds of line are not signalling. `close` tells this process to close the link. `flood <bytes>` tells it
//! to send that many bytes on the `blob` channel, as fast as the link takes them: messages of 16 KiB, each
//! starting with its number as four big-endian bytes, every later byte being the low byte of that number plus
//! the byte's place in the message.
//!
//! `blob` messages, echoes and flood alike, are sent the way a transfer should be: as long as
//! [`Links::send_blob`] takes them, and again at each [`LinkEvent::BlobLow`].
//!
//! Progress is reported on standard error. The process ends when the link closes: with success if it had opened,
//! with failure if it never did.

use std::collections::VecDeque;
use std::io::{BufRead, Write};
use std::process::ExitCode;
use std::time::Duration;

use mv_rtc::{LinkEvent, Links, PeerKey, RtcConfig};

/// The one peer of this process. The name means nothing: there is only one link.
const PEER: PeerKey = [1; 32];

/// The length of a flood message: that of a chunk of a blob, which is what `blob` mostly carries.
const FLOOD_MESSAGE_LEN: usize = 16 * 1024;

/// The `blob` messages this process still has to send: echoes first, then what is left of a flood.
#[derive(Default)]
struct Outbox {
    /// Messages to echo, oldest first. It holds what the peer has sent and the link has not yet taken back.
    echoes: VecDeque<Vec<u8>>,
    /// How many bytes of the flood are still to be sent.
    flood_left: usize,
    /// The number of the next flood message.
    flood_number: u32,
    /// How many times the link had no room for the next message.
    refused: u64,
}

impl Outbox {
    /// Sends as much as the link takes. What it does not take waits for the next `BlobLow`.
    fn pump(&mut self, links: &mut Links) {
        while let Some(echo) = self.echoes.front() {
            if !links.send_blob(PEER, echo) {
                self.refused += 1;
                return;
            }
            self.echoes.pop_front();
        }
        while self.flood_left > 0 {
            let len = self.flood_left.clamp(4, FLOOD_MESSAGE_LEN);
            let mut message = self.flood_number.to_be_bytes().to_vec();
            message.extend((4..len).map(|place| (self.flood_number as usize + place) as u8));
            if !links.send_blob(PEER, &message) {
                self.refused += 1;
                return;
            }
            self.flood_left = self.flood_left.saturating_sub(len);
            self.flood_number += 1;
            if self.flood_left == 0 {
                eprintln!(
                    "echo: flood queued in {} messages, refused {} times on the way",
                    self.flood_number, self.refused
                );
            }
        }
    }
}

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
    let mut outbox = Outbox::default();
    loop {
        tokio::select! {
            line = input.recv(), if input_open => match line {
                Some(line) if line.trim().is_empty() => {}
                Some(line) if line.trim() == "close" => links.close(PEER),
                Some(line) if line.trim().starts_with("flood ") => match line.trim()["flood ".len()..].parse() {
                    Ok(bytes) => {
                        outbox.flood_left = bytes;
                        outbox.pump(&mut links);
                    }
                    Err(error) => eprintln!("echo: bad flood size: {error}"),
                },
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
                LinkEvent::Blob { bytes, .. } => {
                    eprintln!("echo: blob {} bytes", bytes.len());
                    outbox.echoes.push_back(bytes);
                    outbox.pump(&mut links);
                }
                LinkEvent::BlobLow { .. } => outbox.pump(&mut links),
                LinkEvent::Closed { .. } => {
                    eprintln!("echo: closed");
                    return if opened { ExitCode::SUCCESS } else { ExitCode::FAILURE };
                }
            },
        }
    }
}
