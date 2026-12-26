// The windows inside a block that show the street outside. A program asks for one with a surface that reads `street()` (../sandbox/kit/tsl.js); what is seen in it is up to the page alone, and
// the program never learns what that is.
//
// While somebody is inside of a block the street rests (./ClientStage): nothing of it is drawn, or lit, or fetched. A window has it go on again as far as it needs it (`awake`): the street is
// drawn as long as what is seen of it changes because the visitor or a window moves, and a moment longer. While they stand, the last picture stays, which is right where it is, and costs
// nothing. What moves out there stands still with it.
//
// It is always drawn from the visitor's own eye. A picture from another place, bent to fit, was tried: what is near a window smears and then jumps into its place.
//
// The block's own outside is left out (`hole` in ../extras/block/OutsideMaterial): the visitor looks out of it. Nobody walks on the street there: while a visitor is
// inside, the node tells this page of nobody out there.

import * as THREE from 'three/webgpu';
import { System } from './System';
import type { BlockInfo } from '../entities/Block';
import { hole } from '../extras/block/OutsideMaterial';
import { StreetPicture } from '../extras/block/StreetPicture';

/** How many pixels the picture has to one of the inside's, along each side. */
const SHARP = 1;
/** After somebody has come in, the street may still be loading: how often it is drawn until it is all there, and after how long nobody waits for it any more, in seconds. */
const LOADING = { again: 1, most: 25 };
/** For how long the picture is kept while nobody is in a block with windows, in seconds. */
const KEPT = 4;
/** For how long the street is still drawn after the visitor has stopped, in seconds: one building may be fading into another drawing of it, and its light still be on its way. */
const GOES_ON = 1;
/** What counts as having moved: so many metres, so much of any number of a direction or of the lens, and so much of the screen. */
const MOVED = { place: 0.001, way: 0.0002, screen: 0.0005 };

/** What the inside says of its windows, in its own frame. */
export interface Windowed {
  /** The camera of the inside. */
  camera: THREE.PerspectiveCamera;
  /** The box around each window that is there. */
  boxes: readonly THREE.Box3[];
}

export class ClientWindows extends System {
  #picture?: StreetPicture;
  /** Whether what draws the street into a picture has been built. */
  #warm = false;
  /** The block they are in, since when, and whether the street is as it will stay. */
  #in = '';
  #since = 0;
  #settled = false;
  #again = 0;
  #last = -Infinity;
  /** When what is seen of the street last moved. */
  #went = -Infinity;
  #awake = false;
  /** What the last picture was drawn with: the camera's place, its way, its lens, and what of the screen. */
  readonly #place = new THREE.Vector3(Infinity, 0, 0);
  readonly #turn = new THREE.Quaternion();
  readonly #lens = new THREE.Matrix4();
  readonly #spot = new THREE.Vector4();
  readonly #had = new THREE.Vector2();

  readonly #apart = new THREE.Vector3();
  readonly #matrix = new THREE.Matrix4();
  readonly #frustum = new THREE.Frustum();
  readonly #corner = new THREE.Vector3();
  readonly #low = new THREE.Vector2();
  readonly #high = new THREE.Vector2();
  readonly #canvas = new THREE.Vector2();
  readonly #first = new THREE.PerspectiveCamera(75, 1, 0.1, 10_000);

  /** For measuring: how many windows there are and how many in view, how often the street was drawn for them, how much of the screen the last picture had, and how long the page took for it, in ms. */
  readonly stats = { windows: 0, seen: 0, drawn: 0, covers: 0, ms: 0 };

