//! What surrounds a blueprint's module, and the engine a host runs it in.
//!
//! A blueprint's module is one file of JavaScript that exports `build(mesh, entity)`. Three files
//! of this crate's `js` folder are everything a module ever meets, and they are the same at a
//! host and at a visitor:
//!
//! * [`CONTRACT`] (`blueprint.d.ts`): what a module may rely on. Its doc comments are the only
//!   place the contract is written, and `mv-bot validate --api` prints it.
//! * [`WRITER_JS`] (`writer.js`): the mesh writer a module draws with.
//! * [`PRELUDE_JS`] (`prelude.js`): takes away what a module may not have and runs one build
//!   through `globalThis.mvBuild(module, job)`.
//!
//! The two scripts are plain text that runs unchanged in two engines. A visitor's page posts them
//! into a worker of a sandboxed frame, where the browser's own engine runs them. A host runs them
//! in QuickJS, linked natively, through [`build`]: that is what `mv-bot validate` and a hosting
//! bot check a folder with before it is served.
//!
//! Nothing a build hands back is believed here. [`build`] returns the bytes and the counts as
//! the engine gave them, and `mv_mesh::place` is what decides whether they are a mesh.
//!
//! # The host's engine
//!
//! Every build gets an engine of its own, made for it and dropped after it, so that the verdict
//! on one entity cannot depend on another and the same input always gives the same bytes and the
//! same count of steps. The engine is held to three limits of `mv-mesh`:
//!
//! * [`HOST_BUILD_STEPS`] steps. A step is one poll of QuickJS's interrupt handler, which the
//!   engine makes after a fixed amount of work (loop turns and calls), so the count does not
//!   depend on the machine or its load. Loading the module counts with its build.
//! * [`HOST_ENGINE_MEMORY_LEN`] bytes of memory.
//! * [`HOST_ENGINE_STACK_LEN`] bytes of stack.
//!
//! A module cannot import: the loader refuses every name. A build is over when `build` returns:
//! a returned promise is a failure, and so is a promise that was rejected with nothing to handle
//! it once the jobs the build left behind have run.

use std::cell::{Cell, RefCell};
use std::fmt;
use std::rc::Rc;

use mv_mesh::{
    BuildKey, HOST_BUILD_STEPS, HOST_ENGINE_MEMORY_LEN, HOST_ENGINE_STACK_LEN, MAX_BLUEPRINT_ASSETS_LEN, MAX_MESH_LEN,
    MAX_MODULE_SOURCE_LEN,
};
use rquickjs::context::EvalOptions;
use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::module::Declared;
use rquickjs::{ArrayBuffer, Context, Ctx, Exception, Function, Module, Object, Runtime, TypedArray, Value};

/// The contract a module is written against: the text of `js/blueprint.d.ts`.
pub const CONTRACT: &str = include_str!("../js/blueprint.d.ts");
/// The mesh writer: the text of `js/writer.js`, a plain script evaluated before [`PRELUDE_JS`].
pub const WRITER_JS: &str = include_str!("../js/writer.js");
/// What runs one build: the text of `js/prelude.js`, a plain script evaluated after
/// [`WRITER_JS`] and before a module is loaded.
pub const PRELUDE_JS: &str = include_str!("../js/prelude.js");

/// The names the two scripts carry in the engine, which a module's own file cannot have: a path
/// of a bubble folder holds no `:`.
const WRITER_NAME: &str = "mv:writer";
const PRELUDE_NAME: &str = "mv:prelude";

/// What one build is handed.
#[derive(Clone, Copy, Debug)]
pub struct Job<'a> {
    /// The entity's params bytes: JSON, or none.
    pub params: &'a [u8],
    /// The size the module is handed (`mv_mesh::handed_size`).
    pub size: [f32; 3],
    /// The blueprint's assets, in the manifest's order.
    pub assets: &'a [&'a [u8]],
    /// The build key (`mv_mesh::build_key`), which seeds `entity.random`.
    pub seed: &'a BuildKey,
}

/// What a build that ran to its end handed back. Nothing of it is checked: `mv_mesh::place`
/// decides whether it is a mesh.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Built {
    /// How many vertices the build says the mesh has.
    pub vertices: u32,
    /// How many triangles the build says the mesh has.
    pub triangles: u32,
    /// The buffer it handed back.
    pub bytes: Vec<u8>,
    /// What the module wrote with `console.log`.
    pub log: String,
    /// How many steps loading the module and building took, of [`HOST_BUILD_STEPS`].
    pub steps: u32,
}

