//! Builds in the host's engine: the sample folder's modules, modules that attack, and the
//! mistakes an author makes.

use std::path::{Path, PathBuf};
use std::process::Command;

use mv_blueprint::{Built, CONTRACT, Failure, FailureKind, Job, PRELUDE_JS, WRITER_JS, build};
use mv_mesh::{Limits, RawMesh, Refusal, build_key, handed_size, place};
use mv_proto::Entity;

/// The sample bubble folder, which the dev world serves.
fn sample() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../dev/bubbles/sample")
}

/// One build of the sample folder: a module, its params, the entity's size and scale, its assets.
struct Sample {
    file: &'static str,
    params: &'static str,
    size: [f32; 3],
    scale: f32,
    rotation: [f32; 4],
    assets: &'static [&'static str],
}

/// The five distinct builds of the sample folder's scene.
const SAMPLES: [Sample; 5] = [
    Sample { file: "floor.js", params: "", size: [5.0, 0.1, 5.0], scale: 1.0, rotation: NO_TURN, assets: &[] },
    Sample {
        file: "pillar.js",
        params: r#"{"sides":8}"#,
        size: [0.4, 2.5, 0.4],
        scale: 1.0,
        rotation: NO_TURN,
        assets: &[],
    },
    Sample {
        file: "pillar.js",
        params: r#"{"sides":4}"#,
        size: [0.4, 2.5, 0.4],
        scale: 1.0,
        rotation: NO_TURN,
        assets: &[],
    },
    Sample {
        file: "parts/lamp.js",
        params: r#"{"colour":"amber"}"#,
        size: [0.6, 2.0, 0.6],
        scale: 1.0,
        rotation: NO_TURN,
        assets: &["parts/palette.json"],
    },
    Sample {
        file: "parts/sign.js",
        params: r#""sample""#,
        size: [1.2, 1.0, 1.2],
        scale: 0.5,
        rotation: [0.0, 0.382_683_43, 0.0, 0.923_879_5],
        assets: &[],
    },
];

const NO_TURN: [f32; 4] = [0.0, 0.0, 0.0, 1.0];

impl Sample {
    fn source(&self) -> Vec<u8> {
        std::fs::read(sample().join(self.file)).unwrap()
    }

    fn assets(&self) -> Vec<Vec<u8>> {
        self.assets.iter().map(|asset| std::fs::read(sample().join(asset)).unwrap()).collect()
    }

    fn handed(&self) -> [f32; 3] {
        handed_size(self.size, self.scale)
    }

    /// The key of the build, with names made up for the blobs: only its bytes matter here.
    fn seed(&self) -> [u8; 32] {
        build_key(&[1; 32], &[], self.params.as_bytes(), self.handed())
    }

    fn build(&self) -> Result<Built, Failure> {
        let assets = self.assets();
        let assets: Vec<&[u8]> = assets.iter().map(Vec::as_slice).collect();
        let seed = self.seed();
        let job = Job { params: self.params.as_bytes(), size: self.handed(), assets: &assets, seed: &seed };
        build(self.file, &self.source(), &job)
    }

    /// An entity of this size, scale and turn, standing in the middle of a bubble.
    fn entity(&self) -> Entity {
        entity(self.size, self.scale, self.rotation)
    }
}

fn entity(size: [f32; 3], scale: f32, rotation: [f32; 4]) -> Entity {
    Entity { id: 1, blueprint: 0, position: [3.0, 0.0, 3.0], rotation, scale, size, params: Vec::new() }
}

/// Builds `source` as the module `test.js` of an entity with a box of one metre and these params.
fn build_module(source: &str, params: &str) -> Result<Built, Failure> {
    let job = Job { params: params.as_bytes(), size: [1.0; 3], assets: &[], seed: &[7; 32] };
    build("test.js", source.as_bytes(), &job)
}

/// The failure of a module that must fail.
fn failure_of(source: &str) -> Failure {
    build_module(source, "").expect_err("the build ran to its end")
}

/// What `place` says of a built mesh, for an entity with a box of one metre.
fn placed(built: &Built) -> Result<mv_mesh::Placed, Refusal> {
    let raw = RawMesh { vertices: built.vertices, triangles: built.triangles, bytes: &built.bytes };
    place(raw, &entity([1.0; 3], 1.0, NO_TURN), &Limits::host())
}

