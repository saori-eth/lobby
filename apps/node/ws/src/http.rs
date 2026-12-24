//! Answering a plain web request on the WebSocket port.
//!
//! A WebSocket connection starts as an HTTP request that asks to be upgraded. A request that does
//! not ask (a browser tab, a health check, a tool finding out what listens on the port) gets a
//! small page describing the server instead of a dropped connection. Nostr relays do the same on
//! their WebSocket address (the relay information document of Nostr's NIP-11).
//!
//! A `GET` or `HEAD` for a path under one of [`ServerConfig::routes`](crate::ServerConfig) is the caller's to
//! answer instead: it comes as [`ServerEvent::Request`](crate::ServerEvent), and the caller answers through its
//! [`Reply`].

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout};

/// What the caller answers a request for one of its routes with.
///
/// The server adds `Content-Length` (but not to a `204` or a `304`), `Connection: close` and
/// `Access-Control-Allow-Origin: *`, and leaves the body out for `HEAD`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Response {
    /// The status code, such as 200, 304 or 404.
    pub status: u16,
    /// Further headers, as names and values. Neither may hold a line break: such a header is left out.
    pub headers: Vec<(String, String)>,
    /// The body. Shared, so that the caller may hand out one it keeps.
    pub body: Arc<[u8]>,
}

impl Response {
    /// An answer with this status: without headers and body for a `304`, and else a short text that no cache may
    /// keep. It says how things are now, and a cache in front of the server would go on saying it.
    pub fn status(status: u16) -> Self {
        if status == 304 {
            return Self { status, headers: Vec::new(), body: Arc::from(&b""[..]) };
        }
        let headers = [("Content-Type", "text/plain; charset=utf-8"), ("Cache-Control", "no-store")];
        let headers = headers.map(|(name, value)| (name.to_owned(), value.to_owned())).into();
        Self { status, headers, body: Arc::from(reason(status).as_bytes()) }
    }
}

/// Where the caller answers a request ([`ServerEvent::Request`](crate::ServerEvent)). Answering never waits.
///
/// A request that is dropped unanswered is answered `503 Service Unavailable`, and so is one the caller takes
/// longer than the ping interval over.
pub struct Reply(oneshot::Sender<Response>);

impl Reply {
    /// Answers the request. The connection writes the answer and closes; if it has gone, nothing happens.
    pub fn send(self, response: Response) {
        let _ = self.0.send(response);
    }
}

impl fmt::Debug for Reply {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Reply")
    }
}

/// How long a page may keep the answer to a preflight for a route, in seconds.
const PREFLIGHT_MAX_AGE_S: u32 = 7200;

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
    Plain(Plain),
    /// The connection closed or failed before a request arrived.
    Gone,
}

/// What is known of a plain web request.
pub(crate) struct Plain {
    pub(crate) head_len: usize,
    pub(crate) method: Method,
    pub(crate) wants_json: bool,
    /// The request target, as it came.
    pub(crate) path: String,
    /// The value of the `If-None-Match` header, if there is one.
    pub(crate) if_none_match: Option<String>,
}

/// The request methods that are told apart.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Method {
    Get,
    Head,
    Options,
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
    let mut request = lines.next().unwrap_or_default().split(' ');
    let method = match request.next() {
        Some("GET") => Method::Get,
        Some("HEAD") => Method::Head,
        Some("OPTIONS") => Method::Options,
        _ => Method::Other,
    };
    let path = request.next().unwrap_or_default().to_owned();
    let (mut upgrade, mut wants_json, mut if_none_match) = (false, false, None);
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { continue };
        if name.eq_ignore_ascii_case("if-none-match") {
            if_none_match = Some(value.trim().to_owned());
        }
        let value = value.to_ascii_lowercase();
        if name.eq_ignore_ascii_case("upgrade") && value.contains("websocket") {
            upgrade = true;
        } else if name.eq_ignore_ascii_case("accept") && value.contains("application/json") {
            wants_json = true;
        }
    }
    match upgrade {
        true => Opening::WebSocket,
        false => Opening::Plain(Plain { head_len: head.len(), method, wants_json, path, if_none_match }),
    }
}

