// The page's mirror of a block's program: items and states that passed the gate become three objects.
//
// The program builds a three.js scene inside its sandbox (./inside). What it builds crosses as the
// plain data of ./wire.ts, the gate (./gate.ts) checks every message, and what passed is handed to
// this file on the page's main thread. Here each item becomes an object of the page's own three:
// a BufferGeometry, a texture, a material (through ./materials.ts), a mesh, a light. The page's
// renderer draws them with the visitor's camera (./scene.ts).
//
// Everything is made with three's constructors from numbers and typed arrays. Never with three's
// loaders, which fetch whatever URLs their data names.
//
// THE SHAPE OF IT. All drawn things and lights are direct children of `root` (or of `envRoot`, for
// the things the environment is photographed from). A state's matrix for a slot is the thing's whole
// placement in the block's frame, and is written as its local matrix: whoever places `root` places
// the block. The two roots are ordinary groups, placed as any object is; the things under them take
// their matrices from states only.
//
// REPLACING. An item with the id of a live thing replaces it everywhere it is used:
//   a texture of the same size and format is written into the texture that is there, so the
//     materials that read it need no rebuilding (a canvas redrawn, a data texture animated);
//   any other texture, and a uniform, are made anew and every material that read the old one is
//     built again from its item, and so is every list of compute steps that read the uniform;
//   a storage buffer is written into the buffer that is there (the gate lets only one of the same
//     type and count through), so what reads and writes it needs no rebuilding;
//   the compute steps are replaced by those of the next `compute` item (./compute.ts says when);
//   an emitter is made anew (./emitters.ts), and its emits that waited are let go;
//   a geometry or a material is made anew and swapped in on every object that uses it;
//   an object is made anew in its slot; a light is changed in place unless its kind or its shadow's
//     presence or size changed.
// SOLIDS. An object that carries OBJ.SOLID (a mesh or an instanced mesh: the gate lets no other have it)
// stands in the way of people while it is visible (./wire, rule 14). The mirror keeps those that do in
// `solids`, by the object's id, with the belt its item carried, and raises `solidsVersion` whenever one
// comes or goes (made, dropped, shown, hidden) or what it stands as changes (its geometry, an attribute
// of it, its instances' matrices): not when it only moves. Whoever copies them into a world of its own
// reads the objects themselves.
//
// What is replaced or dropped is disposed, which frees its GPU memory. Dropping a thing that
// something else still uses leaves that other thing in place: an object whose geometry or material
// went is hidden, a material whose texture went keeps drawing what it holds until it is next built.
// The sandbox drops users first, so neither happens with the runtime of ./inside.
//
// TRUST. The gate has checked shapes, ranges and limits, and this file does not check them again.
// It does not throw on an item that names something dropped a moment ago: it reports and skips.
import * as THREE from 'three/webgpu';
import type { Alive, UniformHandle } from './materials';
import { buildBuffer, createComputing, type Computing, type GpuBuffer } from './compute';
import { softShadow } from './lens';
import { LIGHT, OBJ, SHADOW, type Item, type ReportKind, type State } from './wire';

type MatItem = Extract<Item, { k: 'mat' }>;
type UniItem = Extract<Item, { k: 'uni' }>;
type TexItem = Extract<Item, { k: 'tex' }>;
type GeomItem = Extract<Item, { k: 'geom' }>;
type ObjItem = Extract<Item, { k: 'obj' }>;
type LightItem = Extract<Item, { k: 'light' }>;
type BufItem = Extract<Item, { k: 'buf' }>;

/** What the mirror is given: how materials and uniforms are made, what the scene provides, and where the rest goes. */
export interface MirrorDeps {
  buildMaterial: (item: MatItem, alive: Alive) => THREE.Material;
  buildUniform: (item: UniItem) => UniformHandle;
  /** The parts of Alive the scene provides. */
  special: Omit<Alive, 'tex' | 'uni' | 'buf'>;
  /** Items the mirror does not make itself: 'world', 'sound', 'voice', 'panel', 'panelset', and drops of those. */
  other(item: Item): void;
  report(kind: ReportKind, about: number, message: string): void;
}