#[test]
fn every_sample_module_builds_a_mesh_that_the_check_places_in_its_entitys_box() {
    let mut vertices = Vec::new();
    for sample in &SAMPLES {
        let built = sample.build().unwrap_or_else(|failure| panic!("{} failed: {failure}", sample.file));
        let raw = RawMesh { vertices: built.vertices, triangles: built.triangles, bytes: &built.bytes };
        let placed = place(raw, &sample.entity(), &Limits::host())
            .unwrap_or_else(|refusal| panic!("{} was refused: {refusal}", sample.file));
        assert!(placed.vertices() > 0 && placed.triangles() > 0, "{} drew nothing", sample.file);
        assert!(built.steps <= 4, "{} took {} steps", sample.file, built.steps);
        assert_eq!(built.log, "");
        vertices.push(built.vertices);
    }
    // The pillar with 8 sides has more vertices than the one with 4: the params reached the module.
    assert!(vertices[1] > vertices[2], "{vertices:?}");
}

#[test]
fn the_same_input_gives_the_same_bytes_and_the_same_steps_twice() {
    for sample in &SAMPLES {
        assert_eq!(sample.build(), sample.build(), "{}", sample.file);
    }
    // Also for a build that is long enough to be polled many times, and for one that fails.
    let long = "export function build(mesh, entity) { for (let i = 0; i < 2000; i++) mesh.box(entity.random(), 0.5, 0, 0.1, 0.1, 0.1); }";
    let first = build_module(long, "").unwrap();
    assert!(first.steps > 10, "{} steps", first.steps);
    assert_eq!(build_module(long, "").unwrap(), first);
    let endless = "export function build() { for (;;) {} }";
    assert_eq!(failure_of(endless), failure_of(endless));
}

#[test]
fn an_endless_loop_is_stopped_by_the_step_budget_and_names_its_line() {
    let failure = failure_of("export function build(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n  for (;;) {}\n}");
    assert_eq!(failure.kind, FailureKind::Steps);
    assert_eq!(failure.steps, mv_mesh::HOST_BUILD_STEPS);
    // The engine knows the line of the last call the build made, not that of the loop.
    assert_eq!(failure.at.map(|at| at.0), Some(2));
    assert!(failure.message.contains("4096 steps"), "{}", failure.message);
    // So is one at the module's top level, and one that a catch tries to outlive.
    assert_eq!(failure_of("for (;;) {}\nexport function build() {}").kind, FailureKind::Steps);
    let caught = "export function build() { try { for (;;) {} } catch (e) {} for (;;) {} }";
    assert_eq!(failure_of(caught).kind, FailureKind::Steps);
}

#[test]
fn a_build_that_takes_all_the_memory_is_stopped_at_the_engines_limit() {
    let bomb = "export function build() { const keep = []; for (;;) keep.push(new Float64Array(1 << 16).fill(1)); }";
    let failure = failure_of(bomb);
    assert_eq!(failure.kind, FailureKind::Memory, "{}", failure.message);
    assert!(failure.message.contains("64 MiB"), "{}", failure.message);
    // A built-in that the step budget cannot stop runs into the same wall.
    let join = "export function build() { new Array(4e7).fill(1.5).join(','); }";
    assert_eq!(failure_of(join).kind, FailureKind::Memory);
}

#[test]
fn a_function_that_calls_itself_without_end_is_stopped_at_the_engines_stack() {
    let failure = failure_of("export function build() {\n  const f = () => f() + 1;\n  f();\n}");
    assert_eq!(failure.kind, FailureKind::Stack, "{}", failure.message);
    assert_eq!(failure.at.map(|at| at.0), Some(2));
}

#[test]
fn every_import_is_refused_with_the_reason_that_a_module_is_a_single_file() {
    let failure = failure_of("import { helper } from './helper.js';\nexport function build(mesh) { helper(mesh); }");
    assert_eq!(failure.kind, FailureKind::Import);
    assert!(
        failure.message.contains("\"./helper.js\"") && failure.message.contains("single file"),
        "{}",
        failure.message
    );
    // One asked for while the build runs is refused too, whatever the module does about it.
    let later = "export function build(mesh) { import('./helper.js').catch(() => {}); mesh.box(0, 0.5, 0, 1, 1, 1); }";
    assert_eq!(failure_of(later).kind, FailureKind::Import);
}

