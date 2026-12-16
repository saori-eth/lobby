// The inside of a block that has a program: once the visitor has stepped through the wall, the block
// is the world.
//
// A program makes a whole scene of its own and says how it is drawn: its sky, its lights and shadows,
// its fog, its tone mapping and bloom. Inside the block the page draws that in place of the world (no
// grid, no sky, no other blocks), and outside none of it. The picture is drawn from where the visitor's camera
// is (./Player), placed in the block's frame every frame, so walking and looking never wait on a program.
// What the program is told of them is their own head, wherever the camera is.
//
// THE PICTURE changes where the person goes through a side of the block's box, by the one point of them that
// the camera turns about (`Player.pivot`). So the side of a wall they are on, the side the camera is kept on
// and what is drawn are always the same.
//
// A visitor inside is the street player, who walks, jumps, flies and looks as outside, unless the program has
// it that nobody flies (`Interior.flies`), or the program's player. A program asks to hold its visitor and
// says where they stand, which way they face and what the picture is drawn from (`Interior.asked`), and the
// page does that for as long as the program asks and answers, the visitor is inside and they have not asked
// for themselves back. Then they are the street player again at once, where the program left them. What is
// asked is held to the block's box here once more, whatever the gate did with it: only half a metre past a
// wall is allowed, which lets a program walk its visitor out. Holding is a claim on the visitor's keys and on
// the view (`Controls.bind`) that is above their own: the picture goes from where it was to what the program
// asks for, and back, and is never cut.
//
// A block's program never runs as page code and never holds the renderer. It runs behind the wall, and
// what the page draws is its own mirror of the program's scene: three objects the page made itself
// (../sandbox/program).
//
// `Interior` is the seam. This file knows how the page keeps an interior, when it steps in and out,
// and how a frame of it is drawn. It does not know how a program is run or how its scene is mirrored,
// nor which block has a program worth running: ./Programs decides that, for the programs the blocks'
// hosts serve, and hands each one here (`hold`) as something that makes an `Interior`. What stands
// behind `Interior` is always that mirror.
//
// THE WALL of a block is open, and one walks through it, once the block's inside is ready or if it has none,
// and its top with it. Until then it stops the visitor, and the page says why beside it: `Programs.closed`
// decides whether a block is closed and has the words, ./Physics has it in the way of the visitor's body, and
// here is only the saying. It holds the rig, which the visitor steers. It does not hold a head that leans
// over from there, nor a rig that a program places. Nobody is ever moved by it: whoever stands in a box when
// it closes goes about in it and out. The other people's avatars are where their own pages have them.
//
// THE PEOPLE who are in the block's box are drawn inside with their ordinary avatars, the visitor themselves
// among them while they see themselves from behind. They are the page's (`Avatars.gather`) and stand in the
// scene beside the mirror of the program's scene, not in it: no program reaches them, and they cost it
// nothing. A program that draws people itself turns that off, and then the others it knows are not shown;
// whom its host has not named to it, it cannot draw, so the page goes on doing that. The visitor is always
// the page's to draw, but for while the program holds them.

import * as THREE from 'three/webgpu';
import type { Avatar } from '../avatar/avatar';
import { System } from '../core/System';
import { outside } from '../lib/boxes';
import type { Box } from '../lib/boxes';
import { ControlPriorities } from '../lib/control-priorities';
import { JUMP_HEIGHT, PLAYER, STREET } from '../player/PlayerBody';
import type { Asked, Given } from '../sandbox/control';
import { CTL_FOV, EXIT_MARGIN, PLAYER_HEADROOM } from '../sandbox/wire';
import { spareAvatar } from './Avatars';
import type { BlockInfo } from './Blocks';
import type { ControlBinding } from './Controls';

/**
 * What the page gives an interior to draw with. None of it reaches the block's program: the program is
 * behind the wall, and what holds these is the page's own code that mirrors its scene.
 */
