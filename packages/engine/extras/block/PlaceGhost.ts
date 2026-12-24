// What is seen of a block that is being placed (../../systems/ClientPlacing): the box as it would stand, the metres
// on its floor, the edge of the ground a block may have there, and the point somebody points at.
//
// It is made when somebody begins to place and given up when they are done, so a page that places nothing
// holds nothing of it.

import { Fn, abs, float, fract, fwidth, max, min, oneMinus, positionLocal, smoothstep, uniform, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { BLOCK_MARGIN_M, DISTRICT_SIZE_M, districtOf } from './BlockPlace';
import { MOST_SIDE_M } from './PlaceBox';
import { footing, land, raised } from '../world/relief';
import type { Floor, Point } from './PlaceBox';

/** The colour of the box, and that of the ground a block may have. */
const BOX = 0x86ccff;
const GROUND = 0x5a86a8;

/** How high over the ground what lies on it is drawn, in metres, so that the two do not fight over the same pixels. The box stands that high as well. */
const OVER = 0.05;

/** A box a metre each way that stands on the ground, without its underside: what is seen there is the floor. */
function open(): THREE.BufferGeometry {
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  // Six indices for each side, and the underside is the fourth of them.
  const index = [...box.index!.array];
  box.setIndex([...index.slice(0, 18), ...index.slice(24)]);
  box.clearGroups();
  return box;
}

/** The outline of a square metre with a corner at every `share` of a side, so that it can lie on the land as that goes up and down. */
function outline(share: number): THREE.BufferGeometry {
  const corners: number[] = [];
  for (let n = 0; n < share; n++) {
    const [a, b] = [n / share - 0.5, (n + 1) / share - 0.5];
    for (const side of [-0.5, 0.5]) corners.push(a, 0, side, b, 0, side, side, 0, a, side, 0, b);
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
}

/** A look that is laid over the picture and hides nothing. What `lies` on the ground is raised with the land corner by corner, and the rest all by its middle. */
function sheer(color: number, opacity: number, lies = false): THREE.MeshBasicNodeMaterial {
  const material = new THREE.MeshBasicNodeMaterial({ color, opacity, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  material.fog = false;
  return lies ? raised(material) : raised(material, land.below(footing));
}

function line(color: number, opacity = 1, lies = false): THREE.LineBasicNodeMaterial {
  const material = new THREE.LineBasicNodeMaterial({ color, opacity, transparent: opacity < 1 });
  material.fog = false;
  return lies ? raised(material) : raised(material, land.below(footing));
}

/** The box somebody is placing, to be put into the scene and shown with `show`. */
export class PlaceGhost {
  readonly object = new THREE.Group();

  /** The floor's width and depth, for the metres drawn on it. */
  readonly #metres = uniform(new THREE.Vector2(1, 1));
  readonly #walls = new THREE.Mesh(open(), sheer(BOX, 0.07));
  readonly #edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)), line(BOX));
  readonly #floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.#grid());
  readonly #ground = new THREE.LineSegments(outline(MOST_SIDE_M / 2).scale(MOST_SIDE_M, 1, MOST_SIDE_M), line(GROUND, 0.8, true));
  readonly #point = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.34, 28).rotateX(-Math.PI / 2), sheer(0xffffff, 0.9, true));

  constructor() {
    this.object.name = 'placing';
    this.object.add(this.#walls, this.#edges, this.#floor, this.#ground, this.#point);
    // What lies on the ground is drawn after the walls it is seen through.
    for (const part of [this.#floor, this.#point]) part.renderOrder = 1;
  }

  /** The floor with a line at every metre and a stronger one at every fourth. It is as level as the box, so on a hillside a part of it is in the hill until the box stands and the land makes room. */
  #grid(): THREE.MeshBasicNodeMaterial {
    const material = sheer(BOX, 1);
    material.colorNode = Fn(() => {
      const place = positionLocal.xz.add(0.5).mul(this.#metres);
      const lines = (every: number) => {
        const at = place.div(every);
        const pixel = max(fwidth(at), 1e-5);
        const off = abs(fract(at.sub(0.5)).sub(0.5)).div(pixel);
        const drawn = oneMinus(min(off, 1)).mul(oneMinus(smoothstep(0.15, 0.45, pixel)));
        return max(drawn.x, drawn.y);
      };
      const color = new THREE.Color(BOX);
      return vec4(color.r, color.g, color.b, max(float(0.1), max(lines(1).mul(0.32), lines(4).mul(0.7))));
    })();
    return material;
  }

  /** Shows this box, and where somebody points. `margin` is that of the box's district. */
  show([x, z, width, depth]: Floor, height: number, point: Point, margin = BLOCK_MARGIN_M): void {
    const middle = [x + width / 2, z + depth / 2] as const;
    for (const part of [this.#walls, this.#edges]) {
      part.position.set(middle[0], OVER, middle[1]);
      part.scale.set(width, height, depth);
    }
    this.#floor.position.set(middle[0], OVER, middle[1]);
    this.#floor.scale.set(width, 1, depth);
    this.#metres.value.set(width, depth);

    const inner = (place: number): number => (districtOf(place) + 0.5) * DISTRICT_SIZE_M;
    this.#ground.position.set(inner(x), OVER, inner(z));
    const room = (DISTRICT_SIZE_M - 2 * margin) / MOST_SIDE_M;
    this.#ground.scale.set(room, 1, room);
    this.#point.position.set(point[0], OVER * 2, point[1]);
  }

  /** Gives up what the renderer made for it. */
  dispose(): void {
    for (const part of this.object.children as (THREE.Mesh | THREE.LineSegments)[]) {
      part.geometry.dispose();
      (part.material as THREE.Material).dispose();
    }
  }
}
