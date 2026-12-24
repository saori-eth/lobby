// The files of people, what they ride and what they look like, from one page to the others (../systems/ClientPersonFiles.ts): the
// real network, signed in to a real `mv-node` on loopback (./node.mjs) and linked by the transport of ./fakes.mjs, and then the
// choice of whom to ask next, with a network that only writes down what it is asked. The nodes here hold no avatars, so that
// everything goes from page to page: what they hold is for ./avatar-files.test.mjs. Files are random bytes: nobody looks into
// them here.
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
const { ClientPersonFiles, fileText, readFileText } = await import('../systems/ClientPersonFiles.ts');

/** The most bytes of each kind. */
const AVATAR = 65_536, MOUNT = 4_096;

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

/** A page signed in to this node, with somebody who stands at `x`: the network, the account and the files of people, and nothing drawn. */
async function page(t, node, hub, x = 0, of = { World, Network, ClientAccount, ClientPersonFiles, wasm: new URL('../wasm/mv_client_web_bg.wasm', import.meta.url) }) {
  const n = ++pages, world = new of.World(), seen = [], seed = (byte) => new Uint8Array(32).fill(byte).fill(n, 1, 2);
  world.register('graphics', Graphics);
  const network = world.register('network', of.Network), entities = world.register('entities', People);
  world.register('account', of.ClientAccount);
  const files = of.ClientPersonFiles && world.register('personFiles', of.ClientPersonFiles);
  files?.on('changed', (kind, peer) => seen.push([kind, peer, files.of(kind, peer)]));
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
  const { account } = world;
  return {
    network, entities, files, seen, leave, account,
    /** They wear or ride what is in this file, as ../systems/ClientAvatars.ts and ../systems/ClientMounts.ts tell of it. */
    wears: (bytes) => account.setAvatar(undefined, files.set('avatar', bytes)),
    rides: (bytes) => account.setMount(bytes && 'motorbike', files.set('mount', bytes)),
    bytesTo: (peer) => sent.filter(([to]) => to === peer).reduce((sum, [, bytes]) => sum + bytes, 0),
  };
}

test('whoever is joined with somebody gets their file from them, once, and has it for as long as they say so', opts, async (t) => {
  const node = await startNode(t, { args: ['--avatar-traffic', '0'] }), hub = new FakeHub(), [first, second] = [file(), file(AVATAR)];
  const one = await page(t, node, hub), two = await page(t, node, hub, 1);
  one.wears(first);
  const me = one.network.key;
  await until('the other has it', () => same(two.files.of('avatar', me), first));
  assert.equal(two.seen.length, 1, 'they are told once, when it is there');

  // Somebody who comes later gets it too, and nobody is sent more than the file and what names its parts.
  const three = await page(t, node, hub, 2);
  await until('the third has it', () => same(three.files.of('avatar', me), first));
  for (const { network } of [two, three]) assert.ok(one.bytesTo(network.key) < first.length + 200, `${one.bytesTo(network.key)} bytes were sent`);

  // They put on another: they keep the one before until it is there.
  one.wears(second);
  await until('the others have the next', () => same(two.files.of('avatar', me), second) && same(three.files.of('avatar', me), second));
  assert.deepEqual(two.seen.map(([, peer, bytes]) => [peer, bytes?.length]), [[me, first.length], [me, second.length]]);

  // Back to the first, which the others still have: nothing is sent.
  const before = one.bytesTo(two.network.key);
  one.wears(first);
  await until('the other has the first again', () => same(two.files.of('avatar', me), first));
  assert.equal(one.bytesTo(two.network.key), before);

  // The second wears the same. The third has it, and asks nobody.
  two.wears(first);
  await until('the third sees both in it', () => same(three.files.of('avatar', two.network.key), first) && same(three.files.of('avatar', me), first));
  assert.equal(two.bytesTo(three.network.key), 0);

  // They take it off, and the other one leaves.
  one.wears();
  await until('nobody sees it', () => !two.files.of('avatar', me) && !three.files.of('avatar', me));
  two.leave();
  await until('the other is gone', () => !three.entities.people.has(two.network.key));
  assert.equal(three.files.of('avatar', two.network.key), undefined);
});