/// A build that did not run to its end.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    /// What kind of failure it is.
    pub kind: FailureKind,
    /// What went wrong and, where the cause is known, what to change.
    pub message: String,
    /// The line and the column in the module's own file where it went wrong, both counted from
    /// 1, if the engine could tell.
    pub at: Option<(u32, u32)>,
    /// What the module wrote with `console.log` before it failed, if it could still be read.
    pub log: String,
    /// How many steps were taken before the failure.
    pub steps: u32,
}

/// The kinds of failure of a build, each with a short fixed name ([`FailureKind::name`]) for a
/// report or a panel to key on. The list is closed, and `blueprint.d.ts` gives it to authors.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailureKind {
    /// `source-length`: the module's source is longer than [`MAX_MODULE_SOURCE_LEN`].
    SourceLength,
    /// `source-text`: the module's source is not UTF-8 text.
    SourceText,
    /// `assets-length`: the blueprint's assets are together more than
    /// [`MAX_BLUEPRINT_ASSETS_LEN`].
    AssetsLength,
    /// `syntax`: the module is not JavaScript the engine can read.
    Syntax,
    /// `import`: the module imports something. A module is a single file.
    Import,
    /// `steps`: the build took more than [`HOST_BUILD_STEPS`] steps.
    Steps,
    /// `memory`: the build needed more than [`HOST_ENGINE_MEMORY_LEN`] bytes.
    Memory,
    /// `stack`: the build's calls went deeper than [`HOST_ENGINE_STACK_LEN`] bytes of stack hold.
    Stack,
    /// `no-build`: the module exports no function `build`.
    NoBuild,
    /// `params`: the entity's params are not JSON.
    Params,
    /// `threw`: the module's own code threw, while it was loaded or in `build`.
    Threw,
    /// `async`: `build` returned a promise, or the module waits at its top level.
    Async,
    /// `rejection`: the build left a rejected promise that nothing handles.
    Rejection,
    /// `vertices`: a drawing call needed more vertices than a mesh may have.
    Vertices,
    /// `triangles`: a drawing call needed more triangles than a mesh may have.
    Triangles,
    /// `not-finite`: a drawing call was given a number that is not finite.
    NotFinite,
    /// `index`: `mesh.triangle` named a vertex that is not written.
    Index,
    /// `argument`: a drawing call was given something it does not take.
    Argument,
    /// `unbalanced`: a `push()` without its `pop()`, or the other way round.
    Unbalanced,
    /// `output`: what came back from the build is not counts and a buffer. The writer never does
    /// this, so the module reached past it.
    Output,
}

impl FailureKind {
    /// Every kind, in the order the contract lists them.
    pub const ALL: [Self; 20] = [
        Self::SourceLength,
        Self::SourceText,
        Self::AssetsLength,
        Self::Syntax,
        Self::Import,
        Self::Steps,
        Self::Memory,
        Self::Stack,
        Self::NoBuild,
        Self::Params,
        Self::Threw,
        Self::Async,
        Self::Rejection,
        Self::Vertices,
        Self::Triangles,
        Self::NotFinite,
        Self::Index,
        Self::Argument,
        Self::Unbalanced,
        Self::Output,
    ];

    /// The kind's short fixed name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::SourceLength => "source-length",
            Self::SourceText => "source-text",
            Self::AssetsLength => "assets-length",
            Self::Syntax => "syntax",
            Self::Import => "import",
            Self::Steps => "steps",
            Self::Memory => "memory",
            Self::Stack => "stack",
            Self::NoBuild => "no-build",
            Self::Params => "params",
            Self::Threw => "threw",
            Self::Async => "async",
            Self::Rejection => "rejection",
            Self::Vertices => "vertices",
            Self::Triangles => "triangles",
            Self::NotFinite => "not-finite",
            Self::Index => "index",
            Self::Argument => "argument",
            Self::Unbalanced => "unbalanced",
            Self::Output => "output",
        }
    }

    /// The kind with this name, if there is one.
    pub fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.name() == name)
    }
}

impl fmt::Display for FailureKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.message, self.kind)
    }
}

impl std::error::Error for Failure {}

