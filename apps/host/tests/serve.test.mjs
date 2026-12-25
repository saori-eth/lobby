// `mv-host serve`, several blocks in one process. How it looks after them is judged with a host that needs no engine
// (`fixtures/fake-host.mjs`). The last tests run the command as it is, with a private node and visitors on 127.0.0.1
// (`fixtures/visitor.mjs`), each a process of its own.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PROGRAM_API } from '../../../packages/engine/extras/host/HostFolder.ts';
import { listOf } from '../../../packages/engine/tests/list.mjs';
import { NO_NODE, nodeId, startNode } from '../../../packages/engine/tests/node.mjs';
import { controlPlace } from '../src/control.ts';
import { BIN, FAKE_HOST, run, start, tempDir, until } from './helpers.mjs';

const SERVE_HOST = fileURLToPath(new URL('./fixtures/serve-host.mjs', import.meta.url));
const VISITOR = fileURLToPath(new URL('./fixtures/visitor.mjs', import.meta.url));
const TOP = fileURLToPath(new URL('../../..', import.meta.url));

const exists = (path) => lstat(path).then(() => true, () => false);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** A list with a block for each of `names`, whose folders and key files are there, and what a test does with it. */
async function street(t, names, { nodes = [{ id: nodeId(0), url: 'ws://127.0.0.1:9' }], identify, corner = (index) => [20 + index * 40, 20] } = {}) {
  const top = await tempDir(t);
  await mkdir(join(top, 'run'), { mode: 0o700 });
  await writeFile(join(top, 'world.json'), listOf(nodes));
  const env = { XDG_RUNTIME_DIR: join(top, 'run'), HOME: top, FAKE_IDENTITIES: '1' };
  const path = join(top, 'list.json');
  /** The entry of a new block, with `more` in it. */
  const entry = async (name, index, more = {}) => {
    await mkdir(join(top, name), { recursive: true });
    await writeFile(join(top, name, 'block.json'), JSON.stringify({ api: PROGRAM_API, size: [8, 5, 8] }));
    await writeFile(join(top, name, 'main.js'), 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n');
    // Not secrets: the seeds of a test, the same in every run.
    const seed = (word) => createHash('sha256').update(`${word} ${name}`).digest();
    await writeFile(join(top, `${name}.key`), `root ${seed('root').toString('hex')}\ndevice ${seed('device').toString('hex')}\n`, { mode: 0o600 });
    const owner = identify ? await identify(join(top, `${name}.key`)) : createHash('sha256').update(seed('root')).digest('hex');
    return { name, owner, folder: name, key: `${name}.key`, corner: corner(index), ...more };
  };
  const entries = await Promise.all(names.map((name, index) => entry(name, index)));
  const write = (blocks, more = {}) => writeFile(path, JSON.stringify({ 'world': 'world.json', 'rtc-bind': '127.0.0.1', 'files': 'off', ...more, blocks }));
  await write(entries);
  const ask = async (...words) => run(t, BIN, words, env);
  return {
    top, env, path, entry, entries, write, ask,
    /** How the list's blocks stand, by name. */
    standing: async () => {
      const { status, out, err } = await ask('status', path, '--json');
      assert.equal(status, 0, err);
      return Object.fromEntries(JSON.parse(out).blocks.map((block) => [block.name, block]));
    },
    fault: (name, what) => (what === undefined ? rm(join(top, name, 'fault')) : writeFile(join(top, name, 'fault'), what)),
  };
}

const events = (host, block, name) => host.out.map((line) => JSON.parse(line)).filter((event) => event.block === block && (name === undefined || event.event === name));
const isLive = (name) => (line) => line.startsWith(`{"block":"${name}",`) && line.includes('"block-live"');

test('serve hosts every block of its list, each with its own socket, and leaves with all of them', async (t) => {
  const { top, env, path, entries, write, ask } = await street(t, ['lamp', 'garden']);
  await write([{ ...entries[0], storage: 3, traffic: 20 }, { ...entries[1], scripts: false }]);
  const host = start(t, FAKE_HOST, ['serve', path], env);
  await host.line((line) => /^lamp .* block-live$/.test(line));
  await host.line((line) => /^garden .* block-live$/.test(line));
  // Each line of what happens begins with its block, and what follows is the line `run` prints.
  assert.match(host.out.find((line) => line.startsWith('garden')), new RegExp(`^garden \\d{4}\\S+Z started folder=${join(top, 'garden')} key=1{64} identity=${entries[1].owner} box=\\[60,20,8,8,5\\] `));
  assert.ok(host.err.includes(`mv-host: hosts 2 blocks of ${path}: mv-host status ${path} says how each one stands`), host.err.join('\n'));

  const handed = Object.fromEntries(host.err.filter((line) => line.startsWith('options ')).map((line) => JSON.parse(line.slice('options '.length))).map((options) => [options.folder, options]));
  const [lamp, garden] = ['lamp', 'garden'].map((name) => handed[join(top, name)]);
  assert.deepEqual(lamp.limits, { storage: { most: 3 * 1024 * 1024 }, traffic: {} });
  assert.deepEqual([garden.limits, lamp.hostHalf, garden.hostHalf], [undefined, true, false]);
  assert.equal(lamp.store, join(top, '.local', 'share', 'metaverse', `${entries[0].owner.slice(0, 16)}.store`));
  assert.deepEqual([garden.store, lamp.rtc, garden.box], [undefined, { bind: '127.0.0.1' }, [60, 20, 8, 8, 5]]);

  // A block is reached by its folder, as one that has a process of its own, and the list by its path.
  const one = await ask('status', join(top, 'lamp'), '--json');
  assert.equal(JSON.parse(one.out).identity, entries[0].owner);
  assert.match((await ask('logs', join(top, 'garden'))).out, /Z block-live$/);
  assert.match((await ask('reload', join(top, 'lamp'))).out, /^loaded [0-9a-f]{64}$/);
  const all = await ask('status', path);
  assert.deepEqual(all.out.split('\n'), [
    'https      off, visitors link over UDP: --files off',
    'lamp       live, at 20,20, 0 visitors, program none', `    ${join(top, 'lamp')}`,
    'garden     live, at 60,20, 0 visitors, program off', `    ${join(top, 'garden')}`,
  ]);
  const said = await ask('logs', path);
  assert.deepEqual([said.status, said.err], [1, 'mv-host: the host says: each block of the list has events of its own: ask with its folder, mv-host logs <folder>']);
  const second = await run(t, FAKE_HOST, ['serve', path], env);
  assert.equal(second.status, 2);
  assert.match(second.err, /its control socket .* answers$/);

  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.equal(ended.status, 0, ended.err);
  assert.deepEqual(host.out.slice(-2).map((line) => line.replace(/ \S+Z /, ' ')).sort(), ['garden stopping reason=signal signal=SIGTERM', 'lamp stopping reason=signal signal=SIGTERM']);
  assert.equal(host.err.filter((line) => line === 'stopped').length, 2);
  for (const place of [join(top, 'lamp'), join(top, 'garden')]) assert.equal(await exists((await controlPlace(place, env)).path), false);
  assert.equal(await exists((await controlPlace(path, env, true)).path), false);
  // No seed is in anything it printed.
  for (const name of ['lamp', 'garden']) {
    for (const seed of (await readFile(join(top, `${name}.key`), 'utf8')).match(/[0-9a-f]{64}/g)) assert.ok(!`${ended.out}${ended.err}${all.out}`.includes(seed));
  }
});

test('a block that breaks is started again, one that cannot be hosted is tried again, one that is retired is left alone, and the others go on', async (t) => {
  const { top, env, path, entries, write, standing, fault } = await street(t, ['steady', 'breaks', 'refused', 'retired', 'keyless', 'stranger', 'folderless']);
  await write(entries.map((entry) => (entry.name === 'stranger' ? { ...entry, owner: 'ab'.repeat(32) } : entry)));
  await rm(join(top, 'keyless.key'));
  await rm(join(top, 'folderless'), { recursive: true });
  await Promise.all([fault('breaks', 'throw'), fault('refused', 'refuse'), fault('retired', 'retire')]);
  const host = start(t, FAKE_HOST, ['serve', path, '--json'], env);
  await host.line(isLive('steady'));
  await until(() => events(host, 'breaks', 'started').length >= 2, 10_000);
  const [stopping] = events(host, 'breaks', 'stopping');
  assert.deepEqual([stopping.reason, stopping.error], ['crashed', 'the fake host broke']);
  assert.deepEqual(events(host, 'retired', 'stopping').map(({ reason }) => reason), ['retired']);

  await until(async () => (await standing()).breaks.state === 'waiting', 10_000);
  const now = await standing();
  assert.deepEqual([now.steady.state, now.steady.why, now.steady.host.block.live], ['running', null, true]);
  assert.deepEqual([now.breaks.why, now.breaks.host], ['its host failed: the fake host broke', null]);
  assert.ok(now.breaks.retryMs > 0 && now.breaks.retryMs <= 5000, String(now.breaks.retryMs));
  assert.deepEqual([now.refused.state, now.refused.why], ['waiting', 'the fake host does not start']);
  assert.deepEqual([now.retired.state, now.retired.why, now.retired.retryMs], ['retired', 'another host with its key took its place', null]);
  assert.equal(now.keyless.why, `the key file ${join(top, 'keyless.key')} is not there. mv-host key --key ${join(top, 'keyless.key')} makes one and prints its identity`);
  assert.equal(await exists(join(top, 'keyless.key')), false, 'a key file was made, whose identity nobody was given');
  assert.equal(now.stranger.why, `"owner" is ${'ab'.repeat(32)}, and the key file ${join(top, 'stranger.key')} is of the identity ${entries[5].owner}`);
  assert.equal(now.folderless.why, `${join(top, 'folderless')} is not a folder`);
  // What repeats is said once.
  const said = (name) => host.err.filter((line) => line.startsWith(`mv-host: ${name}: it cannot be hosted`));
  assert.deepEqual(said('refused'), ['mv-host: refused: it cannot be hosted: the fake host does not start. It is tried again until it can be']);
  assert.equal(events(host, 'steady', 'started').length, 1);

  // Once what was wrong is mended they are hosted, at the latest when the list is read again, and so is the retired one.
  await Promise.all([fault('breaks'), fault('refused'), fault('retired')]);
  const { ask } = { ask: (...words) => run(t, BIN, words, env) };
  await write(entries.filter(({ name }) => name !== 'keyless' && name !== 'folderless'));
  const again = await ask('reload', path);
  assert.deepEqual([again.status, again.out], [0, 'stopped: keyless, folderless; started anew: stranger']);
  await until(async () => Object.values(await standing()).every(({ state }) => state === 'running'), 10_000);
  assert.deepEqual(Object.keys(await standing()).sort(), ['breaks', 'refused', 'retired', 'steady', 'stranger']);
  assert.equal(events(host, 'steady', 'started').length, 1, 'the block that was well was started again');
});

test('reload starts what is new in the list, stops what is gone, starts anew what changed, and takes no list that is not in order', async (t) => {
  const { env, path, entries, entry, write, ask, standing } = await street(t, ['stays', 'goes', 'changes']);
  const host = start(t, FAKE_HOST, ['serve', path, '--json'], env);
  for (const name of ['stays', 'goes', 'changes']) await host.line(isLive(name));
  assert.deepEqual((await ask('reload', path)).out, 'unchanged');

  await writeFile(path, '{');
  const broken = await ask('reload', path);
  assert.equal(broken.status, 1);
  assert.match(broken.out, /JSON.*\nthe list was not taken, and all blocks are as they were$/);

  // The new one takes the ground, the folder and the key of the one that goes.
  const [stays, goes, changes] = entries;
  await write([stays, { ...goes, name: 'comes' }, { ...changes, 'max-visitors': 3 }, await entry('other', 3)], { files: 'auto' });
  const read = await ask('reload', path);
  assert.deepEqual(read.out.split('\n'), ['started: comes, other; stopped: goes; started anew: changes', 'what the blocks share is another now: start mv-host serve again to have it']);
  for (const name of ['comes', 'other']) await host.line(isLive(name));
  await until(() => events(host, 'changes', 'started').length === 2);
  assert.deepEqual(events(host, 'changes', 'started').map(({ maxVisitors }) => maxVisitors), [16, 3]);
  assert.deepEqual([events(host, 'goes', 'stopping')[0].reason, events(host, 'stays').some(({ event }) => event === 'stopping')], ['list', false]);
  assert.deepEqual(Object.keys(await standing()).sort(), ['changes', 'comes', 'other', 'stays']);
  host.child.kill('SIGTERM');
  assert.equal((await host.ended).status, 0);
});

test("a throw out of the client's memory, which all blocks share, ends the whole process with 4", async (t) => {
  const { env, path, fault } = await street(t, ['well', 'hit']);
  await fault('hit', 'wasm');
  const { status, out, err } = await run(t, FAKE_HOST, ['serve', path, '--json'], env);
  assert.equal(status, 4, err);
  assert.match(err, /^mv-host: the whole host failed: RuntimeError: unreachable/m);
  const last = Object.fromEntries(out.split('\n').map((line) => JSON.parse(line)).filter(({ event }) => event === 'stopping').map(({ block, reason }) => [block, reason]));
  assert.deepEqual(last, { well: 'crashed', hit: 'crashed' });
});

test('a list or a world file that is not in order, and a list that is none, end the start with 2', async (t) => {
  const { top, env, path, entries, write } = await street(t, ['lamp']);
  const refused = async (words, why) => {
    const { status, err } = await run(t, FAKE_HOST, words, env);
    assert.equal(status, 2, err);
    assert.match(err, why);
  };
  await write([{ ...entries[0], traffic: 'much' }]);
  await refused(['serve', path], /list\.json, block 1 \(lamp\): "traffic" is a number$/);
  await write(entries, { world: 'absent.json' });
  await refused(['serve', path], /the world file .*absent\.json cannot be read/);
  await refused(['serve', join(top, 'none.json')], /none\.json cannot be read \(ENOENT\)/);
  await refused(['serve'], /serve needs a list of blocks/);
  await refused(['serve', path, '--key', 'x'], /unknown argument --key/);
});

/** A street with the real host: a node, and blocks whose key files' identities are asked of the command. */
async function realStreet(t, names) {
  const node = await startNode(t);
  return street(t, names, {
    nodes: [node],
    identify: async (key) => /^identity ([0-9a-f]{64})/.exec((await run(t, BIN, ['key', '--key', key])).out)[1],
  });
}
const told = (who, name) => who.out.map((line) => JSON.parse(line)).filter((event) => event.event === name);
/** Waits until `test()` is true, and says all that `who` said if it does not come true. */
const wait = (what, who, test, ms = 30_000) => until(test, ms).catch(() => assert.fail(`gave up waiting until ${what}:\n${who.map((each) => `${each.out.join('\n')}\n${each.err.join('\n')}`).join('\n\n')}`));

test('when the host of one block breaks, its visitors lose it until it is back, and those of the block beside it notice nothing', { skip: NO_NODE }, async (t) => {
  const { top, env, path } = await realStreet(t, ['well', 'breaks']);
  const host = start(t, SERVE_HOST, ['serve', path, '--json'], { ...env, SERVE_BREAKS: 'breaks', SERVE_BREAKS_ON: join(top, 'now') });
  await wait('both blocks are live', [host], () => ['well', 'breaks'].every((name) => events(host, name, 'block-live').length === 1 && events(host, name, 'scene-loaded').length === 1));
  const visitors = [[24, 24], [64, 24]].map((at) => start(t, VISITOR, [TOP, join(top, 'world.json'), at.join()], env));
  await wait('both blocks have their visitor', [host, ...visitors], () => ['well', 'breaks'].every((name) => events(host, name, 'visitor-joined').length === 1) && visitors.every((each) => told(each, 'visit').at(-1)?.status === 'visiting'));

  await writeFile(join(top, 'now'), '');
  await wait('the broken one is back with its visitor', [host, ...visitors], () => events(host, 'breaks', 'started').length === 2 && events(host, 'breaks', 'visitor-joined').length === 2);
  assert.match(events(host, 'breaks', 'stopping')[0].error, /broke, as the test asked/);
  assert.equal(told(visitors[0], 'visit').at(-1).status, 'visiting');
  assert.deepEqual([events(host, 'well', 'started').length, events(host, 'well', 'visitor-left').length, events(host, 'well', 'block-suspended').length], [1, 0, 0]);
  // It was heard the whole time: a break of a second would have been said.
  assert.deepEqual(told(visitors[0], 'late'), []);
  host.child.kill('SIGTERM');
  assert.equal((await host.ended).status, 0, host.err.join('\n'));
});

test('a block whose traffic of the day is spent sends its visitors away and lets nobody in, also after a new start, and stays on the street', { skip: NO_NODE }, async (t) => {
  const { top, env, path, entries, write, ask, standing } = await realStreet(t, ['spends', 'free']);
  // A visit of a few seconds takes that much.
  await write([{ ...entries[0], traffic: 0.001 }, entries[1]]);
  let host = start(t, BIN, ['serve', path, '--json'], env);
  await wait('both blocks are live', [host], () => ['spends', 'free'].every((name) => events(host, name, 'block-live').length === 1 && events(host, name, 'scene-loaded').length === 1));
  const visitors = [[24, 24], [64, 24]].map((at) => start(t, VISITOR, [TOP, join(top, 'world.json'), at.join()], env));
  await wait('both blocks have their visitor', [host, ...visitors], () => ['spends', 'free'].every((name) => events(host, name, 'visitor-joined').length === 1));
  await wait('the traffic is spent', [host, ...visitors], () => events(host, 'spends', 'traffic-spent').length === 1);
  await wait('the visitor is out', [host, ...visitors], () => events(host, 'spends', 'visitor-left').length === 1 && told(visitors[0], 'visit').at(-1)?.status !== 'visiting');
  const [spent] = events(host, 'spends', 'traffic-spent');
  assert.ok(spent.sent >= spent.most && spent.most === Math.round(0.001 * 1024 * 1024) && spent.until > Date.now(), JSON.stringify(spent));

  /** Whether the block is on the street and closed, and the one beside it as before. */
  const closed = async () => {
    const { spends, free } = await standing();
    assert.deepEqual([spends.host.block.live, spends.host.block.maxVisitors, spends.host.visitors.length, spends.host.limits.traffic.spent], [true, 0, 0, true]);
    assert.deepEqual([free.host.block.live, free.host.limits], [true, undefined]);
  };
  // Long enough for somebody who tries again to have been let in.
  await sleep(3000);
  await closed();
  assert.equal(events(host, 'spends', 'visitor-joined').length, 1, 'somebody came in');
  assert.equal(told(visitors[0], 'block-gone').length, 0, 'the block left the street');
  assert.deepEqual([events(host, 'free', 'visitor-left').length, told(visitors[1], 'visit').at(-1).status], [0, 'visiting']);
  assert.match((await ask('status', join(top, 'spends'))).out, /^traffic {4}0\.\d MiB of 0\.0 MiB today, so nobody can come in before \d{4}-\d\d-\d\dT00:00:00\.000Z$/m);

  host.child.kill('SIGTERM');
  await host.ended;
  host = start(t, BIN, ['serve', path, '--json'], env);
  await wait('both blocks are live again', [host], () => ['spends', 'free'].every((name) => events(host, name, 'block-live').length === 1));
  await wait('the other block has its visitor back', [host, ...visitors], () => events(host, 'free', 'visitor-joined').length === 1);
  assert.equal(events(host, 'spends', 'traffic-spent').length, 1);
  await sleep(1000);
  await closed();
});