export interface InteriorHost {
  /**
   * The page's renderer, ready to draw. The world draws with it, in a linear output colour space,
   * without tone mapping and without shadow maps (see ./Graphics), also while `create` runs. What an
   * interior must change on it, it changes in `enter` and puts back in `leave`.
   */
  renderer: THREE.WebGPURenderer;
  /**
   * What the picture is drawn from, in the interior's frame: the visitor's camera, or the program's own view
   * while the program holds its visitor. The page moves it every frame and its projection follows the
   * window. It has no parent. The interior draws with it and never moves it.
   */
  camera: THREE.PerspectiveCamera;
  /**
   * The visitor's own head in the interior's frame, wherever the picture is drawn from. Its rotation is
   * the visitor's look, which the mouse turns also while the program holds them. The page moves it every
   * frame. It has no parent.
   */
  eye: THREE.Object3D;
  /** Where the visitor stands, in the interior's frame. The page moves it every frame. */
  feet: THREE.Vector3;
  /**
   * A person who is nobody, drawn as people are inside: `create` has the renderer build what they are
   * drawn with, so that the first to come inside costs no long frame. Left out where nobody can come.
   */
  spare?: THREE.Object3D;
  /** One short line for the panel about how far `create` has come. */
  report(text: string): void;
}

/**
 * A block's interior: the page's own mirror of the scene the block's program makes behind the wall, and
 * what draws it. Its frame is the block's box: metres, +Y up, the origin in the middle of the box's
 * floor, the axes the world's.
 */
export interface Interior {
  /** Everything that is drawn inside: three objects the page made itself from what the program sent. */
  scene: THREE.Scene;
  /** Where the page hangs the people inside, in the interior's frame. */
  people: THREE.Object3D;
  /** The part of `people` for the others the program knows. Whether these are shown is the program's to say, since it may draw them itself. */
  known: THREE.Object3D;
  /** Whether the visitor may fly inside, which is the program's to say. */
  readonly flies: boolean;
  /** Once a frame while the visitor is inside, before `render`. Both in seconds. */
  update(time: number, delta: number): void;
  /** Draws one picture to the canvas with the host's camera. */
  render(): void | Promise<void>;
  /** The canvas changed: its size in CSS pixels and how many device pixels one of them is. */
  resize(width: number, height: number, pixelRatio: number): void;
  /** The visitor stepped in: take what must change on the renderer, start sound. */
  enter(): void;
  /** The visitor stepped out: put the renderer back exactly, stop sound. */
  leave(): void;
  /**
   * What the program is told of its visitor's keys, of whether they stand on something and whether it holds
   * them, from the next `update` on. The values are copied. Until it is called, and again after every `enter` and `leave`, the program
   * is told of nothing.
   */
  give(given: Given): void;
  /**
   * Where the program asks to have its visitor and what the picture is drawn from, as it passed the gate,
   * or null: it asks for nothing, the visitor is outside, or its sandbox is no more. It is written over at
   * the program's next answer: read it, do not keep it.
   */
  asked(): Asked | null;
  /** Whether the program has left ticks unanswered for too long (`CONTROL_SILENCE_MS` of the page's frames). False again when it answers. */
  silent(): boolean;
  /** Ends the block's program and frees everything. */
  dispose(): void;
}

/**
 * A block's program as the page holds it: something that can be started, and never code the page runs.
 * `create` starts the program behind the wall and answers once the program has done its modelling, the
 * page has mirrored it, and the renderer has built everything the mirror is drawn with, so the first
 * picture after `enter` does not stall. That may take seconds. It fails when the program does.
 */
export interface Program {
  /** Starts the program, with `host` to draw with, and answers with its interior once that is ready to be drawn. */
  create(host: InteriorHost): Promise<Interior>;
}

/**
 * What `Interiors.hold` is handed for a block: the block's program as something that makes its
 * interior, by whoever runs programs (./Programs).
 */
export interface InteriorSource {
  /**
   * Starts the program, with `host` to draw with, as `Program.create` does. It answers with the
   * interior once that is ready to be drawn, or with null if the program has no inside, which is no
   * mistake: the block is then held no longer, and nothing is said of it. It fails when the program does.
   */
  create(host: InteriorHost): Promise<Interior | null>;
  /** Gives up a `create` that has not answered yet, and ends what it started. */
  stop(): void;
}

/** Where an interior stands: `create` runs, it waits to be stepped into, it is what is drawn, or it failed. */
export type InteriorState = 'starting' | 'ready' | 'entered' | 'failed';

/** How the interior of one block stands, for `Interiors.list`. */
export interface InteriorInfo {
  /** The peer that hosts the block, and the identity it belongs to, in hex. */
  host: string;
  owner: string;
  state: InteriorState;
  /** The program's last line of progress, or why it failed. */
  report: string;
}