/** One block's mirrored scene. */
export interface Mirror {
  /** Everything drawn and every light, in the block's frame. Objects that carry OBJ.ENV are under envRoot instead. */
  readonly root: THREE.Group;
  readonly envRoot: THREE.Group;
  readonly alive: Alive;
  /** The block's compute steps, which the scene compiles and runs before each picture of the interior. */
  readonly compute: Computing;
  apply(items: Item[]): void;
  applyState(state: State): void;
  /** The materials made since this was last called, for the warm pass. */
  takeNewMaterials(): THREE.Material[];
  /** Rises whenever a light was made, dropped or changed its shadow: three rebuilds every material then. */
  readonly lightsVersion: number;
  /** The objects that stand in the way of people now (OBJ.SOLID, visible), by the object's id (SOLIDS, above). */
  readonly solids: ReadonlyMap<number, MirroredSolid>;
  /** Rises whenever an entry of `solids` comes, goes, or changes its geometry, instances or belt; not when one only moves. */
  readonly solidsVersion: number;
  /**
   * Where the panel `id` stands (the wire's rule 13): an empty object in its slot, under `root`, that states move and
   * hide as any object. What the panel shows is not the mirror's: its items go to `other`.
   */
  panel(id: number): THREE.Object3D | undefined;
  dispose(): void;
}

/** A solid of the mirror: the page's own object, and the speed it carries whoever stands on it with, or null. */
export interface MirroredSolid {
  readonly object: THREE.Mesh | THREE.InstancedMesh;
  readonly belt: readonly [number, number, number] | null;
}

interface Geom { g: THREE.BufferGeometry; instanceMatrix: THREE.InstancedBufferAttribute | null; instanceColor: THREE.InstancedBufferAttribute | null }
interface Tex { t: THREE.Texture; item: TexItem }
interface Mat { m: THREE.Material; item: MatItem; texs: Set<number>; unis: Set<number> }
interface Obj { o: THREE.Object3D; item: ObjItem }
interface Light { l: THREE.Light; item: LightItem }
interface Buf { b: GpuBuffer; item: BufItem }

const WRAP = { repeat: THREE.RepeatWrapping, clamp: THREE.ClampToEdgeWrapping, mirror: THREE.MirroredRepeatWrapping } as const;
const FORMAT = {
  rg8: [THREE.RGFormat, THREE.UnsignedByteType],
  rgba8: [THREE.RGBAFormat, THREE.UnsignedByteType], r8: [THREE.RedFormat, THREE.UnsignedByteType],
  rgba16f: [THREE.RGBAFormat, THREE.HalfFloatType], rgba32f: [THREE.RGBAFormat, THREE.FloatType],
} as const;

