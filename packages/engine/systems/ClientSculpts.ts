// Sculpted avatars (../extras/sculpt): characters that somebody's agent sculpted in full detail, cut down to a few thousand triangles and painted with
// strokes. What comes over the network is a file of some fifteen thousand bytes. This has it worked out by a worker, for each avatar once however many wear it, has it
// painted by the graphics card, and settles who is near enough to be drawn from their mesh: the nearest, and everybody else is a small picture (./ClientCrowd).
//
// Nothing is made or built for them before the first one comes by.
import * as THREE from 'three/webgpu';
import { sha256 } from '@noble/hashes/sha2.js';
import { System } from './System';
import type { Avatar } from '../extras/avatar/Avatar';
import type { Design } from '../extras/avatar/AvatarDesign';
import { portrait } from '../extras/avatar/AvatarPortrait';
import { createRig } from '../extras/avatar/AvatarSkeleton';
import type { Sheet } from '../extras/sculpt/SculptCanvas';
import { SculptFigure } from '../extras/sculpt/SculptFigure';
import { SculptModel } from '../extras/sculpt/SculptModel';
import { SculptPictures, ROOM } from '../extras/sculpt/SculptPictures';
import { SculptPlans } from '../extras/sculpt/SculptPlans';

/** Up to how many metres off somebody is drawn from their mesh at all, however few there are. */
const REACH = 22;
/** How many are drawn from their mesh at the most, on a computer and on a phone. */
const MOST = 24, MOST_LIGHT = 10;
/** How many pixels wide the largest pictures are, on each. */
const WIDE = 1024, WIDE_LIGHT = 512;
/** How many avatars are kept that nobody has worn for the longest. */
const KEPT = 48;

export class ClientSculpts extends System {
  readonly #plans = new SculptPlans();
  /** Those that were worked out, the one that was asked for last at the end, and those that are being. */
  readonly #known = new Map<string, Design>();
  readonly #coming = new Map<string, Promise<Design | undefined>>();
  /** What there is to paint of those that have just come. It is large, so it is kept for a moment only. */
  readonly #sheets = new WeakMap<SculptModel, Sheet>();
  readonly #near = new Map<SculptModel, number>();
  /** How far off each of those around is who wears one, whether or not they are seen now. */
  readonly #metres: number[] = [];
  /** Those that somebody takes a picture of. */
  readonly #sitting = new Set<SculptModel>();
  #pictures?: SculptPictures;
  /** Nobody is drawn before the renderer has built what it takes, off the frames. */
  #built?: Promise<unknown>;
  #light = false;
  #reach = REACH;
  /** How many are drawn from their mesh now. */
  count = 0;

