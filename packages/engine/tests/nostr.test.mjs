// The records of an account (../extras/nostr/nostr.ts): what is signed, what is believed and how names are written.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cleanName, deviceDraft, expired, followDraft, label, movedDraft, newer, newSecret, publicKey, readDevice, readFollow,
  readMoved, readStatement, sign, verified,
} from '../extras/nostr/nostr.ts';

const IDENTITY = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const NOW = Math.floor(Date.now() / 1000);
const bytes = (event) => new TextEncoder().encode(JSON.stringify(event));

test('an event is believed only as it was signed', () => {
  const secret = newSecret();
  const event = sign(secret, deviceDraft(IDENTITY, 'Pat', NOW));
  assert.equal(event.pubkey, publicKey(secret));
  assert.ok(verified(event));
  for (const changed of [{ content: '{"name":"Mallory"}' }, { created_at: NOW + 1 }, { tags: [] }, { pubkey: publicKey(newSecret()) }]) {
    assert.equal(verified({ ...event, ...changed }), false, JSON.stringify(changed));
  }
  assert.equal(verified({ ...event, sig: '00'.repeat(64) }), false);
  for (const nothing of [null, 'text', 3, {}, { ...event, tags: [[1]] }]) assert.equal(verified(nothing), false);
});

test('somebody met is believed to be who their record says only if it names the identity they proved', () => {
  const secret = newSecret();
  const event = sign(secret, deviceDraft(IDENTITY, '  Pat‮  the\u0000 #1 ★ ', NOW));
  assert.deepEqual(readStatement(bytes(event), IDENTITY), { event, name: 'Pat the 1' });
  assert.equal(readStatement(bytes(event), OTHER), undefined, "somebody who passes on another's record");
  const long = sign(secret, deviceDraft(IDENTITY, 'Pat', NOW - 400 * 24 * 3600));
  assert.equal(readStatement(bytes(long), IDENTITY)?.name, 'Pat', 'a name does not run out');
  // Releases up to 1.63 gave a record an end.
  const draft = deviceDraft(IDENTITY, 'Pat', NOW - 31 * 24 * 3600);
  const ended = sign(secret, { ...draft, tags: [...draft.tags, ['expiration', String(NOW - 24 * 3600)]] });
  assert.ok(expired(ended));
  assert.equal(readStatement(bytes(ended), IDENTITY), undefined);
  assert.equal(readStatement(bytes(sign(secret, followDraft(publicKey(newSecret()), true, NOW))), IDENTITY), undefined);
  for (const junk of [new Uint8Array(), new Uint8Array([0xff, 0xfe]), new TextEncoder().encode('{}'), new Uint8Array(20_000)]) {
    assert.equal(readStatement(junk, IDENTITY), undefined);
  }
});

test('a follow says whom and whether, and of two the newer counts', () => {
  const [alice, bob] = [newSecret(), publicKey(newSecret())];
  const on = sign(alice, followDraft(bob, true, NOW));
  const off = sign(alice, followDraft(bob, false, NOW + 1));
  assert.deepEqual([readFollow(on), readFollow(off)], [{ pubkey: bob, on: true }, { pubkey: bob, on: false }]);
  assert.ok(newer(off, on) && !newer(on, off));
  assert.equal(readDevice(on), undefined);
  assert.deepEqual(readDevice(sign(alice, deviceDraft(IDENTITY, 'A', NOW))), { identity: IDENTITY, name: 'A' });
});

test('a name is short, of letters people read, and always comes with the start of the key', () => {
  assert.equal(cleanName('x'.repeat(40)).length, 24);
  assert.equal(cleanName('ＰＡＴ'), 'PAT');
  assert.equal(cleanName('a​b⁦c'), 'abc');
  assert.equal(cleanName('🦫 capy'), '🦫 capy');
  assert.equal(cleanName(7), '');
  const key = 'ab12'.padEnd(64, '0');
  assert.equal(label(key, 'Pat'), 'Pat #ab12');
  assert.equal(label(key, ''), 'Someone #ab12');
});

test('an old key says under which key its account goes on, and no key says it of itself', () => {
  const [old, to] = [newSecret(), publicKey(newSecret())];
  assert.equal(readMoved(sign(old, movedDraft(to, NOW))), to);
  assert.equal(readMoved(sign(old, movedDraft(publicKey(old), NOW))), undefined);
  assert.equal(readMoved(sign(old, followDraft(to, true, NOW))), undefined);
  assert.equal(readFollow(sign(old, movedDraft(to, NOW))), undefined);
});
