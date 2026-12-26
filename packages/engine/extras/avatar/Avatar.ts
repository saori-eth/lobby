// The same pose drives the humanoid skin or the ghost's particle emitters.
//
// Whoever has legs walks, on the street and inside blocks. In the air the head leads, with
// the other joints swinging below it, and so it does everywhere for the ghost and for a
// drawing without legs. Both poses support tracked hands and layers, and the avatar eases
// from one into the other (./AvatarLocomotion).
//
// Whoever wears a sculpted avatar (../sculpt) has a skeleton with that character's own measures, and its mesh in place of the skin.

import * as THREE from 'three';
import { identityTint } from '../world/tint';
import { animations, type Animation, type Motion } from './AvatarAnimations';
import { Footwork, cadence, groundPose, jumpPose } from './AvatarGait';
import { quadrupedPose } from './AvatarMotion';
import { CYCLE, sampleRows } from './AvatarBake';
import { retainDesign, releaseDesign, type Design } from './AvatarDesign';
import { buildBase } from './AvatarBase';
import { Ghost, GHOST_SCALE } from './AvatarGhost';
import { FloatMotion } from './AvatarFloat';
import { reach, setWorldQuaternion } from './AvatarIK';
import { Locomotion } from './AvatarLocomotion';
import { AURA_HEAD, contactGeometry, materials } from './AvatarMaterial';
import { SculptFigure } from '../sculpt/SculptFigure';
import { rearOf, seatUnder, type Mount } from './Mount';
import { land } from '../world/relief';
import { Pose } from './AvatarPose';
import { RidingPose, sharedRig } from './RidingPose';
import { EYE_HEIGHT, JOINT, SIDES, createRig, measure, foot, hand, lowerArm, lowerLeg, upperArm, upperLeg, type JointName, type Rig, type Side } from './AvatarSkeleton';

/** Where a tracked thing is, in the world. */
export interface Tracked {
  position: THREE.Vector3;
  rotation: THREE.Quaternion;
}

/** What is known of the person this frame. */
export interface Drive {
  /** Where their feet are: on what they stand on, or above it. */
  position: THREE.Vector3;
  /** How high that is, or what is under them in the air: the ground, which is at 0, unless they are on a floor of a block. */
  floor?: number;
  head: Tracked;
  /** Each hand, if it is tracked. */
  left: Tracked | null;
  right: Tracked | null;
  /** How fast they go as they are first seen, in metres a second, if that is known. */
  velocity?: THREE.Vector3;
}

// A local preview choice shared by the player and peers in this tab.
export const useGhost = new URLSearchParams(location.search).get('avatar') !== 'humanoid';
/**
 * Whether ghosts on the street are drawn all together by ../systems/ClientCrowd, and not each by its own meshes.
 * `?crowddraw=each` draws them each by their own, as before, to compare.
 */
export const crowdDraws = useGhost && new URLSearchParams(location.search).get('crowddraw') !== 'each';
/** How far above the ground a person's shadow is gone, in metres. */
const SHADOW_HEIGHT = 8;
const SKIN_BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.5);
const ARM = { 1: new THREE.Vector3(1, 0, 0), [-1]: new THREE.Vector3(-1, 0, 0) } as Record<Side, THREE.Vector3>;
const LEG = new THREE.Vector3(0, -1, 0);
/** Turns a hand from the T-pose, where its fingers point sideways, to pointing where a tracked hand points (−Z). */
const GRIP = {
  1: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
  [-1]: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2),
} as Record<Side, THREE.Quaternion>;
const IDENTITY = new THREE.Quaternion();
const UNIT = new THREE.Vector3(1, 1, 1);

const whole = new Pose();
const moving = new Pose();
const jumping = new Pose();
const seated = new Pose();
const upright = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const euler = new THREE.Euler();
const step = new THREE.Vector3();
const headStep = new THREE.Vector3();
const forwards = new THREE.Vector3();
const rightwards = new THREE.Vector3();
const pole = new THREE.Vector3();
const quaternion = new THREE.Quaternion();
const relative = new THREE.Quaternion();
const grasp = new THREE.Quaternion();
const limb = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];

const smoothstep = (x: number, from: number, to: number) => THREE.MathUtils.smoothstep(x, from, to);

export class Avatar {
  /** Every avatar there is and has not been disposed of: ../systems/ClientCrowd draws those of them that stand in the street's scene. */
  static readonly all = new Set<Avatar>();
  /**
   * Whether ../systems/ClientCrowd draws the ghosts on the street, which it says as it begins. A ghost there then
   * leaves its own meshes hidden, and so never has the renderer make anything for them, unless it draws itself.
   */
  static crowded = false;

