//! Differential corpus for web/tests/same-as-native.mjs.
use mv_mesh::{place::place, shapes::*};
use std::fmt::Write;

fn main() {
    print!(
        r#"{{"limits":{{"maxMeshVertices":{MAX_VERTICES},"maxMeshTriangles":{MAX_TRIANGLES},"maxMeshLen":{MAX_BYTES},"hostOutsideMs":500,"visitorOutsideMs":4000,"maxShapes":{MAX_SHAPES},"maxProfiles":{MAX_PROFILES}}},"verdicts":["#
    );
    let mut comma = "";
    let mut emit = |vertices, triangles, bytes: &[u8]| {
        let mut data = String::new();
        for b in bytes {
            write!(data, "{b:02x}").unwrap();
        }
        print!(r#"{comma}{{"vertices":{vertices},"triangles":{triangles},"bytes":"{data}","size":[16,16,16],"#);
        comma = ",";
        match place(vertices, triangles, bytes, [16; 3]) {
            Ok(v) => print!(r#""reach":{:?},"placed":"{data}"}}"#, v.reach.map(f32::to_bits)),
            Err(e) => print!(r#""code":"{}","message":"{}"}}"#, e.code(), e),
        }
    };
    let mut cube = vec![0, 1, 240, 190, 20, 0];
    cube.extend([0i16, 256, 0, 512, 512, 512].into_iter().flat_map(i16::to_le_bytes));
    emit(0, 0, &[]);
    emit(23, 12, &cube);
    emit(24, 11, &cube);
    emit(24, 12, &cube[..17]);

    let mut beam = vec![0; 22];
    beam[0] = 1;
    emit(0, 0, &beam);
    emit(0, 0, &cube.repeat(MAX_SHAPES + 1));
    // Deform every field, including header, high coordinate bytes and material.
    for i in 0..cube.len() {
        for b in 0..=255 {
            let mut sample = cube.clone();
            sample[i] = b;
            emit(24, 12, &sample);
        }
    }
    println!("]}}");
}