/**
 * How far past a wall a program has to take the visitor it holds for them to be outside, in metres: one that
 * has them walk along its wall must not lose them there by a hair. It is less than `EXIT_MARGIN`
 * (../sandbox/wire), so that a program can walk its visitor out.
 */
const STEP = 0.3;

/** How high the inside of a low block reaches all the same, in metres: whoever jumps in it does not leave it. */
const LOWEST = PLAYER.height + JUMP_HEIGHT;

/**
 * How far from a closed block's wall, or above its roof, the page still says why it is closed, in metres: a
 * little farther than where the wall stops the visitor, so that the line does not come and go as they press
 * and let go.
 */
const SAID_M = PLAYER.radius + 1.2;

/**
 * How long an interior is kept after the visit to its block ended, in seconds. A visit ends when the
 * visitor walks some metres away or the node is lost for a moment, and a program takes seconds to get
 * ready again, so its interior outlives a walk around the corner.
 */
const LINGER_SECONDS = 30;

/**
 * The most device pixels to one CSS pixel while an interior is drawn. The world draws at up to 2 (see
 * ./Graphics), which its few flat things afford. An interior draws a whole scene several times over (a
 * reflection, its shadows, its bloom), and the street was made, and looked at, with at most 1.5. The
 * page lowers the renderer's ratio as the visitor steps in and puts it back as they step out.
 */
const INSIDE_PIXEL_RATIO = 1.5;

/** What an interior may change on the renderer between `enter` and `leave`, as it was before `enter`. */
interface RendererState {
  toneMapping: THREE.ToneMapping;
  toneMappingExposure: number;
  outputColorSpace: string;
  shadows: boolean;
  shadowType: THREE.ShadowMapType;
  target: THREE.RenderTarget | null;
  clearColor: THREE.Color;
  clearAlpha: number;
}

function readState(renderer: THREE.WebGPURenderer): RendererState {
  return {
    toneMapping: renderer.toneMapping,
    toneMappingExposure: renderer.toneMappingExposure,
    outputColorSpace: renderer.outputColorSpace,
    shadows: renderer.shadowMap.enabled,
    shadowType: renderer.shadowMap.type,
    target: renderer.getRenderTarget(),
    clearColor: renderer.getClearColor(new THREE.Color()),
    clearAlpha: renderer.getClearAlpha(),
  };
}

/** Puts the renderer back as `state` has it, and names what had to be put back. */
function writeState(renderer: THREE.WebGPURenderer, state: RendererState): string[] {
  const now = readState(renderer);
  const changed: string[] = [];
  if (now.toneMapping !== state.toneMapping) changed.push('toneMapping');
  if (now.toneMappingExposure !== state.toneMappingExposure) changed.push('toneMappingExposure');
  if (now.outputColorSpace !== state.outputColorSpace) changed.push('outputColorSpace');
  if (now.shadows !== state.shadows) changed.push('shadowMap.enabled');
  if (now.shadowType !== state.shadowType) changed.push('shadowMap.type');
  if (now.target !== state.target) changed.push('the render target');
  if (!now.clearColor.equals(state.clearColor) || now.clearAlpha !== state.clearAlpha) changed.push('the clear colour');
  if (changed.length === 0) return changed;
  renderer.toneMapping = state.toneMapping;
  renderer.toneMappingExposure = state.toneMappingExposure;
  renderer.outputColorSpace = state.outputColorSpace;
  renderer.shadowMap.enabled = state.shadows;
  renderer.shadowMap.type = state.shadowType;
  renderer.setRenderTarget(state.target);
  renderer.setClearColor(state.clearColor, state.clearAlpha);
  return changed;
}

/**
 * The most interiors that are kept although their blocks are not visited any more. The ones that
 * were left longest ago go first. A program behind the wall holds a frame, a worker and whatever
 * memory it took, and a walk along a street would otherwise leave one behind at every door for
 * `LINGER_SECONDS`.
 */
const MAX_LINGERING = 2;

