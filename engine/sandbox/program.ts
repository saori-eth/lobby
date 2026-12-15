// A program that runs behind the wall, as the page takes a program: `Program` and `Interior` of
// ../systems/Interiors. It is the one way a block's program runs, and what stands behind that seam is always
// what this file makes.
//
// Here the parts of the runtime meet. ./host runs the stranger's code in the worker of a sandboxed
// frame and hands over, in batches, what passed the gate; ./mirror makes three objects of it; ./scene
// draws them with the page's renderer. Nothing in this file reads what a program sent except through
// those: an item goes to the mirror as it came from the gate, and the only words of a program that
// are shown (a log, a failure) are shown as text, cut short.
//
// WHAT GOES DOWN to a program is written here and nowhere else: one tick for each picture while the
// visitor is inside, laid out as `TICK` of ./wire says. It holds the time since the program started,
// and where the visitor's head and feet are inside the box. A place outside the box is never sent:
// the page steps out a little beyond the wall (see STEP in ../systems/Interiors), and until then the place
// that goes down is held at the wall. While nobody is inside nothing of the visitor goes down at all.
//
// A program that never finishes its `init` would keep its sandbox running for as long as the page
// waits for it, and the seam has no call that gives a waiting program up. So the wait has an end:
// after START_SECONDS without `built` the sandbox is closed and `create` fails.
//
// A program whose `init` has returned can keep the page waiting as well: a timer of its own that
// changes its lights, the kind of its fog, its environment or its things faster than the page gets
// its picture ready sets that work back, or adds to it, for ever (the warm pass in ./scene). That
// wait has an end too, counted in the work done and not in seconds, since a slow GPU and a tab that
// gets no frames are not the program's doing: once the scene says the program is restless, the
// sandbox is closed and `create` fails.

import * as THREE from 'three/webgpu';
import type { Interior, InteriorHost, Program } from '../systems/Interiors';
import { createRuntimeHost } from './host';
import type { Batch, ProgramFiles, RuntimeHost } from './host';
import { buildMaterial, buildUniform } from './materials';
import { createMirror } from './mirror';
import { createInteriorScene } from './scene';
import { LIMITS, TICK } from './wire';
import type { Held, Item, ReportKind } from './wire';

/** How long a program may take from its start until its `init` has returned, in seconds. */
const START_SECONDS = 60;

/** How high the eye of the camera stands that the interior is got ready from, in metres: a visitor's. */
const EYE_HEIGHT = 1.6;

/** The most characters of a program's own words in the panel's line. */
const LINE_CHARS = 100;

/** What the page's one runtime host calls for one block. */
interface Running {
  batch(batch: Batch): void;
  ended(why: string, message: string): void;
  /** Once for each animation frame of the page. */
  frame(): void;
}

/** The page's one runtime host, made when the first program is, and what runs on it by host. */
let runtime: RuntimeHost | null = null;
const running = new Map<string, Running>();
/** What the gate last counted for each host whose program runs. */
const counted = new Map<string, Held>();
/** The count of the page's animation frames, as the gate is told them. */
let frames = 0;
/** True when the interior the visitor is inside has told the gate of this animation frame, with the visitor's place. */
let told = false;
let pumping = false;

/**
 * The next frame of the page. A hidden tab gets no frames, so a timer stands in after a while: what a
 * program sends is taken and made into things also while the tab is not looked at. Its picture is got
 * ready when the tab has frames again, since three draws a scene once for each of them (see the warm
 * pass in ./scene).
 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let went = false;
    const go = (): void => {
      if (went) return;
      went = true;
      resolve();
    };
    requestAnimationFrame(go);
    setTimeout(go, 120);
  });
}

/**
 * Runs for as long as a program lives: once for each animation frame the gate is told of the frame (it
 * hands over at most one batch for each block between two of them), and each block that nobody is
 * inside does one piece of getting ready. The frame of the block the visitor is inside is told by
 * its own `update`, which has the visitor's place.
 */
async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (running.size > 0) {
      await nextFrame();
      if (!told && runtime) runtime.frame((frames += 1), null, new Float32Array(TICK.LENGTH));
      told = false;
      for (const one of [...running.values()]) one.frame();
    }
  } finally {
    pumping = false;
  }
}

