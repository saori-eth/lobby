//! Server and client over real TCP on 127.0.0.1.

use std::future::Future;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use mv_ws::{Client, ClientConfig, InfoPage, Server, ServerConfig, ServerEvent};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::{WebSocketStream, client_async};

/// The frame limit the tests give the server, and the client unless a test says otherwise.
const LIMIT: usize = 64 * 1024;

/// Far longer than any step should take. Reaching it means something is stuck.
const WAIT: Duration = Duration::from_secs(60);

/// Waits for `future`, failing the test if it takes absurdly long.
async fn within<T>(future: impl Future<Output = T>) -> T {
    timeout(WAIT, future).await.expect("the step did not finish in time")
}

/// A server on a free local port with the usual settings, adjusted by `adjust`.
async fn server_with(adjust: impl FnOnce(&mut ServerConfig)) -> Server {
    let mut config = ServerConfig::new("127.0.0.1:0".parse().unwrap(), LIMIT);
    adjust(&mut config);
    Server::bind(config).await.expect("bind")
}

fn url(server: &Server) -> String {
    format!("ws://{}", server.local_addr())
}

async fn connect(server: &Server) -> Client {
    within(Client::connect(ClientConfig::new(url(server), LIMIT))).await.expect("connect")
}

async fn next_event(server: &mut Server) -> ServerEvent {
    within(server.next_event()).await
}

/// The next event, which must be `Connected`. Returns its connection id.
async fn expect_connected(server: &mut Server) -> u64 {
    match next_event(server).await {
        ServerEvent::Connected { conn, .. } => conn,
        other => panic!("expected Connected, got {other:?}"),
    }
}

/// The next event, which must be a frame on `conn`. Returns its bytes.
async fn expect_frame(server: &mut Server, conn: u64) -> Vec<u8> {
    match next_event(server).await {
        ServerEvent::Frame { conn: c, bytes } if c == conn => bytes,
        other => panic!("expected a frame on {conn}, got {other:?}"),
    }
}

/// The next event, which must be `Disconnected` for `conn`.
async fn expect_disconnected(server: &mut Server, conn: u64) {
    match next_event(server).await {
        ServerEvent::Disconnected { conn: c } if c == conn => {}
        other => panic!("expected Disconnected for {conn}, got {other:?}"),
    }
}

/// Proves no stray event is waiting: a new client connects and its `Connected` is the very next
/// event. Events arrive in the order they happened, so anything left over would come first.
async fn expect_nothing_pending(server: &mut Server) {
    let _client = connect(server).await;
    expect_connected(server).await;
}

/// A frame of `len` bytes whose contents depend on `seed`, so a mix-up or damage shows.
fn pattern(seed: u32, len: usize) -> Vec<u8> {
    (0..len).map(|i| (i as u32).wrapping_mul(31).wrapping_add(seed).to_le_bytes()[0]).collect()
}

/// A connection made with the WebSocket library directly, to send what `Client` never would.
async fn library_client(server: &Server) -> WebSocketStream<TcpStream> {
    let stream = within(TcpStream::connect(server.local_addr())).await.expect("tcp connect");
    let (ws, _response) = within(client_async(url(server), stream)).await.expect("handshake");
    ws
}

