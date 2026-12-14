//! The check a host makes of a block folder before it serves it: every entity is built and
//! placed as a visitor would build and place it, with no browser.
//!
//! [`check`] takes a folder that loaded ([`Scene`]) and gives a [`Report`] with one verdict for
//! each entity. `mv-bot validate <dir>` prints the report ([`command`]), and a hosting bot makes
//! the same check on every load of its folder and keeps the last good scene when it fails.
//!
//! # What is checked
//!
//! * **One build for each distinct key.** Entities whose module, assets, params and handed size
//!   are the same share one build (`mv_mesh::build_key`), as they do at a visitor. Each build
//!   runs in an engine of its own under the host's limits (`mv_blueprint::build`), so one
//!   entity's verdict does not depend on another's, and one that fails hides no other.
//! * **Every entity is placed.** What a build hands back is checked and moved into the block's
//!   frame by `mv_mesh::place`, the one rule a visitor uses too, with the host's limits
//!   (`Limits::host`), which are the stricter ones.
//! * **The block's budget.** The placed meshes are merged as a visitor merges them
//!   (`mv_mesh::Block`), which says which entities are over the caps of a block.
//!
//! An entity is **ok**, or it **failed while running** (the build did not run to its end), or it
//! was **built but refused** (the mesh did not pass the check, or the block's budget was used
//! up). The words are fixed, so that a tool or an agent can key on them.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::Write;
use std::path::Path;

use mv_blueprint::{Built, Failure, Job};
use mv_mesh::{Block, BuildKey, HOST_BUILD_STEPS, Limits, RawMesh, Refusal, build_key, handed_size, place};
use mv_proto::{Entity, Vec3};

use crate::folder::{Scene, load_dir};

/// What the check found of a folder: a verdict for each entity, in the order of their ids.
#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    /// One for each entity of the scene.
    pub entities: Vec<EntityReport>,
    /// How many builds ran: one for each distinct key.
    pub builds: usize,
}

/// What the check found of one entity.
#[derive(Clone, Debug, PartialEq)]
pub struct EntityReport {
    /// The entity's id.
    pub id: u32,
    /// The file of its module, as its path within the folder.
    pub file: String,
    /// The sides of its box, as the scene file declares them.
    pub size: Vec3,
    /// What became of it.
    pub verdict: Verdict,
}

/// What became of one entity.
#[derive(Clone, Debug, PartialEq)]
pub enum Verdict {
    /// It was built and placed, and is drawn.
    Ok {
        /// What its build measured.
        mesh: Measured,
        /// The lowest and the highest corner of the box around its placed vertices, in the
        /// block's frame.
        reach: [Vec3; 2],
    },
    /// Its build did not run to its end.
    Failed(Failure),
    /// It was built, and the mesh did not pass the check a visitor makes.
    Refused {
        /// What its build measured.
        mesh: Measured,
        /// The rule the mesh broke.
        refusal: Refusal,
    },
    /// It was built and placed, and the block's budget was used up by the entities before it.
    OverBudget {
        /// What its build measured.
        mesh: Measured,
    },
}

/// What a build that ran to its end measured.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Measured {
    /// How many vertices the mesh has.
    pub vertices: u32,
    /// How many triangles the mesh has.
    pub triangles: u32,
    /// How many steps the build took, of [`HOST_BUILD_STEPS`].
    pub steps: u32,
    /// What the module wrote with `console.log`.
    pub log: String,
}

impl Verdict {
    /// Whether the entity is drawn.
    pub fn is_ok(&self) -> bool {
        matches!(self, Self::Ok { .. })
    }
}

impl Report {
    /// Whether every entity is drawn.
    pub fn is_ok(&self) -> bool {
        self.entities.iter().all(|entity| entity.verdict.is_ok())
    }

    /// One line for each entity that is not ok: what a hosting bot logs.
    pub fn failures(&self) -> Vec<String> {
        let failing = self.entities.iter().filter(|entity| !entity.verdict.is_ok());
        failing.map(|entity| format!("{}: {}", entity.headline(), entity.reason())).collect()
    }

