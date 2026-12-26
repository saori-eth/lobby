// The account of a page (../systems/ClientAccount) and its seed phrase (../extras/nostr/phrase): one phrase is the whole
// person, on every device it is given to. Browsers are played by a storage each, and the relay is the repository's own,
// on loopback at a port of its own.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import './resolve-ts.mjs';

const { Relay } = await import('../../../apps/relay/src/relay.ts');
const { ClientAccount } = await import('../systems/ClientAccount.ts');
const { ClientFollows } = await import('../systems/ClientFollows.ts');
const { browserSeed } = await import('../extras/nostr/AccountStore.ts');
const { nostrKey, phraseOf, readPhrase } = await import('../extras/nostr/phrase.ts');
const { deviceDraft, followDraft, movedDraft, newSecret, publicKey, sign, toHex } = await import('../extras/nostr/nostr.ts');

const relay = new Relay({ port: 0 });
const url = `ws://127.0.0.1:${await relay.ready}`;
const pages = [];
after(async () => {
  for (const { account } of pages) account.destroy();
  await relay.close();
});

/** The storage of the browser whose turn it is. */
let turn;
globalThis.localStorage = {
  getItem: (key) => turn.get(key) ?? null,
  setItem: (key, value) => void turn.set(key, String(value)),
  removeItem: (key) => void turn.delete(key),
};
/** What release 1.63 kept of an account in the browser whose turn it is: one row of one table. */
const OLD = 'old account';
globalThis.indexedDB = {
  databases: async () => (turn.has(OLD) ? [{ name: 'lobby-account' }] : []),
  open: () => answer({ close() {}, transaction: () => ({ objectStore: () => ({ get: () => answer(turn.get(OLD)) }) }) }),
  deleteDatabase: () => (turn.delete(OLD), answer()),
};
function answer(result) {
  const request = { result };
  queueMicrotask(() => request.onsuccess?.());
  return request;
}
let loads = 0;
globalThis.location = { reload: () => void loads++ };

/** Opens a page in a browser with this storage. Its identity comes from its seed, as the network's module would make it. */
async function open(storage = new Map(), relays = [url], seed = browserSeed) {
  turn = storage;
  const network = { identity: undefined, shown: undefined, on() {}, setAbout(bytes) { this.shown = new TextDecoder().decode(bytes); return true; }, setFollowing() {} };
  const world = { network, entities: { people: new Map() } };
  const account = (world.account = new ClientAccount(world));
  const follows = (world.follows = new ClientFollows(world));
  network.identity = toHex(browserSeed()).split('').reverse().join('');
  account.init({ relays, seed });
  account.start();
  follows.start();
  const page = { storage, account, follows, network };
  pages.push(page);
  await wait(150);
  return page;
}

async function until(holds, what) {
  for (const end = Date.now() + 5000; !holds(); await wait(20)) if (Date.now() > end) assert.fail(`it never came that ${what}`);
}

test('a phrase is the seed in words, and its Nostr key is the one NIP-06 says', async () => {
  const seed = new Uint8Array(32).map((_, at) => at * 7);
  assert.deepEqual(readPhrase(phraseOf(seed)), seed);
  assert.equal(phraseOf(seed).split(' ').length, 24);
  // The two examples of NIP-06.
  assert.equal(toHex(await nostrKey('leader monkey parrot ring guide accident before fence cannon height naive bean')),
    '7f7ff03d123792d6ac594bfa67bf6d0c0ab55b6b1fdb6249303fe861f1ccba9a');
  assert.equal(toHex(await nostrKey('what bleak badge arrange retreat wolf trade produce cricket blur garlic valid proud rude strong choose busy staff weather area salt hollow arm fade')),
    'c15d739894c81a2fcfd3a2df85a0d2c0dbc47a280d092799f144d73d7ae78add');
});

test('a phrase is read however it is pasted, and a wrong one says what is wrong', () => {
  const seed = new Uint8Array(32).fill(9);
  const words = phraseOf(seed).split(' ');
  assert.deepEqual(readPhrase(`\n ${words.map((word, at) => `${at + 1}. ${word.toUpperCase()}`).join('\n')} `), seed);
  assert.throws(() => readPhrase(words.slice(1).join(' ')), /24 words. These are 23/);
  assert.throws(() => readPhrase(''), /These are 0/);
  assert.throws(() => readPhrase([...words.slice(1), 'capybara'].join(' ')), /“capybara” is not a word/);
  assert.throws(() => readPhrase([...words.slice(0, 23), 'abandon'].join(' ')), /do not belong together/);
});

