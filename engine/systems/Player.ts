// The person at this page: what they ask for (./Controls) done with their body (../player/PlayerBody), the
// camera that sees them, their own avatar, and what everyone else is told of them.
//
// The rig is where the body stands, and the eye that rides on it is the person's head. These two are the
// truth: the pose that is sent, the visits and the blocks' insides go by them. The camera is another thing,
// so whatever it does moves nobody.
//
// THE CAMERA turns about a point near the head, over the right shoulder, and stands some metres behind it, or
// in the eye, in the first person. The person alone chooses which. What is in the way makes it come closer,
// at once, and never does more than that, and it goes back out gently. It is the lowest claim on the view:
// while a block's program holds the person (./Interiors), the picture is the program's and the body is
// moved by it.
//
// A BLOCK changes none of this but the speed, and whether one may fly, which its program may forbid. Its sides
// are in the camera's way from within as from without, so the camera is always on the person's side of them.
// Where the person goes through, it has come in to them by the time they are there and goes out again behind
// them, so the picture is never cut: neither from one side to the other nor from the street's to the inside's.

import * as THREE from 'three';
import { Avatar, useGhost } from '../avatar/avatar';
import type { Drive } from '../avatar/avatar';
import { createGreeting } from '../avatar/greeting';
import { EYE_HEIGHT } from '../avatar/skeleton';
import { System } from '../core/System';
import type { WorldOptions } from '../core/World';
import { ControlPriorities } from '../lib/control-priorities';
import type { Start } from '../lib/start';
import { identityTint } from '../lib/tint';
import { INSIDE, PlayerBody, STREET } from '../player/PlayerBody';
import type { ControlBinding } from './Controls';
import { Layers } from './Physics';

const MAX_PITCH = 1.5;
/** How much higher than on their feet somebody's head is on the street, and how much lower when they crouch. Only the humanoid hovers. */
const HOVER_HEIGHT = useGhost ? 0 : 0.26;
const CROUCH_DEPTH = 0.48;

/** How far behind the person the camera stands at first, and at most. Nearer than 1 m it is the first person. */
const CAMERA_DISTANCE = 6;
const MAX_DISTANCE = 18;
/** The point it turns about: this part of the way up to the eye, 1.44 m for somebody who stands, and so far to the right. */
const CAMERA_HEIGHT = 0.9;
const CAMERA_SHOULDER = 0.75;
/** How far from whatever is in its way the camera stops. */
const CAMERA_ROOM = 0.2;
/** How high above what is under it the camera stays, also where it came at that at a low angle: nearer, the lower edge of the picture would be from under the ground. */
const CAMERA_LIFT = 0.06;
const DOWN = new THREE.Vector3(0, -1, 0);
/** Per second: how quickly it goes out again, and how quickly it turns after the look. */
const CAMERA_OUT = 8;
const CAMERA_TURN = 20;
/** How long before the person goes through an open wall the camera begins to come in, in seconds. */
const DOOR_SECONDS = 0.4;

/**
 * The person at this page as a system. Every tick's `update` steps the body, its `postUpdate` has the camera
 * follow, when whoever moves the rig has moved it, its `lateUpdate`, when the world's matrices are up to date,
 * reads the person's pose and gives it to the network, and its `postLateUpdate` draws their own avatar by it.
 */
export class Player extends System {
  /** The person's body, whose place is the rig's: what moves it moves the rig. `init` makes it. */
  body!: PlayerBody;

  /** How far behind them the person wants the camera, in metres: less than 1 is the first person. */
  distance = CAMERA_DISTANCE;

  /**
   * Where the person stands and where their head and hands are, in the world, as of this tick's
   * `lateUpdate`: what an avatar of them is driven with. `position` is the rig's own position from
   * `init` on, so it is where the rig is at any moment. The left hand is never tracked, and the right
   * one only while the person waves.
   */
  readonly drive: Drive = {
    position: new THREE.Vector3(),
    head: { position: new THREE.Vector3(), rotation: new THREE.Quaternion() },
    left: null,
    right: null,
  };

