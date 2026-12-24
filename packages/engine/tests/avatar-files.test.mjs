// Avatar files from one page to the others (../systems/ClientAvatarFiles.ts): the real network, signed in to a real `mv-node` on
// loopback (./node.mjs) and linked by the transport of ./fakes.mjs, and then the choice of whom to ask next, with a network
// that only writes down what it is asked. Files are random bytes: nobody looks into them here.
//
// `MV_OLD_TREE` names a checkout of an earlier version with its WASM in place (packages/engine/wasm): then a page of that
// version is put beside these.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three/webgpu';
import { FakeHub, FakeTransport } from './fakes.mjs';
import { NO_NODE, startNode } from './node.mjs';

const { World } = await import('../World.ts');
const { System } = await import('../systems/System.ts');
const { Network } = await import('../systems/Network.ts');
const { ClientAccount } = await import('../systems/ClientAccount.ts');
const { ClientAvatarFiles, AVATAR_FILE_BYTES, avatarFileText, readAvatarFileText } = await import('../systems/ClientAvatarFiles.ts');

const OLD_TREE = process.env.MV_OLD_TREE;
const opts = { skip: NO_NODE, timeout: 60_000 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const file = (size = 18_300) => new Uint8Array(randomBytes(size));
const same = (a, b) => a !== undefined && b !== undefined && Buffer.compare(a, b) === 0;

async function until(what, check, ms = 10_000) {
  for (const end = Date.now() + ms; !check(); await sleep(10)) if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
}

/** The people around, as far as the systems of this test ask for them, and where they stand. */
class People extends System {
  people = new Map();
  start() {
    this.world.network.on('peerJoined', (peer, identity) => this.people.set(peer, { identity, root: new THREE.Group() }));
    this.world.network.on('peerLeft', (peer) => this.people.delete(peer));
  }
}
class Graphics extends System {
  rig = new THREE.Group();
}

let pages = 0;

/** A page signed in to this node, with somebody who stands at `x`: the network, the account and the avatar files, and nothing drawn. */
async function page(t, node, hub, x = 0, of = { World, Network, ClientAccount, ClientAvatarFiles, wasm: new URL('../wasm/mv_client_web_bg.wasm', import.meta.url) }) {
  const n = ++pages, world = new of.World(), seen = [], seed = (byte) => new Uint8Array(32).fill(byte).fill(n, 1, 2);
  world.register('graphics', Graphics);
  const network = world.register('network', of.Network), entities = world.register('entities', People);
  world.register('account', of.ClientAccount);
  const files = of.ClientAvatarFiles && world.register('avatarFiles', of.ClientAvatarFiles);
  files?.on('changed', (peer) => seen.push([peer, files.of(peer)]));
  const transport = new FakeTransport(hub);
  // Every message for a `blob` channel, by the peer it is for.
  const sent = [], sendBlob = transport.sendBlob.bind(transport);
  transport.sendBlob = (peer, bytes) => (sent.push([peer, bytes.length]), sendBlob(peer, bytes));
  await world.init({ transport, wasm: new Uint8Array(readFileSync(of.wasm)), identity: { rootSeed: seed(1), deviceSeed: seed(2) }, nodes: [node.address] });
  let aside = 0;
  const standing = setInterval(() => {
    const pose = new Float32Array(29);
    pose.set([x + (aside = 0.02 - aside), 0, 0]);
    pose.set([x, 1.6, 0], 6);
    pose[12] = 1;
    network.setPose(pose);
    world.tick();
  }, 20);
  const leave = () => {
    clearInterval(standing);
    world.destroy();
  };
  t.after(leave);
  await until('it is signed in', () => network.identity !== undefined && network.nodes().every((node) => node.ready));
  return { network, entities, files, seen, leave, account: world.account, bytesTo: (peer) => sent.filter(([to]) => to === peer).reduce((sum, [, bytes]) => sum + bytes, 0) };
}

test('whoever is joined with somebody gets their file from them, once, and has it for as long as they say so', opts, async (t) => {
  const node = await startNode(t), hub = new FakeHub(), [first, second] = [file(), file(AVATAR_FILE_BYTES)];
  const one = await page(t, node, hub), two = await page(t, node, hub, 1);
  one.files.set(first);
  assert.match(one.files.name, /^[0-9a-f]{64}$/);
  const me = one.network.key;
  await until('the other has it', () => same(two.files.of(me), first));
  assert.equal(two.seen.length, 1, 'they are told once, when it is there');

  // Somebody who comes later gets it too, and nobody is sent more than the file and what names its parts.
  const three = await page(t, node, hub, 2);
  await until('the third has it', () => same(three.files.of(me), first));
  for (const { network } of [two, three]) assert.ok(one.bytesTo(network.key) < first.length + 200, `${one.bytesTo(network.key)} bytes were sent`);

  // They put on another: they keep the one before until it is there.
  one.files.set(second);
  await until('the others have the next', () => same(two.files.of(me), second) && same(three.files.of(me), second));
  assert.deepEqual(two.seen.map(([peer, bytes]) => [peer, bytes?.length]), [[me, first.length], [me, second.length]]);

  // Back to the first, which the others still have: nothing is sent.
  const before = one.bytesTo(two.network.key);
  one.files.set(first);
  await until('the other has the first again', () => same(two.files.of(me), first));
  assert.equal(one.bytesTo(two.network.key), before);

  // The second wears the same. The third has it, and asks nobody.
  two.files.set(first);
  await until('the third sees both in it', () => same(three.files.of(two.network.key), first) && same(three.files.of(me), first));
  assert.equal(two.bytesTo(three.network.key), 0);

  // They take it off, and the other one leaves.
  one.files.set();
  await until('nobody sees it', () => !two.files.of(me) && !three.files.of(me));
  assert.equal(one.files.name, undefined);
  two.leave();
  await until('the other is gone', () => !three.entities.people.has(two.network.key));
  assert.equal(three.files.of(two.network.key), undefined);
});

test('a file that is too long is told to nobody, and one beside a name, a drawing and a mount fits', opts, async (t) => {
  const node = await startNode(t), one = await page(t, node, new FakeHub()), said = [], setAbout = one.network.setAbout.bind(one.network);
  one.network.setAbout = (statement) => {
    const taken = setAbout(statement);
    if (taken) said.push(statement.length ? JSON.parse(new TextDecoder().decode(statement)) : {});
    return taken;
  };
  one.files.set(file(AVATAR_FILE_BYTES + 1));
  assert.deepEqual([one.files.name, said], [undefined, []]);
  one.files.set(file(100));
  assert.deepEqual(said.at(-1), { avatarFile: `${one.files.name}:100` });
  one.account.setAvatar('d'.repeat(900));
  one.account.setMount('m'.repeat(800));
  assert.deepEqual(said.at(-1), { avatar: 'd'.repeat(900), avatarFile: `${one.files.name}:100`, mount: 'm'.repeat(800) });
  // With no room for the mount, it is the one that every page has.
  one.account.setMount('m'.repeat(1_200));
  assert.equal(said.at(-1).mount, 'motorbike');
  one.files.set();
  assert.deepEqual(Object.keys(said.at(-1)), ['avatar', 'mount']);
});

test('what a statement says of a file is a name and a length, or nothing', () => {
  const name = 'ab'.repeat(32);
  assert.deepEqual(readAvatarFileText(avatarFileText(name, 18_300)), { name, length: 18_300 });
  assert.deepEqual(readAvatarFileText(`${name}:65536`)?.length, 65_536);
  for (const text of [undefined, 7, {}, '', name, `${name}:0`, `${name}:65537`, `${name}:99999999`, `${name}:1e3`, `${name.toUpperCase()}:10`, ` ${name}:10`, `${name}:10\n`]) {
    assert.equal(readAvatarFileText(text), undefined, String(text));
  }
});

/** The system alone, among people who stand at these distances and each say they have a file, with a clock that is set by hand. */
function alone(t, metres) {
  let now = 1_000;
  const clock = mock.method(performance, 'now', () => now);
  t.after(() => clock.mock.restore());
  const asked = [], heard = [], world = new World();
  class Fake extends System {
    setPersonFile = (bytes) => bytes && 'ff'.repeat(32);
    wantPersonFile = (peer, file) => void asked.push(file ? peer : `not ${peer}`);
    tell = (...said) => this.emit(...said);
  }
  world.register('graphics', Graphics);
  const network = world.register('network', Fake), people = world.register('entities', People).people;
  world.register('account', class extends System { setAvatarFile() {} });
  const files = world.register('avatarFiles', ClientAvatarFiles);
  world.start();
  files.on('changed', (peer) => heard.push(peer));
  const name = (of) => Buffer.from(of.padEnd(32, '.')).toString('hex');
  const says = (peer, of = peer) => network.tell('peerAbout', peer, new TextEncoder().encode(of ? JSON.stringify({ avatarFile: `${name(of)}:10` }) : '{}'));
  for (const [peer, z] of Object.entries(metres)) {
    network.tell('peerJoined', peer, peer);
    people.get(peer).root.position.set(0, 0, z);
    says(peer);
  }
  return {
    files, heard, says, tell: network.tell, name,
    /** Whom it asks as so many seconds pass. */
    after(seconds) {
      now += seconds * 1000;
      files.update();
      return asked.splice(0);
    },
    comes: (peer, of = peer) => network.tell('personFile', peer, name(of), Uint8Array.of(of.charCodeAt(0))),
    misses: (peer) => network.tell('personFileMissed', peer, name(peer)),
  };
}

test('the nearest are asked first and four at once, and whoever is slow or has nothing holds nobody up', (t) => {
  const it = alone(t, { a: 60, b: 5, c: 1, d: 30, e: 9, f: 90, g: 2 });
  assert.deepEqual(it.after(0), ['c', 'g', 'b', 'e']);
  assert.deepEqual(it.after(1), []);
  it.comes('g');
  assert.deepEqual([it.heard, [...it.files.of('g')]], [['g'], ['g'.charCodeAt(0)]]);
  assert.deepEqual(it.after(1), ['d']);
  // The three that were asked first take their time: others have their turn.
  assert.deepEqual(it.after(1.5), ['a', 'f']);
  it.comes('b');
  assert.deepEqual(it.heard, ['g', 'b']);

  // One has nothing: they are asked again, each time later.
  it.misses('c');
  assert.deepEqual([it.after(9), it.after(2)], [[], ['c']]);
  it.misses('c');
  assert.deepEqual([it.after(19), it.after(2)], [[], ['c']]);
  for (let times = 0; times < 9; times += 1) (it.misses('c'), it.after(321));
  it.misses('c');
  assert.deepEqual([it.after(319), it.after(2)], [[], ['c']], 'and at the latest after five minutes');
  assert.equal(it.files.of('c'), undefined);
});

test('of several who wear the same one is asked, and one that another is worn in place of is not waited for', (t) => {
  const it = alone(t, {});
  for (const peer of ['a', 'b', 'c']) (it.tell('peerJoined', peer, peer), it.says(peer, 'z'));
  assert.deepEqual(it.after(0), ['a']);
  // They are slow, so the next is asked too. Whose comes first counts, and the other's is not waited for.
  assert.deepEqual(it.after(4), ['b']);
  it.comes('b', 'z');
  assert.deepEqual(it.heard, ['a', 'b', 'c']);
  assert.deepEqual(it.after(4), ['not a']);

  // One puts on another and then a third, before the second has come.
  it.heard.length = 0;
  it.says('a', 'y');
  assert.deepEqual([it.after(1), [...it.files.of('a')]], [['a'], ['z'.charCodeAt(0)]], 'they are seen in the one before');
  it.says('a', 'x');
  assert.deepEqual([it.after(1), it.heard], [['not a', 'a'], []]);
  // That one cannot be had: then they have none.
  it.tell('personFileMissed', 'a', it.name('x'));
  assert.deepEqual([it.heard, it.files.of('a')], [['a'], undefined]);
  // A statement without one takes it back, and so does going.
  it.says('b', '');
  it.tell('peerLeft', 'c');
  assert.deepEqual([it.heard, it.files.of('b'), it.files.of('c')], [['a', 'b', 'c'], undefined, undefined]);
});

test('a page of an earlier version is not troubled by a file, and nobody waits for one of theirs', { ...opts, skip: opts.skip || (OLD_TREE ? false : 'MV_OLD_TREE names no checkout of an earlier version') }, async (t) => {
  const from = (path) => import(pathToFileURL(join(OLD_TREE, 'packages/engine', path)));
  const old = { ...await from('World.ts'), ...await from('systems/Network.ts'), ...await from('systems/ClientAccount.ts'), wasm: join(OLD_TREE, 'packages/engine/wasm/mv_client_web_bg.wasm') };
  const node = await startNode(t), hub = new FakeHub(), one = await page(t, node, hub), two = await page(t, node, hub, 1, old), three = await page(t, node, hub, 2);
  const said = [], left = [];
  two.network.on('peerAbout', (peer, statement) => said.push(peer));
  for (const { network } of [one, two, three]) network.on('peerLeft', (peer) => left.push(peer));
  await until('all are joined', () => [one, two, three].every(({ entities }) => entities.people.size === 2));
  const bytes = file();
  one.files.set(bytes);
  await until('the new page has it and the old one was told of it', () => same(three.files.of(one.network.key), bytes) && said.includes(one.network.key));
  // An old page that says it has a file, which none does, has it asked for once and says that it has none.
  two.network.setAbout(new TextEncoder().encode(JSON.stringify({ avatarFile: `${'cd'.repeat(32)}:18300` })));
  const missed = [];
  one.network.on('personFileMissed', (peer) => missed.push(peer));
  await until('it is missed', () => missed.length > 0);
  await sleep(500);
  assert.deepEqual([missed, left], [[two.network.key], []]);
});
