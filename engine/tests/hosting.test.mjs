// What a host world promises of its `Hosting` and its `Ticker`; what it promises of its network is in
// ./network.test.mjs. Run it with `node --test 'engine/tests/*.test.mjs'`. Node takes the types off the sources as it loads them, so this
// tests the very files a host runs. Nothing here touches a file system or a network: the folder, the
// folder format, the check and the network are the stand-ins of ./fakes.mjs, and the world is ticked by
// hand, at whatever time a test names.
//
// The first six tests are those of the watch this replaces (apps/bot/src/watch.rs), one for one. One rule
// is not the watch's any more: a reading during which a file changed is put in force by nobody, where the
// watch handed it on and read again.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FakeFolder, FakeNetwork, deferred, fakeFormat, nameOf, sceneOf } from './fakes.mjs';

// Imported only now, so that the hook of ./resolve-ts.mjs is there for what these import in turn.
const { System } = await import('../core/System.ts');
const { World } = await import('../core/World.ts');
const { Hosting } = await import('../systems/Hosting.ts');
const { Ticker, TICK_MS } = await import('../systems/Ticker.ts');

/** The time on the world's clock at which a test begins, in milliseconds, and the time between two looks. */
const T = 60_000;
const POLL = 1000;

const BOX = [10, -20, 16, 12, 8];
const BOUNDS = Int32Array.of(...BOX, 8);

/** A folder with one entity, whose module is `pillar.js`. */
const ONE_PILLAR = { 'scene.json': sceneOf(['pillar.js']), 'pillar.js': '// a pillar' };

/** Everything that was begun with promises that are already settled has run once this is done. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A world of a fake network and `Hosting`, initialised, with its clock at `T`. `files` are the folder's at
 * the start, `options` go into the hosting options over the defaults, and `events` collects everything
 * `Hosting` emits, each as its name and what came with it. `tick(ms)` ticks the world at that time and
 * waits for what the tick began.
 */
async function host({ files = {}, options = {}, limits = {} } = {}) {
  const folder = new FakeFolder();
  for (const [path, text] of Object.entries(files)) folder.write(path, text);
  const format = fakeFormat({ log: folder.log, ...limits });
  const world = new World();
  const network = world.register('network', FakeNetwork);
  const hosting = world.register('hosting', Hosting);
  const events = [];
  for (const name of ['sceneLoaded', 'folderFailed', 'claimRefused']) {
    hosting.on(name, (...given) => events.push([name, ...given]));
  }
  await world.init({ hosting: { box: BOX, maxVisitors: 8, at: [12.5, -3], folder, format, ...options } });
  world.resync(T);
  const tick = async (ms) => {
    world.tick(ms);
    await settled();
  };
  return { world, folder, format, network, hosting, events, tick };
}

/** The events named `name`, without the name. */
const heard = (events, name) => events.filter(([called]) => called === name).map(([, ...given]) => given);

// --- the watch's tests ---

test('a folder is read at the first look and again only when a file it names has changed', async () => {
  const { folder, network, events, tick } = await host({
    files: { ...ONE_PILLAR, 'notes.txt': 'nothing names this file' },
  });
  await tick(T);
  assert.deepEqual(folder.reads(), ['scene.json', 'pillar.js']);
  assert.deepEqual(network.served(), ['// a pillar']);

  // Nothing changed: looking again reads nothing, however often.
  for (const seconds of [1, 2, 3]) {
    folder.forget();
    await tick(T + POLL * seconds);
    assert.deepEqual(folder.looks(), ['scene.json', 'pillar.js']);
    assert.deepEqual(folder.reads(), []);
  }
  // A file the scene does not name is not the folder's content.
  folder.write('notes.txt', 'and it can change as it likes');
  await tick(T + POLL * 4);
  assert.deepEqual(folder.reads(), []);

  // A module that changes is read at the next look, and not before one is due.
  folder.write('pillar.js', '// a taller pillar');
  folder.forget();
  await tick(T + POLL * 4 + 999);
  assert.deepEqual(folder.log, [], 'the folder was looked at before a look was due');
  await tick(T + POLL * 5);
  assert.deepEqual(folder.reads(), ['scene.json', 'pillar.js']);
  assert.deepEqual(network.served(), ['// a taller pillar']);
  folder.forget();
  await tick(T + POLL * 6);
  assert.deepEqual(folder.reads(), []);

  // So is the scene file.
  folder.write('scene.json', sceneOf(['pillar.js'], { position: [2, 0, 2] }));
  await tick(T + POLL * 7);
  assert.equal(network.calls('setScene').length, 3);
  assert.equal(heard(events, 'sceneLoaded').length, 3);
  assert.deepEqual(heard(events, 'folderFailed'), []);
});

