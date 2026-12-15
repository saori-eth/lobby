// Animations, as code.
//
// An animation is a function that writes a pose (pose.ts) for a moment in time. There are no
// clips or keyframe files: to add an animation, write a function and put it in `animations`.
// Because it only names joints of the shared skeleton, it works on any avatar.
//
// An animation that sets every joint is a whole-body one (idle, walk, run). One that sets only
// some, a wave say, can be layered over whatever the body is doing: the rest keeps moving.
//
// The idea of computing a walk from its phase rather than playing a recording is swing's
// (ref/swing/src/world/sidewalk/pose.js); these particular motions are ours, and simpler.

import type { Pose } from './pose';
import { SIDES, foot, hand, lowerArm, lowerLeg, upperArm, upperLeg } from './skeleton';

/** What an animation is told about the moment it is posing. */
export interface Motion {
  /** Seconds since the animation started (for a layer) or since the avatar appeared. */
  time: number;
  /** How far through its stride the avatar is, in whole strides: it rises by one for each two steps taken, and falls when walking backwards. */
  phase: number;
  /** How fast the avatar is moving over the ground, in metres per second, and how much of that is forwards and to its right. */
  speed: number;
  forward: number;
  strafe: number;
  /** A number that differs between avatars, for telling them apart in time: nobody breathes in step. */
  seed: number;
}

export type Animation = (pose: Pose, motion: Motion) => void;

const TAU = Math.PI * 2;
/** How far an arm turns from the T-pose to hang at the side. */
const ARM_DOWN = 1.41;

const idle: Animation = (pose, { time, seed }) => {
  const breath = Math.sin(time * 1.7 + seed);
  const sway = Math.sin(time * 0.6 + seed * 2);
  pose.set('hips', 0, 0, 0.01 * sway).moveHips(0.006 * sway, -0.004 * (1 + breath), 0);
  pose.set('spine', 0.015 * breath, 0, -0.012 * sway).set('chest', 0.012 * breath);
  pose.set('neck', 0).set('head', 0);
  for (const side of SIDES) {
    pose.set(upperArm(side), 0.03 * sway, 0, -side * (ARM_DOWN - 0.05 - 0.028 * breath));
    pose.set(lowerArm(side), -0.28, side * (0.19 + 0.02 * breath), -side * 0.025);
    pose.set(hand(side), -0.19, 0, -side * (0.09 + 0.04 * breath));
    pose.set(upperLeg(side), 0, 0, side * 0.062).set(lowerLeg(side), 0).set(foot(side), 0, -side * 0.08);
  }
};

/** A gait from a handful of numbers, so that walking and running are the same code. */
function gait(stride: number, knee: number, arms: number, elbow: number, lean: number, bob: number): Animation {
  return (pose, { phase, speed, forward, strafe }) => {
    const turn = TAU * phase;
    // Stepping sideways takes shorter steps, and leans into the direction of travel.
    const along = speed > 0.01 ? Math.abs(forward) / speed : 1;
    // Phase runs backwards on a backstep. Reverse the lateral swing with it.
    const aside = speed > 0.01 ? strafe / speed : 0;
    const lateral = forward < -0.35 * speed ? -aside : aside;
    pose.set('hips', 0, 0.09 * Math.sin(turn) * along).moveHips(0.027 * Math.cos(turn), -bob * (1 - Math.cos(2 * turn)), 0);
    pose.set('spine', -lean, -0.15 * Math.sin(turn) * along, -0.07 * aside).set('chest', 0, -0.05 * Math.sin(turn));
    pose.set('neck', 0).set('head', 0);
    for (const side of SIDES) {
      // The right leg leads at phase 0 and the left half a stride later.
      const at = turn + (side > 0 ? 0 : Math.PI);
      const swing = Math.sin(at);
      // The knee folds while the leg comes forward and is straight while it carries weight.
      const fold = Math.max(0, Math.cos(at));
      pose.set(upperLeg(side), stride * along * swing + 0.5 * knee * fold, 0, side * (0.07 + 0.12 * Math.abs(aside)) + 0.29 * lateral * swing);
      pose.set(lowerLeg(side), -(0.08 + knee * fold));
      pose.set(foot(side), 0.25 * knee * fold - 0.2 * stride * swing * along, 0, -0.29 * lateral * swing);
      // Each arm swings against the leg on its side, and bends more as it comes forward.
      pose.set(upperArm(side), -arms * swing * (0.42 + 0.58 * along), 0, -side * (ARM_DOWN - 0.055) - 0.1 * lateral * swing);
      pose.set(lowerArm(side), 0, side * (elbow + 0.25 * arms * Math.max(0, -swing)));
    }
  };
}

const walk = gait(0.5, 0.85, 0.45, 0.22, 0.04, 0.012);
const run = gait(0.85, 1.5, 0.95, 1.35, 0.2, 0.03);

/** An example of a layer: it sets only the right arm, so it plays over standing, walking or running. */
const wave: Animation = (pose, { time }) => {
  pose.set('rightUpperArm', 0, 0.2, 0.55 + 0.08 * Math.sin(time * 9));
  pose.set('rightLowerArm', 0, 0, 0.9 + 0.45 * Math.sin(time * 9));
  pose.set('rightHand', 0, 0, 0.15 * Math.sin(time * 9 + 1));
};

/** Every animation, by name. Add one here and any avatar can play it. */
export const animations: Record<string, Animation> = { idle, walk, run, wave };
