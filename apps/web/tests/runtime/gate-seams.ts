// The page of gate.mjs's case `seams`: one program through engine/sandbox/program.ts as the page uses
// it, with every real part (the real worker script with ./inside/app.js, the real frame, the real
// gate, the mirror, the scene), and with the two seams in the test's hands: hooks that write down
// what they are handed, and `net` and `act` to say what the other end of the block and the visitor
// would. Nothing here is a network: the test plays the block's host.
//
// It shows that a visitor's copy of a program and the page speak one wire through the gate: what an
// honest program sends, shares and declares arrives at the hooks whole and in order, what the page
// passes down arrives in the program, and nothing of it is a breach or is reported.
//
// The same page serves gate.mjs's case `alone`: the three calls of engine/sandbox/program.ts that
// reach a block's outside (`sandboxedProgram` with the phase asked for, `runOutside` and `place`),
// each with a program the test writes, again with every real part.

import * as THREE from 'three/webgpu';
import { settled } from 'mv-engine/sandbox/guard';
import { NoInside, place, runOutside, sandboxedProgram, withPeople } from 'mv-engine/sandbox/program';
import type { Outside } from 'mv-engine/sandbox/program';
import { HAND, PLAYER, TICK } from 'mv-engine/sandbox/wire';
import type { NetDown, RawMesh } from 'mv-engine/sandbox/wire';
import type { Interior } from 'mv-engine/systems/Interiors';
import type { Asked } from 'mv-engine/sandbox/control';

const PROGRAM = `
import * as THREE from 'three';
import { scene, world, app, action } from 'mv';
const lever = new THREE.Object3D();
const near = (list) => list.map((value) => Math.round(value * 100) / 100);
let pulls = 0;
export function outside(mesh, block) {
  mesh.box(0, 0.5, 0, block.size[0], 1, block.size[2], 0x8899aa);
}
export function init() {
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x336699 })));
  lever.position.set(1, 1, 2);
  scene.add(lever);
  action({ label: 'Pull the lever', at: lever, distance: 3, onTrigger() { pulls += 1; app.send('pulled', { pulls, me: world.me }); } });
  action({ label: 'never shown', at: [0, 0, 0], onTrigger() {} }).remove();
  app.send('early', 'held until the welcome');
  app.on('state', (keys) => app.send('saw', { keys, door: app.state.door, me: world.me }));
  app.on('who', () => app.send('players', world.players().map((p) => ({ id: p.id, feet: near(p.position), head: near(p.head.position), hands: p.hands.map((hand) => hand && near(hand.position)) }))));
  app.on('enter', (id) => app.send('entered', id));
  app.on('leave', (id) => app.send('left', id));
  app.on('move', () => { lever.position.x = -2; });
  app.on('flood', () => { let sent = 0; for (let n = 0; n < 100; n += 1) if (app.send('flood', n)) sent += 1; console.log('flood: app.send gave true ' + sent + ' times'); });
}
`;

const SIZE: [number, number, number] = [10, 4, 10];
const sends: { name: string; json: string; to: number }[] = [];
const shares: unknown[] = [];
const acts: unknown[] = [];
/** Every call of a hook, as its kind and how many things it brought. */
const calls: string[] = [];
let others: Float32Array | null = null;
let asked = 0;
/** What became of the program's start, in order: its outside as `onOutside` heard it, and that `create` settled. */
const phases: string[] = [];

/** A mesh as JSON can carry it whole. */
const whole = (mesh: RawMesh): { vertices: number; triangles: number; bytes: number[] } => ({ vertices: mesh.vertices, triangles: mesh.triangles, bytes: Array.from(new Uint8Array(mesh.buffer)) });
/** An `Outside` as JSON can carry it: a drawn one with every byte of its two meshes. */
const told = (outside: Outside): unknown => (outside.state === 'drawn' ? { state: 'drawn', raw: whole(outside.raw), placed: whole(outside.placed), two: outside.raw.buffer !== outside.placed.buffer } : outside);
/** The files of a program the test wrote: one text is its main.js, several are files by their paths. */
const filesOf = (source: string | Record<string, string>): { main: string; files: [string, Uint8Array][] } => ({
  main: 'main.js',
  files: Object.entries(typeof source === 'string' ? { 'main.js': source } : source).map(([path, text]): [string, Uint8Array] => [path, new TextEncoder().encode(text)]),
});