/// Refuses every import and remembers the first name asked for, so that the failure can say
/// which line of the module to take out.
struct NoImports(Rc<RefCell<Option<String>>>);

impl Resolver for NoImports {
    fn resolve<'js>(
        &mut self,
        _ctx: &Ctx<'js>,
        base: &str,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<String> {
        self.0.borrow_mut().get_or_insert_with(|| name.to_owned());
        Err(rquickjs::Error::new_resolving_message(base, name, "a module is a single file and cannot import"))
    }
}

impl Loader for NoImports {
    fn load<'js>(
        &mut self,
        _ctx: &Ctx<'js>,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<Module<'js, Declared>> {
        Err(rquickjs::Error::new_loading(name))
    }
}

/// What the engine's callbacks note while a build runs.
#[derive(Clone, Default)]
struct Notes {
    /// How many times the interrupt handler was polled.
    steps: Rc<Cell<u32>>,
    /// The first name the module tried to import.
    import: Rc<RefCell<Option<String>>>,
    /// How many promises are rejected with nothing to handle them.
    unhandled: Rc<Cell<i64>>,
    /// The reason of the first of them, as text.
    rejected_with: Rc<RefCell<Option<String>>>,
}

/// How far a build had got when the engine reported an error.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// The module's source was being read.
    Reading,
    /// The module's top level was running, or `build` was.
    Running,
    /// What `build` handed back was being read.
    Taking,
    /// The build was over, and what it left to run later was running.
    Settling,
}

/// Runs one build of the module `source` in an engine of its own, under the host's limits (see
/// the crate's docs). `file` is the module's path within its folder: stack traces name it, which
/// is how a failure finds its line.
///
/// It returns what the build handed back, unchecked, or why the build did not run to its end.
/// The same arguments always give the same result, to the byte and to the step.
pub fn build(file: &str, source: &[u8], job: &Job<'_>) -> Result<Built, Failure> {
    let before = |kind, message| Failure { kind, message, at: None, log: String::new(), steps: 0 };
    if source.len() > MAX_MODULE_SOURCE_LEN {
        let message =
            format!("the module is {} bytes long, and a module is at most {MAX_MODULE_SOURCE_LEN} bytes", source.len());
        return Err(before(FailureKind::SourceLength, message));
    }
    let Ok(source) = std::str::from_utf8(source) else {
        return Err(before(FailureKind::SourceText, "the module is not UTF-8 text".to_owned()));
    };
    let assets_len: usize = job.assets.iter().map(|asset| asset.len()).sum();
    if assets_len > MAX_BLUEPRINT_ASSETS_LEN {
        let message = format!(
            "the blueprint's assets are {assets_len} bytes together, and they are at most {MAX_BLUEPRINT_ASSETS_LEN} bytes"
        );
        return Err(before(FailureKind::AssetsLength, message));
    }

    let notes = Notes::default();
    let engine = || -> rquickjs::Result<(Runtime, Context)> {
        let runtime = Runtime::new()?;
        runtime.set_memory_limit(HOST_ENGINE_MEMORY_LEN);
        runtime.set_max_stack_size(HOST_ENGINE_STACK_LEN);
        let steps = notes.steps.clone();
        runtime.set_interrupt_handler(Some(Box::new(move || {
            steps.set(steps.get().saturating_add(1));
            steps.get() > HOST_BUILD_STEPS
        })));
        runtime.set_loader(NoImports(notes.import.clone()), NoImports(notes.import.clone()));
        let (unhandled, rejected_with) = (notes.unhandled.clone(), notes.rejected_with.clone());
        runtime.set_host_promise_rejection_tracker(Some(Box::new(move |_ctx, _promise, reason, handled| {
            unhandled.set(unhandled.get() + if handled { -1 } else { 1 });
            if !handled {
                rejected_with.borrow_mut().get_or_insert_with(|| thrown_text(&reason));
            }
        })));
        let context = Context::full(&runtime)?;
        Ok((runtime, context))
    };
    let Ok((_runtime, context)) = engine() else {
        return Err(before(FailureKind::Memory, "the engine did not start".to_owned()));
    };
    context.with(|ctx| {
        let mut phase = Phase::Reading;
        run(&ctx, file, source, job, &notes, &mut phase).map_err(|error| failure(&ctx, file, &error, &notes, phase))
    })
}