test('a file written while the folder is read is read again at the next look', async () => {
  const { folder, network, events, tick } = await host({ files: ONE_PILLAR });
  /** Writes `text` to `path` at the moment that file has been read, once. */
  const writeDuringTheReading = (path, text) => {
    folder.afterRead = (read) => {
      if (read !== path) return;
      folder.afterRead = undefined;
      folder.write(path, text);
    };
  };
  await tick(T);
  await tick(T + POLL);
  assert.equal(network.calls('setScene').length, 1);

  // An editor saves the scene file, which now names a module it did not name before, and then that module.
  // The host reads the folder in between: the module is half written when it is read, and whole before the
  // host has looked at the folder again.
  folder.write('scene.json', sceneOf(['column.js']));
  folder.write('column.js', '// half a col');
  writeDuringTheReading('column.js', '// a column, whole');
  await tick(T + POLL * 2);
  assert.deepEqual(network.served(), ['// a pillar'], 'half a file was put in force');
  await tick(T + POLL * 3);
  assert.deepEqual(
    network.served(),
    ['// a column, whole'],
    'the folder was not read again although a file it names for the first time was written during the reading',
  );
  folder.forget();
  await tick(T + POLL * 4);
  assert.deepEqual(folder.reads(), [], 'a reading nothing was written during is not repeated');

  // The same for a file the reading before named already, and for the scene file itself.
  folder.write('column.js', '// half a tal');
  writeDuringTheReading('column.js', '// a taller column');
  await tick(T + POLL * 5);
  assert.deepEqual(network.served(), ['// a column, whole']);
  await tick(T + POLL * 6);
  assert.deepEqual(network.served(), ['// a taller column']);
  folder.forget();
  await tick(T + POLL * 7);
  assert.deepEqual(folder.reads(), []);

  folder.write('scene.json', '{"entities": [');
  writeDuringTheReading('scene.json', sceneOf(['column.js']));
  folder.forget();
  await tick(T + POLL * 8);
  assert.deepEqual(folder.reads(), ['scene.json']);
  assert.deepEqual(heard(events, 'folderFailed'), [], 'half a scene file was reported as the folder failing');
  folder.forget();
  await tick(T + POLL * 9);
  assert.deepEqual(folder.reads(), ['scene.json', 'column.js']);
  assert.deepEqual(network.served(), ['// a taller column']);
  folder.forget();
  await tick(T + POLL * 10);
  assert.deepEqual(folder.reads(), []);
  assert.deepEqual(heard(events, 'folderFailed'), []);
});

test('a link replaced by the file it pointed to is noticed though time and length are the same', async () => {
  const { folder, network, events, tick } = await host({
    files: { 'scene.json': sceneOf(['pillar.js']), 'real.js': '// a pillar' },
  });
  folder.put('pillar.js', { kind: 'link' });
  await tick(T);
  assert.deepEqual(events, [['folderFailed', ['pillar.js: cannot be used (link)'], undefined]], 'a link is not followed');
  // What the link points to is not the folder's content, so it can change as it likes.
  folder.write('real.js', '// a taller pillar');
  folder.forget();
  await tick(T + POLL);
  assert.deepEqual(folder.reads(), []);

  // The file is put where the link was, as a copy that keeps the time it was written at does.
  folder.write('pillar.js', '// a taller pillar', folder.modified('real.js'));
  await tick(T + POLL * 2);
  assert.deepEqual(network.served(), ['// a taller pillar']);
  folder.forget();
  await tick(T + POLL * 3);
  assert.deepEqual(folder.reads(), []);
});

test('a look runs beside the ticks, which go on while the folder is read', async () => {
  const { folder, network, tick } = await host({ files: ONE_PILLAR });

  // A folder that takes its time: the reading does not get on until the test lets it.
  let gate = deferred();
  folder.held = gate.promise;
  await tick(T);
  assert.deepEqual(folder.reads(), ['scene.json'], 'a look runs');
  assert.equal(network.served(), undefined);
  // The world is not held with it: it ticks, the pose goes out, and a look that would be due is not started
  // beside the one that runs.
  folder.forget();
  await tick(T + 400);
  await tick(T + POLL * 5);
  assert.equal(network.poses.length, 3);
  assert.deepEqual(folder.log, []);
  folder.held = undefined;
  gate.resolve();
  await settled();
  assert.deepEqual(network.served(), ['// a pillar']);

  // The look took longer than the time between two, so the next one is due as soon as it is over.
  folder.forget();
  await tick(T + POLL * 5 + 1);
  assert.deepEqual(folder.looks(), ['scene.json', 'pillar.js']);
  assert.deepEqual(folder.reads(), [], 'a look that finds nothing changed reads nothing');

  // A look that is over in time: the next is due a second after it began, not after it ended.
  const began = T + POLL * 7;
  gate = deferred();
  folder.held = gate.promise;
  folder.write('pillar.js', '// a taller pillar');
  await tick(began);
  await tick(began + 600);
  folder.held = undefined;
  gate.resolve();
  await settled();
  assert.deepEqual(network.served(), ['// a taller pillar']);
  folder.forget();
  await tick(began + POLL - 1);
  assert.deepEqual(folder.log, [], 'a look before one is due is not started');
  await tick(began + POLL);
  assert.deepEqual(folder.looks(), ['scene.json', 'pillar.js']);
});

