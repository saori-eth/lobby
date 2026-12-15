import { sRGBTransferOETF } from 'three/tsl';
import type * as THREE from 'three/webgpu';

/**
 * Linear light as the numbers the screen shows: the sRGB transfer. A material that works out its colour
 * in linear light ends with this, since the renderer converts nothing (see systems/Graphics.ts).
 */
export function display(color: THREE.Node<'vec3'>): THREE.Node<'vec3'> {
  return sRGBTransferOETF(color) as THREE.Node<'vec3'>;
}
