// The blocks nearby: one box per block a node lists, in its owner's colour.
//
// A block is a box of the world its host has claimed (see `Block` and `BlockBounds` in
// crates/proto). What is inside one is its host's to serve, and nothing serves it yet, so this
// draws only the claim: where the box stands and how tall it is.
//
// How a box is drawn also says how this client stands with the block (see *Visiting* in
// crates/client-core), so that it can be read without text:
//   * told of it only: faint walls and thin edges in the owner's colour;
//   * a visitor of it: the same box lit up, with a bright frame along every edge of its walls
//     and floor;
//   * refused because it is full: closed, which is the colour gone to grey, broken edges and a
//     broken rail around it at waist height.
// A refusal for another reason says nothing about the block itself, and a visit that is asked
// for or waits to be is not yet anything to show, so those change nothing here.

import { Fn, abs, cameraPosition, exp, fract, fwidth, max, min, mix, oneMinus, positionLocal, positionWorld, pow, saturate, smoothstep, step, userData, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { System } from '../core/System';
import type { Visits, VisitStatus } from './Network';
import { identityTint } from '../lib/tint';
import { HORIZON } from '../lib/sky';
import { display } from '../lib/display';

/** What is known of one block a node lists: whose it is, where its box stands and how this client's visit to it stands. */
export interface BlockInfo {
  /** The peer that hosts it, in hex. A block is named by its host. */
  host: string;
  /** The identity it belongs to, in hex. */
  owner: string;
  /** The lowest corner on the ground. */
  min: { x: number; z: number };
  /** How far it runs along x and z, and how high it stands, in metres. */
  size: { x: number; y: number; z: number };
  /** The most visitors its host says it will serve. */
  maxVisitors: number;
  /** Where this client's visit to it stands, if it visits it, asks to or waits to ask. */
  visit: VisitStatus | undefined;
}

/** How fast a box takes on a new look: it is most of the way there in a third of a second. */
const EASE_PER_SECOND = 7;

// One box a metre each way, standing on the ground around the origin. A block scales it.
const WALLS = walls();
const FLOOR = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const EDGES = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));

