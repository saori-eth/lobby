// The bubbles nearby: one box per bubble a node lists, in its owner's colour.
//
// A bubble is a box of the world its host has claimed (see `Bubble` and `BubbleBounds` in
// crates/proto). What is inside one is its host's to serve, and nothing serves it yet, so this
// draws only the claim: where the box stands and how tall it is.
//
// How a box is drawn also says how this client stands with the bubble (see *Visiting* in
// crates/client-core), so that it can be read without text:
//   * told of it only: faint walls and thin edges in the owner's colour;
//   * a visitor of it: the same box lit up, with a bright frame along every edge of its walls
//     and floor;
//   * refused because it is full: closed, which is the colour gone to grey, broken edges and a
//     broken rail around it at waist height.
// A refusal for another reason says nothing about the bubble itself, and a visit that is asked
// for or waits to be is not yet anything to show, so those change nothing here.

import * as THREE from 'three';
import type { Visits, VisitStatus } from './net';
import { identityTint } from './tint';

export interface BubbleInfo {
  /** The peer that hosts it, in hex. A bubble is named by its host. */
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

export interface Bubbles {
  /** A node listed a bubble, new or changed. `bounds` is the six numbers crates/client-web describes. */
  seen(host: string, owner: string, bounds: Int32Array): void;
  gone(host: string): void;
  /** Where each of this client's visits stands now, by host. A bubble that is not among them is not visited. */
  visits(all: Visits): void;
  count(): number;
  /** The bubble whose box holds this point, if any. Boxes never overlap. */
  at(position: THREE.Vector3): BubbleInfo | null;
  list(): BubbleInfo[];
  /** Call once a frame: a box changes its look over a moment, not at once. */
  update(delta: number): void;
}

/** How fast a box takes on a new look: it is most of the way there in a third of a second. */
const EASE_PER_SECOND = 7;

// One box a metre each way, standing on the ground around the origin. A bubble scales it.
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

const VERTEX = /* glsl */ `
  varying vec3 worldPosition;
  varying vec3 local;
  void main() {
    local = position;
    vec4 world = modelMatrix * vec4(position, 1.0);
    worldPosition = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

// What the walls, the floor and the edges share: the colour of a box for its state, and the
// pattern of the breaks in a closed one.
const SHARED = /* glsl */ `
  uniform vec3 tint;
  uniform float visiting;
  uniform float closed;

  // A closed box keeps only a trace of its owner's colour.
  vec3 stateColor() {
    return mix(tint, mix(vec3(0.34, 0.37, 0.42), tint, 0.12), closed);
  }

  // 1 in the breaks of a broken line and 0 on its strokes, which are a metre long and a metre
  // apart; \`along\` counts metres along the line. Too far away to tell strokes from breaks, it is
  // one half everywhere instead of a shimmer.
  float breaks(float along, float distance) {
    return mix(step(0.5, fract(along * 0.5)), 0.5, smoothstep(70.0, 160.0, distance));
  }
`;

// Light added to what is behind it: strongest at the ground, fading upwards, with a faint line
// every metre so the walls read as surfaces and their size can be judged.
const FRAGMENT = /* glsl */ `
  uniform vec3 size;
  uniform float isFloor;
  varying vec3 worldPosition;
  varying vec3 local;
  ${SHARED}

  // How strongly a line at each whole number of \`value\` covers the pixel. Lines that would be
  // less than a few pixels apart fade out, since they could only shimmer. Along a wall one of x
  // and z does not change at all; the change is kept above nothing so that dividing by it still
  // gives a number (without that, walls came out with dark bars).
  float lines(float value) {
    float pixel = max(fwidth(value), 1e-5);
    float d = abs(fract(value - 0.5) - 0.5) / pixel;
    return (1.0 - min(d, 1.0)) * (1.0 - smoothstep(0.12, 0.4, pixel));
  }

  // How strongly a band \`width\` metres wide covers the pixel, \`offset\` metres from its middle.
  float band(float offset, float width) {
    float pixel = max(fwidth(offset), 1e-5);
    return 1.0 - smoothstep(width * 0.5 - pixel, width * 0.5 + pixel, abs(offset));
  }

  void main() {
    float distance = length(worldPosition - cameraPosition);
    float far = 1.0 - smoothstep(150.0, 420.0, distance);
    float near = 1.0 - smoothstep(10.0, 70.0, distance);
    float open = 1.0 - closed;

    // In metres: how far in from the box's sides along x and along z, and how far up.
    vec2 inset = (0.5 - abs(local.xz)) * size.xz;
    float up = clamp(local.y, 0.0, 1.0) * size.y;
    // How far this point of a wall is from the nearest edge of that wall, and this point of the
    // floor from the nearest wall.
    float wallRim = min(min(up, size.y - up), max(inset.x, inset.y));
    float floorRim = min(inset.x, inset.y);
    float rim = mix(wallRim, floorRim, isFloor);
    // A visitor's box is framed: a narrow bright band along every edge, and a glow beside it.
    float frame = (band(rim, 0.14) * 0.5 + exp(-rim / 0.7) * 0.13) * visiting;

    // A wall right in front of the eye covers the whole view, so there it is thinner: what is
    // inside the box, and beyond it, must stay easy to see.
    float thin = mix(0.3, 1.0, smoothstep(3.0, 30.0, distance));
    float fade = mix(0.32, 0.05, pow(clamp(local.y, 0.0, 1.0), 0.45));
    float wall = fade * thin * (1.0 + 0.5 * visiting) * mix(1.0, 0.7, closed)
      + lines(worldPosition.y) * 0.10 * near * open;
    // The rail of a closed box.
    float rail = band(up - 1.05, 0.05) * (1.0 - breaks(worldPosition.x + worldPosition.z, distance));
    wall += rail * 0.55 * closed;

    float ground = 0.07 * (1.0 + 0.5 * visiting) * mix(1.0, 0.3, closed)
      + max(lines(worldPosition.x), lines(worldPosition.z)) * 0.10 * near * open;

    float light = mix(wall, ground, isFloor) + frame;
    gl_FragColor = vec4(stateColor() * light * far, 1.0);
  }
`;

// The twelve edges of the box, a pixel wide: whole in the owner's colour, brighter for a
// visitor, grey and broken when the bubble is closed. They fade with distance as the scene's fog
// fades everything else.
const EDGE_FRAGMENT = /* glsl */ `
  varying vec3 worldPosition;
  ${SHARED}

