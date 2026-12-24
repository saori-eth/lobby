// The outside scene has one owner (../systems/ClientStage.ts), and the order of the page's systems
// (../createClientWorld.ts) gives it the moment after every move and before every picture. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { Object3D, PerspectiveCamera } from 'three';
import './resolve-ts.mjs';

// The tablet and its panels are no systems, and are written in what Node does not run of TypeScript.
const UI = `data:text/javascript,${encodeURIComponent('export class Guide {} export class Tablet {} export class EmoteWheel {} export class PlacingBar {} export const read = () => null, save = () => {};')}`;
registerHooks({ resolve: (specifier, context, next) => (specifier.startsWith('../ui/') ? { url: UI, shortCircuit: true } : next(specifier, context)) });
globalThis.location = { search: '' };
globalThis.document = { getElementById: () => null };
globalThis.window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) });
const { createClientWorld } = await import('../createClientWorld.ts');
const { raiseCountry } = await import('../extras/world/land.ts');
const { ClientStage } = await import('../systems/ClientStage.ts');

test('the page registers its systems in the order they lean on', () => {
  const world = createClientWorld();
  const before = (first, then) => assert.ok(world.systems.indexOf(world[first]) < world.systems.indexOf(world[then]), `${first} is not before ${then}`);
  // Whoever joins is known to the entities when voice hears of them.
  before('entities', 'voice');
  before('mounts', 'emotes');
  // A box that is placed goes by where the camera stands in this tick.
  before('controls', 'placing');
  // In `postLateUpdate` the stage is called before the inside of a block is drawn, which is the first picture of a tick.
  before('stage', 'interiors');
  assert.equal(world.systems.at(-1), world.interiors);
  // In `lateUpdate` the stage has what the people inside a block hang under stand at the world's origin before the
  // entities move them. What it draws is asked for by those after it, and a failure of either is heard by the panel.
  before('graphics', 'stage');
  for (const key of ['entities', 'outsides']) before('stage', key);
  assert.equal(world.systems[0], world.hud);
});

test('nothing but the stage puts anything into the outside scene or takes it out', () => {
  const found = { scene: [], hang: [], removed: {} };
  for (const path of ['systems', 'entities', 'nodes', 'extras', 'ui'].flatMap((folder) => readdirSync(new URL(`../${folder}`, import.meta.url), { recursive: true }).filter((file) => /\.[jt]s$/.test(file)).map((file) => `${folder}/${file}`))) {
    const code = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    if (/\bstage\s*\.\s*scene\b|\bscene\b[^;]*=[^;]*\bstage\b/.test(code)) found.scene.push(path);
    if (/\.hang\(/.test(code)) found.hang.push(path);
    const removals = code.split('\n').filter(line => /\.removeFromParent\s*\(/.test(line)).map(line => line.trim());
    if (removals.length) found.removed[path] = removals;
    if (path !== 'systems/ClientStage.ts') assert.doesNotMatch(code, /(?<!#)\bscene\s*\.\s*(add|remove|attach|clear|children)\b/, path);
  }
  // Only graphics draws the street, including photographs. Only the stage hangs and detaches people.
  assert.deepEqual(found, {
    scene: ['systems/ClientGraphics.ts'],
    hang: ['systems/ClientStage.ts'],
    removed: {
      'systems/ClientStage.ts': ['object.removeFromParent();'],
      // These are children of a rig, an avatar group or a crowd group. Only the stage detaches a scene root.
      'extras/avatar/Avatar.ts': ['this.skin?.removeFromParent();', 'part.removeFromParent();', 'this.rig.bones.hips.removeFromParent();'],
      'extras/avatar/AvatarBatches.ts': ['this.mesh?.removeFromParent();'],
      'extras/avatar/AvatarSprites.ts': ['this.mesh?.removeFromParent();'],
      'extras/sculpt/SculptFigure.ts': ['this.object.removeFromParent();'],
      'extras/sculpt/SculptSkeleton.ts': ['for (const bone of this.#shoulders) bone.removeFromParent();'],
    },
  });
});

test('street photos restore the view after preload and failure, with no pixel readback during preload', () => {
  const { graphics, stage } = createClientWorld();
  const camera = new PerspectiveCamera(), photo = { width: 512, height: 384 };
  const previous = {};
  let target = previous, visible, draws = 0;
  graphics.view = new PerspectiveCamera();
  stage.geometry = { update(view) { visible = view; } };
  graphics.renderer = {
    coordinateSystem: camera.coordinateSystem, reversedDepthBuffer: false,
    getRenderTarget: () => target,
    setRenderTarget(value) { target = value; },
    render(scene, view) {
      assert.equal(scene, stage.scene);
      assert.equal(view, camera);
      assert.equal(visible, camera);
      assert.equal(target, photo);
      if (++draws === 2) throw new Error('draw failed');
    },
  };
  assert.equal(graphics.photographStreet(camera, photo, true), undefined);
  assert.equal(draws, 1);
  assert.equal(visible, graphics.view);
  assert.equal(target, previous);
  assert.throws(() => graphics.photographStreet(camera, photo), /draw failed/);
  assert.equal(visible, graphics.view);
  assert.equal(target, previous);
});

test('a sky or a ground that cannot be made is said, and ends the start of the world', () => {
  const stage = new ClientStage({});
  const heard = [];
  stage.on('failed', (error) => heard.push(error));
  const error = new Error('no canvas');
  globalThis.window = { matchMedia() { throw error; } };
  assert.throws(() => stage.init(), error);
  assert.deepEqual(heard, [error]);
});

test('the world does not wait for the sky: the stage is made without it and painted once when it has been baked', async () => {
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  const stage = new ClientStage({ graphics: { rig: new Object3D() } });
  let baked;
  stage.init({ sky: new Promise((resolve) => { baked = resolve; }) });
  assert.ok(stage.scene.getObjectByName('Sky'));
  assert.equal(stage.painted, false);
  baked({ data: new Uint8Array(4 * 4 * 4), width: 4, height: 4, wet: new Uint8Array(256 * 256), country: raiseCountry(), horizon: { data: new Uint8Array(4 * 4 * 4), width: 4, height: 4 } });
  await Promise.resolve();
  assert.equal(stage.painted, true);
  const failing = new ClientStage({ graphics: { rig: new Object3D() } }), heard = [], error = new Error('no memory');
  failing.on('failed', (one) => heard.push(one));
  failing.init({ sky: Promise.reject(error) });
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual([heard, failing.painted], [[error], false]);
});
