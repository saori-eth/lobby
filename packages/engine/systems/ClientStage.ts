// The outside world's picture: the scene everything outside a block's inside is drawn in, with its sky, its
// fog and the ground of dark glass. Whatever is to be seen out there is put in with `add`, and
// ./ClientGraphics draws it.
//
// People hang in this scene, but for those the visitor is in a block with: a block's inside is a
// scene of its own (./ClientInteriors), and they are put into that for as long as the visitor is in it (`gather`).
// The visitor's own avatar goes with them.
//
// THE MOMENT for a change to all that is drawn is this system's `postLateUpdate`, which places exteriors and fills visible batches. By then
// ./ClientControls has settled the camera (`graphics.view`) and ./ClientEntities has moved everybody and the
// blocks, both in `lateUpdate`, and no picture has been begun: the inside of a block is drawn in the
// `postLateUpdate` of ./ClientInteriors, which is registered last, and this scene in the `commit` of
// ./ClientGraphics. Only the visitor's own avatar is moved later, in the `postLateUpdate` of the entities.

import * as THREE from 'three/webgpu';
import { StageGeometry, type StageHit } from '../extras/block/ClientStageGeometry';
import { facadeMaterial } from '../extras/block/OutsideMaterial';
import { System } from './System';
import type { BlockInfo } from '../entities/Block';
import type { Node } from '../nodes/Node';
import { createGround } from '../extras/world/ground';
import type { Ground } from '../extras/world/ground';
import { createLamps } from '../extras/world/lamps';
import type { Lamps } from '../extras/world/lamps';
import { HORIZON, bakeSky, type SkyPixels } from '../extras/world/sky';
import { GROUND_SIZE } from '../extras/world/grid';
import { VIEW_DISTANCE } from '../extras/world/viewDistance';
import { FOG_BEGINS, FOG_WHOLE, fogFar, fogNear } from '../extras/world/fog';
import { land } from '../extras/world/relief';
import { Glows } from '../extras/light/Glows';
import { Haze } from '../extras/light/Haze';
import { StreetLight } from '../extras/light/StreetLight';
import { Ranges, createSky, paint, trimSky, unpainted } from '../extras/world/skyTexture';
import type { WorldOptions } from '../World';

/** What `ClientStage` emits. */
export interface StageEvents {
  /** The sky or the ground could not be made, and `error` is why. `init` then fails with the same error, so the world is not started, unless it was the picture of the sky, which may come later. */
  failed: [error: unknown];
  /**
   * `gather` has hung everybody where this tick's picture has them, and the picture is of the inside of a block
   * if `inside`, or else of the street. Nothing is drawn yet, and nothing moves before it is.
   */
  gathered: [inside: boolean];
}


/** After how many metres the horizon is painted anew for the mirror. The land that it shows begins 300 m away. */
const LOOKS_AGAIN = 8;

/**
 * The outside world's picture as a system. It is registered right after `graphics`, whose rig stands in the
 * scene, and before whatever puts something in it.
 */
export class ClientStage extends System<StageEvents> {
  /** The scene of the outside world. Everything but the people whom `gather` hangs comes into it by `add`. */
  readonly scene = new THREE.Scene();

  /** Individual bounds, shared templates and visible batches, owned by this scene. */
  geometry!: StageGeometry;

  /** The light of the street, which ./ClientLight keeps around the camera. */
  readonly light = new StreetLight();

  /** The haze that its lights glow in from afar, which ./ClientLight has worked out. */
  readonly haze = new Haze();

  /** The halos and the streaks of its lights, which ./ClientLight picks. */
  readonly glows = new Glows();

  /** The spares of `keep`. It is in no scene, so nothing of it is ever drawn. */
  readonly spares = new THREE.Group();

  /** The nodes (../nodes/Node) that changed since the last picture. They put themselves here, and `gather` brings them up to date. */
  readonly dirtyNodes = new Set<Node>();

