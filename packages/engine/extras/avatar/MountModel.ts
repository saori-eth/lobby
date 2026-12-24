// What a mount of a recipe (./MountRecipe) is drawn from: its mesh, with the corners that an avatar's has, in the plain colours and finishes of
// its parts until its pictures are painted (../paint/Pictures), and with those from then on. Everybody who rides one of the same bytes shares it.
import * as THREE from 'three';
import { GLOW, MeshWriter } from './AvatarWriter';
import { Build } from './MountBuild';
import { PAINTED, kindOf } from './MountFinish';
import { meshOf, type Drawn, type MountSheet } from './MountPlan';
import type { Recipe } from './MountRecipe';
import { planned } from '../paint/Crew';
import type { Sitter } from '../paint/Pictures';
import type { Spot } from '../paint/Pool';

export class MountModel implements Sitter {
  readonly kind = 'mount';
  readonly recipe: Recipe;
  readonly bytes: Uint8Array;
  #mesh?: Drawn;
  #coming?: Promise<boolean>;
  #spot?: Spot;
  #made?: THREE.BufferGeometry;
  constructor(recipe: Recipe, bytes: Uint8Array) {
    this.recipe = recipe;
    this.bytes = bytes;
  }

  /** Whether its mesh is there. */
  get ready(): boolean { return !!this.#mesh; }
  /** Its mesh. If it is not there yet it is worked out at once, which takes about as long as some pictures of the world. */
  get mesh(): Drawn { return (this.#mesh ??= meshOf(new Build(this.recipe))); }
  /** Has it worked out beside the page. Says whether it is there then, for one that a stranger wrote may be none. */
  bring(): Promise<boolean> {
    return (this.#coming ??= this.#mesh ? Promise.resolve(true) : planned('mesh', this.bytes).then((mesh) => { this.#mesh ??= mesh; return true; }, () => false));
  }
  /** What there is to paint. */
  sheet(): Promise<MountSheet> { return planned('sheet', this.bytes); }

  get geometry(): THREE.BufferGeometry { return (this.#made ??= this.#draw(this.#spot)); }
  /** The same by itself, with its own pictures and no others in mind, for who paints without a graphics card. */
  still(): THREE.BufferGeometry { return this.#draw({ pair: 0, x: 0, y: 0, size: 1 }); }

  /** Has it wear the pictures that are there, or its plain colours. */
  wear(spot?: Spot): void {
    this.#spot = spot;
    if (this.#made) this.#dress(this.#made, spot);
  }
  /** Whether it wears its pictures. */
  get painted(): boolean { return !!this.#spot; }

  #draw(spot?: Spot): THREE.BufferGeometry {
    const { place, normal, joint, index } = this.mesh, writer = new MeshWriter(), at = new THREE.Vector3(), way = new THREE.Vector3();
    for (let i = 0; i < joint.length; i++) writer.add(at.fromArray(place, i * 3).multiplyScalar(0.001), way.fromArray(normal, i * 3), 0, joint[i]);
    for (let i = 0; i < index.length; i += 3) writer.triangle(index[i], index[i + 1], index[i + 2]);
    const geometry = writer.finish();
    this.#dress(geometry, spot);
    return geometry;
  }

  #dress({ attributes: { dye, surface } }: THREE.BufferGeometry, on?: Spot): void {
    const { part, spot, open } = this.mesh, { parts } = this.recipe, colors = parts.map((one) => new THREE.Color(one.dye));
    for (let i = 0; i < part.length; i++) {
      const { made } = parts[part[i]], color = colors[part[i]];
      if (on) {
        dye.setXYZ(i, on.x + spot[i * 2] * on.size, on.y + spot[i * 2 + 1] * on.size, on.pair);
        surface.setXY(i, PAINTED, 1);
      } else {
        dye.setXYZ(i, color.r, color.g, color.b);
        surface.setXY(i, made === 'glow' ? GLOW : kindOf(made), 0.35 + 0.65 * open[i]);
      }
    }
    dye.needsUpdate = surface.needsUpdate = true;
  }

  /** Frees what the renderer made for its mesh. It can be drawn again. */
  dispose(): void {
    this.#made?.dispose();
  }
}
