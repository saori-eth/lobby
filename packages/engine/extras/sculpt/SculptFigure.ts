// Somebody who wears a sculpted avatar, as the renderer draws them: the mesh and the line around it, on the bones of the avatar.
import * as THREE from 'three';
import type { Rig } from '../avatar/AvatarSkeleton';
import { LINED, goingSkin, lineAt, sculptMaterials } from './SculptMaterial';
import type { SculptModel } from './SculptModel';
import { SculptSkeleton } from './SculptSkeleton';

/** What anybody takes up, whatever they do. */
const BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.5);

export class SculptFigure {
  readonly object = new THREE.Group();
  readonly model: SculptModel;
  readonly #bones: SculptSkeleton;
  readonly #skin: THREE.SkinnedMesh;
  readonly #line: THREE.SkinnedMesh;

  /** `rig` has the measures of the model, and stands in no scene. */
  constructor(model: SculptModel, rig: Rig, where: 'street' | 'inside') {
    this.model = model;
    this.#bones = new SculptSkeleton(model.frame, rig);
    this.object.scale.setScalar(model.frame.scale);
    this.object.name = 'sculpted avatar';
    const hang = (kind: 'skin' | 'line') => {
      const mesh = new THREE.SkinnedMesh(model.geometry, sculptMaterials[where][kind]);
      mesh.bindMode = THREE.DetachedBindMode;
      mesh.bind(this.#bones.skeleton, new THREE.Matrix4());
      mesh.boundingSphere = BOUNDS.clone();
      mesh.boundingSphere.center.divideScalar(model.frame.scale);
      mesh.boundingSphere.radius /= model.frame.scale;
      // The land may have them higher or lower than they stand (../world/relief), and ../../systems/ClientCrowd knows who is in view.
      mesh.frustumCulled = false;
      mesh.userData.stands = 0;
      this.object.add(mesh);
      return mesh;
    };
    this.#skin = hang('skin');
    this.#skin.userData.spot = model.spot;
    this.#skin.userData.gone = 0;
    this.#line = hang('line');
    this.#line.userData.line = lineAt(3);
  }

  /** How high the land is that they stand on, for all of them (../world/relief). */
  set stands(high: number) { this.#skin.userData.stands = this.#line.userData.stands = high; }

  /** How much of them is gone, 0 to 1, as `Avatar.gone` has it: nothing inside a block. */
  set gone(much: number) {
    const { userData, material } = this.#skin;
    userData.gone = much;
    if (much ? material === sculptMaterials.street.skin : material === goingSkin) this.#skin.material = much ? goingSkin : sculptMaterials.street.skin;
  }

  /** Says how many metres off they are. */
  seen(metres: number): void {
    this.#line.visible = metres < LINED;
    this.#line.userData.line = lineAt(metres);
  }

  /** Has them drawn as the street does it, or as the inside of a block. What the renderer made for the other is given up. */
  stand(where: 'street' | 'inside'): void {
    for (const [mesh, kind] of [[this.#skin, 'skin'], [this.#line, 'line']] as const) {
      mesh.dispose();
      mesh.material = sculptMaterials[where][kind];
    }
  }

  /** The bones were turned: has those follow that the avatar knows nothing of. */
  follow(): void { this.#bones.follow(); }

  dispose(): void {
    this.object.removeFromParent();
    this.#bones.dispose();
    this.#skin.dispose();
    this.#line.dispose();
  }
}
