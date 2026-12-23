import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as T from 'three/webgpu';
import { initSync } from 'mv-engine/wasm/mv_mesh_web.js';
import { ShapeGeometry } from 'mv-engine/extras/block/ClientShapeGeometry.ts';
import { district, overview } from './facadeDistrict.js';
import 'mv-engine/tests/resolve-ts.mjs';
const { prepare } = await import('./facadeDraw.js');
import { coplanar, decode, pack, unpack } from 'mv-engine/extras/block/FacadePreview.ts';

initSync({ module:readFileSync(new URL(import.meta.resolve('mv-engine/wasm/mv_mesh_web_bg.wasm'))) });

test('preview is bounded, retains diagonals and uses a standalone six-part prefix', () => {
  const size = [31,31,31];
  const beam = { kind:1, finish:2, colour:0xab4578, values:[-6.5,3,9.5, 5.5,20,-6.5, .4,.4] };
  const bytes = pack([beam],size);
  assert.deepEqual(unpack(bytes,size),[{...beam, colour:0xaa4477, values:[...beam.values.slice(0,6),.42,.42]}]);
  for (const plot of district()) {
    assert.ok(plot.bytes <= 216);
    for (const [axis, span] of [[plot.x,plot.size[0]],[plot.z,plot.size[2]]]) {
      const offset = axis - Math.floor(axis/64)*64;
      assert.ok(offset-span/2 >= 2 && offset+span/2 <= 62);
    }
    const [far,medium] = plot.levels;
    assert.ok(far.length > 0 && far.length <= 6);
    assert.deepEqual(far,medium.slice(0,6));
  }
  for (const bad of [new Uint8Array(222), bytes.slice(0,5), new Uint8Array(6), new Uint8Array(6).fill(255)]) {
    assert.throws(() => unpack(bad,size));
  }
});

test('full template triangles match the validator, including tapers and profiles', () => {
  const templates = new ShapeGeometry(), origin = new T.Vector3();
  for (const plot of district()) {
    const [w,h,d] = plot.size;
    const bounds = new T.Box3(new T.Vector3(-w/2,0,-d/2), new T.Vector3(w/2,h,d/2)).expandByScalar(.0001);
    let count = 0;
    for (const shape of plot.levels[2]) {
      const {geometry,matrix} = templates.place(shape,origin,true);
      const points = geometry.attributes.position;
      count += (geometry.index?.count ?? points.count)/3;
      for (let i=0; i<points.count; i++) {
        const p = new T.Vector3().fromBufferAttribute(points,i).applyMatrix4(matrix);
        assert.ok(bounds.containsPoint(p));
      }
    }
    assert.equal(count,plot.triangles);
  }
  templates.dispose();
});

test('both modes use the frustum and full detail draws more triangles at a distance', () => {
  const camera = new T.PerspectiveCamera(59,1,.15,10000);
  globalThis.window = {matchMedia: () => ({matches:false})};
  const plots = district();
  assert.equal(plots.length,1000);
  assert.equal(new Set(plots.map(p => p.x+','+p.z)).size,1000);
  const stage = prepare(plots);
  const measure = (auto,expected) => {
    stage.prepare(camera,720,Infinity,auto);
    const {drawn} = stage.geometry.stats;
    assert.equal(drawn,expected);
    // Half of what is drawn is the reflection in the ground.
    return stage.scene.children.filter(o => o.geometry?.attributes.blockLow && o.visible).reduce((sum,{geometry}) =>
      sum + geometry.instanceCount * geometry.index.count/2/3,0);
  };
  const total = plots.reduce((n,plot) => n+plot.triangles,0);
  for (const aspect of [16/9,1504/1402,390/844]) {
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    const [eye,target] = overview(aspect,camera.fov);
    camera.position.fromArray(eye);
    camera.lookAt(...target);
    assert.equal(measure(false,1000),total);
    assert.ok(measure(true,1000) < total);
    assert.ok(stage.geometry.size <= 6000);
  }
  camera.rotation.set(0,Math.PI,0);
  camera.position.set(0,30,500);
  assert.equal(measure(true,0),0);
  assert.equal(measure(false,0),0);
});

