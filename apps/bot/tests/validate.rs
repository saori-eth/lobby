//! `mv-bot validate`: the check a host makes of a block folder, run as the command an agent runs.

mod common;

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use common::Folder;
use mv_bot::folder::{SCENE_FILE, load_dir};
use mv_bot::validate::{Verdict, check};

/// The sample block folder, which the dev world serves.
fn sample() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../dev/blocks/sample")
}

/// Runs `mv-bot validate` with these words after it.
fn validate(words: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_mv-bot")).arg("validate").args(words).output().expect("mv-bot runs")
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8(bytes.to_vec()).expect("the command writes text")
}

const GOOD: &str =
    "export function build(mesh, { size }) {\n  mesh.box(0, size[1] / 2, 0, size[0], size[1], size[2]);\n}\n";

/// A folder of four entities: one good, one that throws, one that reaches out of its box, and a
/// second good one whose module is another file with the same bytes as the first's.
fn mixed(name: &str) -> Folder {
    let folder = Folder::new(name);
    folder.write("good.js", GOOD.as_bytes());
    folder.write("throws.js", b"export function build(mesh, entity) {\n  console.log('params', entity.params);\n  mesh.box(0, 0.5, 0, entity.params.width, 1, 1);\n}\n");
    folder
        .write("wide.js", b"export function build(mesh, { size }) {\n  mesh.box(0, 0.5, 0, size[0] + 0.5, 1, 1);\n}\n");
    folder.write("parts/also-good.js", GOOD.as_bytes());
    let scene = br#"{ "entities": [
        { "id": 4, "module": "parts/also-good.js", "position": [4, 0, 4], "size": [1, 2, 1] },
        { "id": 1, "module": "good.js", "position": [1, 0, 1], "size": [1, 1, 1] },
        { "id": 2, "module": "throws.js", "position": [2, 0, 2], "size": [1, 1, 1] },
        { "id": 3, "module": "wide.js", "position": [3, 0, 3], "size": [1, 1, 1] }
    ] }"#;
    folder.write(SCENE_FILE, scene);
    folder
}

#[test]
fn the_sample_folder_validates_clean() {
    let ran = validate(&[sample().to_str().unwrap()]);
    let out = text(&ran.stdout);
    assert_eq!(ran.status.code(), Some(0), "{out}{}", text(&ran.stderr));
    assert_eq!(text(&ran.stderr), "");
    for id in [1, 10, 11, 12, 13, 20, 30] {
        assert!(
            out.lines().any(|line| line.starts_with(&format!("entity {id} (")) && line.ends_with("): ok")),
            "{out}"
        );
    }
    assert!(out.contains("entity 20 (parts/lamp.js): ok\n  289 vertices, 376 triangles, 2 of 4096 steps\n  reaches 0.4 x 2 x 0.4 m of its 0.6 x 2 x 0.6 m box\n"), "{out}");
    let last = out.lines().last().unwrap();
    assert!(last.starts_with("7 entities: 7 ok, 0 failed while running, 0 built but refused. 5 builds. "), "{last}");

    // The four pillars are two builds, and every entity is its own mesh in the block all the same.
    let report = check(&load_dir(&sample()).scene.expect("the sample loads"));
    assert!(report.is_ok() && report.failures().is_empty());
    assert_eq!((report.entities.len(), report.builds), (7, 5));
}