test('what somebody rides is there before what they look like, and whoever changes mounts again and again is seen on the last', opts, async (t) => {
  const node = await startNode(t, { args: ['--avatar-traffic', '0'] }), hub = new FakeHub(), one = await page(t, node, hub), me = one.network.key, looks = file(AVATAR), mounts = Array.from({ length: 4 }, () => file(MOUNT));
  one.rides(mounts[0]);
  one.wears(looks);
  const two = await page(t, node, hub, 1);
  await until('the other has both', () => two.seen.length === 2);
  assert.deepEqual(two.seen.map(([kind, peer]) => [kind, peer]), [['mount', me], ['avatar', me]]);
  assert.ok(same(two.files.of('mount', me), mounts[0]) && same(two.files.of('avatar', me), looks));
  // The one that is told of last is had, and none of those between is waited for.
  for (const mount of mounts.slice(1)) one.rides(mount);
  await until('the other has the last', () => same(two.files.of('mount', me), mounts[3]));
  // They get off, and on the first one again, which the other still has.
  const before = one.bytesTo(two.network.key);
  one.rides();
  await until('the other hears that they are on foot', () => two.files.said('mount', me) === undefined);
  assert.ok(same(two.files.of('avatar', me), looks));
  one.rides(mounts[0]);
  await until('the other sees them on the first', () => same(two.files.of('mount', me), mounts[0]));
  assert.equal(one.bytesTo(two.network.key), before);
});

test('a file that is too long is told to nobody, and what a statement has no room for gives way', opts, async (t) => {
  const node = await startNode(t, { args: ['--avatar-traffic', '0'] }), one = await page(t, node, new FakeHub()), said = [], setAbout = one.network.setAbout.bind(one.network);
  one.network.setAbout = (statement) => {
    const taken = setAbout(statement);
    if (taken) said.push(statement.length ? JSON.parse(new TextDecoder().decode(statement)) : {});
    return taken;
  };
  assert.deepEqual([one.files.set('avatar', file(AVATAR + 1)), one.files.set('mount', file(MOUNT + 1)), one.files.set('mount', file(0))], [undefined, undefined, undefined]);
  const [avatarFile, mountFile] = [one.files.set('avatar', file(AVATAR)), one.files.set('mount', file(MOUNT))];
  assert.match(avatarFile, /^[0-9a-f]{64}:65536$/);
  assert.match(mountFile, /^[0-9a-f]{64}:4096$/);
  one.account.setAvatar(undefined, avatarFile);
  assert.deepEqual(said.at(-1), { avatarFile });
  one.account.setMount('motorbike', mountFile);
  one.account.setAvatar('d'.repeat(1_200), avatarFile);
  assert.deepEqual(said.at(-1), { avatar: 'd'.repeat(1_200), avatarFile, mount: 'motorbike', mountFile });
  // With no room for the mount, it is the one that every page has.
  one.account.setMount('m'.repeat(1_200));
  assert.deepEqual([said.at(-1).mount, said.at(-1).mountFile], ['motorbike', undefined]);
  one.account.setAvatar('d'.repeat(900));
  assert.deepEqual(Object.keys(said.at(-1)), ['avatar', 'mount']);
  one.account.setMount();
  one.account.setAvatar();
  assert.deepEqual(said.at(-1), {});
});

test('what a statement says of a file is a name and a length, or nothing', () => {
  const name = 'ab'.repeat(32), text = fileText(name, 4_096);
  assert.deepEqual([readFileText('avatar', text), readFileText('mount', text)], Array(2).fill({ text, name, length: 4_096 }));
  assert.deepEqual(readFileText('avatar', `${name}:65536`)?.length, 65_536);
  assert.equal(readFileText('mount', `${name}:4097`), undefined, 'a mount is refused by its length');
  for (const text of [undefined, null, 7, {}, '', name, `${name}:0`, `${name}:010`, `${name}:65537`, `${name}:99999999`, `${name}:1e3`, `${name.toUpperCase()}:10`, ` ${name}:10`, `${name}:10\n`]) {
    assert.equal(readFileText('avatar', text), undefined, String(text));
  }
});