#[test]
fn a_build_that_returns_a_promise_or_leaves_a_rejection_behind_fails() {
    let failure = failure_of("export async function build(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }");
    assert_eq!(failure.kind, FailureKind::Async);
    assert!(failure.message.contains("remove async"), "{}", failure.message);

    let waits = "await new Promise(() => {});\nexport function build() {}";
    assert_eq!(failure_of(waits).kind, FailureKind::Async);

    let rejects = "export function build(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); Promise.reject(new Error('late')); }";
    let failure = failure_of(rejects);
    assert_eq!(failure.kind, FailureKind::Rejection);
    assert!(failure.message.contains("late"), "{}", failure.message);
    // A rejection that is handled is no failure.
    let handled = "export function build(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); Promise.reject(new Error('late')).catch(() => {}); }";
    assert_eq!(build_module(handled, "").unwrap().vertices, 24);
}

#[test]
fn a_mesh_forged_past_the_writer_leaves_the_engine_and_is_refused_by_the_check_outside() {
    // Writes a good box, then reaches into the writer's own array and spoils it.
    let moved = "export function build(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); mesh._position[0] = 500; }";
    let built = build_module(moved, "").expect("the engine does not judge a mesh");
    assert!(matches!(placed(&built), Err(Refusal::Outside { vertex: 0, .. })), "{:?}", placed(&built));

    let not_a_number = "export function build(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); mesh._position[4] = NaN; }";
    let built = build_module(not_a_number, "").unwrap();
    assert!(matches!(placed(&built), Err(Refusal::NotFinite { vertex: 1, .. })), "{:?}", placed(&built));

    // Replaces the writer's last step with arrays of its own making: a kind that does not exist,
    // an index past the end, counts that do not fit the buffer.
    let forged = |body: &str| format!("export function build(mesh) {{ mesh.finish = () => ({body}); }}");
    let buffer = "(() => { const b = new ArrayBuffer(66); new Int8Array(b, 36, 12).fill(77); return b; })()";
    let built = build_module(&forged(&format!("{{ vertices: 3, triangles: 1, buffer: {buffer} }}")), "").unwrap();
    assert!(matches!(placed(&built), Err(Refusal::Kind { kind: 77, .. })), "{:?}", placed(&built));
    let buffer = "(() => { const b = new ArrayBuffer(66); new Uint16Array(b, 60, 3).set([0, 1, 7]); return b; })()";
    let built = build_module(&forged(&format!("{{ vertices: 3, triangles: 1, buffer: {buffer} }}")), "").unwrap();
    assert!(matches!(placed(&built), Err(Refusal::Index { index: 7, .. })), "{:?}", placed(&built));
    let built = build_module(&forged("{ vertices: 9, triangles: 9, buffer: new ArrayBuffer(8) }"), "").unwrap();
    assert!(matches!(placed(&built), Err(Refusal::Length { .. })), "{:?}", placed(&built));

    // What is not counts and a buffer at all does not leave the engine.
    for body in ["{ vertices: -1, triangles: 0, buffer: new ArrayBuffer(0) }", "{ vertices: 1.5 }", "7", "null"] {
        assert_eq!(failure_of(&forged(body)).kind, FailureKind::Output, "{body}");
    }
    let huge = forged("{ vertices: 0, triangles: 0, buffer: new ArrayBuffer(4 << 20) }");
    assert_eq!(failure_of(&huge).kind, FailureKind::Output);
}

#[test]
fn a_module_without_a_build_export_is_told_what_to_write() {
    let failure = failure_of("export default function (mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }");
    assert_eq!(failure.kind, FailureKind::NoBuild);
    assert!(failure.message.contains("export function build(mesh, entity)"), "{}", failure.message);
    assert!(failure.message.contains("default export"), "{}", failure.message);
    assert_eq!(failure_of("export {};").kind, FailureKind::NoBuild);
    assert_eq!(failure_of("export const build = 7;").kind, FailureKind::NoBuild);
}

