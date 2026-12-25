// What a host world promises of its `HostBlock` and its `HostTicker`; what it promises of its network is in
// ./network.test.mjs. Run it with `node --test 'packages/engine/tests/*.test.mjs'`. Node takes the types off the sources as it loads them, so this
// tests the very files a host runs. Nothing here touches a file system or a network: the folder, the
// folder format, the check and the network are the stand-ins of ./fakes.mjs, and the world is ticked by
// hand, at whatever time a test names.
//
// The first six tests are those of the folder watch this system took the place of, one for one. One rule
// is not the watch's any more: a reading during which a file changed is put in force by nobody, where the
// watch handed it on and read again.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FakeFolder, FakeNetwork, deferred, fakeFormat, nameOf, blockOf } from './fakes.mjs';

// Imported only now, so that the hook of ./resolve-ts.mjs is there for what these import in turn.
const { System } = await import('../systems/System.ts');
const { World } = await import('../World.ts');
const { bestCorner, inView } = await import('../extras/block/BlockPlace.ts');
const { HostBlock } = await import('../systems/HostBlock.ts');
const { HostTicker, TICK_MS } = await import('../systems/HostTicker.ts');

/** The time on the world's clock at which a test begins, in milliseconds, and the time between two looks. */
const T = 60_000;
const POLL = 1000;

const BOX = [10, -20, 16, 12, 8];
const BOUNDS = Int32Array.of(...BOX, 8);
/** What is said of where the block stands by a host that was told its box. */
const GIVEN = { box: BOX, how: 'given' };

/** A folder whose block file names one file, `pillar.js`. */
const ONE_PILLAR = { 'block.json': blockOf(['pillar.js']), 'pillar.js': '// a pillar' };

/** Everything that was begun with promises that are already settled has run once this is done. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A world of a fake network and `HostBlock`, initialised, with its clock at `T`. `files` are the folder's at
 * the start, `options` go into the hosting options over the defaults, and `events` collects everything
 * `HostBlock` emits, each as its name and what came with it. `tick(ms)` ticks the world at that time and
 * waits for what the tick began.
 */
async function host({ files = {}, options = {}, limits = {} } = {}) {
  const folder = new FakeFolder();
  for (const [path, text] of Object.entries(files)) folder.write(path, text);
  const format = fakeFormat({ log: folder.log, ...limits });
  const world = new World();
  const network = world.register('network', FakeNetwork);
  const hosting = world.register('hosting', HostBlock);
  const events = [];
  for (const name of ['sceneLoaded', 'folderFailed', 'claimRefused', 'placed']) {
    hosting.on(name, (...given) => events.push([name, ...given]));
  }
  const ground = options.place ? {} : { box: BOX, at: [12.5, -3] };
  await world.init({ hosting: { ...ground, maxVisitors: 8, folder, format, ...options } });
  world.resync(T);
  const tick = async (ms) => {
    world.tick(ms);
    await settled();
  };
  return { world, folder, format, network, hosting, events, tick };
}

/** The events named `name`, without the name. */
const heard = (events, name) => events.filter(([called]) => called === name).map(([, ...given]) => given);

test('fewer visitors than before: the claim is given up and made again in the same breath, and with more it is only made again', async () => {
  const { network, hosting, events, tick } = await host({ files: ONE_PILLAR });
  const claims = () => network.log.filter(([what]) => what === 'claim' || what === 'release').splice(0);
  // Before the first claim, and while it is asked for, nothing is said twice.
  hosting.limitVisitors(6);
  await tick(T);
  await tick(T + 10);
  assert.deepEqual(claims(), [['claim', BOX, 6]]);
  hosting.limitVisitors(0);
  assert.deepEqual(claims(), [['claim', BOX, 6]]);
  assert.equal(hosting.status().block.maxVisitors, 0);
  // Once it is granted it is held to what was said meanwhile.
  network.emit('blockLive', Int32Array.of(...BOX, 6));
  assert.deepEqual(claims().slice(1), [['release'], ['claim', BOX, 0]]);
  assert.equal(hosting.status().block.live, false);
  network.emit('blockLive', Int32Array.of(...BOX, 0));
  assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 0, live: true, placed: GIVEN });
  // The same again changes nothing, and more visitors end nobody's visit.
  hosting.limitVisitors(0);
  assert.equal(claims().length, 3);
  hosting.limitVisitors(8);
  assert.deepEqual(claims().slice(3), [['claim', BOX, 8]]);
  network.emit('blockLive', Int32Array.of(...BOX, 8));
  // The block did not move, and is not said to stand anywhere new.
  assert.equal(heard(events, 'placed').length, 1);
  // A block that nobody holds is claimed with the new number by whoever claims it again.
  network.emit('blockSuspended');
  hosting.limitVisitors(2);
  assert.equal(claims().length, 4);
  network.emit('blockLive', Int32Array.of(...BOX, 8));
  assert.deepEqual(claims().slice(4), [['release'], ['claim', BOX, 2]]);
});

// --- the watch's tests ---