/**
 * The system alone, among people who stand at these distances and each say they have a file, with a clock that is set by
 * hand. With `nodes` they are asked for avatars and say nothing before the test does, and else they give none.
 */
function alone(t, metres, { field = 'avatarFile', nodes = false } = {}) {
  let now = 1_000;
  const clock = mock.method(performance, 'now', () => now);
  t.after(() => clock.mock.restore());
  const asked = [], heard = [], world = new World();
  class Fake extends System {
    setPersonFile = (_, bytes) => bytes && 'ff'.repeat(32);
    wantPersonFile = (kind, peer, file) => void asked.push(`${file ? '' : 'not '}${kind === 'mount' ? 'mount of ' : ''}${peer}`);
    setAvatarFile = (bytes) => bytes && 'ff'.repeat(32);
    wantAvatarFile = (name) => {
      if (nodes) asked.push(`nodes for ${was(name)}`);
      else this.emit('avatarFileMissed', name);
      return true;
    };
    forgetAvatarFile = (name) => void (nodes && asked.push(`nodes not for ${was(name)}`));
    tell = (...said) => this.emit(...said);
  }
  const was = (name) => Buffer.from(name, 'hex').toString().replace(/\.+$/, '');
  world.register('graphics', Graphics);
  const network = world.register('network', Fake), people = world.register('entities', People).people;
  const files = world.register('personFiles', ClientPersonFiles);
  world.start();
  files.on('changed', (_, peer) => heard.push(peer));
  const name = (of) => Buffer.from(of.padEnd(32, '.')).toString('hex'), text = (of, bytes = 1) => fileText(name(of), bytes);
  const tells = (peer, statement) => network.tell('peerAbout', peer, new TextEncoder().encode(JSON.stringify(statement)));
  const says = (peer, of = peer) => tells(peer, of ? { [field]: text(of) } : {});
  for (const [peer, z] of Object.entries(metres)) {
    network.tell('peerJoined', peer, peer);
    people.get(peer).root.position.set(0, 0, z);
    says(peer);
  }
  return {
    files, heard, says, tells, tell: network.tell, name, text,
    /** Whom it asks as so many seconds pass. */
    after(seconds) {
      now += seconds * 1000;
      files.update();
      return asked.splice(0);
    },
    comes: (peer, of = peer) => network.tell('personFile', peer, name(of), Uint8Array.of(of.charCodeAt(0))),
    misses: (peer) => network.tell('personFileMissed', peer, name(peer)),
    /** What the nodes say of the file with this name. */
    nodesGive: (of) => network.tell('avatarFile', name(of), Uint8Array.of(of.charCodeAt(0))),
    nodesMiss: (of) => network.tell('avatarFileMissed', name(of)),
  };
}

test('everybody is asked for what they ride at once, before anybody is for an avatar, and whoever else rides the same after a second and a half', (t) => {
  const it = alone(t, {}), all = ['a', 'b', 'c', 'd', 'e', 'f'];
  for (const [i, peer] of all.entries()) {
    it.tell('peerJoined', peer, peer);
    it.tells(peer, { avatarFile: it.text(`${peer} looks`), mountFile: it.text(i < 5 ? peer : 'a') });
  }
  assert.deepEqual(it.after(0), [...all.slice(0, 5).map((peer) => `mount of ${peer}`), 'a', 'b', 'c', 'd']);
  assert.deepEqual(it.after(1.4), []);
  assert.deepEqual(it.after(0.2), ['mount of f']);
  // The one cannot be had of the first and comes from the last.
  it.misses('a');
  assert.deepEqual([it.files.missed('mount', 'a'), it.files.missed('mount', 'f'), it.heard], [true, false, []]);
  it.comes('f', 'a');
  assert.deepEqual([it.files.missed('mount', 'a'), it.heard, [...it.files.of('mount', 'a')]], [false, ['a', 'f'], ['a'.charCodeAt(0)]]);
  assert.equal(it.files.of('avatar', 'a'), undefined);
  // Somebody rides another one while their avatar is on its way.
  it.tells('b', { avatarFile: it.text('b looks'), mountFile: it.text('z') });
  assert.deepEqual(it.after(0.1), ['not mount of b', 'mount of b']);
});

