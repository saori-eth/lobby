// Smoothing for a peer's poses, which arrive a few times a second.
//
// This is blockspace's PlayerInterpolation (ref/blockspace-engine/src/network/PlayerInterpolation.ts),
// which is Hyperfy's buffered lerp (ref/hyperfy/src/core/extras/BufferedLerpVector3.js) on the
// sender's timeline: keep the recent poses with the time the *sender* gave each, and draw the
// avatar as it was one and a half send intervals ago, between the two poses around that moment.
// Drawing slightly in the past means there is nearly always a later pose to move towards.
//
// Using the sender's times, not the times of arrival, is what keeps the motion even: a pose that
// was sent or delivered late still says when it was true. And the sender says which interval it
// is using (it changes with distance), so the buffer follows it exactly instead of guessing.

/** One pose and the sender's time for it, in seconds. */
interface Sample {
  time: number;
  pose: Float32Array;
}

/** The buffer is this many send intervals long, as in Hyperfy's PlayerRemote (`networkRate * 1.5`). */
const BUFFER_INTERVALS = 1.5;
/** How fast the buffer moves to a new length when the send interval changes, in seconds per second. */
const BUFFER_SLEW = 0.5;
/** How many poses are kept. */
const HISTORY = 32;
/** A sender's interval is taken to be within these, in seconds, whatever it claims. */
const INTERVAL_MIN = 0.02;
const INTERVAL_MAX = 2;

export class PoseInterpolation {
  private samples: Sample[] = [];
  private interval = 0;
  /** How far behind the newest pose's time the avatar is drawn, in seconds. */
  private delay = 0;
  /** This clock minus the sender's, as near as the quickest delivery so far shows. */
  private offset = Infinity;
  /** The sender's time last drawn. It never goes back. */
  private rendered = -Infinity;
  private updated?: number;

  /**
   * A pose arrived. `sent` is the sender's time for it and `interval` the interval it sends at,
   * both in seconds; `now` is this clock, in seconds.
   */
  push(pose: Float32Array, sent: number, interval: number, now: number): void {
    const latest = this.samples.at(-1);
    if (latest && sent < latest.time) return;
    this.interval = Math.min(Math.max(interval, INTERVAL_MIN), INTERVAL_MAX);
    if (!latest) this.delay = this.interval * BUFFER_INTERVALS;
    this.offset = Math.min(this.offset, now - sent);
    if (latest?.time === sent) this.samples.pop();
    this.samples.push({ time: sent, pose });
    if (this.samples.length > HISTORY) this.samples.shift();
  }

  /**
   * The two poses around the moment to draw at `now` (this clock, in seconds) and how far from the
   * first to the second that moment is, from 0 to 1. Nothing until the first pose has arrived.
   */
  sample(now: number): { from: Float32Array; to: Float32Array; alpha: number } | null {
    if (this.samples.length === 0) return null;
    // When the send interval changes, change the buffer's length gradually, and never take the
    // drawn moment back: a sudden change would show as a jump.
    const step = Math.max(0, now - (this.updated ?? now)) * BUFFER_SLEW;
    this.updated = now;
    this.delay += Math.max(-step, Math.min(step, this.interval * BUFFER_INTERVALS - this.delay));
    const renderTime = (this.rendered = Math.max(this.rendered, now - this.offset - this.delay));

    let a = this.samples[0];
    let b = a;
    for (const sample of this.samples) {
      if (sample.time <= renderTime) a = sample;
      b = sample;
      if (sample.time >= renderTime) break;
    }
    const alpha = b.time > a.time ? Math.max(0, Math.min(1, (renderTime - a.time) / (b.time - a.time))) : 1;
    return { from: a.pose, to: b.pose, alpha };
  }
}
