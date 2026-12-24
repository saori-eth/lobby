// What of a sculpted avatar goes with which bones: worked out from where each point is and from what its part was said to move with, on every device that
// looks at it. None of it is ever sent. A character has proportions of its own, which its eight joints tell.
import { JOINT } from '../avatar/AvatarSkeleton';

export type Place = [number, number, number];
/** The right side of the character as it was sculpted, in millimetres: the arms are halfway out. */
export const NEEDED = ['neck', 'head', 'shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle'] as const;
export type Joints = Record<typeof NEEDED[number], Place>;
/** What a part moves with. The places in this are in every file: append only. */
export const WITH = ['head', 'body', 'arms', 'legs'] as const;
export type With = typeof WITH[number];

/** After the bones of every avatar there is a shoulder on each side, which goes part of the way with the arm. */
export const LEFT_SHOULDER = 17, RIGHT_SHOULDER = 18, BONES = 19;

/** From 0 to 1 between two places, without a corner. They may be in either order. */
const step = (from: number, to: number, at: number): number => {
  const t = Math.min(1, Math.max(0, (at - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const minus = (a: Place, b: Place): Place => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Place, b: Place): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const long = (a: Place): number => Math.sqrt(dot(a, a));
const unit = (a: Place): Place => { const by = 1 / (long(a) || 1); return [a[0] * by, a[1] * by, a[2] * by]; };

/** How much each bone moves a point at `at`, written into `out`, which has `BONES` places. */
export function weigh(joints: Joints, moves: readonly With[], [x, y, z]: Place, out: Float32Array): void {
  const { neck, head, shoulder, elbow, wrist, hip, knee, ankle } = joints, has = (what: With) => moves.includes(what), away = Math.abs(x), right = x > 0;
  out.fill(0);
  if (has('head') && moves.length === 1) {
    out[JOINT.head] = 1;
    return;
  }
  // The spine: from the hips to the chest, and up the neck of whatever has a head on it.
  const tall = shoulder[1] - hip[1], up = step(hip[1] + 0.13 * tall, hip[1] + 0.36 * tall, y), chest = step(hip[1] + 0.45 * tall, hip[1] + 0.75 * tall, y);
  const nape = step(neck[1] - 10, neck[1] + 40, y) * (has('head') ? 1 : 0.35), nod = has('head') ? step(head[1] - 25, head[1] + 30, y) : 0;
  out[JOINT.hips] = 1 - up;
  out[JOINT.spine] = up * (1 - chest);
  out[JOINT.chest] = up * chest * (1 - nape);
  out[JOINT.neck] = up * chest * nape * (1 - nod);
  out[JOINT.head] = up * chest * nape * nod;
  /** Leaves so much of it all to what comes next. */
  const leave = (part: number) => { for (let i = 0; i < BONES; i++) out[i] *= 1 - part; };

  let arm = 0;
  if (has('arms') || has('body')) {
    const alone = !has('body'), here: Place = [away, y, z], upper = unit(minus(elbow, shoulder)), lower = unit(minus(wrist, elbow)), far = long(minus(elbow, shoulder)), along = dot(minus(here, shoulder), upper);
    // What has no arms, such as a vest, goes with them a little where they begin. Farther down it is something at the hip, which the arm only hangs beside.
    // Across the arm, upwards: what hangs under it belongs to the body the sooner the closer it is to the shoulder.
    const over = dot(minus(here, shoulder), unit([-upper[1], upper[0], 0])), pit = -45 - 50 * step(30, 160, along);
    const collar = step(0.19 * shoulder[0], 0.81 * shoulder[0], away) * step(shoulder[1] - 138, shoulder[1] + 12, y) * 0.8;
    arm = alone ? 1 : step(-45, 65, along) * step(pit - 22, pit + 22, over) * (has('arms') ? 1 : 0.5 * step(140, 60, along));
    const fore = step(far - 45, far + 45, along), hand = alone ? step(-25, 12, dot(minus(here, wrist), lower)) : 0, first = right ? JOINT.rightUpperArm : JOINT.leftUpperArm;
    leave(collar);
    out[right ? RIGHT_SHOULDER : LEFT_SHOULDER] = collar;
    leave(arm);
    out[first] += arm * (1 - fore);
    out[first + 1] += arm * fore * (1 - hand);
    out[first + 2] += arm * fore * hand;
  }
  if (has('legs') || has('body')) {
    // A coat that has no legs of its own goes with them a little all the same, but no sleeve does, however low it hangs.
    const leg = (1 - arm) * (has('legs') ? step(hip[1] + 70, hip[1] - 60, y) : 0.45 * step(hip[1] + 115, hip[1] - 5, y) * step(shoulder[0] + 100, shoulder[0] + 50, away));
    const soft = has('body') ? 70 : 30, side = step(-soft, soft, x), shin = step(knee[1] + 60, knee[1] - 50, y), foot = has('legs') && !has('body') ? step(ankle[1] + 60, ankle[1], y) : 0;
    leave(leg);
    for (const [much, first] of [[side, JOINT.rightUpperLeg], [1 - side, JOINT.leftUpperLeg]]) {
      out[first] += leg * much * (1 - shin);
      out[first + 1] += leg * much * shin * (1 - foot);
      out[first + 2] += leg * much * shin * foot;
    }
  }
}

/** The four bones that move each point the most, and how much, which adds up to 255. */
export function weights(joints: Joints, parts: readonly { moves: readonly With[] }[], place: ArrayLike<number>, part: ArrayLike<number>): { bones: Uint8Array; much: Uint8Array; /** Which points are mostly on an arm. */ arms: Uint8Array } {
  const count = part.length, bones = new Uint8Array(count * 4), much = new Uint8Array(count * 4), arms = new Uint8Array(count), all = new Float32Array(BONES);
  for (let i = 0; i < count; i++) {
    weigh(joints, parts[part[i]].moves, [place[i * 3], place[i * 3 + 1], place[i * 3 + 2]], all);
    let arm = 0;
    for (let bone = JOINT.leftUpperArm; bone <= JOINT.rightHand; bone++) arm += all[bone];
    arms[i] = Number(arm > 0.5);
    const four = Array.from(all.keys()).sort((a, b) => all[b] - all[a]).slice(0, 4), sum = four.reduce((sum, bone) => sum + all[bone], 0) || 1;
    let left = 255;
    four.forEach((bone, k) => {
      const share = Math.min(left, Math.round((all[bone] / sum) * 255));
      bones[i * 4 + k] = bone;
      much[i * 4 + k] = share;
      left -= share;
    });
    much[i * 4] += left;
  }
  return { bones, much, arms };
}
