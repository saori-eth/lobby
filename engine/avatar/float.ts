// A head pulling a loose body. Each spring stores horizontal tilt in world
// space so a sudden turn leaves the limbs swinging in their old direction.
import * as THREE from 'three';
import type { Motion } from './animations';
import type { Pose } from './pose';
import { JOINT, SIDES, type Measure, foot, hand, lowerArm, lowerLeg, upperArm, upperLeg } from './skeleton';

class Swing {
  private readonly tilt = new THREE.Vector3();
  private readonly rate = new THREE.Vector3();

  reset() {
    this.tilt.setScalar(0);
    this.rate.setScalar(0);
  }

  update(target: THREE.Vector3, stiffness: number, damping: number, dt: number) {
    this.rate.addScaledVector(target, stiffness * dt).addScaledVector(this.tilt, -stiffness * dt);
    this.rate.multiplyScalar(Math.exp(-damping * dt));
    this.tilt.addScaledVector(this.rate, dt).clampLength(0, 1.1);
  }

  along(axis: THREE.Vector3) {
    return this.tilt.dot(axis);
  }
}

const pull = new THREE.Vector3();

export class FloatMotion {
  private readonly torso = new Swing();
  private readonly arms = new Swing();
  private readonly legs = new Swing();

  private readonly measure: Measure;

  constructor(measure: Measure) {
    this.measure = measure;
  }

  reset() {
    this.torso.reset();
    this.arms.reset();
    this.legs.reset();
  }

  /** `height` is how far the head is above what the toes must clear, and `airborne` how much of the body is in the air. */
  pose(
    out: Pose, motion: Motion, velocity: THREE.Vector3,
    front: THREE.Vector3, right: THREE.Vector3, height: number, delta: number, airborne: number,
  ) {
    const { speed, time, seed } = motion;
    // Drag against gravity gives a tilt that levels off at high speed.
    // Short steps keep the underdamped swing stable on low frame rates.
    pull.set(velocity.x, 0, velocity.z).setLength(Math.atan(speed * 0.076));
    const steps = Math.max(1, Math.ceil(delta * 120));
    const dt = delta / steps;
    for (let i = 0; i < steps; i++) {
      this.torso.update(pull, 165, 14, dt);
      this.arms.update(pull, 82, 8, dt);
      this.legs.update(pull, 54, 7, dt);
    }

    const drift = Math.sin(time * 1.65 + seed);
    const sway = Math.sin(time * 1.13 + seed * 2);
    const pitch = -this.torso.along(front);
    const roll = -this.torso.along(right);
    out.set('hips', pitch, 0, roll + 0.035 * sway);
    out.set('spine', -0.12 * pitch + 0.045 * drift, 0, -0.09 * roll);
    out.set('chest', -0.08 * pitch, 0.055 * sway, -0.05 * roll);

    // Limb rotations are relative to their moving parent. Let the elbows
    // and knees keep some slack even when the head comes to a complete stop.
    const armPitch = -this.arms.along(front) - 0.8 * pitch;
    const armRoll = -this.arms.along(right) - 0.86 * roll;
    const legPitch = -this.legs.along(front) - pitch;
    const legRoll = -this.legs.along(right) - roll;
    // Fold the legs as the head descends, leaving clearance for the toes.
    const { leg, joints, eye } = this.measure;
    const hipHeight = height - eye + joints[JOINT.rightUpperLeg].y;
    const fold = Math.acos(THREE.MathUtils.clamp((hipHeight - 0.24) / (leg.upper + leg.lower), 0, 1));
    const tuck = Math.max(0.34, fold);
    const moving = THREE.MathUtils.smoothstep(speed, 0, 7);
    // In the air the arms lift, and the legs part with the rise and close with the fall.
    const rise = THREE.MathUtils.clamp(velocity.y / 5, -1, 1) * airborne;
    for (const side of SIDES) {
      const swing = Math.sin(time * 1.9 + side * 1.4 + seed);
      const spread = 0.32 + 0.08 * drift + 0.13 * moving + (0.25 - 0.15 * rise) * airborne;
      out.set(upperArm(side), armPitch - 0.22 + 0.11 * swing, 0, side * (spread - Math.PI / 2) + armRoll * 0.55);
      out.set(lowerArm(side), -0.22, side * (0.4 + 0.13 * swing), armRoll * 0.34);
      out.set(hand(side), -0.15, 0, side * (0.08 * sway - 0.15));

      const bend = tuck + (1.42 - tuck) * (0.07 * swing + moving * (0.09 + side * 0.08));
      out.set(upperLeg(side), legPitch + bend + side * (0.11 + 0.12 * rise), 0, side * (0.105 + 0.04 * drift) + legRoll * 0.75);
      out.set(lowerLeg(side), -2 * bend + 0.06 * pitch, 0, legRoll * 0.25);
      out.set(foot(side), -0.47 + 0.13 * swing + 0.18 * moving, -side * 0.13);
    }
  }
}
