// Dissolve the street on an inward step into the aura. Reveal the inside
// when ready, or the street again if entry fails.
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import { Fn, abs, atan, float, floor, fract, max, min, screenSize, screenUV, sin, smoothstep, time, uint, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl';
import { cellLight, cellSeed } from '../extras/world/distance';
import { HORIZON } from '../extras/world/sky';
import { System } from './System';

// Three pixels across, one mask per row. The percent sign is five across.
const DIGITS = [
  [7, 5, 5, 5, 7], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1],
  [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 2, 2, 2], [7, 5, 7, 5, 7], [7, 5, 7, 1, 7],
];
const PERCENT = [17, 2, 4, 8, 17];

export class ClientEntry extends System {
  readonly #amount = uniform(0);
  readonly #filled = uniform(0);
  readonly #ring = uniform(0);
  readonly #percent = uniform(-1);
  readonly #rows = uniformArray<'uint'>([0, 0, 0, 0, 0], 'uint');
  #host?: string;
  readonly #reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  #quad?: QuadMesh;
  #cut = false;

  /** Zero for a clear view, one when the cells cover the whole picture. */
  get progress(): number {
    return this.#amount.value;
  }

  get reducedMotion(): boolean {
    return this.#reduced.matches;
  }

  start(): void {
    this.world.interiors.on('cut', () => { this.#cut = true; });
  }

  /** The sweep tracks completed work. Leave the last cell
   * for actual entry, including the GPU flush and physics preparation. */
  #completed(host: string): number {
    const { interiors, entities } = this.world;
    const state = interiors.state(host);
    if (state === 'ready') return 0.94;
    const warm = interiors.warmProgress(host);
    if (warm !== undefined) return 0.5 + 0.42 * warm;
    if (state === 'starting') return 0.4;
    const download = interiors.entryDownload;
    if (download === undefined) return entities.blocks.get(host)?.visit === 'visiting' ? 0.06 : 0;
    return 0.12 + 0.23 * download;
  }

  /** How much of the grid has lit up, independent of how far the street has dissolved. */
  get filled(): number {
    return this.#filled.value;
  }

  /** Fade in only for downloads that outlast the dissolve. */
  #download(fraction: number | undefined, delta: number): void {
    const active = fraction !== undefined && fraction < 1 && this.progress === 1;
    this.#ring.value = Math.min(1, Math.max(0, this.#ring.value + delta * (active ? 3 : -4)));
    if (!this.#ring.value || fraction === undefined) return;
    const percent = Math.floor(fraction * 100);
    if (this.#percent.value === percent) return;
    this.#percent.value = percent;
    const digits = String(percent);
    for (let y = 0; y < 5; y++) {
      let bits = 0;
      for (const digit of digits) bits = (bits << 4) | DIGITS[Number(digit)][y];
      // Two blank columns before the sign. Bit zero is blank past the right edge.
      this.#rows.array[y] = ((bits << 7) | PERCENT[y]) << 1;
    }
  }

  #make(): QuadMesh {
    const material = new NodeMaterial();
    material.depthTest = material.depthWrite = false;
    material.transparent = true;
    material.fragmentNode = Fn(() => {
      // Keep square cells centred and in place across changes of pixel ratio.
      const size = max(12, min(screenSize.x, screenSize.y).div(20));
      const face = screenUV.sub(0.5).mul(screenSize).div(size).add(0.5);
      const cell = floor(face);
      const seed = cellSeed(vec3(cell, 1));
      // The edge goes first. Each cell lights up as it disappears, then
      // settles into the horizon colour with a faint pulse during long waits.
      const radius = cell.mul(size).div(screenSize).length();
      const start = smoothstep(0, 0.7, radius).oneMinus().mul(0.38).add(seed.mul(0.34));
      const cover = smoothstep(start, start.add(0.28), this.#amount);
      const pulse = sin(time.mul(1.8).add(seed.mul(25))).mul(0.5).add(0.5);
      const sky = vec3(...HORIZON).mul(pulse.mul(0.25).add(0.21));
      const light = cellLight(face, seed, cover);
      const strength = smoothstep(0.5, 1, cover).oneMinus().add(pulse.pow(4).mul(0.08));
      // Advance across the same grid in whole cells. The existing pulse
      // picks out the lighter squares, with a brighter seam at the leading edge.
      const columns = screenSize.x.div(size);
      const x = cell.x.add(columns.mul(0.5)).clamp(0.5, columns.sub(0.5));
      const behind = this.#filled.mul(columns).sub(x);
      const reached = smoothstep(-0.5, 0.5, behind);
      const front = reached.mul(smoothstep(0, 1.8, behind).oneMinus());
      const visible = smoothstep(0.55, 1, this.#amount);
      const bright = smoothstep(0.2, 1, pulse).mul(0.92).add(0.08);
      const glow = vec3(0.035, 0.3, 0.42).mul(bright).mul(reached.add(front.mul(0.65)));
      const seam = strength.add(front.mul(visible).mul(pulse.mul(0.28).add(0.08)));
      const street = sky.add(light.mul(seam)).add(glow.mul(visible));

      // One tick per downloaded percent, clockwise from noon. A wave of light
      // follows the completed arc without advancing into the unfilled ticks.
      const p = face.sub(0.5);
      const r = p.length();
      const tick = fract(atan(p.x, p.y.negate().add(0.00001)).div(2 * Math.PI).add(1)).mul(100);
      const arc = floor(tick);
      const lit = this.#percent.sub(arc).clamp(0, 1);
      const wave = sin(arc.mul(4 * Math.PI / 100).sub(time.mul(3))).mul(0.5).add(0.5).pow(5);
      const edge = abs(r.sub(3.1));
      const tickWidth = abs(fract(tick).sub(0.5)).mul(0.195);
      const aa = float(0.6).div(size);
      const sdf = max(tickWidth.sub(0.064), edge.sub(0.1).sub(lit.mul(0.09)));
      const marks = smoothstep(aa.negate(), aa, sdf).oneMinus();
      const cyan = vec3(0.04, 0.76, 1);
      const halo = smoothstep(0, 0.72, edge).oneMinus().pow(3).mul(0.18);
      const ring = cyan.mul(marks.mul(0.09).add(marks.add(halo).mul(lit).mul(wave.mul(0.65).add(0.65))));

      // Sample the percentage as little square cells cut from the same grid.
      const half = this.#percent.lessThan(10).select(5, this.#percent.lessThan(100).select(7, 9));
      const pixel = p.mul(4).add(vec2(half, 2.5));
      const row = this.#rows.element(uint(pixel.y.clamp(0, 4)));
      const bit = half.mul(2).sub(floor(pixel.x));
      const ink = float(row.shiftRight(uint(bit.clamp(0, 31))).bitAnd(uint(1)));
      const inset = abs(fract(pixel).sub(0.5));
      const dot = smoothstep(0.37, 0.52, max(inset.x, inset.y)).oneMinus();
      const digits = vec3(0.68, 0.96, 1).mul(ink).mul(dot).mul(abs(p.y).lessThan(0.625).select(1, 0));
      const fade = visible.mul(this.#ring);
      const shade = smoothstep(3.1, 4.5, r).oneMinus().mul(fade).mul(0.85);
      return vec4(street.mul(shade.oneMinus()).add(ring.add(digits).mul(fade)), cover);
    })();
    return new QuadMesh(material);
  }

  // A ready block can jump straight to its arrival. Cover that first frame
  // without making movement or the program wait for an animation.
  commit(): void {
    const { graphics, interiors, delta } = this.world;
    const cut = this.#cut;
    this.#cut = false;
    if (this.reducedMotion) {
      this.#ring.value = 0;
      this.#host = undefined;
      this.#filled.value = 0;
      this.#amount.value = 0;
      return;
    }
    const host = interiors.entering;
    const waiting = host !== undefined;
    if (!waiting || this.#host !== host) this.#ring.value = 0;
    if (waiting) {
      this.#download(interiors.entryDownload, delta);
      if (this.#host !== host) this.#filled.value = 0;
      this.#host = host;
      const target = this.#completed(host);
      this.#filled.value = Math.max(this.filled, Math.min(target, this.filled + delta * 1.8));
    } else if (this.#host && interiors.drawn === this.#host) {
      this.#filled.value = 1;
    }
    if (!cut && !waiting && !this.#amount.value) return;
    this.#amount.value = cut ? 1 : Math.min(1, Math.max(0, this.#amount.value + delta * (waiting ? 2 : -2.5)));
    if (!this.#amount.value) {
      this.#host = undefined;
      this.#filled.value = 0;
      return;
    }
    if (graphics.hidden) return;
    const { renderer } = graphics;
    const clear = renderer.autoClear;
    try {
      renderer.autoClear = false;
      (this.#quad ??= this.#make()).render(renderer);
    } finally {
      renderer.autoClear = clear;
    }
  }
}

declare module '../World' {
  interface Systems { entry: ClientEntry }
}