test('a folder that loads is served only if it passes the check', async () => {
  const BUILDS = 'export function build(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }';
  const BUILDS_TALLER = 'export function build(mesh) { mesh.box(0, 0.5, 0, 0.5, 1, 0.5); }';
  const REACHES_OUT = 'export function build(mesh) { mesh.box(0, 1, 0, 1, 2, 1); }';
  let folder;
  let checks = 0;
  // The check reads the folder for itself, as the real one does.
  const check = async () => {
    checks += 1;
    const module = folder.text('pillar.js');
    if (!module.includes('export function build')) return ['entity 1 (pillar.js): FAILED while running (no-build)'];
    if (module === REACHES_OUT) return ['entity 1 (pillar.js): REFUSED after building (mesh-outside)'];
    return [];
  };
  const made = await host({ files: { ...ONE_PILLAR, 'pillar.js': BUILDS }, options: { check } });
  const { network, hosting, events, tick } = made;
  folder = made.folder;
  await tick(T);
  assert.deepEqual(network.served(), [BUILDS]);
  const first = network.ownScene();

  // The module is a file like any other, and no module: the folder loads and is not served.
  folder.write('pillar.js', '// a pillar, later');
  await tick(T + POLL);
  assert.deepEqual(heard(events, 'folderFailed'), [[['entity 1 (pillar.js): FAILED while running (no-build)'], first]]);
  assert.equal(network.ownScene(), first, 'the scene in force did not stay');
  assert.deepEqual(network.served(), [BUILDS]);
  // The same state of the folder is not checked, and its failure not told, again.
  await tick(T + POLL * 2);
  assert.equal(checks, 2);
  assert.equal(heard(events, 'folderFailed').length, 1);

  // A module that draws outside its entity's box is built and then refused.
  folder.write('pillar.js', REACHES_OUT);
  await tick(T + POLL * 3);
  assert.deepEqual(heard(events, 'folderFailed')[1], [['entity 1 (pillar.js): REFUSED after building (mesh-outside)'], first]);
  assert.deepEqual(hosting.status().folderErrors, ['entity 1 (pillar.js): REFUSED after building (mesh-outside)']);

  folder.write('pillar.js', BUILDS_TALLER);
  await tick(T + POLL * 4);
  assert.deepEqual(network.served(), [BUILDS_TALLER]);
  assert.deepEqual(hosting.status().folderErrors, []);
  assert.equal(heard(events, 'sceneLoaded').length, 2);
  assert.equal(checks, 4);
});

test('a folder that fails to load is read again only once it has changed', async () => {
  const { folder, network, hosting, events, tick } = await host();

  // No scene file at all.
  await tick(T);
  assert.deepEqual(events, [['folderFailed', ['scene.json: cannot be used (not-found)'], undefined]]);
  folder.forget();
  await tick(T + POLL);
  assert.deepEqual(folder.reads(), []);
  assert.equal(events.length, 1, 'the same failure was reported twice');

  // A scene file that names a module that is not there.
  folder.write('scene.json', sceneOf(['pillar.js']));
  await tick(T + POLL * 2);
  assert.deepEqual(events[1], ['folderFailed', ['pillar.js: cannot be used (not-found)'], undefined]);
  folder.forget();
  await tick(T + POLL * 3);
  assert.deepEqual(folder.looks(), ['scene.json', 'pillar.js'], 'the missing file is not watched for');
  assert.deepEqual(folder.reads(), []);
  assert.equal(events.length, 2);

  // The module appears, and the missing file was watched for.
  folder.write('pillar.js', '// a pillar');
  await tick(T + POLL * 4);
  assert.deepEqual(network.served(), ['// a pillar']);
  const scene = network.ownScene();
  assert.equal(events[2][0], 'sceneLoaded');

  // And when the module goes again the folder fails again, once, and the scene stays.
  folder.remove('pillar.js');
  await tick(T + POLL * 5);
  assert.deepEqual(events[3], ['folderFailed', ['pillar.js: cannot be used (not-found)'], scene]);
  await tick(T + POLL * 6);
  assert.equal(events.length, 4);
  assert.equal(network.ownScene(), scene);
  assert.deepEqual(hosting.status().folderErrors, ['pillar.js: cannot be used (not-found)']);
});

// --- what Hosting does, by the numbers of its plan ---

test('1. on start the box is claimed, and the first look is due at the first tick', async () => {
  const { folder, network, hosting, tick } = await host({ files: ONE_PILLAR });
  assert.deepEqual(network.log, [['claim', BOX, 8]]);
  assert.deepEqual(folder.log, [], 'the folder was looked at before a tick');
  assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 8, live: false });
  await tick(T);
  assert.deepEqual(folder.reads(), ['scene.json', 'pillar.js']);
  network.say('blockLive', BOUNDS);
  assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 8, live: true });
  network.say('blockSuspended');
  assert.equal(hosting.status().block.live, false);
  assert.equal(network.calls('claim').length, 1, 'a block that is suspended is claimed again by the client itself');
});

test('1. a world that hosts and was given no hosting options does not start', async () => {
  const world = new World();
  const network = world.register('network', FakeNetwork);
  const hosting = world.register('hosting', Hosting);
  await assert.rejects(world.init({}), /needs the `hosting` options/);
  assert.deepEqual(network.log, []);
  // Ending what never started asks nothing of the network.
  world.destroy();
  assert.deepEqual(network.log, [['destroy']]);
  await hosting.left();
});

test('2. every tick hands the network the pose of a figure standing at its place', async () => {
  const { network, tick } = await host({ files: ONE_PILLAR });
  assert.equal(network.poses.length, 0);
  await tick(T);
  await tick(T + 100);
  await tick(T + 200);
  const pose = new Array(29).fill(0);
  // The position on the ground, then the head 1.6 m above it with no turn; no velocity and no hand.
  [pose[0], pose[2]] = [12.5, -3];
  [pose[6], pose[7], pose[8]] = [12.5, Math.fround(1.6), -3];
  pose[12] = 1;
  assert.deepEqual(network.poses, [pose, pose, pose]);
});

test('2. the next look is due pollMs after the last began, and pollMs is 1000 unless given', async () => {
  const quick = await host({ files: ONE_PILLAR, options: { pollMs: 250 } });
  await quick.tick(T);
  quick.folder.forget();
  await quick.tick(T + 249);
  assert.deepEqual(quick.folder.log, []);
  await quick.tick(T + 250);
  assert.deepEqual(quick.folder.looks(), ['scene.json', 'pillar.js']);
  quick.folder.forget();
  await quick.tick(T + 499);
  assert.deepEqual(quick.folder.log, []);
  await quick.tick(T + 500);
  assert.deepEqual(quick.folder.looks(), ['scene.json', 'pillar.js']);

  const usual = await host({ files: ONE_PILLAR });
  await usual.tick(T);
  usual.folder.forget();
  await usual.tick(T + 999);
  assert.deepEqual(usual.folder.log, []);
  await usual.tick(T + 1000);
  assert.deepEqual(usual.folder.looks(), ['scene.json', 'pillar.js']);
});