/// The build itself, with every error left as the engine gives it. `phase` is kept up to date
/// for whoever reads the error.
fn run<'js>(
    ctx: &Ctx<'js>,
    file: &str,
    source: &str,
    job: &Job<'_>,
    notes: &Notes,
    phase: &mut Phase,
) -> rquickjs::Result<Built> {
    for (name, script) in [(WRITER_NAME, WRITER_JS), (PRELUDE_NAME, PRELUDE_JS)] {
        let mut options = EvalOptions::default();
        options.filename = Some(name.to_owned());
        ctx.eval_with_options::<(), _>(script, options)?;
    }
    let module = Module::declare(ctx.clone(), file, source)?;
    *phase = Phase::Running;
    let (module, loaded) = module.eval()?;
    loaded.finish::<()>()?;

    let handed = Object::new(ctx.clone())?;
    handed.set("params", TypedArray::<u8>::new(ctx.clone(), job.params.to_vec())?)?;
    handed.set("size", job.size.map(f64::from).to_vec())?;
    let assets: Vec<TypedArray<'js, u8>> = job
        .assets
        .iter()
        .map(|asset| TypedArray::<u8>::new(ctx.clone(), asset.to_vec()))
        .collect::<rquickjs::Result<_>>()?;
    handed.set("assets", assets)?;
    handed.set("seed", TypedArray::<u8>::new(ctx.clone(), job.seed.to_vec())?)?;
    let mv_build: Function<'js> = ctx.globals().get("mvBuild")?;
    let result: Value<'js> = mv_build.call((module.namespace()?, handed))?;

    *phase = Phase::Taking;
    let result = result.into_object().ok_or(rquickjs::Error::new_from_js("value", "mesh"))?;
    let count = |name: &str| -> rquickjs::Result<u32> {
        let count: f64 = result.get(name)?;
        if count >= 0.0 && count <= f64::from(u32::MAX) && count.fract() == 0.0 {
            Ok(count as u32)
        } else {
            Err(rquickjs::Error::new_from_js("number", "count"))
        }
    };
    let (vertices, triangles) = (count("vertices")?, count("triangles")?);
    let buffer: ArrayBuffer<'js> = result.get("buffer")?;
    if buffer.len() > MAX_MESH_LEN {
        return Err(rquickjs::Error::new_from_js("ArrayBuffer", "mesh"));
    }
    // SAFETY: the slice is copied at once and dropped before anything else is asked of the
    // engine, so no JavaScript runs while it is alive.
    #[allow(unsafe_code)]
    let bytes = unsafe { buffer.as_bytes() }.map(<[u8]>::to_vec).unwrap_or_default();
    let log: String = result.get("log").unwrap_or_default();

    // A build is over when `build` returns. What it left to run later runs now, under the same
    // budget, only to find a promise that was rejected with nothing to handle it. A job that is
    // stopped by the budget is an error of its own, and the jobs after it still run.
    *phase = Phase::Settling;
    while ctx.drain_jobs().is_err() {}
    if notes.unhandled.get() > 0 || notes.steps.get() > HOST_BUILD_STEPS || notes.import.borrow().is_some() {
        return Err(rquickjs::Error::Unknown);
    }
    Ok(Built { vertices, triangles, bytes, log, steps: notes.steps.get() })
}