  /** Within how many metres somebody is drawn from their mesh. */
  get reach(): number { return this.#reach; }
  /** How many pictures were painted, and whether there is none to be painted now. */
  get painting(): { painted: number; idle: boolean } { return { painted: this.#pictures?.painted ?? 0, idle: !this.#coming.size && (this.#pictures?.idle ?? true) }; }

  init(): void {
    this.#light = matchMedia('(pointer: coarse)').matches || this.world.graphics.backend !== 'webgpu';
  }

  /** The avatar that a file holds, once there is all that it takes to draw it, or nothing if there is none in it. */
  load(bytes: Uint8Array): Promise<Design | undefined> {
    const code = `sculpt:${[...sha256(bytes)].map((n) => n.toString(16).padStart(2, '0')).join('')}`, known = this.#known.get(code);
    if (known) {
      this.#known.delete(code);
      this.#known.set(code, known);
      return Promise.resolve(known);
    }
    let coming = this.#coming.get(code);
    if (!coming) this.#coming.set(code, (coming = this.#make(code, bytes).finally(() => this.#coming.delete(code))));
    return coming;
  }

  async #make(code: string, bytes: Uint8Array): Promise<Design | undefined> {
    const plan = await this.#plans.of(bytes);
    if (!plan) return;
    const still = await this.#paint().still(plan.sheet);
    if (!still) return;
    const model = new SculptModel(bytes, plan.mesh, still), { scale } = model.frame;
    await (this.#built ??= this.#build(model));
    this.#sheets.set(model, plan.sheet);
    setTimeout(() => this.#sheets.delete(model), 5000);
    const design: Design = { body: 'humanoid', scale: new THREE.Vector3(scale, scale, scale), legless: false, bytes: bytes.length, code, geometry: model.geometry, triangles: model.triangles, sculpt: model };
    this.#known.set(code, design);
    if (this.#known.size > KEPT) for (const [old, { sculpt }] of this.#known) {
      if (this.#near.has(sculpt!)) continue;
      this.#known.delete(old);
      break;
    }
    return design;
  }

  #paint(): SculptPictures {
    return (this.#pictures ??= new SculptPictures(this.#light ? WIDE_LIGHT : WIDE, async (model) => this.#sheets.get(model) ?? (await this.#plans.of(model.bytes))?.sheet));
  }

  /** Has the renderer build what everybody is drawn with who wears one, as `ClientStage.keep` does for what is there from the start: one figure that is never drawn and never given up. */
  #build(model: SculptModel): Promise<unknown> {
    const { graphics: { renderer, camera }, stage: { scene } } = this.world, { object } = new SculptFigure(model, createRig(model.frame.measure), 'street');
    for (const part of object.children) part.frustumCulled = false;
    return renderer.compileAsync(object, camera, scene).catch(() => undefined);
  }

  /** Everybody has moved, and the picture is not begun. */
  postLateUpdate(): void {
    if (!this.#pictures) return;
    const { entities, graphics } = this.world, eye = graphics.view.getWorldPosition(scratch), own = entities.player.avatar;
    this.#near.clear();
    this.count = this.#metres.length = 0;
    if (own?.object.visible) this.#see(own, eye);
    for (const { avatar } of entities.people.values()) {
      if (!avatar.design?.sculpt || !avatar.object.visible) continue;
      this.#metres.push(avatar.object.position.distanceTo(eye));
      if (!avatar.aside) this.#see(avatar, eye);
    }
    for (const model of this.#sitting) this.#near.set(model, 1);
    // The nearest are drawn from their mesh, so as many as there is a place for on the pictures. Those who are not seen now count too: nobody changes
    // because somebody turned around. Whoever is a small picture stays one until they are well within (`Avatar.detail`).
    const most = Math.min(ROOM - 2, this.#light ? MOST_LIGHT : MOST) - 1;
    this.#reach = Math.min(REACH, this.#metres.sort((a, b) => a - b)[most] ?? REACH);
    this.#pictures.update(graphics.renderer, this.#near);
  }

  #see({ figure, object }: Avatar, eye: THREE.Vector3): void {
    if (!figure) return;
    // From the eyes of whoever looks to theirs.
    const metres = Math.hypot(object.position.x - eye.x, object.position.y + 1.5 - eye.y, object.position.z - eye.z);
    figure.seen(metres);
    this.count++;
    this.#near.set(figure.model, Math.min(metres, this.#near.get(figure.model) ?? Infinity));
  }

  /** A picture of somebody as they are drawn up close, with the arms down, turned by `yaw`. `size` is a multiple of 64. It shows `metres` from `top` down, or all of a sculpted one. */
  async picture(design: Design, yaw = 0, size = 256, metres?: number, top?: number): Promise<HTMLCanvasElement> {
    const { sculpt: model } = design;
    if (!model) return portrait(design, yaw, size, metres, top);
    metres ??= model.tall * 1.1;
    top ??= model.tall * 1.05;
    const { renderer, backend } = this.world.graphics, rig = createRig(model.frame.measure), figure = new SculptFigure(model, rig, 'street'), root = new THREE.Group().add(figure.object), studio = new THREE.Scene().add(root), into = new THREE.RenderTarget(size, size, { samples: 4 });
    for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
      rig.bones[`${side}UpperArm`].rotation.z = 1.3 * sign;
      rig.bones[`${side}LowerArm`].rotation.y = -0.2 * sign;
    }
    figure.follow();
    rig.root.updateMatrixWorld(true);
    figure.seen(3);
    root.rotation.y = yaw;
    // As if they stood close by, until they are painted.
    this.#sitting.add(model);
    const end = performance.now() + 4000;
    while (model.spot.w < 0 && performance.now() < end) await new Promise((done) => setTimeout(done, 30));
    this.#sitting.delete(model);
    // The eye is far off, so that the picture has next to no perspective, and looks from −Z, where they face.
    const camera = new THREE.PerspectiveCamera((2 * Math.atan(metres / 2 / 12) * 180) / Math.PI, 1, 8, 16);
    camera.position.set(0, top - metres / 2, -12);
    camera.lookAt(0, top - metres / 2, 0);
    camera.updateMatrixWorld();
    const before = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color() as never), alpha = renderer.getClearAlpha();
    try {
      renderer.setRenderTarget(into);
      renderer.setClearColor(0, 0);
      renderer.render(studio, camera);
    } finally {
      renderer.setRenderTarget(before);
      renderer.setClearColor(clear, alpha);
    }
    const pixels = (await renderer.readRenderTargetPixelsAsync(into, 0, 0, size, size)) as Uint8Array, made = document.createElement('canvas'), row = size * 4;
    figure.dispose();
    into.dispose();
    made.width = made.height = size;
    const context = made.getContext('2d')!, image = context.createImageData(size, size);
    for (let y = 0; y < size; y++) image.data.set(pixels.subarray(y * row, (y + 1) * row), (backend === 'webgpu' ? y : size - 1 - y) * row);
    context.putImageData(image, 0, 0);
    return made;
  }

  destroy(): void {
    this.#plans.dispose();
    this.#pictures?.dispose();
    this.#known.clear();
  }
}

const scratch = new THREE.Vector3();

declare module '../World' {
  interface Systems {
    sculpts: ClientSculpts;
  }
}
