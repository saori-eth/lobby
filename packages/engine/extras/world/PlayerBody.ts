// The person's body: how it walks, jumps, falls and flies, as a capsule in the page's PhysX world
// (../../systems/ClientPhysics), which stops it at whatever is solid. Whoever steps it says what the person asks for
// and how fast they may go there, once in each of the world's fixed steps; the picture has it between its last two.
//
// THE LAW. A thrust against a drag of 10 a second is a velocity that goes towards the one asked for and
// covers all but a 1/e of the difference in a tenth of a second. That is so in the air too, where gravity is
// added, and in flight, where it goes for up and down as well. All of it is worked out in closed form for the
// length of a step, not added up in small ones: the body asks PhysX to go exactly that far in the step, and PhysX
// takes it as far as nothing is in the way. Before it asks, it sweeps itself along the way and ends a step that
// would go into something where it touches it, sliding the rest along it (`#clip`): PhysX alone would let a body
// that runs past a corner cut into it within a step. What a contact took away of the way is gone from the velocity.
// PhysX's own gravity, friction and bounce play no part: the capsule neither turns, nor slides, nor bounces.
//
// ON THE GROUND. The body stands when a ball in its foot finds something it can stand on (no steeper than 60
// degrees) within GROUND of its feet, and it is not on its way up. It is then set down onto it at once, REST over
// it, so that whatever goes by the height of the feet never sees them under the ground or a floor. What it stands
// on may carry it: a solid thing of an inside that moves takes it along by its motion and turns it with it, and
// one with a belt by the belt's speed (`ClientPhysics.carry`). A ledge up to STEP_UP high is stepped onto as one
// walks into it, and the picture rises onto it over a moment. What moves pushes whoever is in its way, but never
// down through what they stand on: a thing that comes down onto somebody goes through them instead.
//
// THROWN. What a push gives, and the speed of what carried somebody as they leave it, is not the law's: it goes
// on by itself, apart from the velocity, as a body's momentum does. Its part up or down goes to the velocity,
// under gravity; the rest (`thrown`) is added to the way, and fades slowly in the air (AIR_DRAG), quickly once
// they stand (FRICTION), and as the law's drag in flight. What goes into something is taken from it as from the
// velocity.
//
// CARRIED PICTURE. The body is drawn between its last two steps, a step behind; what a program moves is drawn where
// the program has it in its own frames. On what moves, the person is drawn by where it is drawn, so that they stand
// on it in the picture as they do in the world, and what that changes fades as they step on or off.
//
// WHO ELSE MOVES IT. A program that holds its visitor places them (`hold`): the body is kinematic then and goes
// where the rig is put, and is given back where that left it (`reset`). Whoever else moves the rig moves the body:
// it goes where the rig was put at its next step or picture. And a program may push its visitor (`push`).

import type { Riding } from './Riding';
import * as THREE from 'three';
import type PhysXModule from 'physx-js-webidl';
import { Layers } from '../../systems/ClientPhysics';
import type { Body, ClientPhysics, Geometry, Hit } from '../../systems/ClientPhysics';

/** A person, in metres: `radius` is how near the middle of them comes to a wall, so that their body and their eye stay out of it. */
export const PLAYER: Geometry = { radius: 0.3, height: 1.8 };

/** What the person asks for. */
export interface MovementInput {
  /** Where to: `x` to the right and `z` backwards, together up to 1. Half of it goes half as fast. */
  x: number;
  z: number;
  /** Up, from -1 to 1. On the ground anything above 0 is a jump. */
  lift: number;
  /** How much of the way to go from the usual speed to the fast one: 0 or 1 from a key, and what lies between from a stick. */
  boost: number;
  /** Whether they crouch, which is slow whatever else they ask for. It means nothing in flight. */
  crouch: boolean;
}

/** How fast a person goes where they are, in metres a second: usually, and with all of `boost`. */
export interface Speeds {
  usual: number;
  fast: number;
}

