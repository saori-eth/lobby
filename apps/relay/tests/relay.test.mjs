// The relay takes the records of this world and nothing else, keeps the newest of each, and answers subscriptions with
// what it keeps and then with what comes in. On loopback, at a port of its own.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Relay } from '../src/relay.ts';
import { APP_KIND, deviceDraft, followDraft, newSecret, publicKey, sign } from '../../../packages/engine/extras/nostr/nostr.ts';

async function relay() {
  const relay = new Relay({ port: 0 });
  const port = await relay.ready;
  return { relay, url: `ws://127.0.0.1:${port}` };
}

/** A client of the relay that collects what it is sent. */
async function client(url) {
  const socket = new WebSocket(url);
  const heard = [];
  const waiting = [];
  socket.onmessage = ({ data }) => {
    heard.push(JSON.parse(data));
    for (const wait of waiting.splice(0)) wait();
  };
  await new Promise((resolve) => (socket.onopen = resolve));
  const until = async (found) => {
    const give = setTimeout(() => {
      throw new Error(`nothing came that was waited for: ${JSON.stringify(heard)}`);
    }, 5000);
    for (;;) {
      const message = heard.find(found);
      if (message) {
        clearTimeout(give);
        return message;
      }
      await new Promise((resolve) => waiting.push(resolve));
    }
  };
  return { socket, heard, until, send: (message) => socket.send(JSON.stringify(message)) };
}

const IDENTITY = 'ab'.repeat(32);
const NOW = Math.floor(Date.now() / 1000) - 60;

test('a record of this world is kept, the newest at its address, and anything else is refused', async () => {
  const { relay: server, url } = await relay();
  const alice = newSecret();
  const one = await client(url);
  const first = sign(alice, deviceDraft(IDENTITY, 'Alice', NOW));
  one.send(['EVENT', first]);
  assert.equal((await one.until((m) => m[0] === 'OK' && m[1] === first.id))[2], true);
  const renamed = sign(alice, deviceDraft(IDENTITY, 'Alicia', NOW + 1));
  one.send(['EVENT', renamed]);
  await one.until((m) => m[0] === 'OK' && m[1] === renamed.id);
  one.send(['EVENT', first]);
  assert.match((await one.until((m) => m[0] === 'OK' && m[1] === first.id && m !== one.heard[0]))[3], /duplicate/);
  assert.equal(server.count, 1);

  const note = sign(alice, { kind: 1, created_at: NOW, tags: [], content: 'hello' });
  const elsewhere = sign(alice, { kind: APP_KIND, created_at: NOW, tags: [['d', 'other.app']], content: '' });
  const forged = { ...renamed, content: '{"name":"Mallory"}' };
  for (const event of [note, elsewhere, forged]) {
    one.send(['EVENT', event]);
    const answer = await one.until((m) => m[0] === 'OK' && m[1] === event.id && m[2] === false);
    assert.match(answer[3], /blocked|invalid/);
  }
  const draft = deviceDraft(IDENTITY, 'Old', NOW);
  const ended = sign(alice, { ...draft, tags: [...draft.tags, ['expiration', String(NOW)]] });
  one.send(['EVENT', ended]);
  assert.match((await one.until((m) => m[0] === 'OK' && m[1] === ended.id))[3], /expired/);
  assert.equal(server.count, 1);
  one.socket.close();
  await server.close();
});

test('a subscription is answered with what is kept, then with what comes in', async () => {
  const { relay: server, url } = await relay();
  const [alice, bob] = [newSecret(), newSecret()];
  const [writer, reader] = [await client(url), await client(url)];
  const follow = sign(alice, followDraft(publicKey(bob), true, NOW));
  writer.send(['EVENT', follow]);
  await writer.until((m) => m[0] === 'OK');
  reader.send(['REQ', 'followers', { kinds: [APP_KIND], '#p': [publicKey(bob)], '#t': ['ws.lobby.follow'] }]);
  await reader.until((m) => m[0] === 'EOSE');
  assert.deepEqual(reader.heard.filter((m) => m[0] === 'EVENT').map((m) => m[2].id), [follow.id]);
  const unfollow = sign(alice, followDraft(publicKey(bob), false, NOW + 1));
  writer.send(['EVENT', unfollow]);
  assert.equal((await reader.until((m) => m[0] === 'EVENT' && m[2].id === unfollow.id))[1], 'followers');
  // Somebody else's device is no match.
  writer.send(['EVENT', sign(alice, deviceDraft(IDENTITY, 'Alice', NOW))]);
  await writer.until((m) => m[0] === 'OK' && m[1] !== follow.id && m[1] !== unfollow.id);
  assert.equal(reader.heard.filter((m) => m[0] === 'EVENT').length, 2);
  for (const one of [writer, reader]) one.socket.close();
  await server.close();
});