test('a preview draws light that runs through a block, or comes as a beam, as a line and not as a bar', () => {
  const size = [16,8,16];
  const glass = { kind:0, finish:2, colour:0x0b0d12, values:[0,4,0,15,7.9,15] };
  const sheet = { kind:0, finish:3, colour:0xffc478, values:[2.58,4,0,.05,7.9,15.1] };
  const tube = { kind:1, finish:3, colour:0xffc478, values:[-7.5,.2,7.5,-7.5,7.9,7.5,.05,.05] };
  const pane = { kind:0, finish:3, colour:0xffc478, values:[0,3,7.6,4,3,.05] };
  const solids = unpack(pack([glass,sheet,tube,pane],size),size);
  const post = solids.find(({ kind }) => kind === 1), [line, window] = [2.58, 0].map(x => solids.find(({ kind, finish, values }) => kind === 0 && finish === 3 && Math.abs(values[0]-x) < .3));
  assert.ok(line.values[3] < .2 && Math.abs(line.values[0]-2.58) < .2, `the sheet is ${line.values[3]} m thick at ${line.values[0]}`);
  assert.ok(line.values[5] > 14, 'the sheet runs on through the block');
  assert.ok(post.values[6] < .12 && post.values[7] < .12, `the tube is ${post.values.slice(6)} m wide`);
  // A lit window on a wall is no line: it is as deep as the grid has it.
  assert.ok(window.values[5] > .3, `the window is ${window.values[5]} m deep`);
  // The lines stand a little out of the glass, as they do in the block: the glass is not moved in for them, and nothing is in one plane.
  const body = solids.find(({ finish }) => finish === 2);
  assert.ok(body.values[3] > 14.9 && body.values[5] > 14.9 && body.values[4] > 7.7, `the glass is ${body.values.slice(3)}`);
  assert.ok(line.values[0]+line.values[5]/2 > 0 && line.values[2]+line.values[5]/2 > body.values[2]+body.values[5]/2, 'the line stands out of the glass');
  assert.deepEqual(fighting(solids),[]);
});

test('a distant building made entirely of tiny solids never falls back to full detail', () => {
  const tiny = Array.from({length:512},(_,i) =>
    ({kind:0,finish:1,colour:0x4477cc,values:[(i%32)-16,1,Math.floor(i/32),.02,.02,.02]}));
  const size = [60,40,60];
  for (const shapes of [tiny,[{kind:1,finish:0,colour:0,values:[1,1,1,1.01,1,1,.01,.01]}]]) {
    const levels = unpack(pack(shapes,size),size);
    assert.ok(levels.length > 0 && levels.length <= 6);
  }
});

/** The block folders of the repository: the starter, and the engine's tests' own. */
const FOLDERS = ['../../../dev/blocks/starter', ...['sample', 'plate', 'tower'].map(name => '../../../packages/engine/tests/blocks/'+name)];

test('full detail and both previews of every block folder of the repository work on the live stage', async () => {
  const { checkFolder } = await import('../../../packages/engine/tests/check-outside.mjs');
  const { readShapes } = await import('mv-engine/extras/block/ExteriorShapes.ts');
  const { fileURLToPath } = await import('node:url');
  const templates = new ShapeGeometry();
  const origin = new T.Vector3();
  globalThis.window = {matchMedia: () => ({matches:false})};
  for (const folder of FOLDERS) {
    const path = fileURLToPath(new URL(folder,import.meta.url));
    const name = folder.slice(folder.lastIndexOf('/')+1);
    const { size, outside:placed } = await checkFolder(path);
    const { shapes, triangles } = readShapes(new Uint8Array(placed.buffer),size);
    const bytes = pack(shapes,size);
    assert.ok(bytes.length > 0 && bytes.length <= 216,name);
    let vertices = 0, drawn = 0;
    for (const shape of shapes) {
      const { geometry } = templates.place(shape,origin,true);
      const count = geometry.attributes.position.count;
      vertices += count;
      drawn += (geometry.index?.count ?? count)/3;
    }
    assert.deepEqual([vertices,drawn],[placed.vertices,triangles],name);
    const stage = prepare([{x:0,z:0,size,placed}]);
    const camera = new T.PerspectiveCamera(60,1,.15,2000);
    for (const [distance,max] of [[500,6],[100,36],[12,512],[500,6]]) {
      camera.position.set(0,2,distance);
      stage.prepare(camera,720,1);
      assert.ok(stage.geometry.size > 0 && stage.geometry.size <= max,name);
      assert.equal(stage.geometry.stats.drawn,1,name);
    }
  }
  templates.dispose();
});

