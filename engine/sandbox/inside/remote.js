// The sandbox half of the mirror: walks the program's scene and writes it as the wire (../wire.ts).
//
// A classic script of the sandbox worker. It leaves one function behind, which ./boot.js takes:
//
//   __mv_remote(THREE, kit, WIRE, { limits, size, send, log, now, mv, scene }) -> { sync(n), emptyState(), stats }
//
// `kit` is the node kit (../kit/tsl.js: encode, isNode), `WIRE` the tables of ../wire.ts, `mv` the
// state of ./mv.js (world settings, queued sounds, the visitor's hold), `scene` the program's scene,
// `size` the block's box.
//
// sync(n) is called after init, after each frame (n is the tick it answers), after enter, leave and
// flush (n = 0). It walks the scene once and sends AT MOST ONE 'make' (things that are new, changed
// in a way a state cannot carry, or gone) and ONE 'state' (what moved), in that order. A tick is
// always answered with a state, an empty one if nothing moved. While the program holds its visitor
// (`control` of ./mv.js) the answer to a tick also says where they stand and what camera the picture is
// drawn from (`ctl`, the wire's rule 10), read after frame() and after the world matrices are right.
//
// WHAT IS LOOKED AT EACH TIME, so that a program written like any three.js program just works:
//   objects     which geometry and material, the switches, renderOrder, an instanced mesh's count
//               (-> the object again); the world matrix and whether it is visible (-> state)
//   geometries  each attribute's version, which `needsUpdate = true` raises (-> state, the array
//               again), the set of attributes, their lengths, the index, the draw range (-> the
//               geometry again, whole)
//   instances   instanceMatrix's version (-> state, the matrices of the instances drawn)
//   textures    the version (`needsUpdate = true`), wrapping, filters, repeat, offset (-> the texture again)
//   materials   every number, colour, switch, map and node the wire carries (-> the material again;
//               the page builds it anew, so animate a surface with a uniform and not by writing
//               `opacity` each frame)
//   uniforms    read() of each handle a sent node table uses (-> state)
//   lights      colour, the numbers, the shadow's settings (-> the light again); the matrix (-> state)
//   the world   mv.world's settings, scene.background, scene.fog, scene.backgroundNode
// A thing that is no longer in the scene, or no longer used by anything in it, is dropped.
//
// COPIED OR MOVED. A buffer that crosses is always moved out of this worker, so the question is
// whether the program's own array is the one that goes.
//   Copied first: geometry attributes, indices, instance matrices, the data of a DataTexture, a
//   uniform's value. The program keeps its three.js objects and they must stay whole: it may go on
//   animating a geometry it handed over, compute a bounding box from it later, or read a texture's
//   data back. Moving the program's own array would leave it empty in its hands.
//   Moved as they are: the picture of a CanvasTexture (taken from the canvas as an ImageBitmap and
//   drawn back into the canvas, so the program can go on drawing), and the samples given to
//   mv.audio.buffer, which the contract says are moved away.
// `stats` counts the bytes of both.
//
// WHAT DOES NOT CROSS is said once for each kind, as a 'log' of level 1 that starts "not-mirrored:".
//
// Nothing here is a check the page relies on: the gate checks everything again. What this file takes
// care of is that a program's ordinary mistakes (a number that is not finite, a name too long) do
// not become a message of the wrong shape, for which the gate ends the sandbox.
self.__mv_remote = function (THREE, kit, WIRE, deps) {
  'use strict';
  const { limits, size, send, log, mv, scene } = deps;
  const { MAT, OBJ, LIGHT, SHADOW, FOG, CTL } = WIRE;
  const NAME = new RegExp(WIRE.ATTRIBUTE_NAME);
  const CanvasOf = self.OffscreenCanvas;
  const BitmapOf = self.ImageBitmap;

  const stats = { copied: 0, moved: 0, makes: 0, states: 0, lastSyncMs: 0 };

  /** Ids of one kind: whole numbers from 1. One that was dropped is given out again, but not before the drop was sent. */
  function counter() {
    let next = 1;
    const free = [];
    const freed = [];
    return { take: () => (free.length ? free.pop() : next++), give: (id) => { freed.push(id); }, settle: () => { while (freed.length) free.push(freed.pop()); } };
  }
  const ids = { geom: counter(), tex: counter(), uni: counter(), mat: counter(), obj: counter(), light: counter() };
  /** Slots: the places of objects and lights in a state's matrices. */
  const slots = { free: [], freed: [], next: 0 };
  const takeSlot = () => (slots.free.length ? slots.free.pop() : slots.next < limits.objects ? slots.next++ : -1);

  // What was sent, by the program's own object.
  const geoms = new Map();   // BufferGeometry, or the InstancedMesh for an instanced one
  const texs = new Map();    // Texture
  const unis = new Map();    // the kit's uniform handle
  const mats = new Map();    // Material
  const things = new Map();  // Object3D: drawn things and lights

  let pass = 0;
  let items = [];
  let transfer = [];
  let envCount = 0;
  /** The matrix last sent for each slot. NaN: never. */
  let sent = new Float64Array(limits.objects * 16).fill(NaN);
  const matrices = new Float32Array(limits.objects * 16);
  const moved = new Uint32Array(limits.objects);
  let movedCount = 0;
  let vis = [];
  /** Attributes whose array goes again in a state: { rec, name }. Instanced meshes whose matrices do: the object's record. */
  let dirtyAttrs = [];
  let dirtyInstances = [];
  const world = { signature: '', background: null, backgroundTable: null, post: null, postTable: null, sentOnce: false };

  const noted = new Set();
  /** Says once that a kind of thing does not cross. */
  function note(kind, what) { if (!noted.has(kind)) { noted.add(kind); log(1, `not-mirrored: ${what}`); } }

  const fin = (value, otherwise) => (typeof value === 'number' && Number.isFinite(value) ? value : otherwise);
  const clamp = (value, low, high, otherwise) => Math.min(high, Math.max(low, fin(value, otherwise)));
  const rgb = (color) => (color && color.isColor ? [clamp(color.r, 0, 1000, 0), clamp(color.g, 0, 1000, 0), clamp(color.b, 0, 1000, 0)] : [0, 0, 0]);
  const short = (value) => (typeof value === 'string' ? value.slice(0, WIRE.MAX_TEXT_CHARS) : '');

  // ------------------------------------------------------------------------------------------
  // Geometries
  // ------------------------------------------------------------------------------------------

  const ATTRIBUTE_ARRAYS = [Float32Array, Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array];

  /** A copy of an attribute's numbers as one of the arrays the wire takes, over a buffer of its own. */
  function copyAttribute(at) {
    let a;
    if (at.isInterleavedBufferAttribute) {
      a = new Float32Array(at.count * at.itemSize);
      for (let i = 0; i < at.count; i++) for (let c = 0; c < at.itemSize; c++) a[i * at.itemSize + c] = at.getComponent(i, c);
    } else {
      const source = at.array;
      const length = at.count * at.itemSize;
      if (ATTRIBUTE_ARRAYS.some((kind) => source instanceof kind && Object.getPrototypeOf(source) === kind.prototype)) a = source.slice(0, length);
      else if (source instanceof Uint8ClampedArray) a = new Uint8Array(source.subarray(0, length));
      else a = Float32Array.from(Array.prototype.slice.call(source, 0, length));
    }
    stats.copied += a.byteLength;
    transfer.push(a.buffer);
    return a;
  }

  const versionOf = (at) => (at.isInterleavedBufferAttribute ? at.data.version : at.version);

  /** The id of a geometry as it was sent, sending it or what changed in it first. 0: it cannot cross. `mesh` is the instanced mesh it is for, whose matrices and colours go with it. */
  function geomOf(g, mesh) {
    if (!g || !g.isBufferGeometry) return 0;
    const key = mesh || g;
    let rec = geoms.get(key);
    if (rec && rec.seen === pass) return rec.id;
    if (!rec) {
      if (!g.attributes.position || g.attributes.position.itemSize !== 3) { note('geometry-without-position', 'a geometry without a position attribute of three numbers'); return 0; }
      rec = { id: ids.geom.take(), key, g, mesh, attrs: new Map(), index: null, indexVersion: -1, rangeStart: 0, rangeCount: Infinity, seen: pass };
      geoms.set(key, rec);
      sendGeometry(rec);
      return rec.id;
    }
    rec.seen = pass;
    // Whole again, or only the arrays that were marked?
    let whole = rec.g !== g || rec.index !== g.index || (g.index !== null && g.index.version !== rec.indexVersion) || g.drawRange.start !== rec.rangeStart || g.drawRange.count !== rec.rangeCount;
    const live = attributesOf(g, mesh);
    if (!whole) {
      let count = 0;
      for (const name in live) {
        const known = rec.attrs.get(name);
        const at = live[name];
        count++;
        if (!known || known.at !== at || known.length !== at.count * at.itemSize) { whole = true; break; }
      }
      if (count !== rec.attrs.size) whole = true;
    }
    if (whole) { rec.g = g; sendGeometry(rec); return rec.id; }
    for (const [name, known] of rec.attrs) {
      const version = versionOf(known.at);
      if (version === known.version) continue;
      known.version = version;
      // An instanced mesh's matrices go by the range drawn (see `drawn`), everything else as the whole array.
      if (mesh && name === 'instanceMatrix') { const thing = things.get(mesh); if (thing && !dirtyInstances.includes(thing)) { thing.instancesFrom = 0; dirtyInstances.push(thing); } continue; }
      if (known.at.array.byteLength > limits.frameBytes / 2) { sendGeometry(rec); return rec.id; }
      if (!dirtyAttrs.some((d) => d.rec === rec && d.name === name)) dirtyAttrs.push({ rec, name });
    }
    return rec.id;
  }

  /** The attributes of a geometry that cross, by name: its own, and an instanced mesh's matrices and colours. */
  function attributesOf(g, mesh) {
    const out = {};
    const count = g.attributes.position ? g.attributes.position.count : 0;
    let n = 0;
    for (const name of Object.keys(g.attributes)) {
      const at = g.attributes[name];
      if (!at || !(at.isBufferAttribute || at.isInterleavedBufferAttribute)) continue;
      if (!NAME.test(name)) { note('attribute-name', `an attribute named '${short(name)}': a name is a letter and then letters, digits or _, 32 at most`); continue; }
      if (![1, 2, 3, 4, 16].includes(at.itemSize)) { note('attribute-size', `an attribute of ${at.itemSize} numbers for each vertex ('${name}')`); continue; }
      if (!at.isInstancedBufferAttribute && at.count !== count) { note('attribute-count', `an attribute that is not as long as position ('${name}')`); continue; }
      if (mesh && (name === 'instanceMatrix' || name === 'instanceColor')) continue;
      if (n >= WIRE.MAX_ATTRIBUTES - (mesh ? 2 : 0)) { note('attribute-many', `more than ${WIRE.MAX_ATTRIBUTES} attributes on one geometry`); break; }
      out[name] = at; n++;
    }
    if (mesh) {
      out.instanceMatrix = mesh.instanceMatrix;
      if (mesh.instanceColor && mesh.instanceColor.itemSize === 3 && mesh.instanceColor.count === mesh.instanceMatrix.count) out.instanceColor = mesh.instanceColor;
    }
    return out;
  }

  function sendGeometry(rec) {
    const g = rec.g;
    const live = attributesOf(g, rec.mesh);
    const attrs = {};
    rec.attrs.clear();
    for (const name in live) {
      const at = live[name];
      const a = copyAttribute(at);
      const instanced = at.isInstancedBufferAttribute === true || (rec.mesh !== null && (name === 'instanceMatrix' || name === 'instanceColor'));
      attrs[name] = { a, n: at.itemSize, norm: at.normalized === true, inst: instanced };
      rec.attrs.set(name, { at, version: versionOf(at), length: a.length });
    }
    let index = null;
    if (g.index) {
      const source = g.index.array;
      index = source instanceof Uint16Array || source instanceof Uint32Array ? source.slice() : Uint32Array.from(source);
      stats.copied += index.byteLength;
      transfer.push(index.buffer);
    }
    rec.index = g.index; rec.indexVersion = g.index ? g.index.version : -1;
    rec.rangeStart = g.drawRange.start; rec.rangeCount = g.drawRange.count;
    const drawn = index ? index.length : live.position.count;
    const start = Math.min(drawn, Math.max(0, Math.floor(fin(g.drawRange.start, 0))));
    const range = Number.isFinite(g.drawRange.count) || start > 0 ? [start, Math.min(drawn - start, Math.max(0, Math.floor(fin(g.drawRange.count, drawn))))] : null;
    // Where it is, for culling. An instanced mesh's sphere holds all its instances; the page stops culling one whose matrices are sent again.
    let sphere = [0, 0, 0, -1];
    try {
      const holder = rec.mesh || g;
      if (holder.boundingSphere === null) holder.computeBoundingSphere();
      const s = holder.boundingSphere;
      if (s && Number.isFinite(s.radius) && Number.isFinite(s.center.x + s.center.y + s.center.z)) sphere = [s.center.x, s.center.y, s.center.z, s.radius];
    } catch (_) { /* never culled */ }
    items.push({ k: 'geom', id: rec.id, attrs, index, range, sphere });
    // What was waiting to go in a state went with the whole.
    dirtyAttrs = dirtyAttrs.filter((d) => d.rec !== rec);
  }

  // ------------------------------------------------------------------------------------------
  // Textures
  // ------------------------------------------------------------------------------------------

  const WRAP = { [THREE.RepeatWrapping]: 'repeat', [THREE.ClampToEdgeWrapping]: 'clamp', [THREE.MirroredRepeatWrapping]: 'mirror' };

  /** The id of a texture as it was sent, sending it first if it is new or was marked. 0: it cannot cross. */
  function texOf(t) {
    if (!t || !t.isTexture) return 0;
    let rec = texs.get(t);
    if (rec && rec.seen === pass) return rec.id;
    const signature = `${t.wrapS},${t.wrapT},${t.minFilter},${t.magFilter},${t.generateMipmaps},${t.anisotropy},${t.colorSpace},${t.flipY},${t.repeat.x},${t.repeat.y},${t.offset.x},${t.offset.y}`;
    if (rec && rec.version === t.version && rec.signature === signature) { rec.seen = pass; return rec.id; }
    const item = textureItem(t);
    if (item === null) { if (rec) rec.seen = pass; return rec ? rec.id : 0; }
    if (!rec) { rec = { id: ids.tex.take() }; texs.set(t, rec); }
    rec.seen = pass; rec.version = t.version; rec.signature = signature;
    item.id = rec.id;
    items.push(item);
    return rec.id;
  }

  function textureItem(t) {
    const image = t.image;
    if (!image) { note('texture-empty', 'a texture with no image'); return null; }
    const w = image.width, h = image.height;
    if (!(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0)) { note('texture-size', 'a texture whose image has no size'); return null; }
    if (w > limits.textureSide || h > limits.textureSide) { note('texture-large', `a texture of ${w} x ${h}: a side is at most ${limits.textureSide}`); return null; }
    const mip = t.minFilter !== THREE.NearestFilter && t.minFilter !== THREE.LinearFilter;
    const base = {
      k: 'tex', id: 0, w, h, format: 'rgba8', data: null, bitmap: null,
      wrap: [WRAP[t.wrapS] || 'clamp', WRAP[t.wrapT] || 'clamp'],
      filter: [t.minFilter === THREE.NearestFilter ? 'nearest' : mip ? 'mip' : 'linear', t.magFilter === THREE.NearestFilter ? 'nearest' : 'linear'],
      mips: t.generateMipmaps === true, aniso: Math.round(clamp(t.anisotropy, 1, WIRE.MAX_ANISOTROPY, 1)), srgb: t.colorSpace === THREE.SRGBColorSpace, flip: t.flipY === true,
      repeat: [clamp(t.repeat.x, -1e6, 1e6, 1), clamp(t.repeat.y, -1e6, 1e6, 1)], offset: [clamp(t.offset.x, -1e6, 1e6, 0), clamp(t.offset.y, -1e6, 1e6, 0)],
    };
    if (image.data && ArrayBuffer.isView(image.data)) {
      const d = image.data;
      let format = null;
      if (t.format === THREE.RGBAFormat && t.type === THREE.UnsignedByteType && (d instanceof Uint8Array || d instanceof Uint8ClampedArray)) format = 'rgba8';
      else if (t.format === THREE.RedFormat && t.type === THREE.UnsignedByteType && d instanceof Uint8Array) format = 'r8';
      else if (t.format === THREE.RGBAFormat && t.type === THREE.HalfFloatType && d instanceof Uint16Array) format = 'rgba16f';
      else if (t.format === THREE.RGBAFormat && t.type === THREE.FloatType && d instanceof Float32Array) format = 'rgba32f';
      if (format === null) { note('texture-format', 'a data texture that is not RGBA of 8 bits, half floats or floats, or red of 8 bits'); return null; }
      if (d.length !== w * h * WIRE.TEX_CHANNELS[format]) { note('texture-length', 'a data texture whose data is not width x height x channels long'); return null; }
      // Copied: the program may write into its data again and mark it.
      const data = d instanceof Uint8ClampedArray ? new Uint8Array(d) : d.slice();
      stats.copied += data.byteLength;
      transfer.push(data.buffer);
      return { ...base, format, data };
    }
    let bitmap = null;
    try {
      if (CanvasOf && image instanceof CanvasOf) {
        // The canvas's picture is taken as it is, with no copy, and drawn back so that the program can go on drawing on it.
        const context = image.getContext('2d');
        if (context === null) { note('texture-canvas', 'a canvas that is not drawn with a 2d context'); return null; }
        bitmap = image.transferToImageBitmap();
        context.save(); context.setTransform(1, 0, 0, 1, 0, 0); context.globalAlpha = 1; context.filter = 'none'; context.globalCompositeOperation = 'copy';
        context.drawImage(bitmap, 0, 0);
        context.restore();
      } else if (BitmapOf && image instanceof BitmapOf) {
        const canvas = new CanvasOf(w, h);
        canvas.getContext('2d').drawImage(image, 0, 0);
        bitmap = canvas.transferToImageBitmap();
      }
    } catch (error) { note('texture-canvas-failed', `a canvas texture that could not be read: ${error && error.message}`); return null; }
    if (bitmap === null) { note('texture-image', 'a texture that is neither a DataTexture nor over an OffscreenCanvas'); return null; }
    stats.moved += w * h * 4;
    transfer.push(bitmap);
    return { ...base, bitmap };
  }

  // ------------------------------------------------------------------------------------------
  // Uniforms and node tables
  // ------------------------------------------------------------------------------------------

  /** The id of a uniform's handle, sending the uniform first if it is new. Throws for one the wire cannot carry: the table it is in is then not sent. */
  function uniOf(handle) {
    let rec = unis.get(handle);
    if (rec) { rec.seen = pass; return rec.id; }
    const size = WIRE.UNI_SIZE[handle.type];
    const count = handle.count;
    if (!size || !(Number.isInteger(count) && count >= 1 && count <= WIRE.MAX_UNIFORM_COUNT) || typeof handle.read !== 'function') throw new Error(`a uniform of type '${short(`${handle.type}`)}' and count ${count}: float, vec2, vec3 or vec4, and at most ${WIRE.MAX_UNIFORM_COUNT} in an array`);
    rec = { id: ids.uni.take(), handle, last: new Float32Array(count * size), scratch: new Float32Array(count * size), seen: pass };
    handle.read(rec.last);
    unis.set(handle, rec);
    const value = rec.last.slice();
    transfer.push(value.buffer);
    items.push({ k: 'uni', id: rec.id, type: handle.type, count, value });
    return rec.id;
  }

  /** Writes a node as a table. Returns the table and the textures and uniforms it reads, or null (said in the log) if the kit cannot write it. */
  function encode(node, what) {
    const used = { texs: [], unis: [] };
    try {
      const table = kit.encode(node, {
        tex: (t) => { const id = texOf(t); if (id === 0) throw new Error('it reads a texture that does not cross'); used.texs.push(t); return id; },
        uni: (h) => { const id = uniOf(h); used.unis.push(h); return id; },
      });
      return { table, used };
    } catch (error) {
      log(2, `not-mirrored: ${what}: ${error && error.message}`);
      return null;
    }
  }

  /** Marks what a table sent earlier reads as still in use, and sends a texture of it again if it was marked. */
  function touch(used) {
    for (const t of used.texs) texOf(t);
    for (const h of used.unis) { const rec = unis.get(h); if (rec) rec.seen = pass; }
  }

  // ------------------------------------------------------------------------------------------
  // Materials
  // ------------------------------------------------------------------------------------------

  /** The wire's type for a material on a thing of a kind. */
  function typeOf(m, kind, env) {
    if (kind === 'sprite') return 'sprite';
    if (kind === 'points') return 'points';
    if (kind === 'line' || kind === 'segments') return 'line';
    if (env) return 'basic';
    if (m.isMeshPhysicalMaterial) return 'physical';
    if (m.isMeshStandardMaterial) return 'standard';
    if (m.isMeshBasicMaterial) return 'basic';
    if (m.isShaderMaterial) { note('material-shader', 'ShaderMaterial and RawShaderMaterial: the object is drawn plain magenta'); return 'magenta'; }
    note(`material-${m.type}`, `${short(`${m.type}`)}: it is drawn as a MeshStandardMaterial of its colour and map`);
    return 'standard';
  }

  /** The id of a material as it was sent, sending it first if it is new or anything the wire carries of it changed. */
  function matOf(m, kind, env) {
    let rec = mats.get(m);
    if (rec && rec.seen === pass) return rec.id;
    if (!rec) { rec = { id: ids.mat.take(), signature: '', nodes: {}, tables: {}, used: {}, version: -1 }; mats.set(m, rec); }
    rec.seen = pass;
    let type = typeOf(m, kind, env);
    const magenta = type === 'magenta';
    if (magenta) type = 'basic';
    const num = {}, colors = {}, maps = {};
    let signature = type;
    if (!magenta) {
      const ranges = WIRE.MAT_NUMBERS[type];
      for (const key in ranges) {
        let value = m[key];
        if (key === 'normalScale') value = value && value.x;
        if (typeof value !== 'number') continue;
        num[key] = clamp(value, ranges[key][0], ranges[key][1], ranges[key][0]);
        signature += `|${num[key]}`;
      }
      for (const key of WIRE.MAT_COLORS[type]) if (m[key] && m[key].isColor) { colors[key] = rgb(m[key]); signature += `|${colors[key]}`; }
      for (const key of WIRE.MAT_MAPS[type]) if (m[key]) { const id = texOf(m[key]); if (id !== 0) { maps[key] = id; signature += `|${key}${id}`; } }
    } else colors.color = [1, 0, 1];
    let flags = 0;
    if (m.transparent === true) flags |= MAT.TRANSPARENT;
    if (m.side === THREE.BackSide) flags |= MAT.SIDE_BACK;
    if (m.side === THREE.DoubleSide) flags |= MAT.SIDE_DOUBLE;
    if (m.blending === THREE.AdditiveBlending) flags |= MAT.ADDITIVE;
    if (m.blending === THREE.MultiplyBlending) flags |= MAT.MULTIPLY;
    if (m.blending === THREE.CustomBlending || m.blending === THREE.SubtractiveBlending) note('material-blending', 'custom and subtractive blending: drawn with normal blending');
    if (m.depthWrite === false) flags |= MAT.NO_DEPTH_WRITE;
    if (m.depthTest === false) flags |= MAT.NO_DEPTH_TEST;
    if (m.flatShading === true) flags |= MAT.FLAT;
    if (m.vertexColors === true) flags |= MAT.VERTEX_COLORS;
    if (m.fog === false) flags |= MAT.NO_FOG;
    if (m.sizeAttenuation === false) flags |= MAT.NO_SIZE_ATTENUATION;
    signature += `|${flags}|${m.name}`;
    if (typeof m.onBeforeCompile === 'function' && m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) note('material-onBeforeCompile', 'onBeforeCompile: it is never called');

    // Nodes: written again only when the node object in the property is another one, or the material was marked.
    let nodesChanged = m.version !== rec.version;
    const names = magenta ? [] : WIRE.MAT_NODES[type];
    for (const key of names) if ((m[key] || null) !== (rec.nodes[key] || null)) nodesChanged = true;
    if (nodesChanged) {
      rec.nodes = {}; rec.tables = {}; rec.used = {};
      for (const key of names) {
        const node = m[key];
        if (!node) continue;
        rec.nodes[key] = node;
        if (!kit.isNode(node)) { note('material-node', `a ${key} that is not a node of 'three/tsl'`); continue; }
        const written = encode(node, `${key} of material '${short(m.name)}'`);
        if (written) { rec.tables[key] = written.table; rec.used[key] = written.used; }
      }
    } else for (const key in rec.used) touch(rec.used[key]);

    if (signature !== rec.signature || nodesChanged) {
      rec.signature = signature; rec.version = m.version;
      items.push({ k: 'mat', id: rec.id, name: short(m.name), type, num, colors, flags, maps, nodes: { ...rec.tables } });
    }
    return rec.id;
  }

  // ------------------------------------------------------------------------------------------
  // Objects and lights
  // ------------------------------------------------------------------------------------------

  function walk(o, visible, env) {
    visible = visible && o.visible !== false;
    if (o.isLight) { if (!env) light(o, visible); }
    else if (o.isMesh || o.isSprite || o.isPoints || o.isLine) drawn(o, visible, env);
    else if (o.isLOD) note('lod', 'LOD: all its levels are drawn. Choose a level yourself from the frame\'s head');
    const children = o.children;
    for (let i = 0; i < children.length; i++) walk(children[i], visible, env);
  }

  /** Whether a slot's matrix differs from the one last sent, noting it for the state if so. */
  function matrix(slot, e) {
    const base = slot * 16;
    let same = true;
    for (let k = 0; k < 16; k++) if (sent[base + k] !== e[k]) { same = false; break; }
    if (same) return;
    for (let k = 0; k < 16; k++) sent[base + k] = e[k];
    moved[movedCount++] = slot;
  }

  function drawn(o, visible, env) {
    const kind = o.isInstancedMesh ? 'inst' : o.isMesh ? 'mesh' : o.isSprite ? 'sprite' : o.isPoints ? 'points' : o.isLineSegments ? 'segments' : 'line';
    if (o.isSkinnedMesh) note('skinned', 'SkinnedMesh: it is drawn in its bind pose');
    if (o.isLineLoop) note('line-loop', 'LineLoop: it is drawn as a Line, not closed');
    if (o.morphTargetInfluences && o.morphTargetInfluences.length) note('morph', 'morph targets');
    let material = o.material;
    if (Array.isArray(material)) { note('material-array', 'an array of materials: the first is used for the whole geometry'); material = material[0]; }
    if (!material || !material.isMaterial) return;
    if (env) { if (kind !== 'mesh') { note('environment-kind', 'in an environment, anything but a Mesh'); return; } if (!material.isMeshBasicMaterial) note('environment-material', 'in an environment, a material that is not MeshBasicMaterial: it is drawn as one'); }
    let rec = things.get(o);
    if (env && ++envCount > WIRE.MAX_ENV_OBJECTS) { note('environment-many', `more than ${WIRE.MAX_ENV_OBJECTS} meshes in an environment`); return; }
    const geom = kind === 'sprite' ? 0 : geomOf(o.geometry, kind === 'inst' ? o : null);
    if (kind !== 'sprite' && geom === 0) return;
    const mat = matOf(material, kind, env);
    const flags = (visible ? OBJ.VISIBLE : 0) | (o.castShadow === true ? OBJ.CAST_SHADOW : 0) | (o.receiveShadow === true ? OBJ.RECEIVE_SHADOW : 0) | (o.frustumCulled === false ? OBJ.NEVER_CULL : 0) | (env ? OBJ.ENV : 0);
    const order = Math.round(clamp(o.renderOrder, -1000, 1000, 0));
    const count = kind === 'inst' ? Math.max(0, Math.min(o.instanceMatrix.count, Math.floor(fin(o.count, 0)))) : 1;
    if (!rec) {
      const slot = takeSlot();
      if (slot < 0) { note('objects', `more than ${limits.objects} objects and lights`); return; }
      rec = { id: ids.obj.take(), light: false, slot, o, instancesFrom: -1 };
      things.set(o, rec);
    } else if (rec.kind === kind && rec.geom === geom && rec.mat === mat && (rec.flags | OBJ.VISIBLE) === (flags | OBJ.VISIBLE) && rec.order === order && rec.count === count && rec.name === o.name) {
      if (rec.flags !== flags) { rec.flags = flags; vis.push(rec.slot, visible ? 1 : 0); }
      rec.seen = pass;
      matrix(rec.slot, o.matrixWorld.elements);
      return;
    }
    rec.seen = pass; rec.kind = kind; rec.geom = geom; rec.mat = mat; rec.flags = flags; rec.order = order; rec.count = count; rec.name = o.name;
    items.push({ k: 'obj', id: rec.id, name: short(o.name), kind, geom, mat, slot: rec.slot, flags, order, count });
    // The page makes the thing anew: its matrix goes again with it.
    for (let k = 0; k < 16; k++) sent[rec.slot * 16 + k] = NaN;
    matrix(rec.slot, o.matrixWorld.elements);
  }

  const KINDS = [['isAmbientLight', 'ambient'], ['isHemisphereLight', 'hemisphere'], ['isDirectionalLight', 'directional'], ['isPointLight', 'point'], ['isSpotLight', 'spot']];
  const SHADOW_SIDES = [256, 512, 1024, 2048];
  const aim = new THREE.Matrix4();
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);

  function light(o, visible) {
    const found = KINDS.find(([flag]) => o[flag] === true);
    if (!found) { note(`light-${o.type}`, `${short(`${o.type}`)}: a light that is not ambient, hemisphere, directional, point or spot`); return; }
    const kind = found[1];
    const num = new Float32Array(LIGHT.LENGTH);
    num[LIGHT.INTENSITY] = clamp(o.intensity, 0, 100000, 0);
    num[LIGHT.DISTANCE] = clamp(o.distance, 0, 10000, 0);
    num[LIGHT.DECAY] = clamp(o.decay, 0, 10, 2);
    num[LIGHT.ANGLE] = clamp(o.angle, 0, Math.PI / 2, Math.PI / 3);
    num[LIGHT.PENUMBRA] = clamp(o.penumbra, 0, 1, 0);
    let shadow = null;
    if (o.castShadow === true && o.shadow && (kind === 'directional' || kind === 'spot' || kind === 'point')) {
      const s = o.shadow, c = s.camera;
      shadow = new Float32Array(SHADOW.LENGTH);
      const wanted = Math.min(limits.shadowSide, clamp(s.mapSize && s.mapSize.x, 256, 2048, 512));
      shadow[SHADOW.SIDE] = SHADOW_SIDES.filter((side) => side <= wanted).pop() || 256;
      shadow[SHADOW.BIAS] = clamp(s.bias, -1, 1, 0);
      shadow[SHADOW.NORMAL_BIAS] = clamp(s.normalBias, -1, 1, 0);
      shadow[SHADOW.RADIUS] = clamp(s.radius, 0, 16, 1);
      shadow[SHADOW.NEAR] = clamp(c.near, 0.001, 9999, 0.5);
      shadow[SHADOW.FAR] = clamp(c.far, shadow[SHADOW.NEAR] * 1.001, 10000, 500);
      shadow[SHADOW.LEFT] = clamp(c.left, -10000, 10000, -5); shadow[SHADOW.RIGHT] = clamp(c.right, -10000, 10000, 5);
      shadow[SHADOW.TOP] = clamp(c.top, -10000, 10000, 5); shadow[SHADOW.BOTTOM] = clamp(c.bottom, -10000, 10000, -5);
    }
    const color = rgb(o.color), ground = kind === 'hemisphere' ? rgb(o.groundColor) : [0, 0, 0];
    const signature = `${kind}|${color}|${ground}|${num.join()}|${shadow ? shadow.join() : ''}`;
    let rec = things.get(o);
    if (!rec) {
      const slot = takeSlot();
      if (slot < 0) { note('objects', `more than ${limits.objects} objects and lights`); return; }
      rec = { id: ids.light.take(), light: true, slot, o, signature: '', flags: OBJ.VISIBLE };
      things.set(o, rec);
    }
    rec.seen = pass;
    if (rec.signature !== signature) {
      rec.signature = signature;
      items.push({ k: 'light', id: rec.id, kind, slot: rec.slot, color, ground, num, shadow });
      // The page may make the light anew, visible: its matrix goes again, and that it is hidden if it is.
      rec.flags = OBJ.VISIBLE;
      for (let k = 0; k < 16; k++) sent[rec.slot * 16 + k] = NaN;
    }
    const flags = visible ? OBJ.VISIBLE : 0;
    if (rec.flags !== flags) { rec.flags = flags; vis.push(rec.slot, visible ? 1 : 0); }
    // The wire's rule: a light's -Z points where it shines. three aims a directional or spot light at its target.
    let e = o.matrixWorld.elements;
    if ((kind === 'directional' || kind === 'spot') && o.target) {
      if (!o.target.parent) o.target.updateMatrixWorld();
      from.setFromMatrixPosition(o.matrixWorld);
      to.setFromMatrixPosition(o.target.matrixWorld);
      if (from.distanceToSquared(to) === 0) to.y -= 1;
      aim.lookAt(from, to, UP).setPosition(from);
      e = aim.elements;
    }
    matrix(rec.slot, e);
  }

  // ------------------------------------------------------------------------------------------
  // The world
  // ------------------------------------------------------------------------------------------

  const TONES = ['none', 'aces', 'agx', 'neutral', 'reinhard'];

  function worldItem() {
    const s = mv.world;
    const post = s.post || {};
    const num = {};
    const put = (key, value) => { const range = WIRE.WORLD_NUMBERS[key]; if (typeof value === 'number' && Number.isFinite(value)) num[key] = Math.min(range[1], Math.max(range[0], value)); };
    put('exposure', s.exposure); put('environmentIntensity', s.environmentIntensity); put('envBlur', s.environmentBlur);
    for (const key of ['shadows', 'people', 'fly']) if (typeof s[key] === 'boolean') num[key] = s[key] ? 1 : 0;
    if (post.bloom) { put('bloomStrength', post.bloom.strength); put('bloomRadius', post.bloom.radius); put('bloomThreshold', post.bloom.threshold); }
    put('vignette', post.vignette); put('grain', post.grain);
    const tone = TONES.includes(s.toneMapping) ? s.toneMapping : 'none';
    let fog = null;
    if (scene.fog && scene.fog.isFogExp2) fog = [2, ...rgb(scene.fog.color), clamp(scene.fog.density, 0, 100, 0), 0];
    else if (scene.fog && scene.fog.isFog) fog = [1, ...rgb(scene.fog.color), clamp(scene.fog.near, 0, 1e6, 1), clamp(scene.fog.far, 0, 1e6, 1000)];
    if (scene.background && !scene.background.isColor) note('background', 'a scene.background that is not a Color: use scene.backgroundNode for a sky made by code');
    if (scene.environment) note('scene-environment', 'scene.environment: hand the environment to mv.world.set({ environment }) as a scene of your own');
    const environment = s.environment && s.environment.isScene ? s.environment : null;
    const background = rgb(scene.background), envBackground = environment ? rgb(environment.background) : [0, 0, 0];

    // The two tables are written again only when another node stands in their place.
    const backgroundNode = scene.backgroundNode || null;
    if (backgroundNode !== world.background) {
      world.background = backgroundNode; world.backgroundTable = null;
      if (backgroundNode && kit.isNode(backgroundNode)) world.backgroundTable = encode(backgroundNode, 'scene.backgroundNode');
      else if (backgroundNode) note('background-node', 'a scene.backgroundNode that is not a node of \'three/tsl\'');
      world.signature = '';
    }
    const output = post.output || null;
    if (output !== world.post) {
      world.post = output; world.postTable = null;
      if (output && kit.isNode(output)) world.postTable = encode(output, 'world.post.output');
      world.signature = '';
    }
    for (const written of [world.backgroundTable, world.postTable]) if (written) touch(written.used);

    const env = environment ? Math.max(1, mv.envVersion) : 0;
    const signature = `${JSON.stringify(num)}|${tone}|${fog}|${background}|${envBackground}|${env}`;
    if (signature === world.signature && world.sentOnce) return;
    world.signature = signature; world.sentOnce = true;
    items.push({ k: 'world', num, tone, fog, background, envBackground, backgroundNode: world.backgroundTable ? world.backgroundTable.table : null, env, post: world.postTable ? world.postTable.table : null });
  }

  // ------------------------------------------------------------------------------------------
  // One pass
  // ------------------------------------------------------------------------------------------

  const emptyState = () => ({ slots: new Uint32Array(0), m: new Float32Array(0), inst: new Uint32Array(0), im: new Float32Array(0), vis: new Uint32Array(0), uni: new Uint32Array(0), uv: new Float32Array(0), attrs: [] });

  const eye = new THREE.Vector3(), turn = new THREE.Quaternion(), scale = new THREE.Vector3();

  /**
   * What the program asks of its visitor as the wire's `ctl`, or null if it holds nobody. A program's
   * numbers are brought into their ranges here, so that an honest one is never reported by the gate:
   * one that is none stays as it was in the answer before. A player held at a wall is said to nobody,
   * since walking into one is ordinary; a camera is, once.
   */
  function ctlOf() {
    const hold = mv.hold;
    if (hold === null) return null;
    const { player, camera, last } = hold;
    const ctl = new Float32Array(CTL.LENGTH);
    const put = (at, value, low, high) => { ctl[at] = clamp(value, low, high, last[at]); return ctl[at] === Math.fround(value); };
    const [x, y, z] = [size[0] / 2, size[1], size[2] / 2];
    put(CTL.PLAYER, player.position.x, -x - WIRE.EXIT_MARGIN, x + WIRE.EXIT_MARGIN);
    put(CTL.PLAYER + 1, player.position.y, 0, Math.max(0, y - WIRE.PLAYER_HEADROOM));
    put(CTL.PLAYER + 2, player.position.z, -z - WIRE.EXIT_MARGIN, z + WIRE.EXIT_MARGIN);
    ctl[CTL.YAW] = fin(player.yaw % (2 * Math.PI), last[CTL.YAW]);
    camera.updateWorldMatrix(true, false);
    camera.matrixWorld.decompose(eye, turn, scale);
    const inX = put(CTL.CAMERA, eye.x, -x, x), inY = put(CTL.CAMERA + 1, eye.y, 0, y), inZ = put(CTL.CAMERA + 2, eye.z, -z, z);
    if (!(inX && inY && inZ)) note('control-camera', 'control: a camera outside the box: it is held at the wall');
    const length = turn.length();
    const turned = length >= 1e-6 && length < Infinity;
    for (let k = 0; k < 4; k++) ctl[CTL.ROTATION + k] = turned ? [turn.x, turn.y, turn.z, turn.w][k] / length : last[CTL.ROTATION + k];
    if (!turned) note('control-turn', 'control: a camera whose turn is no number: it is kept as it was');
    if (!put(CTL.FOV, camera.fov, WIRE.CTL_FOV[0], WIRE.CTL_FOV[1])) note('control-fov', `control: a camera.fov that is not from ${WIRE.CTL_FOV[0]} to ${WIRE.CTL_FOV[1]} degrees`);
    last.set(ctl);
    return ctl;
  }

  /** Drops everything of one kind that this pass did not see. */
  function sweep(map, what, counterOf, each) {
    let gone = null;
    for (const [key, rec] of map) {
      if (rec.seen === pass) continue;
      map.delete(key);
      (gone || (gone = [])).push(rec.id);
      counterOf.give(rec.id);
      if (each) each(rec);
    }
    if (gone) items.push({ k: 'drop', what, ids: gone });
  }

  function sync(n) {
    const t0 = deps.now();
    pass++;
    movedCount = 0;
    envCount = 0;
    for (const item of mv.items.splice(0)) items.push(item);
    for (const buffer of mv.transfer.splice(0)) { stats.moved += buffer.byteLength; transfer.push(buffer); }

    scene.updateMatrixWorld();
    walk(scene, true, false);
    const environment = mv.world.environment && mv.world.environment.isScene ? mv.world.environment : null;
    if (environment) { environment.updateMatrixWorld(); walk(environment, true, true); }
    worldItem();

    // Things that left the scene, then what nothing uses any more. Objects first: the page drops with a thing whatever still used it.
    const gone = { obj: [], light: [] };
    for (const [o, rec] of things) {
      if (rec.seen === pass) continue;
      things.delete(o);
      gone[rec.light ? 'light' : 'obj'].push(rec.id);
      (rec.light ? ids.light : ids.obj).give(rec.id);
      slots.freed.push(rec.slot);
      for (let k = 0; k < 16; k++) sent[rec.slot * 16 + k] = NaN;
      dirtyInstances = dirtyInstances.filter((d) => d !== rec);
    }
    if (gone.obj.length) items.push({ k: 'drop', what: 'obj', ids: gone.obj });
    if (gone.light.length) items.push({ k: 'drop', what: 'light', ids: gone.light });
    sweep(mats, 'mat', ids.mat);
    sweep(geoms, 'geom', ids.geom, (rec) => { dirtyAttrs = dirtyAttrs.filter((d) => d.rec !== rec); });
    sweep(texs, 'tex', ids.tex);
    sweep(unis, 'uni', ids.uni);

    // The state, within the bytes one state may have. What does not fit waits for the next.
    let budget = limits.frameBytes - movedCount * 68 - vis.length * 4 - 1024;
    const state = emptyState();
    const out = [];
    state.slots = moved.slice(0, movedCount);
    state.m = new Float32Array(movedCount * 16);
    for (let i = 0; i < movedCount; i++) { const base = moved[i] * 16; for (let k = 0; k < 16; k++) state.m[i * 16 + k] = sent[base + k]; }
    out.push(state.slots.buffer, state.m.buffer);
    state.vis = Uint32Array.from(vis); vis = [];
    out.push(state.vis.buffer);

    const uniIds = [], uniValues = [];
    let uniFloats = 0;
    for (const rec of unis.values()) {
      rec.handle.read(rec.scratch);
      let same = true;
      for (let k = 0; k < rec.last.length; k++) if (rec.last[k] !== rec.scratch[k] && !(rec.last[k] !== rec.last[k] && rec.scratch[k] !== rec.scratch[k])) { same = false; break; }
      if (same) continue;
      rec.last.set(rec.scratch);
      uniIds.push(rec.id, uniFloats); uniValues.push(rec.last); uniFloats += rec.last.length;
    }
    state.uni = Uint32Array.from(uniIds);
    state.uv = new Float32Array(uniFloats);
    for (let i = 0; i < uniValues.length; i++) state.uv.set(uniValues[i], uniIds[i * 2 + 1]);
    out.push(state.uni.buffer, state.uv.buffer);
    budget -= uniFloats * 4 + uniIds.length * 4;

    const later = [];
    for (const d of dirtyAttrs) {
      const known = d.rec.attrs.get(d.name);
      if (!known) continue;
      if (known.at.array.byteLength > budget) { later.push(d); continue; }
      const a = copyAttribute(known.at);
      if (a.length !== known.length) continue;
      budget -= a.byteLength;
      state.attrs.push({ geom: d.rec.id, name: d.name, a });
      out.push(a.buffer);
      transfer.pop();
    }
    dirtyAttrs = later;

    const ranges = [], chunks = [];
    let instanceFloats = 0;
    const waiting = [];
    for (const rec of dirtyInstances) {
      const o = rec.o;
      const first = rec.instancesFrom;
      const fit = Math.min(rec.count - first, Math.floor(budget / 64));
      if (fit > 0) {
        ranges.push(rec.slot, first, fit);
        chunks.push(o.instanceMatrix.array.subarray(first * 16, (first + fit) * 16));
        instanceFloats += fit * 16; budget -= fit * 64;
      }
      if (first + fit < rec.count) { rec.instancesFrom = first + Math.max(0, fit); waiting.push(rec); } else rec.instancesFrom = -1;
    }
    dirtyInstances = waiting;
    state.inst = Uint32Array.from(ranges);
    state.im = new Float32Array(instanceFloats);
    for (let i = 0, at = 0; i < chunks.length; at += chunks[i].length, i++) state.im.set(chunks[i], at);
    stats.copied += state.im.byteLength + state.m.byteLength;
    out.push(state.inst.buffer, state.im.buffer);

    if (items.length > 0) { const message = { t: 'make', items }; const moving = transfer; items = []; transfer = []; stats.makes++; send(message, moving); }
    const empty = movedCount === 0 && state.vis.length === 0 && uniIds.length === 0 && state.attrs.length === 0 && ranges.length === 0;
    const ctl = n === 0 ? null : ctlOf();
    if (ctl !== null) { state.ctl = ctl; out.push(ctl.buffer); }
    if (n !== 0 || !empty) { stats.states++; send({ t: 'state', n, s: state }, out); }

    // Ids and slots dropped in this pass may be given out again from the next.
    for (const key in ids) ids[key].settle();
    while (slots.freed.length) slots.free.push(slots.freed.pop());
    stats.lastSyncMs = deps.now() - t0;
  }

  return { sync, emptyState, stats };
};