  /** The claim on the keys and on the view, whose camera this moves. */
  #control!: ControlBinding;

  /** The person's own avatar, once `identify` has made it. What it hangs under is ./Avatars' to say (`gather`). */
  avatar: Avatar | undefined;

  /** Whether the picture is that of the third person in this tick. */
  #third = false;

  /** How far the camera is over the shoulder and how far behind, with what is in its way. */
  #shoulder = 0;
  #away = 0;

  /**
   * The local pose, in the layout crates/client-web describes: where the rig stands, how it moves,
   * the head in the world and, while waving, the right wrist.
   */
  readonly #pose = new Float32Array(29);

  /** Where the right wrist is at a time in seconds while the person waves, and null while they do not. */
  #greeting!: ReturnType<typeof createGreeting>;

  readonly #button = document.getElementById('view');

  // Scratch of `#updateCamera` and of what it calls.
  readonly #pivot = new THREE.Vector3();
  readonly #angles = new THREE.Euler(0, 0, 0, 'YXZ');
  readonly #turn = new THREE.Quaternion();
  readonly #direction = new THREE.Vector3();

  /** Puts the person where they start, with their eye at its height and the camera behind them, and has the buttons and the keys do what they say. */
  init({ start }: WorldOptions): void {
    const { controls, graphics, physics } = this.world;
    const { rig, camera: eye } = graphics;
    eye.position.set(0, EYE_HEIGHT, 0);
    this.body = new PlayerBody(physics, rig.position);
    this.drive.position = rig.position;
    if (start) {
      rig.position.set(start.x, 0, start.z);
      this.body.yaw = rig.rotation.y = start.yaw;
    }
    this.#control = controls.bind({ priority: ControlPriorities.PLAYER });
    this.#control.camera.write = true;
    this.#updateCamera(Infinity);
    this.#button?.addEventListener('click', () => (controls.viewPressed = true));
    this.#greeting = createGreeting(controls);
  }

  /** Has the person's own avatar made once the network says who they are. */
  start(): void {
    this.world.network.on('ready', (identity) => this.identify(identity));
  }

  /**
   * Makes the person's own avatar, in the colour of `identity` (in hex), and puts it in the scene as
   * `local player`. Call it once.
   */
  identify(identity: string): void {
    const avatar = new Avatar(identityTint(identity), parseInt(identity.slice(0, 6), 16) / 1000);
    avatar.object.name = 'local player';
    this.world.graphics.scene.add(avatar.object);
    this.avatar = avatar;
  }

  /**
   * The point in the person that the camera turns about, in the world. It is also what goes through the side
   * of a block: ./Interiors draws by it. What is returned is written over at the next call.
   */
  get pivot(): THREE.Vector3 {
    const { rig, camera } = this.world.graphics;
    const pivot = this.#pivot.copy(rig.position);
    pivot.y += camera.position.y * CAMERA_HEIGHT;
    return pivot;
  }

  /** Turns the person to look this way: `yaw` in radians to the left of -Z, `pitch` in radians up. */
  face(yaw: number, pitch: number): void {
    this.body.yaw = yaw;
    this.body.pitch = THREE.MathUtils.clamp(pitch, -MAX_PITCH, MAX_PITCH);
  }