/** How fast people rode on the street before mounts had a way of their own, and how fast they walk, there or inside a block. */
export const STREET: Speeds = { usual: 8.7, fast: 21.6 };
export const INSIDE: Speeds = { usual: 3, fast: 6 };

const CROUCH_SPEED = 1.15;
/** Per second: how quickly the velocity goes towards the one asked for. */
const DRAG = 10;
const GRAVITY = 20;
export const JUMP_HEIGHT = 1.5;
/** The fastest fall, in metres a second. */
const MAX_FALL = 30;
/** As high as anybody's feet get, in metres. No block is this tall. */
export const CEILING = 600;
/** The highest ledge a person walks up onto, in metres. */
export const STEP_UP = 0.55;
/** How far under the feet the ground may be for somebody to stand on it, in metres. They are set down onto it. */
const GROUND = 0.05;
/** The least upward part of what somebody stands on, which faces up at 60 degrees at most. */
const STANDS = 0.5;
/** How long somebody who has just stepped up onto a ledge stands level with its top before they are over it, in seconds. */
const HOVER = 0.2;
/** Per second: how quickly the picture rises after the body when it steps up. */
const STEP_EASE = 12;
/** How far off the floor the questions of a step up begin, and how far past a ledge's edge they look, in metres. */
const STEP_SKIN = 0.02;
/** Per second: how quickly what somebody was thrown with fades in the air, and once they stand. */
const AIR_DRAG = 0.1;
const FRICTION = 8;
/** The most a push adds along each axis, in metres a second, as the gate also holds a program to. */
const MAX_PUSH = 30;
/** How fast PhysX pushes the body out of what it has come to stand in, in metres a second. */
const UNSTICK = 3;
/** A person weighs this much to PhysX, in kilograms, which nothing in the page's world pushes. */
const MASS = 80;
/** Slower than this up, in metres a second, is not rising from a jump: what a landing leaves of the fall. */
const RISING = 0.05;
/** Less than this share of a step that a body did not go is not something it met, but brushed by. */
const BRUSH = 0.1;
/** How far over what they stand on somebody is set down, in metres: over it however PhysX's single floats round. */
const REST = 5e-6;
/** How far short of what a step would touch it ends, in metres. */
const CLIP_SKIN = 1e-3;
/** How often the rest of a step slides along what it met before what is left is given up. */
const SLIDES = 3;
const UP = new THREE.Vector3(0, 1, 0);
const STILL = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0);
/** A turn that has a capsule, which PhysX lays along x, stand along y. */
const UPRIGHT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);

export class PlayerBody implements Body {
  /** Where the feet are drawn, in the world: between the last two steps, and wherever whoever moves the body puts it. */
  readonly position: THREE.Vector3;
  /** In metres a second, as the law has it: relative to whatever carries the person. */
  readonly velocity = new THREE.Vector3();
  /** What the person was thrown with along the ground, in metres a second, which goes on apart from the law (THROWN). Its `y` is 0. */
  readonly thrown = new THREE.Vector3();
  flying = false;
  /** What they ride, whose own code is the law then (./Riding), or nothing on foot. */
  riding: Riding | undefined;
  /** Whether the person stands on something. Nobody does in flight. */
  grounded = false;
  /** Where the person looks, in radians: to the left of -Z, and up. Walking goes by the first and flying by both. */
  yaw = 0;
  pitch = 0;
  /** Where the feet are after the last step. */
  readonly at = new THREE.Vector3();
  readonly geometry = PLAYER;

  readonly #physics: ClientPhysics;
  readonly #actor: PhysXModule.PxRigidDynamic;
  readonly #capsule: PhysXModule.PxCapsuleGeometry;
  readonly #ball: PhysXModule.PxSphereGeometry;
  readonly #pose: PhysXModule.PxTransform;
  readonly #vector: PhysXModule.PxVec3;
  readonly #leave: () => void;
  /** The requested velocity survives being stopped by a wall. */
  get requested(): Readonly<THREE.Vector3> {
    return this.#asked;
  }

