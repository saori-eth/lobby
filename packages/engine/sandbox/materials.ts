// A `mat` item and a `uni` item that passed the gate become a material and a uniform of three's.
//
// The materials are three's own node materials, made with their constructors from the item's plain
// fields: numbers by the wire's MAT_NUMBERS, colours by MAT_COLORS, switches by MAT, textures by
// MAT_MAPS, and the properties that are node tables by MAT_NODES (./nodes.ts builds those). Nothing
// here reads a key the wire does not name for the material's type, so an item cannot set a property
// of a material that is not in those lists, and no string of an item becomes code or shader text.
//
// The page's renderer writes linear colour with no tone mapping, and the interior's pipeline does
// tone mapping and sRGB at its end (./scene.ts), so these are ordinary three materials with nothing
// of that in them.
import * as THREE from 'three/webgpu';
import { clamp, uniform, uniformArray } from 'three/tsl';
import { buildNode, shared, uniformCounts, type Alive, type UniformHandle } from './nodes';
import { MAT, MAT_COLORS, MAT_MAPS, MAT_NODES, MAT_NUMBERS, UNI_SIZE, type Item } from './wire';

export { buildNode };
export type { Alive, UniformHandle };

/**
 * The uniform of a `uni` item: a number or a vector, or `count` of them read by index. `set` copies
 * count x size floats from `values` at `offset`; three sends them to the GPU with the next picture.
 */
export function buildUniform(item: Extract<Item, { k: 'uni' }>): UniformHandle {
  const size = UNI_SIZE[item.type], count = Math.max(1, Math.floor(item.count));
  const one = (): number | THREE.Vector2 | THREE.Vector3 | THREE.Vector4 => size === 1 ? 0 : size === 2 ? new THREE.Vector2() : size === 3 ? new THREE.Vector3() : new THREE.Vector4();
  let handle: UniformHandle;
  if (count === 1) {
    const node = uniform(one() as number);
    handle = { node, set(values, offset) { if (size === 1) node.value = values[offset]; else (node.value as unknown as THREE.Vector3).fromArray(values, offset); } };
  } else {
    const array = Array.from({ length: count }, one);
    const node = uniformArray(array as number[]);
    handle = { node, set(values, offset) { for (let i = 0; i < count; i++) { if (size === 1) array[i] = values[offset + i]; else (array[i] as THREE.Vector3).fromArray(values, offset + i * size); } } };
  }
  uniformCounts.set(handle.node, count);
  if (item.value.length >= count * size) handle.set(item.value, 0);
  return handle;
}

const CLASSES = {
  standard: THREE.MeshStandardNodeMaterial, physical: THREE.MeshPhysicalNodeMaterial, basic: THREE.MeshBasicNodeMaterial,
  points: THREE.PointsNodeMaterial, sprite: THREE.SpriteNodeMaterial, line: THREE.LineBasicNodeMaterial,
} as const;

/**
 * The material of a `mat` item. Throws an Error whose message is for the author if it cannot be
 * built: a texture or a uniform it names is gone, or a table reads one in a way it cannot be read.
 * What only shows when three writes the shader (a type that does not fit) is not found here: the
 * material is built, and fails when it is first drawn.
 */
export function buildMaterial(item: Extract<Item, { k: 'mat' }>, alive: Alive): THREE.Material {
  if (!Object.hasOwn(CLASSES, item.type)) throw new Error(`there is no material of type \`${String(item.type).slice(0, 20)}\``);
  const material = new CLASSES[item.type]();
  // The lists below are the wire's; each key is a name of three's own for this type, so the bag is three's material seen by those names.
  const bag = material as unknown as Record<string, unknown>;
  material.name = String(item.name).slice(0, 100);

  for (const [key, [low, high]] of Object.entries(MAT_NUMBERS[item.type])) {
    if (!Object.hasOwn(item.num, key)) continue;
    const x = item.num[key];
    if (typeof x !== 'number' || !Number.isFinite(x)) continue;
    const v = Math.min(high, Math.max(low, x));
    if (key === 'normalScale') (bag.normalScale as THREE.Vector2).set(v, v); else bag[key] = v;
  }
  for (const key of MAT_COLORS[item.type]) {
    if (!Object.hasOwn(item.colors, key)) continue;
    const c = item.colors[key];
    (bag[key] as THREE.Color).setRGB(c[0], c[1], c[2]);
  }

  const f = item.flags;
  material.transparent = (f & MAT.TRANSPARENT) !== 0;
  material.side = (f & MAT.SIDE_DOUBLE) !== 0 ? THREE.DoubleSide : (f & MAT.SIDE_BACK) !== 0 ? THREE.BackSide : THREE.FrontSide;
  if ((f & MAT.ADDITIVE) !== 0) material.blending = THREE.AdditiveBlending;
  // three's multiply blending is written for colours already multiplied by their alpha.
  else if ((f & MAT.MULTIPLY) !== 0) { material.blending = THREE.MultiplyBlending; material.premultipliedAlpha = true; }
  material.depthWrite = (f & MAT.NO_DEPTH_WRITE) === 0;
  material.depthTest = (f & MAT.NO_DEPTH_TEST) === 0;
  material.vertexColors = (f & MAT.VERTEX_COLORS) !== 0;
  if ((f & MAT.FLAT) !== 0 && 'flatShading' in material) bag.flatShading = true;
  if ((f & MAT.NO_FOG) !== 0) material.fog = false;
  if ((f & MAT.NO_SIZE_ATTENUATION) !== 0 && 'sizeAttenuation' in material) bag.sizeAttenuation = false;

  for (const key of MAT_MAPS[item.type]) {
    if (!Object.hasOwn(item.maps, key)) continue;
    const map = alive.tex(item.maps[key]);
    if (map === undefined) throw new Error(`${key}: texture ${item.maps[key]} is not there`);
    bag[key] = map;
  }

  // One set of nodes for all the material's tables: what two of them say alike is computed once.
  const nodes = shared();
  // Three draws the opaque things in an order of its own: one of them would read a depth that holds some of the others and not the rest.
  if (!material.transparent && Object.values(item.nodes).some((table) => table.some((e) => e.o === 'sceneDepth' || e.o === 'scenePosition'))) throw new Error('a surface that reads sceneDepth or scenePosition must be transparent: set transparent to true');
  // A prepass may read only earlier slots, even after a material is replaced. A depth pass takes a
  // material's positionNode alone, so what that one reads is kept apart (./passes).
  for (const [key, table] of Object.entries(item.nodes)) for (const e of table) {
    // Then what it is on is a window (./scene `windows`).
    if (e.o === 'street') material.userData.street = true;
    if (e.o !== 'passColor' && e.o !== 'passDepth') continue;
    material.userData.lastRead = Math.max(material.userData.lastRead ?? 0, e.v![0]);
    if (key === 'positionNode') material.userData.lastReadByPosition = Math.max(material.userData.lastReadByPosition ?? 0, e.v![0]);
  }
  for (const key of MAT_NODES[item.type]) {
    if (!Object.hasOwn(item.nodes, key)) continue;
    try {
      const node = buildNode(item.nodes[key], alive, 'surface', nodes);
      bag[key] = key === 'depthNode' ? clamp(node as THREE.Node<'float'>, 0, 1) : node;
    } catch (err) { throw new Error(`${key}: ${err instanceof Error ? err.message : String(err)}`); }
  }
  return material;
}