  void main() {
    float distance = length(worldPosition - cameraPosition);
    float fog = smoothstep(60.0, 420.0, distance);
    vec3 color = mix(stateColor() * 0.85, mix(tint, vec3(1.0), 0.65), visiting);
    // Every edge runs along one axis, so the sum of the coordinates counts metres along it.
    color *= 1.0 - closed * breaks(worldPosition.x + worldPosition.y + worldPosition.z, distance);
    gl_FragColor = vec4(mix(color, vec3(0.0, 0.0006, 0.0015), fog), 1.0);
    #include <colorspace_fragment>
  }
`;

class Box {
  readonly object = new THREE.Group();
  private readonly materials: THREE.ShaderMaterial[];
  private readonly floor: THREE.Mesh;
  private readonly size = new THREE.Vector3();
  // How far the box has gone towards each look, from 0 to 1. Every material shares them.
  private readonly visiting = { value: 0 };
  private readonly closed = { value: 0 };
  info: BubbleInfo;

  constructor(info: BubbleInfo) {
    this.info = info;
    const uniforms = {
      tint: { value: new THREE.Color(identityTint(info.owner)) },
      size: { value: this.size },
      visiting: this.visiting,
      closed: this.closed,
    };
    const surface = (isFloor: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: { ...uniforms, isFloor: { value: isFloor ? 1 : 0 } },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    const sides = surface(false);
    const floor = surface(true);
    // The floor lies two centimetres above the ground (see `place`), which is too little for the
    // depth buffer to tell the two apart everywhere, so the floor is also drawn as if nearer.
    floor.polygonOffset = true;
    floor.polygonOffsetFactor = -2;
    floor.polygonOffsetUnits = -8;
    const edges = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: EDGE_FRAGMENT });
    this.materials = [sides, floor, edges];
    this.floor = new THREE.Mesh(FLOOR, floor);
    this.object.add(new THREE.Mesh(WALLS, sides), this.floor, new THREE.LineSegments(EDGES, edges));
    this.object.name = `bubble ${info.host}`;
    this.place(info);
    // A box that is new to the eye is drawn as it stands; only a change after that is eased.
    this.update(Infinity);
  }

  place(info: BubbleInfo): void {
    this.info = info;
    this.size.set(info.size.x, info.size.y, info.size.z);
    this.object.position.set(info.min.x + info.size.x / 2, 0, info.min.z + info.size.z / 2);
    this.object.scale.copy(this.size);
    // Two centimetres above the ground, whatever the box's height scales that by, so the floor and
    // the ground do not fight over the same pixels.
    this.floor.position.y = 0.02 / info.size.y;
  }

  update(delta: number): void {
    const { visit } = this.info;
    const step = 1 - Math.exp(-delta * EASE_PER_SECOND);
    this.visiting.value += (Number(visit === 'visiting') - this.visiting.value) * step;
    this.closed.value += (Number(visit === 'full') - this.closed.value) * step;
  }

  dispose(): void {
    for (const material of this.materials) material.dispose();
  }
}

export function createBubbles(scene: THREE.Scene): Bubbles {
  const boxes = new Map<string, Box>();

  function remove(host: string): void {
    const box = boxes.get(host);
    if (!box) return;
    boxes.delete(host);
    scene.remove(box.object);
    box.dispose();
  }

  return {
    seen(host, owner, bounds) {
      const [minX, minZ, sizeX, sizeZ, height, maxVisitors] = bounds;
      const known = boxes.get(host);
      const info: BubbleInfo = {
        host,
        owner,
        min: { x: minX, z: minZ },
        size: { x: sizeX, y: height, z: sizeZ },
        maxVisitors,
        // A bubble that changed keeps where the visit to it stands until `visits` says otherwise.
        visit: known?.info.visit,
      };
      // The colour is the owner's, so a bubble whose owner changed is drawn afresh.
      if (known && known.info.owner === owner) return known.place(info);
      remove(host);
      const box = new Box(info);
      boxes.set(host, box);
      scene.add(box.object);
    },
    gone: remove,
    visits(all) {
      for (const box of boxes.values()) box.info.visit = all.get(box.info.host);
    },
    count: () => boxes.size,
    at(position) {
      for (const { info } of boxes.values()) {
        const insideX = position.x >= info.min.x && position.x < info.min.x + info.size.x;
        const insideZ = position.z >= info.min.z && position.z < info.min.z + info.size.z;
        if (insideX && insideZ && position.y >= 0 && position.y < info.size.y) return info;
      }
      return null;
    },
    list: () => [...boxes.values()].map((box) => box.info),
    update(delta) {
      for (const box of boxes.values()) box.update(delta);
    },
  };
}
