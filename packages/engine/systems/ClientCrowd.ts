// Ghosts on the street are drawn together by AvatarCrowd. A custom avatar draws its
// own skin nearby and shares baked poses in AvatarBatches beyond five metres.
// Farther off AvatarSprites draws a whole sheet of people at once,
// in the street or in the interior group their individual skins would stand in.
//
// A body farther off is also worked out less often (`Avatar.rate`): every frame up close, then 30, 15 and 5 times a
// second. Its particles move on by their clock in between, so it is only the hands and the wake that are slower.
//
// WHOEVER RIDES is drawn the same way: by a rig and a mesh of their own nearby, and farther off together, those who ride by
// AvatarBatches and what they ride by MountBatches. They never become a flat picture, since a mount from the side and from
// the front is two different things; beyond that distance both have a simpler mesh. A mount and its rider's body are worked out less often by
// the same tiers as a ghost, and five times a second out of the picture, for the sound of it and so that nothing jumps as it comes back.
//
// Nobody is drawn farther off than the person has chosen in the tablet (`see`), nor what they ride. It also has one node tell of the people on
// the street out to there who are no peers here (../entities/PlayerFar), from when the network is ready and again whenever that has come to rest.
//
// Its work is done when ./ClientStage has gathered everybody where the picture has them, which is the last thing
// before a picture: the camera and everybody have moved by then. Those it draws are hidden from the renderer for
// that picture alone, and shown again in `postTick`.

import { System } from './System';
import { EYE_HEIGHT } from '../extras/avatar/AvatarSkeleton';
import { Avatar, crowdDraws, type Drive } from '../extras/avatar/Avatar';
import { AvatarDetail } from '../extras/avatar/AvatarDetail';
import { AvatarSprites } from '../extras/avatar/AvatarSprites';
import { AvatarBatches } from '../extras/avatar/AvatarBatches';
import { AvatarCrowd } from '../extras/avatar/AvatarCrowd';
import type { Mount } from '../extras/avatar/Mount';
import { MountBatches } from '../extras/avatar/MountBatches';
import { peopleEnd } from '../extras/world/distance';
import { gone, peopleDistance } from '../extras/world/streetDistance';
import { land } from '../extras/world/relief';
import * as THREE from 'three/webgpu';

/** Beyond each distance in metres, the next rate: as seconds between two times a body is worked out. */
const TIERS = [12, 30, 70];
const RATES = [0, 1 / 30, 1 / 15, 1 / 5];
/** A body goes back to a quicker rate only this much inside its edge. */
const RETURN = 0.85;
/** Within this many metres riders and mounts have meshes of their own, and only so many of them, the nearest. */
const NEAR = 5;
const NEAREST = 8;
/** How long the distance that people are seen at has to stay put before the node is asked for another, in milliseconds. */
const WATCH_AFTER_MS = 400;

/** The rate `distance` metres off takes, for somebody whose tier was `was`. */
function tier(distance: number, was: number): number {
  let next = TIERS.findIndex((edge) => distance <= edge);
  if (next < 0) next = TIERS.length;
  if (was > next && distance > TIERS[next] * RETURN) next = was;
  return next;
}

export class ClientCrowd extends System {
  /** What draws the ghosts on the street, if they are drawn together (`crowdDraws`). */
  crowd: AvatarCrowd | null = null;

  readonly #tiers = new Map<Avatar, number>();
  readonly #sprites = new AvatarSprites();
  #batches = new AvatarBatches();
  readonly #baked: Avatar[] = [];
  readonly liveOnly = new URLSearchParams(location.search).get('crowdrigs') === 'live';
  readonly detail = new AvatarDetail();
  high = false;
  showcase = false;
  /** How far off anybody on the street is drawn, in metres across the ground (`see`). */
  end = peopleDistance(null);
  /** How far out the node was asked to tell of people, once there is one to ask. */
  #asked?: number;
  #asking?: ReturnType<typeof setTimeout>;
  readonly counts = { live: 0, baked: 0, sprites: 0 };
  /** What draws the mounts that are not among the nearest. */
  readonly mounts = new MountBatches();
  readonly #ridden: Mount[] = [];
  readonly #distances: number[] = [];
  /** How near riders and mounts have to be to have their own meshes: `NEAR`, or less where many are together. */
  #near = NEAR;
  readonly #distant: Avatar[] = [];
  readonly #billboards = new THREE.Group();
  readonly #street: Avatar[] = [];
  /** The avatars and mounts hidden from the renderer for this picture alone, to be shown again in `postTick`. */
  readonly #hidden: { object: THREE.Object3D }[] = [];
  readonly #posed: Avatar[] = [];
  readonly #frustum = new THREE.Frustum();
  readonly #projection = new THREE.Matrix4();
  readonly #bounds = new THREE.Sphere();
  #frame = -1;

