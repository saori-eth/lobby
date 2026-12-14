use std::collections::BTreeMap;
use std::path::PathBuf;

use mv_proto::{BUBBLE_MAX_SIDE_M, MAX_MANIFEST_BLUEPRINTS};

use super::*;
use crate::HostPlan;

/// A folder held in memory: every file but the scene file, by its path.
type Files<'a> = &'a [(&'a str, &'a [u8])];

/// Reads a folder held in memory.
fn load_from(scene_file: &str, files: Files<'_>) -> Loaded {
    let files: BTreeMap<&str, &[u8]> = files.iter().copied().collect();
    load(scene_file.as_bytes(), &mut |path| match files.get(path) {
        Some(bytes) => Ok(bytes.to_vec()),
        None => Err(Unusable::Unreadable(io::ErrorKind::NotFound)),
    })
}

/// The scene of a folder that is in order.
fn scene_of(scene_file: &str, files: Files<'_>) -> Scene {
    match load_from(scene_file, files).scene {
        Ok(scene) => scene,
        Err(errors) => panic!("the folder did not load: {}", lines(&errors).join("\n")),
    }
}

/// The errors of a folder that is not in order.
fn errors_of(scene_file: &str, files: Files<'_>) -> Vec<FolderError> {
    load_from(scene_file, files).scene.expect_err("the folder loaded")
}

/// Each error as the line a host prints.
fn lines(errors: &[FolderError]) -> Vec<String> {
    errors.iter().map(ToString::to_string).collect()
}