test('a folder is read at the first look and again only when a file it names has changed', async () => {
  const { folder, network, events, tick } = await host({
    files: { ...ONE_PILLAR, 'notes.txt': 'nothing names this file' },
  });
  await tick(T);
  assert.deepEqual(folder.reads(), ['block.json', 'pillar.js']);
  assert.deepEqual(network.served(), ['// a pillar']);

  // Nothing changed: looking again reads nothing, however often.
  for (const seconds of [1, 2, 3]) {
    folder.forget();
    await tick(T + POLL * seconds);
    assert.deepEqual(folder.looks(), ['block.json', 'pillar.js']);
    assert.deepEqual(folder.reads(), []);
  }
  // A file the scene does not name is not the folder's content.
  folder.write('notes.txt', 'and it can change as it likes');
  await tick(T + POLL * 4);
  assert.deepEqual(folder.reads(), []);

  // A file that changes is read at the next look, and not before one is due.
  folder.write('pillar.js', '// a taller pillar');
  folder.forget();
  await tick(T + POLL * 4 + 999);
  assert.deepEqual(folder.log, [], 'the folder was looked at before a look was due');
  await tick(T + POLL * 5);
  assert.deepEqual(folder.reads(), ['block.json', 'pillar.js']);
  assert.deepEqual(network.served(), ['// a taller pillar']);
  folder.forget();
  await tick(T + POLL * 6);
  assert.deepEqual(folder.reads(), []);

  // So is the block file.
  folder.write('block.json', blockOf(['pillar.js'], { position: [2, 0, 2] }));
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

  // An editor saves the block file, which now names a file it did not name before, and then that file.
  // The host reads the folder in between: the file is half written when it is read, and whole before the
  // host has looked at the folder again.
  folder.write('block.json', blockOf(['column.js']));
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

  // The same for a file the reading before named already, and for the block file itself.
  folder.write('column.js', '// half a tal');
  writeDuringTheReading('column.js', '// a taller column');
  await tick(T + POLL * 5);
  assert.deepEqual(network.served(), ['// a column, whole']);
  await tick(T + POLL * 6);
  assert.deepEqual(network.served(), ['// a taller column']);
  folder.forget();
  await tick(T + POLL * 7);
  assert.deepEqual(folder.reads(), []);

  folder.write('block.json', '{"parts": [');
  writeDuringTheReading('block.json', blockOf(['column.js']));
  folder.forget();
  await tick(T + POLL * 8);
  assert.deepEqual(folder.reads(), ['block.json']);
  assert.deepEqual(heard(events, 'folderFailed'), [], 'half a block file was reported as the folder failing');
  folder.forget();
  await tick(T + POLL * 9);
  assert.deepEqual(folder.reads(), ['block.json', 'column.js']);
  assert.deepEqual(network.served(), ['// a taller column']);
  folder.forget();
  await tick(T + POLL * 10);
  assert.deepEqual(folder.reads(), []);
  assert.deepEqual(heard(events, 'folderFailed'), []);
});

test('a link replaced by the file it pointed to is noticed though time and length are the same', async () => {
  const { folder, network, events, tick } = await host({
    files: { 'block.json': blockOf(['pillar.js']), 'real.js': '// a pillar' },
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
  assert.deepEqual(folder.reads(), ['block.json'], 'a look runs');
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
  assert.deepEqual(folder.looks(), ['block.json', 'pillar.js']);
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
  assert.deepEqual(folder.looks(), ['block.json', 'pillar.js']);
});

test('a folder that loads is served only if it passes the check', async () => {
  const DRAWS = 'export function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }';
  const DRAWS_LOWER = 'export function outside(mesh) { mesh.box(0, 0.25, 0, 1, 0.5, 1); }';
  const REACHES_OUT = 'export function outside(mesh) { mesh.box(0, 9, 0, 1, 2, 1); }';
  const FAILED = 'outside: FAILED while running (threw): pillar.js:1:1: nothing here draws';
  const REFUSED = 'outside: REFUSED after building (mesh-outside): vertex 2 is 2.0000 m beyond the high face';
  let checks = 0;
  // The check goes by the bytes it is handed, as the real one does.
  const check = async (_reading, files) => {
    checks += 1;
    const program = new TextDecoder().decode(files.get('pillar.js'));
    if (!program.includes('export function outside')) return { errors: [FAILED] };
    if (program === REACHES_OUT) return { errors: [REFUSED] };
    return { errors: [] };
  };
  const { folder, network, hosting, events, tick } = await host({ files: { ...ONE_PILLAR, 'pillar.js': DRAWS }, options: { check } });
  await tick(T);
  assert.deepEqual(network.served(), [DRAWS]);
  const first = network.ownScene();

  // The file loads as a file and fails as a program: the folder loads and is not served.
  folder.write('pillar.js', '// a pillar, later');
  await tick(T + POLL);
  assert.deepEqual(heard(events, 'folderFailed'), [[[FAILED], first]]);
  assert.equal(network.ownScene(), first, 'the scene in force did not stay');
  assert.deepEqual(network.served(), [DRAWS]);
  // The same state of the folder is not checked, and its failure not told, again.
  await tick(T + POLL * 2);
  assert.equal(checks, 2);
  assert.equal(heard(events, 'folderFailed').length, 1);

  // A program that draws outside the block's box is run and then refused.
  folder.write('pillar.js', REACHES_OUT);
  await tick(T + POLL * 3);
  assert.deepEqual(heard(events, 'folderFailed')[1], [[REFUSED], first]);
  assert.deepEqual(hosting.status().folderErrors, [REFUSED]);
  assert.deepEqual(network.served(), [DRAWS], 'the last good scene did not stay through a failing edit');

  folder.write('pillar.js', DRAWS_LOWER);
  await tick(T + POLL * 4);
  assert.deepEqual(network.served(), [DRAWS_LOWER]);
  assert.deepEqual(hosting.status().folderErrors, []);
  assert.equal(heard(events, 'sceneLoaded').length, 2);
  assert.equal(checks, 4);
});

test('a folder that fails to load is read again only once it has changed', async () => {
  const { folder, network, hosting, events, tick } = await host();

  // No block file at all.
  await tick(T);
  assert.deepEqual(events, [['folderFailed', ['block.json: cannot be used (not-found)'], undefined]]);
  folder.forget();
  await tick(T + POLL);
  assert.deepEqual(folder.reads(), []);
  assert.equal(events.length, 1, 'the same failure was reported twice');

  // A block file that names a file that is not there.
  folder.write('block.json', blockOf(['pillar.js']));
  await tick(T + POLL * 2);
  assert.deepEqual(events[1], ['folderFailed', ['pillar.js: cannot be used (not-found)'], undefined]);
  folder.forget();
  await tick(T + POLL * 3);
  assert.deepEqual(folder.looks(), ['block.json', 'pillar.js'], 'the missing file is not watched for');
  assert.deepEqual(folder.reads(), []);
  assert.equal(events.length, 2);

  // The file appears, and the missing file was watched for.
  folder.write('pillar.js', '// a pillar');
  await tick(T + POLL * 4);
  assert.deepEqual(network.served(), ['// a pillar']);
  const scene = network.ownScene();
  assert.equal(events[2][0], 'sceneLoaded');

  // And when the file goes again the folder fails again, once, and the scene stays.
  folder.remove('pillar.js');
  await tick(T + POLL * 5);
  assert.deepEqual(events[3], ['folderFailed', ['pillar.js: cannot be used (not-found)'], scene]);
  await tick(T + POLL * 6);
  assert.equal(events.length, 4);
  assert.equal(network.ownScene(), scene);
  assert.deepEqual(hosting.status().folderErrors, ['pillar.js: cannot be used (not-found)']);
});

// --- what HostBlock does, by the numbers of its plan ---

test('1. the first look is due at the first tick, and the box is claimed once the scene it finds is in force', async () => {
  const { folder, network, hosting, tick } = await host({ files: ONE_PILLAR });
  assert.deepEqual(network.log, []);
  assert.deepEqual(folder.log, [], 'the folder was looked at before a tick');
  assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 8, live: false });
  await tick(T);
  assert.deepEqual(folder.reads(), ['block.json', 'pillar.js']);
  assert.deepEqual(network.log.map(([what]) => what), ['setScene', 'claim']);
  assert.deepEqual(network.calls('claim'), [[BOX, 8]]);
  network.say('blockLive', BOUNDS);
  assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 8, live: true, placed: GIVEN });
  network.say('blockSuspended');
  assert.equal(hosting.status().block.live, false);
  await tick(T + POLL);
  assert.equal(network.calls('claim').length, 1, 'a block that is suspended is claimed again by the client itself');
});

