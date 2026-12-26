// The person at this page: what they ask for (../systems/ClientControls) done with their body (../extras/world/PlayerBody), the
// camera that sees them, their own avatar, and what everyone else is told of them.
//
// The body moves in the world's fixed steps, which come first in a tick, by what the person asks for in it
// (`ClientControls.preFixedUpdate`): a hot item of this entity steps it there. A jump that was asked for in a tick
// without a fixed step is kept for the next one, so that no tap is lost however fast the frames come.
//
// The rig is where the body stands, and the eye that rides on it is the person's head. These two are the
// truth: the pose that is sent, the visits and the blocks' insides go by them. The camera is another thing,
// so whatever it does moves nobody.
//
// THE CAMERA turns about a point near the head, over the right shoulder, and stands some metres behind it, or
// in the eye, in the first person. The person alone chooses which. What is in the way makes it come closer,
// at once, and never does more than that, and it goes back out gently. Where the land behind them is steep it looks
// down the slope with them, or it would see over their head. It is the lowest claim on the view:
// while a block's program holds the person (../systems/ClientInteriors), the picture is the program's and the body is
// moved by it.
//
// A BLOCK changes none of this but the speed, and whether one may fly, which its program may forbid. Its sides
// are in the camera's way from within as from without, so the camera is always on the person's side of them.
// Where the person goes through, it has come in to them by the time they are there and goes out again behind
// them, so the picture is never cut: neither from one side to the other nor from the street's to the inside's.

import * as THREE from 'three';
import { Avatar } from '../extras/avatar/Avatar';
import type { Drive, Tracked } from '../extras/avatar/Avatar';
import { EYE_HEIGHT } from '../extras/avatar/AvatarSkeleton';
import { rearedEye, riderEye } from '../extras/avatar/Mount';
import { FASTEST } from '../extras/world/Riding';
import { Entity } from './Entity';
import { Root } from '../nodes/Root';
import type { World } from '../World';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import type { Start } from '../extras/world/parseStart';
import { land } from '../extras/world/relief';
import { INSIDE, PlayerBody } from '../extras/world/PlayerBody';
import type { ControlBinding } from '../systems/ClientControls';
import { Layers } from '../systems/ClientPhysics';

const MAX_PITCH = 1.5;
/** How much lower somebody's head is when they crouch. */
const CROUCH_DEPTH = 0.48;

/** How far behind the person the camera stands at first, and at most. Nearer than 1 m it is the first person. */
const CAMERA_DISTANCE = 6;
const MAX_DISTANCE = 18;
/** The point it turns about: this part of the way up to the eye, 1.44 m for somebody who stands, and so far to the right. */
const CAMERA_HEIGHT = 0.9;
const CAMERA_SHOULDER = 0.75;
/** How far from whatever is in its way the camera stops. */
const CAMERA_ROOM = 0.2;
/** Nearer than this to a side of a block, what stops people is at that side: its sides are a few millimetres thick. */
const SIDE = 0.01;
/** How high above what is under it the camera stays, also where it came at that at a low angle: nearer, the lower edge of the picture would be from under the ground. */
const CAMERA_LIFT = 0.06;
const DOWN = new THREE.Vector3(0, -1, 0);
/** Per second: how quickly it goes out again, and how quickly it turns after the look. */
const CAMERA_OUT = 8;
const CAMERA_TURN = 20;
/** Looking down by this it sees over the land behind the person on any gentle slope, and on a steeper one it looks farther down, by so much at most, in radians, and gets there by this rate per second. */
const CAMERA_DOWN = 0.2;
const CAMERA_STOOP = 0.8;
const CAMERA_STOOPS = 3;
/** How much lower it is for each radian that the front of a mount is up, in metres. */
const REAR_LOW = 1.1;
/** At full speed on a mount the picture is this much wider, in degrees, and in a full turn it leans this far, in radians. */
const RUSH_FOV = 14;
const RUSH_LEAN = 0.05;
/** How long before the person goes through an open wall the camera begins to come in, in seconds. */
const DOOR_SECONDS = 0.4;

/**
 * The person at this page, whose `id` is `local`. They are there for as long as the page is. Every tick's `update` steps the body, its `postUpdate` has the camera
 * follow, when whoever moves the rig has moved it, its `lateUpdate`, when the world's matrices are up to date,
 * reads the person's pose and gives it to the network, and its `postLateUpdate` draws their own avatar by it.
 */