/** The pairs of solids that have a face in the same plane, facing the same way, in different paint. */
const fighting = shapes => shapes.flatMap((b,j) => shapes.slice(0,j).flatMap((a,i) => [...coplanar(a,b)].map(face => [i,j,face.axis,face.side])));

test('no two faces of a block folder of the repository share a plane in either preview', async () => {
  const { checkFolder } = await import('../../../packages/engine/tests/check-outside.mjs');
  const { readShapes } = await import('mv-engine/extras/block/ExteriorShapes.ts');
  const { fileURLToPath } = await import('node:url');
  globalThis.window = {matchMedia: () => ({matches:false})};
  for (const folder of FOLDERS) {
    const path = fileURLToPath(new URL(folder,import.meta.url));
    const name = folder.slice(folder.lastIndexOf('/')+1);
    const { size, outside:placed } = await checkFolder(path);
    const bytes = pack(readShapes(new Uint8Array(placed.buffer),size).shapes,size);
    // The host's bytes alone, before a viewer steadies anything.
    assert.deepEqual(fighting(decode(bytes.subarray(0,36),size)),[],name);
    assert.deepEqual(fighting(decode(bytes,size)),[],name);
  }
});

test('of two faces that would share a plane, the one that stood in front stays in front', () => {
  const size = [31,31,31];
  // A wall, and a lit panel 5 cm in front of it: both land on the same grid line.
  const wall = {kind:0,finish:0,colour:0x222222,values:[0,10,-9.9,20,20,4.2]};
  const panel = {kind:0,finish:3,colour:0xff2266,values:[0,10,-7.85,4,4,.3]};
  const [w,p] = decode(pack([wall,panel],size),size);
  assert.deepEqual(fighting([w,p]),[]);
  assert.ok(p.values[2]+p.values[5]/2 > w.values[2]+w.values[5]/2);
  // The panel 10 cm behind the wall's face instead: the wall stays in front.
  const behind = {...panel,values:[0,10,-8.05,4,4,.3]};
  const [w2,p2] = decode(pack([wall,behind],size),size);
  assert.deepEqual(fighting([w2,p2]),[]);
  assert.ok(w2.values[2]+w2.values[5]/2 > p2.values[2]+p2.values[5]/2);
});

test('a preview from an older host that has faces in one plane is drawn steady, the same in six as in all', () => {
  const size = [31,31,31];
  // Six solids in raw bytes: three boxes whose fronts are all at z = 15.5, and three more.
  const solid = (min,max,colour) => {
    const bits = [...min,...max].reduce((sum,n,i) => sum + n * 2**(5*i),0) + colour * 2**36;
    return Array.from({length:6},(_,j) => Math.floor(bits / 2**(8*j)) & 255);
  };
  const bytes = Uint8Array.from([
    solid([0,0,0],[31,20,31],0x222), solid([5,2,20],[25,18,31],0xf26), solid([10,4,25],[20,16,31],0x0ff),
    solid([0,20,0],[31,24,31],0x444), solid([2,0,2],[4,30,4],0x888), solid([27,0,27],[29,30,29],0x888),
    solid([8,6,28],[12,10,31],0xff0),
  ].flat());
  assert.ok(fighting(decode(bytes,size)).length >= 3);
  const all = unpack(bytes,size);
  assert.deepEqual(fighting(all),[]);
  assert.deepEqual(unpack(bytes.subarray(0,36),size),all.slice(0,6));
});
