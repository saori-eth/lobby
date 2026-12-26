// The street as a window inside a block shows it: the picture, and what a surface reads it with. When it is drawn is up to ../../systems/ClientWindows.
//
// It is drawn from the visitor's own eye, and only as much of it as the windows cover on the screen. A window reads it where its own point was on the screen when it was drawn, so a
// picture that was drawn from where the camera still stands is right to the pixel, however old it is.
//
// Places are in the frame of the block's inside. The picture holds colours as the street writes them, which is as the screen shows them.

import * as THREE from 'three/webgpu';
import { Fn, If, cameraPosition, clamp, mix, normalize, positionWorld, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';

type Vec3 = THREE.Node<'vec3'>;
// What samples a texture is typed more loosely than it is used here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** What there is this way in place of a street that is not there: black ground, and a sky that is a little less so. */
export function nothing(look: Vec3): Vec3 { return mix(vec3(0, .004, .012), vec3(.012, .03, .06), smoothstep(-.02, .3, look.y)) as Vec3; }

/** Draws the street with a camera that stands in the world into a target, of which it fills so many pixels from the top. */
export type DrawStreet = (camera: THREE.PerspectiveCamera, target: THREE.RenderTarget, height: number) => void;

const none = () => Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true });

/** How many bytes a pixel of it takes: its colour, and four samples of colour and of depth to draw it with. */
const BYTES = 4 + 4 * (4 + 4);

export class StreetPicture {
  readonly #picture = texture(none());
  /** Whether there is a picture to show. */
  readonly #there = uniform(0);
  /** What takes a place of the inside to its place in the picture, and how much of the picture is in use. */
  readonly #seen = uniform(new THREE.Matrix4());
  readonly #used = uniform(new THREE.Vector2(1, 1));
  readonly #camera = new THREE.PerspectiveCamera();
  readonly #size = new THREE.Vector2();
  #target?: THREE.RenderTarget;

  /** The colour of the street through a point of a surface, as the screen shows it. `moved` moves that point, in metres. */
  node(moved: THREE.Node | null = null): Vec3 {
    return Fn(() => {
      const point = (moved ? positionWorld.add(vec3(moved as Any)) : positionWorld).toVar() as unknown as Vec3;
      const colour = nothing(normalize(point.sub(cameraPosition)) as unknown as Vec3).toVar();
      If(this.#there.greaterThan(.5), () => {
        const clip = this.#seen.mul(vec4(point, 1)).toVar(), at = clip.xy.div(clip.w).mul(vec2(.5, -.5)).add(.5);
        // Not over the edge of what was drawn: a window seen in a mirror may lie anywhere.
        colour.assign((this.#picture as Any).sample(clamp(at, .001, .999).mul(this.#used)).level(0).rgb);
      });
      return colour;
    })() as unknown as Vec3;
  }

  /** How many MB of the graphics card's memory it takes now. */
  get megabytes(): number { return this.#target ? (this.#target.width * this.#target.height * BYTES) / 2 ** 20 : 0; }

  /** Whether a picture is shown. */
  get there(): boolean { return this.#there.value > .5; }

  /**
   * Draws what the visitor sees through what is between `low` and `high` on the screen, from 0 to 1 from its top left. `eye` is the camera of the inside, which is `apart` from there in the
   * world and whose canvas has so many pixels, `sharp` times which the picture has.
   */
  look(draw: DrawStreet, eye: THREE.PerspectiveCamera, apart: THREE.Vector3, low: THREE.Vector2, high: THREE.Vector2, canvas: THREE.Vector2, sharp: number): void {
    const full = this.#size.set(Math.max(16, Math.round(canvas.x * sharp)), Math.max(16, Math.round(canvas.y * sharp)));
    const x = Math.max(0, Math.floor(low.x * full.x) - 2), y = Math.max(0, Math.floor(low.y * full.y) - 2);
    const w = Math.min(full.x, Math.ceil(high.x * full.x) + 2) - x, h = Math.min(full.y, Math.ceil(high.y * full.y) + 2) - y;
    if (w <= 0 || h <= 0) return;
    if (this.#target && (this.#target.width !== full.x || this.#target.height !== full.y)) this.#target.setSize(full.x, full.y);
    const target = (this.#target ??= new THREE.RenderTarget(full.x, full.y, {
      samples: 4, depthTexture: new THREE.DepthTexture(full.x, full.y, THREE.FloatType), minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    }));
    const camera = this.#camera;
    camera.fov = eye.fov;
    camera.aspect = eye.aspect;
    camera.near = 0.1;
    camera.far = eye.far;
    camera.position.copy(eye.position).add(apart);
    camera.quaternion.copy(eye.quaternion);
    camera.setViewOffset(full.x, full.y, x, y, w, h);
    target.viewport.set(0, 0, w, h);
    target.scissor.set(0, 0, w, h);
    target.scissorTest = true;
    draw(camera, target, h);
    // The same camera where the inside has it.
    const { value } = this.#seen;
    value.copy(camera.matrixWorld).setPosition(eye.position).invert().premultiply(camera.projectionMatrix);
    this.#used.value.set(w / full.x, h / full.y);
    this.#there.value = 1;
    if (this.#picture.value !== target.texture) this.#swap(target.texture);
  }

  /** Has the windows show no street until it is drawn again. */
  forget(): void { this.#there.value = 0; }

  /** Lets go of all of it. It can be used again. */
  dispose(): void {
    this.forget();
    if (!this.#target) return;
    const old = this.#target;
    this.#target = undefined;
    this.#picture.value = none();
    // What was bound with it may still be on its way to the graphics card.
    setTimeout(() => old.dispose(), 1000);
  }

  #swap(next: THREE.Texture): void {
    const old = this.#picture.value;
    this.#picture.value = next;
    setTimeout(() => old.dispose(), 1000);
  }
}