export class PlayerLocal extends Entity {
  /** The person's body, whose place is the rig's: what moves it moves the rig. */
  readonly body: PlayerBody;
  /** The tablet sets a real wrist pose while it holds the view. */
  grip?: Tracked;

  /** What steps the body in the world's fixed steps: by what the person asked for in the last `update`, at the speeds of where they were. */
  readonly #stepper = { fixedUpdate: (delta: number) => this.#step(delta) };
  /** Whether a jump was asked for that no fixed step has taken yet, and whether this tick had a fixed step. */
  #jumped = false;
  #stepped = false;

  /** How far behind them the person wants the camera, in metres: less than 1 is the first person. */
  distance = CAMERA_DISTANCE;

  /** How much higher than usual the camera stands, in metres, for somebody who is to see the ground before them (../systems/ClientPlacing). While it does, it is the third person's. */
  overlook = 0;

  /**
   * Where the person stands and where their head and hands are, in the world, as of this tick's
   * `lateUpdate`: what an avatar of them is driven with. `position` is the rig's own position,
   * so it is where the rig is at any moment. The left hand is never tracked, and the right
   * one follows the tablet grip.
   */
  readonly drive: Drive = {
    position: this.world.graphics.rig.position,
    head: { position: new THREE.Vector3(), rotation: new THREE.Quaternion() },
    left: null,
    right: null,
  };

  /** The claim on the keys and on the view, whose camera this moves. */
  readonly #control: ControlBinding;

  /** The person's own avatar, once `identify` has made it. What it hangs under is ../systems/ClientStage's to say (`gather`). */
  avatar: Avatar | undefined;

  /** What else stands with the person: its origin is where they stand. */
  readonly root: Root;

  /** Whether the person has asked their system for less motion. */
  readonly #calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  /** Whether the picture is that of the third person in this tick. */
  #third = false;

  /** How far the camera is over the shoulder and how far behind, with what is in its way. */
  #shoulder = 0;
  #away = 0;
  /** How much higher than usual it is now. */
  #raised = 0;
  /** How much farther down it looks than the person, for the slope behind them, in radians. */
  #stoop = 0;
  /** How high the eye is over the feet, before a mount rears. */
  #eyeHeight = EYE_HEIGHT;
  /** How much of the rush of a fast ride is in the picture: it opens wide, and leans a little into the turns. */
  #rush = 0;

  /**
   * The local pose, in the layout packages/network/client-web describes: where the rig stands, how it moves,
   * the head in the world and, while holding the tablet, the right wrist.
   */
  readonly #pose = new Float32Array(29);

  readonly #button = document.getElementById('view');

  // Scratch of `#updateCamera` and of what it calls.
  readonly #pivot = new THREE.Vector3();
  readonly #angles = new THREE.Euler(0, 0, 0, 'YXZ');
  readonly #turn = new THREE.Quaternion();
  readonly #direction = new THREE.Vector3();
  /** How fast the body goes, for the pose. */
  readonly #motion = new THREE.Vector3();