const program = sandboxedProgram(
  { files: { main: 'main.js', files: [['main.js', new TextEncoder().encode(PROGRAM)]] }, name: new Uint8Array(32), host: 'e0'.repeat(32), owner: 'f0'.repeat(32), size: SIZE },
  {
    outside: true,
    onOutside(outside) {
      phases.push(`outside ${outside.state}${outside.state === 'drawn' ? ` ${outside.placed.vertices} ${outside.placed.triangles}` : ''}`);
    },
    hooks: {
      sends(list) {
        calls.push(`sends ${list.length}`);
        sends.push(...list);
      },
      share(patch) {
        calls.push('share');
        shares.push(patch);
      },
      acts(items) {
        calls.push(`acts ${items.length}`);
        acts.push(...items.map((item) => ({ ...item })));
      },
    },
    people: () => {
      asked += 1;
      return others;
    },
  },
);

interface Person { id: number; feet?: number[]; head?: number[]; rotation?: number[]; left?: { position: number[]; rotation?: number[] } | null; right?: { position: number[]; rotation?: number[] } | null }

/** People as `PLAYER` records, one after the other. Nothing here holds them to anything. */
function records(list: Person[]): Float32Array {
  const f = new Float32Array(list.length * PLAYER.LENGTH);
  list.forEach((one, n) => {
    const at = n * PLAYER.LENGTH;
    f[at + PLAYER.ID] = one.id;
    f.set(one.feet ?? [0, 0, 0], at + PLAYER.POSITION);
    f.set(one.head ?? [0, 1.6, 0], at + PLAYER.HEAD);
    f.set(one.rotation ?? [0, 0, 0, 1], at + PLAYER.HEAD_ROTATION);
    for (const [hand, from] of [[one.left, at + PLAYER.LEFT], [one.right, at + PLAYER.RIGHT]] as const) {
      if (!hand) continue;
      f[from + HAND.TRACKED] = 1;
      f.set(hand.position, from + HAND.POSITION);
      f.set(hand.rotation ?? [0, 0, 0, 1], from + HAND.ROTATION);
    }
  });
  return f;
}

/** The people of a tick as plain values. */
function read(f: Float32Array): unknown {
  const list = [];
  const hand = (at: number) => (f[at + HAND.TRACKED] > 0.5 ? { position: Array.from(f.subarray(at + HAND.POSITION, at + HAND.POSITION + 3)), rotation: Array.from(f.subarray(at + HAND.ROTATION, at + HAND.ROTATION + 4)) } : null);
  for (let n = 0; f.length > TICK.OTHERS && n < f[TICK.OTHERS]; n += 1) {
    const at = TICK.OTHERS + 1 + n * PLAYER.LENGTH;
    list.push({
      id: f[at + PLAYER.ID], feet: Array.from(f.subarray(at + PLAYER.POSITION, at + PLAYER.POSITION + 3)), head: Array.from(f.subarray(at + PLAYER.HEAD, at + PLAYER.HEAD + 3)),
      rotation: Array.from(f.subarray(at + PLAYER.HEAD_ROTATION, at + PLAYER.HEAD_ROTATION + 4)), left: hand(at + PLAYER.LEFT), right: hand(at + PLAYER.RIGHT),
    });
  }
  return { floats: f.length, count: f.length > TICK.OTHERS ? f[TICK.OTHERS] : 0, list, time: f[TICK.TIME] };
}

const renderer = new THREE.WebGPURenderer({ antialias: false, alpha: false });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setSize(640, 360);
document.body.appendChild(renderer.domElement);
const camera = new THREE.PerspectiveCamera(70, 640 / 360, 0.05, 2000);
/** The visitor's own head and feet, which a program is told of. The camera stands elsewhere, so that a tick that told of the camera would show. */
const eye = new THREE.Object3D();
eye.position.set(0, 1.6, 0);
const feet = new THREE.Vector3();
camera.position.set(0, 3, 1);
const outside = new THREE.Scene();
let interior: Interior | null = null;
let entered = false;
let drawing = false;
const errors: string[] = [];
let last = performance.now();