/** The four upright sides of the unit box, without a top or a bottom. */
function walls(): THREE.BufferGeometry {
  const corners = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
  ];
  const positions: number[] = [];
  const indices: number[] = [];
  corners.forEach(([x, z], side) => {
    const [nextX, nextZ] = corners[(side + 1) % 4];
    const first = side * 4;
    positions.push(x, 0, z, nextX, 0, nextZ, nextX, 1, nextZ, x, 1, z);
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return geometry;
}

/**
 * What the materials read of the box they are drawing. Every box is drawn with the same three
 * materials, so that the renderer builds their shaders once and not again for each block that comes
 * into view; what differs between boxes is this, which each of a box's objects carries as its `userData`.
 */
interface Look {
  /** The owner's colour. */
  tint: THREE.Color;
  /** The box's size in metres. */
  size: THREE.Vector3;
  /** How far the box has gone towards the look of a visited one, and of a closed one, from 0 to 1. */
  visiting: number;
  closed: number;
}

type Float = THREE.Node<'float'>;

/** One value of the box being drawn, by its name in `Look`. three.js does not say what type such a node has, so it is said here. */
const look = <T extends string>(name: keyof Look, type: T) => userData(name, type) as unknown as THREE.Node<T>;
const tint = look('tint', 'color');
const size = look('size', 'vec3');
const visiting = look('visiting', 'float');
const closed = look('closed', 'float');

// What the walls, the floor and the edges share: how far the pixel is from the eye, the colour of
// a box for its state, and the pattern of the breaks in a closed one.

const distance = positionWorld.sub(cameraPosition).length();

/** A closed box keeps only a trace of its owner's colour. */
const stateColor = mix(tint, mix(vec3(0.34, 0.37, 0.42), tint, 0.12), closed);

/**
 * 1 in the breaks of a broken line and 0 on its strokes, which are a metre long and a metre apart;
 * `along` counts metres along the line. Too far away to tell strokes from breaks, it is one half
 * everywhere instead of a shimmer.
 */
function breaks(along: Float): Float {
  return mix(step(0.5, fract(along.mul(0.5))), 0.5, smoothstep(70, 160, distance));
}

/**
 * How strongly a line at each whole number of `value` covers the pixel. Lines that would be less
 * than a few pixels apart fade out, since they could only shimmer. Along a wall one of x and z does
 * not change at all; the change is kept above nothing so that dividing by it still gives a number
 * (without that, walls came out with dark bars).
 */
function lines(value: Float): Float {
  const pixel = max(fwidth(value), 1e-5);
  const d = abs(fract(value.sub(0.5)).sub(0.5)).div(pixel);
  return oneMinus(min(d, 1)).mul(oneMinus(smoothstep(0.12, 0.4, pixel)));
}

/** How strongly a band `width` metres wide covers the pixel, `offset` metres from its middle. */
function band(offset: Float, width: number): Float {
  const pixel = max(fwidth(offset), 1e-5);
  return oneMinus(smoothstep(pixel.negate().add(width * 0.5), pixel.add(width * 0.5), abs(offset)));
}

/**
 * The walls of a box, or its floor: light added to what is behind it, strongest at the ground and
 * fading upwards, with a faint line every metre so the surfaces read as surfaces and their size can
 * be judged.
 */
function surface(isFloor: boolean): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.transparent = true;
  material.blending = THREE.AdditiveBlending;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  // Light that is only added looks the same whichever side is drawn first, so both go in one pass.
  material.forceSinglePass = true;
  material.fog = false;
  material.fragmentNode = Fn(() => {
    const far = oneMinus(smoothstep(150, 420, distance));
    const near = oneMinus(smoothstep(10, 70, distance));
    const open = oneMinus(closed);
    // A box one visits steps back: what its host put in it is the thing to see, and light added over
    // all of that would wash it out. The frame below is what says that one is a visitor.
    const opened = mix(1, 0.15, visiting);

    // In metres: how far in from the box's sides along x and along z, and how far up.
    const inset = abs(positionLocal.xz).negate().add(0.5).mul(size.xz);
    const post = max(inset.x, inset.y);
    const height = saturate(positionLocal.y);
    const up = height.mul(size.y);

    let light: Float;
    // How far this point of a wall is from the nearest edge of that wall, and this point of the
    // floor from the nearest wall.
    let rim: Float;
    let corner: Float;
    if (isFloor) {
      rim = min(inset.x, inset.y);
      corner = post;
      light = opened
        .mul(0.07)
        .mul(mix(1, 0.3, closed))
        .add(max(lines(positionWorld.x), lines(positionWorld.z)).mul(0.1).mul(near).mul(open).mul(opened));
    } else {
      const horizontal = min(up, size.y.sub(up));
      rim = min(horizontal, post);
      corner = max(horizontal, post);
      // A wall right in front of the eye covers the whole view, so there it is thinner: what is
      // inside the box, and beyond it, must stay easy to see.
      const thin = mix(0.3, 1, smoothstep(3, 30, distance));
      const fade = mix(0.21, 0.016, pow(height, 0.32));
      // The rail of a closed box.
      const rail = band(up.sub(1.05), 0.05).mul(oneMinus(breaks(positionWorld.x.add(positionWorld.z))));
      light = fade
        .mul(thin)
        .mul(opened)
        .mul(mix(1, 0.7, closed))
        .add(lines(positionWorld.y).mul(0.046).mul(near).mul(open).mul(opened))
        .add(rail.mul(0.55).mul(closed));
    }
    // Bright corner brackets keep an empty claim legible without tinting the
    // view through it. The footprint becomes a continuous rail on visiting.
    const bracket = oneMinus(smoothstep(0.48, 0.54, corner)).mul(band(rim, 0.1)).mul(open);
    const frame = band(rim, 0.055).mul(0.46).add(exp(rim.mul(-6)).mul(0.19)).mul(visiting);
    const rail = exp(rim.mul(-3.8)).mul(0.12).mul(open).mul(oneMinus(smoothstep(0, 0.12, height)));
    const color = stateColor.mul(light.add(frame).add(rail))
      .add(mix(stateColor, vec3(1), 0.45).mul(bracket).mul(0.73));
    return vec4(color.mul(far), 1);
  })();
  return material;
}

