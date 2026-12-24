// A still for the agent, the tablet and the distant sprite. Rasterize the same skin
// with arms down. No second renderer, GPU readback or image supplied by a peer.
import * as THREE from 'three';
import { JOINT, measure } from './AvatarSkeleton';
import type { Design } from './AvatarDesign';
import { paintSculpt } from '../sculpt/SculptPortrait';

export const PORTRAIT_METRES = 2.4;
export const PORTRAIT_TOP = 2.25;
const rest = measure().joints;

/** With `map` the colours of its corners are where on that picture they are (./MountModel). */
type Drawn = Pick<Design, 'geometry' | 'scale' | 'body' | 'sculpt'> & { map?: ImageData };

/** `metres` is how much of it is in the picture, and `top` how high its upper edge is. */
export function portrait(design: Drawn, yaw = 0, size = 256, metres = PORTRAIT_METRES, top = PORTRAIT_TOP): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(size, size);
  paintPortrait(design, yaw, size, image.data, 0, size, metres, top);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export async function png(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
  if (!blob) throw new Error('Could not save the preview.');
  return new Uint8Array(await blob.arrayBuffer());
}

// The sprite atlas writes into an existing tile, bottom row first. This avoids
// a canvas allocation and a canvas-to-canvas transfer for every new drawing.
export function paintPortrait(design: Drawn, yaw: number, size: number, pixels: Uint8ClampedArray,
  start = 0, stride = size, metres = PORTRAIT_METRES, top = PORTRAIT_TOP, bones?: readonly THREE.Matrix4[]): void {
  if (design.sculpt) return paintSculpt(design.sculpt, yaw, size, pixels, start, stride, metres, top, bones);
  const depth = new Float32Array(size * size).fill(Infinity);
  const { attributes: { position, skinIndex, dye }, index } = design.geometry;
  const turn = new THREE.Matrix4().makeRotationY(yaw);
  turn.scale(design.scale);
  const arms = [JOINT.leftUpperArm, JOINT.rightUpperArm].map((joint, i) => {
    const pivot = rest[joint];
    return turn.clone().multiply(new THREE.Matrix4().makeTranslation(pivot))
      .multiply(new THREE.Matrix4().makeRotationZ(i ? -1.36 : 1.36))
      .multiply(new THREE.Matrix4().makeTranslation(pivot.clone().negate()));
  });
  const posed = bones?.map(bone => turn.clone().multiply(bone));
  const scale = size / metres;
  const points = Array.from({ length: position.count }, (_, i) => {
    const joint = skinIndex.getX(i);
    const arm = design.body !== 'quadruped' && joint >= JOINT.leftUpperArm && joint <= JOINT.rightHand;
    const p = new THREE.Vector3().fromBufferAttribute(position, i)
      .applyMatrix4(posed?.[joint] ?? (arm ? arms[Number(joint >= JOINT.rightUpperArm)] : turn));
    return p.set(size / 2 - p.x * scale, (top - p.y) * scale, p.z * scale);
  });
  const normal = new THREE.Vector3(), edge = new THREE.Vector3(), color = new THREE.Color();
  for (let i = 0; i < index!.count; i += 3) {
    const a = points[index!.getX(i)], b = points[index!.getX(i + 1)], c = points[index!.getX(i + 2)];
    normal.subVectors(b, a).cross(edge.subVectors(c, a));
    const area = normal.z;
    if (Math.abs(area) < 1e-6) continue;
    normal.normalize().multiplyScalar(area > 0 ? -1 : 1);
    const light = Math.max(0, -0.4 * normal.x - 0.74 * normal.y - 0.54 * normal.z);
    color.fromBufferAttribute(dye, index!.getX(i)).multiplyScalar(0.43 + 0.67 * light).convertLinearToSRGB();
    const spots = design.map && [0, 1, 2].map((k) => [dye.getX(index!.getX(i + k)), dye.getY(index!.getX(i + k))]), dim = (0.43 + 0.67 * light) ** 0.45;
    const right = Math.min(size - 1, Math.max(a.x, b.x, c.x));
    const bottom = Math.min(size - 1, Math.max(a.y, b.y, c.y));
    const left = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)));
    for (let y = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y))); y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const u = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / area;
        const v = ((y - a.y) * (b.x - a.x) - (x - a.x) * (b.y - a.y)) / area;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const z = a.z + u * (b.z - a.z) + v * (c.z - a.z);
        const at = y * size + x;
        if (depth[at] <= z) continue;
        depth[at] = z;
        const dest = (start + y * stride + x) * 4;
        if (spots) {
          const { data, width, height } = design.map!, [across, down] = [0, 1].map((k) => spots[0][k] + u * (spots[1][k] - spots[0][k]) + v * (spots[2][k] - spots[0][k]));
          const from = (Math.min(height - 1, Math.floor(down * height)) * width + Math.min(width - 1, Math.floor(across * width))) * 4;
          for (let k = 0; k < 3; k++) pixels[dest + k] = data[from + k] * dim;
          pixels[dest + 3] = 255;
          continue;
        }
        pixels[dest] = color.r * 255;
        pixels[dest + 1] = color.g * 255;
        pixels[dest + 2] = color.b * 255;
        pixels[dest + 3] = 255;
      }
    }
  }
}
