// The shared state of a program at its host: how large it may be and how fast it may change.
//
// Two things hold it. The runtime inside (../inside/app.js) sends no state over MAX_STATE_BYTES and
// no patch sooner than the pace of ../wire.ts allows (SHARE_GAP_MS, SHARE_BYTES_A_SECOND), so an
// honest program loses nothing: the latest state goes when its turn comes. The gate (../checks.ts)
// counts the same on every line that comes up, whoever wrote it, which rows.test.mjs shows with the
// rows of the gate's own test.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { run, stopAll, wait, written } from './testing.mjs';

after(stopAll);

/** The numbers of ../wire.ts that are tested here. */
const MAX_STATE_BYTES = 12288;
const SHARE_GAP_MS = 125;
const SHARE_BYTES_A_SECOND = 6144;

const bytes = (text) => new TextEncoder().encode(text).length;
const dropped = (one) => one.logs().filter((line) => /^limit: /.test(line));

test('a state over 12288 bytes is not sent, the log says so once, and the state is sent again when it fits', async () => {
  const one = run(written(`import { app } from 'mv';
    export function init() { app.state.small = 1; app.state.big = 'x'.repeat(${MAX_STATE_BYTES}); }
    let n = 0;
    export function frame() { n += 1; if (n === 6) app.state.big = 'x'.repeat(${MAX_STATE_BYTES} - 20); if (n === 12) app.state.big += '\\u00e9'; }`));
  await one.built();
  assert.equal(one.of('share').length, 0, 'a state that is too large was sent');
  assert.deepEqual(one.logs().filter((line) => line.startsWith('app.state is')), [`app.state is ${MAX_STATE_BYTES + 20} bytes as JSON, over the ${MAX_STATE_BYTES} it may have. Nothing of it is sent, and the visitors keep the last state.`]);
  const stop = one.ticking();
  await one.until((all) => all.some((event) => event[0] === 'share'), 5000, 'the state that fits');
  // The state is looked at again when the pace lets the next patch go: two seconds after one of this size.
  await one.until((all) => all.filter((event) => event[0] === 'log' && event[2].startsWith('app.state is')).length === 2, 6000, 'the second line');
  stop();
  // Exactly the cap fits; one character of two bytes more does not, and is said once more.
  const shares = one.of('share').map((event) => event[1]);
  assert.equal(shares.length, 1);
  assert.equal(bytes(shares[0].set), MAX_STATE_BYTES, 'the whole state as one patch, to the byte');
  assert.deepEqual(Object.keys(JSON.parse(shares[0].set)), ['small', 'big']);
  assert.equal(one.logs().filter((line) => line.startsWith('app.state is')).length, 2);
  assert.match(one.logs().filter((line) => line.startsWith('app.state is'))[1], new RegExp(`^app.state is ${MAX_STATE_BYTES + 2} bytes as JSON`));
  assert.deepEqual(dropped(one), [], 'the gate had to drop something');
  assert.equal(one.of('ended').length, 0);
  one.host.stop();
});

test('what cannot be a state is said and not sent: a key that is too long, a value JSON cannot write', async () => {
  const one = run(written(`import { app } from 'mv';
    export function init() { app.state.fine = 1; }
    let n = 0;
    export function frame() { n += 1; if (n === 3) app.state['k'.repeat(65)] = 1; if (n === 8) { delete app.state['k'.repeat(65)]; app.state.loop = {}; app.state.loop.loop = app.state.loop; } if (n === 13) { app.state.loop = 2; } }`));
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.filter((event) => event[0] === 'share').length === 2, 5000, 'the state once it can be written');
  stop();
  assert.deepEqual(one.of('share').map((event) => event[1]), [{ set: '{"fine":1}', del: [] }, { set: '{"loop":2}', del: [] }]);
  const said = one.logs().join('\n');
  assert.match(said, /app\.state has a key that is longer than 64 characters or is no whole text\. Nothing of it is sent/);
  assert.match(said, /app\.state cannot be written as JSON: .*circular/i);
  assert.deepEqual(dropped(one), []);
  one.host.stop();
});

