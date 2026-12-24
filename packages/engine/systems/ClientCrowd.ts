// Ghosts on the street are drawn together by AvatarCrowd. A custom avatar draws its
// own skin nearby and shares baked poses in AvatarBatches beyond five metres.
// Farther off AvatarSprites draws a whole sheet of people at once,
// in the street or in the interior group their individual skins would stand in.
//
// A body farther off is also worked out less often (`Avatar.rate`): every frame up close, then 30, 15 and 5 times a
// second. Its particles move on by their clock in between, so it is only the hands and the wake that are slower.
//
// It also has one node tell of the people on the street out to the view distance who are no peers here
// (../entities/PlayerFar), from when the network is ready and again whenever the view distance comes to rest.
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
import { fogFar } from '../extras/world/fog';
import { land } from '../extras/world/relief';
import * as THREE from 'three/webgpu';

/** Beyond each distance in metres, the next rate: as seconds between two times a body is worked out. */
const TIERS = [12, 30, 70];
const RATES = [0, 1 / 30, 1 / 15, 1 / 5];
/** A body goes back to a quicker rate only this much inside its edge. */
const RETURN = 0.85;
/** How long the view distance has to stay put before the node is asked for another radius, in milliseconds. */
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
  readonly counts = { live: 0, baked: 0, sprites: 0 };
  readonly #distant: Avatar[] = [];
  readonly #billboards = new THREE.Group();
  readonly #street: Avatar[] = [];
  /** The avatars hidden from the renderer for this picture alone, to be shown again in `postTick`. */
  readonly #hidden: Avatar[] = [];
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
    if (!crowdDraws) return;
    Avatar.crowded = true;
    this.crowd = new AvatarCrowd();
    this.world.stage.add(this.crowd.object);
    this.world.stage.keep(...this.crowd.spares());
  }

  start(): void {
    const { stage, network, graphics } = this.world;
    stage.on('gathered', (inside) => this.#gathered(inside));
    network.on('ready', () => {
      let asked = -1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const watch = () => {
        timer = undefined;
        const metres = Math.round(graphics.viewDistance);
        if (metres === asked) return;
        asked = metres;
        network.watchCrowd(metres);
      };
      watch();
      // A slider being dragged changes the distance on every step: the node hears of where it comes to rest.
      graphics.on('horizon', () => {
        clearTimeout(timer);
        timer = setTimeout(watch, WATCH_AFTER_MS);
      });
    });
  }

  /** PlayerRemote has interpolated this tick's position and controls have settled the view.
   * Test the same world-space bounds as the skin before solving any joints. */
  needsPose(avatar: Avatar, input: Drive): boolean {
    const { position, head, left, right } = input;
    const { graphics: { view }, frame } = this.world;
    if (this.#frame !== frame) {
      this.#frame = frame;
      this.#projection.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse);
      this.#frustum.setFromProjectionMatrix(this.#projection, view.coordinateSystem, view.reversedDepth);
    }
    const distance = position.distanceTo(view.position);
    avatar.detail(distance);
    // Crouching plants the feet with inverse kinematics, just as a tracked wrist
    // needs a live arm. Both should still work away from the camera.
    const crouched = head.position.y - position.y < EYE_HEIGHT - 0.1;
    avatar.batch(distance, this.liveOnly || (this.showcase && this.high) || crouched || !!left || !!right || avatar.gesturing);
    const bounds = avatar.boundsAt(position, this.#bounds);
    if (avatar.where === 'street') bounds.center.y += land.ride(position.x, position.z, position.y) - land.under.value;
    avatar.inView = this.#frustum.intersectsSphere(bounds);
    avatar.aside = avatar.sprite || avatar.baked || !avatar.inView;
    if (!avatar.aside) this.#posed.push(avatar);
    return avatar.inView && !avatar.sprite;
  }

  #gathered(inside: boolean): void {
    const { stage, graphics, entities } = this.world;
    const camera: THREE.Camera = graphics.view;
    const eye = camera.getWorldPosition(scratch);
    const own = entities.player.avatar;
    if (own && !own.drawsItself) own.drawsItself = true;
    this.#street.length = this.#distant.length = this.#baked.length = 0;
    this.counts.live = 0;
    for (const avatar of Avatar.all) {
      if (avatar.design) {
        if (avatar === own || (avatar.where === 'inside') !== inside || !avatar.object.visible) continue;
        if (avatar.inView) {
          if (avatar.sprite) this.#distant.push(avatar);
          else if (avatar.baked) this.#baked.push(avatar);
          else {
            this.counts.live++;
            if (this.high) this.detail.consider(avatar, eye, this.showcase);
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
        const distance = avatar.object.position.distanceTo(eye);
        const was = this.#tiers.get(avatar) ?? 0;
        const now = tier(distance, was);
        this.#tiers.set(avatar, now);
        avatar.rate = RATES[now];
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
    for (const avatar of this.#tiers.keys()) if (!Avatar.all.has(avatar)) this.#tiers.delete(avatar);
    // Inside a block the street is not drawn at all.
    if (this.crowd && !inside) {
      this.crowd.draw(this.#street, camera, fogFar.value);
      for (const avatar of this.#street) {
        avatar.object.visible = false;
        this.#hidden.push(avatar);
      }
    }
  }

  /** Shows the avatars hidden for the picture again, which has been drawn. */
  postTick(): void {
    for (const avatar of this.#hidden) avatar.object.visible = true;
    this.#hidden.length = 0;
    // Skip the stage's early matrix pass over the previous poses. needsPose enables
    // the renderer's pass once the new view and peer positions are available.
    for (const avatar of this.#posed) avatar.aside = true;
    this.#posed.length = 0;
  }

  destroy(): void {
    if (this.crowd) Avatar.crowded = false;
    this.crowd?.dispose();
    this.detail.dispose();
    this.#batches.dispose();
    this.#sprites.dispose();
    this.world.stage.remove(this.#billboards);
  }
}

const scratch = new THREE.Vector3();

declare module '../World' {
  interface Systems {
    crowd: ClientCrowd;
  }
}
