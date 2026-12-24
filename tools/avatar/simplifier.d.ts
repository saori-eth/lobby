// What ./cut takes of the simplifier that three.js brings along.
declare module 'three/addons/libs/meshopt_simplifier.module.js' {
  export const MeshoptSimplifier: {
    ready: Promise<void>;
    /** Gives the triangles that are left, and how far they are off. */
    simplifyWithAttributes(index: Uint32Array, place: Float32Array, stride: number, attributes: Float32Array, attributeStride: number, weights: number[], locked: Uint8Array | null, count: number, error: number, flags?: string[]): [Uint32Array, number];
  };
}