/** Makes the mirror of one block. Add `root` and `envRoot` to scenes of the page's own; call dispose() when the visit ends. */
export function createMirror(deps: MirrorDeps): Mirror {
  const root = new THREE.Group();
  const envRoot = new THREE.Group();
  root.name = 'block'; envRoot.name = 'block environment';

  const geoms = new Map<number, Geom>();
  const texs = new Map<number, Tex>();
  const unis = new Map<number, UniformHandle>();
  const mats = new Map<number, Mat>();
  const objs = new Map<number, Obj>();
  const lights = new Map<number, Light>();
  const bufs = new Map<number, Buf>();
  /** The object or light of each slot, for the matrices of a state. */
  const bySlot: (THREE.Object3D | undefined)[] = [];
  let fresh: THREE.Material[] = [];
  let lightsVersion = 0;
  /** The objects whose item says SOLID, by the object, with their id and what `solids` holds of them while they are visible. */
  const solidItems = new Map<THREE.Object3D, { id: number; solid: MirroredSolid }>();
  const solids = new Map<number, MirroredSolid>();
  let solidsVersion = 0;

  /** Puts an object that may be solid into `solids` or takes it out, as it is visible now. */
  function standing(o: THREE.Object3D): void {
    const known = solidItems.get(o);
    if (!known) return;
    const stands = o.visible;
    if (stands === solids.has(known.id)) return;
    if (stands) solids.set(known.id, known.solid);
    else solids.delete(known.id);
    solidsVersion++;
  }

  /** What an object that is solid stands as changed: its geometry, an attribute of it, its instances. */
  function solidChanged(o: THREE.Object3D): void {
    const known = solidItems.get(o);
    if (known && solids.has(known.id)) solidsVersion++;
  }

  const alive: Alive = { tex: (id) => texs.get(id)?.t, uni: (id) => unis.get(id), buf: (id) => bufs.get(id)?.b.handle, ...deps.special };
  const computing = createComputing(alive, deps.report);

  // ------------------------------------------------------------------------------------------
  // Geometries
  // ------------------------------------------------------------------------------------------

  function makeGeometry(item: GeomItem): Geom {
    const g = new THREE.BufferGeometry();
    const made: Geom = { g, instanceMatrix: null, instanceColor: null };
    for (const name of Object.keys(item.attrs)) {
      const at = item.attrs[name];
      if (at.inst) {
        const attribute = new THREE.InstancedBufferAttribute(at.a, at.n, at.norm);
        // An instanced mesh's own two are three's InstancedMesh's to hold; any other is read by the material's nodes from the geometry.
        if (name === 'instanceMatrix') { attribute.setUsage(THREE.DynamicDrawUsage); made.instanceMatrix = attribute; }
        else if (name === 'instanceColor') made.instanceColor = attribute;
        else g.setAttribute(name, attribute);
      } else g.setAttribute(name, new THREE.BufferAttribute(at.a, at.n, at.norm));
    }
    if (item.index) g.setIndex(new THREE.BufferAttribute(item.index, 1));
    if (item.range) g.setDrawRange(item.range[0], item.range[1]);
    const [x, y, z, radius] = item.sphere;
    // A radius that is not a size means "never cull": three culls nothing against an endless sphere.
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), Number.isFinite(radius) && radius >= 0 ? radius : Infinity);
    return made;
  }

  // ------------------------------------------------------------------------------------------
  // Textures
  // ------------------------------------------------------------------------------------------

  function settings(t: THREE.Texture, item: TexItem): void {
    // Floats are not filtered on every device: they are read as they are.
    const plain = item.format === 'rgba32f';
    t.wrapS = WRAP[item.wrap[0]]; t.wrapT = WRAP[item.wrap[1]];
    t.generateMipmaps = item.mips && !plain;
    t.minFilter = plain || item.filter[0] === 'nearest' ? THREE.NearestFilter : item.filter[0] === 'mip' && item.mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    t.magFilter = plain || item.filter[1] === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter;
    t.anisotropy = item.aniso;
    t.colorSpace = item.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.flipY = item.flip;
    t.repeat.set(item.repeat[0], item.repeat[1]); t.offset.set(item.offset[0], item.offset[1]);
    t.needsUpdate = true;
  }

  function makeTexture(item: TexItem): THREE.Texture {
    let t: THREE.Texture;
    if (item.bitmap) t = new THREE.Texture(item.bitmap);
    else if (item.layers) {
      t = new THREE.DataArrayTexture(item.data, item.w, item.h, item.layers);
      [t.format, t.type] = FORMAT[item.format];
    } else { const [format, type] = FORMAT[item.format]; t = new THREE.DataTexture(item.data, item.w, item.h, format, type); }
    settings(t, item);
    return t;
  }

  /** Lets go of a texture and of the picture it held. */
  function freeTexture(t: THREE.Texture): void {
    const image = t.image as unknown;
    t.dispose();
    if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close();
  }

  function applyTexture(item: TexItem): void {
    const old = texs.get(item.id);
    if (old && old.item.layers === item.layers && old.item.w === item.w && old.item.h === item.h && old.item.format === item.format && (old.item.bitmap === null) === (item.bitmap === null) && old.item.mips === item.mips) {
      // The same kind of picture: written into the texture the materials already read.
      const t = old.t;
      if (item.bitmap) { const before = t.image as unknown; t.image = item.bitmap; if (before instanceof ImageBitmap) before.close(); }
      else (t.image as { data: unknown }).data = item.data;
      settings(t, item);
      old.item = item;
      return;
    }
    texs.set(item.id, { t: makeTexture(item), item });
    if (old) { rebuildUsers('texs', item.id); freeTexture(old.t); }
  }

  // ------------------------------------------------------------------------------------------
  // Materials
  // ------------------------------------------------------------------------------------------

  /** The plain magenta of a material the page refused, of the class its kind of object needs. */
  function magenta(type: MatItem['type']): THREE.Material {
    const color = 0xff00ff;
    if (type === 'sprite') return new THREE.SpriteNodeMaterial({ color });
    if (type === 'points') return new THREE.PointsNodeMaterial({ color });
    if (type === 'line') return new THREE.LineBasicNodeMaterial({ color });
    return new THREE.MeshBasicNodeMaterial({ color });
  }

  function makeMaterial(item: MatItem): Mat {
    const made: Mat = { m: null as unknown as THREE.Material, item, texs: new Set(), unis: new Set() };
    // What the build reads is remembered, so that the material is built again when one of them is replaced.
    const watching: Alive = {
      ...alive,
      tex: (id) => { made.texs.add(id); return alive.tex(id); },
      uni: (id) => { made.unis.add(id); return alive.uni(id); },
    };
    try { made.m = deps.buildMaterial(item, watching); }
    catch (error) {
      deps.report('material-refused', item.id, error instanceof Error ? error.message : String(error));
      made.m = magenta(item.type);
    }
    fresh.push(made.m);
    return made;
  }

  function applyMaterial(item: MatItem): void {
    const old = mats.get(item.id);
    const made = makeMaterial(item);
    mats.set(item.id, made);
    if (!old) return;
    for (const { o } of objs.values()) { const drawn = o as THREE.Mesh; if (drawn.material === old.m) drawn.material = made.m; }
    fresh = fresh.filter((m) => m !== old.m);
    old.m.dispose();
  }

  /** Builds again every material that read a texture or a uniform that was replaced. */
  function rebuildUsers(kind: 'texs' | 'unis', id: number): void {
    for (const mat of [...mats.values()]) if (mat[kind].has(id)) applyMaterial(mat.item);
  }

  // ------------------------------------------------------------------------------------------
  // Storage buffers
  // ------------------------------------------------------------------------------------------

  function applyBuffer(item: BufItem): void {
    const old = bufs.get(item.id);
    if (!old) { bufs.set(item.id, { b: buildBuffer(item), item }); return; }
    // The same buffer with new contents: whatever reads or writes it reads the same GPU buffer. They wait
    // for the steps to run once that came before them and use it (./compute.ts).
    if (old.item.type === item.type && old.item.count === item.count) { computing.write(item.id, old.b, item.value); old.item = item; return; }
    deps.report('not-mirrored', item.id, `buffer ${item.id} was sent again as ${item.count} of ${item.type}, and it holds ${old.item.count} of ${old.item.type}: drop it first`);
  }

  // ------------------------------------------------------------------------------------------
  // Objects
  // ------------------------------------------------------------------------------------------

  function place(o: THREE.Object3D, slot: number, before: THREE.Object3D | undefined): void {
    o.matrixAutoUpdate = false;
    if (before) o.matrix.copy(before.matrix);
    o.matrixWorldNeedsUpdate = true;
    bySlot[slot] = o;
  }

  /** Where each panel stands, by id. */
  const panels = new Map<number, { o: THREE.Object3D; slot: number }>();

  function removePanel(id: number): void {
    const old = panels.get(id);
    if (!old) return;
    old.o.removeFromParent();
    if (bySlot[old.slot] === old.o) bySlot[old.slot] = undefined;
    panels.delete(id);
  }

  function applyPanel(item: Extract<Item, { k: 'panel' }>): void {
    const before = bySlot[item.slot];
    removePanel(item.id);
    const o = new THREE.Object3D();
    o.name = 'panel';
    place(o, item.slot, before && !(before as THREE.Light).isLight ? before : undefined);
    root.add(o);
    panels.set(item.id, { o, slot: item.slot });
  }

  function removeObject(id: number): void {
    const old = objs.get(id);
    if (!old) return;
    old.o.removeFromParent();
    if (bySlot[old.item.slot] === old.o) bySlot[old.item.slot] = undefined;
    (old.o as Partial<THREE.InstancedMesh>).dispose?.();
    objs.delete(id);
    if (solidItems.delete(old.o) && solids.delete(id)) solidsVersion++;
  }

  function applyObject(item: ObjItem): void {
    const before = bySlot[item.slot];
    removeObject(item.id);
    const mat = mats.get(item.mat);
    const geom = item.kind === 'sprite' ? undefined : geoms.get(item.geom);
    if (!mat || (item.kind !== 'sprite' && !geom)) {
      deps.report('not-mirrored', item.id, `object '${item.name}' names a ${mat ? 'geometry' : 'material'} that is not there`);
      return;
    }
    let o: THREE.Object3D;
    if (item.kind === 'sprite') o = new THREE.Sprite(mat.m as THREE.SpriteNodeMaterial);
    else if (item.kind === 'points') o = new THREE.Points(geom!.g, mat.m);
    else if (item.kind === 'line') o = new THREE.Line(geom!.g, mat.m);
    else if (item.kind === 'segments') o = new THREE.LineSegments(geom!.g, mat.m);
    else if (item.kind === 'inst' && geom!.instanceMatrix) {
      // Made with no instances of its own, then given the matrices the geometry came with.
      const mesh = new THREE.InstancedMesh(geom!.g, mat.m, 0);
      mesh.instanceMatrix = geom!.instanceMatrix;
      mesh.instanceColor = geom!.instanceColor;
      mesh.count = Math.min(item.count, geom!.instanceMatrix.count);
      mesh.boundingSphere = geom!.g.boundingSphere;
      o = mesh;
    } else o = new THREE.Mesh(geom!.g, mat.m);
    o.name = item.name;
    o.visible = (item.flags & OBJ.VISIBLE) !== 0;
    o.castShadow = (item.flags & OBJ.CAST_SHADOW) !== 0;
    o.receiveShadow = (item.flags & OBJ.RECEIVE_SHADOW) !== 0;
    o.frustumCulled = (item.flags & OBJ.NEVER_CULL) === 0;
    o.renderOrder = item.order;
    o.layers.set(item.pass ?? 0);
    place(o, item.slot, before && !(before as THREE.Light).isLight ? before : undefined);
    ((item.flags & OBJ.ENV) !== 0 ? envRoot : root).add(o);
    objs.set(item.id, { o, item });
    if ((item.flags & OBJ.SOLID) !== 0 && (o as THREE.Mesh).isMesh) {
      solidItems.set(o, { id: item.id, solid: Object.freeze({ object: o as THREE.Mesh | THREE.InstancedMesh, belt: item.belt ? Object.freeze([item.belt[0], item.belt[1], item.belt[2]] as const) : null }) });
      standing(o);
    }
  }

  // ------------------------------------------------------------------------------------------
  // Lights
  // ------------------------------------------------------------------------------------------

  type Shadowed = THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight;

  function tune(l: THREE.Light, item: LightItem): void {
    l.color.setRGB(item.color[0], item.color[1], item.color[2]);
    l.intensity = item.num[LIGHT.INTENSITY];
    if (item.kind === 'hemisphere') (l as THREE.HemisphereLight).groundColor.setRGB(item.ground[0], item.ground[1], item.ground[2]);
    if (item.kind === 'point' || item.kind === 'spot') { (l as THREE.PointLight).distance = item.num[LIGHT.DISTANCE]; (l as THREE.PointLight).decay = item.num[LIGHT.DECAY]; }
    if (item.kind === 'spot') { (l as THREE.SpotLight).angle = item.num[LIGHT.ANGLE]; (l as THREE.SpotLight).penumbra = item.num[LIGHT.PENUMBRA]; }
    const s = item.shadow;
    l.castShadow = s !== null;
    if (s === null) return;
    const shadow = (l as Shadowed).shadow;
    shadow.mapSize.set(s[SHADOW.SIDE], s[SHADOW.SIDE]);
    shadow.bias = s[SHADOW.BIAS]; shadow.normalBias = s[SHADOW.NORMAL_BIAS]; shadow.radius = s[SHADOW.RADIUS];
    const camera = shadow.camera as THREE.OrthographicCamera;
    camera.near = s[SHADOW.NEAR]; camera.far = s[SHADOW.FAR];
    if (item.kind === 'directional') { camera.left = s[SHADOW.LEFT]; camera.right = s[SHADOW.RIGHT]; camera.top = s[SHADOW.TOP]; camera.bottom = s[SHADOW.BOTTOM]; }
    camera.updateProjectionMatrix();
  }

  function applyLight(item: LightItem): void {
    const old = lights.get(item.id);
    const sameShadow = old && (old.item.shadow === null) === (item.shadow === null) && (item.shadow === null || old.item.shadow![SHADOW.SIDE] === item.shadow[SHADOW.SIDE]);
    if (old && old.item.kind === item.kind && old.item.slot === item.slot && sameShadow) { tune(old.l, item); old.item = item; return; }
    const before = old ? old.l : undefined;
    if (old) removeLight(item.id);
    let l: THREE.Light;
    if (item.kind === 'ambient') l = new THREE.AmbientLight();
    else if (item.kind === 'hemisphere') l = new THREE.HemisphereLight();
    else if (item.kind === 'point') l = new THREE.PointLight();
    else {
      // The wire's rule: -Z points where the light shines. three aims at a target, so the target rides one metre along -Z.
      const aimed = item.kind === 'spot' ? new THREE.SpotLight() : new THREE.DirectionalLight();
      (aimed.shadow as unknown as { filterNode: unknown }).filterNode = softShadow;
      aimed.add(aimed.target);
      aimed.target.position.set(0, 0, -1);
      l = aimed;
    }
    tune(l, item);
    if (before) l.visible = before.visible;
    place(l, item.slot, before);
    root.add(l);
    lights.set(item.id, { l, item });
    lightsVersion++;
  }

  function removeLight(id: number): void {
    const old = lights.get(id);
    if (!old) return;
    old.l.removeFromParent();
    if (bySlot[old.item.slot] === old.l) bySlot[old.item.slot] = undefined;
    old.l.dispose();
    lights.delete(id);
    lightsVersion++;
  }

  // ------------------------------------------------------------------------------------------
  // Items and states
  // ------------------------------------------------------------------------------------------

  function drop(what: Extract<Item, { k: 'drop' }>['what'], id: number): void {
    if (what === 'obj') removeObject(id);
    else if (what === 'light') removeLight(id);
    else if (what === 'geom') {
      const old = geoms.get(id);
      if (!old) return;
      geoms.delete(id);
      for (const { o } of objs.values()) if ((o as THREE.Mesh).geometry === old.g) { o.visible = false; standing(o); }
      old.g.dispose();
    } else if (what === 'mat') {
      const old = mats.get(id);
      if (!old) return;
      mats.delete(id);
      for (const { o } of objs.values()) if ((o as THREE.Mesh).material === old.m) { o.visible = false; standing(o); }
      fresh = fresh.filter((m) => m !== old.m);
      old.m.dispose();
    } else if (what === 'tex') {
      const old = texs.get(id);
      if (!old) return;
      texs.delete(id);
      freeTexture(old.t);
    } else if (what === 'uni') unis.delete(id);
    else if (what === 'buf') {
      const old = bufs.get(id);
      if (!old) return;
      bufs.delete(id);
      computing.forgetBuffer(id);
      old.b.dispose();
    } else if (what === 'emitter') computing.dropEmitter(id);
  }

  function apply(items: Item[]): void {
    for (const item of items) {
      switch (item.k) {
        case 'geom': {
          const old = geoms.get(item.id);
          const made = makeGeometry(item);
          geoms.set(item.id, made);
          if (old) {
            for (const { o } of objs.values()) {
              const mesh = o as THREE.InstancedMesh;
              if (mesh.geometry !== old.g) continue;
              mesh.geometry = made.g;
              if (mesh.isInstancedMesh && made.instanceMatrix) { mesh.instanceMatrix = made.instanceMatrix; mesh.instanceColor = made.instanceColor; mesh.count = Math.min(mesh.count, made.instanceMatrix.count); mesh.boundingSphere = made.g.boundingSphere; }
              solidChanged(mesh);
            }
            old.g.dispose();
          }
          break;
        }
        case 'tex': applyTexture(item); break;
        case 'uni': {
          const had = unis.has(item.id);
          unis.set(item.id, deps.buildUniform(item));
          if (had) { rebuildUsers('unis', item.id); computing.uniformReplaced(item.id); }
          break;
        }
        case 'buf': applyBuffer(item); break;
        case 'compute': computing.set(item); break;
        case 'emitter': computing.emitter(item); break;
        case 'emit': computing.emit(item); break;
        case 'mat': applyMaterial(item); break;
        case 'obj': applyObject(item); break;
        case 'light': applyLight(item); break;
        case 'panel': applyPanel(item); deps.other(item); break;
        case 'drop':
          if (item.what === 'panel') { for (const id of item.ids) removePanel(id); deps.other(item); }
          else if (item.what === 'sound' || item.what === 'voice') deps.other(item);
          else for (const id of item.ids) drop(item.what, id);
          break;
        default: deps.other(item);
      }
    }
  }

  function applyState(state: State): void {
    const { slots, m, inst, im, vis, uni, uv } = state;
    for (let i = 0; i < slots.length; i++) {
      const o = bySlot[slots[i]];
      if (!o) continue;
      o.matrix.fromArray(m, i * 16);
      o.matrixWorldNeedsUpdate = true;
    }
    for (let i = 0, at = 0; i + 2 < inst.length; i += 3) {
      const o = bySlot[inst[i]] as THREE.InstancedMesh | undefined;
      const first = inst[i + 1], count = inst[i + 2];
      const from = at;
      at += count * 16;
      if (!o || !o.isInstancedMesh || (first + count) * 16 > o.instanceMatrix.array.length || at > im.length) continue;
      (o.instanceMatrix.array as Float32Array).set(im.subarray(from, at), first * 16);
      o.instanceMatrix.needsUpdate = true;
      solidChanged(o);
      // Its sphere was measured from the matrices it came with: instances that move are no longer culled as one.
      o.frustumCulled = false;
    }
    for (let i = 0; i + 1 < vis.length; i += 2) {
      const o = bySlot[vis[i]];
      if (!o) continue;
      const shown = vis[i + 1] !== 0;
      // three leaves a hidden light out of every material's lighting, so that is a change of lights.
      if ((o as THREE.Light).isLight && o.visible !== shown) lightsVersion++;
      o.visible = shown;
      standing(o);
    }
    for (let i = 0; i + 1 < uni.length; i += 2) unis.get(uni[i])?.set(uv, uni[i + 1]);
    for (const change of state.attrs) {
      const geom = geoms.get(change.geom);
      if (!geom) continue;
      const attribute = change.name === 'instanceMatrix' ? geom.instanceMatrix : change.name === 'instanceColor' ? geom.instanceColor : geom.g.getAttribute(change.name) as THREE.BufferAttribute | undefined;
      if (!attribute || attribute.array.length !== change.a.length) continue;
      attribute.array = change.a;
      attribute.needsUpdate = true;
      if (solids.size > 0) for (const { o } of objs.values()) if ((o as THREE.Mesh).geometry === geom.g) solidChanged(o);
    }
  }

  function dispose(): void {
    computing.dispose();
    for (const { b } of bufs.values()) b.dispose();
    bufs.clear();
    for (const id of [...objs.keys()]) removeObject(id);
    for (const id of [...lights.keys()]) removeLight(id);
    for (const id of [...panels.keys()]) removePanel(id);
    for (const { m } of mats.values()) m.dispose();
    for (const { g } of geoms.values()) g.dispose();
    for (const { t } of texs.values()) freeTexture(t);
    mats.clear(); geoms.clear(); texs.clear(); unis.clear();
    fresh = [];
    solidItems.clear();
    if (solids.size > 0) { solids.clear(); solidsVersion++; }
    root.clear(); envRoot.clear();
  }

  return {
    root, envRoot, alive, apply, applyState, dispose,
    compute: computing,
    takeNewMaterials() { const out = fresh; fresh = []; return out; },
    get lightsVersion() { return lightsVersion; },
    solids,
    get solidsVersion() { return solidsVersion; },
    panel: (id) => panels.get(id)?.o,
  };
}