  /** The sky, of which `prepare` has drawn what is to be seen. */
  #sky!: THREE.Mesh;

  /** The ground, which `postUpdate` keeps under the rig. */
  #ground!: Ground;

  /** How many pixels high the page is. */
  #height = 1;

  /** The lamps along the avenues around the rig. */
  #lamps!: Lamps;

  /** The picture of the sky and the land on the horizon, for whatever mirrors them. */
  get heaven(): { sky: THREE.Texture; ranges: Ranges } { return { sky: this.#heaven, ranges: this.#ranges }; }
  #heaven!: THREE.Texture;

  /** Whether the street stands still in this tick, since nobody sees it. */
  #resting = false;

  /** What the people inside the visitor's block hang under, while the visitor is in one. */
  #inside: THREE.Object3D | null = null;

  /** The land on the horizon as it is mirrored, what paints it anew, and where the eye was when that was last asked for. */
  readonly #ranges = new Ranges();
  #look: SkyPixels['look'];
  readonly #lookedFrom = new THREE.Vector3(NaN);
  #looking = false;

  /** Whether the sky and the water on the ground have been baked. The loading screen stays until they are (./ClientArrival). */
  painted = false;

  /**
   * Gives the scene its sky and its fog, and puts the rig and the ground in it. If that fails it emits `failed` and fails with the same error.
   * It does not wait for the picture of the sky if that is still being baked: the rest of the world gets on meanwhile.
   */
  init(options: WorldOptions = {}): void {
    try {
      this.#make(options.sky ?? bakeSky());
    } catch (error) {
      this.emit('failed', error);
      throw error;
    }
  }

  /** The work of `init`. */
  #make(baked: SkyPixels | Promise<SkyPixels>): void {
    const { scene } = this;
    // Only a material that asks for the scene's fog gets it (the avatars' does). The ground, the sky
    // and the blocks fade by themselves.
    scene.fog = new THREE.Fog(new THREE.Color(...HORIZON), fogNear.value, fogFar.value);
    const sky = (this.#heaven = unpainted());
    this.geometry = new StageGeometry(this, facadeMaterial(sky, this.#ranges, this.light, this.haze, false), facadeMaterial(sky, this.#ranges, this.light, this.haze, true));
    this.keep(...this.geometry.spares());
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.add(this.#sky = createSky(sky, this.haze, { still, reversed: this.world.graphics.renderer?.reversedDepthBuffer === true, far: GROUND_SIZE / 2 }));
    this.#ground = createGround(sky, this.#ranges, this.light, this.haze, { still });
    const show = ({ data, width, height, wet, country, horizon, look }: SkyPixels) => {
      paint(sky, data, width, height);
      land.become(country);
      this.#ranges.become(horizon);
      this.#look = look;
      this.#ground.rain(wet);
      this.painted = true;
    };
    if (baked instanceof Promise) baked.then(show, (error) => this.emit('failed', error));
    else show(baked);
    this.#lamps = createLamps();
    this.add(this.world.graphics.rig);
    this.add(this.#ground.mesh);
    this.add(this.#lamps.mesh);
    this.add(this.glows.halos);
    this.add(this.glows.streaks);
  }

  postLateUpdate(delta: number): void {
    if (!this.geometry) return;
    // Whoever was inside of a block still is, unless ./ClientInteriors says otherwise in `gather`.
    if ((this.#resting = !!this.world.interiors?.drawn)) return;
    this.prepare(this.world.graphics.view, window.innerHeight, delta);
  }

  /** The study freezes the camera here to compare identical views. */
  prepare(view: THREE.PerspectiveCamera, height: number, delta: number, auto = true): boolean {
    const distance = this.world.graphics.viewDistance ?? VIEW_DISTANCE.normal;
    fogNear.value = distance * FOG_BEGINS;
    fogFar.value = distance * FOG_WHOLE;
    const fog = this.scene.fog as THREE.Fog;
    fog.near = fogNear.value;
    fog.far = fogFar.value;
    view.updateMatrixWorld();
    land.follow(view.position, () => this.world.outsides.places(), this.world.network?.areas() ?? [], delta, this.world.graphics.rig?.position);
    this.#ground.under(view, this.#height = height);
    trimSky(this.#sky, view.position.y + land.under.value);
    this.#lookAround(view.position);
    this.#ground.mirrors = this.geometry.mirrors = this.#lamps.mirrors = this.glows.streaks.visible = this.world.graphics.mirrors ?? true;
    this.world.buildings?.prepare(view, delta);
    const changed = this.world.outsides.prepare(view, height, delta, auto);
    if (changed) this.world.light?.redrawn();
    this.geometry.update(view, changed);
    this.world.buildings?.draw(view, height, delta);
    return changed;
  }

  /** Has the street be there for `camera`, which takes a picture `height` pixels high apart from the page's, and without one for the page's own again. */
  turnTo(camera?: THREE.PerspectiveCamera, height = this.#height): void {
    const view = camera ?? this.world.graphics.view;
    this.#ground?.under(view, height, !!camera);
    this.geometry.update(view, false);
    this.world.buildings?.draw(view, height, 0);
  }

  /** Has the horizon that is mirrored be that from where the eye is by now, or rather from where its own mirror image is, as far under the ground. */
  #lookAround({ x, y, z }: THREE.Vector3): void {
    const look = this.#look, from = this.#lookedFrom, high = land.under.value - y;
    if (!look || this.#looking || !Number.isFinite(x + y + z) || Math.hypot(x - from.x, high - from.y, z - from.z) < LOOKS_AGAIN) return;
    const first = Number.isNaN(from.x);
    from.set(x, high, z);
    // The one that came with the sky is from where one starts.
    if (first && Math.abs(y) < 3 && land.at(x, z) === land.under.value) return;
    this.#looking = true;
    look([x, high, z]).then((horizon) => this.#ranges.become(horizon), () => (this.#look = undefined)).finally(() => (this.#looking = false));
  }

  /** The closest visible exterior surface along a world ray, in metres. */
  raycast(ray: THREE.Ray, near = 0, far = Infinity): StageHit | undefined {
    const hit = this.geometry.raycast(ray, near, far), other = this.world.buildings?.raycast(ray, near, hit?.distance ?? far);
    return other ?? hit;
  }

  /** Puts something in the outside world. */
  add(object: THREE.Object3D): void {
    this.scene.add(object);
  }

  /** Whether `object` hangs in the world's scene, and it and all it hangs under are shown: whether the street's picture would draw it. */
  onStreet(object: THREE.Object3D): boolean {
    for (let at: THREE.Object3D | null = object; at; at = at.parent) {
      if (!at.visible) return false;
      if (at === this.scene) return true;
    }
    return false;
  }

  /** Takes out what `add` put there, wherever `gather` has hung it since. Whoever made it gives up what the renderer made for it. */
  remove(object: THREE.Object3D): void {
    object.removeFromParent();
  }

  /**
   * Has the renderer build what it draws things like `spares` with, and keep it for as long as the page
   * lives. Call it in `init`, with one spare for each kind of thing that comes and goes: everything that
   * was handed over by the end of every `init` is built in one go before the first frame, in the order
   * it was handed over.
   *
   * The renderer builds the shaders and the pipeline for a material and a kind of object within the frame
   * that first draws such a thing, and gives them up when the last such thing is disposed of. Avatars,
   * blocks and their content come and go, so each arrival into a world that had emptied would cost a long
   * frame: 20 to 60 ms were measured where a frame is 17, and 160 ms without a GPU. A spare is one more
   * thing of its kind, made as the others are, that is never put in the scene and never disposed of. What
   * is built for it, off the frame, is what the next thing of its kind is drawn with, and it stays.
   *
   * Every part of a spare is made visible and exempt from culling: the renderer builds nothing for a thing
   * it would not draw.
   */
  keep(...spares: THREE.Object3D[]): void {
    for (const spare of spares) {
      spare.traverse((part) => {
        part.visible = true;
        part.frustumCulled = false;
      });
      this.spares.add(spare);
    }
  }

  /**
   * Has the ground follow the rig, which has moved by now, and brings every matrix of the scene up to
   * date, so that whoever reads where the eye is in the world, in `lateUpdate`, reads this tick's place.
   */
  postUpdate(): void {
    const { rig } = this.world.graphics;
    // The curbs of the ground keep to the margins of the districts around, which an area may have changed.
    const areas = this.world.network?.areas() ?? [];
    this.#ground.follow(rig.position.x, rig.position.z, areas);
    // Lamps that turn out not to be there would shine on for as long as it takes to bake their light anew.
    if (land.knows(rig.position.x, rig.position.z) && this.#lamps.follow(rig.position.x, rig.position.z, areas)) this.world.light?.posts(this.#lamps.places());
    this.scene.updateMatrixWorld();
  }

  /** Has what the people inside hang under stand at the world's origin before any avatar is driven, which is done by places in the world. `gather` takes them to the block's frame again. */
  lateUpdate(): void {
    this.#inside?.position.setScalar(0);
  }

  /**
   * Says what this tick's picture is of: the inside of a block, or null, the world. Whoever is drawn at a
   * place in the block's box is put under `people` of its scene, and everybody else in the world's scene,
   * so nobody is ever in two of them or in none. Those of them the block's program knows (`ClientPrograms.knows`)
   * are put under `known`, a part of `people` that the program can hide. The visitor's own avatar is not:
   * the program cannot tell whether they see themselves, so it could not draw them in its place. The
   * block's own host stays in the world's: it is the machine that serves the block, stands in the box for
   * as long as the block does, and is nobody inside to the program either. It is called in every tick after
   * `lateUpdate` and before the picture.
   *
   * It is the same for what stands under an entity's root node, which is in the picture its entity is in: a block's is
   * always the street's. Everything of the tick has moved by now, so this is also where the nodes that changed are
   * brought up to date and the panels among them are written (./ClientPanels).
   */
  gather(inside: { block: BlockInfo; people: THREE.Object3D; known: THREE.Object3D } | null): void {
    const { entities, programs } = this.world;
    this.#inside = inside?.people ?? null;
    if (inside) inside.people.position.set(-(inside.block.min.x + inside.block.size.x / 2), 0, -(inside.block.min.z + inside.block.size.z / 2));
    entities.player.avatar?.hang(inside ? inside.people : this.scene, inside ? 'inside' : 'street');
    if (entities.player.root) entities.player.root.picture = inside ? 'inside' : 'street';
    for (const [peer, person] of entities.people) {
      const drawn = inside && peer !== inside.block.host && person.drawn();
      if (drawn && entities.blockAt(drawn.position)?.host === inside.block.host) {
        const known = programs.knows(inside.block.host, peer);
        person.avatar.hang(known ? inside.known : inside.people, 'inside');
        // What is over somebody's head goes with their avatar, also where the program draws them itself.
        person.root.picture = known && !inside.known.visible ? 'none' : 'inside';
      } else {
        person.avatar.hang(this.scene, 'street');
        person.root.picture = 'street';
      }
    }
    if (!inside && this.#resting) {
      this.#resting = false;
      this.prepare(this.world.graphics.view, window.innerHeight, this.world.delta);
    }
    for (const node of this.dirtyNodes) node.clean();
    this.dirtyNodes.clear();
    this.world.panels?.draw(inside?.people ?? null);
    this.emit('gathered', inside !== null);
  }
}

declare module '../World' {
  interface WorldOptions {
    /** The page bakes the sky for its loading screen, off its own thread. */
    sky?: SkyPixels | Promise<SkyPixels>;
  }

  interface Systems {
    stage: ClientStage;
  }
}
