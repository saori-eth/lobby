//! The command `mv-node` itself, run as a process of its own on 127.0.0.1.

use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};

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