#[test]
fn a_module_that_does_not_parse_fails_with_the_line_and_column_of_the_slip() {
    let failure = failure_of("export function build(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1;\n}");
    assert_eq!(failure.kind, FailureKind::Syntax);
    assert_eq!(failure.at, Some((2, 30)), "{}", failure.message);
}

#[test]
fn a_module_too_long_or_not_text_or_with_too_many_asset_bytes_is_refused_before_the_engine_starts() {
    let long = format!("export function build() {{}}\n//{}", "x".repeat(mv_mesh::MAX_MODULE_SOURCE_LEN));
    assert_eq!(failure_of(&long).kind, FailureKind::SourceLength);
    let job = Job { params: b"", size: [1.0; 3], assets: &[], seed: &[7; 32] };
    assert_eq!(build("test.js", &[0xff, 0xfe], &job).unwrap_err().kind, FailureKind::SourceText);
    let asset = vec![0; mv_mesh::MAX_BLUEPRINT_ASSETS_LEN / 2 + 1];
    let job = Job { assets: &[&asset, &asset], ..job };
    assert_eq!(build("test.js", b"export function build() {}", &job).unwrap_err().kind, FailureKind::AssetsLength);
}

#[test]
fn the_mistakes_an_author_makes_fail_with_a_message_that_says_what_to_change() {
    // Each is a module, the entity's params, the kind of failure, the line, and words of the message.
    let mistakes: [(&str, &str, FailureKind, u32, &[&str]); 12] = [
        (
            "export function build(mesh, { params }) {\n  const top = params.height * 2;\n  mesh.rod([0, 0, 0], [0, top, 0], 0.1);\n}",
            r#"{"height":"tall"}"#,
            FailureKind::NotFinite,
            3,
            &["rod(): b must be [x, y, z] with three finite numbers"],
        ),
        (
            "export function build(mesh) {\n  for (let i = 0; i < 40; i++) {\n    mesh.sphere(0, 0.5, 0, 0.4, 0.4, 0.4, 0xffffff, 64, 32);\n  }\n}",
            "",
            FailureKind::Vertices,
            3,
            &["sphere(): this needs 2145 more vertices", "of the 65535 a mesh may have", "fewer or coarser"],
        ),
        (
            "export function build(mesh) {\n  mesh.push(0, 0.5, 0, 1);\n  mesh.box(0, 0, 0, 0.5, 0.5, 0.5);\n}",
            "",
            FailureKind::Unbalanced,
            0,
            &["1 push() without a pop()"],
        ),
        (
            "export function build(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1, { tint: 0xff0000 });\n}",
            "",
            FailureKind::Argument,
            2,
            &["box(): a style has no 'tint' (did you mean colour?)", "it has colour, kind, shade"],
        ),
        (
            "export function build(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1, { colour: 'red' });\n}",
            "",
            FailureKind::Argument,
            2,
            &["a colour is 0xRRGGBB, '#rrggbb' or [r, g, b] from 0 to 1", "\"red\""],
        ),
        (
            "export function build(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1, { kind: 'spirit' });\n}",
            "",
            FailureKind::Argument,
            2,
            &["'spirit' is the look of a person", "'matte' or 'glow'"],
        ),
        (
            "export function build(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1);\n}",
            "",
            FailureKind::NotFinite,
            2,
            &["box(): d is undefined, which is not a number that can be drawn"],
        ),
        (
            "export function build(mesh) {\n  const a = mesh.add(0, 0, 0, 0, 1, 0);\n  mesh.triangle(a, 1, 2);\n}",
            "",
            FailureKind::Index,
            3,
            &["triangle(): there is no vertex 1; 1 are written"],
        ),
        (
            "export function build(mesh) {\n  mesh.box(Math.random(), 0.5, 0, 1, 1, 1);\n}",
            "",
            FailureKind::Threw,
            2,
            &["Math.random() is not there", "Use entity.random()"],
        ),
        (
            "export function build(mesh) {\n  mesh.box(0, 0.5, 0, 1 + (Date.now() % 2), 1, 1);\n}",
            "",
            FailureKind::Threw,
            2,
            &["Date is not there", "entity.random()"],
        ),
        (
            "export function build(mesh, entity) {\n  mesh.box(0, 0.5, 0, entity.params.width, 1, 1);\n}",
            "",
            FailureKind::Threw,
            2,
            &["TypeError", "width"],
        ),
        (
            "export function build(mesh) {\n  const text = new TextDecoder().decode(new Uint8Array(1));\n}",
            "",
            FailureKind::Threw,
            2,
            &["ReferenceError", "TextDecoder is not defined"],
        ),
    ];
    for (source, params, kind, line, words) in mistakes {
        let failure = build_module(source, params).expect_err(source);
        assert_eq!(failure.kind, kind, "{source}\n{}", failure.message);
        assert_eq!(failure.at.map_or(0, |at| at.0), line, "{source}\n{}", failure.message);
        for word in words {
            assert!(failure.message.contains(word), "{source}\n{:?} lacks {word:?}", failure.message);
        }
    }
}

