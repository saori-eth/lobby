use mv_folder::Scene;

use super::*;

const PILLAR: &[u8] = b"// a pillar\nexport {};\n";
const LAMP: &[u8] = b"// a lamp\nexport {};\n";
const GLOW: &[u8] = b"amber";

/// The folder `mv-folder` tests with: two modules, one of them used twice, and one asset.
const SCENE: &str = r#"{
  "entities": [
    { "id": 7, "module": "pillar.js", "position": [1, 0, 1], "size": [0.5, 2.5, 0.5] },
    { "id": 300, "module": "parts/lamp.js", "assets": ["parts/glow.txt"], "position": [3, 0.5, 3],
      "rotation": [0, 0.70710677, 0, 0.70710677], "scale": 2, "size": [1, 2, 1],
      "params": { "colour": "amber", "on": true } },
    { "id": 8, "module": "pillar.js", "position": [5, 0, 1], "size": [0.5, 2.5, 0.5] }
  ]
}"#;
const FILES: [(&str, &[u8]); 3] = [("pillar.js", PILLAR), ("parts/lamp.js", LAMP), ("parts/glow.txt", GLOW)];

/// A scene file with one entity, whose module is `a.js` and whose assets are these.
fn naming(assets: &[&str]) -> String {
    let assets: Vec<String> = assets.iter().map(|asset| format!("{asset:?}")).collect();
    let assets = assets.join(", ");
    format!(
        r#"{{"entities": [{{"id": 1, "module": "a.js", "assets": [{assets}], "position": [1, 0, 1], "size": [1, 1, 1]}}]}}"#
    )
}

/// The files of a folder with this scene file and `a.js`.
fn folder_naming(assets: &[&str]) -> FolderFiles {
    let mut files = FolderFiles::new();
    files.file(SCENE_FILE, naming(assets).as_bytes());
    files.file("a.js", b"a");
    files
}

/// Says of the file at `path` that it cannot be used. The words here are ones that do not throw,
/// which is all a build that is not WebAssembly can ask: only that one can make the error.
fn unusable(files: &mut FolderFiles, path: &str, kind: &str, len: f64) {
    assert!(files.unusable(path, kind, len).is_ok(), "{path} as {kind} of {len} bytes");
}

#[test]
fn the_two_calls_give_the_manifest_its_name_and_the_modules_the_format_gives_for_the_same_files() {
    let names = folder_names(SCENE.as_bytes());
    assert_eq!(names, ["parts/glow.txt", "parts/lamp.js", "pillar.js"]);
    let mut files = FolderFiles::new();
    files.file(SCENE_FILE, SCENE.as_bytes());
    for name in &names {
        let (_, bytes) = FILES.iter().find(|(path, _)| path == name).expect("a file of the folder");
        files.file(name, bytes);
    }
    let reading = folder_load(&files);

    let read = |path: &str| FILES.iter().find(|(name, _)| *name == path).map(|(_, bytes)| bytes.to_vec());
    let Scene { manifest, modules, .. } =
        load(SCENE.as_bytes(), &mut |path| read(path).ok_or(NOT_THERE)).scene.expect("the folder is in order");
    let encoded = manifest.encode().unwrap();
    assert!(reading.ok());
    assert_eq!(reading.errors(), Vec::<String>::new());
    assert_eq!(reading.files(), names);
    assert_eq!(reading.manifest(), Some(encoded.clone()));
    assert_eq!(reading.name(), Some(hex(&BlobRef::of(&encoded).unwrap().hash)));
    // The name `mv-folder` writes down for this folder in its own tests.
    assert_eq!(reading.name().as_deref(), Some("e73fd9270bf0a646596d78caeb9ad30390688ed071ee6ec063d2482fb05a752c"));
    assert_eq!(reading.entities(), 3);
    assert_eq!(reading.modules(), modules);
    assert_eq!(reading.modules(), ["pillar.js", "pillar.js", "parts/lamp.js"]);

    // The files are left as they were: asked again, they give the same.
    assert_eq!(folder_load(&files).manifest(), Some(encoded));
}

#[test]
fn a_folder_that_does_not_load_gives_its_lines_the_files_it_names_and_no_manifest() {
    // The lamp was not handed over, and its asset is empty.
    let mut files = FolderFiles::new();
    files.file(SCENE_FILE, SCENE.as_bytes());
    files.file("pillar.js", PILLAR);
    files.file("parts/glow.txt", b"");
    let reading = folder_load(&files);
    assert!(!reading.ok());
    assert_eq!(
        reading.errors(),
        [
            "parts/lamp.js: cannot be read: entity not found",
            "parts/glow.txt: is empty, and a blob has at least one byte"
        ]
    );
    assert_eq!(reading.files(), ["parts/glow.txt", "parts/lamp.js", "pillar.js"]);
    assert_eq!((reading.manifest(), reading.name()), (None, None));
    assert_eq!((reading.entities(), reading.modules()), (0, Vec::new()));

    // A scene file that is not one names no file.
    let mut files = FolderFiles::new();
    files.file(SCENE_FILE, b"{}");
    assert_eq!(folder_names(b"{}"), Vec::<String>::new());
    let reading = folder_load(&files);
    assert_eq!(reading.errors(), ["scene.json: not a scene file: missing field `entities` at line 1 column 2"]);
    assert_eq!(reading.files(), Vec::<String>::new());

    // A path that may not be named is not asked for, and the rest of what the file names still is.
    let outside = naming(&["../secret.key", "b.txt"]);
    assert_eq!(folder_names(outside.as_bytes()), Vec::<String>::new());
    let two = r#"{"entities": [
        {"id": 1, "module": "../a.js", "position": [1, 0, 1], "size": [1, 1, 1]},
        {"id": 2, "module": "b.js", "position": [1, 0, 1], "size": [1, 1, 1]}]}"#;
    assert_eq!(folder_names(two.as_bytes()), ["b.js"]);
}