/** One block's interior and how the page stands with it. */
interface Held {
  host: string;
  owner: string;
  /** What makes the interior, and what gives it up while it is still being made. */
  source: InteriorSource;
  state: InteriorState;
  report: string;
  /** Set once `create` has answered. */
  interior: Interior | undefined;
  /** What `InteriorHost` has under these names. */
  camera: THREE.PerspectiveCamera;
  eye: THREE.Object3D;
  feet: THREE.Vector3;
  spare: Avatar;
  /** Seconds since the block was last visited. */
  unvisited: number;
  /** False once the page has given the interior up while `create` still runs: it is disposed of when it arrives. */
  wanted: boolean;
  /** The renderer as it was before `enter`, while entered. */
  before: RendererState | undefined;
  /** The renderer's pixel ratio before the page lowered it for the interior, while entered and lowered. */
  ratio: number | undefined;
  /** A picture the interior is still drawing: no other is begun until it is done. */
  drawing: boolean;
}

/** How many times in one visit a program may fall silent while it holds its visitor. The last of them is a refusal. */
const MAX_SILENCES = 3;

/**
 * How the page stands with the visitor's body in the visit to a box of ground. It lasts until they have
 * left that ground, whatever becomes of the program meanwhile, so that a program that is started again
 * does not get back a visitor it was refused.
 */
interface Visit {
  /** The box, as it was when the visitor was last drawn inside it. */
  box: Pick<BlockInfo, 'min' | 'size'>;
  /** Whether a program has held the visitor in this visit. */
  steered: boolean;
  /** How many times a program fell silent while it held them. */
  silences: number;
  /** No program holds the visitor in this visit any more: they asked for themselves back, or there were too many silences. */
  refused: boolean;
}

/** The box of a block's inside. */
const raised = (box: Box): Box => (box.size.y < LOWEST ? { min: box.min, size: { ...box.size, y: LOWEST } } : box);

/** How the panel names the block of this owner, whose identity is in hex. */
const whose = (owner: string) => `${owner.slice(0, 8)}'s`;

/** What `Interiors` emits. */
export interface InteriorsEvents {
  /**
   * The panel's line about interiors, whenever there is something new to say and not in every tick:
   * the interior the visitor is in or the one being got ready, before any other.
   */
  said: [text: string];
  /**
   * Why the closed block whose wall the visitor is at, or in whose box they stand, lets nobody in, in the
   * page's own words, and empty once there is no such block: whenever that changes.
   */
  closed: [why: string];
  /**
   * The interior of the block `host` hosts is held no longer, for whatever cause: it was asked to be
   * dropped, its block went or changed hands, it was not visited for too long, or its program has no
   * inside. Its program has been ended. It comes once for each `hold`.
   */
  dropped: [host: string];
  /** A program began to hold the visitor (true), or they have themselves back (false), for whatever cause. */
  steered: [on: boolean];
}

const { clamp } = THREE.MathUtils;

/**
 * The interiors as a system: it keeps the interior of every block it was handed a program for
 * (`hold`), for as long as the block is visited and a while longer, and in every tick's
 * `postLateUpdate`, when everything else of the tick is done, draws the one the visitor is inside in
 * place of the world. In every tick's `update`, after `controls` has moved the rig, it stands the rig
 * where the program asks, if that holds the visitor: before anything reads the rig for the pose.
 */
export class Interiors extends System<InteriorsEvents> {
  /** The interior of every block that has one, by the block's host. */
  readonly #held = new Map<string, Held>();

  /**
   * What the panel says of a visited block whose program the renderer cannot draw, when no interior is
   * held. It is empty until there is such a block.
   */
  #undrawn = '';

  /** The visit to the ground the visitor is on, once they were drawn inside an interior there. */
  #visit: Visit | null = null;

  /** What `closed` last said. */
  #closed = '';

  /** The claim of whichever program holds the visitor: while it writes a view, all they press is the program's. */
  #control!: ControlBinding;

  /** Scratch of `#stand`: where the visitor stood before. */
  readonly #was = new THREE.Vector3();

  /** Scratch of `#place`: what takes the world's frame to an interior's, and the scale `decompose` hands back, which nothing reads. */
  readonly #toInterior = new THREE.Matrix4();
  readonly #scale = new THREE.Vector3();

