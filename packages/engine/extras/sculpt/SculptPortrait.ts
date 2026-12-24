// A still of a sculpted avatar, painted without the graphics card: for the sprite that stands for them far off, and for small pictures of them.
import * as THREE from 'three';
import { STILL, type SculptModel } from './SculptModel';
import { posed } from './SculptSkeleton';

/** Each pixel is the mean of so many each way. */
const FINER = 2;
const LIGHT = new THREE.Vector3(0.45, 0.72, -0.55).normalize();
/** Standing there with the arms down. */
const still = (model: SculptModel) => posed(model.frame, ({ bones }) => {
  for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
    bones[`${side}UpperArm`].rotation.z = 1.3 * sign;
    bones[`${side}LowerArm`].rotation.y = -0.2 * sign;
  }
});

/** Paints `model` into `pixels`, turned by `yaw`: see `paintPortrait` in ../avatar/AvatarPortrait, which this is for. `bones` are where each of its bones takes the points of its mesh. */
export function paintSculpt(model: SculptModel, yaw: number, size: number, pixels: Uint8ClampedArray, start: number, stride: number, metres: number, top: number, bones: readonly THREE.Matrix4[] = still(model)): void {
  const { place, normal, spot, bones: which, much, index, part } = model.mesh, count = part.length, wide = size * FINER, scale = wide / metres;
  const turn = new THREE.Matrix4().makeRotationY(yaw).scale(new THREE.Vector3().setScalar(model.frame.scale)), all = bones.map((bone) => turn.clone().multiply(bone).elements), at = new Float32Array(count * 3), light = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const [px, py, pz, nx, ny, nz] = [place[i * 3], place[i * 3 + 1], place[i * 3 + 2], normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]];
    let [x, y, z, u, v, w] = [0, 0, 0, 0, 0, 0];
    for (let k = i * 4; k < i * 4 + 4; k++) {
      const share = much[k] / 255, m = all[which[k]];
      if (!share) continue;
      x += share * (m[0] * px + m[4] * py + m[8] * pz + m[12]);
      y += share * (m[1] * px + m[5] * py + m[9] * pz + m[13]);
      z += share * (m[2] * px + m[6] * py + m[10] * pz + m[14]);
      u += share * (m[0] * nx + m[4] * ny + m[8] * nz);
      v += share * (m[1] * nx + m[5] * ny + m[9] * nz);
      w += share * (m[2] * nx + m[6] * ny + m[10] * nz);
    }
    at[i * 3] = wide / 2 - x * scale;
    at[i * 3 + 1] = (top - y) * scale;
    at[i * 3 + 2] = z * scale;
    light[i] = (u * LIGHT.x + v * LIGHT.y + w * LIGHT.z) / (Math.hypot(u, v, w) || 1);
  }
  const depth = new Float32Array(wide * wide).fill(Infinity), colours = new Uint8Array(wide * wide * 4), { still: paint } = model;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t], index[t + 1], index[t + 2]], [ax, ay, bx, by, cx, cy] = [at[a * 3], at[a * 3 + 1], at[b * 3], at[b * 3 + 1], at[c * 3], at[c * 3 + 1]], area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-6) continue;
    const right = Math.min(wide - 1, Math.max(ax, bx, cx)), bottom = Math.min(wide - 1, Math.max(ay, by, cy)), left = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
    for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy))); y <= bottom; y++) for (let x = left; x <= right; x++) {
      const v = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area, w = ((y - ay) * (bx - ax) - (x - ax) * (by - ay)) / area, u = 1 - v - w;
      if (u < 0 || v < 0 || w < 0) continue;
      const z = at[a * 3 + 2] * u + at[b * 3 + 2] * v + at[c * 3 + 2] * w, to = y * wide + x;
      if (depth[to] <= z) continue;
      depth[to] = z;
      const s = Math.min(STILL - 1, (spot[a * 2] * u + spot[b * 2] * v + spot[c * 2] * w) * STILL) | 0, r = Math.min(STILL - 1, (spot[a * 2 + 1] * u + spot[b * 2 + 1] * v + spot[c * 2 + 1] * w) * STILL) | 0, from = (r * STILL + s) * 4;
      // In two tones, as they are drawn up close, and darker where little light comes.
      const lit = light[a] * u + light[b] * v + light[c] * w > 0.04 ? 1 : 0.78, open = 0.72 + 0.28 * Math.min(1, paint[from + 3] / 150);
      for (let k = 0; k < 3; k++) colours[to * 4 + k] = paint[from + k] * lit * open;
      colours[to * 4 + 3] = 255;
    }
  }
  const share = 1 / (FINER * FINER);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let [red, green, blue, there] = [0, 0, 0, 0];
    for (let i = 0; i < FINER; i++) for (let j = 0; j < FINER; j++) {
      const from = ((y * FINER + i) * wide + x * FINER + j) * 4;
      if (!colours[from + 3]) continue;
      red += colours[from];
      green += colours[from + 1];
      blue += colours[from + 2];
      there++;
    }
    if (!there) continue;
    const to = (start + y * stride + x) * 4;
    pixels[to] = red / there;
    pixels[to + 1] = green / there;
    pixels[to + 2] = blue / there;
    pixels[to + 3] = there * share * 255;
  }
}