test('3. a look looks at the scene file and the files the last reading named, and reads nothing if none changed', async () => {
  const { folder, network, tick } = await host({
    files: { 'scene.json': sceneOf(['b.js', 'a.js']), 'a.js': '// a', 'b.js': '// b', 'c.js': '// c' },
  });
  await tick(T);
  folder.forget();
  await tick(T + POLL);
  assert.deepEqual(folder.log, [['look', 'scene.json'], ['look', 'a.js'], ['look', 'b.js']]);

  // The scene file names another file: that one is watched from then on, and the one it names no longer is not.
  folder.write('scene.json', sceneOf(['c.js', 'a.js']));
  await tick(T + POLL * 2);
  assert.deepEqual(network.served(), ['// a', '// c']);
  folder.write('b.js', '// b, changed');
  folder.forget();
  await tick(T + POLL * 3);
  assert.deepEqual(folder.log, [['look', 'scene.json'], ['look', 'a.js'], ['look', 'c.js']]);
});

test('4. a reading reads the scene file, asks for the names, reads each file, and has them loaded', async () => {
  const { folder, format, tick } = await host({
    files: { 'scene.json': sceneOf(['b.js', 'a.js']), 'a.js': '// a', 'b.js': '// b' },
    options: { check: async () => (folder.log.push(['check']), []) },
  });
  await tick(T);
  assert.deepEqual(folder.log, [
    ['read', 'scene.json', format.sceneFileLimit],
    ['names'],
    ['read', 'a.js', format.fileLimit],
    ['read', 'b.js', format.fileLimit],
    ['load', ['scene.json', 'a.js', 'b.js']],
    ['check'],
    ['look', 'scene.json'],
    ['look', 'a.js'],
    ['look', 'b.js'],
  ]);
});

test('4. a file that cannot be used reaches the format as why, and a scene file that cannot is loaded alone', async () => {
  const long = await host({
    files: { 'scene.json': sceneOf(['big.js', 'pipe.js']), 'big.js': 'x'.repeat(31) },
    limits: { fileLimit: 30 },
  });
  long.folder.put('pipe.js', { kind: 'not-a-file' });
  await long.tick(T);
  assert.deepEqual(long.events, [
    ['folderFailed', ['big.js: is 31 bytes long', 'pipe.js: cannot be used (not-a-file)'], undefined],
  ]);

  // The scene file has a limit of its own.
  const scene = await host({ files: ONE_PILLAR, limits: { sceneFileLimit: 10 } });
  await scene.tick(T);
  assert.deepEqual(scene.folder.log, [
    ['read', 'scene.json', 10],
    ['load', ['scene.json']],
    ['look', 'scene.json'],
  ]);
  assert.deepEqual(scene.events, [
    ['folderFailed', [`scene.json: is ${ONE_PILLAR['scene.json'].length} bytes long`], undefined],
  ]);
});

test('5. the check is run on a reading that loaded, with the reading, and on no other', async () => {
  const checked = [];
  const { folder, events, tick } = await host({
    files: { 'scene.json': sceneOf(['pillar.js']) },
    options: { check: async (reading) => (checked.push(reading), []) },
  });
  await tick(T);
  assert.equal(checked.length, 0, 'a folder that did not load was checked');
  folder.write('pillar.js', '// a pillar');
  await tick(T + POLL);
  assert.equal(checked.length, 1);
  const [[manifest, reading]] = heard(events, 'sceneLoaded');
  assert.equal(checked[0], reading);
  assert.deepEqual(
    { files: reading.files, errors: reading.errors, name: reading.name, entities: reading.entities },
    { files: ['pillar.js'], errors: [], name: manifest, entities: 1 },
  );
});

test('5. a check that could not be made is no verdict: it is told once, and made again after 5 s and then every 30 s', async () => {
  let checks = 0;
  /** What the next checks do: fail to be made with this reason, or pass if there is none left. */
  const reasons = ['no such program', 'no such program', 'no such program', 'it took too long'];
  const { network, hosting, events, tick } = await host({
    files: ONE_PILLAR,
    options: {
      check: async () => {
        checks += 1;
        const reason = reasons.shift();
        if (reason !== undefined) throw new Error(reason);
        return [];
      },
    },
  });
  /** Ticks once a second from `from` to `to`, both in seconds after `T`, and gives how many checks ran. */
  const seconds = async (from, to) => {
    for (let second = from; second <= to; second += 1) await tick(T + second * POLL);
    return checks;
  };
  assert.equal(await seconds(0, 4), 1, 'the folder is not checked again at every look');
  assert.deepEqual(events, [['folderFailed', ['the check could not be made: no such program'], undefined]]);
  assert.equal(network.ownScene(), undefined, 'a folder whose check broke is not served');
  assert.deepEqual(hosting.status().folderErrors, ['the check could not be made: no such program']);

  // Five seconds after the first, and thirty after each one that follows.
  assert.equal(await seconds(5, 5), 2);
  assert.equal(await seconds(6, 34), 2);
  assert.equal(await seconds(35, 35), 3);
  assert.equal(await seconds(36, 64), 3);
  assert.equal(events.length, 1, 'the same reason is not told again');
  assert.equal(hosting.status().sceneLoadFailures, 1);

  // Another reason is told, and the check that is made at last puts the folder in force.
  assert.equal(await seconds(65, 65), 4);
  assert.deepEqual(events.at(-1), ['folderFailed', ['the check could not be made: it took too long'], undefined]);
  assert.equal(await seconds(66, 95), 5);
  assert.deepEqual(heard(events, 'sceneLoaded').map(([manifest]) => manifest), [network.ownScene()]);
  assert.deepEqual(hosting.status().folderErrors, []);
  assert.equal(await seconds(96, 130), 5, 'a check that was made is not made again');
});