  /** The synthetic triangle sweep changes page size along with its meshes. */
  resizeBatches(triangles: number): void {
    this.#batches.dispose();
    this.#batches = new AvatarBatches(triangles);
  }

  init(): void {
    this.world.stage.add(this.#billboards);
    this.world.stage.add(this.mounts.object);
    this.world.stage.keep(...this.mounts.spares());
    if (!crowdDraws) return;
    Avatar.crowded = true;
    this.crowd = new AvatarCrowd();
    this.world.stage.add(this.crowd.object);
    this.world.stage.keep(...this.crowd.spares());
  }

  start(): void {
    const { stage, network } = this.world;
    stage.on('gathered', (inside) => this.#gathered(inside));
    network.on('ready', () => network.watchCrowd(this.#asked = this.end));
  }

  /** Has people be seen as far as `metres`, and with null as far as before anybody chose. */
  see(metres: number | null): void {
    this.end = peopleDistance(metres);
    clearTimeout(this.#asking);
    // A slider being dragged comes by here with every step: the node hears of where it comes to rest.
    if (this.#asked !== undefined) this.#asking = setTimeout(() => {
      if (this.end !== this.#asked) this.world.network.watchCrowd(this.#asked = this.end);
    }, WATCH_AFTER_MS);
  }

  /** Whether somebody at `position` is near enough to be seen, and how much of them. Inside a block everybody is. */
  #reaches(avatar: Avatar, { x, z }: THREE.Vector3): boolean {
    const { position: eye } = this.world.graphics.view;
    avatar.gone = avatar.where === 'street' ? gone(Math.hypot(x - eye.x, z - eye.z), this.end) : 0;
    return avatar.gone < 1;
  }

  /** What of the world is in this tick's picture. */
  #seen(): THREE.Frustum {
    const { graphics: { view }, frame } = this.world;
    if (this.#frame !== frame) {
      this.#frame = frame;
      this.#projection.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse);
      this.#frustum.setFromProjectionMatrix(this.#projection, view.coordinateSystem, view.reversedDepth);
    }
    return this.#frustum;
  }

  /** What somebody at `position` takes up, where the land has them on the street. */
  #boundsOf(avatar: Avatar, position: THREE.Vector3): THREE.Sphere {
    const bounds = avatar.boundsAt(position, this.#bounds);
    if (avatar.where === 'street') bounds.center.y += land.ride(position.x, position.z, position.y) - land.under.value;
    return bounds;
  }

  /** How often somebody `distance` metres off is worked out, as `Avatar.rate` has it. */
  #rate(avatar: Avatar, distance: number): number {
    const next = tier(distance, this.#tiers.get(avatar) ?? 0);
    this.#tiers.set(avatar, next);
    return RATES[next];
  }

  /** PlayerRemote has interpolated this tick's position and controls have settled the view.
   * Test the same world-space bounds as the skin before solving any joints. */
  needsPose(avatar: Avatar, input: Drive): boolean {
    const { position, head, left, right } = input;
    const distance = position.distanceTo(this.world.graphics.view.position);
    // Of sculpted avatars only so many are drawn from their mesh, so those farther off are sprites from closer by.
    const reach = avatar.design?.sculpt && this.world.sculpts.reach;
    if (reach) avatar.detail(distance, reach, reach * 0.92);
    else avatar.detail(distance);
    if (avatar.mount) return this.#needsRide(avatar, position, distance);
    avatar.rate = 0;
    // Crouching plants the feet with inverse kinematics, just as a tracked wrist
    // needs a live arm. Both should still work away from the camera.
    const crouched = head.position.y - position.y < EYE_HEIGHT - 0.1;
    avatar.batch(distance, this.liveOnly || (this.showcase && this.high) || crouched || !!left || !!right || avatar.gesturing);
    avatar.inView = this.#reaches(avatar, position) && this.#seen().intersectsSphere(this.#boundsOf(avatar, position));
    avatar.aside = avatar.sprite || avatar.baked || !avatar.inView;
    if (!avatar.aside) this.#posed.push(avatar);
    return avatar.inView && !avatar.sprite;
  }

  /** The same for somebody who rides. How they sit follows tracked hands and gestures at any distance, and their mount goes on out of the picture. */
  #needsRide(avatar: Avatar, position: THREE.Vector3, distance: number): boolean {
    // Whoever wears a sculpted avatar keeps their mesh and their bones, however far off they ride.
    avatar.batch(distance, this.liveOnly || (this.showcase && this.high), this.#near);
    avatar.inView = this.#reaches(avatar, position) && this.#seen().intersectsSphere(this.#boundsOf(avatar, position));
    avatar.aside = avatar.baked || !avatar.inView;
    if (!avatar.aside) this.#posed.push(avatar);
    avatar.rate = this.liveOnly ? 0 : avatar.inView ? this.#rate(avatar, distance) : RATES[RATES.length - 1];
    return true;
  }

  #gathered(inside: boolean): void {
    const { stage, graphics, entities } = this.world;
    const camera: THREE.Camera = graphics.view;
    const eye = camera.getWorldPosition(scratch);
    const own = entities.player.avatar;
    peopleEnd.value = this.end;
    if (own && !own.drawsItself) own.drawsItself = true;
    this.#street.length = this.#distant.length = this.#baked.length = 0;
    this.counts.live = this.#ridden.length = this.#distances.length = 0;
    for (const avatar of Avatar.all) {
      if (avatar.mount?.object.visible && avatar !== own) this.#ridden.push(avatar.mount);
      if (avatar.design) {
        if (avatar === own || (avatar.where === 'inside') !== inside || !avatar.object.visible) continue;
        if (avatar.inView) {
          if (avatar.sprite) this.#distant.push(avatar);
          else if (avatar.baked) this.#baked.push(avatar);
          else {
            this.counts.live++;
            if (this.high && !avatar.design.sculpt) this.detail.consider(avatar, eye, this.showcase);
          }
        }
        // Three still visits the bones of a visible group even if its skin is hidden.
        if (avatar.aside) {
          avatar.object.visible = false;
          this.#hidden.push(avatar);
        }
        continue;
      }
      if (!avatar.ghost) continue;
      // The person's own avatar is always worked out in every frame: it is right in front of them.
      if (avatar !== own) {
        const { position } = avatar.object;
        avatar.rate = this.#rate(avatar, position.distanceTo(eye));
        if (avatar.mount && !this.#seen().intersectsSphere(this.#boundsOf(avatar, position))) avatar.rate = RATES[RATES.length - 1];
      }
      // The person's own avatar draws itself, as it does inside: one avatar costs little, and it is the one whose
      // being shown, hidden or held the page goes by.
      const drawnHere = this.crowd !== null && avatar !== own && avatar.where === 'street' && stage.onStreet(avatar.object);
      // A rig of twenty-odd bones whose meshes are hidden is still walked by the scene's matrices and by the
      // renderer, once each a frame, which for a thousand people is most of a frame: the scene leaves it alone
      // (`aside`), and the renderer does not see it (below).
      avatar.aside = drawnHere;
      if (drawnHere) this.#street.push(avatar);
    }
    if (this.high) this.detail.draw(eye, own, this.showcase);
    else if (this.detail.count) this.detail.dispose();
    this.counts.sprites = this.#distant.length;
    this.counts.baked = this.#baked.length;
    this.#batches.draw(this.#baked, eye, this.#billboards);
    this.#sprites.draw(this.#distant, eye, this.#billboards);
    this.#drawMounts(inside, eye);
    for (const avatar of this.#tiers.keys()) if (!Avatar.all.has(avatar)) this.#tiers.delete(avatar);
    // Inside a block the street is not drawn at all.
    if (this.crowd && !inside) {
      this.crowd.draw(this.#street, camera, this.end);
      for (const avatar of this.#street) {
        avatar.object.visible = false;
        this.#hidden.push(avatar);
      }
    }
  }

  /** Inside a block nobody rides, and the street is not drawn. */
  #drawMounts(inside: boolean, eye: THREE.Vector3): void {
    if (inside) this.#ridden.length = 0;
    for (const { object } of this.#ridden) {
      const distance = object.position.distanceTo(eye);
      if (distance < NEAR) this.#distances.push(distance);
    }
    // Where many are close together the nearest few alone are drawn each by their own.
    this.#near = this.#distances.length > NEAREST ? this.#distances.sort((a, b) => a - b)[NEAREST - 1] : NEAR;
    this.mounts.draw(this.#ridden, eye, this.#seen(), this.liveOnly ? Infinity : this.#near, (mount) => {
      mount.object.visible = false;
      this.#hidden.push(mount);
    }, this.end);
  }

  /** Shows the avatars and the mounts hidden for the picture again, which has been drawn. */
  postTick(): void {
    for (const { object } of this.#hidden) object.visible = true;
    this.#hidden.length = 0;
    // Skip the stage's early matrix pass over the previous poses. needsPose enables
    // the renderer's pass once the new view and peer positions are available.
    for (const avatar of this.#posed) avatar.aside = true;
    this.#posed.length = 0;
  }

  destroy(): void {
    clearTimeout(this.#asking);
    if (this.crowd) Avatar.crowded = false;
    this.crowd?.dispose();
    this.detail.dispose();
    this.#batches.dispose();
    this.#sprites.dispose();
    this.mounts.dispose();
    this.world.stage.remove(this.mounts.object);
    this.world.stage.remove(this.#billboards);
  }
}

const scratch = new THREE.Vector3();

declare module '../World' {
  interface Systems {
    crowd: ClientCrowd;
  }
}