  init(): void {
    // Another block may have windows too, and the visitor be in it.
    this.world.interiors?.on('dropped', (host) => {
      if (host === this.#in || !this.world.interiors.drawn) this.#forget();
    });
  }

  get megabytes(): number { return this.#picture?.megabytes ?? 0; }

  /** Whether the street goes on although somebody is inside of a block. ./ClientStage, ./ClientLight and ./ClientPaint go by it. */
  get awake(): boolean { return this.#awake; }

  /** What a surface inside reads to show the street (`InteriorHost.street`): a colour as the screen shows it. */
  readonly node = (moved: THREE.Node | null): THREE.Node<'vec3'> => (this.#picture ??= new StreetPicture()).node(moved);

  #forget(): void {
    this.#picture?.dispose();
    this.#warm = this.#awake = false;
    this.#in = '';
  }

  update(): void {
    const { interiors, time } = this.world, picture = this.#picture;
    if (!picture) return;
    if (!interiors.drawn) {
      this.#awake = false;
      if (this.#in) {
        this.#in = '';
        this.#last = time;
        picture.forget();
      }
      if (picture.megabytes && time - this.#last > KEPT) picture.dispose();
    }
  }

  /** Builds what draws the street into a picture while its block's inside is still being got ready, and not when somebody steps in. */
  prepare(block: BlockInfo): void {
    const { graphics, time } = this.world;
    if (this.#warm || !this.#picture || graphics.hidden || !this.world.stage.painted) return;
    this.#warm = true;
    this.#last = time;
    this.#stand(block);
    const eye = this.#first;
    eye.position.copy(graphics.view.position).sub(this.#apart);
    eye.quaternion.copy(graphics.view.quaternion);
    graphics.renderer.getDrawingBufferSize(this.#canvas);
    eye.aspect = this.#canvas.x / this.#canvas.y;
    this.#within(block, () => this.#picture!.look(this.#draw, eye, this.#apart, this.#low.set(0, 0), this.#high.set(1, 1), this.#canvas, SHARP));
    this.#picture.forget();
  }

  #stand({ min, size }: BlockInfo): void { this.#apart.set(min.x + size.x / 2, 0, min.z + size.z / 2); }

  readonly #draw = (camera: THREE.PerspectiveCamera, target: THREE.RenderTarget, height: number): void => this.world.graphics.drawStreet(camera, target, height);

  /** Leaves out what is of this block, and the figure of its host in the middle of it, for as long as `draw` runs. */
  #within({ host, min, size }: BlockInfo, draw: () => void): void {
    const { entities, crowd, panels, graphics: { renderer: { shadowMap } } } = this.world, shadows = shadowMap.enabled;
    // The crowd and the names of the street stay as they were when the visitor left it. Who is out there still, the hosts of the other blocks, is drawn each by itself.
    const hidden = [entities.people.get(host)?.avatar?.object, crowd?.crowd?.object, panels?.street].filter((one) => one?.visible);
    hole.value.set(min.x, min.z, min.x + size.x, min.z + size.z);
    for (const one of hidden) one!.visible = false;
    shadowMap.enabled = false;
    try {
      draw();
    } finally {
      hole.value.set(0, 0, 0, 0);
      for (const one of hidden) one!.visible = true;
      shadowMap.enabled = shadows;
    }
  }

  /** Called with every picture of the inside of `block`, right before it. */
  draw(block: BlockInfo, { camera, boxes }: Windowed): void {
    const { stats } = this, { time, graphics } = this.world, picture = this.#picture;
    stats.windows = boxes.length;
    stats.seen = stats.covers = stats.ms = 0;
    if (!picture) return;
    if (this.#in !== block.host) {
      this.#in = block.host;
      this.#since = time;
      this.#settled = false;
      this.#again = time + LOADING.again;
      picture.forget();
    }
    if (!boxes.length) {
      this.#awake = false;
      if (picture.megabytes) picture.dispose();
      return;
    }
    this.#stand(block);
    this.#frustum.setFromProjectionMatrix(this.#matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    const seen = boxes.filter((box) => this.#frustum.intersectsBox(box));
    stats.seen = seen.length;
    if (!seen.length || !this.#spread(seen, camera)) {
      this.#awake = false;
      return;
    }
    graphics.renderer.getDrawingBufferSize(this.#canvas);
    if (!picture.there || this.#moved(camera)) this.#went = time;
    let due = time - this.#went < GOES_ON;
    if (!this.#settled && time >= this.#again) {
      this.#settled = time - this.#since > LOADING.most || this.#there;
      this.#again = time + LOADING.again;
      due = true;
    }
    if (due) {
      const began = performance.now();
      this.#within(block, () => picture.look(this.#draw, camera, this.#apart, this.#low, this.#high, this.#canvas, SHARP));
      this.#last = time;
      this.#place.copy(camera.position);
      this.#turn.copy(camera.quaternion);
      this.#lens.copy(camera.projectionMatrix);
      this.#spot.set(this.#low.x, this.#low.y, this.#high.x, this.#high.y);
      this.#had.copy(this.#canvas);
      stats.drawn++;
      stats.covers = (this.#high.x - this.#low.x) * (this.#high.y - this.#low.y);
      stats.ms = performance.now() - began;
    }
    this.#awake = due || !this.#settled;
  }

  /** Whether the last picture is not what the visitor sees now, but for what moves out there. */
  #moved(camera: THREE.PerspectiveCamera): boolean {
    const { x, y, z, w } = this.#turn, { quaternion: to } = camera, had = this.#lens.elements, spot = this.#spot;
    return this.#place.distanceTo(camera.position) > MOVED.place || !this.#had.equals(this.#canvas)
      || Math.max(Math.abs(x - to.x), Math.abs(y - to.y), Math.abs(z - to.z), Math.abs(w - to.w)) > MOVED.way
      || camera.projectionMatrix.elements.some((one, n) => Math.abs(one - had[n]) > MOVED.way)
      || Math.max(Math.abs(spot.x - this.#low.x), Math.abs(spot.y - this.#low.y), Math.abs(spot.z - this.#high.x), Math.abs(spot.w - this.#high.y)) > MOVED.screen;
  }

  /** What of the screen these windows are in, from 0 to 1 from its top left, and whether that is anything. */
  #spread(boxes: readonly THREE.Box3[], camera: THREE.PerspectiveCamera): boolean {
    const low = this.#low.set(1, 1), high = this.#high.set(0, 0), at = this.#corner;
    for (const { min, max } of boxes) for (let n = 0; n < 8; n++) {
      at.set(n & 1 ? max.x : min.x, n & 2 ? max.y : min.y, n & 4 ? max.z : min.z).applyMatrix4(camera.matrixWorldInverse);
      // One that goes on behind the camera may be anywhere on the screen.
      if (at.z > -camera.near) {
        low.set(0, 0);
        high.set(1, 1);
        return true;
      }
      const { elements } = camera.projectionMatrix, x = .5 - at.x * elements[0] / at.z / 2, y = .5 + at.y * elements[5] / at.z / 2;
      low.set(Math.min(low.x, x), Math.min(low.y, y));
      high.set(Math.max(high.x, x), Math.max(high.y, y));
    }
    low.clampScalar(0, 1);
    high.clampScalar(0, 1);
    return high.x > low.x && high.y > low.y;
  }

  /** Whether all of the street is there that is to come. */
  get #there(): boolean {
    const { buildings, light, paint } = this.world;
    return !buildings.busy && !buildings.known.waiting && light.settled && paint.walls.idle && !paint.walls.busy;
  }

  destroy(): void { this.#forget(); }
}

declare module '../World' {
  interface Systems {
    windows: ClientWindows;
  }
}
