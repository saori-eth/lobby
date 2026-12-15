//! Prints what the native build of `mv-folder` says of the folders given as arguments and of a
//! fixed set of made-up folders, as one JSON document. `tests/same-as-native.mjs` reads it and
//! asks the WebAssembly build, through this crate's JavaScript surface, the same questions: the
//! manifests, their names and every line of what is wrong must be the same to the byte.
//!
//! ```text
//! cargo run -q -p mv-folder-web --example readings -- dev/blocks/sample dev/blocks/street > readings.json
//! node crates/folder-web/tests/same-as-native.mjs apps/web/src/wasm readings.json
//! ```
//!
//! This asks `mv_folder::load` itself and uses nothing of this crate, so that the two sides of
//! the comparison share only the format. A folder given as an argument is read here with plain
//! reads, and the script reads the same folder again by itself. A made-up folder is written into
//! the document, each file as its bytes in hex, as a length of one repeated byte, or as the word
//! a host says of a file it cannot use.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use mv_folder::{Loaded, MAX_SCENE_FILE_LEN, SCENE_FILE, Unusable, load, unusable_scene_file};
use mv_proto::{
    BlobRef, MAX_BLOB_LEN, MAX_ENTITY_PARAMS_LEN, MAX_MANIFEST_BLOBS, MAX_MANIFEST_BLUEPRINTS, MAX_MANIFEST_ENTITIES,
};
use serde_json::{Value, json};

/// What a made-up folder has at one path.
enum Given {
    /// A file with these bytes.
    Bytes(Vec<u8>),
    /// A file of `len` bytes that are all `byte`: one too long to write out.
    Filled { byte: u8, len: usize },
    /// A file the host cannot use: the word it says of it, and the file's length.
    Unusable { kind: &'static str, len: u64 },
}

/// A made-up folder, and what it is there to show.
struct Case {
    what: &'static str,
    files: BTreeMap<String, Given>,
}

fn case(what: &'static str, files: impl IntoIterator<Item = (&'static str, Given)>) -> Case {
    Case { what, files: files.into_iter().map(|(path, given)| (path.to_owned(), given)).collect() }
}

fn text(text: &str) -> Given {
    Given::Bytes(text.as_bytes().to_vec())
}

