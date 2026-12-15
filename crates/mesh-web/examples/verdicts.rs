//! Prints what the native build of `mv-mesh` says of a fixed set of cases, as one JSON document.
//! `tests/same-as-native.mjs` reads it and asks the WebAssembly build, through this crate's
//! JavaScript surface, the same questions: the answers must be the same to the byte.
//!
//! ```text
//! cargo run -q -p mv-mesh-web --example verdicts > verdicts.json
//! node crates/mesh-web/tests/same-as-native.mjs engine/wasm verdicts.json
//! ```
//!
//! The cases are, first, one by name for a mesh inside its box and for each rule a mesh can
//! break, and then a few thousand small meshes at the edges of their boxes with damage of every
//! kind. A named case that does not get the verdict its name says ends this program with a
//! panic, so the document never holds a case that is not what it says.
//!
//! Every float crosses as its bits, so that printing and reading a number cannot change it.

use mv_mesh::{Limits, RawMesh, place};

/// How many small meshes with random damage are among the cases.
const DAMAGED_CASES: usize = 3_000;

/// Numbers that look random and are the same in every run (xorshift).
struct Dice(u64);

impl Dice {
    fn roll(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, end: u64) -> u64 {
        self.roll() % end
    }

    /// A number from -1 up to 1.
    fn unit(&mut self) -> f32 {
        (self.below(2_000_001) as f32 - 1_000_000.0) / 1_000_000.0
    }
}

