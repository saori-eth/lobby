//! The command `mv-node` itself, run as a process of its own on 127.0.0.1.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Starts a node named `id` with a world file holding `text`, ends it as soon as it has said that it
/// listens or has ended by itself, and returns what it wrote to standard output and to standard error.
fn said(case: &str, id: &str, text: &str) -> (String, String) {
    let path = std::env::temp_dir().join(format!("mv-node-world-{}-{case}.json", std::process::id()));
    std::fs::write(&path, text).unwrap();
    let mut node = Command::new(env!("CARGO_BIN_EXE_mv-node"))
        .args(["--bind", "127.0.0.1:0", "--stats", "0", "--id", id, "--world-file"])
        .arg(&path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let (mut out, mut err) = (String::new(), String::new());
    BufReader::new(node.stdout.take().unwrap()).read_line(&mut out).unwrap();
    node.kill().unwrap();
    node.stderr.take().unwrap().read_to_string(&mut err).unwrap();
    node.wait().unwrap();
    std::fs::remove_file(&path).unwrap();
    (out, err)
}

#[test]
fn a_node_that_its_world_file_does_not_list_says_so_and_runs_all_the_same() {
    let (mine, other) = ("0a".repeat(32), "0b".repeat(32));
    let listing = |id: &str| format!(r#"{{ "nodes": [{{ "id": "{id}", "url": "ws://127.0.0.1:1" }}] }}"#);

    let (out, err) = said("listed", &mine, &listing(&mine));
    assert!(out.starts_with("mv-node listening on ws://127.0.0.1:"), "{out}");
    assert_eq!(err, "");

    let (out, err) = said("unlisted", &mine, &listing(&other));
    assert!(out.starts_with("mv-node listening on ws://127.0.0.1:"), "{out}");
    assert!(err.starts_with("warning: ") && err.contains(&format!("does not list this node ({mine})")), "{err}");

    let (out, err) = said("broken", &mine, "{");
    assert_eq!(out, "");
    assert!(err.starts_with("error: --world-file ") && err.contains("it is not JSON"), "{err}");
}

#[test]
fn a_bind_name_that_nobody_knows_and_a_relay_limit_that_is_too_low_are_refused_in_words() {
    for (args, reason) in [
        (["--bind", "node.invalid:443"], "error: --bind: no address is known for the name in node.invalid:443"),
        (["--max-relay", "99"], "error: --max-relay: at least 100: "),
    ] {
        let node = Command::new(env!("CARGO_BIN_EXE_mv-node")).args(args).output().unwrap();
        assert_eq!((node.status.code(), node.stdout.len()), (Some(2), 0));
        let err = String::from_utf8(node.stderr).unwrap();
        assert!(err.starts_with(reason), "{err}");
    }
}

/// Both signals a service manager may stop a program with, while one connection is a WebSocket, one has
/// sent half a request and one nothing. The node is bound by a host name.
#[cfg(unix)]
#[test]
fn a_node_that_is_asked_to_stop_ends_at_once_whatever_is_connected() {
    for signal in ["-TERM", "-INT"] {
        let mut node = Command::new(env!("CARGO_BIN_EXE_mv-node"))
            .args(["--bind", "localhost:0", "--max-relay", "100", "--stats", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut out = BufReader::new(node.stdout.take().unwrap()).lines();
        let first = out.next().unwrap().unwrap();
        let address = first.strip_prefix("mv-node listening on ws://").unwrap().split(' ').next().unwrap();

        let ask = "GET / HTTP/1.1\r\nHost: node\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
                   Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
        let mut connections = [ask, "GET / HTTP/1.1\r\n", ""].map(|text| {
            let mut connection = TcpStream::connect(address).unwrap();
            connection.write_all(text.as_bytes()).unwrap();
            connection
        });
        let mut answer = [0; 12];
        connections[0].read_exact(&mut answer).unwrap();
        assert_eq!(&answer, b"HTTP/1.1 101");

        let asked = Instant::now();
        assert!(Command::new("kill").args([signal, &node.id().to_string()]).status().unwrap().success());
        let status = node.wait().unwrap();
        assert!(asked.elapsed() < Duration::from_secs(2), "{signal} took {:?}", asked.elapsed());
        assert!(status.success(), "{signal}: {status}");
        assert_eq!(out.next().unwrap().unwrap(), "mv-node stopping");
    }
}