test('whoever says a wrong length for a file that is here has none, and the file is asked for as an avatar and a mount alike', (t) => {
  const it = alone(t, {});
  for (const peer of ['a', 'b', 'c']) it.tell('peerJoined', peer, peer);
  it.says('a', 'x');
  assert.deepEqual(it.after(0), ['a']);
  it.comes('a', 'x');
  it.tells('b', { mountFile: it.text('x') });
  it.tells('c', { mountFile: it.text('x', 2) });
  assert.deepEqual([[...it.files.of('mount', 'b')], it.files.of('mount', 'c')], [['x'.charCodeAt(0)], undefined]);
  assert.deepEqual(it.after(0), ['mount of c']);
});

test('files of people who are gone are kept, up to four mebibytes of them and those that were heard of last', (t) => {
  const it = alone(t, {}), large = (n) => new Uint8Array(AVATAR).fill(n), name = (n) => n.toString(16).padStart(64, '0');
  it.tell('peerJoined', 'a', 'a');
  it.tells('a', { avatarFile: fileText(name(0), AVATAR) });
  const all = Array.from({ length: 80 }, (_, n) => it.files.take(name(n), large(n)));
  const here = () => all.filter((text) => it.files.find(text)).map((text) => all.indexOf(text));
  // The first is worn.
  assert.deepEqual([here().length, here()[0], here()[1]], [64, 0, 17]);
  it.tells('a', { avatarFile: all[17] });
  it.tells('a', {});
  it.files.take(name(90), large(90));
  assert.deepEqual([it.files.find(all[17])?.[0], it.files.find(all[0])], [17, undefined]);
  // Of what is small there may be many.
  for (let n = 100; n < 700; n++) it.files.take(name(n), new Uint8Array(MOUNT).fill(n));
  assert.ok(it.files.find(fileText(name(100), MOUNT)) && !it.files.find(all[79 - 30]));
  // One of this person's that they put on another in place of may be somebody else's as well.
  const own = it.files.set('mount', Uint8Array.of(1));
  assert.equal(it.files.set('mount'), undefined);
  assert.ok(it.files.find(own));
});

test('the nearest are asked first and four at once, and whoever is slow or has nothing holds nobody up', (t) => {
  const it = alone(t, { a: 60, b: 5, c: 1, d: 30, e: 9, f: 90, g: 2 });
  assert.deepEqual(it.after(0), ['c', 'g', 'b', 'e']);
  assert.deepEqual(it.after(1), []);
  it.comes('g');
  assert.deepEqual([it.heard, [...it.files.of('avatar', 'g')]], [['g'], ['g'.charCodeAt(0)]]);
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
  assert.equal(it.files.of('avatar', 'c'), undefined);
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
  assert.deepEqual([it.after(1), [...it.files.of('avatar', 'a')]], [['a'], ['z'.charCodeAt(0)]], 'they are seen in the one before');
  it.says('a', 'x');
  assert.deepEqual([it.after(1), it.heard], [['not a', 'a'], []]);
  // That one cannot be had: then they have none.
  it.tell('personFileMissed', 'a', it.name('x'));
  assert.deepEqual([it.heard, it.files.of('avatar', 'a')], [['a'], undefined]);
  // A statement without one takes it back, and so does going.
  it.says('b', '');
  it.tell('peerLeft', 'c');
  assert.deepEqual([it.heard, it.files.of('avatar', 'b'), it.files.of('avatar', 'c')], [['a', 'b', 'c'], undefined, undefined]);
});