test('1. nothing is claimed while the folder is being checked, and what the check says does not matter', async () => {
  // A block that stood there with no scene in force would tell its visitors that nothing is in it, and let them in.
  const verdicts = { passes: () => ({ errors: [], outside: null }), fails: () => ({ errors: ['it is broken'], outside: null }), 'cannot be made': () => { throw new Error('no child'); } };
  for (const [name, verdict] of Object.entries(verdicts)) {
    let answer;
    const check = () => new Promise((done, failed) => (answer = () => { try { done(verdict()); } catch (error) { failed(error); } }));
    const { network, tick } = await host({ files: ONE_PILLAR, options: { check } });
    for (let n = 0; n < 5; n += 1) await tick(T + n * POLL);
    assert.deepEqual(network.calls('claim'), [], name);
    answer();
    await settled();
    assert.deepEqual(network.calls('claim'), [[BOX, 8]], name);
  }
});

test('1. a world that hosts and was given no hosting options does not start', async () => {
  const world = new World();
  const network = world.register('network', FakeNetwork);
  const hosting = world.register('hosting', HostBlock);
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
  assert.deepEqual(quick.folder.looks(), ['block.json', 'pillar.js']);
  quick.folder.forget();
  await quick.tick(T + 499);
  assert.deepEqual(quick.folder.log, []);
  await quick.tick(T + 500);
  assert.deepEqual(quick.folder.looks(), ['block.json', 'pillar.js']);

  const usual = await host({ files: ONE_PILLAR });
  await usual.tick(T);
  usual.folder.forget();
  await usual.tick(T + 999);
  assert.deepEqual(usual.folder.log, []);
  await usual.tick(T + 1000);
  assert.deepEqual(usual.folder.looks(), ['block.json', 'pillar.js']);
});

test('3. a look looks at the block file and the files the last reading named, and reads nothing if none changed', async () => {
  const { folder, network, tick } = await host({
    files: { 'block.json': blockOf(['b.js', 'a.js']), 'a.js': '// a', 'b.js': '// b', 'c.js': '// c' },
  });
  await tick(T);
  folder.forget();
  await tick(T + POLL);
  assert.deepEqual(folder.log, [['look', 'block.json'], ['look', 'a.js'], ['look', 'b.js']]);

  // The block file names another file: that one is watched from then on, and the one it names no longer is not.
  folder.write('block.json', blockOf(['c.js', 'a.js']));
  await tick(T + POLL * 2);
  assert.deepEqual(network.served(), ['// a', '// c']);
  folder.write('b.js', '// b, changed');
  folder.forget();
  await tick(T + POLL * 3);
  assert.deepEqual(folder.log, [['look', 'block.json'], ['look', 'a.js'], ['look', 'c.js']]);
});

test('4. a reading reads the block file, asks for the names, reads each file, and has them loaded', async () => {
  const { folder, format, tick } = await host({
    files: { 'block.json': blockOf(['b.js', 'a.js']), 'a.js': '// a', 'b.js': '// b' },
    options: { check: async () => (folder.log.push(['check']), { errors: [] }) },
  });
  await tick(T);
  assert.deepEqual(folder.log, [
    ['read', 'block.json', format.blockFileLimit],
    ['names'],
    ['read', 'a.js', format.fileLimit],
    ['read', 'b.js', format.fileLimit],
    ['load', ['block.json', 'a.js', 'b.js']],
    ['check'],
    ['look', 'block.json'],
    ['look', 'a.js'],
    ['look', 'b.js'],
  ]);
});

test('4. a file that cannot be used reaches the format as why, and a block file that cannot is loaded alone', async () => {
  const long = await host({
    files: { 'block.json': blockOf(['big.js', 'pipe.js']), 'big.js': 'x'.repeat(31) },
    limits: { fileLimit: 30 },
  });
  long.folder.put('pipe.js', { kind: 'not-a-file' });
  await long.tick(T);
  assert.deepEqual(long.events, [
    ['folderFailed', ['big.js: is 31 bytes long', 'pipe.js: cannot be used (not-a-file)'], undefined],
  ]);

  // The block file has a limit of its own.
  const scene = await host({ files: ONE_PILLAR, limits: { blockFileLimit: 10 } });
  await scene.tick(T);
  assert.deepEqual(scene.folder.log, [
    ['read', 'block.json', 10],
    ['load', ['block.json']],
    ['look', 'block.json'],
  ]);
  assert.deepEqual(scene.events, [
    ['folderFailed', [`block.json: is ${ONE_PILLAR['block.json'].length} bytes long`], undefined],
  ]);
});

