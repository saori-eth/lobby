// A block nearby: what the node lists of it, how this client's visit to it stands, and one box in its owner's colour.
//
// A block is a box of the world its host has claimed (see `Block` and `BlockBounds` in
// shared/proto). What is inside one is its host's to serve, and what becomes of that is elsewhere
// (../systems/ClientPrograms), so this draws only the claim: where the box stands and how tall it is.
//
// How a box is drawn also says how this client stands with the block (see *Visiting* in
// packages/network/client-core), so that it can be read without text:
//   * told of it only: faint walls and thin edges in the owner's colour;
//   * a visitor of it: the same box lit up, with a bright frame along every edge of its walls
//     and floor;
//   * refused because it is full: closed, which is the colour gone to grey, broken edges and a
//     broken rail around it at waist height.
// A refusal for another reason says nothing about the block itself, and a visit that is asked
// for or waits to be is not yet anything to show, so those change nothing here.

import * as THREE from 'three/webgpu';
import { Entity } from './Entity';
import type { VisitStatus } from '../systems/Network';
import type { World } from '../World';
import { EDGES_MATERIAL, FLOOR_MATERIAL, WALLS_MATERIAL } from '../extras/block/BlockMaterial';
import type { Look } from '../extras/block/BlockMaterial';
import { identityTint } from '../extras/world/tint';
import { Root } from '../nodes/Root';
import { UI } from '../nodes/UI';
import { UIText } from '../nodes/UIText';

/** What is known of one block a node lists: whose it is, where its box stands and how this client's visit to it stands. `Block` is one. */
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

/** How far over the top of its box the number of people inside hangs, in metres. */
const SIGN_ABOVE = 1.2;

/** How far around its ground a box is drawn, in metres: what its host built may reach to the very edge, and would flicker with it. */
const AROUND = 0.01;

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

/** A block a node lists, whose `id` is its host. It is there from when a node lists it until none does, also when its owner or its box changes. */
export class Block extends Entity implements BlockInfo {
  owner!: string;
  /** This and `size` are replaced when the box changes and never written into, so whoever keeps them keeps the box as it was. */
  min!: BlockInfo['min'];
  size!: BlockInfo['size'];
  maxVisitors!: number;
  visit: VisitStatus | undefined;

  /** The box as it is drawn, named `block <host>`. */
  readonly object = new THREE.Group();
  /** What else stands with the block: its origin is the middle of the box's floor, as it is for the block's program. */
  readonly root: Root;
  /** The sign that says how many people are inside, and the text on it, while there is anybody. */
  #sign: { panel: UI; text: UIText } | undefined;
  readonly #sides = [new THREE.Mesh(WALLS, WALLS_MATERIAL), new THREE.LineSegments(EDGES, EDGES_MATERIAL)];
  readonly #floor = new THREE.Mesh(FLOOR, FLOOR_MATERIAL);
  readonly #look: Look = { tint: new THREE.Color(), size: new THREE.Vector3(), visiting: 0, closed: 0 };

  /** `bounds` is the six numbers packages/network/client-web describes. */
  constructor(world: World, host: string, owner: string, bounds: Int32Array) {
    super(world, host);
    this.object.add(this.#sides[0], this.#floor, this.#sides[1]);
    for (const part of this.object.children) part.userData = this.#look;
    this.object.name = `block ${host}`;
    this.root = new Root(world);
    this.change(owner, bounds);
    world.stage.add(this.object);
  }

  get host(): string {
    return this.id;
  }

  /** A node lists the block as this now. It keeps where the visit to it stands until `visit` is set otherwise. */
  change(owner: string, bounds: Int32Array): void {
    const [minX, minZ, sizeX, sizeZ, height, maxVisitors] = bounds;
    this.min = { x: minX, z: minZ };
    this.size = { x: sizeX, y: height, z: sizeZ };
    this.maxVisitors = maxVisitors;
    this.#look.size.set(sizeX, height, sizeZ);
    this.object.position.set(minX + sizeX / 2, 0, minZ + sizeZ / 2);
    this.object.scale.copy(this.#look.size);
    for (const part of this.#sides) part.scale.set(1 + 2 * AROUND / sizeX, 1 + AROUND / height, 1 + 2 * AROUND / sizeZ);
    this.root.position.copy(this.object.position);
    if (this.#sign) this.#sign.panel.position.y = height + SIGN_ABOVE;
    // Two centimetres above the ground, whatever the box's height scales that by, so the floor and
    // the ground do not fight over the same pixels.
    this.#floor.position.y = 0.02 / height;
    if (owner === this.owner) return;
    this.owner = owner;
    this.#look.tint.set(identityTint(owner));
    // A box that is new to the eye, as one in another colour is, is drawn as it stands; only a change after that is eased.
    this.lateUpdate(Infinity);
  }

  /** So many people are inside, which is said over the box: those on the street do not see them. */
  inside(people: number): void {
    if (people === 0) {
      if (this.#sign) this.root.remove(this.#sign.panel);
      this.#sign = undefined;
      return;
    }
    const value = `${people} inside`;
    if (this.#sign) {
      this.#sign.text.value = value;
      return;
    }
    const text = new UIText({ value, fontSize: 34, fontWeight: 600 });
    const panel = new UI({ position: [0, this.size.y + SIGN_ABOVE, 0], size: 1 / 64, billboard: 'full', padding: [8, 26, 8, 26], borderRadius: 28, backgroundColor: 'rgba(12, 14, 20, 0.72)' });
    this.root.add(panel.add(text));
    this.#sign = { panel, text };
  }

  /**
   * The box changes its look over a moment, not at once: every tick takes it a little further. It is drawn only while
   * boxes are on and some of it is within the street's distance, as the building previews are.
   */
  lateUpdate(delta: number): void {
    const graphics = this.world.graphics;
    if (graphics?.view) {
      const { x, z } = graphics.view.position;
      const dx = Math.max(this.min.x - x, 0, x - this.min.x - this.size.x);
      const dz = Math.max(this.min.z - z, 0, z - this.min.z - this.size.z);
      this.object.visible = graphics.blockOutlines && Math.hypot(dx, dz) <= graphics.streetDistance;
    }
    const eased = 1 - Math.exp(-delta * EASE_PER_SECOND);
    this.#look.visiting += (Number(this.visit === 'visiting') - this.#look.visiting) * eased;
    this.#look.closed += (Number(this.visit === 'full') - this.#look.closed) * eased;
  }

  /** Takes the box out of the scene and gives up what the renderer made for it. Its geometry and materials are every box's and stay. */
  destroy(): void {
    this.root.destroy();
    this.world.stage.remove(this.object);
    for (const part of this.object.children) part.dispose();
  }
}

/** A box for `ClientStage.keep` (see ../systems/ClientStage), which takes it out of the scene: of a block that is nowhere, never shown and never disposed of. */
export function spareBlock(world: World): THREE.Object3D {
  return new Block(world, '', '', Int32Array.of(0, 0, 1, 1, 1, 0)).object;
}