test('the nodes are asked for an avatar first, and its person when they do not give it or take long', (t) => {
  const it = alone(t, {}, { nodes: true });
  for (const peer of ['a', 'b', 'c', 'd']) it.tell('peerJoined', peer, peer);
  // What somebody rides is nothing to the nodes.
  it.tells('d', { mountFile: it.text('m') });
  it.says('a', 'x');
  assert.deepEqual(it.after(0), ['mount of d', 'nodes for x']);
  it.nodesGive('x');
  assert.deepEqual([it.heard, [...it.files.of('avatar', 'a')], it.after(9)], [['a'], ['x'.charCodeAt(0)], ['nodes not for x']]);
  it.heard.length = 0;

  // They have none, so one of the two who wear it is asked, and the other when that one has none either.
  for (const peer of ['b', 'c']) it.says(peer, 'y');
  assert.deepEqual(it.after(0), ['nodes for y']);
  it.nodesMiss('y');
  assert.deepEqual(it.after(0), ['nodes not for y', 'b']);
  it.tell('personFileMissed', 'b', it.name('y'));
  assert.deepEqual(it.after(0), ['nodes not for y', 'nodes for y']);
  it.nodesMiss('y');
  it.comes('c', 'y');
  assert.deepEqual([it.after(0), it.heard], [['nodes not for y', 'c', 'nodes not for y'], ['b', 'c']]);
  // A file that nobody was asked for is somebody else's affair.
  it.nodesMiss('q');
  assert.deepEqual(it.after(0), []);

  // They say nothing for three seconds: then the person is asked too, and whichever gives it first is enough.
  it.heard.length = 0;
  it.says('a', 'z');
  assert.deepEqual([it.after(0), it.after(2.9), it.after(0.2), it.after(5)], [['nodes for z'], [], ['a'], []]);
  it.nodesGive('z');
  assert.deepEqual([it.after(0), it.heard], [['nodes not for z', 'not a'], ['a']]);
  it.says('a', 'w');
  it.after(0);
  assert.deepEqual(it.after(3), ['a']);
  it.comes('a', 'w');
  assert.deepEqual([it.after(0), it.heard], [['nodes not for w'], ['a', 'a']]);

  // Whoever puts on another is not waited for, unless somebody else wears the same and was asked for it.
  it.says('a', 'v');
  assert.deepEqual(it.after(0), ['nodes for v']);
  it.says('a', 'u');
  assert.deepEqual(it.after(0), ['nodes not for v', 'nodes for u']);
  it.tell('peerLeft', 'a');
  assert.deepEqual(it.after(0), ['nodes not for u']);
});

test('the others are to be told of an avatar when the network says so, and only of the one that is worn', (t) => {
  const it = alone(t, {}), told = [];
  it.files.on('ready', (text) => told.push(text));
  const text = it.files.set('avatar', Uint8Array.of(1, 2));
  assert.deepEqual([text, told], [`${'ff'.repeat(32)}:2`, []]);
  it.tell('avatarFileReady', 'ee'.repeat(32));
  it.tell('avatarFileReady', 'ff'.repeat(32));
  it.files.set('avatar');
  it.tell('avatarFileReady', 'ff'.repeat(32));
  assert.deepEqual(told, [text]);
});

test('a page of an earlier version is not troubled by a file, and nobody waits for one of theirs', { ...opts, skip: opts.skip || (OLD_TREE ? false : 'MV_OLD_TREE names no checkout of an earlier version') }, async (t) => {
  const from = (path) => import(pathToFileURL(join(OLD_TREE, 'packages/engine', path)));
  const old = { ...await from('World.ts'), ...await from('systems/Network.ts'), ...await from('systems/ClientAccount.ts'), wasm: join(OLD_TREE, 'packages/engine/wasm/mv_client_web_bg.wasm') };
  const node = await startNode(t, { args: ['--avatar-traffic', '0'] }), hub = new FakeHub(), one = await page(t, node, hub), two = await page(t, node, hub, 1, old), three = await page(t, node, hub, 2);
  const said = [], left = [];
  two.network.on('peerAbout', (peer, statement) => said.push(peer));
  for (const { network } of [one, two, three]) network.on('peerLeft', (peer) => left.push(peer));
  await until('all are joined', () => [one, two, three].every(({ entities }) => entities.people.size === 2));
  const bytes = file();
  one.wears(bytes);
  await until('the new page has it and the old one was told of it', () => same(three.files.of('avatar', one.network.key), bytes) && said.includes(one.network.key));
  // An old page that says it has a file, which none does, has it asked for once and says that it has none.
  two.network.setAbout(new TextEncoder().encode(JSON.stringify({ avatarFile: `${'cd'.repeat(32)}:18300` })));
  const missed = [];
  one.network.on('personFileMissed', (peer) => missed.push(peer));
  await until('it is missed', () => missed.length > 0);
  await sleep(500);
  assert.deepEqual([missed, left], [[two.network.key], []]);
});
