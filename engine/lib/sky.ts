// A dark-site night sky. Bake the upper hemisphere once in display colours.
// Alpha carries just the light of the point stars for scintillation in ../systems/Graphics.ts.
import * as THREE from 'three';

const WIDTH = 4096;
const HEIGHT = WIDTH / 4;
const RAD = 2 * Math.PI / WIDTH;
export const HORIZON = [28 / 255, 37 / 255, 54 / 255] as const;

const bell = (x: number) => Math.exp(-x * x);
const clamp = (x: number) => Math.min(1, Math.max(0, x));

// Periodic noise at several scales. Reuse the field for both the star clouds
// and the foreground dust, sampling different regions at different angles.
function clouds(random: () => number) {
  const size = 512;
  const field = new Float32Array(size * size);
  for (let n = 4; n <= size; n *= 2) {
    const lattice = Float32Array.from({ length: n * n }, () => random() * 2 - 1);
    const strength = (4 / n) ** 0.48;
    for (let y = 0; y < size; y++) {
      const v = y * n / size;
      const a = Math.floor(v) * n;
      const b = (a + n) % lattice.length;
      const f = THREE.MathUtils.smoothstep(v - Math.floor(v), 0, 1);
      for (let x = 0; x < size; x++) {
        const u = x * n / size;
        const i = Math.floor(u);
        const j = (i + 1) % n;
        const t = THREE.MathUtils.smoothstep(u - i, 0, 1);
        field[y * size + x] += strength * (
          (lattice[a + i] * (1 - t) + lattice[a + j] * t) * (1 - f) +
          (lattice[b + i] * (1 - t) + lattice[b + j] * t) * f);
      }
    }
  }
  return (x: number, y: number) => field[(Math.floor(y) & 511) * size + (Math.floor(x) & 511)];
}

