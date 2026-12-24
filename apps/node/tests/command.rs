//! The command `mv-node` itself, run as a process of its own on 127.0.0.1.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Starts a node named `id` with a world file holding `text`, ends it as soon as it has said that it
/// listens or has ended by itself, and returns what it wrote to standard output and to standard error.
fn said(case: &str, id: &str, text: &str) -> (String, String) {
    let (path, mut command) = with_world_file(case, id, text);
    let mut node = command.spawn().unwrap();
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
fn a_node_whose_world_file_has_areas_that_break_a_rule_does_not_start() {
    let (mine, open) = ("0a".repeat(32), "0b".repeat(32));
    let areas_of = |nodes: &str, districts: &str| {
        format!(
            r#"{{ "nodes": [{nodes}],
                 "areas": [{{ "name": "harbour", "districts": {districts}, "nodes": ["{mine}"] }}] }}"#
        )
    };
    let both =
        format!(r#"{{ "id": "{mine}", "url": "ws://127.0.0.1:1" }}, {{ "id": "{open}", "url": "ws://127.0.0.1:2" }}"#);
    let areas = |districts: &str| areas_of(&both, districts);
    let (out, err) = said("areas", &mine, &areas("[2, 0, 5, 3]"));
    assert!(out.starts_with("mv-node listening on ws://127.0.0.1:"), "{out}");
    assert_eq!(err, "");

    let (out, err) = said("central", &mine, &areas("[-1, -1, 0, 0]"));
    assert_eq!(out, "");
    assert!(err.starts_with("error: --world-file ") && err.contains("its areas break a rule: harbour: "), "{err}");
    // Every node in an area leaves none for open ground.
    let alone = format!(r#"{{ "id": "{mine}", "url": "ws://127.0.0.1:1" }}"#);
    let (out, err) = said("open", &mine, &areas_of(&alone, "[2, 0, 5, 3]"));
    assert_eq!(out, "");
    assert!(err.contains("its areas break a rule: a world with areas keeps at least one node in no area"), "{err}");
    let (out, err) = said("shape", &mine, &areas("[2, 0, 5]"));
    assert_eq!(out, "");
    assert!(err.contains(r#"area 1: its "districts" are not four whole numbers"#), "{err}");
}

/// The arguments for a node named `id` on a free port that says nothing of its counters, with a world file
/// at a path of its own that holds `text`.
fn with_world_file(case: &str, id: &str, text: &str) -> (std::path::PathBuf, Command) {
    let path = std::env::temp_dir().join(format!("mv-node-world-{}-{case}.json", std::process::id()));
    std::fs::write(&path, text).unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_mv-node"));
    command.args(["--bind", "127.0.0.1:0", "--stats", "0", "--id", id, "--world-file"]).arg(&path);
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    (path, command)
}

#[test]
fn a_node_whose_world_file_names_a_page_follows_the_list_published_there() {
    let (mine, other) = ("0a".repeat(32), "0b".repeat(32));
    let listing = |page: &str, id: &str| {
        format!(r#"{{ "page": "{page}", "nodes": [{{ "id": "{id}", "url": "ws://127.0.0.1:1" }}] }}"#)
    };
    // A web server for one request for the list, and then nothing is at its address any more. Whoever else
    // comes is sent away: a computer may have something that looks at every new port.
    let web = TcpListener::bind("127.0.0.1:0").unwrap();
    let page = format!("http://{}/world/", web.local_addr().unwrap());
    let published = listing("https://elsewhere.example/", &other);
    let served = std::thread::spawn(move || {
        loop {
            let (mut stream, _) = web.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
            let mut asked = String::new();
            let _ = BufReader::new(stream.try_clone().unwrap()).read_line(&mut asked);
            if asked == "GET /world/world.json HTTP/1.1\r\n" {
                let length = published.len();
                return write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n{published}").unwrap();
            }
        }
    });
    let lines_of = |case: &str, count: usize| {
        let (path, mut command) = with_world_file(case, &mine, &listing(&page, &mine));
        let mut node = command.spawn().unwrap();
        let lines: Vec<String> =
            BufReader::new(node.stdout.take().unwrap()).lines().take(count).map(Result::unwrap).collect();
        node.kill().unwrap();
        node.wait().unwrap();
        std::fs::remove_file(path).unwrap();
        lines
    };

    let lines = lines_of("followed", 3);
    assert!(lines[0].starts_with("mv-node listening on ws://127.0.0.1:"), "{lines:?}");
    assert_eq!(lines[1], format!("following the list of nodes at {page}world.json"));
    assert_eq!(
        lines[2],
        format!(
            "took the list of nodes at {page}world.json: 1 in all, and not this one ({mine}), which grants no new claims"
        )
    );
    served.join().unwrap();

    let lines = lines_of("unreachable", 3);
    assert!(lines[2].starts_with("warning: the list of nodes at http://") && lines[2].contains("cannot be read"));
}

#[test]
fn a_page_that_cannot_be_followed_is_told_and_nodes_given_by_hand_do_not_go_with_one_that_can() {
    let (mine, other) = ("0a".repeat(32), "0b".repeat(32));
    let listing =
        |page: &str| format!(r#"{{ "page": "{page}", "nodes": [{{ "id": "{mine}", "url": "ws://127.0.0.1:1" }}] }}"#);
    let (out, err) = said("plain-page", &mine, &listing("http://world.example/"));
    assert!(out.starts_with("mv-node listening on ws://127.0.0.1:"), "{out}");
    assert!(err.starts_with("warning: ") && err.contains("no published list is followed"), "{err}");

    let (path, mut command) = with_world_file("both", &mine, &listing("https://world.example/"));
    let node = command.args(["--world", &other]).output().unwrap();
    std::fs::remove_file(path).unwrap();
    assert_eq!((node.status.code(), node.stdout.len()), (Some(1), 0));
    let err = String::from_utf8(node.stderr).unwrap();
    assert!(err.contains("so --world cannot add to it"), "{err}");
}

#[test]
fn a_bind_name_that_nobody_knows_and_numbers_that_are_too_low_are_refused_in_words() {
    for (args, reason) in [
        (["--bind", "node.invalid:443"], "error: --bind: no address is known for the name in node.invalid:443"),
        (["--max-relay", "99"], "error: --max-relay: at least 100: "),
        (["--list-every", "0"], "error: --list-every: "),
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

#[test]
fn a_bad_address_for_avatar_files_is_refused_at_the_start_with_the_reason() {
    let run = |arguments: &[&str]| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_mv-node"));
        command.args(["--bind", "127.0.0.1:0", "--stats", "0"]).args(arguments);
        let mut node = command.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let (mut out, mut err) = (String::new(), String::new());
        BufReader::new(node.stdout.take().unwrap()).read_line(&mut out).unwrap();
        // One that listens goes on until it is ended, and one that refused has ended by itself.
        let ended = out.is_empty().then(|| node.wait().unwrap().code());
        let _ = node.kill();
        node.stderr.take().unwrap().read_to_string(&mut err).unwrap();
        node.wait().unwrap();
        (out, err, ended.flatten())
    };
    for (address, what) in [
        ("http://cdn.example.com", "does not begin with https://"),
        ("https://me:secret@cdn.example.com", "has a login in it"),
        ("https://cdn.example.com/?key=1", "has a query or a fragment"),
        ("https://cdn_/ example.com", "is not an address"),
    ] {
        let (out, err, code) = run(&["--cdn-url", address]);
        assert_eq!((out.as_str(), code), ("", Some(2)), "{address}");
        let first = err.lines().next().unwrap();
        assert!(first.starts_with("error: --cdn-url: ") && first.contains(what), "{first}");
    }
    let (_, err, code) = run(&["--avatar-traffic", "-5"]);
    assert!(code == Some(2) && err.starts_with("error: --avatar-traffic: "), "{err}");
    let (_, err, code) = run(&["--exterior-traffic", "18446744074"]);
    assert!(code == Some(2) && err.starts_with("error: --exterior-traffic: at most 18446744073"), "{err}");

    let (out, err, _) = run(&["--avatar-traffic", "250", "--cdn-url", "https://cdn.example.com"]);
    assert!(out.starts_with("mv-node listening on ") && err.is_empty(), "{out}{err}");
    // The CDN has the exteriors of blocks too, so it is of no use only without either.
    let without = ["--cdn-url", "https://cdn.example.com", "--avatar-traffic", "0"];
    let (out, err, _) = run(&without);
    assert!(out.starts_with("mv-node listening on ") && err.is_empty(), "{out}{err}");
    let (out, err, _) = run(&[&without[..], &["--exterior-traffic", "0"]].concat());
    assert!(out.starts_with("mv-node listening on ") && err.starts_with("warning: --cdn-url is of no use"), "{err}");
}