/// A TCP connection that completes the WebSocket handshake by hand and then does nothing at all.
async fn raw_handshake(addr: SocketAddr) -> TcpStream {
    let mut stream = within(TcpStream::connect(addr)).await.expect("tcp connect");
    let request = format!(
        "GET / HTTP/1.1\r\nHost: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
         Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await.expect("write request");
    let mut response = Vec::new();
    while !response.ends_with(b"\r\n\r\n") {
        response.push(within(stream.read_u8()).await.expect("read response"));
    }
    assert!(
        response.starts_with(b"HTTP/1.1 101"),
        "the server did not upgrade: {}",
        String::from_utf8_lossy(&response)
    );
    stream
}

#[tokio::test]
async fn frames_round_trip_both_ways_intact_and_in_order() {
    let mut server = server_with(|_| {}).await;
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;

    let frames = vec![
        pattern(1, 1),
        Vec::new(),
        pattern(2, 60 * 1024),
        pattern(3, 125),
        pattern(4, 126),
        Vec::new(),
        pattern(5, LIMIT),
        pattern(6, 7),
    ];

    for frame in &frames {
        assert!(client.send(frame.clone()));
    }
    for frame in &frames {
        assert_eq!(&expect_frame(&mut server, conn).await, frame);
    }

    for frame in &frames {
        assert!(server.send(conn, frame.clone()));
    }
    for frame in &frames {
        assert_eq!(within(client.next_frame()).await.as_ref(), Some(frame));
    }
}

/// Frames queued together are written together. Many small ones, and full ones among them, still arrive
/// whole and in order, however they fall into the writer's batches.
#[tokio::test]
async fn a_burst_of_queued_frames_arrives_intact_and_in_order() {
    let mut server = server_with(|_| {}).await;
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;

    let frames: Vec<Vec<u8>> = (0..900u32)
        .map(|i| match i % 300 {
            150 => pattern(i, LIMIT),
            _ => pattern(i, 20 + i as usize % 90),
        })
        .collect();
    for frame in &frames {
        assert!(server.send(conn, frame.clone()));
    }
    for frame in &frames {
        assert_eq!(within(client.next_frame()).await.as_ref(), Some(frame));
    }
}

#[tokio::test]
async fn try_next_event_takes_only_what_has_come() {
    let mut server = server_with(|_| {}).await;
    assert!(server.try_next_event().is_none());
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;
    assert!(server.try_next_event().is_none());

    let frames = [pattern(1, 40), pattern(2, 50), pattern(3, 60)];
    for frame in &frames {
        assert!(client.send(frame.clone()));
    }
    assert_eq!(&expect_frame(&mut server, conn).await, &frames[0]);
    // The rest have come by now, or come soon after.
    for frame in &frames[1..] {
        let bytes = within(async {
            loop {
                match server.try_next_event() {
                    Some(ServerEvent::Frame { conn: c, bytes }) if c == conn => break bytes,
                    Some(other) => panic!("expected a frame on {conn}, got {other:?}"),
                    None => tokio::time::sleep(Duration::from_millis(1)).await,
                }
            }
        })
        .await;
        assert_eq!(&bytes, frame);
    }
    assert!(server.try_next_event().is_none());
}

#[tokio::test]
async fn an_oversize_frame_from_a_client_closes_its_connection_with_exactly_one_disconnected() {
    let mut server = server_with(|_| {}).await;
    // This client allows itself more than the server allows it.
    let mut client = within(Client::connect(ClientConfig::new(url(&server), 1024 * 1024))).await.expect("connect");
    let conn = expect_connected(&mut server).await;

    assert!(client.send(pattern(1, LIMIT)));
    assert!(client.send(pattern(2, LIMIT + 1)));

    assert_eq!(expect_frame(&mut server, conn).await, pattern(1, LIMIT));
    expect_disconnected(&mut server, conn).await;
    assert_eq!(within(client.next_frame()).await, None);
    assert!(!server.send(conn, vec![1]));
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn an_oversize_frame_from_the_server_closes_the_connection_at_the_client() {
    let mut server = server_with(|config| config.max_frame_len = 1024 * 1024).await;
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;

    assert!(server.send(conn, pattern(1, LIMIT)));
    assert!(server.send(conn, pattern(2, LIMIT + 1)));

    assert_eq!(within(client.next_frame()).await, Some(pattern(1, LIMIT)));
    assert_eq!(within(client.next_frame()).await, None);
    expect_disconnected(&mut server, conn).await;
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn sending_a_frame_longer_than_your_own_limit_is_refused_and_closes_the_connection() {
    let mut server = server_with(|_| {}).await;
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;
    assert!(!server.send(conn, pattern(1, LIMIT + 1)));
    assert!(!server.send(conn, vec![1]));
    expect_disconnected(&mut server, conn).await;
    assert_eq!(within(client.next_frame()).await, None);

    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;
    assert!(!client.send(pattern(1, LIMIT + 1)));
    assert!(!client.send(vec![1]));
    expect_disconnected(&mut server, conn).await;
    assert_eq!(within(client.next_frame()).await, None);
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn a_text_frame_closes_the_connection() {
    let mut server = server_with(|_| {}).await;
    let mut ws = library_client(&server).await;
    let conn = expect_connected(&mut server).await;

    ws.send(Message::Binary(vec![1, 2, 3].into())).await.expect("send binary");
    ws.send(Message::Text("hello".into())).await.expect("send text");

    assert_eq!(expect_frame(&mut server, conn).await, vec![1, 2, 3]);
    expect_disconnected(&mut server, conn).await;
    // The server says why before it hangs up.
    match within(ws.next()).await {
        Some(Ok(Message::Close(Some(frame)))) => assert_eq!(frame.code, CloseCode::Unsupported),
        other => panic!("expected a close frame, got {other:?}"),
    }
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn pings_from_a_client_are_answered() {
    let mut server = server_with(|_| {}).await;
    let mut ws = library_client(&server).await;
    let conn = expect_connected(&mut server).await;

    ws.send(Message::Ping(b"are you there".to_vec().into())).await.expect("send ping");
    match within(ws.next()).await {
        Some(Ok(Message::Pong(payload))) => assert_eq!(&payload[..], b"are you there"),
        other => panic!("expected a pong, got {other:?}"),
    }

    // The connection is still good afterwards.
    ws.send(Message::Binary(vec![9].into())).await.expect("send binary");
    assert_eq!(expect_frame(&mut server, conn).await, vec![9]);
}

#[tokio::test]
async fn closing_the_client_flushes_its_frames_and_yields_disconnected_exactly_once() {
    let mut server = server_with(|_| {}).await;
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;

    for seed in 0..50 {
        assert!(client.send(pattern(seed, 3000)));
    }
    within(client.close()).await;

    for seed in 0..50 {
        assert_eq!(expect_frame(&mut server, conn).await, pattern(seed, 3000));
    }
    expect_disconnected(&mut server, conn).await;
    assert!(!server.send(conn, vec![1]));
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn closing_from_the_server_flushes_its_frames_and_yields_none_and_disconnected_exactly_once() {
    let mut server = server_with(|_| {}).await;
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;

    for seed in 0..50 {
        assert!(server.send(conn, pattern(seed, 3000)));
    }
    server.close(conn);
    assert!(!server.send(conn, vec![1]), "a closing connection takes no more frames");
    server.close(conn);

    for seed in 0..50 {
        assert_eq!(within(client.next_frame()).await, Some(pattern(seed, 3000)));
    }
    assert_eq!(within(client.next_frame()).await, None);
    assert_eq!(within(client.next_frame()).await, None);
    assert!(!client.send(vec![1]));
    expect_disconnected(&mut server, conn).await;
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn a_browser_style_close_is_answered_with_a_close_frame() {
    let mut server = server_with(|_| {}).await;
    let mut ws = library_client(&server).await;
    let conn = expect_connected(&mut server).await;

    ws.close(None).await.expect("send close");
    match within(ws.next()).await {
        Some(Ok(Message::Close(_))) => {}
        other => panic!("expected the close to be answered, got {other:?}"),
    }
    assert!(within(ws.next()).await.is_none(), "the server hangs up after answering");
    expect_disconnected(&mut server, conn).await;
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn dropping_a_client_without_closing_yields_disconnected_exactly_once() {
    let mut server = server_with(|_| {}).await;
    let client = connect(&server).await;
    let conn = expect_connected(&mut server).await;
    drop(client);
    expect_disconnected(&mut server, conn).await;
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn dropping_the_server_disconnects_its_clients() {
    let mut server = server_with(|_| {}).await;
    let mut seen = connect(&server).await;
    let mut unseen = connect(&server).await;
    // The server has been told about one of the two connections only.
    expect_connected(&mut server).await;
    drop(server);
    assert_eq!(within(seen.next_frame()).await, None);
    assert_eq!(within(unseen.next_frame()).await, None);
}

#[tokio::test]
async fn connection_ids_are_never_reused() {
    let mut server = server_with(|_| {}).await;
    let mut seen = Vec::new();
    for _ in 0..20 {
        let client = connect(&server).await;
        let conn = expect_connected(&mut server).await;
        assert!(!seen.contains(&conn));
        seen.push(conn);
        within(client.close()).await;
        expect_disconnected(&mut server, conn).await;
    }
}

#[tokio::test]
async fn cancelling_next_event_and_next_frame_loses_nothing() {
    const COUNT: u32 = 2000;
    let mut server = server_with(|config| config.send_queue = COUNT as usize).await;
    let mut client = connect(&server).await;

    // Poll once and give up, over and over, as a `select!` against a busy source would.
    let conn = loop {
        match timeout(Duration::ZERO, server.next_event()).await {
            Ok(ServerEvent::Connected { conn, .. }) => break conn,
            Ok(other) => panic!("expected Connected, got {other:?}"),
            Err(_) => tokio::task::yield_now().await,
        }
    };

    within(async {
        let mut sent = 0;
        let mut received = 0;
        while received < COUNT {
            // Stay well inside the client's queue so that it never counts as too slow.
            if sent < COUNT && sent < received + 500 {
                assert!(client.send(sent.to_le_bytes().to_vec()));
                sent += 1;
            }
            match timeout(Duration::ZERO, server.next_event()).await {
                Ok(ServerEvent::Frame { bytes, .. }) => {
                    assert_eq!(bytes, received.to_le_bytes());
                    received += 1;
                }
                Ok(other) => panic!("expected a frame, got {other:?}"),
                Err(_) => tokio::task::yield_now().await,
            }
        }
    })
    .await;

    for i in 0..COUNT {
        assert!(server.send(conn, i.to_le_bytes().to_vec()));
    }
    within(async {
        let mut received = 0;
        while received < COUNT {
            match timeout(Duration::ZERO, client.next_frame()).await {
                Ok(frame) => {
                    assert_eq!(frame, Some(received.to_le_bytes().to_vec()));
                    received += 1;
                }
                Err(_) => tokio::task::yield_now().await,
            }
        }
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_hundred_clients_exchange_frames_at_once() {
    const CLIENTS: u32 = 200;
    const FRAMES: u32 = 50;

    let mut server = server_with(|_| {}).await;
    let url = url(&server);

    // The server echoes every frame and counts the connections that come and go.
    let echo = tokio::spawn(async move {
        let (mut connected, mut disconnected) = (0, 0);
        while disconnected < CLIENTS {
            match server.next_event().await {
                ServerEvent::Connected { .. } => connected += 1,
                ServerEvent::Frame { conn, bytes } => assert!(server.send(conn, bytes)),
                ServerEvent::Disconnected { .. } => disconnected += 1,
                ServerEvent::Request { .. } => unreachable!("no routes"),
            }
        }
        connected
    });

    let mut clients = Vec::new();
    for id in 0..CLIENTS {
        let url = url.clone();
        clients.push(tokio::spawn(async move {
            let mut client = Client::connect(ClientConfig::new(url, LIMIT)).await.expect("connect");
            // Send everything first, then read: the frames of all clients are in flight together.
            for seq in 0..FRAMES {
                assert!(client.send(pattern(id * 1000 + seq, 200 + (id + seq) as usize)));
            }
            for seq in 0..FRAMES {
                assert_eq!(client.next_frame().await, Some(pattern(id * 1000 + seq, 200 + (id + seq) as usize)));
            }
            client.close().await;
        }));
    }
    for client in clients {
        within(client).await.expect("a client failed");
    }
    assert_eq!(within(echo).await.expect("the echo server failed"), CLIENTS);
}

#[tokio::test]
async fn a_client_that_never_reads_is_disconnected_once_its_queue_fills_and_others_are_unaffected() {
    const QUEUE: usize = 8;
    // A long ping interval, so that only the full queue can be what ends the connection.
    let mut server = server_with(|config| {
        config.send_queue = QUEUE;
        config.ping_interval = Duration::from_secs(600);
    })
    .await;

    let _stuck_socket = raw_handshake(server.local_addr()).await;
    let stuck = expect_connected(&mut server).await;
    let mut healthy_client = connect(&server).await;
    let healthy = expect_connected(&mut server).await;

    // Send the same frames to both. Waiting for the healthy client to receive each one sets the
    // pace, so the stuck client gets every chance to keep up.
    let mut accepted = 0;
    within(async {
        loop {
            let frame = pattern(accepted, 16 * 1024);
            let stuck_took_it = server.send(stuck, frame.clone());
            assert!(server.send(healthy, frame.clone()));
            assert_eq!(healthy_client.next_frame().await, Some(frame));
            if !stuck_took_it {
                break;
            }
            accepted += 1;
        }
    })
    .await;

    // Frames flowed into the socket until the system's buffers were full; only then did the queue fill.
    assert!(accepted as usize > QUEUE, "only {accepted} frames were accepted");
    expect_disconnected(&mut server, stuck).await;
    assert!(!server.send(stuck, vec![1]));

    // The healthy client carries on, in both directions.
    for seed in 0..20 {
        assert!(server.send(healthy, pattern(seed, 1000)));
        assert_eq!(within(healthy_client.next_frame()).await, Some(pattern(seed, 1000)));
        assert!(healthy_client.send(pattern(seed, 500)));
        assert_eq!(expect_frame(&mut server, healthy).await, pattern(seed, 500));
    }
}

#[tokio::test]
async fn a_client_that_talks_but_never_reads_is_closed_when_a_write_to_it_stalls() {
    const PING: Duration = Duration::from_millis(150);
    let mut server = server_with(|config| config.ping_interval = PING).await;
    let mut socket = raw_handshake(server.local_addr()).await;
    let conn = expect_connected(&mut server).await;

    // A complete, empty, masked pong frame.
    const PONG: [u8; 6] = [0x8a, 0x80, 1, 2, 3, 4];
    // The server takes such pongs without complaint: a binary frame sent after some still arrives.
    for _ in 0..3 {
        socket.write_all(&PONG).await.expect("write pong");
    }
    socket.write_all(&[0x82, 0x81, 0, 0, 0, 0, 42]).await.expect("write frame");
    assert_eq!(expect_frame(&mut server, conn).await, vec![42]);

    // The client sends a pong every few milliseconds, so it never counts as silent, but it reads
    // nothing. The task ends when the server hangs up and the write fails.
    let chatter = tokio::spawn(async move {
        while socket.write_all(&PONG).await.is_ok() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });

    // More than the system will buffer, but within the queue: nothing here is "too slow" yet.
    for seed in 0..1000 {
        assert!(server.send(conn, pattern(seed, 16 * 1024)));
    }
    expect_disconnected(&mut server, conn).await;
    within(chatter).await.expect("the chatter task failed");
}

#[tokio::test]
async fn a_flood_from_one_client_is_held_back_until_the_server_takes_events() {
    let mut server = server_with(|_| {}).await;
    let mut client = connect(&server).await;

    // The server takes no events. The client sends until its own queue is full, which can only
    // happen once the server has stopped reading from the socket.
    let mut sent: u32 = 0;
    within(async {
        while client.send(pattern(sent, 8 * 1024)) {
            sent += 1;
            tokio::task::yield_now().await;
        }
    })
    .await;
    // The server held about a thousand events and no more; the rest sat in the system's buffers
    // and the client's queue of 1024.
    assert!(sent > 1024 && sent < 20_000, "the client queued {sent} frames");

    // Everything the server did read is delivered intact and in order.
    let conn = expect_connected(&mut server).await;
    let mut delivered = 0;
    loop {
        match next_event(&mut server).await {
            ServerEvent::Frame { conn: c, bytes } => {
                assert_eq!(c, conn);
                assert_eq!(bytes, pattern(delivered, 8 * 1024));
                delivered += 1;
            }
            ServerEvent::Disconnected { conn: c } => {
                assert_eq!(c, conn);
                break;
            }
            other => panic!("unexpected {other:?}"),
        }
    }
    assert!(delivered >= 1024 && delivered <= sent, "{delivered} of {sent} frames were delivered");
}

#[tokio::test]
async fn a_silent_client_is_closed_after_the_ping_deadline_and_a_live_one_is_not() {
    const PING: Duration = Duration::from_millis(150);
    let mut server = server_with(|config| config.ping_interval = PING).await;

    let mut live_client = connect(&server).await;
    let live = expect_connected(&mut server).await;

    let started = Instant::now();
    // Completes the handshake, then neither reads nor writes, so the pings go unanswered.
    let _silent_socket = raw_handshake(server.local_addr()).await;
    let silent = expect_connected(&mut server).await;
    expect_disconnected(&mut server, silent).await;
    assert!(started.elapsed() >= PING * 2, "closed after only {:?}", started.elapsed());

    // The live client sent no frames in all that time. Answering pings was enough.
    assert!(server.send(live, vec![1, 2, 3]));
    assert_eq!(within(live_client.next_frame()).await, Some(vec![1, 2, 3]));
    assert!(live_client.send(vec![4, 5, 6]));
    assert_eq!(expect_frame(&mut server, live).await, vec![4, 5, 6]);
}

#[tokio::test]
async fn a_connection_that_never_finishes_the_handshake_is_dropped_without_any_event() {
    let mut server = server_with(|config| config.ping_interval = Duration::from_millis(150)).await;
    let mut socket = within(TcpStream::connect(server.local_addr())).await.expect("tcp connect");
    socket.write_all(b"GET / HTTP/1.1\r\n").await.expect("write");
    // The server hangs up: the read ends, with end of stream or a reset.
    let mut buffer = [0u8; 64];
    match within(socket.read(&mut buffer)).await {
        Ok(0) | Err(_) => {}
        Ok(n) => panic!("the server answered with {n} bytes"),
    }
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn garbage_instead_of_a_handshake_is_dropped_without_any_event() {
    // A short deadline, in case the garbage reads as the start of a request that never ends.
    let mut server = server_with(|config| config.ping_interval = Duration::from_millis(150)).await;
    let mut socket = within(TcpStream::connect(server.local_addr())).await.expect("tcp connect");
    socket.write_all(&pattern(7, 4096)).await.expect("write");
    let mut buffer = Vec::new();
    // The server may answer with an HTTP error, but it must hang up.
    let _ = within(socket.read_to_end(&mut buffer)).await;
    assert!(!buffer.starts_with(b"HTTP/1.1 101"));
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn garbage_after_the_handshake_closes_the_connection() {
    let mut server = server_with(|_| {}).await;
    let mut socket = raw_handshake(server.local_addr()).await;
    let conn = expect_connected(&mut server).await;
    // Unmasked frames with reserved bits and unknown opcodes: every kind of framing error.
    socket.write_all(&[0xff; 512]).await.expect("write");
    expect_disconnected(&mut server, conn).await;
    expect_nothing_pending(&mut server).await;
}

#[tokio::test]
async fn max_connections_is_enforced() {
    let mut server = server_with(|config| config.max_connections = 3).await;
    let mut clients = Vec::new();
    let mut conns = Vec::new();
    for _ in 0..3 {
        clients.push(connect(&server).await);
        conns.push(expect_connected(&mut server).await);
    }

    // The server is full: further connections are dropped before the handshake.
    for _ in 0..3 {
        let refused = within(Client::connect(ClientConfig::new(url(&server), LIMIT))).await;
        assert!(refused.is_err(), "a fourth connection was let in");
    }

    // Those already connected are not disturbed.
    for (client, conn) in clients.iter_mut().zip(&conns) {
        assert!(client.send(vec![7]));
        assert_eq!(expect_frame(&mut server, *conn).await, vec![7]);
    }

    // When one leaves, its place is free again. The place is given back a moment after the
    // `Disconnected` event, so try until it works.
    within(clients.remove(0).close()).await;
    expect_disconnected(&mut server, conns.remove(0)).await;
    let mut newcomer = within(async {
        loop {
            match Client::connect(ClientConfig::new(url(&server), LIMIT)).await {
                Ok(client) => break client,
                Err(_) => tokio::time::sleep(Duration::from_millis(5)).await,
            }
        }
    })
    .await;
    let conn = expect_connected(&mut server).await;
    assert!(newcomer.send(vec![8]));
    assert_eq!(expect_frame(&mut server, conn).await, vec![8]);
}

#[tokio::test]
async fn bad_configurations_and_urls_are_refused_with_an_error() {
    let bind = "127.0.0.1:0".parse().unwrap();
    let mut config = ServerConfig::new(bind, LIMIT);
    config.send_queue = 0;
    assert_eq!(Server::bind(config).await.err().map(|e| e.kind()), Some(std::io::ErrorKind::InvalidInput));
    let mut config = ServerConfig::new(bind, LIMIT);
    config.ping_interval = Duration::ZERO;
    assert_eq!(Server::bind(config).await.err().map(|e| e.kind()), Some(std::io::ErrorKind::InvalidInput));
    let mut config = ServerConfig::new(bind, LIMIT);
    config.ping_interval = Duration::MAX;
    assert_eq!(Server::bind(config).await.err().map(|e| e.kind()), Some(std::io::ErrorKind::InvalidInput));

    for url in ["wss://127.0.0.1:1", "http://127.0.0.1:1", "127.0.0.1:1", "ws://", "not a url", ""] {
        let result = Client::connect(ClientConfig::new(url, LIMIT)).await;
        assert_eq!(result.err().map(|e| e.kind()), Some(std::io::ErrorKind::InvalidInput), "for {url:?}");
    }
}

#[tokio::test]
async fn connecting_to_a_port_nobody_listens_on_fails() {
    // Bind a port and free it again, so that it is very likely closed.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local addr");
    drop(listener);
    let result = within(Client::connect(ClientConfig::new(format!("ws://{addr}"), LIMIT))).await;
    assert!(result.is_err());
}

#[tokio::test]
async fn connecting_to_a_server_that_never_answers_times_out() {
    // Accepts the TCP connection (the system does) but never speaks WebSocket.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local addr");
    let mut config = ClientConfig::new(format!("ws://{addr}"), LIMIT);
    config.connect_timeout = Duration::from_millis(200);
    let result = within(Client::connect(config)).await;
    assert_eq!(result.err().map(|e| e.kind()), Some(std::io::ErrorKind::TimedOut));
}

// ---------------------------------------------------------------------------------------------
// Plain web requests on the WebSocket port
// ---------------------------------------------------------------------------------------------

fn info() -> InfoPage {
    InfoPage { html: "<title>a node</title>hello".into(), json: r#"{"name":"a node"}"#.into() }
}

/// Sends `request` as raw bytes and returns everything the server answers until it closes.
async fn plain_request(addr: SocketAddr, request: &str) -> String {
    let mut stream = within(TcpStream::connect(addr)).await.expect("connect");
    stream.write_all(request.as_bytes()).await.expect("write");
    let mut answer = Vec::new();
    within(stream.read_to_end(&mut answer)).await.expect("read");
    String::from_utf8(answer).expect("the answer is text")
}

#[tokio::test]
async fn a_plain_web_request_gets_the_info_page_and_never_becomes_a_connection() {
    let mut server = server_with(|config| config.info = Some(info())).await;
    let addr = server.local_addr();

    let html = plain_request(addr, "GET / HTTP/1.1\r\nHost: x\r\nAccept: text/html,*/*\r\n\r\n").await;
    assert!(html.starts_with("HTTP/1.1 200 OK\r\n"), "{html}");
    assert!(html.contains("Content-Type: text/html; charset=utf-8\r\n"), "{html}");
    assert!(html.contains("Access-Control-Allow-Origin: *\r\n"), "{html}");
    assert!(html.ends_with("\r\n\r\n<title>a node</title>hello"), "{html}");

    let json = plain_request(addr, "GET / HTTP/1.1\r\nHost: x\r\naccept: Application/JSON\r\n\r\n").await;
    assert!(json.contains("Content-Type: application/json\r\n"), "{json}");
    assert!(json.ends_with("\r\n\r\n{\"name\":\"a node\"}"), "{json}");

    let head = plain_request(addr, "HEAD / HTTP/1.1\r\nHost: x\r\n\r\n").await;
    assert!(head.starts_with("HTTP/1.1 200 OK\r\n") && head.ends_with("\r\n\r\n"), "{head}");
    assert!(head.contains("Content-Length: 26\r\n"), "{head}");

    let post = plain_request(addr, "POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n").await;
    assert!(post.starts_with("HTTP/1.1 405 "), "{post}");

    // None of that was a connection, and WebSocket clients are served as before.
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;
    assert!(client.send(vec![1, 2, 3]));
    assert_eq!(expect_frame(&mut server, conn).await, vec![1, 2, 3]);
}

#[tokio::test]
async fn without_an_info_page_a_plain_web_request_is_told_to_upgrade() {
    let server = server_with(|_| {}).await;
    let answer = plain_request(server.local_addr(), "GET / HTTP/1.1\r\nHost: x\r\n\r\n").await;
    assert!(answer.starts_with("HTTP/1.1 426 Upgrade Required\r\n"), "{answer}");
    assert!(answer.contains("Upgrade: websocket\r\n"), "{answer}");
}

#[tokio::test]
async fn an_upgrade_request_that_arrives_in_pieces_still_becomes_a_websocket() {
    let mut server = server_with(|config| config.info = Some(info())).await;
    let mut stream = within(TcpStream::connect(server.local_addr())).await.expect("connect");
    let request = "GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUPGRADE: WebSocket\r\n\
                   Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
    let (first, second) = request.split_at(30);
    stream.write_all(first.as_bytes()).await.expect("write");
    stream.flush().await.expect("flush");
    tokio::time::sleep(Duration::from_millis(50)).await;
    stream.write_all(second.as_bytes()).await.expect("write");

    expect_connected(&mut server).await;
    let mut answer = [0u8; 12];
    within(stream.read_exact(&mut answer)).await.expect("read");
    assert_eq!(&answer, b"HTTP/1.1 101");
}

/// The next event, which must be a request for a route.
async fn expect_request(server: &mut Server) -> (String, Option<String>, mv_ws::Reply) {
    match next_event(server).await {
        ServerEvent::Request { path, if_none_match, reply, .. } => (path, if_none_match, reply),
        other => panic!("expected a request, got {other:?}"),
    }
}

#[tokio::test]
async fn a_request_for_a_route_is_the_callers_to_answer_and_never_becomes_a_connection() {
    use mv_ws::Response;
    let mut server = server_with(|config| {
        config.info = Some(info());
        config.routes = vec!["/skyline".into()];
    })
    .await;
    let addr = server.local_addr();

    // The caller answers with a body and headers of its own, and the server adds its own.
    let asking =
        tokio::spawn(plain_request(addr, "GET /skyline/3/-4?x=1 HTTP/1.1\r\nHost: x\r\nIf-None-Match: \"a\"\r\n\r\n"));
    let (path, if_none_match, reply) = expect_request(&mut server).await;
    assert_eq!((path.as_str(), if_none_match.as_deref()), ("/skyline/3/-4?x=1", Some("\"a\"")));
    let headers = vec![("ETag".into(), "\"b\"".into()), ("Cache-Control".into(), "no-cache".into())];
    reply.send(Response { status: 200, headers, body: vec![0, 1, 2, 127].into() });
    let answer = within(asking).await.unwrap();
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    for header in [
        "Content-Length: 4\r\n",
        "ETag: \"b\"\r\n",
        "Cache-Control: no-cache\r\n",
        "Access-Control-Allow-Origin: *\r\n",
    ] {
        assert!(answer.contains(header), "{answer}");
    }
    assert!(answer.as_bytes().ends_with(b"\r\n\r\n\x00\x01\x02\x7f"));

    // A 304 has no body, nor a length, and HEAD gets the length without the body.
    let asking = tokio::spawn(plain_request(addr, "GET /skyline HTTP/1.1\r\nHost: x\r\n\r\n"));
    let (path, if_none_match, reply) = expect_request(&mut server).await;
    assert_eq!((path.as_str(), if_none_match), ("/skyline", None));
    reply.send(Response::status(304));
    let answer = within(asking).await.unwrap();
    assert!(answer.starts_with("HTTP/1.1 304 Not Modified\r\n") && answer.ends_with("\r\n\r\n"), "{answer}");
    assert!(!answer.contains("Content-Length"), "{answer}");
    let asking = tokio::spawn(plain_request(addr, "HEAD /skyline/1/2 HTTP/1.1\r\nHost: x\r\n\r\n"));
    let ServerEvent::Request { head: true, reply, .. } = next_event(&mut server).await else { panic!("a HEAD") };
    reply.send(Response { status: 200, headers: Vec::new(), body: vec![7; 10].into() });
    let answer = within(asking).await.unwrap();
    assert!(answer.contains("Content-Length: 10\r\n") && answer.ends_with("\r\n\r\n"), "{answer}");

    // A long body arrives whole, and is let go of once it is sent.
    let body: std::sync::Arc<[u8]> = (0..200_000u32).map(|n| b'a' + (n % 23) as u8).collect();
    let asking = tokio::spawn(plain_request(addr, "GET /skyline/1/2 HTTP/1.1\r\nHost: x\r\n\r\n"));
    let ServerEvent::Request { head: false, reply, .. } = next_event(&mut server).await else { panic!("a GET") };
    reply.send(Response { status: 200, headers: Vec::new(), body: body.clone() });
    let answer = within(asking).await.unwrap();
    assert!(answer.contains("Content-Length: 200000\r\n"));
    assert!(answer.split_once("\r\n\r\n").unwrap().1.as_bytes() == &body[..]);
    assert_eq!(std::sync::Arc::strong_count(&body), 1);

    // A request dropped unanswered is told the service is not there, which no cache may go on saying.
    let asking = tokio::spawn(plain_request(addr, "GET /skyline/1/2 HTTP/1.1\r\nHost: x\r\n\r\n"));
    drop(expect_request(&mut server).await);
    let answer = within(asking).await.unwrap();
    assert!(answer.starts_with("HTTP/1.1 503 ") && answer.contains("Cache-Control: no-store\r\n"), "{answer}");

    // The server answers a preflight and other methods itself, and other paths with the info page.
    let options = plain_request(addr, "OPTIONS /skyline/1/2 HTTP/1.1\r\nHost: x\r\n\r\n").await;
    assert!(options.starts_with("HTTP/1.1 204 No Content\r\n"), "{options}");
    assert!(options.contains("Access-Control-Allow-Headers: If-None-Match\r\n"), "{options}");
    assert!(options.contains("Access-Control-Allow-Origin: *\r\n"), "{options}");
    let post = plain_request(addr, "POST /skyline/1/2 HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n").await;
    assert!(post.starts_with("HTTP/1.1 405 ") && post.contains("Allow: GET, HEAD, OPTIONS\r\n"), "{post}");
    for path in ["/", "/skylines/1/2", "/sky"] {
        let page = plain_request(addr, &format!("GET {path} HTTP/1.1\r\nHost: x\r\n\r\n")).await;
        assert!(page.ends_with("<title>a node</title>hello"), "{page}");
    }

    // None of that was a connection, and WebSocket clients are served as before.
    let mut client = connect(&server).await;
    let conn = expect_connected(&mut server).await;
    assert!(client.send(vec![1, 2, 3]));
    assert_eq!(expect_frame(&mut server, conn).await, vec![1, 2, 3]);
    expect_nothing_pending(&mut server).await;
}