  /** Puts the person where they start, with their eye at its height and the camera behind them, and has the buttons and the keys do what they say. */
  constructor(world: World, start?: Start) {
    super(world, 'local');
    const { controls, graphics, physics } = world;
    const { rig, camera: eye } = graphics;
    eye.position.set(0, (this.#eyeHeight = EYE_HEIGHT), 0);
    this.root = new Root(world);
    if (start) rig.position.set(start.x, 0, start.z);
    this.body = new PlayerBody(physics, rig.position);
    if (start) this.body.yaw = rig.rotation.y = start.yaw;
    world.setHot(this.#stepper, true);
    this.#control = controls.bind({ priority: ControlPriorities.PLAYER });
    this.#control.camera.write = true;
    this.#updateCamera(Infinity);
    this.#button?.addEventListener('click', () => {
      this.distance = CAMERA_DISTANCE;
      this.#showView();
    });
    document.getElementById('first')?.addEventListener('click', () => {
      this.distance = 0;
      this.#showView();
    });
  }

  /**
   * Makes the person's own avatar, in the colour of `identity` (in hex), and puts it in the scene as
   * `local player`. It is called once, when the network says who they are.
   */
  identify(identity: string): void {
    const avatar = new Avatar(identity, parseInt(identity.slice(0, 6), 16) / 1000);
    avatar.object.name = 'local player';
    this.world.stage.add(avatar.object);
    this.avatar = avatar;
  }

  /**
   * The point in the person that the camera turns about, in the world. It is also what goes through the side
   * of a block: ../systems/ClientInteriors draws by it. What is returned is written over at the next call.
   */
  get pivot(): THREE.Vector3 {
    const pivot = this.#pivot.copy(this.world.graphics.rig.position);
    pivot.y += this.#eyeHeight * CAMERA_HEIGHT;
    return pivot;
  }

  /**
   * Puts the person on the ground at `x`, `z`, looking along `yaw`, as one goes to a friend. Not while a block's program
   * holds them, which has them where it has them: then it returns false.
   */
  goTo(x: number, z: number, yaw: number): boolean {
    if (this.world.interiors.steering) return false;
    this.world.mounts?.ride(false);
    this.body.toggleFlying(false);
    this.body.reset(new THREE.Vector3(x, 0, z));
    this.face(yaw, 0);
    this.world.graphics.rig.rotation.y = yaw;
    return true;
  }

  /** Turns the person to look this way: `yaw` in radians to the left of -Z, `pitch` in radians up. */
  face(yaw: number, pitch: number): void {
    this.body.yaw = yaw;
    this.body.pitch = THREE.MathUtils.clamp(pitch, -MAX_PITCH, MAX_PITCH);
  }

  /**
   * Turns the look, and says how the body is to move in the fixed steps of the next tick: by what the person asks for,
   * unless somebody else holds them and moves it.
   */
  update(delta: number): void {
    const { controls, entities, graphics, interiors, mounts } = this.world;
    const { rig, camera: eye } = graphics;
    const { body } = this;
    const { input } = controls;
    const inside = !!entities.blockAt(body.position);
    const mount = mounts?.riding ? mounts.design : undefined;
    const free = this.#control.active;
    const entering = this.#entering();
    if (!entering) this.face(body.yaw - controls.lookX, body.pitch - controls.lookY);
    const { riding } = body;
    riding?.press(free ? controls.given.keys : []);
    if (!entering && this.#moves() && input.lift > 0 && !this.#stepped) this.#jumped = true;
    this.#stepped = false;
    if (free && !entering) {
      if (controls.viewPressed) this.distance = this.distance < 1 ? CAMERA_DISTANCE : 0;
      this.distance = THREE.MathUtils.clamp(this.distance + controls.zoom, 0, MAX_DISTANCE);
      this.#showView();
      // On the street it takes a mount to fly. Whoever flies out of a block goes on on theirs.
      if (!inside) {
        if (controls.flightPressed) mounts?.toggle();
        else if (mounts && !mounts.riding && body.flying) mounts.ride(true);
      } else if (!interiors.flies) body.toggleFlying(false);
      else if (controls.flightPressed) body.toggleFlying();
      rig.rotation.y = riding ? riding.heading : body.yaw;
    }
    controls.lookX = controls.lookY = controls.zoom = 0;
    controls.viewPressed = controls.flightPressed = false;
    // The eye is part of the pose that is sent. Lowering it also bends the knees of the avatar that others
    // draw, with no extra message.
    const crouching = free && !entering && input.crouch && !body.flying && !mount;
    this.#eyeHeight = THREE.MathUtils.damp(this.#eyeHeight, EYE_HEIGHT + (mount ? riderEye(mount) : crouching ? -CROUCH_DEPTH : 0), 12, delta);
    // As the front comes up it goes back, and by that others see how far (`rearOf`).
    const [height, behind] = mount && riding ? rearedEye(mount, riding.rear, this.#eyeHeight) : [this.#eyeHeight, 0];
    eye.position.set(0, height, behind);
    eye.rotation.set(body.pitch, 0, 0);
  }

  postUpdate(delta: number): void {
    this.#updateCamera(delta);
  }

  /** Keep the controls locked until the inside has been revealed. */
  #entering(): boolean {
    const { interiors, entry } = this.world;
    return !!interiors.entering || (!!interiors.drawn && entry?.progress > 0);
  }

  /** Whether the person moves their body as they ask: while the camera is theirs, or while the tablet owns it, as gravity and contacts still apply then. */
  #moves(): boolean {
    return this.#control.active || (this.grip !== undefined && !this.world.interiors.steering);
  }

  /**
   * One fixed step of the body: where a program holds the person it goes where the program has put them, where
   * nobody steers it it stays, and otherwise it goes by what they asked for.
   */
  #step(delta: number): void {
    const { body } = this;
    if (this.world.interiors.steering) return body.hold();
    if (!this.#moves()) return body.rest();
    const { input } = this.world.controls;
    const jump = this.#jumped && !body.flying && input.lift <= 0;
    this.#jumped = false;
    this.#stepped = true;
    if (this.#entering()) {
      // Keep physics in charge of walls and floors throughout the transition.
      const step = this.world.interiors.entryStep;
      const cos = Math.cos(body.yaw), sin = Math.sin(body.yaw);
      const x = step ? step.x * cos - step.z * sin : 0;
      const z = step ? step.x * sin + step.z * cos : 0;
      // They go through it on their feet.
      body.riding = undefined;
      // Step straight through the side even if a flying visitor is looking up or down.
      body.step(delta, { x, z, lift: 0, boost: 0.5, crouch: false }, INSIDE, 0);
    } else body.step(delta, { ...input, lift: jump ? 1 : input.lift }, INSIDE);
  }

  /**
   * Reads the pose off the rig and the eye, whose matrices are those of this tick, and hands it to the
   * network. That is also what has the network carry out what its state machine has queued: what it
   * reports of peers, blocks and scenes is heard from inside this call, in every tick.
   */
  lateUpdate(): void {
    const { rig, camera } = this.world.graphics;
    const pose = this.#pose;
    const { head } = this.drive;
    rig.position.toArray(pose, 0);
    this.body.motion(this.#motion).toArray(pose, 3);
    camera.getWorldPosition(head.position).toArray(pose, 6);
    camera.getWorldQuaternion(head.rotation).toArray(pose, 9);
    const right = this.grip ?? null;
    this.drive.right = right;
    pose[21] = Number(right !== null);
    if (right) {
      right.position.toArray(pose, 22);
      right.rotation.toArray(pose, 25);
    }
    this.world.network.setPose(pose);
  }

  /**
   * Moves the person's own avatar, which is drawn in the third person alone, and not while a program holds
   * them: that one draws them. ../systems/ClientStage has what people hang under at the world's origin by now.
   */
  postLateUpdate(delta: number): void {
    this.root.position.copy(this.drive.position);
    if (!this.avatar) return;
    this.drive.floor = this.world.physics?.under(this.drive.position);
    this.avatar.drive(this.drive, delta, false);
    this.avatar.object.visible = this.#third && this.#control.active;
    // In the first person one still sees what one rides.
    if (this.avatar.mount) this.avatar.mount.object.visible = this.#control.active;
  }

  /** Moves the camera of the claim to where the person is seen from in this tick. A `delta` of Infinity puts it there at once. */
  #updateCamera(delta: number): void {
    const { graphics } = this.world;
    const { rig, camera: eye } = graphics;
    const { camera } = this.#control;
    const distance = this.overlook && this.distance < 1 ? CAMERA_DISTANCE : this.distance;
    const third = (this.#third = distance >= 1);
    const door = this.#door();
    const mount = this.body.riding && !this.#calm ? this.avatar?.mount : undefined;
    this.#rush = THREE.MathUtils.damp(this.#rush, mount ? THREE.MathUtils.smoothstep(mount.forward, 9, FASTEST) + 0.35 * mount.kick : 0, 5, delta);
    if (this.#rush < 1e-4) this.#rush = 0;
    camera.fov = eye.fov + RUSH_FOV * this.#rush;
    this.#stoop = third ? THREE.MathUtils.damp(this.#stoop, this.#steep(distance), CAMERA_STOOPS, delta) : 0;
    this.#turn.setFromEuler(this.#angles.set(Math.max(-MAX_PITCH, this.body.pitch - this.#stoop), this.body.yaw, mount && third ? mount.turn * RUSH_LEAN : 0));
    // The first person is the person's own head, which nothing trails behind.
    camera.quaternion.slerp(this.#turn, third ? 1 - Math.exp(-CAMERA_TURN * delta) : 1);
    // It goes down as the front of a mount comes up, which one would hardly see from right behind.
    this.#raised = third ? THREE.MathUtils.damp(this.#raised, this.overlook - (mount?.design.wheels.length ? REAR_LOW * Math.max(0, mount.rear) : 0), CAMERA_OUT, delta) : 0;
    if (third) camera.position.copy(this.pivot).y += this.#raised;
    else camera.position.copy(eye.position).applyQuaternion(rig.quaternion).add(rig.position);
    // Before a door the way that is left gets shorter as the time does, so that both are over at once.
    const wanted = (was: number, far: number) => (!third ? 0 : door === undefined ? far : Math.min(far, (was * door) / (door + delta)));
    this.#shoulder = this.#extend(1, 0, this.#shoulder, wanted(this.#shoulder, CAMERA_SHOULDER), delta);
    this.#away = this.#extend(0, 1, this.#away, wanted(this.#away, distance), delta);
    // A ray starting within a block's thin boundary hits at zero even just
    // under its roof. Only solid ground should lift the camera in that case.
    let below = this.world.physics.raycast(camera.position, DOWN, CAMERA_LIFT);
    if (below === 0) below = this.world.physics.raycast(camera.position, DOWN, CAMERA_LIFT, Layers.environment);
    if (below !== undefined) camera.position.y += CAMERA_LIFT - below;
  }

  /** How much farther down than usual the camera has to look so that it sees over the land behind the person from so many metres away. */
  #steep(distance: number): number {
    const { yaw } = this.body, { x, y, z } = this.pivot, feet = this.drive.position, [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    const clear = (down: number) => [1, 0.7, 0.4].every((part) => {
      const flat = Math.cos(down) * distance * part;
      return y + Math.sin(down) * distance * part >= land.clear(x + sin * flat, z + cos * flat, feet);
    });
    let more = 0;
    while (more < CAMERA_STOOP && !clear(CAMERA_DOWN + more)) more += 0.05;
    return more;
  }

  /** In how many seconds the person goes through the open side of a block, by what they ask for now, if that is within `DOOR_SECONDS`. */
  #door(): number | undefined {
    const { body } = this;
    const { physics } = this.world;
    const way = this.#direction.copy(body.ahead(DOOR_SECONDS));
    const far = way.length();
    if (far === 0) return undefined;
    way.divideScalar(far);
    const pivot = this.pivot;
    const side = physics.raycast(pivot, way, far, Layers.block);
    // A side that is solid is no way through: what stops people lies at the side, which is a thin box about it.
    if (side === undefined || (physics.raycast(pivot, way, far + SIDE, Layers.environment) ?? Infinity) <= side + SIDE) return undefined;
    // Whoever has only just begun to walk is there later than their speed or their wish alone would say. And whoever
    // falls goes in a bend: the straight line to where they are at that moment meets the side elsewhere, so from there
    // it is looked for again.
    let late = DOOR_SECONDS;
    for (let again = 0, there: number | undefined = side; again < 3 && there !== undefined; again += 1) {
      let soon = 0;
      late = DOOR_SECONDS;
      for (let half = 0; half < 8; half += 1) {
        const middle = (soon + late) / 2;
        if (body.ahead(middle).dot(way) < there) soon = middle;
        else late = middle;
      }
      if (body.grounded || body.flying) break;
      way.copy(body.ahead(late)).normalize();
      there = physics.raycast(pivot, way, far, Layers.block);
    }
    return late;
  }

  /**
   * Takes the camera as far as `wanted` metres to its right (`x`) or back (`z`), or to a little before what
   * is in the way, and gives how far that was. It goes out from `was` gently and comes in at once.
   */
  #extend(x: number, z: number, was: number, wanted: number, delta: number): number {
    const { position, quaternion } = this.#control.camera;
    const direction = this.#direction.set(x, 0, z).applyQuaternion(quaternion);
    const hit = this.world.physics.raycast(position, direction, wanted + CAMERA_ROOM);
    const allowed = hit === undefined ? wanted : Math.max(0, hit - CAMERA_ROOM);
    const far = Math.min(allowed, THREE.MathUtils.damp(was, allowed, CAMERA_OUT, delta));
    position.addScaledVector(direction, far);
    return far;
  }

  /** Has the view button say which view it is. */
  #showView(): void {
    const third = this.distance >= 1;
    const button = this.#button;
    if (!button || button.getAttribute('aria-pressed') === String(third)) return;
    button.setAttribute('aria-pressed', String(third));
    document.getElementById('first')?.setAttribute('aria-pressed', String(!third));
  }
}