function theRuntime(renderer: THREE.WebGPURenderer): RuntimeHost {
  if (runtime) return runtime;
  const backend = (renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
  runtime = createRuntimeHost({ ...LIMITS }, backend);
  runtime.onbatch = (batch: Batch) => running.get(batch.host)?.batch(batch);
  runtime.onended = (host: string, why: string, message: string) => running.get(host)?.ended(why, message);
  return runtime;
}

const line = (text: string): string => String(text).split('\n')[0].slice(0, LINE_CHARS);

/** What the gate holds a host's program to account for right now (./wire Held), or null if none runs. For the author's tools and the tests. */
export function heldFor(host: string): Held | null {
  return counted.get(host) ?? null;
}

/**
 * A program behind the wall, as `sandboxedProgram` gives it: the seam's `Program`, and a way to give
 * up one that is still starting, which the seam does not have. `stop` closes the sandbox and fails
 * the `create` that waits; on a program that is ready it does nothing (its interior's `dispose` ends it).
 */
export interface SandboxedProgram extends Program {
  stop(): void;
}

/**
 * A program that runs behind the wall, as the seam takes one (Program in ../systems/Interiors). size is the
 * block's box in metres along x, y, z, and the interior's frame is the box's.
 *
 * `host` is the peer the block is hosted by and `owner` the identity it belongs to: the sandbox is
 * kept by the first and the crash guard keeps its mark by the second. `create` resolves once the
 * program's `init` has returned, everything it sent is made and has been through the warm pass. It
 * fails, with an Error that says why, when `init` throws, when the guard skips the owner for now, when
 * the sandbox is ended for cause, when `init` has not returned after a minute, and when the program
 * goes on changing what it shows so that its picture is never ready (`restless` in ./scene).
 */
export function sandboxedProgram(files: ProgramFiles, host: string, owner: string, size: [number, number, number]): SandboxedProgram {
  const [sizeX, sizeY, sizeZ] = size;
  /** Gives up the `create` that waits, if one does. */
  let giveUp: (() => void) | null = null;
  return {
    stop() {
      giveUp?.();
    },
    create(page: InteriorHost): Promise<Interior> {
      if (running.has(host)) return Promise.reject(new Error('this block’s program is running already'));
      const { renderer } = page;
      const sandbox = theRuntime(renderer);
      const dev = import.meta.env.DEV;
      const name = `block ${owner.slice(0, 8)}`;

      /** What the page refused or could not do: down to the program for its author's tools, and to the console here. */
      const report = (kind: ReportKind, about: number, message: string): void => {
        if (dev) console.warn(`${name}: ${kind}${about ? ` (${about})` : ''}: ${message}`);
        if (alive) sandbox.report(host, kind, about, message);
      };

      let alive = true;
      let entered = false;
      let built = false;
      let ready = false;
      /** True once the sandbox was opened: only then is there one to close. */
      let opened = false;
      /** Why the sandbox is no more, once it is not. */
      let ended: Error | null = null;
      let settle: { resolve(interior: Interior): void; reject(error: Error): void } | null = null;
      const startedAt = performance.now();

      const scene = createInteriorScene(renderer, report);
      const mirror = createMirror({ buildMaterial, buildUniform, special: scene.special, other: (item: Item) => scene.other(item), report });
      scene.attach(mirror);

      // The interior is got ready from where a visitor comes in: the middle of the +Z wall, looking in.
      const from = new THREE.PerspectiveCamera();
      from.position.set(0, Math.min(EYE_HEIGHT, sizeY / 2), sizeZ / 2);
      from.updateMatrixWorld(true);
      const lens = (): void => {
        const { camera } = page;
        if (from.fov === camera.fov && from.aspect === camera.aspect && from.near === camera.near && from.far === camera.far) return;
        from.fov = camera.fov;
        from.aspect = camera.aspect;
        from.near = camera.near;
        from.far = camera.far;
        from.updateProjectionMatrix();
      };

      /** Closes the sandbox and frees everything. Safe to call twice. */
      const free = (): void => {
        if (!alive) return;
        alive = false;
        if (entered) {
          entered = false;
          try {
            scene.leave();
          } catch (error) {
            console.error(`${name}: failed as the visitor left`, error);
          }
        }
        running.delete(host);
        counted.delete(host);
        if (opened) sandbox.close(host);
        scene.dispose();
        mirror.dispose();
      };

      const fail = (error: Error): void => {
        ended ??= error;
        // Before the interior is handed over, nobody else would free it.
        if (!ready) free();
        settle?.reject(error);
        settle = null;
        giveUp = null;
      };
      giveUp = () => fail(new Error('its program was given up before it was ready'));

      // The tick's floats, and what they are made from.
      const head = new THREE.Vector3();
      const turn = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      const feet = new THREE.Vector3();
      const last = new THREE.Vector3();
      let moved = false;

      const interior: Interior = {
        // The scene's own THREE.Scene: the mirror's root hangs in it since `attach`.
        scene: mirror.root.parent as THREE.Scene,

        update(_time, delta) {
          // A sandbox that was ended has no program to go on with: the page takes the visitor back to the world.
          if (ended) throw ended;
          if (!alive || !entered) return;
          const { camera } = page;
          camera.updateWorldMatrix(true, false);
          camera.matrixWorld.decompose(head, turn, scale);
          // Nothing outside the box goes down.
          head.set(
            Math.min(sizeX / 2, Math.max(-sizeX / 2, head.x)),
            Math.min(sizeY, Math.max(0, head.y)),
            Math.min(sizeZ / 2, Math.max(-sizeZ / 2, head.z)),
          );
          feet.set(head.x, 0, head.z);
          const seconds = Math.min(0.1, Math.max(0, Number.isFinite(delta) ? delta : 0));
          const f = new Float32Array(TICK.LENGTH);
          f[TICK.TIME] = (performance.now() - startedAt) / 1000;
          f[TICK.DELTA] = seconds;
          feet.toArray(f, TICK.FEET);
          if (moved && seconds > 0) {
            f[TICK.VELOCITY] = (feet.x - last.x) / seconds;
            f[TICK.VELOCITY + 2] = (feet.z - last.z) / seconds;
          }
          last.copy(feet);
          moved = true;
          head.toArray(f, TICK.HEAD);
          turn.toArray(f, TICK.HEAD_ROTATION);
          // The page walks its visitor on the floor: nothing here knows of a jump or a fall.
          f[TICK.GROUNDED] = 1;
          told = true;
          sandbox.frame((frames += 1), host, f);
        },

        render() {
          return scene.render(page.camera);
        },

        resize(width, height, pixelRatio) {
          scene.resize(width, height, pixelRatio);
        },

        enter() {
          if (!alive || entered) return;
          entered = true;
          moved = false;
          scene.enter();
          sandbox.enter(host);
        },

        leave() {
          if (!alive || !entered) return;
          entered = false;
          scene.leave();
          sandbox.leave(host);
        },

        dispose: free,
      };

      running.set(host, {
        batch(batch) {
          if (!alive) return;
          counted.set(host, batch.held);
          // Made in the order sent: the things, then where they stand.
          try {
            if (batch.items.length > 0) mirror.apply(batch.items);
            if (batch.state) mirror.applyState(batch.state);
          } catch (error) {
            // What passed the gate is to be makeable: this is a fault of the page's own.
            console.error(`${name}: the page could not make what its program sent`, error);
          }
          if (dev) {
            for (const log of batch.logs) (log.level === 2 ? console.error : log.level === 1 ? console.warn : console.log)(`${name}: ${log.text}`);
            for (const one of batch.reports) console.warn(`${name}: ${one.kind}${one.about ? ` (${one.about})` : ''}: ${one.message}`);
            for (const one of batch.fails) console.error(`${name}: ${one.kind}: ${one.message}${one.file ? ` (${one.file}:${one.line ?? 0}:${one.column ?? 0})` : ''}`);
          }
          const failed = batch.fails[0];
          if (failed && !built && !batch.built) {
            fail(new Error(`its program failed as it started: ${line(failed.message)}`));
            return;
          }
          if (batch.built && !built) {
            built = true;
            // From here on the picture is to come to rest (see `restless`).
            scene.started();
          }
          const said = failed ? `failed: ${line(failed.message)}` : batch.logs.length > 0 ? line(batch.logs[batch.logs.length - 1].text) : '';
          if (!ready) page.report(said || (built ? 'getting the picture ready' : `modelling, ${batch.held.objects} things`));
        },

        ended(why, message) {
          if (dev) console.error(`${name}: its sandbox was ended (${why}): ${message}`);
          fail(new Error(`its program was ended (${why}): ${line(message)}`));
        },

        frame() {
          if (!alive) return;
          if (!built && performance.now() - startedAt > START_SECONDS * 1000) {
            fail(new Error(`its program was not ready after ${START_SECONDS} seconds`));
            return;
          }
          // Inside, the picture itself lets what is new join, one material a frame (see ./scene).
          if (entered) return;
          lens();
          try {
            scene.warmStep(from);
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
            return;
          }
          if (!ready && built && scene.warm) {
            ready = true;
            giveUp = null;
            page.report('ready');
            settle?.resolve(interior);
            settle = null;
          } else if (!ready && scene.restless) {
            fail(new Error('its picture was never ready: its program keeps changing its lights, its fog, its environment or its things'));
          }
        },
      });

      return new Promise<Interior>((resolve, reject) => {
        settle = { resolve, reject };
        page.report('starting');
        try {
          // The files' buffers are moved into the sandbox, and the page may ask for this program again.
          opened = sandbox.open(host, owner, { main: files.main, files: files.files.map(([path, bytes]: [string, Uint8Array]): [string, Uint8Array] => [path, bytes.slice()]) }, size);
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        if (!opened) {
          fail(new Error('its program is skipped for now: it ended a tab not long ago, or another tab is still getting it ready'));
          return;
        }
        void pump();
      });
    },
  };
}