test('5. the check is run on a reading that loaded, with the reading and the bytes that were read, and on no other', async () => {
  const checked = [];
  const { folder, events, tick } = await host({
    files: { 'block.json': blockOf(['pillar.js', 'glow.txt']), 'glow.txt': 'amber' },
    options: { check: async (reading, files) => (checked.push([reading, files]), { errors: [] }) },
  });
  await tick(T);
  assert.equal(checked.length, 0, 'a folder that did not load was checked');
  folder.write('pillar.js', '// a pillar');
  await tick(T + POLL);
  assert.equal(checked.length, 1);
  const [[manifest, reading, outside]] = heard(events, 'sceneLoaded');
  assert.equal(checked[0][0], reading);
  assert.deepEqual(
    { files: reading.files, errors: reading.errors, name: reading.name, size: reading.size, main: reading.main },
    { files: ['glow.txt', 'pillar.js'], errors: [], name: manifest, size: [16, 8, 12], main: 'glow.txt' },
  );
  // The bytes are those of the files the reading names, and the block file is not among them.
  assert.deepEqual(
    [...checked[0][1]].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]),
    [['glow.txt', 'amber'], ['pillar.js', '// a pillar']],
  );
  assert.equal(outside, undefined, 'a check that says nothing of the outside was given one');
});

test('5. what the check found of the outside is told with the scene and shown for as long as that scene is in force', async () => {
  const DRAWN = { vertices: 961, triangles: 712, ms: 14, reach: [0, 0, 0, 16, 5.5, 12] };
  /** What the next checks answer. */
  const answers = [{ errors: [], outside: DRAWN }, { errors: ['outside: FAILED while running (threw): pillar.js:1:1: no'], outside: DRAWN }, { errors: [], outside: null }];
  const { folder, hosting, events, tick } = await host({ files: ONE_PILLAR, options: { check: async () => answers.shift() } });
  assert.deepEqual([hosting.status().files, 'outside' in hosting.status()], [0, false], 'a host with no scene shows an outside');
  await tick(T);
  assert.deepEqual(heard(events, 'sceneLoaded')[0][2], DRAWN);
  assert.deepEqual([hosting.status().files, hosting.status().outside], [1, DRAWN]);

  // A reading that fails changes nothing of what is shown of the scene in force.
  folder.write('pillar.js', '// broken');
  await tick(T + POLL);
  assert.deepEqual([hosting.status().files, hosting.status().outside], [1, DRAWN]);
  assert.equal(hosting.status().folderErrors.length, 1);

  // A program that draws no outside has none, which is not the same as not having been looked at.
  folder.write('block.json', blockOf(['pillar.js', 'glow.txt']));
  folder.write('glow.txt', 'amber');
  await tick(T + POLL * 2);
  assert.equal(heard(events, 'sceneLoaded')[1][2], null);
  assert.deepEqual([hosting.status().files, hosting.status().outside], [2, null]);
});

test('5. a reading whose size is not the box that was claimed is not checked or served, and the last good scene stays', async () => {
  let checks = 0;
  const { folder, network, hosting, events, tick } = await host({
    files: ONE_PILLAR,
    options: { check: async () => ((checks += 1), { errors: [] }) },
  });
  await tick(T);
  const scene = network.ownScene();
  assert.equal(checks, 1);

  // The box is [10, -20, 16, 12, 8]: 16 wide, 12 deep and 8 high, so the size it goes with is [16, 8, 12].
  const line =
    'block.json: its size is now [16, 9, 12], and this host claimed the ground for [16, 8, 12] when it started: ' +
    'stop the host and start it again to host the block in its new size';
  folder.write('block.json', blockOf(['pillar.js'], {}, [16, 9, 12]));
  folder.write('pillar.js', '// a taller pillar');
  await tick(T + POLL);
  assert.deepEqual(heard(events, 'folderFailed'), [[[line], scene]]);
  assert.equal(checks, 1, 'a reading of another size was checked');
  assert.equal(network.ownScene(), scene);
  assert.deepEqual(network.served(), ['// a pillar']);
  assert.deepEqual(network.calls('claim'), [[BOX, 8]], 'the box was claimed anew while the host runs');
  assert.deepEqual(await hosting.reload(), { ok: false, errors: [line], inForce: scene });

  // Width and depth are not taken for one another.
  folder.write('block.json', blockOf(['pillar.js'], {}, [12, 8, 16]));
  await tick(T + POLL * 2);
  assert.match(heard(events, 'folderFailed').at(-1)[0][0], /^block\.json: its size is now \[12, 8, 16\]/);

  // The size it was claimed for is served again as soon as the block file says it again.
  folder.write('block.json', blockOf(['pillar.js'], {}, [16, 8, 12]));
  await tick(T + POLL * 3);
  assert.deepEqual(network.served(), ['// a taller pillar']);
  assert.deepEqual(hosting.status().folderErrors, []);
});