  /** The velocity that was asked for in the last step. */
  readonly #asked = new THREE.Vector3();
  /** For the questions of `#clip`. */
  readonly #from = new THREE.Vector3();
  readonly #rest = new THREE.Vector3();
  readonly #moved = new THREE.Vector3();
  readonly #direction = new THREE.Vector3();
  readonly #drawnBy = new THREE.Vector3();
  /** Where the feet were after the step before the last, and the last, for the picture. */
  readonly #previous = new THREE.Vector3();
  readonly #next = new THREE.Vector3();
  /** What the picture was last given, by which a move by somebody else is known. */
  readonly #written = new THREE.Vector3();
  /** How far below the body the picture is after a step up. */
  readonly #lag = new THREE.Vector3();
  /** Where the feet were before this step, and how far it asked PhysX to take them; null if it asked nothing. */
  readonly #before = new THREE.Vector3();
  #wanted: THREE.Vector3 | null = null;
  /** How far what the person stood on carried them in the last step, and how far its motion alone did, without its belt. */
  readonly #carried = new THREE.Vector3();
  readonly #ridden = new THREE.Vector3();
  #carriedFor = 0;
  /** The actor of what the person stood on in the last step, or -1; and the one the picture was last moved for (CARRIED PICTURE). */
  #carrier = -1;
  #shownFor = -1;
  /** How far the picture was moved for what carries them, and that of this frame. */
  readonly #shown = new THREE.Vector3();
  readonly #showing = new THREE.Vector3();
  /** What was pushed since the last step. */
  readonly #pushed = new THREE.Vector3();
  /** Seconds left of standing level with the top of a ledge just stepped up onto. */
  #hover = 0;
  /** Whether a program holds the person, and the body is kinematic. */
  #held = false;
  // Scratch of `step` and of what it calls.
  readonly #rotation = new THREE.Euler(0, 0, 0, 'YXZ');
  readonly #by = new THREE.Vector3();
  readonly #way = new THREE.Vector3();
  readonly #probe = new THREE.Vector3();
  readonly #lost = new THREE.Vector3();