/// Turns an error of the engine into the failure an author reads.
fn failure(ctx: &Ctx<'_>, file: &str, error: &rquickjs::Error, notes: &Notes, phase: Phase) -> Failure {
    let steps = notes.steps.get().min(HOST_BUILD_STEPS);
    let thrown = if error.is_exception() { ctx.catch() } else { Value::new_undefined(ctx.clone()) };
    let object = thrown.as_object();
    let text = |name: &str| object.and_then(|object| object.get::<_, String>(name).ok());
    let at = text("stack").and_then(|stack| place_in(&stack, file));
    let log = text("log").unwrap_or_default();
    let failure = |kind, message| Failure { kind, message, at, log: log.clone(), steps };

    if notes.steps.get() > HOST_BUILD_STEPS {
        let message = format!(
            "the build was stopped after {HOST_BUILD_STEPS} steps, the most a build may take. Look for a loop that does not end, or draw less. The line is that of the last call the build made, which may lie before the loop"
        );
        return failure(FailureKind::Steps, message);
    }
    if let Some(name) = notes.import.borrow().as_deref() {
        let message = format!(
            "the module imports {name:?}. A module is a single file and cannot import: put that code in this file"
        );
        return failure(FailureKind::Import, message);
    }
    if phase == Phase::Taking {
        let message = "what the build handed back is not a mesh's counts and buffer. The writer makes these: do not replace or reach into it".to_owned();
        return failure(FailureKind::Output, message);
    }
    if matches!(error, rquickjs::Error::WouldBlock) {
        let message =
            "the module waits at its top level for something that never comes. A module runs in one go: remove await"
                .to_owned();
        return failure(FailureKind::Async, message);
    }
    if phase == Phase::Settling {
        let reason = notes.rejected_with.borrow().clone().unwrap_or_default();
        let message = format!(
            "the build left a rejected promise that nothing handles: {reason}. A build runs in one go: remove async code, or handle the rejection"
        );
        return failure(FailureKind::Rejection, message);
    }

    if !error.is_exception() {
        return failure(FailureKind::Threw, format!("the engine gave up: {error}"));
    }

    // What the prelude threw says its own kind. Anything else is the engine's or the module's.
    let message = text("message").unwrap_or_else(|| thrown_text(&thrown));
    let name = text("name").unwrap_or_default();
    let kind = text("kind").and_then(|kind| FailureKind::named(&kind));
    if message.ends_with("out of memory") {
        let message = format!(
            "the build needed more than the {} MiB of memory a build may use. Look for a list that grows without end",
            HOST_ENGINE_MEMORY_LEN / (1024 * 1024)
        );
        return failure(FailureKind::Memory, message);
    }
    if message.ends_with("Maximum call stack size exceeded") || message.ends_with("stack overflow") {
        let message =
            "the build's calls went too deep for the engine's stack. Look for a function that calls itself without end"
                .to_owned();
        return failure(FailureKind::Stack, message);
    }
    match kind {
        Some(kind) => failure(kind, message),
        None if phase == Phase::Reading && name == "SyntaxError" => failure(FailureKind::Syntax, message),
        None if name.is_empty() || name == "Error" => failure(FailureKind::Threw, message),
        None => failure(FailureKind::Threw, format!("{name}: {message}")),
    }
}

/// What was thrown, as text, without running any code of the module: only an error's own message
/// is read.
fn thrown_text(thrown: &Value<'_>) -> String {
    if let Some(message) = thrown.as_object().and_then(|object| Exception::from_object(object.clone())?.message()) {
        return message;
    }
    match thrown.as_string().map(rquickjs::String::to_string) {
        Some(Ok(text)) => text,
        _ => "something that is not an Error".to_owned(),
    }
}

/// The line and column of the first frame of a stack trace that lies in `file`. QuickJS writes a
/// frame as `at name (file:line:column)` or `at file:line:column`.
fn place_in(stack: &str, file: &str) -> Option<(u32, u32)> {
    let mut rest = stack;
    while let Some(found) = rest.find(file) {
        let (before, after) = (&rest[..found], &rest[found + file.len()..]);
        rest = after;
        if !(before.ends_with('(') || before.ends_with(' ')) {
            continue;
        }
        let mut numbers = after.strip_prefix(':')?.split(|c: char| !c.is_ascii_digit());
        // A column is followed by `)` or the end of the line, so the split gives it whole.
        let numbers = (numbers.next().map(str::parse::<u32>), numbers.next().map(str::parse::<u32>));
        if let (Some(Ok(line)), Some(Ok(column))) = numbers {
            return Some((line, column));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_of_the_modules_file_gives_its_line_and_column() {
        let stack = "    at _fail (mv:writer:98:21)\n    at box (mv:writer:380:12)\n    at build (parts/lamp.js:7:8)\n";
        assert_eq!(place_in(stack, "parts/lamp.js"), Some((7, 8)));
        assert_eq!(place_in("    at floor.js:2:30\n", "floor.js"), Some((2, 30)));
        assert_eq!(place_in(stack, "floor.js"), None);
        // The writer's own frames are not taken for a file that happens to be called `writer`.
        assert_eq!(place_in(stack, "writer"), None);
    }

    #[test]
    fn every_kind_has_a_name_of_its_own_that_finds_it_again() {
        for kind in FailureKind::ALL {
            assert_eq!(FailureKind::named(kind.name()), Some(kind));
        }
        assert_eq!(FailureKind::named("nothing"), None);
    }
}