/// One mesh, the box it is placed in and whose limits it is checked with.
struct Case {
    /// What the case is and the verdict it must get: `ok` or a refusal's code. Empty for the
    /// damaged cases, which get whatever they get.
    name: &'static str,
    expect: &'static str,
    vertices: u32,
    triangles: u32,
    bytes: Vec<u8>,
    size: [u16; 3],
    host: bool,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn list(items: impl IntoIterator<Item = impl ToString>) -> String {
    format!("[{}]", items.into_iter().map(|item| item.to_string()).collect::<Vec<_>>().join(","))
}

fn text(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// A mesh of vertices scattered in a box of this size around the middle of the floor, as far
/// out as `reach` of the way to each face, with normals in every direction, and triangles
/// between them.
fn scatter(dice: &mut Dice, vertices: usize, triangles: usize, size: [u16; 3], reach: f32) -> Vec<u8> {
    let [x, y, z] = size.map(f32::from);
    let mut bytes = Vec::new();
    for _ in 0..vertices {
        for value in
            [dice.unit() * reach * x / 2.0, (dice.unit() * reach + 1.0) * y / 2.0, dice.unit() * reach * z / 2.0]
        {
            bytes.extend(value.to_le_bytes());
        }
    }
    for _ in 0..vertices {
        bytes.extend([dice.roll() as u8, dice.roll() as u8, dice.roll() as u8, dice.below(2) as u8]);
    }
    bytes.extend((0..4 * vertices).map(|_| dice.roll() as u8));
    for _ in 0..3 * triangles {
        bytes.extend((dice.below(vertices as u64) as u16).to_le_bytes());
    }
    bytes
}

/// A mesh of one triangle with these corners, matte, facing up.
fn triangle(corners: [[f32; 3]; 3]) -> Vec<u8> {
    let mut bytes: Vec<u8> = corners.iter().flatten().flat_map(|value| value.to_le_bytes()).collect();
    bytes.extend([0, 127, 0, 0].repeat(3));
    bytes.extend([200, 150, 100, 128].repeat(3));
    bytes.extend([0u16, 1, 2].iter().flat_map(|index| index.to_le_bytes()));
    bytes
}

fn cases(dice: &mut Dice) -> Vec<Case> {
    let home = [4, 3, 4];
    let inside = [[-1.0, 0.0, -1.0], [1.0, 0.0, -1.0], [0.0, 2.0, 1.0]];
    let named = |name, expect, vertices, triangles, bytes, size, host| Case {
        name,
        expect,
        vertices,
        triangles,
        bytes,
        size,
        host,
    };
    let mut cases = vec![
        named("one triangle inside a box of 4 by 3 by 4 m", "ok", 3, 1, triangle(inside), home, false),
        named("the same at the host", "ok", 3, 1, triangle(inside), home, true),
        named("a mesh of nothing", "ok", 0, 0, Vec::new(), home, false),
        // A mesh at both caps in the largest home there is: every vertex goes through the whole
        // of the arithmetic, with a middle that is half a metre off the grid.
        named(
            "a mesh at both caps inside a box of 19 by 22 by 24 m",
            "ok",
            65_535,
            131_070,
            scatter(dice, 65_535, 131_070, [19, 22, 24], 0.999),
            [19, 22, 24],
            true,
        ),
        named("more vertices than a mesh has", "mesh-vertices", 65_536, 1, Vec::new(), home, false),
        named("more triangles than a mesh has", "mesh-triangles", 3, 131_071, triangle(inside), home, false),
        named("a buffer one byte short", "mesh-length", 3, 1, triangle(inside)[..65].to_vec(), home, false),
        named(
            "a vertex that is nowhere",
            "mesh-not-finite",
            3,
            1,
            triangle([inside[0], [f32::NAN, 0.0, 0.0], inside[2]]),
            home,
            false,
        ),
        named(
            "a surface that is the look of a person",
            "mesh-kind",
            3,
            1,
            {
                let mut bytes = triangle(inside);
                bytes[12 * 3 + 4 + 3] = 2;
                bytes
            },
            home,
            false,
        ),
        named(
            "a triangle that names a fourth vertex",
            "mesh-index",
            3,
            1,
            {
                let mut bytes = triangle(inside);
                bytes[20 * 3 + 4] = 3;
                bytes
            },
            home,
            false,
        ),
        named(
            "a corner one centimetre outside the box",
            "mesh-outside",
            3,
            1,
            triangle([inside[0], [2.01, 0.0, -1.0], inside[2]]),
            home,
            false,
        ),
        named(
            "a mesh that sticks out of its box on every side",
            "mesh-outside",
            500,
            300,
            scatter(dice, 500, 300, home, 1.3),
            home,
            false,
        ),
        // 0.8 mm out is within a visitor's slack and beyond a host's.
        named(
            "a corner 0.8 mm outside, at a visitor",
            "ok",
            3,
            1,
            triangle([inside[0], [2.0008, 0.0, -1.0], inside[2]]),
            home,
            false,
        ),
        named(
            "a corner 0.8 mm outside, at the host",
            "mesh-outside",
            3,
            1,
            triangle([inside[0], [2.0008, 0.0, -1.0], inside[2]]),
            home,
            true,
        ),
    ];
    // Small meshes at the edge of their boxes, with damage of every kind.
    for round in 0..DAMAGED_CASES {
        let size = [1 + dice.below(60) as u16, 1 + dice.below(64) as u16, 1 + dice.below(60) as u16];
        let (count, faces) = (1 + dice.below(20) as usize, dice.below(20) as usize);
        let mut bytes = scatter(dice, count, faces, size, 0.9);
        // A third of them have a vertex moved to within two millimetres of a face of the box, on
        // either side of it: within both slacks, between them, and beyond both.
        if dice.below(3) == 0 {
            let (vertex, axis) = (dice.below(count as u64) as usize, dice.below(3) as usize);
            let face = match (axis, dice.below(2) == 0) {
                (1, true) => 0.0,
                (1, false) => f32::from(size[1]),
                (_, low) => f32::from(size[axis]) / 2.0 * if low { -1.0 } else { 1.0 },
            };
            let at = 12 * vertex + 4 * axis;
            bytes[at..at + 4].copy_from_slice(&(face + dice.unit() * 0.002).to_le_bytes());
        }
        let (mut vertices, mut triangles) = (count as u32, faces as u32);
        match dice.below(16) {
            0 => bytes.truncate(dice.below(bytes.len() as u64) as usize),
            1 => bytes.push(0),
            2 => vertices = dice.roll() as u32,
            3 => triangles = dice.roll() as u32,
            4 => bytes.iter_mut().for_each(|byte| *byte = dice.roll() as u8),
            5..8 => {
                let at = dice.below(bytes.len() as u64) as usize;
                bytes[at] ^= 1 << dice.below(8);
            }
            _ => {}
        }
        cases.push(Case { name: "", expect: "", vertices, triangles, bytes, size, host: round % 2 == 0 });
    }
    cases
}

fn main() {
    let mut dice = Dice(0x0123_4567_89AB_CDEF);
    let mut out = String::from("{\n");

    out += &format!(
        "\"limits\":{{\"maxMeshVertices\":{},\"maxMeshTriangles\":{},\"maxMeshLen\":{},\"hostOutsideMs\":{},\
         \"visitorOutsideMs\":{},\"hostBoxSlackM\":{},\"visitorBoxSlackM\":{}}},\n",
        mv_mesh::MAX_MESH_VERTICES,
        mv_mesh::MAX_MESH_TRIANGLES,
        mv_mesh::MAX_MESH_LEN,
        mv_mesh::HOST_OUTSIDE_MS,
        mv_mesh::VISITOR_OUTSIDE_MS,
        mv_mesh::HOST_BOX_SLACK_M.to_bits(),
        mv_mesh::VISITOR_BOX_SLACK_M.to_bits(),
    );

    let mut verdicts = Vec::new();
    for case in cases(&mut dice) {
        let raw = RawMesh { vertices: case.vertices, triangles: case.triangles, bytes: &case.bytes };
        let limits = if case.host { Limits::host() } else { Limits::visitor() };
        let result = place(raw, case.size, &limits);
        let got = result.as_ref().map_or_else(|refusal| refusal.code(), |_| "ok");
        assert!(case.expect.is_empty() || case.expect == got, "{}: {got} and not {}", case.name, case.expect);
        let answer = match &result {
            Ok(placed) => format!(
                "\"placed\":{},\"reach\":{}",
                text(&hex(placed.bytes())),
                list(placed.reach().iter().flatten().map(|float| float.to_bits()))
            ),
            Err(refusal) => format!("\"code\":{},\"message\":{}", text(refusal.code()), text(&refusal.to_string())),
        };
        verdicts.push(format!(
            "{{\"name\":{},\"expect\":{},\"vertices\":{},\"triangles\":{},\"bytes\":{},\"size\":{},\"host\":{},{answer}}}",
            text(case.name),
            text(case.expect),
            case.vertices,
            case.triangles,
            text(&hex(&case.bytes)),
            list(case.size),
            case.host,
        ));
    }
    out += &format!("\"verdicts\":[\n{}\n]\n}}", verdicts.join(",\n"));
    println!("{out}");
}