  /** `position` is the body's from now on: it is where the picture has it. The physics has to be ready. */
  constructor(physics: ClientPhysics, position = new THREE.Vector3()) {
    this.#physics = physics;
    this.position = position;
    const { P, sdk } = physics.realm;
    const { radius, height } = PLAYER;
    this.#pose = new P.PxTransform(P.PxIDENTITYEnum.PxIdentity);
    this.#vector = new P.PxVec3(0, 0, 0);
    this.#capsule = new P.PxCapsuleGeometry(radius, height / 2 - radius);
    this.#ball = new P.PxSphereGeometry(radius * 0.9);
    const actor = (this.#actor = sdk.createRigidDynamic(this.#place(position)));
    const capsule = physics.shape(this.#capsule, Layers.player, 'simulation');
    capsule.setLocalPose(this.#place(new THREE.Vector3(0, height / 2, 0), UPRIGHT, new P.PxTransform(P.PxIDENTITYEnum.PxIdentity)));
    actor.attachShape(capsule);
    capsule.release();
    // The mass and how it is spread, from the shapes: with no spread, PhysX lets the body sink into what it meets.
    (P.PxRigidBodyExt as unknown as { prototype: { setMassAndUpdateInertia(body: PhysXModule.PxRigidBody, mass: number): boolean } }).prototype.setMassAndUpdateInertia(actor, MASS);
    for (const axis of ['X', 'Y', 'Z'] as const) actor.setRigidDynamicLockFlag(P.PxRigidDynamicLockFlagEnum[`eLOCK_ANGULAR_${axis}`], true);
    actor.setActorFlag(P.PxActorFlagEnum.eDISABLE_GRAVITY, true);
    actor.setSleepThreshold(0);
    actor.setLinearDamping(0);
    actor.setMaxDepenetrationVelocity(UNSTICK);
    this.#ccd(true);
    physics.scene.addActor(actor);
    this.#leave = physics.adopt(this);
    this.#teleport(position);
  }

  /** Starts or stops flying. Whoever starts in a fall is held in the air, and whoever stops falls. */
  toggleFlying(value = !this.flying): void {
    if (this.flying === value) return;
    this.flying = value;
    this.grounded = false;
    this.#hover = 0;
    if (value) this.velocity.y = 0;
  }

  /** Puts the person somewhere else, with whatever is between here and there, standing still or with a `velocity`. A program that held them holds them no more. */
  reset(position: THREE.Vector3, velocity?: THREE.Vector3): void {
    this.stop();
    this.grounded = false;
    this.#hover = 0;
    this.#carried.set(0, 0, 0);
    this.#release();
    this.#teleport(position);
    if (velocity) this.velocity.copy(velocity);
  }

  stop(): void {
    this.velocity.set(0, 0, 0);
    this.thrown.set(0, 0, 0);
    this.#asked.set(0, 0, 0);
    this.#pushed.set(0, 0, 0);
  }

  /**
   * Throws the person with `velocity` in their next step, each part of it held to 30 m/s: up or down to their
   * velocity, the rest to what they were thrown with (THROWN). Nothing while a program holds them.
   */
  push(velocity: THREE.Vector3 | readonly [number, number, number]): void {
    if (this.#held) return;
    const [x, y, z] = Array.isArray(velocity) ? velocity : (velocity as THREE.Vector3).toArray();
    const held = (value: number) => (Number.isFinite(value) ? THREE.MathUtils.clamp(value, -MAX_PUSH, MAX_PUSH) : 0);
    this.#pushed.x += held(x);
    this.#pushed.y += held(y);
    this.#pushed.z += held(z);
  }

  /**
   * How far the person gets in `seconds` if they go on asking for what they asked for last and nothing is in
   * the way, with what they were thrown with. What is returned is written over at the next call.
   */
  ahead(seconds: number): THREE.Vector3 {
    const { velocity } = this;
    const by = this.#by;
    // What a ride will do nobody knows: it goes on as it goes.
    if (this.riding) by.copy(velocity).multiplyScalar(seconds);
    else by.subVectors(velocity, this.#asked).multiplyScalar((1 - Math.exp(-DRAG * seconds)) / DRAG).addScaledVector(this.#asked, seconds);
    if (!this.flying && !this.grounded) {
      const falling = THREE.MathUtils.clamp((velocity.y + MAX_FALL) / GRAVITY, 0, seconds);
      by.y = (velocity.y - (GRAVITY * falling) / 2) * falling - MAX_FALL * (seconds - falling);
    }
    const fades = this.#fades();
    return by.addScaledVector(this.thrown, (1 - Math.exp(-fades * seconds)) / fades);
  }

  /** How fast the person goes, in metres a second: the velocity with what they were thrown with. Written to `target`. */
  motion(target: THREE.Vector3): THREE.Vector3 {
    return target.copy(this.velocity).add(this.thrown);
  }

  /**
   * A program holds the person: the body goes where the rig is now, in the next step, as a kinematic body, and
   * nothing it meets stops it. Called in each step for as long as that lasts; `reset` ends it.
   */
  hold(): void {
    this.#adopt();
    this.thrown.set(0, 0, 0);
    if (!this.#held) {
      this.#ccd(false);
      this.#actor.setRigidBodyFlag(this.#physics.realm.P.PxRigidBodyFlagEnum.eKINEMATIC, true);
      this.#held = true;
    }
    this.#wanted = null;
    this.#actor.setKinematicTarget(this.#place(this.position));
  }

  /** Nobody moves the person in this step: the body stays where it is. */
  rest(): void {
    this.#asked.set(0, 0, 0);
    this.#adopt();
    this.#release();
    this.#wanted = null;
    this.#actor.setLinearVelocity(this.#write(STILL), true);
  }

  /** One fixed step. Flight follows the look unless the step supplies its own pitch. */
  step(delta: number, input: MovementInput, { usual, fast }: Speeds, pitch = this.pitch): void {
    this.#adopt();
    this.#release();
    const { velocity, at, thrown } = this;
    velocity.y += this.#pushed.y;
    thrown.x += this.#pushed.x;
    thrown.z += this.#pushed.z;
    this.#pushed.set(0, 0, 0);
    const { riding } = this;
    riding?.step(delta, input, this);
    const asked = this.#asked.set(input.x, 0, input.z).clampLength(0, 1);
    asked.applyEuler(this.#rotation.set(this.flying ? pitch : 0, riding ? riding.heading : this.yaw, 0));
    if (this.flying && input.lift) {
      asked.y = input.lift;
      asked.clampLength(0, 1);
    }
    // Whoever still rises from a jump is not on the ground they left; what is left over of a landing is no rising.
    const ground = !this.flying && velocity.y <= RISING ? this.#ground() : undefined;
    this.#hover = Math.max(0, this.#hover - delta);
    this.grounded = !this.flying && (ground !== undefined || this.#hover > 0);
    if (this.grounded) velocity.y = 0;
    if (!riding && this.grounded && input.lift > 0) {
      velocity.y = Math.sqrt(2 * GRAVITY * JUMP_HEIGHT);
      this.grounded = false;
      this.#hover = 0;
    }
    const speed = THREE.MathUtils.lerp(usual, fast, input.boost);
    asked.multiplyScalar(input.crouch && !this.flying ? Math.min(speed, CROUCH_SPEED) : speed);
    const by = this.ahead(delta);
    thrown.multiplyScalar(Math.exp(-this.#fades() * delta));
    if (thrown.lengthSq() < 1e-6) thrown.set(0, 0, 0);
    const rise = velocity.y;
    if (!riding) velocity.lerp(asked, 1 - Math.exp(-DRAG * delta));
    // It would go on towards nothing for ever.
    if (asked.lengthSq() === 0 && velocity.lengthSq() < 1e-5) velocity.set(0, 0, 0);
    if (!this.flying && !this.grounded) velocity.y = Math.max(-MAX_FALL, rise - GRAVITY * delta);
    const room = Math.max(0, CEILING - at.y);
    if (by.y > room) {
      by.y = room;
      velocity.y = Math.min(0, velocity.y);
    }
    // Set down onto what is stood on, at once and exactly: PhysX would leave the body a little in it or over it,
    // and whatever goes by the height of the feet (a block's box begins at the ground) would see them below it.
    // Then carried by it.
    const carried = this.#probe.set(0, 0, 0);
    this.#ridden.set(0, 0, 0);
    this.#carrier = this.grounded && ground ? ground.hit.actor : -1;
    if (this.grounded && ground) {
      if (ground.gap !== REST) {
        this.at.y -= ground.gap - REST;
        this.#actor.setGlobalPose(this.#place(this.at), true);
      }
      this.yaw += this.#physics.carry(ground.hit.actor, ground.hit.point, delta, carried, this.#ridden);
    }
    if (this.#carriedFor > 0 && !this.grounded) {
      // Off what carried them, thrown with its speed.
      const speed = this.#way.copy(this.#carried).divideScalar(this.#carriedFor);
      velocity.y += speed.y;
      thrown.x += speed.x;
      thrown.z += speed.z;
    }
    this.#carried.copy(carried);
    this.#carriedFor = this.grounded ? delta : 0;
    if (this.grounded) this.#stepUp(by);
    const wanted = (this.#wanted ??= new THREE.Vector3()).copy(by).add(carried);
    this.#clip(wanted);
    this.#before.copy(at);
    this.#actor.setLinearVelocity(this.#write(this.#way.copy(wanted).divideScalar(delta)), true);
  }

  /** PhysX has stepped: where the body got to, and what was in its way, which takes from the velocity what went into it. */
  settle(delta: number): void {
    const { p } = this.#actor.getGlobalPose();
    this.at.set(p.x, p.y, p.z);
    if (this.#held) {
      this.#previous.copy(this.at);
      this.#next.copy(this.at);
      return;
    }
    const wanted = this.#wanted;
    if (wanted && this.grounded && this.at.y < this.#before.y + wanted.y) {
      // Pushed down by something that came down onto them: they stay on what they stand on, and it goes through them.
      this.at.y = this.#before.y + wanted.y;
      this.#actor.setGlobalPose(this.#place(this.at), true);
    }
    if (wanted) {
      const lost = this.#lost.copy(wanted).sub(this.#way.subVectors(this.at, this.#before));
      // Whoever stands has no speed up or down to lose: what the ground did to them is its own setting them down.
      if (this.grounded) lost.y = 0;
      const length = lost.length();
      // What a corner brushed by does to a step, a millimetre or two of it, takes nothing from the speed.
      if (length > Math.max(1e-3, BRUSH * wanted.length())) {
        // The way back out of what was met.
        this.#meet(lost.divideScalar(-length));
      }
      this.#wanted = null;
    }
    this.#previous.copy(this.#next);
    this.#next.copy(this.at);
    this.#lag.multiplyScalar(Math.exp(-STEP_EASE * delta));
    if (this.#lag.lengthSq() < 1e-8) this.#lag.set(0, 0, 0);
    this.#draw(this.#next);
  }

  /** Puts the picture `alpha` of the way from the step before the last to the last. Not while a program holds the person: it puts them. */
  interpolate(alpha: number): void {
    this.riding?.interpolate(alpha, this);
    if (this.#held || this.#adopt()) return;
    const feet = this.#way.lerpVectors(this.#previous, this.#next, alpha);
    // CARRIED PICTURE. What carries the person is drawn where its program has it this frame, and the person between
    // their last two steps, which is behind it: on what moves they are drawn where it has them instead, by the part
    // of its last move that the steps hold back and by how far it is drawn past where it was in the last step.
    const showing = this.#showing.set(0, 0, 0);
    if (this.#carrier >= 0) {
      showing.copy(this.#ridden).multiplyScalar(1 - alpha);
      showing.add(this.#physics.drawnMove(this.#carrier, this.#next, this.#drawnBy));
    }
    // Onto it or off it, what the picture was moved by fades, as after a step up.
    if (this.#shownFor !== this.#carrier) {
      this.#lag.add(this.#shown).sub(showing);
      this.#shownFor = this.#carrier;
    }
    this.#shown.copy(showing);
    this.#draw(feet.add(showing));
  }

  /** Takes the body out of the world for good. */
  dispose(): void {
    const { P } = this.#physics.realm;
    this.#leave();
    this.#physics.scene.removeActor(this.#actor);
    this.#actor.release();
    for (const one of [this.#capsule, this.#ball, this.#pose, this.#vector]) P.destroy(one);
  }

  /**
   * If somebody else has put the rig somewhere since the body last did, the body goes there, as it is, at once; and
   * says whether it did.
   */
  #adopt(): boolean {
    if (this.position.distanceToSquared(this.#written) < 1e-12) return false;
    this.#teleport(this.position);
    return true;
  }

  /** Puts the body at `position` at once, and the picture with it. */
  #teleport(position: THREE.Vector3): void {
    this.at.copy(position);
    this.#previous.copy(position);
    this.#next.copy(position);
    this.#lag.set(0, 0, 0);
    this.#shown.set(0, 0, 0);
    this.#carrier = -1;
    this.#shownFor = -1;
    this.#wanted = null;
    if (this.#held) this.#actor.setKinematicTarget(this.#place(position));
    else this.#actor.setGlobalPose(this.#place(position), true);
    this.#draw(position);
  }

  #draw(feet: THREE.Vector3): void {
    this.position.copy(feet).add(this.#lag);
    this.#written.copy(this.position);
  }

  /** Has a body that a program held be the person's own again, where it stands. */
  #release(): void {
    if (!this.#held) return;
    this.#held = false;
    this.#actor.setRigidBodyFlag(this.#physics.realm.P.PxRigidBodyFlagEnum.eKINEMATIC, false);
    this.#ccd(true);
    this.#actor.setGlobalPose(this.#place(this.at), true);
  }

  /**
   * Speculative contacts: PhysX looks as far ahead as the body goes in a step, so a run does not take it through a
   * wall. Not the sweeping kind as well: with both, a body that runs into a box went through it.
   */
  #ccd(on: boolean): void {
    const { P } = this.#physics.realm;
    this.#actor.setRigidBodyFlag(P.PxRigidBodyFlagEnum.eENABLE_SPECULATIVE_CCD, on);
  }

  /**
   * What the person stands on, if anything: within GROUND under the feet, or a little in them, and no steeper than
   * one stands on; and how far under the feet it is. A ball a little narrower than the body is let down from a
   * little above the feet onto it, so that what is beside the body is not found.
   */
  #ground(): { hit: Hit; gap: number } | undefined {
    const ball = PLAYER.radius * 0.9;
    const hit = this.#physics.sweepShape(this.#ball, this.#probe.copy(this.at).setY(this.at.y + ball + GROUND), UPRIGHT, DOWN, 2 * GROUND);
    if (!hit || hit.normal.y < STANDS) return undefined;
    // The ground is at 0, which PhysX's single floats find only to a few hundredths of a millimetre far from the origin.
    return { hit, gap: hit.actor === this.#physics.ground ? this.at.y : hit.distance - GROUND };
  }

  /**
   * Steps up onto a ledge that `by` walks into, if it is no higher than STEP_UP and there is room for the person on
   * it: the body rises at once and goes on along `by` from there, and the picture follows over a moment.
   */
  #stepUp(by: THREE.Vector3): void {
    const way = this.#way.set(by.x, 0, by.z);
    const length = way.length();
    if (length < 1e-6) return;
    way.divideScalar(length);
    const sweep = (from: THREE.Vector3, direction: THREE.Vector3, far: number) => this.#physics.sweepShape(this.#capsule, this.#lost.copy(from).setY(from.y + PLAYER.height / 2), UPRIGHT, direction, far);
    const from = new THREE.Vector3().copy(this.at).setY(this.at.y + STEP_SKIN);
    const wall = sweep(from, way, length + STEP_SKIN);
    if (!wall || wall.normal.y >= STANDS || wall.distance === 0) return;
    if (sweep(from, UP, STEP_UP)) return;
    const raised = from.clone().setY(from.y + STEP_UP);
    const ahead = wall.distance + PLAYER.radius + STEP_SKIN;
    if (sweep(raised, way, ahead)) return;
    const floor = sweep(raised.addScaledVector(way, ahead), DOWN, STEP_UP);
    if (!floor || floor.normal.y < STANDS) return;
    const rise = STEP_UP + STEP_SKIN - floor.distance;
    if (rise <= STEP_SKIN) return;
    this.at.y += rise;
    this.#lag.y -= rise;
    this.#next.y += rise;
    this.#previous.y += rise;
    this.#hover = HOVER;
    this.#actor.setGlobalPose(this.#place(this.at), true);
  }

  /**
   * Shortens a step that would take the body into something, to where it touches it, and slides what is left of
   * it along what it met; and takes from the velocity what went into it. PhysX alone looks ahead along the planes
   * of what is near, so a body that runs past a corner would cut into it by a few centimetres and be pushed out
   * over the next steps. Whoever stands leaves what is up and down to the ground (`#ground`) and slopes they can
   * stand on to PhysX; whoever starts a step in something is left to PhysX to be put out of it.
   */
  #clip(wanted: THREE.Vector3): void {
    const standing = this.grounded;
    const rest = this.#rest.copy(wanted);
    if (standing) rest.y = 0;
    const from = this.#from.copy(this.at);
    from.y += PLAYER.height / 2 + (standing ? STEP_SKIN : 0);
    const moved = this.#moved.set(0, 0, 0);
    for (let slide = 0; slide < SLIDES; slide += 1) {
      const length = rest.length();
      if (length < 1e-6) break;
      const direction = this.#direction.copy(rest).divideScalar(length);
      const hit = this.#physics.sweepShape(this.#capsule, from, UPRIGHT, direction, length + CLIP_SKIN);
      const facing = hit ? hit.normal.dot(direction) : 0;
      // PhysX may name a triangle met at a grazing angle by its back, which faces along the way: it is met all the same.
      if (hit && facing > 0 && hit.distance > 1e-4) hit.normal.negate();
      // What it touches and leaves, or goes along, it does not go into; nor into a slope it can stand on.
      if (!hit || Math.abs(facing) < 1e-3 || (facing > 0 && hit.distance <= 1e-4) || (standing && hit.normal.y >= STANDS)) {
        moved.add(rest);
        rest.set(0, 0, 0);
        break;
      }
      if (hit.distance === 0) return;
      const free = Math.min(length, Math.max(0, hit.distance - CLIP_SKIN));
      moved.addScaledVector(direction, free);
      from.addScaledVector(direction, free);
      rest.addScaledVector(direction, -free);
      const into = rest.dot(hit.normal);
      if (into < 0) rest.addScaledVector(hit.normal, -into);
      if (standing) rest.y = 0;
      this.#meet(hit.normal);
      if (standing) this.velocity.y = 0;
    }
    wanted.x = moved.x;
    wanted.z = moved.z;
    if (!standing) wanted.y = moved.y;
  }

  /** Takes from the velocity and from what the person was thrown with what goes into something whose way out is `normal`. */
  #meet(normal: THREE.Vector3): void {
    this.riding?.met(normal);
    const into = this.velocity.dot(normal);
    if (into < 0) this.velocity.addScaledVector(normal, -into);
    const thrown = this.thrown.dot(normal);
    if (thrown < 0) this.thrown.addScaledVector(normal, -thrown).setY(0);
  }

  /** How far under the feet the first thing is that stops the person, in metres, or `far` if that is farther: one question to PhysX. */
  under(far: number): number {
    const ball = PLAYER.radius * 0.9;
    const hit = this.#physics.sweepShape(this.#ball, this.#probe.copy(this.at).setY(this.at.y + ball + GROUND), UPRIGHT, DOWN, far + GROUND);
    return hit ? THREE.MathUtils.clamp(hit.distance - GROUND, 0, far) : far;
  }

  /** Per second: how quickly what the person was thrown with fades, as they are now (THROWN). */
  #fades(): number {
    return this.flying ? DRAG : this.grounded ? FRICTION : AIR_DRAG;
  }

  #place(position: THREE.Vector3, quaternion?: THREE.Quaternion, pose = this.#pose): PhysXModule.PxTransform {
    pose.p.x = position.x;
    pose.p.y = position.y;
    pose.p.z = position.z;
    pose.q.x = quaternion?.x ?? 0;
    pose.q.y = quaternion?.y ?? 0;
    pose.q.z = quaternion?.z ?? 0;
    pose.q.w = quaternion?.w ?? 1;
    return pose;
  }

  #write(from: THREE.Vector3): PhysXModule.PxVec3 {
    this.#vector.x = from.x;
    this.#vector.y = from.y;
    this.#vector.z = from.z;
    return this.#vector;
  }
}