  /** Turns the look, and moves the body by what the person asks for, unless somebody else holds them and moves it. */
  update(delta: number): void {
    const { blocks, controls, graphics, interiors } = this.world;
    const { rig, camera: eye } = graphics;
    const { body } = this;
    const { input } = controls;
    const street = !blocks.at(body.position);
    const free = this.#control.active;
    this.face(body.yaw - controls.lookX, body.pitch - controls.lookY);
    if (free) {
      if (controls.viewPressed) this.distance = this.distance < 1 ? CAMERA_DISTANCE : 0;
      this.distance = THREE.MathUtils.clamp(this.distance + controls.zoom, 0, MAX_DISTANCE);
      this.#showView();
      if (!interiors.flies) body.toggleFlying(false);
      else if (controls.flightPressed) body.toggleFlying();
      body.step(delta, input, street ? STREET : INSIDE);
      rig.rotation.y = body.yaw;
    }
    controls.lookX = controls.lookY = controls.zoom = 0;
    controls.viewPressed = controls.flightPressed = false;
    // The eye is part of the pose that is sent. Lowering it also bends the knees of the avatar that others
    // draw, with no extra message.
    const crouching = free && input.crouch && !body.flying;
    eye.position.y = THREE.MathUtils.damp(eye.position.y, EYE_HEIGHT + (crouching ? -CROUCH_DEPTH : street ? HOVER_HEIGHT : 0), 12, delta);
    eye.rotation.set(body.pitch, 0, 0);
  }

  postUpdate(delta: number): void {
    this.#updateCamera(delta);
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
    this.body.velocity.toArray(pose, 3);
    camera.getWorldPosition(head.position).toArray(pose, 6);
    camera.getWorldQuaternion(head.rotation).toArray(pose, 9);
    const right = this.#greeting(this.world.time, rig, camera.position.y);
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
   * them: that one draws them. ./Avatars has what people hang under at the world's origin by now.
   */
  postLateUpdate(delta: number): void {
    if (!this.avatar) return;
    this.avatar.drive(this.drive, delta, !this.world.blocks.at(this.drive.position));
    this.avatar.object.visible = this.#third && this.#control.active;
  }

  /** Moves the camera of the claim to where the person is seen from in this tick. A `delta` of Infinity puts it there at once. */
  #updateCamera(delta: number): void {
    const { controls, graphics } = this.world;
    const { rig, camera: eye } = graphics;
    const { camera } = this.#control;
    const { lookBack } = controls;
    const distance = lookBack && this.distance < 1 ? CAMERA_DISTANCE : this.distance;
    const third = (this.#third = distance >= 1);
    const door = this.#door();
    camera.fov = eye.fov;
    this.#turn.setFromEuler(this.#angles.set(this.body.pitch, this.body.yaw + (third && lookBack ? Math.PI : 0), 0));
    // The first person is the person's own head, which nothing trails behind.
    camera.quaternion.slerp(this.#turn, third ? 1 - Math.exp(-CAMERA_TURN * delta) : 1);
    if (third) camera.position.copy(this.pivot);
    else camera.position.copy(rig.position).y += eye.position.y;
    // Before a door the way that is left gets shorter as the time does, so that both are over at once.
    const wanted = (was: number, far: number) => (!third ? 0 : door === undefined ? far : Math.min(far, (was * door) / (door + delta)));
    this.#shoulder = this.#extend(1, 0, this.#shoulder, wanted(this.#shoulder, CAMERA_SHOULDER), delta);
    this.#away = this.#extend(0, 1, this.#away, wanted(this.#away, distance), delta);
    camera.position.y += CAMERA_LIFT - (this.world.physics.raycast(camera.position, DOWN, CAMERA_LIFT) ?? CAMERA_LIFT);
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
    if (side === undefined || (physics.raycast(pivot, way, far, Layers.environment) ?? Infinity) <= side) return undefined;
    // Whoever has only just begun to walk is there later than their speed or their wish alone would say.
    let [soon, late] = [0, DOOR_SECONDS];
    for (let half = 0; half < 8; half += 1) {
      const middle = (soon + late) / 2;
      if (body.ahead(middle).length() < side) soon = middle;
      else late = middle;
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
    button.title = third ? 'Switch to first person (V)' : 'Switch to third person (V)';
  }
}

declare module '../core/World' {
  interface Systems {
    player: Player;
  }
  interface WorldOptions {
    /** Where the person starts and which way they look. Left out, they start at 0,0 and look along -Z. */
    start?: Start;
  }
}