    /// The last line of the report: how many entities are which, and what the block draws.
    pub fn summary(&self) -> String {
        let count =
            |wanted: fn(&Verdict) -> bool| self.entities.iter().filter(|entity| wanted(&entity.verdict)).count();
        let failed = count(|verdict| matches!(verdict, Verdict::Failed(_)));
        let refused = count(|verdict| matches!(verdict, Verdict::Refused { .. } | Verdict::OverBudget { .. }));
        let drawn = self.entities.iter().filter_map(|entity| match &entity.verdict {
            Verdict::Ok { mesh, .. } => Some((u64::from(mesh.vertices), u64::from(mesh.triangles))),
            _ => None,
        });
        let (vertices, triangles) = drawn.fold((0, 0), |sum, mesh| (sum.0 + mesh.0, sum.1 + mesh.1));
        let limits = Limits::host();
        format!(
            "{} entities: {} ok, {failed} failed while running, {refused} built but refused. {} builds. The block \
             draws {vertices} of {} vertices and {triangles} of {} triangles.",
            self.entities.len(),
            count(Verdict::is_ok),
            self.builds,
            limits.block_vertices,
            limits.block_triangles,
        )
    }
}

impl EntityReport {
    /// The first line of the entity's paragraph: which entity, which file, and the verdict in its
    /// fixed words.
    pub fn headline(&self) -> String {
        let verdict = match &self.verdict {
            Verdict::Ok { .. } => "ok".to_owned(),
            Verdict::Failed(failure) => format!("FAILED while running ({})", failure.kind),
            Verdict::Refused { refusal, .. } => format!("REFUSED after building ({})", refusal.code()),
            Verdict::OverBudget { .. } => "REFUSED after building (block-budget)".to_owned(),
        };
        format!("entity {} ({}): {verdict}", self.id, self.file)
    }

    /// Why the entity is not ok, with what to change where that is known: the first error as
    /// `file:line:column: message` for a build that failed. Empty for an entity that is ok.
    pub fn reason(&self) -> String {
        match &self.verdict {
            Verdict::Ok { .. } => String::new(),
            Verdict::Failed(failure) => match failure.at {
                Some((line, column)) => format!("{}:{line}:{column}: {}", self.file, failure.message),
                None => format!("{}: {}", self.file, failure.message),
            },
            Verdict::Refused { refusal: refusal @ Refusal::Outside { .. }, .. } => {
                format!("{refusal}. Make \"size\" larger in scene.json, or the thing smaller")
            }
            Verdict::Refused { refusal, .. } => {
                format!("{refusal}. The writer never makes such a mesh: do not reach into it")
            }
            Verdict::OverBudget { .. } => {
                let limits = Limits::host();
                format!(
                    "the entities with lower ids leave no room for it in the block's budget of {} vertices and {} triangles. Draw coarser meshes or fewer entities",
                    limits.block_vertices, limits.block_triangles
                )
            }
        }
    }

    /// The entity's paragraph: the headline, then what was measured, why it is not ok, and what the
    /// module logged, each on lines of their own.
    pub fn paragraph(&self) -> String {
        let mut paragraph = self.headline();
        let measured = match &self.verdict {
            Verdict::Ok { mesh, .. } | Verdict::Refused { mesh, .. } | Verdict::OverBudget { mesh } => Some(mesh),
            Verdict::Failed(_) => None,
        };
        if let Some(mesh) = measured {
            let _ = write!(
                paragraph,
                "\n  {} vertices, {} triangles, {} of {HOST_BUILD_STEPS} steps",
                mesh.vertices, mesh.triangles, mesh.steps
            );
        }
        if let Verdict::Ok { reach, .. } = &self.verdict {
            let measured: Vec3 = std::array::from_fn(|axis| reach[1][axis] - reach[0][axis]);
            let _ = write!(paragraph, "\n  reaches {} m of its {} m box", sides(measured), sides(self.size));
        }
        if !self.verdict.is_ok() {
            let _ = write!(paragraph, "\n  {}", self.reason());
        }
        if let Verdict::Failed(failure) = &self.verdict {
            let _ = write!(paragraph, "\n  after {} of {HOST_BUILD_STEPS} steps", failure.steps);
        }
        let log = match &self.verdict {
            Verdict::Failed(failure) => &failure.log,
            Verdict::Ok { mesh, .. } | Verdict::Refused { mesh, .. } | Verdict::OverBudget { mesh } => &mesh.log,
        };
        for line in log.lines() {
            let _ = write!(paragraph, "\n  log: {line}");
        }
        paragraph
    }
}

/// Three sides as `x by y by z`, each to the millimetre with no zeros at its end.
fn sides(sides: Vec3) -> String {
    let side = |side: f32| {
        let text = format!("{side:.3}");
        text.trim_end_matches('0').trim_end_matches('.').to_owned()
    };
    format!("{} x {} x {}", side(sides[0]), side(sides[1]), side(sides[2]))
}