  /** Add this to the scene. */
  readonly object: THREE.Group;
  private rig?: Rig;
  readonly rows = new THREE.Vector3();
  lift = 0;
  baked = false;
  inView = true;
  /** How far from the eye they are, in metres, as of the last `detail`. */
  distance = 0;
  /** How much of them is gone, 0 to 1, who are about as far off as people are seen (../world/streetDistance). ../systems/ClientCrowd sets it. */
  get gone(): number { return this.left; }
  set gone(much: number) {
    this.left = much;
    if (this.sculpted) this.sculpted.gone = much;
  }
  private left = 0;
  get rigged(): boolean { return !!this.rig; }
  get gesturing(): boolean { return !!this.layer; }
  contact?: THREE.Mesh;
  aura?: THREE.Mesh;
  private mesh?: THREE.Mesh;
  private readonly seed: number;
  private readonly identity: string;
  private readonly remote: boolean;
  private defaultGhost: Ghost | null = null;
  private skin?: THREE.SkinnedMesh;
  /** What is drawn of them instead if they wear a sculpted avatar. */
  private sculpted?: SculptFigure;
  private drawing?: Design;
  private distant = false;
  /**
   * How often the body is worked out, as seconds between two times: 0 is in every frame. In between, the avatar
   * only goes where its person is, and its particles keep moving. ../systems/ClientCrowd sets it by distance.
   */
  rate = 0;
  /** The seconds since the body was last worked out. */
  private skipped = 0;
  /** Where the avatar is drawn: as the street draws people, or inside a block (`stand`). */
  where: 'street' | 'inside' = 'street';
  /**
   * Whether the scene leaves its matrices alone, which ../systems/ClientCrowd has while it draws it. The crowd
   * works out the few it reads itself, and `drive` those of the rig it uses. A rig of twenty-odd bones walked by the
   * scene in every frame is most of a frame for a thousand people. (Setting three's `matrixWorldAutoUpdate`
   * does not do it: a scene whose own matrix is worked out again forces all that hangs under it.)
   */
  aside = false;
  /**
   * How high the land is that the person stands on, in metres (../world/relief): all that they are drawn with, and what they ride, is raised by this one number, or they would bend
   * wherever the land does.
   */
  get stands(): number { return this.stood; }
  private set stands(high: number) {
    this.stood = high;
    for (const part of [this.mesh, this.aura, this.skin]) if (part) part.userData.stands = high;
    if (this.sculpted) this.sculpted.stands = high;
    if (this.mount) this.mount.stands = high;
  }
  private stood = 0;
  /** How much higher or lower than the land right under them the wheels have their mount (`Mount.lie`), as they were last worked out. */
  private wheeled = 0;
  private float?: FloatMotion;
  private steps?: Footwork;
  private lead: Side = 1;
  private readonly locomotion = new Locomotion();
  private readonly last = new THREE.Vector3();
  private readonly lastHead = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private yaw = 0;
  private time = 0;
  private readonly firstStep: number;
  private phase = 0;
  private started = false;
  /** What the person rides, and how far they are up on it, from 0 to 1: they step up and down over a moment. */
  mount?: Mount;
  private up = 0;
  /** Whether they ride something that this page cannot show, and float along where they would be on it. */
  floats = false;
  /** Where their place on it is from their feet, and which way that is turned, in the world. */
  private readonly saddle = new THREE.Vector3();
  private readonly tilt = new THREE.Quaternion();
  /** How far they have turned since the mount was last worked out, in radians. */
  private coasted = 0;
  /** How they sit on it while they are drawn with others (`baked`). */
  private seated?: RidingPose;
  /** The pose they stepped up or down from, while they do. */
  private from?: Pose;
  private layer: { animation: Animation; since: number; weight: number; until: number } | null = null;

  /** Identity determines the colours. The animation seed can vary between sessions. */
  constructor(identity: string, seed: number, remote = false) {
    this.identity = identity;
    this.remote = remote;
    this.object = new THREE.Group();
    // Its turn is written as a quaternion. In three's own order the angle about Y read from that ends at a quarter turn
    // either way, so whoever looks south would be drawn as if they looked north.
    this.object.rotation.order = 'YXZ';
    this.seed = seed;
    // Start near mid-stance, with either foot leading, so people who leave
    // together don't march in lockstep. Keep cadence tied to ground speed.
    this.firstStep = Math.round(seed) % 2 ? 0.25 : 0.75;
    this.object.visible = false;
    const update = this.object.updateMatrixWorld.bind(this.object);
    this.object.updateMatrixWorld = (force?: boolean) => {
      if (!this.aside) update(force);
    };
    if (!remote) this.makeDefault();
    Avatar.all.add(this);
  }

  private makeDefault(): void {
    const identity = this.identity;
    let glowTint: THREE.Color;
    if (useGhost) {
      this.rig = createRig(measure());
      this.defaultGhost = new Ghost(identity);
      this.mesh = this.defaultGhost.points;
      glowTint = this.defaultGhost.glowTint;
    } else {
      this.defaultGhost = null;
      const tint = identityTint(identity);
      glowTint = new THREE.Color(tint);
      const base = buildBase(tint);
      this.rig = createRig(base.measure);
      const mesh = new THREE.SkinnedMesh(base.geometry, materials.street.body);
      mesh.bind(this.rig.skeleton);
      mesh.userData.stands = this.stood;
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.7);
      mesh.boundingBox = new THREE.Box3(new THREE.Vector3(-1.7, -0.8, -1.7), new THREE.Vector3(1.7, 2.6, 1.7));
      this.mesh = mesh;
    }
    this.float = new FloatMotion(this.rig.measure);
    this.object.add(this.rig.bones.hips);
    this.rig.root = this.object;

