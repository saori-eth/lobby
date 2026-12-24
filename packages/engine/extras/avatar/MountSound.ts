// How mounts sound: an engine and its tyres, made on each page from how the mount moves (./Mount), as nobody sends any
// sound of it. Only those on wheels have one, and only the few nearest are heard.
import * as THREE from 'three';
import type { Mount } from './Mount';

/** How many are heard, and how far, in metres. */
const VOICES = 4;
const HEARD = 70;
/** The speeds, in metres a second, that each gear goes up to. */
const GEARS = [6, 11.5, 22.5];
/** What the engine fires at as it stands and at its fastest, times a second. */
const IDLE = 34;
const FULL = 176;
const LOUD = 0.19;

const { clamp, damp, lerp, smoothstep } = THREE.MathUtils;

/** The gear that `speed` takes for somebody in `gear`. It goes down later than up, so that it does not hunt. */
export function gearAt(speed: number, gear: number): number {
  while (gear < GEARS.length - 1 && speed > GEARS[gear]) gear += 1;
  while (gear > 0 && speed < GEARS[gear - 1] * 0.82) gear -= 1;
  return gear;
}

/** How fast the engine turns at `speed` in `gear`, from 0, as it stands, to 1. */
export const turnsAt = (speed: number, gear: number): number => clamp((speed / GEARS[gear]) * (0.72 + 0.28 * (gear / (GEARS.length - 1))), 0, 1);

class Voice {
  readonly #ctx: AudioContext;
  readonly #sources: AudioScheduledSourceNode[];
  readonly #saw: OscillatorNode;
  readonly #beat: OscillatorNode;
  readonly #tone: BiquadFilterNode;
  readonly #engine: GainNode;
  readonly #tyres: GainNode;
  readonly #squeal: BiquadFilterNode;
  readonly #out: GainNode;
  readonly #side: StereoPannerNode;
  #gear = 0;
  #turns = 0;
  #far = -1;

  constructor(ctx: AudioContext, noise: AudioBuffer, drive: Float32Array<ArrayBuffer>, to: AudioNode) {
    this.#ctx = ctx;
    const gain = (value: number) => {
      const node = ctx.createGain();
      node.gain.value = value;
      return node;
    };
    const filter = (type: BiquadFilterType, frequency: number, q: number) => {
      const node = ctx.createBiquadFilter();
      node.type = type;
      node.frequency.value = frequency;
      node.Q.value = q;
      return node;
    };
    const osc = (type: OscillatorType) => {
      const node = ctx.createOscillator();
      node.type = type;
      return node;
    };
    // Two cylinders: every other beat is a little different, which is the growl of it.
    this.#saw = osc('sawtooth');
    this.#beat = osc('square');
    const shaper = ctx.createWaveShaper();
    shaper.curve = drive;
    this.#tone = filter('lowpass', 300, 0.9);
    this.#engine = gain(0);
    const mixed = gain(1);
    this.#saw.connect(gain(0.6)).connect(mixed);
    this.#beat.connect(gain(0.26)).connect(mixed);
    this.#out = gain(0);
    this.#side = ctx.createStereoPanner();
    mixed.connect(shaper).connect(this.#tone).connect(filter('highpass', 70, 0.7)).connect(this.#engine).connect(this.#out);
    const hiss = ctx.createBufferSource();
    hiss.buffer = noise;
    hiss.loop = true;
    this.#squeal = filter('bandpass', 900, 5);
    this.#tyres = gain(0);
    hiss.connect(this.#squeal).connect(this.#tyres).connect(this.#out);
    this.#out.connect(this.#side).connect(to);
    this.#sources = [this.#saw, this.#beat, hiss];
    for (const source of this.#sources) source.start();
  }

  /** `far` metres off, and `side` from -1, left, to 1. */
  update(mount: Mount, far: number, side: number, delta: number): void {
    const now = this.#ctx.currentTime, set = (param: AudioParam, to: number, soon = 0.04) => param.setTargetAtTime(to, now, soon);
    const speed = Math.abs(mount.forward);
    this.#gear = gearAt(speed, this.#gear);
    // A wheel that slips lets the engine run up.
    this.#turns = damp(this.#turns, clamp(turnsAt(speed, this.#gear) + 0.22 * mount.slip + 0.12 * Math.max(0, mount.load), 0, 1.15), 11, delta);
    // What comes nearer sounds higher.
    const nearing = this.#far < 0 || delta <= 0 ? 0 : clamp((this.#far - far) / delta, -40, 40);
    this.#far = far;
    const beats = lerp(IDLE, FULL, this.#turns) * (343 / (343 - nearing));
    set(this.#saw.frequency, beats);
    set(this.#beat.frequency, beats / 2);
    const throttle = clamp(0.32 + 0.9 * mount.load + 0.3 * mount.kick, 0.08, 1);
    set(this.#tone.frequency, 320 + 1100 * this.#turns + 2600 * throttle * (0.2 + this.#turns));
    set(this.#engine.gain, 0.34 + 0.36 * throttle + 0.2 * this.#turns);
    const rolling = smoothstep(speed, 1, 5);
    set(this.#tyres.gain, 2.6 * mount.slip * mount.slip * Math.max(rolling, 0.4), 0.05);
    set(this.#squeal.frequency, 800 + 32 * speed + 260 * mount.slip);
    set(this.#out.gain, (LOUD * (1 - smoothstep(far, HEARD * 0.6, HEARD))) / Math.max(1, far / 5), 0.06);
    set(this.#side.pan, clamp(side, -0.8, 0.8));
  }

  stop(): void {
    const now = this.#ctx.currentTime;
    this.#out.gain.setTargetAtTime(0, now, 0.05);
    for (const source of this.#sources) source.stop(now + 0.4);
    this.#sources[0].onended = () => this.#side.disconnect();
  }
}

export class MountSound {
  readonly #ctx: AudioContext;
  readonly #to: AudioNode;
  readonly #noise: AudioBuffer;
  readonly #drive: Float32Array<ArrayBuffer>;
  readonly #voices = new Map<Mount, Voice>();

  constructor(ctx: AudioContext, to: AudioNode) {
    this.#ctx = ctx;
    this.#to = to;
    this.#noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const samples = this.#noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    this.#drive = Float32Array.from({ length: 257 }, (_, i) => Math.tanh((i / 128 - 1) * 2.4));
  }

  /** Has the nearest of `mounts` heard from `eye`, and nobody else. Says whether there is any. */
  update(mounts: Iterable<Mount>, eye: THREE.Matrix4, delta: number): boolean {
    inverse.copy(eye).invert();
    const near = [...mounts].filter(({ design }) => design.wheels.length)
      .map((mount) => ({ mount, at: seen.copy(mount.object.position).setY(0.6).applyMatrix4(inverse).clone() }))
      .map(({ mount, at }) => ({ mount, far: at.length(), side: at.x / Math.max(4, at.length()) }))
      .filter(({ far }) => far < HEARD).sort((a, b) => a.far - b.far).slice(0, VOICES);
    for (const [mount, voice] of this.#voices) if (!near.some((one) => one.mount === mount)) {
      voice.stop();
      this.#voices.delete(mount);
    }
    for (const { mount, far, side } of near) {
      let voice = this.#voices.get(mount);
      if (!voice) this.#voices.set(mount, (voice = new Voice(this.#ctx, this.#noise, this.#drive, this.#to)));
      voice.update(mount, far, side, delta);
    }
    return near.length > 0;
  }
}

const seen = new THREE.Vector3();
const inverse = new THREE.Matrix4();