/// A scene file with these entities, each given as the text of its JSON object.
fn scene_file(entities: &[&str]) -> String {
    format!(r#"{{"entities": [{}]}}"#, entities.join(", "))
}

/// The one thing wrong with the entity written as `entity`, in a folder that has `a.js`.
fn refusal_of(entity: &str) -> EntityReason {
    let errors = errors_of(&scene_file(&[entity]), &[("a.js", b"a")]);
    match errors.as_slice() {
        [FolderError { file, reason: Reason::Entity { index: 0, reason, .. } }] if file == SCENE_FILE => reason.clone(),
        other => panic!("{entity} gave {other:?}"),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

const PILLAR: &[u8] = b"// a pillar\nexport {};\n";
const LAMP: &[u8] = b"// a lamp\nexport {};\n";
const GLOW: &[u8] = b"amber";

/// A folder with a little of everything: two modules, one of them used twice, one asset, and an
/// entity with every member written out.
const SCENE: &str = r#"{
  "entities": [
    { "id": 7, "module": "pillar.js", "position": [1, 0, 1], "size": [0.5, 2.5, 0.5] },
    { "id": 300, "module": "parts/lamp.js", "assets": ["parts/glow.txt"], "position": [3, 0.5, 3],
      "rotation": [0, 0.70710677, 0, 0.70710677], "scale": 2, "size": [1, 2, 1],
      "params": { "colour": "amber", "on": true } },
    { "id": 8, "module": "pillar.js", "position": [5, 0, 1], "size": [0.5, 2.5, 0.5] }
  ]
}"#;
const FILES: Files<'static> = &[("pillar.js", PILLAR), ("parts/lamp.js", LAMP), ("parts/glow.txt", GLOW)];

#[test]
fn a_folder_gives_the_manifest_its_scene_file_spells_out_and_the_bytes_of_its_files() {
    let loaded = load_from(SCENE, FILES);
    assert_eq!(loaded.files, ["parts/glow.txt", "parts/lamp.js", "pillar.js"]);
    let scene = loaded.scene.expect("the folder is in order");

    // Blobs and blueprints come in the order the entities need them, gone through by id: 7, 8, 300.
    let blob = |bytes: &[u8]| BlobRef::of(bytes).unwrap();
    assert_eq!(scene.manifest.blobs, [blob(PILLAR), blob(LAMP), blob(GLOW)]);
    assert_eq!(scene.blobs, [PILLAR.to_vec(), LAMP.to_vec(), GLOW.to_vec()]);
    assert_eq!(
        scene.manifest.blueprints,
        [Blueprint { render: 0, assets: vec![] }, Blueprint { render: 1, assets: vec![2] }]
    );
    let pillar = |id, x| Entity {
        id,
        blueprint: 0,
        position: [x, 0.0, 1.0],
        rotation: [0.0, 0.0, 0.0, 1.0],
        scale: 1.0,
        size: [0.5, 2.5, 0.5],
        params: Vec::new(),
    };
    let lamp = Entity {
        id: 300,
        blueprint: 1,
        position: [3.0, 0.5, 3.0],
        rotation: [0.0, 0.707_106_77, 0.0, 0.707_106_77],
        scale: 2.0,
        size: [1.0, 2.0, 1.0],
        params: br#"{"colour":"amber","on":true}"#.to_vec(),
    };
    assert_eq!(scene.manifest.entities, [pillar(7, 1.0), pillar(8, 5.0), lamp]);
    assert!(scene.manifest.encode().is_ok());
}

#[test]
fn the_same_folder_gives_the_same_bytes_on_every_machine_which_are_these() {
    let encoded = scene_of(SCENE, FILES).manifest.encode().unwrap();
    assert_eq!(scene_of(SCENE, FILES).manifest.encode().unwrap(), encoded, "two readings differ");

    // The encoding written out by hand, as `Manifest` in `mv-proto` describes it, so that a machine or a
    // change that gives other bytes is noticed. Every `f32` is its four bytes, least significant first.
    let name = |bytes: &[u8]| hex(blake3::hash(bytes).as_bytes());
    let no_turn = "00000000 00000000 00000000 0000803f";
    let quarter_turn = "00000000 f304353f 00000000 f304353f";
    let params = hex(br#"{"colour":"amber","on":true}"#);
    let expected = [
        // Three blobs, each its name and its length: the pillar, the lamp, the lamp's asset.
        "03",
        &name(PILLAR),
        "17",
        &name(LAMP),
        "15",
        &name(GLOW),
        "05",
        // Two blueprints: blob 0 with no assets, blob 1 with the one asset blob 2.
        "02 0000 010102",
        // Three entities, each its id, blueprint, position, rotation, scale, size and params.
        "03",
        "07 00 0000803f 00000000 0000803f",
        no_turn,
        "0000803f 0000003f 00002040 0000003f 00",
        "08 00 0000a040 00000000 0000803f",
        no_turn,
        "0000803f 0000003f 00002040 0000003f 00",
        "ac02 01 00004040 0000003f 00004040",
        quarter_turn,
        "00000040 0000803f 00000040 0000803f 1c",
        &params,
    ];
    assert_eq!(hex(&encoded), expected.concat().replace(' ', ""));
    assert_eq!(
        hex(&BlobRef::of(&encoded).unwrap().hash),
        "e73fd9270bf0a646596d78caeb9ad30390688ed071ee6ec063d2482fb05a752c",
        "the name of the manifest"
    );
}

#[test]
fn the_order_and_layout_of_the_scene_file_and_the_names_of_the_files_change_nothing() {
    let expected = scene_of(SCENE, FILES);

    // The entities the other way round, on one line, with their members in another order, every number
    // written another way, the files under other names, and the params spelt and ordered differently.
    let other_way = r#"{"entities":[
        {"size":[5e-1,2.50,0.5],"position":[5.0,0,1],"module":"b/column.mjs","id":8},
        {"params":{"on":true,"colour":"\u0061mber"},"size":[1,2,1.0],"scale":2.0,
         "rotation":[0.0,0.70710677,0,0.70710677],"position":[3,0.5,3],"assets":["a/g"],"module":"a/l","id":300},
        {"id":7,"module":"b/column.mjs","position":[1,0,1],"size":[0.5,2.5,0.5],"params":null,"assets":[],
         "rotation":[0,0,0,1],"scale":1}
    ]}"#;
    let renamed: Files<'_> = &[("b/column.mjs", PILLAR), ("a/l", LAMP), ("a/g", GLOW)];
    let other = scene_of(other_way, renamed);
    assert_eq!((&other.manifest, &other.blobs), (&expected.manifest, &expected.blobs));
    // The names are the host's own: they say which file each entity's module is, in the order of the ids.
    assert_eq!(expected.modules, ["pillar.js", "pillar.js", "parts/lamp.js"]);
    assert_eq!(other.modules, ["b/column.mjs", "b/column.mjs", "a/l"]);
}

#[test]
fn files_with_the_same_bytes_are_one_blob_and_entities_with_the_same_files_share_a_blueprint() {
    let scene = scene_of(
        &scene_file(&[
            r#"{"id": 1, "module": "a.js", "assets": ["x", "y"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
            // The same module under another name, and the same assets: the same blueprint.
            r#"{"id": 2, "module": "copy-of-a.js", "assets": ["x", "y"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
            // The assets the other way round are another blueprint, for the code counts them in order.
            r#"{"id": 3, "module": "a.js", "assets": ["y", "x"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
            // A file may be an asset twice, and a module may be an asset of itself.
            r#"{"id": 4, "module": "a.js", "assets": ["x", "x", "a.js"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
        ]),
        &[("a.js", b"module"), ("copy-of-a.js", b"module"), ("x", b"first"), ("y", b"second")],
    );
    let blob = |bytes: &[u8]| BlobRef::of(bytes).unwrap();
    assert_eq!(scene.manifest.blobs, [blob(b"module"), blob(b"first"), blob(b"second")]);
    assert_eq!(scene.blobs.len(), 3);
    assert_eq!(
        scene.manifest.blueprints,
        [
            Blueprint { render: 0, assets: vec![1, 2] },
            Blueprint { render: 0, assets: vec![2, 1] },
            Blueprint { render: 0, assets: vec![1, 1, 0] },
        ]
    );
    let blueprints: Vec<u16> = scene.manifest.entities.iter().map(|entity| entity.blueprint).collect();
    assert_eq!(blueprints, [0, 0, 1, 2]);
}

#[test]
fn changing_one_file_changes_the_name_of_its_blob_and_of_nothing_else_the_manifest_lists() {
    let before = scene_of(SCENE, FILES).manifest;
    let edited: Files<'_> =
        &[("pillar.js", PILLAR), ("parts/lamp.js", b"// a brighter lamp"), ("parts/glow.txt", GLOW)];
    let after = scene_of(SCENE, edited).manifest;
    assert_eq!((after.blobs[0], after.blobs[2]), (before.blobs[0], before.blobs[2]));
    assert_ne!(after.blobs[1], before.blobs[1]);
    assert_eq!((&after.blueprints, &after.entities), (&before.blueprints, &before.entities));
}

#[test]
fn params_are_carried_as_json_with_nothing_between_the_tokens_and_members_in_the_order_of_their_names() {
    let params_of = |written: &str| {
        let entity = format!(r#"{{"id": 1, "module": "a.js", "position": [1, 0, 1], "size": [1, 1, 1]{written}}}"#);
        let scene = scene_of(&scene_file(&[&entity]), &[("a.js", b"a")]);
        String::from_utf8(scene.manifest.entities[0].params.clone()).unwrap()
    };
    assert_eq!(params_of(""), "");
    assert_eq!(params_of(r#", "params": null"#), "");
    assert_eq!(params_of(r#", "params": "sample""#), r#""sample""#);
    assert_eq!(params_of(r#", "params": 0"#), "0");
    assert_eq!(params_of(r#", "params": [ ]"#), "[]");
    assert_eq!(params_of(r#", "params": { }"#), "{}");
    assert_eq!(
        params_of(r#", "params": { "b" : [ 1 , 2.50, -3e2, true, null ], "a" : { "z" : "\u00e9\n", "B" : false } }"#),
        "{\"a\":{\"B\":false,\"z\":\"é\\n\"},\"b\":[1,2.5,-300.0,true,null]}"
    );
}

#[test]
fn everything_wrong_with_a_folder_is_reported_at_once_each_with_its_file() {
    let errors = errors_of(
        &scene_file(&[
            r#"{"id": 1, "module": "gone.js", "position": [1, 0, 1], "size": [1, 1, 1]}"#,
            r#"{"id": 2, "module": "a.js", "assets": ["empty.txt", "gone.js"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
            r#"{"id": 2, "module": "../a.js", "position": [1, 0, 1], "size": [1, 1, 1], "rotation": [0, 0, 0, 2]}"#,
            r#"{"id": 4, "module": "a.js", "postion": [1, 0, 1], "size": [1, 1, 1]}"#,
            r#"{"id": 5, "module": "a.js", "position": [1, 0, 1], "size": [1, 1, 1]}"#,
        ]),
        &[("a.js", b"a"), ("empty.txt", b"")],
    );
    assert_eq!(
        lines(&errors),
        [
            "scene.json: entity 2 (id 2) has the id of entity 1",
            "scene.json: entity 2 (id 2) names the file \"../a.js\", which has a part that is empty, . or ..",
            "scene.json: entity 2 (id 2) has a rotation that is not of unit length",
            "scene.json: entity 3 (id 4) is not an entity: unknown field `postion`, expected one of `id`, `module`, \
             `assets`, `position`, `rotation`, `scale`, `size`, `params`",
            "gone.js: cannot be read: entity not found",
            "empty.txt: is empty, and a blob has at least one byte",
        ]
    );
    // What is wrong is also told in a form a program can read.
    assert_eq!(
        errors[0],
        FolderError {
            file: "scene.json".into(),
            reason: Reason::Entity { index: 2, id: Some(2), reason: EntityReason::DuplicateId { first: 1 } }
        }
    );
    let gone = Reason::File(Unusable::Unreadable(io::ErrorKind::NotFound));
    assert_eq!(errors[4], FolderError { file: "gone.js".into(), reason: gone });
    assert_eq!(errors[5], FolderError { file: "empty.txt".into(), reason: Reason::File(Unusable::Empty) });

    // The files a host must watch are all those named by a path that may be named, found or not.
    let loaded =
        load_from(&scene_file(&[r#"{"id": 1, "module": "gone.js", "position": [1, 0, 1], "size": [1, 1, 1]}"#]), &[]);
    assert_eq!(loaded.files, ["gone.js"]);
}

#[test]
fn an_entity_that_breaks_a_rule_is_refused_for_that_rule() {
    let with = |members: &str| format!(r#"{{"id": 1, "module": "a.js", {members}}}"#);
    let placed = |members: &str| with(&format!(r#""position": [1, 0, 1], "size": [1, 1, 1], {members}"#));
    let rule = |entity: &str| match refusal_of(entity) {
        EntityReason::Rule(rule) => rule,
        other => panic!("{entity} gave {other:?}"),
    };

    // Numbers too large for an `f32` are not finite once read.
    assert!(matches!(rule(&with(r#""position": [1e39, 0, 1], "size": [1, 1, 1]"#)), ManifestError::NotFinite { .. }));
    assert!(matches!(rule(&placed(r#""scale": -1e39"#)), ManifestError::NotFinite { .. }));
    assert!(matches!(rule(&placed(r#""rotation": [0, 0, 0, 0]"#)), ManifestError::RotationNotUnit { .. }));
    assert!(matches!(rule(&placed(r#""rotation": [0, 0.7, 0, 0.7]"#)), ManifestError::RotationNotUnit { .. }));
    assert!(matches!(rule(&placed(r#""scale": 0"#)), ManifestError::ScaleNotPositive { .. }));
    assert!(matches!(rule(&placed(r#""scale": -2"#)), ManifestError::ScaleNotPositive { .. }));
    let sized = |size: &str| with(&format!(r#""position": [1, 0, 1], "size": {size}"#));
    assert!(matches!(rule(&sized("[1, 0, 1]")), ManifestError::SizeNotPositive { .. }));
    assert!(matches!(rule(&sized("[-1, 1, 1]")), ManifestError::SizeNotPositive { .. }));

    // The box stands on its position, half its width to either side: at the edge it is still inside.
    let at = |position: &str| with(&format!(r#""position": {position}, "size": [2, 64, 2]"#));
    let largest = f32::from(BUBBLE_MAX_SIDE_M);
    assert_eq!(load_from(&scene_file(&[&at("[1, 0, 1]")]), &[("a.js", b"a")]).scene.map(|_| ()), Ok(()));
    assert_eq!(load_from(&scene_file(&[&at("[59, 0, 59]")]), &[("a.js", b"a")]).scene.map(|_| ()), Ok(()));
    assert_eq!(largest, 60.0);
    for outside in ["[0.99, 0, 1]", "[1, 0, 59.01]", "[1, -0.01, 1]", "[1, 0.01, 1]"] {
        assert!(matches!(rule(&at(outside)), ManifestError::OutsideBubble { .. }), "{outside}");
    }
}

#[test]
fn an_entry_that_is_not_an_entity_is_refused_and_named_by_its_place() {
    let message = |entity: &str| match refusal_of(entity) {
        EntityReason::Shape { message } => message,
        other => panic!("{entity} gave {other:?}"),
    };
    assert_eq!(message(r#"{"module": "a.js", "position": [1, 0, 1], "size": [1, 1, 1]}"#), "missing field `id`");
    assert_eq!(message(r#"{"id": 1, "position": [1, 0, 1], "size": [1, 1, 1]}"#), "missing field `module`");
    assert_eq!(message(r#"{"id": 1, "module": "a.js", "size": [1, 1, 1]}"#), "missing field `position`");
    assert_eq!(message(r#"{"id": 1, "module": "a.js", "position": [1, 0, 1]}"#), "missing field `size`");
    let placed =
        |members: &str| format!(r#"{{{members}, "module": "a.js", "position": [1, 0, 1], "size": [1, 1, 1]}}"#);
    // An id is a whole number that fits 32 bits, and nothing else.
    for id in ["-1", "4294967296", "1.5", "\"one\"", "null"] {
        assert!(message(&placed(&format!(r#""id": {id}"#))).starts_with("invalid "), "{id}");
    }
    assert!(message(&placed(r#""id": 1, "name": "the tall one""#)).starts_with("unknown field `name`"));
    assert!(message(&placed(r#""id": 1, "rotation": [0, 0, 1]"#)).starts_with("invalid length 3"));
    assert!(message(&placed(r#""id": 1, "assets": "x""#)).starts_with("invalid type"));
    assert!(message("7").starts_with("invalid type"));
    assert!(message("[]").starts_with("invalid length 0"));

    // The largest id there is is one an entity may have.
    let scene = scene_of(&scene_file(&[&placed(r#""id": 4294967295"#)]), &[("a.js", b"a")]);
    assert_eq!(scene.manifest.entities[0].id, u32::MAX);

    // An entry that cannot be read does not hide those around it: the one after it is refused for its own fault.
    let errors = errors_of(&scene_file(&["7", &placed(r#""id": 1, "scale": 0"#)]), &[("a.js", b"a")]);
    let places: Vec<_> = errors.iter().map(|error| &error.reason).collect();
    assert!(matches!(places[0], Reason::Entity { index: 0, id: None, reason: EntityReason::Shape { .. } }));
    assert!(matches!(places[1], Reason::Entity { index: 1, id: Some(1), reason: EntityReason::Rule(_) }));
}

#[test]
fn a_path_that_leaves_the_folder_or_is_not_written_with_slashes_is_refused_and_no_such_file_is_read() {
    let mut asked = Vec::new();
    for (path, expected) in [
        ("", PathReason::Empty),
        ("/etc/passwd", PathReason::Absolute),
        ("../other/a.js", PathReason::Part),
        ("parts/../../a.js", PathReason::Part),
        ("./a.js", PathReason::Part),
        ("parts//a.js", PathReason::Part),
        ("parts/", PathReason::Part),
        ("parts\\a.js", PathReason::Separator),
        ("C:/a.js", PathReason::Separator),
    ] {
        for members in [format!(r#""module": {path:?}"#), format!(r#""module": "a.js", "assets": ["a.js", {path:?}]"#)]
        {
            let entity = format!(r#"{{"id": 1, {members}, "position": [1, 0, 1], "size": [1, 1, 1]}}"#);
            let loaded = load(scene_file(&[&entity]).as_bytes(), &mut |file| {
                asked.push(file.to_owned());
                Ok(b"a".to_vec())
            });
            let reason = EntityReason::Path { path: path.to_owned(), reason: expected };
            let error =
                FolderError { file: SCENE_FILE.into(), reason: Reason::Entity { index: 0, id: Some(1), reason } };
            assert_eq!(loaded.scene, Err(vec![error]), "{path:?}");
            assert!(loaded.files.is_empty());
        }
    }
    assert_eq!(asked, Vec::<String>::new(), "a file was read for an entity whose paths are not all in order");

    // Names that only look odd are paths like any other.
    for path in ["a", "..a", "a..", ".hidden/a.js", "parts/a b/ü.js", "scene.json"] {
        let entity = format!(r#"{{"id": 1, "module": {path:?}, "position": [1, 0, 1], "size": [1, 1, 1]}}"#);
        let loaded = load(scene_file(&[&entity]).as_bytes(), &mut |_| Ok(b"a".to_vec()));
        assert_eq!(loaded.files, [path]);
        assert!(loaded.scene.is_ok(), "{path:?}");
    }
}

#[test]
fn each_file_is_read_once_however_many_entities_name_it() {
    let mut asked = Vec::new();
    let entities: Vec<String> = (0..50)
        .map(|id| {
            format!(
                r#"{{"id": {id}, "module": "a.js", "assets": ["x", "x"], "position": [1, 0, 1], "size": [1, 1, 1]}}"#
            )
        })
        .collect();
    let entities: Vec<&str> = entities.iter().map(String::as_str).collect();
    let loaded = load(scene_file(&entities).as_bytes(), &mut |file| {
        asked.push(file.to_owned());
        Ok(file.as_bytes().to_vec())
    });
    assert!(loaded.scene.is_ok());
    assert_eq!(asked, ["a.js", "x"]);
}

#[test]
fn a_scene_file_that_is_not_one_is_refused_with_the_place_of_the_fault() {
    let message = |scene_file: &str| match errors_of(scene_file, &[]).as_slice() {
        [FolderError { file, reason: Reason::NotAScene { message } }] if file == SCENE_FILE => message.clone(),
        other => panic!("{scene_file} gave {other:?}"),
    };
    assert_eq!(message(""), "EOF while parsing a value at line 1 column 0");
    assert_eq!(message("{\n  \"entities\": [\n    {\"id\": 1,}\n  ]\n}"), "trailing comma at line 3 column 14");
    assert_eq!(message("[]"), "invalid length 0, expected struct SceneFile with 1 element at line 1 column 2");
    assert_eq!(message("{}"), "missing field `entities` at line 1 column 2");
    assert_eq!(message(r#"{"entities": {}}"#), "invalid type: map, expected a sequence at line 1 column 13");
    assert_eq!(
        message(r#"{"entities": [], "entitys": []}"#),
        "unknown field `entitys`, expected `entities` at line 1 column 26"
    );
    assert!(message(r#"{"entities": []} and more"#).starts_with("trailing characters"));
    assert!(message("\u{feff}{\"entities\": []}").starts_with("expected value"), "a byte order mark is not JSON");
    assert_eq!(
        lines(&errors_of("{}", &[])),
        ["scene.json: not a scene file: missing field `entities` at line 1 column 2"]
    );

    // A scene with nothing in it is a scene.
    let empty = scene_of(r#"{"entities": []}"#, &[]);
    assert_eq!(empty.manifest, Manifest::default());
    assert_eq!(empty.manifest.encode().unwrap(), [0, 0, 0]);
}

#[test]
fn the_limits_of_a_manifest_and_of_a_blob_are_held_and_named() {
    let entity = |id: usize, rest: &str| {
        format!(r#"{{"id": {id}, "module": "a.js", "position": [1, 0, 1], "size": [1, 1, 1]{rest}}}"#)
    };
    let file_of = |entities: &[String]| scene_file(&entities.iter().map(String::as_str).collect::<Vec<_>>());

    // As many entities as a manifest holds, and one more. Past the limit no file is read at all.
    let most: Vec<String> = (0..MAX_MANIFEST_ENTITIES).map(|id| entity(id, "")).collect();
    assert_eq!(scene_of(&file_of(&most), &[("a.js", b"a")]).manifest.entities.len(), MAX_MANIFEST_ENTITIES);
    let one_more: Vec<String> = (0..=MAX_MANIFEST_ENTITIES).map(|id| entity(id, "")).collect();
    let loaded = load(file_of(&one_more).as_bytes(), &mut |_| panic!("a file was read"));
    let too_many = FolderError { file: SCENE_FILE.into(), reason: Reason::Manifest(ManifestError::TooManyEntities) };
    assert_eq!(loaded.scene, Err(vec![too_many]));

    // As many assets as a blueprint names, and one more.
    let assets = |count: usize| format!(r#", "assets": [{}]"#, vec!["\"a.js\""; count].join(", "));
    assert!(load_from(&file_of(&[entity(1, &assets(MAX_BLUEPRINT_ASSETS))]), &[("a.js", b"a")]).scene.is_ok());
    assert_eq!(
        refusal_of(&entity(1, &assets(MAX_BLUEPRINT_ASSETS + 1))),
        EntityReason::TooManyAssets { count: MAX_BLUEPRINT_ASSETS + 1 }
    );

    // Params are measured as they are carried: a string of 254 letters is 256 bytes with its quotes.
    let params = |letters: usize| format!(r#", "params": "{}""#, "p".repeat(letters));
    let scene = scene_of(&file_of(&[entity(1, &params(254))]), &[("a.js", b"a")]);
    assert_eq!(scene.manifest.entities[0].params.len(), MAX_ENTITY_PARAMS_LEN);
    assert_eq!(refusal_of(&entity(1, &params(255))), EntityReason::ParamsTooLong { len: MAX_ENTITY_PARAMS_LEN + 1 });

    // More blueprints than a manifest holds: each entity with a module of its own.
    let modules: Vec<(String, Vec<u8>)> =
        (0..=MAX_MANIFEST_BLUEPRINTS).map(|index| (format!("m{index}.js"), index.to_string().into_bytes())).collect();
    let files: Vec<(&str, &[u8])> = modules.iter().map(|(name, bytes)| (name.as_str(), bytes.as_slice())).collect();
    let own_module =
        |id: usize| format!(r#"{{"id": {id}, "module": "m{id}.js", "position": [1, 0, 1], "size": [1, 1, 1]}}"#);
    let fits: Vec<String> = (0..MAX_MANIFEST_BLUEPRINTS).map(own_module).collect();
    assert_eq!(scene_of(&file_of(&fits), &files).manifest.blueprints.len(), MAX_MANIFEST_BLUEPRINTS);
    let over: Vec<String> = (0..=MAX_MANIFEST_BLUEPRINTS).map(own_module).collect();
    let too_many = FolderError { file: SCENE_FILE.into(), reason: Reason::Manifest(ManifestError::TooManyBlueprints) };
    assert_eq!(errors_of(&file_of(&over), &files), [too_many]);

    // A file of the longest a blob may be, and one byte more.
    let longest = vec![7u8; MAX_BLOB_LEN as usize];
    assert!(load_from(&file_of(&[entity(1, "")]), &[("a.js", &longest)]).scene.is_ok());
    let longer = vec![7u8; MAX_BLOB_LEN as usize + 1];
    let (len, limit) = (u64::from(MAX_BLOB_LEN) + 1, u64::from(MAX_BLOB_LEN));
    let too_long = FolderError { file: "a.js".into(), reason: Reason::File(Unusable::TooLong { len, limit }) };
    assert_eq!(too_long.to_string(), "a.js: is 16777217 bytes long, over the limit of 16777216");
    assert_eq!(errors_of(&file_of(&[entity(1, "")]), &[("a.js", &longer)]), [too_long]);

    // A scene file longer than one is read is refused before it is looked at.
    let padded = format!("{}{}", r#"{"entities": []}"#, " ".repeat(MAX_SCENE_FILE_LEN));
    let (len, limit) = (padded.len() as u64, MAX_SCENE_FILE_LEN as u64);
    let too_long = FolderError { file: SCENE_FILE.into(), reason: Reason::File(Unusable::TooLong { len, limit }) };
    assert_eq!(errors_of(&padded, &[]), [too_long]);
}

#[test]
fn a_manifest_too_long_to_publish_is_refused_whole() {
    // Every entity carries the most params there are: 2048 of them do not fit the manifest's 128 KiB.
    let params = "p".repeat(MAX_ENTITY_PARAMS_LEN - 2);
    let entities: Vec<String> = (0..MAX_MANIFEST_ENTITIES)
        .map(|id| {
            format!(
                r#"{{"id": {id}, "module": "a.js", "position": [1, 0, 1], "size": [1, 1, 1], "params": "{params}"}}"#
            )
        })
        .collect();
    let entities: Vec<&str> = entities.iter().map(String::as_str).collect();
    let errors = errors_of(&scene_file(&entities), &[("a.js", b"a")]);
    assert!(
        matches!(errors.as_slice(), [FolderError { file, reason: Reason::Manifest(ManifestError::TooLong { .. }) }] if file == SCENE_FILE),
        "{errors:?}"
    );
}

#[test]
fn no_bytes_in_place_of_a_scene_file_make_the_loader_panic() {
    // Every beginning of a good scene file, and the file with each of its bytes changed in turn.
    let good = SCENE.as_bytes();
    let mut read = |_: &str| Ok(b"a".to_vec());
    for cut in 0..good.len() {
        assert!(load(&good[..cut], &mut read).scene.is_err(), "the first {cut} bytes loaded");
    }
    for at in 0..good.len() {
        for change in [0x00, 0x22, 0x5b, 0x7b, 0x80, 0xff] {
            let mut bytes = good.to_vec();
            bytes[at] ^= change;
            let _ = load(&bytes, &mut read);
        }
    }
    // Nesting deeper than any scene: the JSON reader gives up instead of running out of stack.
    let deep = format!(r#"{{"entities": [{}{}]}}"#, "[".repeat(100_000), "]".repeat(100_000));
    assert!(load(deep.as_bytes(), &mut read).scene.is_err());
    let deep = format!(
        r#"{{"entities": [{{"id": 1, "module": "a", "position": [1, 0, 1], "size": [1, 1, 1], "params": {}1{}}}]}}"#,
        "[".repeat(100_000),
        "]".repeat(100_000)
    );
    assert!(load(deep.as_bytes(), &mut read).scene.is_err());
}

/// A folder of its own on disk for one test, removed when the test is over.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("mv-bot-folder-{}-{name}", std::process::id()));
        std::fs::create_dir_all(dir.join("parts")).unwrap();
        Self(dir)
    }

    fn write(&self, file: &str, contents: &[u8]) {
        std::fs::write(self.0.join(file), contents).unwrap();
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_folder_on_disk_loads_as_the_same_files_do_from_memory() {
    let dir = TempDir::new("loads");
    dir.write(SCENE_FILE, SCENE.as_bytes());
    for (file, bytes) in FILES {
        dir.write(file, bytes);
    }
    dir.write("README.md", b"nothing names this file");
    assert_eq!(load_dir(&dir.0), load_from(SCENE, FILES));
}

#[test]
fn a_folder_on_disk_that_is_not_there_or_has_files_that_cannot_be_used_says_which_and_why() {
    let dir = TempDir::new("broken");
    let unreadable =
        |file: &str, kind| FolderError { file: file.into(), reason: Reason::File(Unusable::Unreadable(kind)) };

    // No folder, and a folder with no scene file.
    let missing = load_dir(&dir.0.join("no-such-folder"));
    assert_eq!(missing.scene, Err(vec![unreadable(SCENE_FILE, io::ErrorKind::NotFound)]));
    assert_eq!(load_dir(&dir.0).scene, Err(vec![unreadable(SCENE_FILE, io::ErrorKind::NotFound)]));

    // A module that is a folder, one that is missing, one that is empty, and one too long to be a blob,
    // which is refused by its length without being read.
    dir.write(
        SCENE_FILE,
        scene_file(&[
            r#"{"id": 1, "module": "parts", "assets": ["gone.js"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
            r#"{"id": 2, "module": "empty.js", "assets": ["huge.bin"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
        ])
        .as_bytes(),
    );
    dir.write("empty.js", b"");
    std::fs::File::create(dir.0.join("huge.bin")).unwrap().set_len(1 << 40).unwrap();
    let loaded = load_dir(&dir.0);
    assert_eq!(loaded.files, ["empty.js", "gone.js", "huge.bin", "parts"]);
    assert_eq!(
        loaded.scene,
        Err(vec![
            unreadable("parts", io::ErrorKind::IsADirectory),
            unreadable("gone.js", io::ErrorKind::NotFound),
            FolderError { file: "empty.js".into(), reason: Reason::File(Unusable::Empty) },
            FolderError {
                file: "huge.bin".into(),
                reason: Reason::File(Unusable::TooLong { len: 1 << 40, limit: u64::from(MAX_BLOB_LEN) })
            },
        ])
    );

    // A scene file too long to be one is refused by its length too.
    std::fs::File::create(dir.0.join(SCENE_FILE)).unwrap().set_len(MAX_SCENE_FILE_LEN as u64 + 1).unwrap();
    let (len, limit) = (MAX_SCENE_FILE_LEN as u64 + 1, MAX_SCENE_FILE_LEN as u64);
    let too_long = FolderError { file: SCENE_FILE.into(), reason: Reason::File(Unusable::TooLong { len, limit }) };
    assert_eq!(load_dir(&dir.0).scene, Err(vec![too_long]));
}

#[test]
fn the_sample_folder_loads_and_fits_the_smallest_bubble_a_hosting_bot_claims() {
    let sample = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dev/bubbles/sample");
    let loaded = load_dir(&sample);
    let scene = match loaded.scene {
        Ok(scene) => scene,
        Err(errors) => panic!("the sample folder did not load:\n{}", lines(&errors).join("\n")),
    };
    assert!(scene.manifest.entities.len() >= 5, "a handful of entities");
    assert!(scene.manifest.blueprints.iter().any(|blueprint| !blueprint.assets.is_empty()), "one with an asset");
    assert!(loaded.files.iter().all(|file| !file.ends_with(".md")), "the README is not content");

    // The dev world's hosts claim boxes of any size the default plan allows, so the sample stays
    // inside the smallest of them.
    let plan = HostPlan::default();
    let smallest = [f32::from(plan.side[0]), f32::from(plan.height[0]), f32::from(plan.side[0])];
    for entity in &scene.manifest.entities {
        let [min, max] = entity.bounds();
        assert!(
            (0..3).all(|axis| min[axis] >= 0.0 && max[axis] <= smallest[axis]),
            "entity {} reaches out of a bubble of {smallest:?}: {min:?} to {max:?}",
            entity.id
        );
    }

    // Every module is one written against the contract, and none is a placeholder any more. That
    // each builds is for `tests/validate.rs` to say.
    for blueprint in &scene.manifest.blueprints {
        let module = String::from_utf8_lossy(&scene.blobs[usize::from(blueprint.render)]);
        assert!(module.contains("export function build(mesh, entity)"), "a module exports no build:\n{module}");
        assert!(!module.contains("PLACEHOLDER"), "a module still says it is a placeholder:\n{module}");
    }
}

#[cfg(unix)]
#[test]
fn a_symbolic_link_is_not_followed_so_no_file_outside_the_folder_is_served() {
    let outside = TempDir::new("links-outside");
    outside.write("secret.key", b"-----BEGIN PRIVATE KEY-----");
    let dir = TempDir::new("links");
    dir.write("a.js", b"a");
    dir.write("parts/b.js", b"b");
    let link = |to: PathBuf, name: &str| std::os::unix::fs::symlink(to, dir.0.join(name)).unwrap();
    // A link to a file outside, a link to a folder outside, and links that stay inside the folder.
    link(outside.0.join("secret.key"), "module.js");
    link(outside.0.clone(), "linked");
    link(PathBuf::from("a.js"), "inside.js");
    link(PathBuf::from("parts"), "also-parts");
    link(PathBuf::from("gone.js"), "dangling.js");
    let entity = |id: u32, module: &str| {
        format!(r#"{{"id": {id}, "module": "a.js", "assets": ["{module}"], "position": [1, 0, 1], "size": [1, 1, 1]}}"#)
    };
    let behind_links = ["module.js", "linked/secret.key", "inside.js", "also-parts/b.js", "dangling.js", "linked"];
    let entities: Vec<String> = behind_links.iter().zip(1..).map(|(file, id)| entity(id, file)).collect();
    dir.write(SCENE_FILE, scene_file(&entities.iter().map(String::as_str).collect::<Vec<_>>()).as_bytes());

    let loaded = load_dir(&dir.0);
    let is_link = |file: &str| FolderError { file: file.into(), reason: Reason::File(Unusable::Link) };
    assert_eq!(loaded.scene, Err(behind_links.iter().map(|file| is_link(file)).collect::<Vec<_>>()));
    assert_eq!(
        is_link("module.js").to_string(),
        "module.js: is a symbolic link or lies behind one, and a link is not followed"
    );

    // The same files reached without a link are served.
    let direct = [entity(1, "parts/b.js")];
    dir.write(SCENE_FILE, scene_file(&[&direct[0]]).as_bytes());
    assert_eq!(load_dir(&dir.0).scene.map(|scene| scene.blobs), Ok(vec![b"a".to_vec(), b"b".to_vec()]));

    // A scene file that is a link is not read either: what the JSON reader says of it would be shown.
    std::fs::remove_file(dir.0.join(SCENE_FILE)).unwrap();
    link(outside.0.join("secret.key"), SCENE_FILE);
    assert_eq!(load_dir(&dir.0).scene, Err(vec![is_link(SCENE_FILE)]));

    // The folder itself is the host's choice and may be reached through a link.
    let through = TempDir::new("links-through");
    dir.write("parts/scene.json", scene_file(&[&entity(1, "b.js").replace("a.js", "b.js")]).as_bytes());
    std::os::unix::fs::symlink(dir.0.join("parts"), through.0.join("folder")).unwrap();
    assert_eq!(load_dir(&through.0.join("folder")).scene.map(|scene| scene.blobs), Ok(vec![b"b".to_vec()]));
}

#[cfg(unix)]
#[test]
fn a_pipe_or_a_socket_is_refused_without_being_opened() {
    let dir = TempDir::new("special");
    let made = std::process::Command::new("mkfifo").arg(dir.0.join("pipe.js")).status().expect("mkfifo runs");
    assert!(made.success());
    let _socket = std::os::unix::net::UnixListener::bind(dir.0.join("socket.js")).unwrap();
    dir.write("a.js", b"a");
    let entity = r#"{"id": 1, "module": "pipe.js", "assets": ["socket.js", "a.js/b.js"],
        "position": [1, 0, 1], "size": [1, 1, 1]}"#;
    dir.write(SCENE_FILE, scene_file(&[entity]).as_bytes());

    // Opening a pipe nobody writes to never returns, so the folder is read on a thread of its own.
    let (done, read) = std::sync::mpsc::channel();
    let folder = dir.0.clone();
    // Nobody may be left to hear of it: the test has then failed by the wait already.
    let reading = std::thread::spawn(move || done.send(load_dir(&folder)).is_ok());
    let loaded = read.recv_timeout(std::time::Duration::from_secs(5));
    if loaded.is_err() {
        // Lets the thread go: a writer opens the pipe and closes it again.
        drop(std::fs::OpenOptions::new().write(true).open(dir.0.join("pipe.js")));
    }
    reading.join().unwrap();
    let loaded = loaded.expect("reading the folder waited for the pipe");

    let not_a_file = |file: &str| FolderError { file: file.into(), reason: Reason::File(Unusable::NotAFile) };
    let under_a_file = Reason::File(Unusable::Unreadable(io::ErrorKind::NotADirectory));
    assert_eq!(
        loaded.scene,
        Err(vec![
            not_a_file("pipe.js"),
            not_a_file("socket.js"),
            FolderError { file: "a.js/b.js".into(), reason: under_a_file }
        ])
    );
    assert_eq!(not_a_file("pipe.js").to_string(), "pipe.js: is not a file: a pipe, a socket or a device is not opened");
}

#[test]
fn a_scene_file_names_as_many_files_as_a_manifest_lists_blobs_and_one_more_is_refused_before_any_is_read() {
    // 128 entities with a module and 15 assets each, all of them files of their own, are 2048 files.
    let entity = |id: usize, assets: usize| {
        let assets: Vec<String> = (0..assets).map(|asset| format!("\"e{id}/a{asset}\"")).collect();
        let assets = assets.join(", ");
        format!(
            r#"{{"id": {id}, "module": "e{id}/m.js", "assets": [{assets}], "position": [1, 0, 1], "size": [1, 1, 1]}}"#
        )
    };
    let file_of = |entities: &[String]| scene_file(&entities.iter().map(String::as_str).collect::<Vec<_>>());
    let mut entities: Vec<String> = (0..MAX_MANIFEST_BLOBS / 16).map(|id| entity(id, 15)).collect();

    // Each file holds its own name, so they are as many blobs.
    let mut asked = 0;
    let loaded = load(file_of(&entities).as_bytes(), &mut |file| {
        asked += 1;
        Ok(file.as_bytes().to_vec())
    });
    assert_eq!(loaded.scene.expect("the most files there may be").manifest.blobs.len(), MAX_MANIFEST_BLOBS);
    assert_eq!(asked, MAX_MANIFEST_BLOBS);

    // A file named again is not one more.
    entities.push(r#"{"id": 5000, "module": "e0/m.js", "position": [1, 0, 1], "size": [1, 1, 1]}"#.to_owned());
    assert!(load(file_of(&entities).as_bytes(), &mut |file| Ok(file.as_bytes().to_vec())).scene.is_ok());

    // One file more is refused although its bytes are those of another, which would make it the same blob:
    // that is known only once it is read, and nothing is.
    entities.push(entity(5001, 0));
    let loaded = load(file_of(&entities).as_bytes(), &mut |_| panic!("a file was read"));
    let too_many =
        FolderError { file: SCENE_FILE.into(), reason: Reason::TooManyFiles { count: MAX_MANIFEST_BLOBS + 1 } };
    assert_eq!(too_many.to_string(), "scene.json: names 2049 files, and a scene file names at most 2048");
    assert_eq!(loaded.scene, Err(vec![too_many.clone()]));
    assert!(loaded.files.is_empty());

    // What else is wrong with the scene file is still told. The files of an entity that is refused for
    // its paths are not counted, since they are not read.
    entities.push(entity(5001, 0));
    entities
        .push(r#"{"id": 5002, "module": "../m.js", "assets": ["x"], "position": [1, 0, 1], "size": [1, 1, 1]}"#.into());
    let errors = load(file_of(&entities).as_bytes(), &mut |_| panic!("a file was read")).scene.unwrap_err();
    assert_eq!(errors.len(), 3, "{errors:?}");
    assert!(matches!(errors[0].reason, Reason::Entity { reason: EntityReason::DuplicateId { .. }, .. }));
    assert!(matches!(errors[1].reason, Reason::Entity { reason: EntityReason::Path { .. }, .. }));
    assert_eq!(errors[2], too_many);
}

#[test]
fn a_number_in_params_keeps_whether_it_was_written_whole() {
    let params_of = |written: &str| {
        let entity =
            format!(r#"{{"id": 1, "module": "a.js", "position": [1, 0, 1], "size": [1, 1, 1], "params": {written}}}"#);
        let scene = scene_of(&scene_file(&[&entity]), &[("a.js", b"a")]);
        String::from_utf8(scene.manifest.entities[0].params.clone()).unwrap()
    };
    // A whole number with no fraction and no exponent that fits 64 bits stays as written.
    for whole in ["8", "0", "-8", "18446744073709551615", "-9223372036854775808"] {
        assert_eq!(params_of(whole), whole);
    }
    // Every other number becomes the shortest decimal that reads back the same, with a fraction or an
    // exponent. So one number written three ways is two different params.
    for (written, carried) in [
        ("8.0", "8.0"),
        ("8e0", "8.0"),
        ("0.80e1", "8.0"),
        ("1E+2", "100.0"),
        ("0.10", "0.1"),
        ("-0", "-0.0"),
        ("1e-7", "1e-7"),
        ("100000000000000000000", "1e+20"),
        ("18446744073709551616", "1.8446744073709552e+19"),
        ("-9223372036854775809", "-9.223372036854776e+18"),
    ] {
        assert_eq!(params_of(written), carried, "{written}");
    }
    assert_ne!(params_of("8"), params_of("8.0"));
}

#[test]
fn a_number_of_an_entity_is_read_as_an_f64_and_then_rounded_which_is_not_always_the_nearest_f32() {
    let x_of = |written: &str| {
        let entity = format!(r#"{{"id": 1, "module": "a.js", "position": [{written}, 0, 1], "size": [1, 1, 1]}}"#);
        scene_of(&scene_file(&[&entity]), &[("a.js", b"a")]).manifest.entities[0].position[0]
    };
    let (one, next) = (1.0f32, f32::from_bits(1.0f32.to_bits() + 1));
    assert_eq!(x_of("1"), one);
    assert_eq!(x_of("1.0000001"), next);
    assert_eq!(x_of("1.0000001192092896"), next);
    // The middle between the two is 1.000000059604644775390625. These lie just above it, so `next` is the
    // nearer `f32`; but the nearest `f64` is the middle itself, and that is rounded to the even one.
    for above_the_middle in ["1.0000000596046448", "1.00000005960464477539062500000000000000001"] {
        assert_eq!(above_the_middle.parse::<f32>().unwrap(), next, "{above_the_middle}");
        assert_eq!(x_of(above_the_middle), one, "{above_the_middle}");
    }
    // Far enough above it that the `f64` is too, it is the nearer one.
    assert_eq!(x_of("1.00000005960465"), next);
}