/** The renderer is got ready once, by whoever needs it first. */
let initing: Promise<unknown> | undefined;

(window as unknown as { seams: unknown }).seams = {
  /**
   * `runOutside` for a program the test wrote. `start` names the block: its host and owner (64
   * characters each), the name of the version as plain numbers, and its box. Gives what came of it
   * as JSON can carry it, how long it took, and whether the promise was rejected, which it never may be.
   */
  async alone(source: string | Record<string, string>, start: { host: string; owner: string; name?: number[]; size?: [number, number, number] }): Promise<unknown> {
    await settled;
    const from = performance.now();
    try {
      const { outside, inside } = await runOutside({ files: filesOf(source), name: Uint8Array.from(start.name ?? new Array(32).fill(0)), host: start.host, owner: start.owner, size: start.size ?? SIZE }, 'webgpu');
      return { rejected: false, outside: told(outside), inside, ms: performance.now() - from };
    } catch (error) {
      return { rejected: true, error: String(error) };
    }
  },
  /**
   * `sandboxedProgram` and its `create` for a program the test wrote, with the outside phase asked
   * for or not. Gives how `create` settled ('ready', or the error's class and message) and, in order,
   * what `onOutside` heard and that `create` settled. An interior that was made is freed at once.
   * With `stopAfter` the program is given up (`stop`) that many milliseconds after its `create` was
   * called, or, with 'heard', a moment after `onOutside` was. `ms` is how long `create` took to settle.
   */
  async whole(source: string | Record<string, string>, start: { host: string; owner: string; name?: number[]; size?: [number, number, number] }, outside: boolean, stopAfter?: number | 'heard'): Promise<unknown> {
    await settled;
    await (initing ??= renderer.init());
    const order: string[] = [];
    const heard: unknown[] = [];
    const from = performance.now();
    const made = sandboxedProgram(
      { files: filesOf(source), name: Uint8Array.from(start.name ?? new Array(32).fill(0)), host: start.host, owner: start.owner, size: start.size ?? SIZE },
      {
        outside,
        onOutside(one) {
          order.push('outside');
          heard.push(told(one));
          if (stopAfter === 'heard') setTimeout(() => made.stop(), 100);
        },
        hooks: { sends() {}, share() {}, acts() {} },
      },
    );
    let result: string;
    try {
      const creating = made.create({ renderer, camera, eye, feet, report() {} });
      if (typeof stopAfter === 'number') setTimeout(() => made.stop(), stopAfter);
      const got = await creating;
      order.push('created');
      result = 'ready';
      got.dispose();
    } catch (error) {
      order.push('failed');
      result = `${error instanceof NoInside ? 'NoInside' : 'Error'}: ${(error as Error).message}`;
    }
    return { result, order, heard, ms: performance.now() - from };
  },
  /**
   * Runs a program and plays the page that gives it its visitor: each of `steps` is a name, how long it
   * takes in milliseconds, and what is given while it lasts: `keys` that are down, or that the visitor is
   * `refused`. In a step named `leave` the visitor is outside, and the next step lets them in again.
   * The visitor stands where the program asks. Gives, for each frame, its step, its time, what was asked
   * and whether the program was silent.
   */
  async steered(source: string, steps: [name: string, ms: number, given?: { keys?: string[]; refused?: boolean }][], start: { host: string; owner: string; size: [number, number, number] }): Promise<unknown> {
    await settled;
    await (initing ??= renderer.init());
    const frames: { step: string; at: number; asked: Asked | null; silent: boolean }[] = [];
    const wrong: string[] = [];
    const made = sandboxedProgram({ files: filesOf(source), name: new Uint8Array(32), ...start }, { outside: false, onOutside() {}, hooks: { sends() {}, share() {}, acts() {} } });
    const head = new THREE.Object3D();
    const ground = new THREE.Vector3();
    const interior = await made.create({ renderer, camera, eye: head, feet: ground, report() {} });
    let inside = false;
    let before = performance.now();
    for (const [step, ms, given] of steps) {
      if (inside !== (step !== 'leave')) {
        inside = !inside;
        if (inside) interior.enter();
        else interior.leave();
      }
      for (const until = performance.now() + ms; performance.now() < until; ) {
        await new Promise(requestAnimationFrame);
        const now = performance.now();
        const asked = interior.asked();
        frames.push({ step, at: now, asked: structuredClone(asked), silent: interior.silent() });
        if (!inside) continue;
        if (asked) ground.fromArray(asked.player.position);
        head.position.copy(ground).setY(ground.y + 1.6);
        interior.give({ held: given?.refused ? 2 : asked && !interior.silent() ? 1 : 0, move: [0, 0], keys: new Set(given?.keys) });
        try {
          interior.update(now / 1000, (now - before) / 1000);
        } catch (error) {
          wrong.push(String(error));
        }
        before = now;
      }
    }
    interior.dispose();
    return { frames, errors: wrong };
  },
  /**
   * `place` for a mesh the test kept, as plain numbers. Gives what came of it, whether the `raw` of a
   * drawn answer is the very mesh that was handed in, and whether its buffer is still the caller's.
   * With `moved` the mesh's buffer is moved away first, so that it cannot be copied to the gate.
   */
  async place(mesh: { vertices: number; triangles: number; bytes: number[] }, size: [number, number, number], moved?: boolean): Promise<unknown> {
    const raw: RawMesh = { vertices: mesh.vertices, triangles: mesh.triangles, buffer: Uint8Array.from(mesh.bytes).buffer };
    if (moved) structuredClone(raw.buffer, { transfer: [raw.buffer] });
    const from = performance.now();
    try {
      const outside = await place(raw, size);
      return { rejected: false, outside: told(outside), same: outside.state === 'drawn' && outside.raw === raw, kept: raw.buffer.byteLength === mesh.bytes.length, ms: performance.now() - from };
    } catch (error) {
      return { rejected: true, error: String(error) };
    }
  },
  async start(): Promise<string> {
    await settled;
    await (initing ??= renderer.init());
    renderer.setAnimationLoop((ms: number) => {
      const now = performance.now();
      const delta = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!entered || !interior) return void renderer.render(outside, camera);
      if (drawing) return;
      try {
        interior.update(ms / 1000, delta);
        const picture = interior.render();
        if (picture) {
          drawing = true;
          picture.then(() => (drawing = false), (error: unknown) => { drawing = false; errors.push(String(error)); });
        }
      } catch (error) {
        errors.push(String(error));
      }
    });
    try {
      interior = await program.create({ renderer, camera, eye, feet, report() {} });
      phases.push('created');
      interior.resize(640, 360, 1);
      return 'ready';
    } catch (error) {
      return String(error);
    }
  },
  enter() {
    interior!.enter();
    entered = true;
  },
  leave() {
    entered = false;
    interior!.leave();
  },
  dispose() {
    entered = false;
    interior?.dispose();
    interior = null;
  },
  net: (down: unknown) => program.net(down as NetDown),
  act: (id: unknown) => program.act(id as number),
  /** Who else is inside the box from now on: a list of people, or null for nobody. */
  people(list: Person[] | null): void {
    others = list === null ? null : records(list);
  },
  seen: () => ({ sends: sends.slice(), shares: shares.slice(), acts: acts.slice(), calls: calls.slice(), phases: phases.slice(), asked, errors: errors.slice() }),
  /** What `withPeople` makes of these people for a box of this size, on a tick whose time is 7. */
  held(list: Person[] | null, size: [number, number, number], floats?: number): unknown {
    const local = new Float32Array(TICK.LENGTH);
    local[TICK.TIME] = 7;
    const given = list === null ? null : floats === undefined ? records(list) : records(list).subarray(0, floats);
    const f = withPeople(local, given, size);
    return { ...(read(f) as object), same: f === local };
  },
  frames: () => document.querySelectorAll('iframe').length,
};
