// The shim's 'three' (see street-shim.mjs): three with its renderer's classes, and the six materials a
// program may make under their plain names, as the sandbox's three has them. Here the plain names are
// the node materials, so that a `colorNode` set on one is drawn.
export * from 'three/webgpu';
export {
  LineBasicNodeMaterial as LineBasicMaterial,
  MeshBasicNodeMaterial as MeshBasicMaterial,
  MeshPhysicalNodeMaterial as MeshPhysicalMaterial,
  MeshStandardNodeMaterial as MeshStandardMaterial,
  PointsNodeMaterial as PointsMaterial,
  SpriteNodeMaterial as SpriteMaterial,
} from 'three/webgpu';