  /** Begins to listen for the window changing its size, which every held interior is then given, and for the visitor asking for themselves back. */
  start(): void {
    const steering = () => this.steering;
    this.#control = this.world.controls.bind({ priority: ControlPriorities.PROGRAM, onKeyDown: steering, onZoom: steering });
    this.world.controls.on('back', () => {
      // Also when the program holds them no longer: one that lets go and takes by turns must not be missed by an Esc in between.
      if (!this.#visit?.steered) return;
      this.#visit.refused = true;
      this.#steer(false);
    });
    // The renderer has its new size when this is heard (see `GraphicsEvents` in ./Graphics).
    this.world.graphics.on('resize', (width, height) => this.#resized(width, height));
  }

  /** Whether the program of the entered interior holds the visitor in this tick. */
  get steering(): boolean {
    return this.#control.camera.write;
  }

  /** The host of the block whose inside is the picture, if one is. */
  get drawn(): string | undefined {
    return this.#entered()?.host;
  }

  /** Whether the visitor may fly where they are: everywhere but inside a block that has it otherwise. */
  get flies(): boolean {
    return this.#entered()?.interior?.flies ?? true;
  }

  /** What is known of each interior. For a test or the console. */
  list(): InteriorInfo[] {
    return [...this.#held.values()].map(({ host, owner, state, report }) => ({ host, owner, state, report }));
  }

  /** The interior of this host's block once it is ready. For a test or the console. */
  of(host: string): Interior | undefined {
    return this.#held.get(host)?.interior;
  }

  /** The box whose sides the camera stays on one side of, and at which the picture changes if the block has an inside that is ready: its own, or a higher one for the inside of a low block. */
  box(block: BlockInfo): Box {
    const state = this.state(block.host);
    return state === 'ready' || state === 'entered' ? raised(block) : block;
  }

  /** Where the interior of this host's block stands, if one is held. */
  state(host: string): InteriorState | undefined {
    return this.#held.get(host)?.state;
  }

  /** Whether an interior is held for the block `host` hosts, in whatever state. */
  holds(host: string): boolean {
    return this.#held.has(host);
  }

  /**
   * Begins to hold the interior of `block`, which `source` makes: it is `starting` until `create` has
   * answered. An interior that is held for the same host is dropped first. Whoever calls this has
   * decided that the block's program is to run now, and for a renderer that can draw an interior.
   */
  hold(block: BlockInfo, source: InteriorSource): void {
    const held = this.#held.get(block.host);
    if (held) this.#drop(held);
    this.#begin(block, source);
  }

  /** Gives up the interior of the block `host` hosts, if one is held, and ends its program. Emits `dropped`. */
  drop(host: string): void {
    const held = this.#held.get(host);
    if (held) this.#drop(held);
  }

  /**
   * The block of this owner has a program with an inside, and the renderer cannot draw it: the WebGL 2
   * it falls back to draws the world (decision 34), and no interior yet. The panel says so while no
   * interior is held, and the world stays.
   */
  undrawn(owner: string): void {
    const text = `${whose(owner)} is not drawn with WebGL 2`;
    if (this.#undrawn === text) return;
    this.#undrawn = text;
    this.#tell();
  }

  /**
   * Has the program of the entered interior hold the visitor, or gives them themselves back, by what it
   * asks and whether it answers. And says why the block at the visitor is closed, if one is.
   */
  update(delta: number): void {
    this.#tellClosed();
    const visit = this.#visit;
    const one = this.#entered();
    if (!one || !visit) return;
    const interior = one.interior!;
    const silent = interior.silent();
    if (silent && this.steering) {
      visit.silences += 1;
      if (visit.silences >= MAX_SILENCES) visit.refused = true;
    }
    const asked = silent || visit.refused ? null : interior.asked();
    this.#steer(asked !== null && this.#stand(asked, visit.box, delta));
    if (!this.steering) return;
    visit.steered = true;
    // One that walks its visitor out has let them go in this same tick, before anybody is told where they are.
    if (!this.#isInside(visit.box)) this.#steer(false);
  }

  /**
   * Steps in and out with the rig, gives up what has not been visited for a while, and draws the
   * interior the visitor is inside, if there is one and it is ready. Whether it drew is what the page
   * is told: the body has the class `inside` exactly
   * then, and `graphics.covered` is set to it, so that the world is not drawn over the interior.
   * Everything else of the tick goes on inside as it does outside.
   */
  postLateUpdate(delta: number): void {
    const inside = this.#draw(this.world.time, delta);
    // Also when the interior failed in this very tick: the world is drawn then, with everybody in it.
    if (!inside) this.world.avatars.gather(null);
    document.body.classList.toggle('inside', inside);
    this.world.graphics.covered = inside;
  }

  #entered(): Held | undefined {
    return [...this.#held.values()].find(({ state }) => state === 'entered');
  }

  /**
   * Stands the rig where a program asks and takes over its view, each number held to its range in `box`.
   * The visitor moves as fast as that takes them there. If one of the numbers is none nothing is touched,
   * and the answer is false: such a place must never reach the pose.
   */
  #stand({ player, view }: Asked, { min, size }: Visit['box'], delta: number): boolean {
    const length = Math.hypot(...view.rotation);
    const numbers = [...player.position, player.yaw, ...view.position, length, view.fov];
    if (!numbers.every(Number.isFinite) || length < 1e-6) return false;
    const { rig } = this.world.graphics;
    const { velocity } = this.world.player.body;
    const { camera } = this.#control;
    const [halfX, halfZ] = [size.x / 2, size.z / 2];
    this.#was.copy(rig.position);
    rig.position.set(
      min.x + halfX + clamp(player.position[0], -halfX - EXIT_MARGIN, halfX + EXIT_MARGIN),
      clamp(player.position[1], 0, Math.max(0, size.y - PLAYER_HEADROOM)),
      min.z + halfZ + clamp(player.position[2], -halfZ - EXIT_MARGIN, halfZ + EXIT_MARGIN),
    );
    rig.rotation.y = clamp(player.yaw, -Math.PI, Math.PI);
    if (delta > 0) velocity.subVectors(rig.position, this.#was).divideScalar(delta).clampLength(0, STREET.fast);
    camera.position.set(min.x + halfX + clamp(view.position[0], -halfX, halfX), clamp(view.position[1], 0, size.y), min.z + halfZ + clamp(view.position[2], -halfZ, halfZ));
    camera.quaternion.set(...view.rotation).normalize();
    camera.fov = clamp(view.fov, CTL_FOV[0], CTL_FOV[1]);
    return true;
  }

  /**
   * Has the rig be the program's, which has just placed it, or the visitor's own again, and says so if that is
   * new. Either way they begin by standing still, and nobody who is taken or given back flies.
   */
  #steer(on: boolean): void {
    if (this.steering === on) return;
    this.#control.camera.write = on;
    const { rig } = this.world.graphics;
    const { body } = this.world.player;
    body.toggleFlying(false);
    body.reset(rig.position);
    // Their own way round at once, and not from the next tick on: others are told of this one.
    if (!on) rig.rotation.y = body.yaw;
    this.emit('steered', on);
  }

  /**
   * Emits `closed`, if what is to be said has changed: of the closed blocks near enough, the nearest is
   * spoken of. Nothing is said to a visitor inside an interior, whose block is the world.
   */
  #tellClosed(): void {
    const { position } = this.world.graphics.rig;
    const far = (block: BlockInfo): number => outside(position, PLAYER.height, block);
    const near = this.#entered() ? [] : this.world.blocks.list().filter((block) => far(block) <= SAID_M);
    near.sort((a, b) => far(a) - far(b));
    let why = '';
    for (const block of near) if ((why = this.world.programs.closed(block) ?? '')) break;
    if (why === this.#closed) return;
    this.#closed = why;
    this.emit('closed', why);
  }

  /** Emits the panel's line: the interior the visitor is in or the one being got ready, before any other. */
  #tell(): void {
    const all = [...this.#held.values()];
    const order: InteriorState[] = ['entered', 'starting', 'failed', 'ready'];
    const first = order.flatMap((state) => all.filter((one) => one.state === state))[0];
    if (!first) return this.emit('said', this.#undrawn || 'none');
    const name = whose(first.owner);
    if (first.state === 'entered') this.emit('said', `inside ${name}`);
    else if (first.state === 'starting') this.emit('said', `${name} getting ready${first.report ? `: ${first.report}` : ''}`);
    else if (first.state === 'failed') this.emit('said', `${name} failed: ${first.report}`);
    else this.emit('said', `${name} ready`);
  }

  #fail(one: Held, error: unknown): void {
    // The whole error goes to the console; the panel has room for a line.
    console.error(`the interior of ${whose(one.owner)} block failed`, error);
    if (one.state === 'entered') this.#stepOut(one);
    one.state = 'failed';
    one.report = String(error).split('\n')[0].slice(0, 120);
    this.#tell();
  }

  /** Begins to hold the interior of `block`, which `source` makes: it is `starting` until `create` has answered. */
  #begin(block: BlockInfo, source: InteriorSource): void {
    const { renderer } = this.world.graphics;
    const one: Held = {
      host: block.host,
      owner: block.owner,
      source,
      state: 'starting',
      report: '',
      interior: undefined,
      camera: new THREE.PerspectiveCamera(),
      eye: new THREE.Object3D(),
      feet: new THREE.Vector3(),
      spare: spareAvatar('inside'),
      unvisited: 0,
      wanted: true,
      before: undefined,
      ratio: undefined,
      drawing: false,
    };
    this.#held.set(block.host, one);
    this.#project(one);
    const host: InteriorHost = {
      renderer,
      camera: one.camera,
      eye: one.eye,
      feet: one.feet,
      spare: one.spare.object,
      report: (text) => {
        if (one.state !== 'starting' || !one.wanted) return;
        one.report = text;
        this.#tell();
      },
    };
    // A source that throws in place of answering has failed like one whose answer fails.
    new Promise<Interior | null>((made) => made(source.create(host)))
      .then(
        (interior) => {
          if (!one.wanted) return interior?.dispose();
          // No inside: the block is its outside alone, and there is nothing to hold or to say.
          if (!interior) return this.#drop(one);
          one.interior = interior;
          interior.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
          one.state = 'ready';
          one.report = '';
          this.#tell();
        },
      )
      .catch((error: unknown) => {
        if (one.wanted) this.#fail(one, error);
      });
    this.#tell();
  }

  /** Gives an interior up, for good, and ends its program: one that is still being made is given up by its source. Emits `dropped`. */
  #drop(one: Held): void {
    if (this.#held.get(one.host) !== one) return;
    this.#held.delete(one.host);
    if (one.state === 'entered') this.#stepOut(one);
    const starting = one.state === 'starting';
    one.wanted = false;
    try {
      if (starting) one.source.stop();
      one.interior?.dispose();
    } catch (error) {
      console.error(`the interior of ${whose(one.owner)} block failed as it was disposed of`, error);
    }
    one.interior = undefined;
    one.spare.dispose();
    this.#tell();
    this.emit('dropped', one.host);
  }

  #stepIn(one: Held): void {
    const { renderer } = this.world.graphics;
    one.before = readState(renderer);
    one.state = 'entered';
    try {
      const ratio = renderer.getPixelRatio();
      if (ratio > INSIDE_PIXEL_RATIO) {
        one.ratio = ratio;
        renderer.setPixelRatio(INSIDE_PIXEL_RATIO);
        one.interior!.resize(window.innerWidth, window.innerHeight, INSIDE_PIXEL_RATIO);
      }
      one.interior!.enter();
      this.#tell();
    } catch (error) {
      this.#fail(one, error);
    }
  }

  /** Has the interior give the renderer back, and makes sure of it: the world must come back exactly as it was. */
  #stepOut(one: Held): void {
    const { renderer } = this.world.graphics;
    one.state = 'ready';
    this.#steer(false);
    try {
      one.interior?.leave();
    } catch (error) {
      console.error(`the interior of ${whose(one.owner)} block failed as the visitor left`, error);
    }
    const left = one.before ? writeState(renderer, one.before) : [];
    one.before = undefined;
    // The ratio was the page's own to lower, so putting it back is nothing to warn of.
    if (one.ratio !== undefined) {
      renderer.setPixelRatio(one.ratio);
      one.ratio = undefined;
      try {
        one.interior?.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
      } catch (error) {
        console.error(`the interior of ${whose(one.owner)} block failed as the canvas changed`, error);
      }
    }
    if (left.length) console.warn(`the interior of ${whose(one.owner)} block did not put back ${left.join(', ')} when the visitor left; the page did`);
    this.#tell();
  }

  /** The interior's camera sees as the one the world is drawn with, for the same window. */
  #project({ camera }: Held): void {
    const from = this.world.graphics.view;
    if (camera.fov === from.fov && camera.aspect === from.aspect && camera.near === from.near && camera.far === from.far) return;
    camera.fov = from.fov;
    camera.aspect = from.aspect;
    camera.near = from.near;
    camera.far = from.far;
    camera.updateProjectionMatrix();
  }