fn unusable(kind: &'static str) -> Given {
    Given::Unusable { kind, len: 0 }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A scene file with these entities, each given as the text of its JSON object.
fn scene_file(entities: &[String]) -> Given {
    text(&format!(r#"{{"entities": [{}]}}"#, entities.join(", ")))
}

/// An entity with this id and module that stands in the block, and whatever else is `rest`.
fn entity(id: usize, module: &str, rest: &str) -> String {
    format!(r#"{{"id": {id}, "module": "{module}", "position": [1, 0, 1], "size": [1, 1, 1]{rest}}}"#)
}

/// What the native host says of a file it cannot use, by the word for it. The words and what
/// they stand for are written down in `FolderFiles::unusable`; this is that table a second time.
fn why(path: &str, kind: &str, len: u64) -> Unusable {
    let unreadable = Unusable::Unreadable;
    match kind {
        "link" => Unusable::Link,
        "not-a-file" => Unusable::NotAFile,
        "too-long" if path == SCENE_FILE => Unusable::TooLong { len, limit: MAX_SCENE_FILE_LEN as u64 },
        "too-long" => Unusable::TooLong { len, limit: u64::from(MAX_BLOB_LEN) },
        "not-found" => unreadable(io::ErrorKind::NotFound),
        "is-a-directory" => unreadable(io::ErrorKind::IsADirectory),
        "not-a-directory" => unreadable(io::ErrorKind::NotADirectory),
        "permission-denied" => unreadable(io::ErrorKind::PermissionDenied),
        "unreadable" => unreadable(io::ErrorKind::Other),
        other => panic!("{other} is no word for a file that cannot be used"),
    }
}

/// Reads a made-up folder as the native host reads one on disk: the scene file, and then what it
/// names. A file the folder does not have is not there.
fn load_case(files: &BTreeMap<String, Given>) -> Loaded {
    let read = |path: &str| match files.get(path) {
        Some(Given::Bytes(bytes)) => Ok(bytes.clone()),
        Some(Given::Filled { byte, len }) => Ok(vec![*byte; *len]),
        Some(Given::Unusable { kind, len }) => Err(why(path, kind, *len)),
        None => Err(Unusable::Unreadable(io::ErrorKind::NotFound)),
    };
    match read(SCENE_FILE) {
        Ok(scene_file) => load(&scene_file, &mut |path| read(path)),
        Err(unusable) => unusable_scene_file(unusable),
    }
}

/// Reads a folder on disk with plain reads. The folders this is given hold no link and no pipe,
/// so the native host's own reader, which refuses those, reads the same bytes.
fn load_folder(dir: &Path) -> Loaded {
    let read = |path: &str| std::fs::read(dir.join(path)).map_err(|error| Unusable::Unreadable(error.kind()));
    match read(SCENE_FILE) {
        Ok(scene_file) => load(&scene_file, &mut |path| read(path)),
        Err(unusable) => unusable_scene_file(unusable),
    }
}

/// A reading as the document carries it, under the names of `FolderReading`'s getters.
fn reading(loaded: &Loaded) -> Value {
    let lines = |errors: &Vec<_>| errors.iter().map(ToString::to_string).collect::<Vec<String>>();
    let scene = loaded.scene.as_ref().ok();
    let manifest = scene.map(|scene| scene.manifest.encode().expect("a scene that loaded encodes"));
    let name = manifest.as_ref().map(|bytes| hex(&BlobRef::of(bytes).expect("a manifest is a blob").hash));
    json!({
        "ok": scene.is_some(),
        "files": loaded.files,
        "errors": loaded.scene.as_ref().err().map(lines).unwrap_or_default(),
        "manifest": manifest.as_deref().map(hex),
        "name": name,
        "entities": scene.map_or(0, |scene| scene.manifest.entities.len()),
        "modules": scene.map(|scene| scene.modules.clone()).unwrap_or_default(),
    })
}

fn cases() -> Vec<Case> {
    let blob = MAX_BLOB_LEN as usize;
    let mut cases = Vec::new();

    // Folders that load.
    let in_order = r#"{
  "entities": [
    { "id": 7, "module": "pillar.js", "position": [1, 0, 1], "size": [0.5, 2.5, 0.5] },
    { "id": 300, "module": "parts/lamp.js", "assets": ["parts/glow.txt"], "position": [3, 0.5, 3],
      "rotation": [0, 0.70710677, 0, 0.70710677], "scale": 2, "size": [1, 2, 1],
      "params": { "colour": "amber", "on": true } },
    { "id": 8, "module": "pillar.js", "position": [5, 0, 1], "size": [0.5, 2.5, 0.5] }
  ]
}"#;
    let (pillar, lamp) = ("// a pillar\nexport {};\n", "// a lamp\nexport {};\n");
    cases.push(case(
        "a folder in order",
        [
            (SCENE_FILE, text(in_order)),
            ("pillar.js", text(pillar)),
            ("parts/lamp.js", text(lamp)),
            ("parts/glow.txt", text("amber")),
            ("README.md", text("nothing names this file")),
        ],
    ));
    let other_way = r#"{"entities":[
        {"size":[5e-1,2.50,0.5],"position":[5.0,0,1],"module":"b/column.mjs","id":8},
        {"params":{"on":true,"colour":"\u0061mber"},"size":[1,2,1.0],"scale":2.0,
         "rotation":[0.0,0.70710677,0,0.70710677],"position":[3,0.5,3],"assets":["a/g"],"module":"a/l","id":300},
        {"id":7,"module":"b/column.mjs","position":[1,0,1],"size":[0.5,2.5,0.5],"params":null,"assets":[],
         "rotation":[0,0,0,1],"scale":1}
    ]}"#;
    cases.push(case(
        "the same folder laid out another way, its files under other names",
        [(SCENE_FILE, text(other_way)), ("b/column.mjs", text(pillar)), ("a/l", text(lamp)), ("a/g", text("amber"))],
    ));
    cases.push(case("a scene with nothing in it", [(SCENE_FILE, text(r#"{"entities": []}"#))]));
    // Every way a number is written in params, each of which must be carried the same way.
    let numbers = r#", "params": { "b" : [ 8, 8.0, 8e0, 0.80e1, 1E+2, 0.10, -0, 1e-7, 2.50, -3e2,
        100000000000000000000, 18446744073709551615, 18446744073709551616, -9223372036854775808,
        -9223372036854775809, 5e-324, 1.7976931348623157e308, 0.1e-6, 123456789012345680000 ],
        "a" : { "z" : "\u00e9\n\ud83d\ude00/\/", "B" : false, "" : null } }"#;
    cases.push(case(
        "params with a number written every way",
        [(SCENE_FILE, scene_file(&[entity(1, "a.js", numbers)])), ("a.js", text("a"))],
    ));
    // Numbers of an entity near the middle between two neighbouring `f32`, and written with exponents.
    let rounded: Vec<String> = [
        "1.0000001",
        "1.0000001192092896",
        "1.0000000596046448",
        "1.00000005960464477539062500000000000000001",
        "1.00000005960465",
        "1e0",
        "0.1e1",
        "16777217e-7",
        "3.4028234e1",
    ]
    .iter()
    .zip(1..)
    .map(|(x, id)| {
        format!(
            r#"{{"id": {id}, "module": "a.js", "position": [{x}, 0, 30], "size": [1, 0.333333343267440796, 1e-3],
            "rotation": [0.5, -0.5, 0.5, 0.5000001], "scale": 0.1}}"#
        )
    })
    .collect();
    cases.push(case(
        "numbers of an entity that are rounded twice",
        [(SCENE_FILE, scene_file(&rounded)), ("a.js", text("a"))],
    ));
    cases.push(case(
        "files with the same bytes, assets in two orders, and the scene file as a module",
        [
            (
                SCENE_FILE,
                scene_file(&[
                    entity(4, "a.js", r#", "assets": ["x", "x", "a.js"]"#),
                    entity(3, "a.js", r#", "assets": ["y", "x"]"#),
                    entity(2, "copy-of-a.js", r#", "assets": ["x", "y"]"#),
                    entity(1, "a.js", r#", "assets": ["x", "y"]"#),
                    entity(4294967295, "scene.json", ""),
                ]),
            ),
            ("a.js", text("module")),
            ("copy-of-a.js", text("module")),
            ("x", text("first")),
            ("y", text("second")),
        ],
    ));
    cases.push(case(
        "a file of the longest a blob may be",
        [(SCENE_FILE, scene_file(&[entity(1, "a.js", "")])), ("a.js", Given::Filled { byte: 7, len: blob })],
    ));
    let most: Vec<String> = (0..MAX_MANIFEST_BLOBS / 16)
        .map(|id| {
            let assets: Vec<String> = (0..15).map(|asset| format!("\"e{id}/a{asset}\"")).collect();
            entity(id, &format!("e{id}/m.js"), &format!(r#", "assets": [{}]"#, assets.join(", ")))
        })
        .collect();
    let mut most_files: BTreeMap<String, Given> = (0..MAX_MANIFEST_BLOBS / 16)
        .flat_map(|id| (0..15).map(move |asset| format!("e{id}/a{asset}")).chain([format!("e{id}/m.js")]))
        .map(|path| (path.clone(), text(&path)))
        .collect();
    most_files.insert(SCENE_FILE.to_owned(), scene_file(&most));
    cases.push(Case { what: "as many files as a manifest lists blobs", files: most_files });

    // Files that are missing, empty, too long, or that the host says it cannot use.
    let scene_naming = |assets: &[&str]| {
        let assets: Vec<String> = assets.iter().map(|asset| format!("{asset:?}")).collect();
        scene_file(&[entity(1, "a.js", &format!(r#", "assets": [{}]"#, assets.join(", ")))])
    };
    cases.push(case(
        "a file the scene file names is missing",
        [(SCENE_FILE, scene_naming(&["gone.js", "parts/gone.txt"])), ("a.js", text("a"))],
    ));
    cases.push(case(
        "an empty file",
        [(SCENE_FILE, scene_naming(&["empty.txt"])), ("a.js", text("a")), ("empty.txt", text(""))],
    ));
    cases.push(case(
        "a file too long, handed over whole",
        [
            (SCENE_FILE, scene_naming(&["long.bin"])),
            ("a.js", text("a")),
            ("long.bin", Given::Filled { byte: 7, len: blob + 1 }),
        ],
    ));
    cases.push(case(
        "a file too long, refused by its length without being read",
        [
            (SCENE_FILE, scene_naming(&["long.bin", "huge.bin"])),
            ("a.js", text("a")),
            ("long.bin", Given::Unusable { kind: "too-long", len: u64::from(MAX_BLOB_LEN) + 1 }),
            ("huge.bin", Given::Unusable { kind: "too-long", len: 1 << 40 }),
        ],
    ));
    cases.push(case(
        "a link, a link to a folder on the way, and a module that is a link",
        [
            (SCENE_FILE, scene_file(&[entity(1, "module.js", r#", "assets": ["inside.js", "linked/secret.key"]"#)])),
            ("module.js", unusable("link")),
            ("inside.js", unusable("link")),
            ("linked/secret.key", unusable("link")),
        ],
    ));
    cases.push(case(
        "every other word for a file that cannot be used",
        [
            (SCENE_FILE, scene_naming(&["pipe.js", "gone.js", "parts", "a.js/b.js", "secret.txt", "broken.txt"])),
            ("a.js", text("a")),
            ("pipe.js", unusable("not-a-file")),
            ("gone.js", unusable("not-found")),
            ("parts", unusable("is-a-directory")),
            ("a.js/b.js", unusable("not-a-directory")),
            ("secret.txt", unusable("permission-denied")),
            ("broken.txt", unusable("unreadable")),
        ],
    ));
    cases.push(case(
        "everything wrong with a folder at once",
        [
            (
                SCENE_FILE,
                scene_file(&[
                    entity(1, "gone.js", ""),
                    entity(2, "a.js", r#", "assets": ["empty.txt", "gone.js", "linked.js"]"#),
                    entity(2, "../a.js", r#", "rotation": [0, 0, 0, 2]"#),
                    r#"{"id": 4, "module": "a.js", "postion": [1, 0, 1], "size": [1, 1, 1]}"#.to_owned(),
                    entity(5, "a.js", ""),
                    entity(6, "C:\\\\a.js", r#", "scale": 0, "assets": ["", "/etc/passwd", "parts//a.js"]"#),
                    r#"{"id": 7, "module": "a.js", "position": [1e39, 0, 1], "size": [1, 0, 1]}"#.to_owned(),
                    r#"{"id": 8, "module": "a.js", "position": [0.99, 0, 1], "size": [2, 64, 2]}"#.to_owned(),
                    entity(9, "a.js", &format!(r#", "assets": [{}]"#, vec!["\"a.js\""; 17].join(", "))),
                    entity(10, "a.js", &format!(r#", "params": "{}""#, "p".repeat(MAX_ENTITY_PARAMS_LEN - 1))),
                    "7".to_owned(),
                    r#"{"id": -1, "module": "a.js", "position": [1, 0, 1], "size": [1, 1, 1]}"#.to_owned(),
                ]),
            ),
            ("a.js", text("a")),
            ("empty.txt", text("")),
            ("linked.js", unusable("link")),
        ],
    ));

    // Scene files that are not one, and folders with no scene file to read.
    let not_scenes: [(&'static str, Given); 12] = [
        ("an empty scene file", text("")),
        ("a scene file with a comma too many", text("{\n  \"entities\": [\n    {\"id\": 1,}\n  ]\n}")),
        ("a scene file that is a list", text("[]")),
        ("a scene file with no entities member", text("{}")),
        ("a scene file whose entities are no list", text(r#"{"entities": {}}"#)),
        ("a scene file with a member no scene file has", text(r#"{"entities": [], "entitys": []}"#)),
        ("a scene file with more after its end", text(r#"{"entities": []} and more"#)),
        ("a scene file that begins with a byte order mark", text("\u{feff}{\"entities\": []}")),
        ("a scene file that is not text", Given::Bytes(vec![b'{', b'"', 0xff, 0xfe, b'"', b':', b'1', b'}'])),
        (
            "a scene file nested deeper than any scene",
            text(&format!(r#"{{"entities": [{}{}]}}"#, "[".repeat(100_000), "]".repeat(100_000))),
        ),
        ("a scene file too long, handed over whole", Given::Filled { byte: b' ', len: MAX_SCENE_FILE_LEN + 1 }),
        (
            "a scene file too long, refused by its length without being read",
            Given::Unusable { kind: "too-long", len: MAX_SCENE_FILE_LEN as u64 + 1 },
        ),
    ];
    for (what, scene) in not_scenes {
        cases.push(case(what, [(SCENE_FILE, scene), ("a.js", text("a"))]));
    }
    cases.push(case("a folder with no scene file", [("a.js", text("a"))]));
    for (what, kind) in [
        ("a scene file that is a link", "link"),
        ("a scene file that is a pipe", "not-a-file"),
        ("a scene file that is a folder", "is-a-directory"),
        ("a scene file that may not be read", "permission-denied"),
    ] {
        cases.push(case(what, [(SCENE_FILE, unusable(kind)), ("a.js", text("a"))]));
    }

    // Scenes that are more than a manifest holds.
    let one_more: Vec<String> = (0..=MAX_MANIFEST_ENTITIES).map(|id| entity(id, &format!("m{id}.js"), "")).collect();
    cases.push(case("one entity more than a manifest holds", [(SCENE_FILE, scene_file(&one_more))]));
    let mut names: Vec<String> = most.clone();
    names.push(entity(5001, "one-more.js", ""));
    names.push(entity(5001, "../m.js", r#", "assets": ["x"]"#));
    cases.push(case("one file more than a scene file names", [(SCENE_FILE, scene_file(&names))]));
    let params = format!(r#", "params": "{}""#, "p".repeat(MAX_ENTITY_PARAMS_LEN - 2));
    let heavy: Vec<String> = (0..MAX_MANIFEST_ENTITIES).map(|id| entity(id, "a.js", &params)).collect();
    cases.push(case("a manifest too long to publish", [(SCENE_FILE, scene_file(&heavy)), ("a.js", text("a"))]));
    let blueprints: Vec<String> =
        (0..=MAX_MANIFEST_BLUEPRINTS).map(|id| entity(id, "a.js", &format!(r#", "assets": ["f{id}"]"#))).collect();
    let mut blueprint_files: BTreeMap<String, Given> =
        (0..=MAX_MANIFEST_BLUEPRINTS).map(|id| (format!("f{id}"), text(&id.to_string()))).collect();
    blueprint_files.insert("a.js".to_owned(), text("a"));
    blueprint_files.insert(SCENE_FILE.to_owned(), scene_file(&blueprints));
    cases.push(Case { what: "one blueprint more than a manifest holds", files: blueprint_files });

    cases
}

fn main() {
    let folders: Vec<Value> = std::env::args_os()
        .skip(1)
        .map(|dir| {
            let dir = std::fs::canonicalize(&dir).unwrap_or_else(|error| panic!("{}: {error}", dir.display()));
            json!({ "dir": dir.to_str().expect("a folder's path is text"), "reading": reading(&load_folder(&dir)) })
        })
        .collect();
    let cases: Vec<Value> = cases()
        .iter()
        .map(|case| {
            let files: Vec<Value> = case
                .files
                .iter()
                .map(|(path, given)| match given {
                    Given::Bytes(bytes) => json!({ "path": path, "hex": hex(bytes) }),
                    Given::Filled { byte, len } => json!({ "path": path, "fill": byte, "len": len }),
                    Given::Unusable { kind, len } => json!({ "path": path, "unusable": kind, "len": len }),
                })
                .collect();
            json!({ "what": case.what, "files": files, "reading": reading(&load_case(&case.files)) })
        })
        .collect();
    let limits = [MAX_SCENE_FILE_LEN as u64, u64::from(MAX_BLOB_LEN)];
    println!("{}", json!({ "limits": limits, "folders": folders, "cases": cases }));
}
