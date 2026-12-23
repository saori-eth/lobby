import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const THREE = await import('three/webgpu');
const { createPasses } = await import('../sandbox/passes.ts');
const { buildMaterial } = await import('../sandbox/materials.ts');

test('ordered passes exclude feedback, share the target, restore on error and dispose on leave', () => {
  const scene = new THREE.Scene(), eye = new THREE.PerspectiveCamera();
  const back = scene.background = new THREE.Color('red');
  const obj = new THREE.Mesh();
  obj.layers.set(1);
  obj.material.userData.lastRead = 1;
  const light = new THREE.AmbientLight();
  scene.add(obj, light);
  const seen = [];
  let active = null, fail = false, disposed = 0;
  const renderer = {
    shadowMap: {enabled:true},
    getRenderTarget: () => active,
    setRenderTarget: t => { active = t; },
    getDrawingBufferSize: v => v.set(3200,1600),
    clear() {},
    render(s, cam) {
      if (!s.overrideMaterial) assert.ok(cam.layers.test(light.layers));
      seen.push([cam.layers.mask,active.width,active.height,s.overrideMaterial?.colorWrite,obj.visible]);
      if (fail) throw new Error('test failure');
    },
  };
  const reports = [];
  const passes = createPasses(renderer, scene, eye, (...said) => reports.push(said));
  passes.draw();
  assert.equal(seen.length,0);
  const projection = [2,1024,12,1,1,1,.1,80,1,1];
  const depth = passes.texture(true,projection);
  assert.ok(depth.isDepthTexture);
  assert.equal(passes.texture(true,projection),depth);
  assert.throws(() => passes.texture(false,projection), /conflicting/);
  const view = passes.texture(false,[1,0,0,0,0,1,.1,80,0,0]);
  view.renderTarget.addEventListener('dispose', () => disposed++);
  passes.draw();
  assert.equal(light.layers.mask,1);
  assert.deepEqual(seen,[[2,2048,1024,undefined,false],[5,1024,1024,false,true]]);
  passes.draw();
  assert.equal(seen.length,3); // The fixed orthographic view was drawn once.
  assert.equal(reports.length,1); // The author is told once, however often it is left out.
  fail = true;
  assert.throws(passes.draw,/test failure/);
  assert.equal(light.layers.mask,1);
  assert.equal(eye.layers.mask,1);
  assert.equal(active,null);
  assert.equal(obj.visible,true);
  assert.equal(renderer.shadowMap.enabled,true);
  assert.equal(scene.background,back);
  assert.equal(scene.overrideMaterial,null);
  const before = disposed;
  passes.dispose();
  assert.equal(disposed,before+1);
});

/** A renderer that draws nothing: for each picture, what it was asked to draw, how, and into what. */
function drawer() {
  let active = null;
  const pictures = [];
  return {
    pictures,
    shadowMap: { enabled: true },
    getRenderTarget: () => active,
    setRenderTarget: (target) => { active = target; },
    getDrawingBufferSize: (v) => v.set(1280, 720),
    clear() {},
    render(scene, camera) {
      const drawn = [];
      scene.traverseVisible((o) => { if (o.isMesh && camera.layers.test(o.layers)) drawn.push(o.name); });
      pictures.push({ drawn, camera, target: active, depth: scene.overrideMaterial !== null, shadows: this.shadowMap.enabled, lights: scene.children.filter((o) => o.isLight && camera.layers.test(o.layers)).length });
    },
  };
}

/** passColor and passDepth of a slot as a block's table has them: from the view, and of the whole of it. */
const VIEW = [0, 0, 0, 0, 1, 0.1, 80];
const settings = (slot, { include = 0, once = 0 } = {}) => [slot, ...VIEW, include, once];

/** A material as a block sends it, whose nodes named in `reads` read a pass each. Built as the page builds it. */
function reader(passes, reads) {
  const nodes = Object.fromEntries(Object.entries(reads).map(([key, [o, slot]]) => [key, [{ o, v: settings(slot) }]]));
  return buildMaterial({ k: 'mat', id: 1, type: 'basic', flags: 0, num: {}, colors: {}, maps: {}, nodes }, { passTexture: passes.texture });
}

function world() {
  const scene = new THREE.Scene(), eye = new THREE.PerspectiveCamera(), renderer = drawer(), reports = [];
  const passes = createPasses(renderer, scene, eye, (...said) => reports.push(said));
  const put = (name, layer, material = new THREE.MeshBasicNodeMaterial()) => { const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material); mesh.name = name; mesh.layers.set(layer); scene.add(mesh); return mesh; };
  return { scene, eye, renderer, reports, passes, put };
}