  /**
   * Puts the visitor's head and feet where they are in the interior's frame: the block's box, whose
   * origin is the middle of the block's floor and whose axes are the world's. The interior's camera goes
   * where the one is that the world is drawn with, which is the program's while it holds the visitor.
   */
  #place(one: Held, block: BlockInfo): void {
    this.#toInterior.makeTranslation(-(block.min.x + block.size.x / 2), 0, -(block.min.z + block.size.z / 2));
    const { camera, eye, feet } = one;
    const { graphics, player } = this.world;
    camera.matrix.multiplyMatrices(this.#toInterior, graphics.view.matrixWorld).decompose(camera.position, camera.quaternion, this.#scale);
    feet.copy(graphics.rig.position).applyMatrix4(this.#toInterior);
    eye.position.setFromMatrixPosition(graphics.camera.matrixWorld).applyMatrix4(this.#toInterior);
    // Not the head's own rotation in the world: while a program holds the visitor, that has the program's yaw.
    eye.rotation.set(player.body.pitch, player.body.yaw, 0, 'YXZ');
    eye.updateMatrixWorld();
    this.#project(one);
    camera.updateMatrixWorld();
  }

  /** Whether the visitor is in a block with this box, or so little past its sides that the program that holds them has not let them out. */
  #isInside(box: Box): boolean {
    return outside(this.world.player.pivot, 0, raised(box)) < (this.steering ? STEP : 0);
  }

  /**
   * The window changed its size, and the renderer has the new one: every interior is given it. `width`
   * and `height` are the canvas's, in CSS pixels.
   */
  #resized(width: number, height: number): void {
    const { renderer } = this.world.graphics;
    for (const one of this.#held.values()) {
      this.#project(one);
      try {
        one.interior?.resize(width, height, renderer.getPixelRatio());
      } catch (error) {
        this.#fail(one, error);
      }
    }
  }