test('5. after a check that could not be made, a changed folder is checked at the next look, and a verdict ends the waiting', async () => {
  let checks = 0;
  let broken = true;
  const { folder, network, events, tick } = await host({
    files: ONE_PILLAR,
    options: {
      checkRetryMs: [20_000],
      check: async () => {
        checks += 1;
        if (broken) throw new Error('no such program');
        return ['pillar.js: too tall'];
      },
    },
  });
  await tick(T);
  assert.equal(checks, 1);
  broken = false;
  folder.write('pillar.js', '// a taller pillar');
  await tick(T + POLL);
  assert.equal(checks, 2, 'the changed folder was not checked at the next look');
  assert.deepEqual(events.at(-1), ['folderFailed', ['pillar.js: too tall'], undefined]);
  // The verdict stands: the folder is not checked again when the wait of the broken check is over.
  for (let second = 2; second <= 45; second += 1) await tick(T + second * POLL);
  assert.equal(checks, 2);
  assert.equal(network.ownScene(), undefined);
});

test('5. reload of a folder whose check cannot be made tells so each time it is asked', async () => {
  const { hosting, events, tick } = await host({
    files: ONE_PILLAR,
    options: { check: async () => Promise.reject(new Error('no such program')) },
  });
  await tick(T);
  const lines = ['the check could not be made: no such program'];
  assert.deepEqual(await hosting.reload(), { ok: false, errors: lines });
  assert.deepEqual(await hosting.reload(), { ok: false, errors: lines });
  assert.deepEqual(events, [['folderFailed', lines, undefined], ['folderFailed', lines, undefined], ['folderFailed', lines, undefined]]);
});

test('6. a file that changes while the folder is checked puts nothing in force, and the next look reads again', async () => {
  let folder;
  let checks = 0;
  const check = async () => {
    checks += 1;
    // The first check passes what it was given, while an editor saves the module again under it.
    if (checks === 1) folder.write('pillar.js', '// saved under the check');
    return [];
  };
  const made = await host({ files: ONE_PILLAR, options: { check } });
  const { network, events, tick } = made;
  folder = made.folder;
  await tick(T);
  assert.equal(checks, 1);
  assert.deepEqual(network.calls('setScene'), [], 'a reading that was not steady was put in force');
  assert.deepEqual(events, []);

  folder.forget();
  await tick(T + POLL);
  assert.deepEqual(folder.reads(), ['scene.json', 'pillar.js']);
  assert.equal(checks, 2);
  assert.deepEqual(network.served(), ['// saved under the check']);
  folder.forget();
  await tick(T + POLL * 2);
  assert.deepEqual(folder.reads(), []);
});

test('7. a reading that fails keeps the scene in force, and is counted and shown', async () => {
  const { folder, network, hosting, events, tick } = await host({ files: ONE_PILLAR });
  network.peers = ['aa', 'bb'];
  await tick(T);
  const scene = network.ownScene();
  assert.deepEqual(hosting.status(), {
    folder: 'fake:block',
    block: { box: BOX, maxVisitors: 8, live: false },
    scene,
    folderErrors: [],
    visitors: ['aa', 'bb'],
    sceneLoads: 1,
    sceneLoadFailures: 0,
  });

  folder.write('pillar.js', '');
  await tick(T + POLL);
  await tick(T + POLL * 2);
  assert.deepEqual(heard(events, 'folderFailed'), [[['pillar.js: is empty'], scene]]);
  assert.deepEqual(network.calls('setScene').length, 1);
  assert.deepEqual(network.calls('clearScene'), []);
  const status = hosting.status();
  assert.equal(status.scene, scene);
  assert.deepEqual(status.folderErrors, ['pillar.js: is empty']);
  assert.deepEqual([status.sceneLoads, status.sceneLoadFailures], [1, 1]);
});

test('7. a scene the network does not take is a reading that failed', async () => {
  const { network, hosting, events, tick } = await host({ files: ONE_PILLAR });
  network.refuses = 'the manifest cannot be read';
  await tick(T);
  await tick(T + POLL);
  assert.deepEqual(events, [['folderFailed', ['the manifest cannot be read'], undefined]]);
  assert.equal(hosting.status().scene, undefined);
});

test('7. a folder that cannot be read at all is told once, and read again at every look', async () => {
  const { folder, network, hosting, events, tick } = await host({ files: ONE_PILLAR });
  folder.onLook = () => {
    throw new Error('the disk is gone');
  };
  await tick(T);
  await tick(T + POLL);
  await tick(T + POLL * 2);
  assert.deepEqual(events, [['folderFailed', ['fake:block: the disk is gone'], undefined]]);
  assert.equal(hosting.status().sceneLoadFailures, 1);
  assert.deepEqual(await hosting.reload(), { ok: false, errors: ['fake:block: the disk is gone'] });

  folder.onLook = undefined;
  await tick(T + POLL * 4);
  assert.deepEqual(network.served(), ['// a pillar']);
  assert.deepEqual(hosting.status().folderErrors, []);
});