test('a depth pass leaves out what moves its points by that pass or a later one, says so once, and keeps what only colours by it', () => {
  const { scene, renderer, reports, passes, put } = world();
  passes.texture(true, settings(1));
  put('plain', 1);
  put('moved', 1, reader(passes, { positionNode: ['passDepth', 1] }));
  put('later', 1, reader(passes, { positionNode: ['passColor', 2] }));
  put('coloured', 1, reader(passes, { colorNode: ['passDepth', 1] }));
  passes.draw();
  passes.draw();
  assert.deepEqual(renderer.pictures.filter((p) => p.depth).map((p) => p.drawn), [['plain', 'coloured'], ['plain', 'coloured']]);
  assert.deepEqual(reports.map(([kind, about]) => [kind, about]), [['not-mirrored', 0], ['not-mirrored', 0]]);
  assert.match(reports[0][2], /'moved' is left out of pass 1: its positionNode reads/);
  assert.match(reports[1][2], /'later' is left out of pass 1: its positionNode reads/);
  assert.ok(scene.children.every((o) => o.visible));
});

test('a depth pass of the main view leaves out the same of what the main view shows, and only there', () => {
  const { scene, eye, renderer, reports, passes, put } = world();
  passes.texture(true, settings(1, { include: 1 }));
  put('floor', 0);
  const water = put('water', 0);
  water.material.userData.lastRead = water.material.userData.lastReadByPosition = 1;
  const glass = put('glass', 0);
  glass.material.userData.lastRead = 1;
  passes.draw();
  assert.deepEqual(renderer.pictures.map((p) => p.drawn), [['floor', 'glass']]);
  assert.equal(reports.length, 1);
  renderer.render(scene, eye);
  assert.deepEqual(renderer.pictures.at(-1).drawn, ['floor', 'water', 'glass']);
});

test('a pass reads an earlier one, with its points and with its colour', () => {
  const { renderer, reports, passes, put } = world();
  passes.texture(true, settings(1));
  passes.texture(false, settings(2));
  put('first', 1);
  put('moved', 2, reader(passes, { positionNode: ['passDepth', 1] }));
  put('coloured', 2, reader(passes, { colorNode: ['passDepth', 1] }));
  put('itself', 2, reader(passes, { colorNode: ['passColor', 2] }));
  passes.draw();
  assert.deepEqual(renderer.pictures.map((p) => p.drawn), [['first'], ['moved', 'coloured']]);
  assert.equal(reports.length, 1);
  assert.match(reports[0][2], /'itself' is left out of pass 2: its material reads/);
});

test('the warm pass draws every pass as it is drawn inside, into a small target of the same formats, and none counts as drawn', () => {
  const { eye, scene, renderer, passes, put } = world();
  scene.add(new THREE.PointLight());
  put('one', 1);
  put('two', 2);
  assert.equal(passes.any, false);
  passes.warm();
  assert.equal(renderer.pictures.length, 0);
  passes.texture(true, settings(1, { once: 1 }));
  passes.texture(false, settings(2));
  assert.equal(passes.any, true);
  const render = renderer.render, told = [];
  renderer.render = function (s, camera) { told.push([passes.drawing.slot, passes.drawing.camera === camera]); render.call(this, s, camera); };
  passes.warm();
  passes.warm();
  assert.deepEqual(told, [[1, true], [2, true], [1, true], [2, true]]);
  assert.equal(passes.drawing, null);
  passes.draw();
  passes.draw();
  const [depth, colour, , , depthInside, colourInside, ...rest] = renderer.pictures;
  for (const [small, inside] of [[depth, depthInside], [colour, colourInside]]) {
    for (const key of ['drawn', 'depth', 'shadows', 'lights']) assert.deepEqual(small[key], inside[key], key);
    assert.equal(small.camera, eye);
    assert.equal(small.target.width, 8);
    assert.equal(inside.target.width, 1280);
    for (const texture of ['texture', 'depthTexture']) for (const key of ['format', 'type']) assert.equal(small.target[texture][key], inside.target[texture][key], `${texture} ${key}`);
    assert.equal(small.target.samples, inside.target.samples);
  }
  // The one that is drawn once was drawn inside, once.
  assert.deepEqual(rest.map((p) => p.drawn), [['two']]);
  assert.equal(renderer.getRenderTarget(), null);
  assert.equal(renderer.shadowMap.enabled, true);
  assert.equal(scene.overrideMaterial, null);
});

test('a pass that is drawn once is drawn again until nothing is still to join it', () => {
  const { renderer, passes, put } = world();
  passes.texture(true, settings(1, { once: 1 }));
  put('early', 1);
  passes.draw(false);
  put('late', 1);
  passes.draw(true);
  passes.draw(true);
  passes.draw(false);
  assert.deepEqual(renderer.pictures.map((p) => p.drawn), [['early'], ['early', 'late']]);
});

test('a pass says which slots show a thing', () => {
  const { passes, put } = world();
  const main = put('main', 0), one = put('one', 1), two = put('two', 2);
  assert.deepEqual([main, one, two].map(passes.slotsOf), [0, 0, 0]);
  passes.texture(true, settings(1));
  assert.deepEqual([main, one, two].map(passes.slotsOf), [0, 2, 0]);
  passes.texture(true, settings(2, { include: 1 }));
  assert.deepEqual([main, one, two].map(passes.slotsOf), [4, 2, 4]);
  assert.deepEqual(passes.includes(), [2]);
});