test('the phrase of one device makes another the same person, with their name and follows', async () => {
  const friend = publicKey(newSecret());
  const pc = await open();
  assert.equal(pc.account.me, undefined, 'a browser begins as a guest');
  const guest = await pc.account.phrase();
  await pc.account.create('Pat');
  assert.equal(await pc.account.phrase(), guest, 'an account is the guest with a name, not another key');
  assert.ok(pc.follows.follow(friend));
  await until(() => relay.count >= 2, 'the relay has both records');
  // A second later, so that a record the phone signed would be the newer one.
  await wait(1100);

  const phone = await open();
  assert.notEqual(phone.network.identity, pc.network.identity);
  loads = 0;
  await assert.rejects(phone.account.signIn('no phrase'), /not a word/);
  assert.equal(loads, 0);
  await phone.account.signIn(guest);
  assert.equal(loads, 1, 'the page loads again as the other person');
  assert.deepEqual([...phone.storage.keys()].sort(), ['lobby.account', 'mv.root-seed'], 'the phone knows nothing but the phrase');

  const again = await open(phone.storage);
  assert.equal(again.network.identity, pc.network.identity, 'one identity, so the block is theirs here too');
  assert.equal(again.account.me.pubkey, pc.account.me.pubkey);
  await until(() => again.account.me.name === 'Pat', 'the phone has the name');
  await until(() => again.follows.isFollowing(friend), 'the phone has the follow');
  assert.match(again.network.shown, /Pat/, 'those the phone meets are shown the name');
  assert.equal(pc.account.me.name, 'Pat');

  // A new name goes the other way, and what was heard of others stays through it.
  const fan = newSecret();
  const writer = new WebSocket(url);
  await new Promise((resolve) => (writer.onopen = resolve));
  writer.send(JSON.stringify(['EVENT', sign(fan, followDraft(pc.account.me.pubkey, true))]));
  await until(() => pc.follows.people().some((one) => one.follower), 'the PC hears of a follower');
  again.account.rename('Patricia');
  await until(() => pc.account.me.name === 'Patricia', 'the PC has the new name');
  assert.ok(pc.follows.people().some((one) => one.pubkey === publicKey(fan) && one.follower), 'a new name keeps the followers');
  assert.ok(pc.follows.isFollowing(friend));
  writer.close();
});

test('signing out leaves another guest, and the phrase brings the person back', async () => {
  const page = await open();
  await page.account.create('Sam');
  const phrase = await page.account.phrase();
  const { pubkey } = page.account.me;
  await page.account.signOut();
  const guest = await open(page.storage);
  assert.equal(guest.account.me, undefined);
  assert.notEqual(await guest.account.phrase(), phrase, 'nothing of the person is left to copy');
  await guest.account.signIn(phrase);
  const back = await open(page.storage, []);
  assert.deepEqual(back.account.me, { pubkey, name: 'Sam' });
});

test('whoever follows a key of an older release follows the account it moved to', async () => {
  const old = newSecret();
  const page = await open();
  await page.account.create('Kim');
  page.follows.follow(publicKey(old));
  await until(() => page.follows.isFollowing(publicKey(old)), 'the old key is followed');
  const to = publicKey(newSecret());
  const writer = new WebSocket(url);
  await new Promise((resolve) => (writer.onopen = resolve));
  // Somebody else's word that it moved is nothing to go by.
  writer.send(JSON.stringify(['EVENT', sign(newSecret(), movedDraft(publicKey(newSecret())))]));
  writer.send(JSON.stringify(['EVENT', sign(old, movedDraft(to))]));
  await until(() => page.follows.isFollowing(to), 'the new key is followed');
  assert.equal(page.follows.isFollowing(publicKey(old)), false);
  assert.equal(page.follows.people().filter((one) => one.following).length, 1);
  writer.close();
});

test('an account of an older release is taken over by the next page if the first one could not', async () => {
  const secret = newSecret(), key = publicKey(secret), friend = publicKey(newSecret());
  const seal = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']), iv = crypto.getRandomValues(new Uint8Array(12));
  /** A browser with an account of 1.63. */
  const older = async () => new Map([
    [OLD, { way: 'key', seal, iv, sealed: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, seal, secret) }],
    [`lobby.records.${key}`, JSON.stringify([sign(secret, deviceDraft('ab'.repeat(32), 'Olga')), sign(secret, followDraft(friend, true))])],
  ]);
  const breaks = () => { throw new Error('the page broke'); };
  const fan = await open();
  await fan.account.create('Fan');
  fan.follows.follow(key);

  const storage = await older();
  const broken = await open(storage, [url], breaks);
  assert.equal(broken.account.me, undefined);
  assert.equal(storage.has('lobby.account'), false, 'the browser has no account before all of it is there');
  const page = await open(storage);
  assert.equal(page.account.me.name, 'Olga');
  assert.ok(page.follows.isFollowing(friend));
  assert.ok(storage.has('lobby.account'));
  await until(() => fan.follows.isFollowing(page.account.me.pubkey), 'the follower goes along');
  const again = await open(storage);
  assert.deepEqual(again.account.me, page.account.me);

  // Somebody whom the broken page took for a guest makes an account there: it has the follows too, under the name they chose.
  let whole = false;
  const guest = await open(await older(), [], () => (whole ? browserSeed() : breaks()));
  await assert.rejects(guest.account.create('Olive'), /the page broke/);
  assert.equal(guest.storage.has('lobby.account'), false);
  whole = true;
  await Promise.all([guest.account.create('Olive'), guest.account.create('Oliver')]);
  assert.equal(guest.account.me.name, 'Olive', 'one of two presses makes the account');
  assert.ok(guest.follows.isFollowing(friend));
});
