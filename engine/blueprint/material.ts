// The one material that paints what stands in every block, and the mesh it paints.
//
// What a blueprint's code builds reaches the page as chunks: for each block a few buffers in the wire
// shape (crates/mesh), every vertex already in the block's own frame, whose origin is the corner of
// the block's box with the lowest x and z, on the ground. A chunk is drawn as one mesh over the
// buffer as it arrived. Nothing is copied but by the renderer, once, to the GPU.
//
// Every chunk of every block is drawn with this one material, so that the renderer builds its shader
// once and not again for each block that comes into view (see `Graphics.keep` in ../systems/Graphics). It lights a
// surface as the avatar material does (../lib/surface.ts), and it draws nothing outside the block's box:
// a host's content is its own inside its block and nowhere else. A manifest is only checked against
// the largest box a block can have, so the cut is made here, for each pixel, against the box as the
// node describes it now.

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
 * Every chunk of a block carries the one object as its `userData` and the one box and sphere as its
 * geometry's bounds, so a block that is resized changes these and no mesh.
 */
export interface ContentLook {
  /** The block's size in metres. Nothing is drawn outside 0 to this, in the block's frame. */
  size: THREE.Vector3;
  box: THREE.Box3;
  sphere: THREE.Sphere;
}

/** The look of a block of this size. */
export function contentLook(x: number, y: number, z: number): ContentLook {
  return resize({ size: new THREE.Vector3(), box: new THREE.Box3(), sphere: new THREE.Sphere() }, x, y, z);
}

/** Gives a block's look another size: its chunks are cut to the new box from the next frame on. */
export function resize(look: ContentLook, x: number, y: number, z: number): ContentLook {
  look.size.set(x, y, z);
  look.box.min.set(0, 0, 0);
  look.box.max.copy(look.size);
  look.box.getBoundingSphere(look.sphere);
  return look;
}

export const contentMaterial = new THREE.NodeMaterial();
// A writer's ribbons and patches are single sheets, seen from both sides.
contentMaterial.side = THREE.DoubleSide;
// The scene's fog is laid over what this gives (`fog` is on for a node material).
contentMaterial.fragmentNode = Fn(() => {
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
function geometry(buffer: ArrayBuffer, vertices: number, triangles: number, look: ContentLook): THREE.BufferGeometry {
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
  // The cut leaves nothing outside the block's box, so the box bounds what is seen of any chunk, and
  // no vertex has to be read to find out.
  made.boundingBox = look.box;
  made.boundingSphere = look.sphere;
  return made;
}

/**
 * The mesh that draws one chunk of a block: `buffer` is in the wire shape and holds this many vertices
 * and triangles, in the block's frame. The mesh keeps the buffer and copies nothing of it. It belongs
 * in the block's group, which stands at the block's corner.
 */
export function chunkMesh(buffer: ArrayBuffer, vertices: number, triangles: number, look: ContentLook): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry(buffer, vertices, triangles, look), contentMaterial);
  mesh.userData = look;
  return mesh;
}

/** Gives up what the renderer made for a chunk's mesh, and its buffers on the GPU. The material is every chunk's and stays. */
export function disposeChunk(mesh: THREE.Mesh): void {
  mesh.geometry.dispose();
  mesh.dispose();
}

/** A chunk for `Graphics.keep` (see ../systems/Graphics): one triangle of no block, never shown and never disposed of. */
export function spareChunk(): THREE.Object3D {
  const buffer = new ArrayBuffer(3 * VERTEX_BYTES + 6);
  new Uint16Array(buffer, 3 * VERTEX_BYTES, 3).set([0, 1, 2]);
  return chunkMesh(buffer, 3, 1, contentLook(1, 1, 1));
}