  /**
   * Called once a tick, after the rig has moved and the world's matrices are up to date. Draws the
   * interior the visitor is inside, if there is one and it is ready, and says whether it did: if not,
   * the world is still to be drawn this tick. `time` and `delta` are the tick's, in seconds.
   */
  #draw(time: number, delta: number): boolean {
    const held = this.#held;
    const near = new Map(this.world.blocks.list().map((block) => [block.host, block]));

    let entered: Held | undefined;
    let enteredBlock: BlockInfo | undefined;
    for (const one of [...held.values()]) {
      const block = near.get(one.host);
      // A block that went, or went to another owner, takes its interior with it.
      if (!block || block.owner !== one.owner) {
        this.#drop(one);
        continue;
      }
      const inside = this.#isInside(block);
      if (one.state === 'ready' && inside) this.#stepIn(one);
      else if (one.state === 'entered' && !inside) this.#stepOut(one);
      // Whoever stands in an interior keeps it, visited or not.
      one.unvisited = block.visit === 'visiting' || one.state === 'entered' ? 0 : one.unvisited + delta;
      if (one.unvisited > LINGER_SECONDS) this.#drop(one);
      else if (one.state === 'entered') [entered, enteredBlock] = [one, block];
    }
    // Of those that only linger, no more than a few are kept: the ones left longest ago go.
    const lingering = [...held.values()].filter((one) => one.unvisited > 0).sort((a, b) => a.unvisited - b.unvisited);
    for (const one of lingering.slice(MAX_LINGERING)) this.#drop(one);
    if (this.#visit && !this.#isInside(this.#visit.box)) this.#visit = null;
    if (!entered || !enteredBlock) return false;
    const visit = (this.#visit ??= { box: enteredBlock, steered: false, silences: 0, refused: false });
    visit.box = enteredBlock;

    // The picture before is still being drawn: it stays on the canvas, and the world is not drawn over it.
    if (entered.drawing) return true;
    const one = entered;
    const interior = one.interior!;
    this.#place(one, enteredBlock);
    try {
      const { controls, graphics, player } = this.world;
      // A body that a program moves stands on the floor or on nothing.
      const grounded = this.steering ? graphics.rig.position.y === 0 : player.body.grounded;
      interior.give({ held: visit.refused ? 2 : this.steering ? 1 : 0, grounded, ...controls.given });
      interior.update(time, delta);
      this.world.avatars.gather({ block: enteredBlock, people: interior.people, known: interior.known });
      const drawn = interior.render();
      if (drawn) {
        one.drawing = true;
        drawn.then(
          () => (one.drawing = false),
          (error: unknown) => {
            one.drawing = false;
            this.#fail(one, error);
          },
        );
      }
    } catch (error) {
      this.#fail(one, error);
      return false;
    }
    return true;
  }
}

declare module '../core/World' {
  interface Systems {
    interiors: Interiors;
  }
}
