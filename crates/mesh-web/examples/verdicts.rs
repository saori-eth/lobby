//! Prints what the native build of `mv-mesh` says of a fixed set of cases, as one JSON document.
//! `tests/same-as-native.mjs` reads it and asks the WebAssembly build, through this crate's
//! JavaScript surface, the same questions: the answers must be the same to the byte.
//!
//! ```text
//! cargo run -q -p mv-mesh-web --example verdicts > verdicts.json
//! node crates/mesh-web/tests/same-as-native.mjs apps/web/src/wasm verdicts.json
//! ```
//!
//! Every float crosses as its bits, so that printing and reading a number cannot change it.

use mv_mesh::{Bubble, Limits, RawMesh, build_key, handed_size, place};
use mv_proto::Entity;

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

/// One mesh and the entity it is placed for.
struct Case {
    vertices: u32,
    triangles: u32,
    bytes: Vec<u8>,
    entity: Entity,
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

fn entity(position: [f32; 3], rotation: [f32; 4], scale: f32, size: [f32; 3]) -> Entity {
    Entity { id: 0, blueprint: 0, position, rotation, scale, size, params: Vec::new() }
}

/// A mesh of vertices scattered within `reach` of a point twice `reach` above the origin, with
/// normals in every direction, and triangles between them.
fn scatter(dice: &mut Dice, vertices: usize, triangles: usize, reach: f32) -> Vec<u8> {
    let mut bytes = Vec::new();
    for _ in 0..vertices {
        for value in [dice.unit() * reach, (dice.unit() + 2.0) * reach, dice.unit() * reach] {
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

fn cases(dice: &mut Dice) -> Vec<Case> {
    let mut cases = Vec::new();
    // Turned most of the way round and tilted a little, and not quite of unit length.
    let turned = [0.05, 0.7, -0.03, 0.71];
    // A mesh at both caps in an entity that is turned and scaled: every vertex goes through
    // the whole of the arithmetic.
    cases.push(Case {
        vertices: 65_535,
        triangles: 131_070,
        bytes: scatter(dice, 65_535, 131_070, 1.0),
        entity: entity([30.0, 2.0, 31.0], turned, 1.7, [7.0, 7.0, 7.0]),
    });
    // The same shape of mesh in a box it sticks out of.
    cases.push(Case {
        vertices: 500,
        triangles: 300,
        bytes: scatter(dice, 500, 300, 1.0),
        entity: entity([30.0, 2.0, 31.0], turned, 1.7, [3.0, 3.0, 3.0]),
    });
    // Small meshes at the edge of their boxes, with damage of every kind.
    for _ in 0..DAMAGED_CASES {
        // Half of them are turned about the upright axis alone and stay in their boxes. The
        // others are tilted too, and mostly stick out.
        let upright = dice.below(2) == 0;
        let rotation = [dice.unit(), dice.unit(), dice.unit(), dice.unit()];
        let rotation = if upright { [0.0, rotation[1], 0.0, rotation[3]] } else { rotation };
        let scale = 0.25 + dice.unit().abs() * 3.0;
        let size = [1.0 + dice.unit().abs() * 5.0, 1.0 + dice.unit().abs() * 5.0, 1.0 + dice.unit().abs() * 5.0];
        let entity = entity([30.0 + dice.unit(), 2.0, 30.0 + dice.unit()], rotation, scale, size);
        let (count, faces) = (1 + dice.below(20) as usize, dice.below(20) as usize);
        // A third of them reach about as far as the smallest box does, so that some vertices
        // land near its faces, on either side.
        let reach = if dice.below(3) == 0 { 0.36 } else { 0.2 } / scale;
        let mut bytes = scatter(dice, count, faces, reach);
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
        cases.push(Case { vertices, triangles, bytes, entity });
    }
    cases
}

fn main() {
    let limits = Limits::visitor();
    let mut dice = Dice(0x0123_4567_89AB_CDEF);
    let mut out = String::from("{\n");

    // Build keys, and the size they are taken over.
    let mut keys = Vec::new();
    for round in 0..50 {
        let module = [0; 32].map(|_: u8| dice.roll() as u8);
        let assets: Vec<[u8; 32]> = (0..round % 5).map(|_| [0; 32].map(|_: u8| dice.roll() as u8)).collect();
        let params: Vec<u8> = (0..dice.below(40)).map(|_| dice.roll() as u8).collect();
        let (size, scale) = ([dice.unit().abs() * 9.0, dice.unit().abs() * 9.0, 3.0], dice.unit().abs() * 4.0);
        let handed = handed_size(size, scale);
        keys.push(format!(
            "{{\"module\":{},\"assets\":{},\"params\":{},\"size\":{},\"scale\":{},\"handed\":{},\"key\":{}}}",
            text(&hex(&module)),
            list(assets.iter().map(|asset| text(&hex(asset)))),
            text(&hex(&params)),
            list(size.map(f32::to_bits)),
            scale.to_bits(),
            list(handed.map(f32::to_bits)),
            text(&hex(&build_key(&module, &assets, &params, handed))),
        ));
    }
    out += &format!("\"keys\":[\n{}\n],\n", keys.join(",\n"));

    // Verdicts. The passing meshes also go into one bubble, which is merged now and then.
    let mut bubble = Bubble::new(limits);
    let (mut verdicts, mut merges) = (Vec::new(), Vec::new());
    for (number, case) in cases(&mut dice).iter().enumerate() {
        let raw = RawMesh { vertices: case.vertices, triangles: case.triangles, bytes: &case.bytes };
        let result = place(raw, &case.entity, &limits);
        let e = &case.entity;
        let floats = [&e.position[..], &e.rotation[..], &[e.scale][..], &e.size[..]].concat();
        let answer = match &result {
            Ok(placed) => format!("\"placed\":{}", text(&hex(placed.bytes()))),
            Err(refusal) => format!("\"code\":{},\"message\":{}", text(refusal.code()), text(&refusal.to_string())),
        };
        verdicts.push(format!(
            "{{\"vertices\":{},\"triangles\":{},\"bytes\":{},\"entity\":{},{answer}}}",
            case.vertices,
            case.triangles,
            text(&hex(&case.bytes)),
            list(floats.iter().map(|float| float.to_bits())),
        ));
        // The same steps `same-as-native.mjs` takes with the bubble it holds: a mesh that passed
        // is put under an id that sometimes repeats, every seventh case removes an id, and every
        // fortieth merges.
        let id = (number % 90) as u32;
        if let Ok(placed) = result {
            bubble.put(id, placed);
        }
        if number % 7 == 0 {
            bubble.remove((number % 13) as u32);
        }
        if number % 40 == 0 {
            let merged = bubble.merge();
            let chunks = merged.chunks.iter().map(|chunk| {
                let bytes = chunk.bytes.as_ref().map_or("null".to_owned(), |bytes| text(&hex(bytes)));
                format!(
                    "{{\"index\":{},\"vertices\":{},\"triangles\":{},\"bytes\":{bytes}}}",
                    chunk.index, chunk.vertices, chunk.triangles
                )
            });
            merges.push(format!(
                "{{\"after\":{number},\"over\":{},\"again\":{},\"chunks\":{}}}",
                list(&merged.over),
                list(&merged.again),
                list(chunks)
            ));
        }
    }
    out += &format!("\"verdicts\":[\n{}\n],\n", verdicts.join(",\n"));
    out += &format!("\"merges\":[\n{}\n]\n}}", merges.join(",\n"));
    println!("{out}");
}