export function makeSky(): THREE.DataTexture {
  let seed = 117;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const noise = clouds(random);
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);

  // Tilt the galactic plane into a great circle. 'across' is zero along
  // the band. Work on the sphere so neither the seam nor zenith is visible.
  // Resolve diffuse light at half resolution. Grain and point stars are
  // added at full resolution after the more expensive dust calculations.
  const stride = WIDTH / 2;
  const band = new Float32Array(stride * (HEIGHT / 2 + 1));
  const centre = new Float32Array(band.length);
  const tilt = 0.91;
  const cosTilt = Math.cos(tilt), sinTilt = Math.sin(tilt);
  const east = Float32Array.from({ length: WIDTH }, (_, x) => Math.sin((x - 733) * RAD));
  const north = Float32Array.from({ length: WIDTH }, (_, x) => Math.cos((x - 733) * RAD));
  for (let y = 0; y < HEIGHT; y += 2) {
    const up = Math.sin(y * RAD), radius = Math.cos(y * RAD);
    const fade = THREE.MathUtils.smoothstep(up, 0, 0.18);
    for (let x = 0; x < WIDTH; x += 2) {
      const across = up * cosTilt - east[x] * radius * sinTilt;
      if (Math.abs(across) > 0.56) continue;
      // Put the longitude discontinuity under the horizon, halfway around
      // the great circle from its highest point.
      const along = Math.PI / 2 - Math.atan2(radius * north[x], radius * east[x] * cosTilt + up * sinTilt);
      const u = along * 390, v = across * 650;
      const cloud = noise(u, v);
      const knot = noise(v * 1.7 + 46, u * 2.1);
      const core = bell((along - 0.39) * 2.72);
      // Branching dark lanes break up the brighter inner Milky Way.
      const warp = across + 0.053 * noise(u * 0.76, v * 0.57 + 217) + 0.016 * knot;
      const dust = bell((warp - 0.014) * 26) + 0.72 * bell((warp + 0.068 + cloud * 0.044) * 49);
      const transmission = 1 - clamp(dust * (0.75 + 0.36 * knot)) * 0.92;
      const density = Math.max(0, 0.86 + 0.48 * cloud + 0.23 * knot);
      const light = fade * transmission * density;
      const i = (y * stride + x) / 2;
      band[i] = light * (bell(across * 5.1) * 15 + bell(warp * 11) * 23);
      centre[i] = light * core * (bell((across + 0.025) * 6) * 45 + bell(warp * 15) * 43);
    }
  }

  function sample(field: Float32Array, a: number, b: number, row: number) {
    return (field[a] + field[b] + field[a + row] + field[b + row]) * 0.25;
  }
  for (let y = 0; y < HEIGHT; y++) {
    const up = Math.sin(y * RAD);
    const haze = Math.exp(-up * 6);
    const airglow = bell((up - 0.092) * 14);
    const row = (y >> 1) * stride;
    const next = (y & 1) * stride;
    for (let x = 0; x < WIDTH; x++) {
      const a = row + (x >> 1);
      const b = row + (((x + 1) >> 1) % stride);
      const grain = random();
      const light = 0.78 + grain * 0.38 + (grain > 0.98 ? (grain - 0.98) * 68 : 0);
      const stars = sample(band, a, b, next) * light;
      const core = sample(centre, a, b, next) * light;
      const dither = random() - 0.5;
      const i = (y * WIDTH + x) * 4;
      pixels[i] = 4 + 24 * haze + 3 * airglow + 0.69 * stars + 1.12 * core + dither;
      pixels[i + 1] = 7 + 30 * haze + 6 * airglow + 0.87 * stars + 0.86 * core + dither;
      pixels[i + 2] = 16 + 38 * haze + 3 * airglow + 1.11 * stars + 0.66 * core + dither;
    }
  }

  // A distant inclined disc with a compact nucleus. The apparent width is
  // a few degrees, closer to a dark-sky smudge than a telescopic view.
  function galaxy(x: number, y: number, angle: number, size: number) {
    const sin = Math.sin(angle), cos = Math.cos(angle);
    for (let j = -size; j <= size; j++) {
      for (let i = -size; i <= size; i++) {
        const a = (i * cos + j * sin) / size;
        const b = (j * cos - i * sin) / size;
        const r = Math.sqrt(a * a + 8 * b * b);
        const disc = bell(2.3 * r) * (26 + 9 * noise(i * 5, j * 9));
        const nucleus = 59 * bell(9 * r) + 86 * bell(21 * r);
        const k = ((y + j) * WIDTH + x + i) * 4;
        pixels[k] += disc + nucleus;
        pixels[k + 1] += disc * 1.1 + nucleus * 0.92;
        pixels[k + 2] += disc * 1.34 + nucleus * 0.73;
      }
    }
  }
  galaxy(3235, 244, -0.44, 54);
  galaxy(235, 480, 0.73, 27);

  // Uniform directions on the hemisphere, with a steep falloff in the
  // number of bright stars. Correct their width for equirectangular stretch.
  for (let s = 0; s < 3300; s++) {
    const x = random() * WIDTH, up = random();
    const y = Math.asin(up) / RAD;
    const scale = Math.max(0.025, Math.sqrt(1 - up * up));
    const magnitude = random() ** 5;
    const power = (63 + 225 * magnitude) * THREE.MathUtils.smoothstep(up, 0.018, 0.23);
    const width = 0.52 + magnitude * 0.58;
    const warmth = random();
    const range = magnitude > 0.6 ? 7 : 3;
    for (let j = Math.max(0, Math.floor(y - range)); j < Math.min(HEIGHT, y + range); j++) {
      for (let i = Math.floor(x - range / scale); i < x + range / scale; i++) {
        const dx = (i - x) * scale, dy = j - y;
        const d2 = dx * dx + dy * dy;
        const light = power * (Math.exp(-d2 / (width * width)) + 0.1 * magnitude * Math.exp(-d2 / 11));
        const k = (j * WIDTH + (i & (WIDTH - 1))) * 4;
        pixels[k] += light * (0.72 + 0.32 * warmth);
        pixels[k + 1] += light * 0.93;
        pixels[k + 2] += light * (1.09 - 0.29 * warmth);
        pixels[k + 3] = light;
      }
    }
  }
  const map = new THREE.DataTexture(new Uint8Array(pixels.buffer), WIDTH, HEIGHT);
  map.wrapS = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}