test('8. a reading that passes is put in force with the manifest and the bytes of every file', async () => {
  const { network, events, tick } = await host({
    files: {
      'scene.json': JSON.stringify({
        entities: [
          { id: 2, module: 'parts/lamp.js', assets: ['parts/glow.txt'] },
          { id: 1, module: 'pillar.js' },
          { id: 3, module: 'pillar.js' },
        ],
      }),
      'pillar.js': '// a pillar',
      'parts/lamp.js': '// a lamp',
      'parts/glow.txt': 'amber',
    },
  });
  await tick(T);
  const [[manifest, reading]] = heard(events, 'sceneLoaded');
  assert.deepEqual(reading.files, ['parts/glow.txt', 'parts/lamp.js', 'pillar.js']);
  // The fake network gives a manifest the name of its bytes, so it was handed the reading's own.
  assert.equal(manifest, nameOf(reading.manifest));
  assert.deepEqual(network.calls('setScene'), [[manifest, ['amber', '// a lamp', '// a pillar']]]);
});

test('8. sceneLoaded is emitted only when the scene in force is another', async () => {
  const { folder, network, hosting, events, tick } = await host({ files: ONE_PILLAR });
  await tick(T);
  const scene = network.ownScene();
  assert.equal(heard(events, 'sceneLoaded').length, 1);

  // The module is saved again as it was: the folder is read and put in force, and it is the same scene.
  folder.write('pillar.js', '// a pillar');
  await tick(T + POLL);
  assert.equal(network.calls('setScene').length, 2);
  // A manifest holds no file names, so a file under another name is the same scene too.
  folder.write('column.js', '// a pillar');
  folder.write('scene.json', sceneOf(['column.js']));
  await tick(T + POLL * 2);
  assert.equal(network.calls('setScene').length, 3);
  assert.equal(network.ownScene(), scene);
  assert.equal(heard(events, 'sceneLoaded').length, 1);
  assert.equal(hosting.status().sceneLoads, 1);

  folder.write('column.js', '// a column');
  await tick(T + POLL * 3);
  assert.equal(heard(events, 'sceneLoaded').length, 2);
  assert.equal(heard(events, 'sceneLoaded')[1][0], network.ownScene());
  assert.notEqual(network.ownScene(), scene);
  assert.equal(hosting.status().sceneLoads, 2);
});

for (const why of ['taken', 'identity-hosting']) {
  test(`9. a claim refused as ${why} is made again after claimRetryMs, once`, async () => {
    const { network, hosting, events, tick } = await host({ files: ONE_PILLAR });
    await tick(T);
    network.say('blockRefused', BOUNDS, why);
    assert.deepEqual(heard(events, 'claimRefused'), [[why, 10_000]]);
    assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 8, live: false, refused: why });
    await tick(T + 9_999);
    assert.equal(network.calls('claim').length, 1, 'the block was claimed again too early');
    await tick(T + 10_000);
    assert.deepEqual(network.calls('claim'), [[BOX, 8], [BOX, 8]]);
    await tick(T + 30_000);
    assert.equal(network.calls('claim').length, 2);

    // Refused again, it is claimed again; granted, it is left alone.
    network.say('blockRefused', BOUNDS, why);
    await tick(T + 40_000);
    assert.equal(network.calls('claim').length, 3);
    network.say('blockLive', BOUNDS);
    assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 8, live: true });
    await tick(T + 60_000);
    assert.equal(network.calls('claim').length, 3);
    assert.equal(heard(events, 'claimRefused').length, 2);
  });
}

for (const why of ['out-of-bounds', 'not-owner']) {
  test(`9. a claim refused as ${why} is reported once and not made again`, async () => {
    const { network, hosting, events, tick } = await host({ files: ONE_PILLAR });
    await tick(T);
    network.say('blockRefused', BOUNDS, why);
    await tick(T + 10_000);
    await tick(T + 100_000);
    assert.deepEqual(heard(events, 'claimRefused'), [[why, undefined]]);
    assert.equal(network.calls('claim').length, 1);
    assert.equal(hosting.status().block.refused, why);
    // The folder is served all the same: the scene is ready if the block is ever granted.
    assert.deepEqual(network.served(), ['// a pillar']);
  });
}

test('9. claimRetryMs says how long after a refusal the block is claimed again, and a grant meanwhile calls it off', async () => {
  const { network, events, tick } = await host({ files: ONE_PILLAR, options: { claimRetryMs: 300 } });
  await tick(T);
  network.say('blockRefused', BOUNDS, 'taken');
  assert.deepEqual(heard(events, 'claimRefused'), [['taken', 300]]);
  await tick(T + 299);
  assert.equal(network.calls('claim').length, 1);
  await tick(T + 300);
  assert.equal(network.calls('claim').length, 2);

  network.say('blockRefused', BOUNDS, 'taken');
  network.say('blockLive', BOUNDS);
  await tick(T + 1_000);
  assert.equal(network.calls('claim').length, 2);
});

test('reload reads the folder now, changed or not, and gives what became of the reading', async () => {
  const { folder, network, hosting, events } = await host({ files: ONE_PILLAR });
  // No tick is needed: the reading begins at the call.
  const first = await hosting.reload();
  const scene = network.ownScene();
  assert.deepEqual(first, { ok: true, manifest: scene, changed: true });
  assert.equal(heard(events, 'sceneLoaded').length, 1);

  folder.forget();
  assert.deepEqual(await hosting.reload(), { ok: true, manifest: scene, changed: false });
  assert.deepEqual(folder.reads(), ['scene.json', 'pillar.js'], 'a folder that looks unchanged was not read');
  assert.equal(heard(events, 'sceneLoaded').length, 1);

  folder.write('pillar.js', '// a taller pillar');
  const taller = await hosting.reload();
  assert.deepEqual(taller, { ok: true, manifest: network.ownScene(), changed: true });
  assert.notEqual(taller.manifest, scene);
});