#[test]
fn one_broken_module_is_reported_by_file_line_and_column_and_the_other_entities_still_are() {
    let folder = mixed("validate-mixed");
    let ran = validate(&[folder.path().to_str().unwrap()]);
    let out = text(&ran.stdout);
    assert_eq!(ran.status.code(), Some(1), "{out}");
    let paragraphs: Vec<&str> = out.split("\n\n").collect();
    assert_eq!(paragraphs.len(), 5, "four entities in the order of their ids, and the summary: {out}");
    assert_eq!(
        paragraphs[0],
        "entity 1 (good.js): ok\n  24 vertices, 12 triangles, 1 of 4096 steps\n  reaches 1 x 1 x 1 m of its 1 x 1 x 1 m box"
    );
    assert_eq!(
        paragraphs[1],
        "entity 2 (throws.js): FAILED while running (threw)\n  throws.js:3:23: TypeError: cannot read property 'width' of null\n  after 1 of 4096 steps\n  log: params null"
    );
    assert!(paragraphs[2].starts_with("entity 3 (wide.js): REFUSED after building (mesh-outside)\n  24 vertices, 12 triangles, 1 of 4096 steps\n  vertex 0, built at "), "{}", paragraphs[2]);
    assert!(paragraphs[2].ends_with("Make \"size\" larger in scene.json, or the thing smaller"), "{}", paragraphs[2]);
    assert!(paragraphs[3].starts_with("entity 4 (parts/also-good.js): ok\n"), "{}", paragraphs[3]);
    assert!(
        paragraphs[4].starts_with("4 entities: 2 ok, 1 failed while running, 1 built but refused. 4 builds. "),
        "{}",
        paragraphs[4]
    );

    let report = check(&load_dir(&folder.path()).scene.expect("the folder loads"));
    assert!(!report.is_ok());
    assert_eq!(report.failures().len(), 2);
    assert!(
        matches!(report.entities[1].verdict, Verdict::Failed(_))
            && matches!(report.entities[2].verdict, Verdict::Refused { .. })
    );
}

#[test]
fn entities_over_the_blocks_budget_are_built_and_refused_and_those_before_them_are_drawn() {
    // Each entity is 65,520 vertices, and a block draws 131,072: the third does not fit.
    let folder = Folder::new("validate-budget");
    folder.write("dense.js", b"export function build(mesh, { size }) {\n  for (let i = 0; i < 2730; i++) mesh.box(0, 0.5, 0, size[0], 1, 1);\n}\n");
    let scene = br#"{ "entities": [
        { "id": 1, "module": "dense.js", "position": [1, 0, 1], "size": [1, 1, 1] },
        { "id": 2, "module": "dense.js", "position": [2, 0, 2], "size": [1, 1, 1] },
        { "id": 3, "module": "dense.js", "position": [3, 0, 3], "size": [1, 1, 1] }
    ] }"#;
    folder.write(SCENE_FILE, scene);
    let report = check(&load_dir(&folder.path()).scene.expect("the folder loads"));
    assert_eq!(report.builds, 1);
    let verdicts: Vec<bool> = report.entities.iter().map(|entity| entity.verdict.is_ok()).collect();
    assert_eq!(verdicts, [true, true, false]);
    assert!(matches!(report.entities[2].verdict, Verdict::OverBudget { .. }));
    assert!(report.entities[2].headline().ends_with("REFUSED after building (block-budget)"));
    assert!(report.summary().contains("The block draws 131040 of 131072 vertices"), "{}", report.summary());
}

#[test]
fn a_folder_that_does_not_load_exits_with_2_and_names_the_file() {
    let folder = Folder::new("validate-unloadable");
    folder.write(
        SCENE_FILE,
        br#"{ "entities": [{ "id": 1, "module": "missing.js", "position": [1, 0, 1], "size": [1, 1, 1] }] }"#,
    );
    let ran = validate(&[folder.path().to_str().unwrap()]);
    assert_eq!(ran.status.code(), Some(2));
    assert_eq!(text(&ran.stdout), "");
    let err = text(&ran.stderr);
    assert!(err.starts_with(&format!("{}: cannot be read", folder.path().join("missing.js").display())), "{err}");

    // So does a call that names no folder, or more than one thing.
    for words in [&[][..], &["a", "b"], &["--nothing"]] {
        let ran = validate(words);
        assert_eq!(ran.status.code(), Some(2), "{words:?}");
        assert!(text(&ran.stderr).starts_with("USAGE:"), "{words:?}");
    }
}

#[test]
fn the_api_flag_prints_the_contract_and_nothing_else() {
    let ran = validate(&["--api"]);
    assert_eq!(ran.status.code(), Some(0));
    assert_eq!(text(&ran.stdout), mv_blueprint::CONTRACT);
    assert!(mv_blueprint::CONTRACT.contains("export function build(mesh, entity)"));
    // The sample folder's README sends its reader here.
    let readme = std::fs::read_to_string(sample().join("README.md")).unwrap();
    assert!(readme.contains("validate --api"));
}