/// Builds and places every entity of a scene, as the module docs say.
///
/// It runs each build to its end or to a limit, so it takes as long as the folder's modules do:
/// at most [`HOST_BUILD_STEPS`] steps for each distinct build. A hosting bot calls it off its
/// own task.
pub fn check(scene: &Scene) -> Report {
    let manifest = &scene.manifest;
    let limits = Limits::host();
    let mut builds: BTreeMap<BuildKey, Result<Built, Failure>> = BTreeMap::new();
    let mut block = Block::new(limits);
    let mut entities: Vec<EntityReport> = Vec::new();
    for (entity, file) in manifest.entities.iter().zip(&scene.modules) {
        // A scene of the loader has every place its entities and blueprints name.
        let Some(blueprint) = manifest.blueprints.get(usize::from(entity.blueprint)) else { continue };
        let module = usize::from(blueprint.render);
        let Some(source) = scene.blobs.get(module) else { continue };
        let assets: Vec<usize> = blueprint.assets.iter().map(|asset| usize::from(*asset)).collect();
        let hashes: Vec<[u8; 32]> = assets.iter().filter_map(|asset| Some(manifest.blobs.get(*asset)?.hash)).collect();
        let size = handed_size(entity.size, entity.scale);
        let key = build_key(&manifest.blobs[module].hash, &hashes, &entity.params, size);
        let built = builds.entry(key).or_insert_with(|| {
            let assets: Vec<&[u8]> =
                assets.iter().filter_map(|asset| scene.blobs.get(*asset).map(Vec::as_slice)).collect();
            mv_blueprint::build(file, source, &Job { params: &entity.params, size, assets: &assets, seed: &key })
        });
        let verdict = match built {
            Err(failure) => Verdict::Failed(failure.clone()),
            Ok(built) => placed(built, entity, &limits, &mut block),
        };
        entities.push(EntityReport { id: entity.id, file: file.clone(), size: entity.size, verdict });
    }
    for over in block.merge().over {
        let Some(entity) = entities.iter_mut().find(|entity| entity.id == over) else { continue };
        if let Verdict::Ok { mesh, .. } = &entity.verdict {
            entity.verdict = Verdict::OverBudget { mesh: mesh.clone() };
        }
    }
    Report { entities, builds: builds.len() }
}

/// Places what a build handed back for one entity, and puts the mesh into the block if it passes.
fn placed(built: &Built, entity: &Entity, limits: &Limits, block: &mut Block) -> Verdict {
    let mesh =
        Measured { vertices: built.vertices, triangles: built.triangles, steps: built.steps, log: built.log.clone() };
    let raw = RawMesh { vertices: built.vertices, triangles: built.triangles, bytes: &built.bytes };
    match place(raw, entity, limits) {
        Ok(placed) => {
            let reach = placed.reach();
            block.put(entity.id, placed);
            Verdict::Ok { mesh, reach }
        }
        Err(refusal) => Verdict::Refused { mesh, refusal },
    }
}

/// What `mv-bot validate` says when it is called wrongly.
const USAGE: &str = "\
USAGE:
    mv-bot validate <dir>    Build and check the block folder <dir> as a visitor would
    mv-bot validate --api    Print the contract a blueprint's module is written against
";

/// The command `mv-bot validate`, given the words after `validate`. It writes its report to
/// `out` and what is wrong with the call or the folder to `err`, and returns the status to exit
/// with: 0 if every entity is ok, 1 if one is not, 2 if the folder does not load or the command
/// was called wrongly.
pub fn command(words: &[String], out: &mut dyn Write, err: &mut dyn Write) -> i32 {
    // A closed pipe is not worth a panic: whoever reads has gone, and the status still tells.
    match words {
        [flag] if flag == "--api" => {
            let _ = out.write_all(mv_blueprint::CONTRACT.as_bytes());
            0
        }
        [flag] if flag == "-h" || flag == "--help" => {
            let _ = out.write_all(USAGE.as_bytes());
            0
        }
        [dir] if !dir.starts_with('-') => {
            let dir = Path::new(dir);
            let scene = match load_dir(dir).scene {
                Ok(scene) => scene,
                Err(errors) => {
                    for error in &errors {
                        let _ = writeln!(err, "{}: {}", dir.join(&error.file).display(), error.reason);
                    }
                    let _ = writeln!(err, "the folder does not load, so nothing was built");
                    return 2;
                }
            };
            let report = check(&scene);
            for entity in &report.entities {
                let _ = writeln!(out, "{}\n", entity.paragraph());
            }
            let _ = writeln!(out, "{}", report.summary());
            i32::from(!report.is_ok())
        }
        _ => {
            let _ = err.write_all(USAGE.as_bytes());
            2
        }
    }
}