test('reload of a folder that fails gives its errors and the scene that stays, each time it is asked', async () => {
  const empty = await host();
  assert.deepEqual(await empty.hosting.reload(), { ok: false, errors: ['scene.json: cannot be used (not-found)'] });

  const { folder, network, hosting, events } = await host({ files: ONE_PILLAR });
  await hosting.reload();
  const scene = network.ownScene();
  folder.remove('pillar.js');
  const failed = { ok: false, errors: ['pillar.js: cannot be used (not-found)'], inForce: scene };
  assert.deepEqual(await hosting.reload(), failed);
  assert.deepEqual(await hosting.reload(), failed);
  // A reading that was asked for is reported as any other, though the folder is as it was.
  assert.equal(heard(events, 'folderFailed').length, 2);
  assert.equal(hosting.status().sceneLoadFailures, 2);
});

test('reload while a look runs is answered by a reading that began after it was asked', async () => {
  const { folder, network, hosting, events, tick } = await host({ files: ONE_PILLAR });
  const gate = deferred();
  folder.held = gate.promise;
  await tick(T);
  assert.deepEqual(folder.reads(), ['scene.json']);
  let outcome;
  hosting.reload().then((given) => (outcome = given));
  const second = hosting.reload();
  await settled();
  assert.equal(outcome, undefined);
  assert.deepEqual(folder.reads(), ['scene.json'], 'a second reading was begun beside the one that runs');

  folder.held = undefined;
  gate.resolve();
  await settled();
  assert.deepEqual(folder.reads(), ['scene.json', 'pillar.js', 'scene.json', 'pillar.js']);
  // The look that ran put the scene in force, so the reading the reloads waited for found it there.
  assert.deepEqual(outcome, { ok: true, manifest: network.ownScene(), changed: false });
  assert.deepEqual(await second, outcome);
  assert.equal(heard(events, 'sceneLoaded').length, 1);
  // The reading that was asked for began a look like any other, so the next is due a second after it.
  folder.forget();
  await tick(T + POLL - 1);
  assert.deepEqual(folder.log, []);
});

test('reload of a folder that changes while it is read is answered by the next reading that is steady', async () => {
  const { folder, network, hosting, tick } = await host({ files: ONE_PILLAR });
  folder.afterRead = (path) => {
    if (path !== 'pillar.js') return;
    folder.afterRead = undefined;
    folder.write('pillar.js', '// a pillar, whole');
  };
  let outcome;
  hosting.reload().then((given) => (outcome = given));
  await settled();
  assert.equal(outcome, undefined);
  assert.equal(network.served(), undefined);
  await tick(T + POLL - 1);
  assert.equal(outcome, undefined);
  await tick(T + POLL);
  assert.deepEqual(outcome, { ok: true, manifest: network.ownScene(), changed: true });
  assert.deepEqual(network.served(), ['// a pillar, whole']);
});

test('10. destroy gives the block up and then says goodbye, before the network ends', async () => {
  const { world, network, hosting, events, tick } = await host({ files: ONE_PILLAR });
  await tick(T);
  const scene = network.ownScene();
  network.log.length = 0;
  events.length = 0;
  const gone = deferred();
  network.leaving = gone.promise;
  world.destroy();
  assert.deepEqual(network.log, [['release'], ['leave'], ['destroy']]);

  // `left` is done when the goodbye is.
  let left = false;
  hosting.left().then(() => (left = true));
  await settled();
  assert.equal(left, false);
  gone.resolve();
  await settled();
  assert.equal(left, true);

  // Nothing follows: the network is no longer listened to, a tick does nothing, and a reload is told so.
  const poses = network.poses.length;
  network.say('blockRefused', BOUNDS, 'taken');
  network.say('blockLive', BOUNDS);
  assert.deepEqual(events, []);
  assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 8, live: false });
  await tick(T + 60_000);
  assert.deepEqual(network.log, [['release'], ['leave'], ['destroy']]);
  assert.equal(network.poses.length, poses);
  assert.deepEqual(await hosting.reload(), { ok: false, errors: ['the host is not running'], inForce: scene });
  hosting.destroy();
  assert.equal(network.calls('release').length, 1);
});

test('10. a look that runs when the world ends puts nothing in force, and waiting reloads are answered', async () => {
  const { world, folder, network, hosting, events, tick } = await host({ files: ONE_PILLAR });
  const gate = deferred();
  folder.held = gate.promise;
  await tick(T);
  const asked = hosting.reload();
  world.destroy();
  assert.deepEqual(await asked, { ok: false, errors: ['the host is not running'] });
  folder.held = undefined;
  gate.resolve();
  await settled();
  assert.deepEqual(network.calls('setScene'), []);
  assert.deepEqual(events, []);
  assert.deepEqual(folder.reads(), ['scene.json', 'pillar.js'], 'another reading was begun after the end');
});

test('10. a goodbye that fails still ends', async () => {
  const { world, network, hosting, tick } = await host({ files: ONE_PILLAR });
  await tick(T);
  network.leaving = Promise.reject(new Error('no node to say it to'));
  world.destroy();
  await hosting.left();
});