#[test]
fn a_mesh_that_reaches_out_of_its_box_builds_and_is_refused_with_how_far() {
    // A capital wider than the box: the module cannot know, the check outside does.
    let wide = "export function build(mesh, { size }) { mesh.box(0, 0.5, 0, size[0] + 0.2, 1, 1); }";
    let built = build_module(wide, "").unwrap();
    match placed(&built) {
        Err(Refusal::Outside { count: 24, axis: 0, by, .. }) => assert!((by.abs() - 0.1).abs() < 1e-5, "{by}"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn what_a_module_logs_comes_back_with_the_mesh_or_the_failure_and_is_cut_at_the_limit() {
    let logs = "export function build(mesh, entity) { console.log('size', entity.size, { a: 1 }); mesh.box(0, 0.5, 0, 1, 1, 1); }";
    assert_eq!(build_module(logs, "").unwrap().log, "size [1,1,1] {\"a\":1}\n");
    let fails = "console.log('loaded');\nexport function build() { console.warn('before'); throw new Error('stop'); }";
    let failure = failure_of(fails);
    assert_eq!(
        (failure.kind, failure.message.as_str(), failure.log.as_str()),
        (FailureKind::Threw, "stop", "loaded\nbefore\n")
    );
    let floods = "export function build() { for (let i = 0; i < 1e4; i++) console.log('x'.repeat(100)); }";
    let log = build_module(floods, "").unwrap().log;
    assert!(log.len() <= mv_mesh::MAX_BUILD_LOG_LEN + 64, "{}", log.len());
    assert!(log.ends_with("(the log is cut here: a build keeps 64 KiB of it)\n"));
}

#[test]
fn the_entity_is_frozen_and_random_is_seeded_by_the_build_key() {
    let probe = "export function build(mesh, entity) {
        const tries = [() => { entity.size[0] = 9; }, () => { entity.params.list.push(1); }, () => { entity.extra = 1; }, () => { entity.assets.push(1); }];
        const held = tries.map((attempt) => { try { attempt(); return false; } catch (e) { return true; } });
        console.log(held.join(), entity.params.list.length, entity.size[0], entity.random(), entity.random());
    }";
    let job = |seed: &'static [u8; 32]| Job { params: br#"{"list":[1,2]}"#, size: [1.0; 3], assets: &[], seed };
    let first = build("test.js", probe.as_bytes(), &job(&[7; 32])).unwrap().log;
    assert!(first.starts_with("true,true,true,true 2 1 0."), "{first}");
    assert_eq!(build("test.js", probe.as_bytes(), &job(&[7; 32])).unwrap().log, first);
    assert_ne!(build("test.js", probe.as_bytes(), &job(&[8; 32])).unwrap().log, first);
}

#[test]
fn an_asset_is_read_as_bytes_as_text_and_as_json_and_bad_text_says_so() {
    let reads = "export function build(mesh, { assets }) {
        assets[0].bytes[0] = 0;
        console.log(assets[0].bytes.length, assets[0].text(), assets[1].json().a, assets.length);
        assets[2].text();
    }";
    let assets: [&[u8]; 3] = ["\u{feff}gr\u{fc}n \u{1f33f}".as_bytes(), br#"{"a":[1,2]}"#, &[0x66, 0xc3, 0x28]];
    let job = Job { params: b"", size: [1.0; 3], assets: &assets, seed: &[7; 32] };
    let failure = build("test.js", reads.as_bytes(), &job).unwrap_err();
    assert_eq!((failure.kind, failure.message.as_str()), (FailureKind::Threw, "asset 2 is not UTF-8 text"));
    assert_eq!(failure.log, "13 gr\u{fc}n \u{1f33f} [1,2] 3\n");
}

/// The number written as the contract writes it: with a comma between every three digits.
fn grouped(number: u64) -> String {
    let digits = number.to_string();
    let mut out = String::new();
    for (place, digit) in digits.chars().enumerate() {
        if place > 0 && (digits.len() - place).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

#[test]
fn every_limit_the_contract_and_the_scripts_state_is_the_constant_the_check_uses() {
    let limits: [(&str, u64); 15] = [
        ("vertices in one mesh", u64::from(mv_mesh::MAX_MESH_VERTICES)),
        ("triangles in one mesh", u64::from(mv_mesh::MAX_MESH_TRIANGLES)),
        ("vertices drawn in one bubble", u64::from(mv_mesh::MAX_BUBBLE_VERTICES)),
        ("triangles drawn in one bubble", u64::from(mv_mesh::MAX_BUBBLE_TRIANGLES)),
        ("bytes of one module's source", mv_mesh::MAX_MODULE_SOURCE_LEN as u64),
        ("bytes of one blueprint's assets together", mv_mesh::MAX_BLUEPRINT_ASSETS_LEN as u64),
        ("assets of one blueprint", mv_proto::MAX_BLUEPRINT_ASSETS as u64),
        ("bytes of one entity's params as JSON", mv_proto::MAX_ENTITY_PARAMS_LEN as u64),
        ("characters of console.log kept per build", mv_mesh::MAX_BUILD_LOG_LEN as u64),
        ("sides or rings of one rod, sphere, loft", 255),
        ("steps of one build at the host", u64::from(mv_mesh::HOST_BUILD_STEPS)),
        ("bytes of engine memory for one build", mv_mesh::HOST_ENGINE_MEMORY_LEN as u64),
        ("bytes of engine stack for one build", mv_mesh::HOST_ENGINE_STACK_LEN as u64),
        ("milliseconds for one build at a visitor", u64::from(mv_mesh::VISITOR_BUILD_MS)),
        ("milliseconds for one bubble at a visitor", u64::from(mv_mesh::VISITOR_PASS_MS)),
    ];
    let table: Vec<&str> = CONTRACT.lines().filter_map(|line| line.strip_prefix(" *   ")).collect();
    for (label, limit) in limits {
        let row = table.iter().find(|row| row.starts_with(label)).unwrap_or_else(|| panic!("no row {label:?}"));
        assert_eq!(row[label.len()..].trim(), grouped(limit), "{label}");
    }
    let slack = format!("millimetres outside the box, tolerated    {}", mv_mesh::HOST_BOX_SLACK_M * 1000.0);
    assert!(table.contains(&slack.as_str()), "{slack}");

    // The scripts hold their own copies, since they run where no Rust does.
    for (script, line) in [
        (WRITER_JS, format!("const MAX_VERTICES = {};", mv_mesh::MAX_MESH_VERTICES)),
        (WRITER_JS, format!("const MAX_TRIANGLES = {};", mv_mesh::MAX_MESH_TRIANGLES)),
        (WRITER_JS, format!("const VERTEX_BYTES = {};", mv_mesh::VERTEX_BYTES)),
        (WRITER_JS, format!("const TRIANGLE_BYTES = {};", mv_mesh::TRIANGLE_BYTES)),
        (WRITER_JS, "const MAX_SIDES = 255;".to_owned()),
        (WRITER_JS, "const KINDS = ['matte', 'glow'];".to_owned()),
        (PRELUDE_JS, format!("const MAX_LOG = {};", mv_mesh::MAX_BUILD_LOG_LEN)),
    ] {
        assert!(script.contains(&line), "{line}");
    }
    assert_eq!([mv_mesh::KIND_MATTE, mv_mesh::KIND_GLOW], [0, 1], "the writer writes a kind as its place in KINDS");
}

#[test]
fn every_kind_of_failure_the_prelude_throws_and_the_contract_lists_is_one_the_host_knows() {
    let quoted = |text: &str| -> Vec<String> { text.split('\'').skip(1).step_by(2).map(str::to_owned).collect() };
    let line = PRELUDE_JS.lines().find(|line| line.contains("const KINDS_OF_FAILURE = [")).unwrap();
    let thrown = quoted(line);
    assert_eq!(thrown.len(), 11);
    for kind in &thrown {
        assert!(FailureKind::named(kind).is_some(), "{kind}");
    }
    let listed = quoted(CONTRACT.split("export type FailureKind =").nth(1).unwrap());
    let known: Vec<&str> = FailureKind::ALL.iter().map(|kind| kind.name()).collect();
    assert_eq!(listed, known);
}

#[test]
fn the_browsers_engine_builds_the_same_bytes_as_quickjs() {
    let Ok(version) = Command::new("node").arg("--version").output() else {
        eprintln!("skipped: node is not on PATH, so the scripts were run in QuickJS alone");
        return;
    };
    assert!(version.status.success());
    let hex = |bytes: &[u8]| bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    let path = |file: &str| format!("{:?}", sample().join(file).canonicalize().unwrap());
    let jobs: Vec<String> = SAMPLES
        .iter()
        .map(|sample| {
            let assets: Vec<String> = sample.assets.iter().map(|asset| path(asset)).collect();
            format!(
                r#"{{"file":{},"params":"{}","size":{:?},"assets":[{}],"seed":"{}"}}"#,
                path(sample.file),
                hex(sample.params.as_bytes()),
                sample.handed(),
                assets.join(","),
                hex(&sample.seed())
            )
        })
        .collect();
    let js = Path::new(env!("CARGO_MANIFEST_DIR")).join("js");
    let ran = Command::new("node")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/node.mjs"))
        .args([js.join("writer.js"), js.join("prelude.js")])
        .arg(format!("[{}]", jobs.join(",")))
        .output()
        .unwrap();
    assert!(ran.status.success(), "{}", String::from_utf8_lossy(&ran.stderr));
    let printed = String::from_utf8(ran.stdout).unwrap();
    let lines: Vec<&str> = printed.lines().collect();
    assert_eq!(lines.len(), SAMPLES.len(), "{printed}");
    // The two engines take sines and cosines from different libraries, which differ in the last
    // bit of some. So the counts, the paints and the indices are the same to the byte, and a
    // position or a normal may differ by a rounding.
    let mut differing = 0;
    for (sample, line) in SAMPLES.iter().zip(lines) {
        let built = sample.build().unwrap();
        let name = format!("{} with params {:?}", sample.file, sample.params);
        let theirs: Vec<&str> = line.split(' ').collect();
        assert_eq!(theirs[..3], ["ok", &built.vertices.to_string(), &built.triangles.to_string()], "{name}");
        let theirs: Vec<u8> = (0..theirs[3].len() / 2)
            .map(|at| u8::from_str_radix(&theirs[3][2 * at..2 * at + 2], 16).unwrap())
            .collect();
        assert_eq!(theirs.len(), built.bytes.len(), "{name}");
        let vertices = built.vertices as usize;
        let float = |bytes: &[u8], at: usize| f32::from_le_bytes(bytes[at..at + 4].try_into().unwrap());
        for at in (0..12 * vertices).step_by(4) {
            let (ours, theirs) = (float(&built.bytes, at), float(&theirs, at));
            assert!(
                (ours - theirs).abs() <= NODE_POSITION_SLACK_M,
                "{name}: a position is {ours} here and {theirs} in node"
            );
        }
        for at in 12 * vertices..16 * vertices {
            let (ours, theirs) = (built.bytes[at] as i8, theirs[at] as i8);
            assert!(
                (i16::from(ours) - i16::from(theirs)).abs() <= 1,
                "{name}: a normal is {ours} here and {theirs} in node"
            );
        }
        assert!(built.bytes[16 * vertices..] == theirs[16 * vertices..], "{name}: the paints or the indices differ");
        differing += built.bytes.iter().zip(&theirs).filter(|(ours, theirs)| ours != theirs).count();
    }
    eprintln!("node and QuickJS differ in {differing} bytes of the sample folder's five meshes");
}

/// How far a position built in node may lie from the same one built in QuickJS, in metres. It
/// is far below `HOST_BOX_SLACK_M`, which is what keeps the two verdicts the same.
const NODE_POSITION_SLACK_M: f32 = 1e-6;