/// Whether `path` is under one of `routes`: one of them, or one of them and then `/` or `?` and more.
pub(crate) fn routed(routes: &[String], path: &str) -> bool {
    routes.iter().any(|route| {
        path.strip_prefix(route.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?']))
    })
}

/// Answers a request for one of the caller's routes and closes the connection: a preflight and a method
/// other than `GET` and `HEAD` here, and the rest by asking the caller through `ask`, which hands it the
/// request's path, whether it is a `HEAD`, its `If-None-Match` and where to answer.
pub(crate) async fn answer_route<F: Future<Output = bool>>(
    mut stream: TcpStream,
    plain: Plain,
    wait: Duration,
    ask: impl FnOnce(String, bool, Option<String>, Reply) -> F,
) {
    let mut head = vec![0u8; plain.head_len];
    if stream.read_exact(&mut head).await.is_err() {
        return;
    }
    let response = match plain.method {
        Method::Options => Response {
            status: 204,
            headers: [
                ("Access-Control-Allow-Methods", "GET, HEAD".to_owned()),
                ("Access-Control-Allow-Headers", "If-None-Match".to_owned()),
                ("Access-Control-Max-Age", PREFLIGHT_MAX_AGE_S.to_string()),
            ]
            .map(|(name, value)| (name.to_owned(), value))
            .into(),
            body: Arc::from(&b""[..]),
        },
        Method::Other => {
            let mut response = Response::status(405);
            response.headers.push(("Allow".into(), "GET, HEAD, OPTIONS".into()));
            response
        }
        Method::Get | Method::Head => {
            let (reply, answer) = oneshot::channel();
            let answered = async {
                match ask(plain.path, plain.method == Method::Head, plain.if_none_match, Reply(reply)).await {
                    true => answer.await.ok(),
                    false => None,
                }
            };
            timeout(wait, answered).await.ok().flatten().unwrap_or_else(|| Response::status(503))
        }
    };
    write(stream, response, plain.method == Method::Head).await;
}

/// How much of a body is written together with the head.
const BODY_WITH_HEAD: usize = 4096;

/// Writes `response`, closes the connection and waits until the other side has closed it too.
async fn write(mut stream: TcpStream, response: Response, head_only: bool) {
    let mut text = format!("HTTP/1.1 {} {}\r\n", response.status, reason(response.status));
    if !matches!(response.status, 204 | 304) {
        text.push_str(&format!("Content-Length: {}\r\n", response.body.len()));
    }
    text.push_str("Connection: close\r\nAccess-Control-Allow-Origin: *\r\n");
    for (name, value) in &response.headers {
        let clean = |text: &str| !text.contains(['\r', '\n']);
        if clean(name) && clean(value) {
            text.push_str(&format!("{name}: {value}\r\n"));
        }
    }
    text.push_str("\r\n");
    let has_body = !head_only && !matches!(response.status, 204 | 304);
    let mut bytes = text.into_bytes();
    // A short body goes out with the head, in one write. A longer one is sent from where it lies, since many may be
    // sent the same one at once, slowly.
    let (with_head, rest) = response.body.split_at(if has_body { response.body.len().min(BODY_WITH_HEAD) } else { 0 });
    bytes.extend_from_slice(with_head);
    if stream.write_all(&bytes).await.is_err() || (has_body && stream.write_all(rest).await.is_err()) {
        return;
    }
    // The caller may be waiting for nobody to need the body any more.
    drop(response);
    let _ = stream.shutdown().await;
    let mut rest = [0u8; 512];
    while matches!(stream.read(&mut rest).await, Ok(read) if read > 0) {}
}

/// The reason phrase of a status code.
fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        304 => "Not Modified",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Content Too Large",
        426 => "Upgrade Required",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "Unknown",
    }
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
        (Method::Other | Method::Options, _) => {
            ("405 Method Not Allowed", "text/plain; charset=utf-8", "Only GET and HEAD.\n")
        }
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