// --- the ticker ---

/** A system that counts its ticks. */
class Counting extends System {
  ticks = 0;
  update() {
    this.ticks += 1;
  }
}

test('the ticker ticks the world ten times a second from start to destroy', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(TICK_MS, 100);
  const world = new World();
  world.register('ticker', Ticker);
  const counting = world.register('counting', Counting);
  await world.init({});
  assert.equal(counting.ticks, 0);
  t.mock.timers.tick(99);
  assert.equal(counting.ticks, 0);
  const before = performance.now();
  t.mock.timers.tick(1);
  assert.equal(counting.ticks, 1);
  // A tick is given the time of `performance.now()`.
  assert.ok(world.time >= before / 1000 && world.time <= performance.now() / 1000);
  t.mock.timers.tick(100);
  t.mock.timers.tick(100);
  assert.equal(counting.ticks, 3);
  assert.equal(world.frame, 3);

  world.destroy();
  t.mock.timers.tick(1000);
  assert.equal(counting.ticks, 3);
});

test('the ticker waits tickMs between ticks if the world was given one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const world = new World();
  world.register('ticker', Ticker);
  const counting = world.register('counting', Counting);
  await world.init({ tickMs: 20 });
  t.mock.timers.tick(19);
  assert.equal(counting.ticks, 0);
  t.mock.timers.tick(1);
  assert.equal(counting.ticks, 1);
  t.mock.timers.tick(20);
  assert.equal(counting.ticks, 2);
  world.destroy();
});

test('a tick that throws does not end the ticking, and a tick that ends the world is the last', async (t) => {
  // Timers kept by hand: what waits, in the order it began to, and `fire` runs the one that waits longest.
  // (The test runner's own timers run a timer a second time if its callback threw.)
  const waiting = new Map();
  let made = 0;
  t.mock.method(globalThis, 'setTimeout', (run) => {
    made += 1;
    waiting.set(made, run);
    return made;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => void waiting.delete(timer));
  const fire = () => {
    const [[timer, run]] = waiting;
    waiting.delete(timer);
    run();
  };

  const world = new World();
  let ticks = 0;
  class Moody extends System {
    update() {
      ticks += 1;
      if (ticks === 1) throw new Error('a bad tick');
      if (ticks === 3) this.world.destroy();
    }
  }
  world.register('ticker', Ticker);
  world.register('moody', Moody);
  await world.init({});
  assert.equal(waiting.size, 1);
  assert.throws(fire, /a bad tick/);
  assert.equal(waiting.size, 1, 'no tick is waited for after one that threw');
  fire();
  assert.equal(ticks, 2);
  fire();
  assert.equal(ticks, 3);
  assert.equal(waiting.size, 0, 'a tick is waited for after the one that ended the world');
});

// --- the host world ---

/** A world of the three systems of a host world, in their order, with the fake network in the network's place. */
function hostWorldOfFakes() {
  const world = new World();
  world.register('ticker', Ticker);
  world.register('network', FakeNetwork);
  world.register('hosting', Hosting);
  return world;
}

test('a world of a ticker, a network and the hosting claims, stands, serves and ends by itself once it is initialised', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const folder = new FakeFolder();
  for (const [path, text] of Object.entries(ONE_PILLAR)) folder.write(path, text);
  const world = hostWorldOfFakes();
  const network = world.network;
  /** `HostWorldOptions`: what the network would read is here too, and the fake one reads none of it. */
  const options = {
    transport: {},
    identity: { rootSeed: new Uint8Array(32), deviceSeed: new Uint8Array(32) },
    client: 'host',
    nodes: [{ id: '00'.repeat(32), url: 'ws://127.0.0.1:1' }],
    hosting: { box: BOX, maxVisitors: 8, at: [12.5, -3], folder, format: fakeFormat() },
  };
  await world.init(options);
  assert.deepEqual(network.log, [['claim', BOX, 8]]);

  t.mock.timers.tick(TICK_MS);
  await settled();
  assert.equal(network.poses.length, 1);
  assert.deepEqual(network.served(), ['// a pillar']);
  t.mock.timers.tick(TICK_MS);
  assert.equal(network.poses.length, 2);

  world.destroy();
  assert.deepEqual(network.log.slice(-3), [['release'], ['leave'], ['destroy']]);
  await world.hosting.left();
  t.mock.timers.tick(TICK_MS * 10);
  assert.equal(network.poses.length, 2);
});

test('the sources of the host world import only the engine, need no Node and no page, and run as they are', () => {
  for (const file of ['systems/Hosting.ts', 'systems/Ticker.ts', 'systems/Network.ts', 'createHostWorld.ts']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    // This is asked of the code, without what the comments say.
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    const imported = [...code.matchAll(/\bfrom\s+'([^']+)'/g)].map(([, from]) => from);
    assert.ok(imported.length > 0);
    for (const from of imported) {
      assert.match(from, /^\.{1,2}\/(core|systems|transport|wasm)\/[A-Za-z_]+$/, `${file} imports ${from}`);
    }
    assert.doesNotMatch(code, /\b(import|require)\s*\(/, `${file} imports at run time`);
    assert.doesNotMatch(
      code,
      /\b(window|document|navigator|location|process|Buffer|globalThis|fetch)\b/,
      `${file} reaches for a page or for Node`,
    );
    // What Node cannot take off a file as it loads it.
    assert.doesNotMatch(code, /\benum\s+[A-Za-z]|\bnamespace\s+[A-Za-z]|constructor\s*\([^)]*\b(public|private|protected|readonly)\b/, `${file} is not erasable`);
  }
});