    this.contact = new THREE.Mesh(contactGeometry(), materials.street.contact);
    const scale = this.ghost ? GHOST_SCALE : 1;
    this.contact.scale.setScalar(scale);
    this.contact.userData.tint = glowTint;
    this.contact.userData.strength = 1;
    this.aura = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 2.2), materials.street.aura);
    this.aura.userData.scale = scale;
    this.aura.userData.tint = glowTint;
    this.aura.userData.stands = this.stood;
    this.aura.name = 'spirit aura';
    this.rig.bones.spine.add(this.aura);
    this.object.add(this.mesh, this.contact);
    // ../../systems/ClientCrowd knows who is in view, and how high the land has them on the street.
    for (const part of [this.mesh, this.contact, this.aura]) part.frustumCulled = false;
    if (this.where === 'street') this.showOwn();
    else this.stand(this.where);
  }

  /** Remote and reshaped drawings solve against an isolated skeleton. Only the skin joins
   * the scene. The skeleton's matrices are in body space when drawn. */
  private dress(): void {
    const { sculpt } = this.drawing!;
    if (!this.rig) {
      this.rig = createRig(sculpt?.frame.measure ?? measure(this.drawing!.body));
      if (this.drawing!.body === 'humanoid') this.float = new FloatMotion(this.rig.measure);
    }
    if (sculpt) {
      this.sculpted = new SculptFigure(sculpt, this.rig, this.where);
      this.sculpted.stands = this.stood;
      this.object.add(this.sculpted.object);
      return;
    }
    const skin = new THREE.SkinnedMesh(this.drawing!.geometry, materials[this.where].custom);
    skin.userData.coat = new THREE.Color();
    skin.userData.stands = this.stood;
    if (this.rig.root !== this.object) skin.bindMode = THREE.DetachedBindMode;
    skin.scale.copy(this.drawing!.scale);
    skin.bind(this.rig.skeleton, new THREE.Matrix4());
    skin.boundingSphere = SKIN_BOUNDS.clone();
    skin.boundingSphere.center.divide(skin.scale);
    skin.boundingSphere.radius /= Math.max(...skin.scale.toArray());
    skin.frustumCulled = false;
    this.object.add(skin);
    this.skin = skin;
  }

  /** Only swap the vertex buffers. The pose, material and conservative bounds stay the same. */
  useGeometry(geometry?: THREE.BufferGeometry, coat?: number): void {
    if (!this.skin) return;
    this.skin.geometry = geometry ?? this.drawing!.geometry;
    if (coat !== undefined) this.skin.userData.coat.setHex(coat);
  }

  private undress(): void {
    this.skin?.removeFromParent();
    this.skin?.dispose();
    this.skin = undefined;
    this.sculpted?.dispose();
    this.sculpted = undefined;
  }

  private releaseRig(): void {
    if (!this.rig) return;
    this.undress();
    if (this.mesh && this.contact && this.aura) {
      for (const part of [this.contact, this.aura, this.mesh]) {
        part.removeFromParent();
        part.dispose();
        if (part !== this.mesh || !this.defaultGhost) part.geometry.dispose();
      }
      this.mesh = this.contact = this.aura = undefined;
      this.defaultGhost = null;
    }
    this.rig.bones.hips.removeFromParent();
    this.rig.skeleton.dispose();
    this.rig = undefined;
    this.float = undefined;
    this.steps = undefined;
  }

  /** Whether it is drawn by its own meshes on the street even while the crowd draws ghosts there: one's own is. */
  get drawsItself(): boolean {
    return this.selfDrawn;
  }
  set drawsItself(drawn: boolean) {
    this.selfDrawn = drawn;
    this.showOwn();
  }
  private selfDrawn = false;

  /** Whether what they wear is drawn, and not what everybody is drawn as who wears nothing. */
  private get dressed(): boolean { return !!(this.skin ?? this.sculpted); }
  get ghost(): Ghost | null { return this.dressed ? null : this.defaultGhost; }
  get figure(): SculptFigure | undefined { return this.sculpted; }
  get design(): Design | undefined { return this.drawing; }
  /** Whether there are no legs to walk on. Of a ghost one sees the head, the hands and what trails behind, and a stride only shakes them. */
  private get legless(): boolean { return this.drawing ? this.drawing.legless : useGhost; }
  /** Whether they are drawn as a picture of themselves. A rider never is: from the side and from the front a mount is two different things. */
  get sprite(): boolean { return this.distant && !this.mount && !this.floats; }
  /** Whether they ride so far off that a simpler mesh will do. */
  get simpler(): boolean { return this.distant && !!this.mount; }
  /** How they sit, if they are drawn with others who ride. */
  get riding(): RidingPose | undefined { return this.mount && this.baked ? this.seated : undefined; }

  /** Reuse the local ghost rig for ordinary humanoid edits. Other layouts, other
   * measures and post-skin scaling need a detached rig. Distant drawings need none. */
  wear(design?: Design): void {
    if (this.drawing?.code === design?.code) return;
    this.steps?.reset();
    const detached = design && (design.body !== 'humanoid' || !!design.sculpt || !design.scale.equals(UNIT));
    if (this.remote || detached || this.rig?.root !== this.object) this.releaseRig();
    else this.undress();
    if (this.drawing) releaseDesign(this.drawing);
    this.drawing = design && retainDesign(design);
    this.distant = this.baked = this.aside = false;
    this.seated = undefined;
    this.rate = 0;
    if (!this.remote) {
      if (!this.rig && !detached) this.makeDefault();
      if (design) this.dress();
    }
    if (!design) this.defaultGhost?.reset();
    this.showOwn();
  }

  /** Puts the person on `mount`, or on their feet. If it is `settled` they are there at once, and are not seen to step up or down. */
  ride(mount?: Mount, settled = false): void {
    if (this.mount === mount) return;
    if (this.rig) (this.from = new Pose()).read(this.rig);
    if (this.mount && mount) this.up = 0;
    if (settled) {
      this.from = undefined;
      this.up = mount ? 1 : 0;
      // It is worked out in the next frame, however far away they are.
      this.rate = 0;
    }
    this.mount?.dispose();
    this.mount = mount;
    this.float?.reset();
    this.steps?.reset();
    this.distant = this.baked = this.aside = false;
    this.seated = undefined;
    this.coasted = 0;
  }

  /** Beyond `reach` metres they are far off, until they are within `back` again, so that the drawing stays put around the switch. */
  detail(distance: number, reach = 22, back = 18): void {
    this.distance = distance;
    this.distant = !!this.drawing && distance > (this.distant ? back : reach);
    if (this.skin) this.skin.visible = !this.sprite;
    if (this.sculpted) this.sculpted.object.visible = !this.sprite;
  }

  /** Keep a little overlap at the boundary to avoid rebuilding a rig every frame. Within `near` metres each has their own.
   * The batches bend each corner by one joint of the ordinary body, so a sculpted avatar is never in them, riding or not. */
  batch(distance: number, live: boolean, near = 5): void {
    this.baked = !this.sprite && !live && !this.drawing?.sculpt && distance > (this.baked ? 0.9 * near : near);
    if (this.remote && (this.baked || this.sprite)) this.releaseRig();
  }

  /** The root turns only around Y, so the centre directly above the feet stays on that axis. */
  boundsAt(position: THREE.Vector3, out: THREE.Sphere): THREE.Sphere {
    return out.copy(SKIN_BOUNDS).translate(position);
  }

  /** A sprite or an offscreen drawing only needs its position. Keep elapsed time for
   * gestures and short interruptions, without integrating a long absence on return. */
  carry(position: THREE.Vector3, delta: number): void {
    this.bring(position);
    this.skipped += delta;
    if (this.skipped > 0.25) {
      if (this.remote && this.drawing) this.releaseRig();
      this.time += this.skipped;
      this.skipped = 0;
      this.started = false;
      this.velocity.setScalar(0);
      this.float?.reset();
      if (this.layer && this.time > this.layer.until + 0.2) this.layer = null;
    }
  }

  /** Takes the avatar, as it was last worked out, to where its person is. */
  private bring(position: THREE.Vector3): void {
    this.object.position.copy(position).addScaledVector(this.saddle, this.up);
    this.mount?.object.position.copy(position);
    this.stands = land.ride(position.x, position.z, position.y) + this.wheeled;
  }

  /** Whether its own meshes draw it: not a ghost on the street that the crowd draws (`crowded`). */
  private showOwn(): void {
    if (!this.mesh || !this.aura || !this.contact) return;
    const own = !(this.ghost && Avatar.crowded && !this.selfDrawn && this.where === 'street');
    this.mesh.visible = this.aura.visible = this.contact.visible = own && !this.dressed;
  }

  /**
   * Has the avatar drawn as the street draws people, which it is from the start, or as they are drawn
   * `inside` a block (see ./AvatarInside). What the renderer made for it is given up: the two are drawn in
   * different scenes, and it would keep that for the one the avatar left.
   */
  stand(where: 'street' | 'inside'): void {
    this.where = where;
    this.showOwn();
    if (this.skin) {
      this.skin.dispose();
      this.skin.material = materials[where].custom;
    }
    this.sculpted?.stand(where);
    if (!this.mesh || !this.aura || !this.contact) return;
    for (const part of [this.mesh, this.contact, this.aura]) part.dispose();
    if (this.defaultGhost) this.defaultGhost.stand(where);
    else this.mesh.material = materials[where].body;
    this.contact.material = materials[where].contact;
    this.aura.material = materials[where].aura;
  }

  /** Hangs the avatar under `parent`, and has it drawn as that asks (`stand`). */
  hang(parent: THREE.Object3D, where: 'street' | 'inside'): void {
    if (this.object.parent === parent) return;
    this.stand(where);
    parent.add(this.object);
  }

  /**
   * Plays an animation over whatever the body is doing, for `seconds` (or until the next call).
   * It moves only the joints it sets. `null` stops the one playing.
   */
  play(animation: Animation | null, seconds = Infinity): void {
    if (!animation) {
      if (this.layer) this.layer.until = Math.min(this.layer.until, this.time);
      return;
    }
    this.layer = { animation, since: this.time, weight: 0, until: this.time + seconds };
  }

  /**
   * Moves the avatar for this frame, `delta` seconds after the last. `glides` is whether this one goes along
   * without walking even if they have legs. What the avatar hangs under must stand at the world's origin meanwhile.
   */
  drive(input: Drive, delta: number, glides: boolean): void {
    // Between two times the body is worked out, it is only carried to where its person is: the particles move
    // on their own, by their clock.
    if (this.started && this.skipped + delta < this.rate) {
      this.skipped += delta;
      if (this.mount) this.coast(this.mount, input, delta);
      this.bring(input.position);
      if (this.ghost) this.ghost.data.clock = this.time + this.skipped + this.seed % 100;
      return;
    }
    const { locomotion, mount } = this;
    const turned = mount ? delta : delta + this.skipped;
    delta += this.skipped;
    this.skipped = 0;
    const gliding = !mount && (glides || this.floats || this.legless);
    const headYaw = euler.setFromQuaternion(input.head.rotation, 'YXZ').y;
    const floor = input.floor ?? 0, aloft = Math.max(0, input.position.y - floor);
    // On a mount they are on their feet or in the saddle, however high it goes.
    const above = mount ? 0 : aloft;
    const body = this.drawing?.body ?? 'humanoid';
    if (!this.started) {
      this.phase = body === 'humanoid' ? this.firstStep : 0;
      this.steps?.reset();
      this.started = true;
      this.object.visible = true;
      this.yaw = headYaw;
      this.last.copy(input.position);
      this.lastHead.copy(input.head.position);
      if (input.velocity) {
        // They were on their way before they came into the picture.
        this.velocity.copy(input.velocity);
        for (const at of [this.last, this.lastHead]) at.addScaledVector(input.velocity, -delta);
      }
      locomotion.advance(Infinity, gliding, above);
      // Riders who come together are not all worked out in the same frames from then on.
      if (mount) this.skipped = this.rate * (this.seed % 1);
    }
    this.time += delta;
    let lies = delta;

    const turn = this.follow(headYaw, turned) + this.coasted;
    this.coasted = 0;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    forwards.set(-sin, 0, -cos);
    rightwards.set(cos, 0, -sin);

    // Derive drag from the rendered path, including for interpolated peers: the
    // head's over the ground while the body hangs from it, else the feet's. Up and
    // down it is always the feet's, so a crouch is no fall.
    step.subVectors(input.position, this.last);
    headStep.subVectors(input.head.position, this.lastHead).setY(step.y);
    step.lerp(headStep, locomotion.floating);
    // Repositioning a visitor should not send the limbs through a sprint.
    if (step.lengthSq() > Math.max(2, 30 * delta) ** 2) {
      this.velocity.setScalar(0);
      this.steps?.reset();
      this.ghost?.reset();
      this.float?.reset();
      locomotion.advance(Infinity, gliding, above);
      lies = Infinity;
    } else if (delta > 0) this.velocity.lerp(step.divideScalar(delta), 1 - Math.exp(-16 * delta));
    const rise = (input.position.y - this.last.y) / Math.max(delta, 0.001);
    this.last.copy(input.position);
    this.lastHead.copy(input.head.position);
    const wasJumping = locomotion.jump;
    locomotion.advance(delta, gliding, above, rise);
    if (!wasJumping && locomotion.jump) this.lead = Math.cos(this.phase * 2 * Math.PI) >= 0 ? 1 : -1;
    const { airborne } = locomotion;
    const floating = mount ? 0 : locomotion.floating;
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const forward = this.velocity.dot(forwards);
    const strafe = this.velocity.dot(rightwards);
    const height = input.head.position.y - input.position.y;
    const turning = turn / Math.max(delta, 0.001);
    // What has two legs hangs from its head as it floats. What has four is where its seat would be, as if it flew.
    const perched = !mount && this.floats && body !== 'humanoid', sits = Number(!!mount || perched);
    this.up = THREE.MathUtils.damp(this.up, sits, 11, delta);
    if (Math.abs(sits - this.up) < 0.002) this.up = sits;
    const flying = perched ? this.up : airborne;
    upright.setFromAxisAngle(UP, this.yaw);
    const stands = land.ride(input.position.x, input.position.z, input.position.y);
    this.wheeled = 0;
    if (mount) {
      step.subVectors(input.head.position, input.position);
      mount.rear = rearOf(mount.design, step.x * Math.sin(headYaw) + step.z * Math.cos(headYaw));
      mount.advance(delta, forward, strafe, turning, this.velocity);
      this.wheeled = (mount.lie(input.position, this.yaw, this.up < 0.05 ? Infinity : lies) - stands) * this.up;
      mount.place(input.position, this.yaw, this.up);
      mount.seat(this.saddle, this.tilt);
      // The ghost's particles are drawn smaller, towards its head: it sits as low as they do. A low seat has walls and a back,
      // which would hide it, so in one of those its head is as high as anybody's.
      if (this.ghost) this.saddle.y -= (1 - GHOST_SCALE) * mount.eye * smoothstep(mount.design.seat.y, 0.5, 0.8);
    } else this.tilt.copy(upright);
    if (perched) this.saddle.set(0, seatUnder(height), 0);
    this.stands = stands + this.wheeled;
    this.object.position.copy(input.position).addScaledVector(this.saddle, this.up);
    this.object.quaternion.slerpQuaternions(upright, this.tilt, this.up);
    // The skin is scaled after posing. Measure a step in the same unscaled
    // space as the rig, but keep actual speeds for flight and gesture layers.
    const scale = this.drawing?.scale ?? UNIT;
    const scaled = body === 'humanoid' && floating < 1 && (scale.x !== 1 || scale.z !== 1);
    const along = scaled ? forward / scale.z : forward;
    const across = scaled ? strafe / scale.x : strafe;
    const pace = scaled ? Math.hypot(along, across) : speed;
    if (body !== 'humanoid') {
      this.phase += ((forward < -0.35 * speed ? -1 : 1) * speed * delta) / THREE.MathUtils.lerp(1.5, 3.3, smoothstep(speed, 2.6, 4.6));
    } else if (floating < 1) {
      if (pace < 0.01 && Math.abs(turning) < 0.01 && !this.steps?.weight && Math.abs(this.steps?.turn ?? 0) < 0.1) {
        this.phase = this.firstStep;
      } else this.phase += cadence(pace, along, across, turning) * delta;
    }
    if (this.baked && !mount) {
      this.lift = body === 'humanoid' ? height - EYE_HEIGHT : 0;
      this.steps?.reset();
      sampleRows(this.rows, this.time + this.seed, this.phase, floating >= 0.5 ? speed : pace,
        floating >= 0.5, flying >= 0.5, body, along, across);
      return;
    }
    let kept: RidingPose | undefined, since = delta;
    if (this.baked && mount) {
      this.lift = 0;
      if (!this.inView) return;
      const moves = this.up < 1 || !!this.layer || !!input.left || !!input.right || body !== 'humanoid';
      const { x, y } = euler.setFromQuaternion(input.head.rotation, 'YXZ');
      kept = this.seated ??= new RidingPose();
      since = kept.due(mount, Math.sin(y - this.yaw), x, this.distance, moves, delta);
      if (!since) return;
      this.rig = sharedRig(body);
    } else if (!this.rig) {
      if (this.drawing) this.dress();
      else this.makeDefault();
    }
    const rig = this.rig!;
    const { bones, measure } = rig;
    if (rig.root !== this.object) {
      rig.root.position.copy(this.object.position);
      rig.root.quaternion.copy(this.object.quaternion);
    }
    const motion: Motion = { time: this.time, phase: this.phase, speed, forward, strafe, seed: this.seed };
    if (body !== 'humanoid') {
      const cycle = (this.time + this.seed) / CYCLE;
      quadrupedPose(whole, 'rest', cycle);
      if (speed > 0.1) whole.blend(quadrupedPose(moving, 'move', this.phase), smoothstep(speed, 0.1, 1));
      if (flying > 0) whole.blend(quadrupedPose(moving, 'air', cycle), flying);
      // Duck the head instead of solving human knees on four paws.
      const duck = smoothstep(EYE_HEIGHT - height, 0.05, 0.7);
      whole.add('neck', -0.45 * duck);
    } else if (mount) {
      animations.idle(whole.reset(), motion);
      whole.layer(mount.pose(seated.reset()), 1);
    } else {
      const ground = scaled ? { ...motion, speed: pace, forward: along, strafe: across } : motion;
      this.humanoidPose(motion, ground, input, floating, airborne, above, height, delta, turning);
    }
    if (this.from) {
      const left = sits ? 1 - this.up : this.up;
      if (left > 0) whole.blend(this.from, left);
      else this.from = undefined;
    }
    if (this.layer) {
      const layer = this.layer;
      const ending = this.time >= layer.until;
      layer.weight = THREE.MathUtils.clamp(layer.weight + (ending ? -1 : 1) * since * 5, 0, 1);
      if (ending && layer.weight === 0) this.layer = null;
      else {
        if (body === 'humanoid') layer.animation(moving.reset(), { ...motion, time: this.time - layer.since });
        else moving.reset().set('head', 0.22 * Math.sin((this.time - layer.since) * 8));
        whole.layer(moving, layer.weight);
      }
    }

    whole.apply(rig);

    if (body === 'humanoid') {
      // Let a posed pelvis leave the camera height even on streets where the body usually hangs from the eye.
      this.aimHead(input, this.layer && moving.has('hips') ? floating * (1 - this.layer.weight) : floating);
      // The eye drives the view even when a gesture turns the visible head away from it.
      if (this.layer) for (const joint of ['neck', 'head'] as const) {
        if (moving.has(joint)) bones[joint].quaternion.slerp(quaternion.fromArray(moving.rotations, JOINT[joint] * 4), this.layer.weight);
      }
    } else {
      relative.copy(this.object.quaternion).invert().multiply(input.head.rotation);
      bones.head.quaternion.multiply(quaternion.slerpQuaternions(IDENTITY, relative, 0.65));
    }
    if (this.aura && this.contact && !this.dressed) {
      // The neck counter-rotates during a bank. Aim the bright end of the
      // veil at the posed head instead of extrapolating the spine's tilt.
      step.set(0, measure.eye - measure.joints[JOINT.head].y, 0);
      bones.spine.worldToLocal(bones.head.localToWorld(step));
      this.aura.scale.y = step.length() / AURA_HEAD;
      this.aura.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, step.normalize());
      // The shadow stays on what is under them, however they sit.
      this.contact.position.copy(bones.hips.position).applyQuaternion(this.object.quaternion).add(this.object.position).setY(floor + 0.009).sub(this.object.position)
        .applyQuaternion(this.contact.quaternion.copy(this.object.quaternion).invert());
      this.contact.userData.strength = (1 - Math.min(1, aloft / SHADOW_HEIGHT)) ** 2;
    }

    // A tracked hand is reached for, with the elbow kept low, behind and out to the side.
    if (mount && body === 'humanoid') this.holdOn(mount, input);
    for (const side of SIDES) {
      const tracked = side > 0 ? input.right : input.left;
      if (!tracked) continue;
      if (body === 'quadruped') {
        // A raised tracked hand is a greeting. Keep the supporting legs planted.
        if (tracked.position.y > input.head.position.y) bones.head.rotateZ(0.18 * side);
        continue;
      }
      pole.set(0, -0.8, 0).addScaledVector(rightwards, 0.4 * side).addScaledVector(forwards, -0.5);
      // The rig solves before the drawing is scaled. Undo that scale about
      // the feet in body space so a reachable wrist still lands on target.
      step.copy(tracked.position);
      this.unscale(step, input.position);
      reach(bones[upperArm(side)], bones[lowerArm(side)], ARM[side], step, pole, measure.arm.upper, measure.arm.lower);
      setWorldQuaternion(bones[hand(side)], quaternion.copy(tracked.rotation).multiply(GRIP[side]));
    }
    this.sculpted?.follow();
    if (rig.root !== this.object) {
      rig.root.position.setScalar(0);
      rig.root.quaternion.identity();
      rig.root.updateMatrixWorld(true);
    }
    if (kept) {
      kept.keep(rig);
      this.rig = undefined;
    }
    this.ghost?.update(rig, this.time + this.seed % 100, delta, this.velocity);
  }

  /** Has the body turn to face where the head looks, a little behind it, and says by how much. */
  private follow(headYaw: number, delta: number): number {
    const behind = Math.atan2(Math.sin(headYaw - this.yaw), Math.cos(headYaw - this.yaw));
    const turn = behind * (1 - Math.exp(-10 * delta));
    this.yaw += turn;
    return turn;
  }

  /** Between two times that a mount is worked out it and its rider stay as they are, but for where they are and which way they face. */
  private coast(mount: Mount, input: Drive, delta: number): void {
    const turn = this.follow(euler.setFromQuaternion(input.head.rotation, 'YXZ').y, delta);
    this.coasted += turn;
    quaternion.setFromAxisAngle(UP, turn);
    this.saddle.applyQuaternion(quaternion);
    this.tilt.premultiply(quaternion);
    this.object.quaternion.premultiply(quaternion);
    mount.place(input.position, this.yaw, this.up);
  }

  /** Undoes the scale of a drawing about the feet, so that a wrist or an ankle at `point` is drawn there. */
  private unscale(point: THREE.Vector3, feet: THREE.Vector3): void {
    const scale = this.drawing?.scale;
    if (!scale || scale.equals(UNIT)) return;
    point.sub(feet).applyQuaternion(quaternion.copy(this.object.quaternion).invert())
      .divide(scale).applyQuaternion(this.object.quaternion).add(feet);
  }

  /** Has the hands and the feet of a rider go to the grips and the pegs of their mount. A hand that is tracked is its own. */
  private holdOn(mount: Mount, input: Drive): void {
    const { bones, measure } = this.rig!;
    bones.head.getWorldPosition(headStep);
    // The particles of a ghost are drawn smaller, towards its head, and the skin about its own origin, the seat's.
    const drawn = (point: THREE.Vector3) => {
      if (this.ghost) point.sub(headStep).divideScalar(GHOST_SCALE).add(headStep);
      else this.unscale(point, this.object.position);
    };
    const hold = (joints: [JointName, JointName, JointName], along: THREE.Vector3, upper: number, lower: number, turn: THREE.Quaternion) => {
      const were = joints.map((joint, i) => limb[i].copy(bones[joint].quaternion));
      drawn(step);
      reach(bones[joints[0]], bones[joints[1]], along, step, pole, upper, lower);
      setWorldQuaternion(bones[joints[2]], turn);
      // They let go of it, or take hold, as they get off and on.
      if (this.up < 1) joints.forEach((joint, i) => bones[joint].quaternion.slerp(were[i], 1 - this.up));
    };
    for (const side of SIDES) {
      if (!(side > 0 ? input.right : input.left) && mount.grip(side, step, grasp)) {
        pole.set(0.75 * side, -0.6, 0.2).applyQuaternion(mount.object.quaternion);
        hold([upperArm(side), lowerArm(side), hand(side)], ARM[side], measure.arm.upper, measure.arm.lower, grasp.multiply(GRIP[side]));
      }
      if (mount.peg(side, step)) {
        mount.knee(side, pole).applyQuaternion(this.object.quaternion);
        hold([upperLeg(side), lowerLeg(side), foot(side)], LEG, measure.leg.upper, measure.leg.lower, grasp.copy(this.object.quaternion).slerp(mount.object.quaternion, mount.still));
      }
    }
  }

  private humanoidPose(motion: Motion, ground: Motion, input: Drive, floating: number, airborne: number, above: number,
    height: number, delta: number, turning: number): void {
    const rig = this.rig!;
    const { measure } = rig;
    if (floating < 1) {
      const steps = this.steps ??= new Footwork();
      const landing = above < 0.03 ? airborne * smoothstep(-this.velocity.y, 1.4, 6) : 0;
      steps.advance(ground, turning, delta, landing);
      groundPose(whole.reset(), ground, steps.run, steps, input.position, this.yaw, this.drawing?.scale, height);
      // Lean over the planted feet if the tracked eye moves off-axis.
      step.subVectors(input.head.position, input.position);
      const lean = (offset: number) => THREE.MathUtils.clamp(offset / 0.6, -0.5, 0.5);
      whole.add('spine', -lean(step.dot(forwards)), 0, -lean(step.dot(rightwards)));
    } else this.steps?.reset();
    if (floating > 0) {
      const hanging = floating < 1 ? moving : whole;
      this.float!.pose(hanging.reset(), motion, this.velocity, forwards, rightwards, height + above + measure.eye - EYE_HEIGHT, delta, airborne);
      if (this.locomotion.jump) {
        jumpPose(jumping.reset(), motion, this.lead, this.velocity.y, above);
        hanging.blend(jumping, this.locomotion.jump);
      }
      // The person's own eyes are as high as everybody's, whatever the eyes are of whom they wear.
      hanging.moveHips(0, height - EYE_HEIGHT, 0);
      if (floating < 1) whole.blend(moving, floating);
    } else this.float!.reset();
  }

  private aimHead(input: Drive, floating: number): void {
    const { bones, measure } = this.rig!;
    // The head looks where the person looks; the neck takes some of the turn.
    bones.chest.getWorldQuaternion(quaternion);
    relative.copy(quaternion).invert().multiply(input.head.rotation);
    // On an untracked walk let a little of the impact reach the head after
    // the shoulders absorb it. This only moves the drawing, never the view.
    if (this.steps?.weight && !input.left && !input.right) {
      const stride = this.phase * Math.PI * 2;
      const weight = this.steps.weight * (1 - floating);
      const nod = (0.013 + 0.014 * this.steps.run) * Math.sin(2 * stride - 1.38);
      relative.multiply(quaternion.setFromEuler(euler.set(
        (nod - 0.02 * this.steps.run) * weight, 0, -0.016 * weight * Math.sin(stride - 0.83),
      )));
    }
    bones.neck.quaternion.slerpQuaternions(IDENTITY, relative, 0.4);
    bones.head.quaternion.copy(bones.neck.quaternion).invert().multiply(relative);

    // Solve from the head down. Moving the hips by the remaining error
    // anchors the neck even when the spine pitches far behind the eye.
    if (floating > 0) {
      bones.head.getWorldPosition(step);
      step.subVectors(input.head.position, step);
      step.y -= EYE_HEIGHT - measure.joints[JOINT.head].y;
      step.multiplyScalar(floating);
      bones.hips.position.x += step.dot(rightwards);
      bones.hips.position.y += step.y;
      bones.hips.position.z -= step.dot(forwards);
    }
  }

  dispose(): void {
    Avatar.all.delete(this);
    this.mount?.dispose();
    this.releaseRig();
    if (this.drawing) releaseDesign(this.drawing);
    this.drawing = undefined;
  }
}

/**
 * An avatar that is nobody's, to have the renderer build what people are drawn with before anybody comes:
 * for `ClientStage.keep` (see ../../systems/ClientStage), never shown and never disposed of, and for the interior of
 * each block (see ../../systems/ClientInteriors).
 */
export function spareAvatar(where: 'street' | 'inside'): Avatar {
  const spare = new Avatar('', 0);
  spare.stand(where);
  return spare;
}
