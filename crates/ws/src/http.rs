//! Answering a plain web request on the WebSocket port.
//!
//! A WebSocket connection starts as an HTTP request that asks to be upgraded. A request that does
//! not ask (a browser tab, a health check, a tool finding out what listens on the port) gets a
//! small page describing the server instead of a dropped connection. Nostr relays do the same on
//! their WebSocket address (the relay information document, `ref/nostr/nips/11.md`).

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::sleep;

/// What a [`Server`](crate::Server) answers to a plain web request on its port.
///
/// A request whose `Accept` header names `application/json` gets `json`; any other gets `html`.
/// Both are sent with `Access-Control-Allow-Origin: *`, so a page from any site may read them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InfoPage {
    /// The page for people: an HTML document.
    pub html: String,
    /// The same facts for programs: a JSON document.
    pub json: String,
}

/// The longest request head looked at. A head that has not ended by then is left to the WebSocket
/// library, which refuses it.
const MAX_HEAD: usize = 4096;

/// How long to wait for more of a request head that has only partly arrived.
const HEAD_POLL: Duration = Duration::from_millis(5);

/// What the first request on a connection asks for.
pub(crate) enum Opening {
    /// To become a WebSocket, or something only the WebSocket library can judge. Nothing has been
    /// read from the stream.
    WebSocket,
    /// A plain web request, whose head is `head_len` bytes long and still unread.
    Plain { head_len: usize, method: Method, wants_json: bool },
    /// The connection closed or failed before a request arrived.
    Gone,
}

/// The request methods that are told apart.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Method {
    Get,
    Head,
    Other,
}

/// Looks at the first request on `stream` without reading it, waiting until its head is complete.
pub(crate) async fn opening(stream: &TcpStream) -> Opening {
    let mut buffer = [0u8; MAX_HEAD];
    loop {
        if stream.readable().await.is_err() {
            return Opening::Gone;
        }
        let seen = match stream.peek(&mut buffer).await {
            Ok(0) | Err(_) => return Opening::Gone,
            Ok(seen) => seen,
        };
        let head = &buffer[..seen];
        if let Some(end) = head.windows(4).position(|window| window == b"\r\n\r\n") {
            return classify(&head[..end + 4]);
        }
        if seen == buffer.len() {
            return Opening::WebSocket;
        }
        // The socket stays readable while the partial head sits in it, so wait a moment for the
        // rest instead of spinning.
        sleep(HEAD_POLL).await;
    }
}

fn classify(head: &[u8]) -> Opening {
    let Ok(text) = core::str::from_utf8(head) else { return Opening::WebSocket };
    let mut lines = text.split("\r\n");
    let method = match lines.next().and_then(|line| line.split(' ').next()) {
        Some("GET") => Method::Get,
        Some("HEAD") => Method::Head,
        _ => Method::Other,
    };
    let (mut upgrade, mut wants_json) = (false, false);
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { continue };
        let value = value.to_ascii_lowercase();
        if name.eq_ignore_ascii_case("upgrade") && value.contains("websocket") {
            upgrade = true;
        } else if name.eq_ignore_ascii_case("accept") && value.contains("application/json") {
            wants_json = true;
        }
    }
    if upgrade { Opening::WebSocket } else { Opening::Plain { head_len: head.len(), method, wants_json } }
}

/// Answers a plain web request and closes the connection.
pub(crate) async fn answer(
    mut stream: TcpStream,
    head_len: usize,
    method: Method,
    wants_json: bool,
    info: Option<&InfoPage>,
) {
    // Take the request off the socket first: closing with it unread would reset the connection
    // and could cut the answer short.
    let mut head = vec![0u8; head_len];
    if stream.read_exact(&mut head).await.is_err() {
        return;
    }
    let (status, content_type, body) = match (method, info) {
        (Method::Other, _) => ("405 Method Not Allowed", "text/plain; charset=utf-8", "Only GET and HEAD.\n"),
        (_, Some(info)) if wants_json => ("200 OK", "application/json", info.json.as_str()),
        (_, Some(info)) => ("200 OK", "text/html; charset=utf-8", info.html.as_str()),
        (_, None) => ("426 Upgrade Required", "text/plain; charset=utf-8", "This is a WebSocket endpoint.\n"),
    };
    let mut response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\
         Access-Control-Allow-Origin: *\r\nCache-Control: no-store\r\n",
        body.len()
    );
    if status.starts_with("426") {
        response.push_str("Upgrade: websocket\r\n");
    }
    if status.starts_with("405") {
        response.push_str("Allow: GET, HEAD\r\n");
    }
    response.push_str("\r\n");
    if method != Method::Head {
        response.push_str(body);
    }
    if stream.write_all(response.as_bytes()).await.is_err() {
        return;
    }
    let _ = stream.shutdown().await;
    // Wait for the other side to close, so the answer is delivered before the socket goes away.
    let mut rest = [0u8; 512];
    while matches!(stream.read(&mut rest).await, Ok(read) if read > 0) {}
}
