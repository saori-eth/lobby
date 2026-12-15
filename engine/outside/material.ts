// The one material that paints the outside of every block, and the mesh it paints.
//
// A block's outside is one mesh, which the block's program draws behind the wall and the rule of
// outsides has placed (`PlacedMesh` in ../sandbox/wire): one buffer in the wire shape (crates/mesh),
// every vertex in the block's own frame, whose origin is the corner of the block's box with the
// lowest x and z, on the ground. It is drawn as one mesh over the buffer as it arrived. Nothing is
// copied but by the renderer, once, to the GPU.
//
// The buffer of a mesh of V vertices and T triangles is four sections, one after the other:
//
//   12 V bytes   the positions: three 32-bit floats a vertex, in metres
//    4 V bytes   the normals: three signed bytes a vertex (a part of 127 each), and a fourth byte that
//                is the kind of surface (0 matte, 1 glow)
//    4 V bytes   the paint: red, green and blue as the screen shows them, and the shade (128 leaves
//                the colour alone)
//    6 T bytes   the triangles: three 16-bit numbers of vertices each
//
// Every outside of every block is drawn with this one material, so that the renderer builds its
// shader once and not again for each block that comes into view (see `Graphics.keep` in
// ../systems/Graphics). It lights a surface as the avatar material does (../lib/surface.ts), and it
// draws nothing outside the block's box: a host's content is its own inside its block and nowhere
// else. The rule has already held the mesh to the box its program declares. The cut is made here
// once more, for each pixel, against the box as the node describes it now, so that nothing the page
// is handed, by whatever fault, is ever seen beyond the block (decision 45).

import { Fn, attribute, positionLocal, sRGBTransferEOTF, userData, varying, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { surface } from '../lib/surface';
import { display } from '../lib/display';

/** The bytes of one vertex in the wire shape: a position of three floats, four bytes of normal and kind, four of paint. */
const VERTEX_BYTES = 20;
const POSITION_BYTES = 12;
const NORMAL_BYTES = 4;

/** What a shade byte of the wire shape counts in: 128 leaves the colour alone, so a shade can also brighten. */
const SHADE_ONE = 128;

/**
 * What the material reads of the block it is drawing in, and the bounds of everything drawn in it.
 * A block's mesh carries the one object as its `userData` and the one box and sphere as its
 * geometry's bounds, so a block that is resized changes these and no mesh.
 */
export interface OutsideLook {
  /** The block's size in metres. Nothing is drawn outside 0 to this, in the block's frame. */
  size: THREE.Vector3;
  box: THREE.Box3;
  sphere: THREE.Sphere;
}

/** The look of a block of this size. */
export function outsideLook(x: number, y: number, z: number): OutsideLook {
  return resize({ size: new THREE.Vector3(), box: new THREE.Box3(), sphere: new THREE.Sphere() }, x, y, z);
}

/** Gives a block's look another size: its mesh is cut to the new box from the next frame on. */
export function resize(look: OutsideLook, x: number, y: number, z: number): OutsideLook {
  look.size.set(x, y, z);
  look.box.min.set(0, 0, 0);
  look.box.max.copy(look.size);
  look.box.getBoundingSphere(look.sphere);
  return look;
}

export const outsideMaterial = new THREE.NodeMaterial();
// A writer's ribbons and patches are single sheets, seen from both sides.
outsideMaterial.side = THREE.DoubleSide;
// The scene's fog is laid over what this gives (`fog` is on for a node material).
outsideMaterial.fragmentNode = Fn(() => {
  // The cut. three.js has its own clipping (`ClippingGroup`), which builds a shader for every group;
  // this costs a block that arrives nothing, and is how ../systems/Blocks reads its box too.
  const size = userData('size', 'vec3') as unknown as THREE.Node<'vec3'>;
  positionLocal.lessThan(vec3(0)).any().or(positionLocal.greaterThan(size).any()).discard();

  // The paint's bytes hold the colour as the screen shows it. It is made linear at each vertex, so
  // that what lies between two vertices is mixed in linear light, as an avatar's colours are.
  const paint = attribute('paint', 'vec4');
  // three.js does not say what type a varying has, so it is said here.
  const dye = varying(sRGBTransferEOTF(paint.xyz)) as unknown as THREE.Node<'vec3'>;
  const shade = paint.w.mul(255 / SHADE_ONE);
  // The kind is the fourth byte of the normal, which the renderer reads as a part of 127.
  const kind = attribute('surface', 'vec4').w.mul(127);
  return vec4(display(surface(dye, kind, shade)), 1);
})();

/** A geometry over a buffer in the wire shape, with these bounds. Its attributes are views of the buffer. */
function geometry(buffer: ArrayBuffer, vertices: number, triangles: number, look: OutsideLook): THREE.BufferGeometry {
  const made = new THREE.BufferGeometry();
  made.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buffer, 0, vertices * 3), 3));
  // The normal's bytes are named twice: three.js reads the first three as the normal, and the material
  // the fourth as the kind. It is one attribute, so it goes to the GPU once.
  const facing = new THREE.BufferAttribute(new Int8Array(buffer, vertices * POSITION_BYTES, vertices * 4), 4, true);
  made.setAttribute('normal', facing);
  made.setAttribute('surface', facing);
  const paint = new Uint8Array(buffer, vertices * (POSITION_BYTES + NORMAL_BYTES), vertices * 4);
  made.setAttribute('paint', new THREE.BufferAttribute(paint, 4, true));
  made.setIndex(new THREE.BufferAttribute(new Uint16Array(buffer, vertices * VERTEX_BYTES, triangles * 3), 1));
  // The cut leaves nothing outside the block's box, so the box bounds what is seen of any mesh, and
  // no vertex has to be read to find out.
  made.boundingBox = look.box;
  made.boundingSphere = look.sphere;
  return made;
}

/**
 * The mesh that draws a block's outside: `buffer` is in the wire shape and holds this many vertices
 * and triangles, in the block's frame. The mesh keeps the buffer and copies nothing of it. It belongs
 * in the block's group, which stands at the block's corner.
 */
export function outsideMesh(buffer: ArrayBuffer, vertices: number, triangles: number, look: OutsideLook): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry(buffer, vertices, triangles, look), outsideMaterial);
  mesh.userData = look;
  return mesh;
}

/** Gives up what the renderer made for a block's mesh, and its buffers on the GPU. The material is every block's and stays. */
export function disposeOutside(mesh: THREE.Mesh): void {
  mesh.geometry.dispose();
  mesh.dispose();
}

/** A mesh for `Graphics.keep` (see ../systems/Graphics): one triangle of no block, never shown and never disposed of. */
export function spareOutside(): THREE.Object3D {
  const buffer = new ArrayBuffer(3 * VERTEX_BYTES + 6);
  new Uint16Array(buffer, 3 * VERTEX_BYTES, 3).set([0, 1, 2]);
  return outsideMesh(buffer, 3, 1, outsideLook(1, 1, 1));
}