const WALLS_MATERIAL = surface(false);
const FLOOR_MATERIAL = surface(true);
// The floor lies two centimetres above the ground (see `place`), which is too little for the
// depth buffer to tell the two apart everywhere, so the floor is also drawn as if nearer.
FLOOR_MATERIAL.polygonOffset = true;
FLOOR_MATERIAL.polygonOffsetFactor = -2;
FLOOR_MATERIAL.polygonOffsetUnits = -8;

// The twelve edges of the box, a pixel wide: whole in the owner's colour, brighter for a
// visitor, grey and broken when the block is closed. They fade with distance as the scene's fog
// fades everything else.
const EDGES_MATERIAL = new THREE.NodeMaterial();
EDGES_MATERIAL.fog = false;
EDGES_MATERIAL.fragmentNode = Fn(() => {
  const fog = smoothstep(60, 420, distance);
  const whole = mix(stateColor.mul(0.46), mix(tint, vec3(1), 0.44), visiting);
  // Every edge runs along one axis, so the sum of the coordinates counts metres along it.
  const along = positionWorld.x.add(positionWorld.y).add(positionWorld.z);
  const color = whole.mul(oneMinus(closed.mul(breaks(along))));
  return vec4(mix(display(color), vec3(...HORIZON), fog), 1);
})();

class Box {
  readonly object = new THREE.Group();
  private readonly floor: THREE.Mesh;
  private readonly look: Look;
  /** The block this box draws: its entry in the table of `Blocks`, so a visit that changes there is seen here. */
  info: BlockInfo;

  constructor(info: BlockInfo) {
    this.info = info;
    this.look = { tint: new THREE.Color(identityTint(info.owner)), size: new THREE.Vector3(), visiting: 0, closed: 0 };
    this.floor = new THREE.Mesh(FLOOR, FLOOR_MATERIAL);
    this.object.add(new THREE.Mesh(WALLS, WALLS_MATERIAL), this.floor, new THREE.LineSegments(EDGES, EDGES_MATERIAL));
    for (const part of this.object.children) part.userData = this.look;
    this.object.name = `block ${info.host}`;
    this.place(info);
    // A box that is new to the eye is drawn as it stands; only a change after that is eased.
    this.update(Infinity);
  }

  place(info: BlockInfo): void {
    this.info = info;
    this.look.size.set(info.size.x, info.size.y, info.size.z);
    this.object.position.set(info.min.x + info.size.x / 2, 0, info.min.z + info.size.z / 2);
    this.object.scale.copy(this.look.size);
    // Two centimetres above the ground, whatever the box's height scales that by, so the floor and
    // the ground do not fight over the same pixels.
    this.floor.position.y = 0.02 / info.size.y;
  }

  update(delta: number): void {
    const { visit } = this.info;
    const eased = 1 - Math.exp(-delta * EASE_PER_SECOND);
    this.look.visiting += (Number(visit === 'visiting') - this.look.visiting) * eased;
    this.look.closed += (Number(visit === 'full') - this.look.closed) * eased;
  }

  /** Gives up what the renderer made for this box. Its geometry and materials are every box's and stay. */
  dispose(): void {
    for (const part of this.object.children) part.dispose();
  }
}

/** A box for `Graphics.keep` (see ./Graphics): of a block that is nowhere, never shown and never disposed of. */
function spareBlock(): THREE.Object3D {
  const nowhere = { host: '', owner: '', min: { x: 0, z: 0 }, size: { x: 1, y: 1, z: 1 }, maxVisitors: 0, visit: undefined };
  return new Box(nowhere).object;
}

/** What `Blocks` emits. */
export interface BlocksEvents {
  /**
   * The box of the block `host` hosts was put up, moved, changed or taken away: whatever stands in that
   * box is to be placed again. It is emitted at the end of `seen` and of `gone`, so `list` and `at`
   * already answer with what the node says now.
   */
  placed: [host: string];
}