#[test]
fn a_file_said_to_be_unusable_is_reported_in_the_words_the_native_host_prints() {
    let kinds = [
        ("link", "is a symbolic link or lies behind one, and a link is not followed"),
        ("not-a-file", "is not a file: a pipe, a socket or a device is not opened"),
        ("too-long", "is 16777217 bytes long, over the limit of 16777216"),
        ("not-found", "cannot be read: entity not found"),
        ("is-a-directory", "cannot be read: is a directory"),
        ("not-a-directory", "cannot be read: not a directory"),
        ("permission-denied", "cannot be read: permission denied"),
        ("unreadable", "cannot be read: other error"),
    ];
    let assets: Vec<String> = kinds.iter().map(|(kind, _)| format!("files/{kind}")).collect();
    let mut files = folder_naming(&assets.iter().map(String::as_str).collect::<Vec<_>>());
    for (asset, (kind, _)) in assets.iter().zip(kinds) {
        unusable(&mut files, asset, kind, f64::from(MAX_BLOB_LEN) + 1.0);
    }
    let expected: Vec<String> = assets.iter().zip(kinds).map(|(asset, (_, line))| format!("{asset}: {line}")).collect();
    assert_eq!(folder_load(&files).errors(), expected);

    // The same said of the scene file is the one error of the folder, and no file is named. Its limit is
    // its own.
    for (kind, line) in kinds {
        let line = if kind == "too-long" { "is 4194305 bytes long, over the limit of 4194304" } else { line };
        let mut files = folder_naming(&[]);
        unusable(&mut files, SCENE_FILE, kind, MAX_SCENE_FILE_LEN as f64 + 1.0);
        let reading = folder_load(&files);
        assert_eq!(reading.errors(), [format!("scene.json: {line}")]);
        assert_eq!(reading.files(), Vec::<String>::new());
    }
    // A folder of which nothing was handed over has no scene file.
    assert_eq!(folder_load(&FolderFiles::new()).errors(), ["scene.json: cannot be read: entity not found"]);
}

#[test]
fn a_file_handed_over_whole_is_measured_by_the_format() {
    let mut files = folder_naming(&["long.bin"]);
    files.file("long.bin", &vec![7; MAX_BLOB_LEN as usize + 1]);
    assert_eq!(folder_load(&files).errors(), ["long.bin: is 16777217 bytes long, over the limit of 16777216"]);
    files.file("long.bin", &vec![7; MAX_BLOB_LEN as usize]);
    assert!(folder_load(&files).ok());

    let mut files = FolderFiles::new();
    files.file(SCENE_FILE, " ".repeat(MAX_SCENE_FILE_LEN + 1).as_bytes());
    assert_eq!(folder_load(&files).errors(), ["scene.json: is 4194305 bytes long, over the limit of 4194304"]);
}

#[test]
fn a_path_given_twice_keeps_what_was_said_of_it_last() {
    let mut files = folder_naming(&["b.txt"]);
    unusable(&mut files, "b.txt", "link", 0.0);
    files.file("b.txt", b"b");
    assert!(folder_load(&files).ok());
    unusable(&mut files, "b.txt", "not-a-file", 0.0);
    assert_eq!(folder_load(&files).errors(), ["b.txt: is not a file: a pipe, a socket or a device is not opened"]);
}

#[test]
fn a_word_that_is_no_kind_and_a_length_that_is_not_too_long_are_the_callers_fault() {
    let blob = f64::from(MAX_BLOB_LEN);
    let scene = MAX_SCENE_FILE_LEN as f64;
    assert_eq!(unusable_of("a.js", "link", f64::NAN), Ok(Unusable::Link), "a length is read for too-long only");
    for kind in ["", "Link", "symlink", "too long", "empty", "NotFound"] {
        assert!(unusable_of("a.js", kind, 0.0).is_err_and(|why| why.contains("link, not-a-file")), "{kind:?}");
    }

    let too_long = |len, limit| Ok(Unusable::TooLong { len, limit });
    assert_eq!(
        unusable_of("a.js", "too-long", blob + 1.0),
        too_long(u64::from(MAX_BLOB_LEN) + 1, u64::from(MAX_BLOB_LEN))
    );
    assert_eq!(unusable_of("parts/scene.json", "too-long", blob + 1.0).map(|_| ()), Ok(()), "only the one at the top");
    assert_eq!(unusable_of(SCENE_FILE, "too-long", scene + 1.0), too_long(MAX_SCENE_FILE_LEN as u64 + 1, scene as u64));
    assert_eq!(unusable_of("a.js", "too-long", 1e300), too_long(u64::MAX, u64::from(MAX_BLOB_LEN)));
    for len in [blob, scene + 1.0, 0.0, -1.0, blob + 1.5, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(unusable_of("a.js", "too-long", len).is_err_and(|why| why.contains("over the limit")), "{len}");
    }
    assert!(unusable_of(SCENE_FILE, "too-long", scene).is_err());
}

#[test]
fn the_limits_are_the_two_of_the_format() {
    assert_eq!(limits(), [4_194_304.0, 16_777_216.0]);
    assert_eq!(limits(), [MAX_SCENE_FILE_LEN as f64, f64::from(MAX_BLOB_LEN)]);
}