test('4. the files are read until they are more bytes together than a folder may be, and the rest are not read', async () => {
  const { folder, events, tick } = await host({
    files: {
      'block.json': blockOf(['a.js', 'b.js', 'c.js', 'd.js']),
      'a.js': 'a'.repeat(40),
      'b.js': 'b'.repeat(61),
      'c.js': 'c'.repeat(5),
      'd.js': 'd'.repeat(5),
    },
    limits: { totalLimit: 100 },
  });
  await tick(T);
  // 40 bytes are within the budget and 101 are not: nothing after the file that crossed it is opened.
  assert.deepEqual(folder.reads(), ['block.json', 'a.js', 'b.js']);
  assert.deepEqual(events, [['folderFailed', ['c.js: cannot be used (not-read)', 'd.js: cannot be used (not-read)'], undefined]]);

  // The files that were not read are watched all the same, and a folder that fits is served.
  folder.forget();
  await tick(T + POLL);
  assert.deepEqual(folder.looks(), ['block.json', 'a.js', 'b.js', 'c.js', 'd.js']);
  assert.deepEqual(folder.reads(), []);
  folder.write('b.js', 'b'.repeat(50));
  await tick(T + POLL * 2);
  assert.equal(events.at(-1)[0], 'sceneLoaded');
  // A folder whose files are exactly the budget together is read whole.
  folder.write('b.js', 'b'.repeat(60));
  folder.write('c.js', '');
  folder.write('d.js', '');
  folder.forget();
  await tick(T + POLL * 3);
  assert.deepEqual(folder.reads(), ['block.json', 'a.js', 'b.js', 'c.js', 'd.js']);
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
        return { errors: [] };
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
        return { errors: ['pillar.js: too tall'] };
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
    // The first check passes what it was given, while an editor saves the file again under it.
    if (checks === 1) folder.write('pillar.js', '// saved under the check');
    return { errors: [] };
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
  assert.deepEqual(folder.reads(), ['block.json', 'pillar.js']);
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
    files: 1,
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
      'block.json': JSON.stringify({
        parts: [
          { id: 2, file: 'parts/lamp.js', assets: ['parts/glow.txt'] },
          { id: 1, file: 'pillar.js' },
          { id: 3, file: 'pillar.js' },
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

  // The file is saved again as it was: the folder is read and put in force, and it is the same scene.
  folder.write('pillar.js', '// a pillar');
  await tick(T + POLL);
  assert.equal(network.calls('setScene').length, 2);
  // A manifest holds no file names, so a file under another name is the same scene too.
  folder.write('column.js', '// a pillar');
  folder.write('block.json', blockOf(['column.js']));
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
  test(`9. a claim refused as ${why} is made again after claimRetryMs, once`, async (t) => {
    t.mock.method(Math, 'random', () => 0);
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
    assert.deepEqual(hosting.status().block, { box: BOX, maxVisitors: 8, live: true, placed: GIVEN });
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

test('9. claimRetryMs says how long after a refusal the block is claimed again, and a grant meanwhile calls it off', async (t) => {
  t.mock.method(Math, 'random', () => 0);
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

test('9. how long until then is drawn anew for each refusal, up to half as long again, so that two hosts that refuse each other do not go on in step', async (t) => {
  const draws = [0, 0.5, 0.9999];
  t.mock.method(Math, 'random', () => draws.shift());
  const { network, events, tick } = await host({ files: ONE_PILLAR });
  let now = T;
  await tick(now);
  for (const [index, wait] of [10_000, 12_500, 15_000].entries()) {
    network.say('blockRefused', BOUNDS, 'identity-hosting');
    assert.deepEqual(heard(events, 'claimRefused').at(-1), ['identity-hosting', wait], 'it says when it will claim');
    await tick(now + wait - 1);
    assert.equal(network.calls('claim').length, index + 1);
    await tick((now += wait));
    assert.equal(network.calls('claim').length, index + 2);
  }
});

// --- a host that finds its own ground ---

/** A block of 8 by 8 m, 5 high, and where it goes in an empty world: see ./place.test.mjs. */
const SIZE = [8, 8, 5];
const FIRST = [-20, -20, ...SIZE];
/** The numbers a node gives with a box. */
const bounds = (box) => Int32Array.of(...box, 8);

/**
 * A host that finds its own ground, as `place` says. `pass(ms)` lets that much time go by for it, ticking
 * the world ten times a second as a host's ticker does. `nodes` says of each node whether the host gets to
 * sign in to it: it does so once the world has ticked, as no node answers before that.
 */
async function finder(place = {}, nodes = [true]) {
  const size = place.size ?? SIZE;
  const files = { ...ONE_PILLAR, 'block.json': blockOf(['pillar.js'], {}, [size[0], size[2], size[1]]) };
  const made = await host({ files, options: { place: { size, near: [0, 0], ...place } } });
  made.network.listed = nodes.map(() => ({ ready: false }));
  let now = T;
  const pass = async (ms) => {
    for (const end = now + ms; now < end; ) await made.tick((now += 100));
  };
  await made.tick(T);
  nodes.forEach((ready, index) => {
    made.network.listed[index] = { ready };
    if (ready) made.network.say('nodeReady', `node ${index}`);
  });
  const standing = () => [made.network.poses.at(-1)[0], made.network.poses.at(-1)[2]];
  return { ...made, pass, standing, claims: () => made.network.calls('claim').map(([box]) => box) };
}

test('11. a host is given a box or how to find one, and not both or neither', async () => {
  const given = { box: BOX, place: { size: SIZE, near: [0, 0] } };
  await assert.rejects(host({ options: given }), /a box, or how to find one/);
  await assert.rejects(host({ options: { box: undefined } }), /a box, or how to find one/);
});

test('11. a host that finds its ground stands at the wanted point, listens for a second and a half, and claims the nearest that is free', async () => {
  const { network, hosting, events, pass, standing, claims } = await finder({ near: [100, -30] }, [false]);
  // Nobody is asked and nothing is heard of before a node is there.
  await pass(60_000);
  assert.deepEqual(claims(), []);
  assert.deepEqual(standing(), [100, -30]);
  assert.deepEqual(hosting.status().block, { maxVisitors: 8, live: false });
  assert.deepEqual(hosting.program().size, [8, 5, 8], 'the folder is read and served all the same');
  assert.deepEqual(hosting.program().box, [96, -34, 8, 8, 5], 'and its program has a box of the right size');

  network.listed = [{ ready: true }];
  network.say('nodeReady', 'aa');
  await pass(300);
  network.say('blockSeen', 'one', 'owner', bounds([94, -38, 10, 10, 9]));
  network.say('blockSeen', 'two', 'owner', bounds([66, -38, 10, 10, 9]));
  network.say('blockSeen', 'three', 'owner', bounds([94, -24, 10, 10, 9]));
  network.say('blockGone', 'three');
  await pass(1_100);
  assert.deepEqual(claims(), [], 'it claims before the nodes had time to tell');
  await pass(200);
  // The block at the point is in the way, and the one that has gone is not: a lane of 10 m beside it, along x, since
  // on the near side along z the avenue begins.
  assert.deepEqual(claims(), [[114, -34, ...SIZE]]);
  await pass(60_000);
  assert.equal(claims().length, 1, 'a claim that is not answered yet is waited for');

  network.say('blockLive', bounds([114, -34, ...SIZE]));
  await pass(200);
  const placed = { box: [114, -34, ...SIZE], how: 'new' };
  assert.deepEqual(heard(events, 'placed'), [[placed]]);
  assert.deepEqual(hosting.status().block, { box: placed.box, maxVisitors: 8, live: true, placed });
  assert.deepEqual(hosting.program().box, placed.box);
  assert.deepEqual(standing(), [118, -30], 'the host stands in the middle of its block');
  assert.deepEqual(hosting.neighbours(), [[94, -38, 10, 10, 9], [66, -38, 10, 10, 9]]);

  // The node is gone for a while, and the client wins the same ground back by itself: there is nothing to say.
  network.say('blockSuspended');
  await pass(20_000);
  network.say('blockLive', bounds(placed.box));
  await pass(20_000);
  assert.deepEqual([claims().length, heard(events, 'placed').length], [1, 1]);
});

test('11. ground refused as taken is remembered, and the next best is claimed after another look', async () => {
  const { network, hosting, events, pass, claims } = await finder({ near: [100, -30] });
  await pass(1_500);
  const first = [96, -34, ...SIZE];
  assert.deepEqual(claims(), [first]);
  // Nobody has told of a block there, so only the box itself is known to be taken.
  network.say('blockRefused', bounds(first), 'taken');
  assert.deepEqual(heard(events, 'claimRefused'), [['taken', 1_500]]);
  assert.equal(hosting.status().block.refused, 'taken');
  await pass(1_400);
  assert.equal(claims().length, 1);
  await pass(100);
  const second = [96, -52, ...SIZE];
  assert.deepEqual(claims(), [first, second]);

  // Refused again, and this time it is heard what stands there: two small blocks, so that some of the ground
  // the refusals shut is free after all.
  network.say('blockRefused', bounds(second), 'taken');
  network.say('blockSeen', 'one', 'owner', bounds([96, -34, 1, 1, 4]));
  network.say('blockSeen', 'two', 'owner', bounds([97, -45, 1, 1, 4]));
  await pass(1_500);
  const third = [107, -34, ...SIZE];
  assert.deepEqual(claims(), [first, second, third]);
  network.say('blockLive', bounds(third));
  assert.deepEqual(heard(events, 'placed'), [[{ box: third, how: 'new' }]]);
  await pass(30_000);
  assert.equal(claims().length, 3);
});

test('11. a host goes back to where it stood at once, and moves only if that ground is taken', async () => {
  const before = [70, 70, ...SIZE];
  const back = await finder({ before });
  assert.deepEqual(back.claims(), [before], 'the ground it had is claimed without a look around');
  await back.pass(200);
  assert.deepEqual(back.standing(), [74, 74]);
  back.network.say('blockLive', bounds(before));
  assert.deepEqual(heard(back.events, 'placed'), [[{ box: before, how: 'back' }]]);
  await back.pass(60_000);
  assert.equal(back.claims().length, 1);

  const moved = await finder({ before });
  moved.network.say('blockSeen', 'one', 'owner', bounds([71, 71, 5, 5, 5]));
  moved.network.say('blockRefused', bounds(before), 'taken');
  await moved.pass(1_600);
  // The nearest to where it stood, and not to 0,0.
  const box = [...bestCorner([8, 8], [74, 74], [[71, 71, 5, 5, 5]]), ...SIZE];
  assert.deepEqual(moved.claims(), [before, box]);
  moved.network.say('blockLive', bounds(box));
  assert.deepEqual(heard(moved.events, 'placed'), [[{ box, how: 'moved', from: before, why: 'taken' }]]);
});

test('11. a block of another size than it had goes as near as it can to where its middle was', async () => {
  const before = [70, 70, 8, 8, 3];
  for (const size of [[12, 10, 3], [8, 8, 5]]) {
    const { network, events, pass, claims } = await finder({ before, size });
    assert.deepEqual(claims(), [], 'ground of another size is looked for like any other');
    await pass(1_600);
    const box = [...bestCorner([size[0], size[1]], [74, 74], []), ...size];
    assert.deepEqual(claims(), [box]);
    network.say('blockLive', bounds(box));
    assert.deepEqual(heard(events, 'placed'), [[{ box, how: 'moved', from: before, why: 'size' }]]);
  }
});

test('11. a node that is down is waited for ten seconds, and the claim is then left the time the other node needs to grant it', async () => {
  const { network, events, pass, claims } = await finder({}, [true, false]);
  await pass(9_900);
  assert.deepEqual(claims(), []);
  await pass(100);
  assert.deepEqual(claims(), [FIRST]);
  // The state machine waits ten seconds for the node that is down, and then the other grants the claim alone.
  await pass(10_500);
  assert.equal(claims().length, 1, 'it gave up ground that was about to be granted');
  network.say('blockLive', bounds(FIRST));
  await pass(30_000);
  assert.deepEqual([claims().length, heard(events, 'placed')], [1, [[{ box: FIRST, how: 'new' }]]]);
});

test('11. ground of which neither node answers is passed over', async () => {
  const { network, events, pass, claims } = await finder({}, [true, false, false]);
  await pass(10_000);
  assert.deepEqual(claims(), [FIRST]);
  // Nobody answers, so both nodes of this district are down: the next district is tried.
  await pass(11_900);
  assert.equal(claims().length, 1);
  await pass(100);
  assert.deepEqual(claims(), [FIRST, [12, -20, ...SIZE]]);
  network.say('blockLive', bounds(claims()[1]));
  assert.deepEqual(heard(events, 'placed'), [[{ box: claims()[1], how: 'new' }]]);

  // A node that comes in time is heard like the others.
  const late = await finder({}, [true, false]);
  await late.pass(5_000);
  late.network.listed[1] = { ready: true };
  late.network.say('nodeReady', 'node 1');
  await late.pass(1_400);
  assert.deepEqual(late.claims(), []);
  late.network.say('blockSeen', 'one', 'owner', bounds(FIRST));
  await late.pass(100);
  assert.deepEqual(late.claims(), [[12, -20, ...SIZE]]);

  // Ground it stood on is passed over too, and that is said.
  const before = [70, 70, ...SIZE];
  const back = await finder({ before }, [true, false, false]);
  await back.pass(11_900);
  assert.equal(back.claims().length, 1);
  await back.pass(100);
  assert.equal(back.claims().length, 2);
  back.network.say('blockLive', bounds(back.claims()[1]));
  assert.deepEqual(heard(back.events, 'placed'), [[{ box: back.claims()[1], how: 'moved', from: before, why: 'silent' }]]);
});

test('11. ground that is out of view is gone to and looked at before it is claimed', async () => {
  const { network, events, pass, standing, claims } = await finder();
  // The four districts around the start are full, as far as the host can tell.
  const full = [];
  for (let x = -1; x <= 0; x++) for (let z = -1; z <= 0; z++) full.push([x * 256 + 12, z * 256 + 12, 232, 232, 5]);
  full.forEach((box, index) => network.say('blockSeen', `host ${index}`, 'owner', bounds(box)));
  await pass(1_600);
  assert.deepEqual(claims(), [], 'it claims ground it never looked at');
  const first = [...bestCorner([8, 8], [0, 0], full), ...SIZE];
  assert.ok(!inView([0, 0], first));
  assert.deepEqual(standing(), [first[0] + 4, first[1] + 4]);

  // There it hears of a block on that very ground, and no longer of those it left behind.
  full.forEach((box, index) => inView(standing(), box) || network.say('blockGone', `host ${index}`));
  network.say('blockSeen', 'there', 'owner', bounds(first));
  await pass(1_300);
  assert.deepEqual(claims(), []);
  await pass(1_500);
  const second = [...bestCorner([8, 8], [0, 0], [...full, first]), ...SIZE];
  assert.deepEqual(claims(), [second]);
  network.say('blockLive', bounds(second));
  assert.deepEqual(heard(events, 'placed'), [[{ box: second, how: 'new' }]]);
});

test('11. a host that loses its ground while it runs finds other ground and says so', async () => {
  const { network, hosting, events, pass, claims } = await finder();
  await pass(1_600);
  network.say('blockLive', bounds(FIRST));
  await pass(5_000);
  network.say('blockSuspended');
  network.say('nodeReady', 'aa');
  network.say('blockRefused', bounds(FIRST), 'taken');
  assert.equal(hosting.status().block.placed, undefined);
  network.say('blockSeen', 'one', 'owner', bounds(FIRST));
  await pass(1_600);
  assert.equal(claims().length, 2);
  const box = claims()[1];
  assert.deepEqual(box.slice(0, 2), bestCorner([8, 8], [-16, -16], [FIRST]));
  network.say('blockLive', bounds(box));
  const placed = { box, how: 'moved', from: FIRST, why: 'taken' };
  assert.deepEqual(heard(events, 'placed'), [[{ box: FIRST, how: 'new' }], [placed]]);
  assert.deepEqual(hosting.status().block, { box, maxVisitors: 8, live: true, placed });
  assert.deepEqual(hosting.program().box, box);
});

test('11. a host whose live block is refused, because another holds the ground at the first of its nodes, moves as well', async () => {
  const { network, events, pass, claims } = await finder();
  await pass(1_600);
  network.say('blockLive', bounds(FIRST));
  await pass(5_000);
  // No suspension comes first: the second node held the claim until now.
  network.say('blockRefused', bounds(FIRST), 'taken');
  network.say('blockSeen', 'one', 'owner', bounds(FIRST));
  await pass(1_600);
  assert.equal(claims().length, 2);
  network.say('blockLive', bounds(claims()[1]));
  assert.deepEqual(heard(events, 'placed').at(-1), [{ box: claims()[1], how: 'moved', from: FIRST, why: 'taken' }]);
});

test('11. a claim the nodes say is not theirs to grant is made again once their list is another, and what was being looked for goes on', async () => {
  const { network, hosting, events, pass, claims } = await finder();
  await pass(1_600);
  network.say('blockRefused', bounds(FIRST), 'not-owner');
  await pass(60_000);
  assert.deepEqual([claims(), hosting.status().block.refused], [[FIRST], 'not-owner']);
  network.say('worldChanged', ['cc'], [], []);
  assert.deepEqual([claims(), hosting.status().block.refused], [[FIRST, FIRST], undefined]);
  // Still refused, and then taken: it looks on as it would have.
  network.say('blockRefused', bounds(FIRST), 'not-owner');
  await pass(60_000);
  assert.equal(claims().length, 2);
  network.say('worldChanged', [], ['aa'], []);
  network.say('blockRefused', bounds(FIRST), 'taken');
  await pass(1_600);
  const box = [...bestCorner([8, 8], [0, 0], [FIRST]), ...SIZE];
  assert.deepEqual(claims(), [FIRST, FIRST, FIRST, box]);
  network.say('blockLive', bounds(box));
  assert.deepEqual(heard(events, 'placed'), [[{ box, how: 'new' }]]);

  // A list that changes while the block stands asks for nothing. One that is refused where it stood goes back there.
  network.say('worldChanged', ['dd'], [], []);
  await pass(5_000);
  assert.equal(claims().length, 4);
  network.say('blockRefused', bounds(box), 'not-owner');
  network.say('worldChanged', [], ['dd'], []);
  network.say('blockLive', bounds(box));
  await pass(5_000);
  assert.deepEqual([claims().length, heard(events, 'placed')[1]], [5, [{ box, how: 'back' }]]);

  // The same of a host that was told its box.
  const given = await host({ files: ONE_PILLAR });
  await given.tick(T);
  given.network.say('blockRefused', BOUNDS, 'not-owner');
  await given.tick(T + 60_000);
  assert.equal(given.network.calls('claim').length, 1);
  given.network.say('worldChanged', ['cc'], [], []);
  const [first, again] = given.network.calls('claim');
  assert.deepEqual([given.network.calls('claim').length, again], [2, first]);
});

test('11. ground that was passed over because neither node answered is asked for again by another list, whose new node is waited for', async () => {
  const { network, pass, claims } = await finder({}, [true, false, false]);
  await pass(22_000);
  const [first, second] = claims();
  assert.equal(claims().length, 2);
  network.listed = [{ ready: true }, { ready: false }];
  network.say('worldChanged', ['cc'], ['aa', 'bb'], []);
  await pass(9_900);
  assert.equal(claims().length, 2, 'the claim that is out is given time');
  // The ground it asks for now is refused, and the next best is the one it had passed over.
  network.say('blockRefused', bounds(second), 'taken');
  await pass(1_600);
  assert.deepEqual(claims().at(-1), first);
});

test('11. a refusal that is not about the ground does not make a host move', async (t) => {
  t.mock.method(Math, 'random', () => 0);
  const { network, events, pass, claims } = await finder();
  await pass(1_600);
  // Another host of the same person is there, or was a moment ago.
  network.say('blockRefused', bounds(FIRST), 'identity-hosting');
  await pass(9_900);
  assert.equal(claims().length, 1);
  await pass(200);
  assert.deepEqual(claims(), [FIRST, FIRST]);
  // What cannot pass ends the search.
  network.say('blockRefused', bounds(FIRST), 'not-owner');
  await pass(60_000);
  assert.equal(claims().length, 2);
  assert.deepEqual(heard(events, 'claimRefused'), [['identity-hosting', 10_000], ['not-owner', undefined]]);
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
  assert.deepEqual(folder.reads(), ['block.json', 'pillar.js'], 'a folder that looks unchanged was not read');
  assert.equal(heard(events, 'sceneLoaded').length, 1);

  folder.write('pillar.js', '// a taller pillar');
  const taller = await hosting.reload();
  assert.deepEqual(taller, { ok: true, manifest: network.ownScene(), changed: true });
  assert.notEqual(taller.manifest, scene);
});

test('reload of a folder that fails gives its errors and the scene that stays, each time it is asked', async () => {
  const empty = await host();
  assert.deepEqual(await empty.hosting.reload(), { ok: false, errors: ['block.json: cannot be used (not-found)'] });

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
  assert.deepEqual(folder.reads(), ['block.json']);
  let outcome;
  hosting.reload().then((given) => (outcome = given));
  const second = hosting.reload();
  await settled();
  assert.equal(outcome, undefined);
  assert.deepEqual(folder.reads(), ['block.json'], 'a second reading was begun beside the one that runs');

  folder.held = undefined;
  gate.resolve();
  await settled();
  assert.deepEqual(folder.reads(), ['block.json', 'pillar.js', 'block.json', 'pillar.js']);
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
  assert.deepEqual(folder.reads(), ['block.json', 'pillar.js'], 'another reading was begun after the end');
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
  world.register('ticker', HostTicker);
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
  world.register('ticker', HostTicker);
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
  world.register('ticker', HostTicker);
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
  world.register('ticker', HostTicker);
  world.register('network', FakeNetwork);
  world.register('hosting', HostBlock);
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
  assert.deepEqual(network.log, []);

  t.mock.timers.tick(TICK_MS);
  await settled();
  assert.deepEqual(network.calls('claim'), [[BOX, 8]]);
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
  const files = ['extras/block/BlockPlace.ts', 'extras/host/HostGround.ts', 'systems/HostBlock.ts', 'systems/HostTicker.ts', 'systems/Network.ts', 'systems/HostPrograms.ts', 'extras/host/HostProgramRules.ts', 'extras/host/HostProgramJudge.ts', 'extras/host/HostProgramPast.ts', 'extras/program/ProgramSection.ts', 'extras/program/ProgramFrames.ts', 'createHostWorld.ts'];
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    // This is asked of the code, without what the comments say.
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    const imported = [...code.matchAll(/\bfrom\s+'([^']+)'/g)].map(([, from]) => from);
    // The frames' codec and the rules of the ground stand alone: they import nothing at all.
    assert.ok(imported.length > 0 || ['extras/program/ProgramFrames.ts', 'extras/block/BlockPlace.ts'].includes(file));
    // A file of extras is in one of its folders, and reaches the others beside it.
    const part = '(avatar|voice|transport|tab|host|program|panels|block|stores|world)';
    const engine = new RegExp(`^(\\.{1,2}\\/)(\\.\\.\\/)?((systems|wasm|extras\\/${part}|${part})\\/)?[A-Za-z_]+$`);
    for (const from of imported) assert.match(from, engine, `${file} imports ${from}`);
    assert.doesNotMatch(code, /\b(import|require)\s*\(/, `${file} imports at run time`);
    // Nor of what is in quotes, such as the name of an output of the state machine.
    assert.doesNotMatch(
      code.replace(/'(?:[^'\\\n]|\\.)*'/g, "''"),
      /\b(window|document|navigator|location|process|Buffer|globalThis|fetch)\b/,
      `${file} reaches for a page or for Node`,
    );
    // What Node cannot take off a file as it loads it.
    assert.doesNotMatch(code, /\benum\s+[A-Za-z]|\bnamespace\s+[A-Za-z]|constructor\s*\([^)]*\b(public|private|protected|readonly)\b/, `${file} is not erasable`);
  }
});
