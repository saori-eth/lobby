// How a rider who is some way off sits on their mount: baked from what holds the nearest ones too (./Avatar), and kept until the
// ride has changed by more than one can see from there.
//
// A TABLE BAKED BEFOREHAND, as there is for people on foot (./AvatarBake), would need a part for every mount: the hands and the feet
// go to where that one has its grips and its pegs, by as many ways as it leans, slides, stands, speeds up and rears. But of
// all that a rider goes through little is new from one picture to the next. The seat takes them along with every
// lean, and what is left, how they sit on it, hardly changes while they go on as they do. So each has one pose of their own.
//
// Nobody has a skeleton for it. The one that is there for all of them is posed, read, and handed on to the next.
import type { Mount } from './Mount';
import { JOINTS, createRig, measure, type Body, type Rig } from './AvatarSkeleton';

/** The first three rows of the matrix of each joint. */
export const RIDING_STRIDE = JOINTS.length * 12;
/** Nobody is posed more often than so many seconds apart, however much they do. */
const LEAST = 1 / 31;
/**
 * How far off each may be while a rider is `NEAR` metres away, and as much farther off as they are farther away: the turn, the slide,
 * the load on the springs, how much it stands, its speed and how far its front is up (as ./Mount has them), and which way the head
 * faces, in radians. None of them moves a hand by a centimetre.
 */
const SLACK = [0.02, 0.025, 0.06, 0.03, 0.04, 0.015, 0.025, 0.025];
const NEAR = 6;

const rigs: Partial<Record<Body, Rig>> = {};
const now = new Float64Array(SLACK.length);

/** The skeleton that all of them are posed by, one after the other. */
export const sharedRig = (body: Body): Rig => (rigs[body] ??= createRig(measure(body)));

export class RidingPose {
  /** What ./AvatarBatches draws them by, in the axes of the avatar: `RIDING_STRIDE` numbers. */
  readonly joints = new Float32Array(RIDING_STRIDE);
  /** Goes up with each pose. */
  version = 0;
  readonly #was = new Float64Array(SLACK.length).fill(NaN);
  #age = Infinity;
  /** Whether something of theirs moved by itself as they were last posed. Once it has come to rest they are posed once more. */
  #moved = false;

  /**
   * Whether somebody `distance` metres off is to be posed again, `delta` seconds after this was last asked: by how many seconds since they
   * last were, or 0. `yaw` and `pitch` are of the head, from where the body faces. With `moves` something of theirs moves by itself: a
   * gesture, or a hand that is tracked.
   */
  due(mount: Mount, yaw: number, pitch: number, distance: number, moves: boolean, delta: number): number {
    const age = (this.#age += delta);
    if (age < LEAST) return 0;
    const { moves: moved, hands, feet } = mount.design;
    // Wings that beat take along whoever holds on to them.
    moves ||= moved.some(({ joint, driver }) => joint && (joint === hands?.joint || joint === feet?.joint) && (driver === 'time' || driver === 'distance'));
    now.set([mount.turn, mount.slide, mount.load, mount.still, mount.forward / 21.6, mount.rear, yaw, pitch]);
    const farther = Math.max(1, distance / NEAR);
    // Of one who has never been posed nothing is known, and nothing is close to that.
    if (!moves && !this.#moved && now.every((value, i) => Math.abs(value - this.#was[i]) <= SLACK[i] * farther)) return 0;
    this.#was.set(now);
    this.#moved = moves;
    this.#age = 0;
    return Math.min(age, 0.25);
  }

  /** Takes the pose that the rig is in. */
  keep({ skeleton }: Rig): void {
    skeleton.update();
    const from = skeleton.boneMatrices!;
    let at = 0;
    for (let joint = 0; joint < JOINTS.length; joint++) {
      for (let row = 0; row < 3; row++) for (let column = 0; column < 4; column++) this.joints[at++] = from[joint * 16 + column * 4 + row];
    }
    this.version++;
  }
}