/**
 * The blocks nearby as a system. It hears from the network which blocks a node lists and where this
 * client's visits stand, and every tick's `lateUpdate` eases each box towards the look of its state.
 *
 * It keeps two things by host, apart from each other: the table of the blocks, which is all that `count`,
 * `at` and `list` answer from, and the boxes that draw them.
 */
export class Blocks extends System<BlocksEvents> {
  /** The table: every block a node lists, by its host, each as it stands now. */
  readonly #table = new Map<string, BlockInfo>();

  /** The drawing: the box of every block of the table, by its host. */
  readonly #boxes = new Map<string, Box>();

  /** Hands the renderer a spare box, so that no block's arrival costs a long frame (see `Graphics.keep`). */
  init(): void {
    this.world.graphics.keep(spareBlock());
  }

  /** Begins to listen to the network for the blocks a node lists and for where this client's visits stand. */
  start(): void {
    const { network } = this.world;
    network.on('blockSeen', (host, owner, bounds) => this.seen(host, owner, bounds));
    network.on('blockGone', (host) => this.gone(host));
    network.on('visitsChanged', (visits) => this.visits(visits));
  }

  /**
   * A node listed a block, new or changed. `bounds` is the six numbers crates/client-web describes. Its
   * box is in the scene as `block <host>`. Emits `placed`.
   */
  seen(host: string, owner: string, bounds: Int32Array): void {
    const [minX, minZ, sizeX, sizeZ, height, maxVisitors] = bounds;
    const known = this.#table.get(host);
    const info: BlockInfo = {
      host,
      owner,
      min: { x: minX, z: minZ },
      size: { x: sizeX, y: height, z: sizeZ },
      maxVisitors,
      // A block that changed keeps where the visit to it stands until `visits` says otherwise.
      visit: known?.visit,
    };
    // A block whose owner changed is listed as a new one is, after the others.
    if (known && known.owner !== owner) this.#table.delete(host);
    this.#table.set(host, info);
    this.#draw(info);
    this.emit('placed', host);
  }

  /** No node lists the block `host` hosts any more. Emits `placed`, also for a host no block was known of. */
  gone(host: string): void {
    this.#table.delete(host);
    this.#undraw(host);
    this.emit('placed', host);
  }

  /** Where each of this client's visits stands now, by host. A block that is not among them is not visited. */
  visits(all: Visits): void {
    for (const info of this.#table.values()) info.visit = all.get(info.host);
  }

  /** How many blocks a node lists. */
  count(): number {
    return this.#table.size;
  }

  /** The block whose box holds this point, if any. Boxes never overlap. */
  at(position: { x: number; y: number; z: number }): BlockInfo | null {
    for (const info of this.#table.values()) {
      const insideX = position.x >= info.min.x && position.x < info.min.x + info.size.x;
      const insideZ = position.z >= info.min.z && position.z < info.min.z + info.size.z;
      if (insideX && insideZ && position.y >= 0 && position.y < info.size.y) return info;
    }
    return null;
  }

  /** Every block a node lists, each as it stands now. */
  list(): BlockInfo[] {
    return [...this.#table.values()];
  }

  /** A box changes its look over a moment, not at once: every tick takes each box a little further. */
  lateUpdate(delta: number): void {
    for (const box of this.#boxes.values()) box.update(delta);
  }

  /** Draws a block of the table as it stands now: its box is put up, or the one it has is moved and sized. */
  #draw(info: BlockInfo): void {
    const box = this.#boxes.get(info.host);
    // The colour is the owner's, so a block whose owner changed is drawn afresh.
    if (box && box.info.owner === info.owner) return box.place(info);
    this.#undraw(info.host);
    const fresh = new Box(info);
    this.#boxes.set(info.host, fresh);
    this.world.graphics.scene.add(fresh.object);
  }

  /** Takes the box of a block out of the scene, if it has one. */
  #undraw(host: string): void {
    const box = this.#boxes.get(host);
    if (!box) return;
    this.#boxes.delete(host);
    this.world.graphics.scene.remove(box.object);
    box.dispose();
  }
}

declare module '../core/World' {
  interface Systems {
    blocks: Blocks;
  }
}