test('a state that changes in every frame goes out at the wire\'s pace, and the last state always arrives', async () => {
  const one = run(written(`import { app } from 'mv';
    export function init() { app.state.n = 0; }
    export function frame(f) { if (f.time < 3) { app.state.n += 1; app.state.at = f.time; } else app.state.final = app.state.n; }`));
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.some((event) => event[0] === 'share' && event[1].set.includes('"final"')), 10_000, 'the last state');
  await wait(400);
  stop();
  const times = one.heard.map((event, at) => (event[0] === 'share' ? one.at[at] : null)).filter((at) => at !== null);
  const shares = one.of('share').map((event) => JSON.parse(event[1].set));
  const seconds = (times[times.length - 1] - times[0]) / 1000;
  console.log(`    a state changed in every one of 60 frames: ${shares.length} patches in ${seconds.toFixed(2)} s, ${(shares.length / seconds).toFixed(1)} a second`);
  // About sixty changes were made. At most eight patches go in a second, and the hand-over adds a batch's worth of slack.
  assert.ok(shares.length <= Math.ceil(seconds * (1000 / SHARE_GAP_MS)) + 2, `${shares.length} patches in ${seconds} s`);
  assert.ok(shares.length >= seconds * 4, `only ${shares.length} patches in ${seconds} s`);
  // Each patch carries the state of its moment: the counts rise, and the last one is the last count.
  const counts = shares.filter((share) => 'n' in share).map((share) => share.n);
  assert.deepEqual(counts, [...counts].sort((a, b) => a - b));
  assert.equal(shares[shares.length - 1].final, counts[counts.length - 1], 'the last state did not arrive');
  assert.ok(counts[counts.length - 1] >= 40, `the program counted to ${counts[counts.length - 1]}`);
  assert.deepEqual(dropped(one), [], 'the gate had to drop a patch of a runtime that keeps the pace');
  one.host.stop();
});

test('large patches go out by their bytes: 6144 a second however often the state changes', async () => {
  const one = run(written(`import { app } from 'mv';
    export function init() { app.state.big = ''; }
    let n = 0;
    export function frame() { n += 1; app.state.big = String(n).padStart(8, '0') + 'x'.repeat(9000); }`));
  await one.built();
  const stop = one.ticking();
  await wait(6500);
  stop();
  await wait(300);
  const large = one.heard.map((event, at) => (event[0] === 'share' && event[1].set.length > 9000 ? [one.at[at], bytes(event[1].set)] : null)).filter(Boolean);
  const seconds = (large[large.length - 1][0] - large[0][0]) / 1000;
  const sent = large.slice(1).reduce((sum, [, size]) => sum + size, 0);
  console.log(`    a state of 9 KiB changed in every frame: ${large.length} patches, ${Math.round(sent / seconds)} bytes a second after the first`);
  assert.ok(large.length >= 3 && large.length <= 6, `${large.length} large patches in 6.5 s`);
  assert.ok(sent / seconds <= SHARE_BYTES_A_SECOND * 1.15, `${sent / seconds} bytes a second`);
  // The numbers in them rise: a patch is the state of the moment it goes, never an old one queued.
  const stamps = one.of('share').filter((event) => event[1].set.length > 9000).map((event) => +JSON.parse(event[1].set).big.slice(0, 8));
  assert.deepEqual(stamps, [...stamps].sort((a, b) => a - b));
  assert.ok(stamps[stamps.length - 1] > 60);
  assert.deepEqual(dropped(one), []);
  assert.equal(one.of('ended').length, 0);
  one.host.stop();
});

test('keys that are deleted are told, 256 in a patch at the most', async () => {
  const one = run(written(`import { app } from 'mv';
    export function init() { for (let n = 0; n < 300; n += 1) app.state['k' + n] = n; app.state.kept = true; }
    let n = 0;
    export function frame() { n += 1; if (n === 3) for (const key of Object.keys(app.state)) if (key !== 'kept') delete app.state[key]; }`));
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.filter((event) => event[0] === 'share').length === 3, 5000, 'the two patches that delete');
  await wait(300);
  stop();
  const shares = one.of('share').map((event) => event[1]);
  assert.equal(Object.keys(JSON.parse(shares[0].set)).length, 301);
  assert.deepEqual(shares.slice(1).map((share) => [share.set, share.del.length]), [['{}', 256], ['{}', 44]]);
  assert.equal(new Set(shares.slice(1).flatMap((share) => share.del)).size, 300);
  assert.deepEqual(dropped(one), []);
  one.host.stop();
});
