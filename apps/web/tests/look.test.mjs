// Holds scripts/look.mjs to what it says of a folder, over small folders made for it. What the pictures show is for a
// person to see. The last test needs a browser and is skipped where there is none.
//
//   node --test apps/web/tests/look.test.mjs
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const LOOK = fileURLToPath(new URL('../scripts/look.mjs', import.meta.url));
const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function folder(block, main) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-look-test-'));
  made.push(dir);
  writeFileSync(join(dir, 'block.json'), JSON.stringify(block));
  writeFileSync(join(dir, 'main.js'), main);
  return dir;
}

const look = (dir, ...more) => new Promise((done) => execFile(process.execPath, [LOOK, dir, '--out', join(dir, 'out'), ...more], (error, out, err) => done({ status: error?.code ?? 0, out, err })));

test('a block.json is refused for a member it does not have and for an api that is no whole number from 1', async () => {
  for (const [block, said] of [[{ size: [4, 4, 4], colour: 1 }, /"colour" is not a member/], [{ size: [4, 4, 4], api: 0 }, /"api" must be a whole number/], [{ size: [4, 4, 4], sleeps: 1 }, /"sleeps" must be true or false/]]) {
    const { status, out } = await look(folder(block, 'export function init() {}'));
    assert.equal(status, 1);
    assert.match(out, said);
  }
});

test('an outside that throws is said and the rest is looked at all the same', async (t) => {
  const dir = folder({ size: [6, 4, 6], api: 1 }, "export function outside() { throw new Error('no roof'); }\nexport function init() {}");
  const { status, out, err } = await look(dir);
  if (err.startsWith('no pictures')) return t.skip('there is no browser');
  assert.equal(status, 1, err);
  assert.match(out, /^outside: FAILED, threw: no roof$/m);
  assert.match(out, /^inside: ok/m);
  for (const side of ['north', 'east', 'south', 'west']) for (const half of ['street', 'inside']) assert.ok(existsSync(join(dir, 'out', `${half}-${side}.png`)));
  assert.ok(existsSync(join(dir, 'out', 'sheet.png')));
});

test('--walk walks the eye ahead and back inside, so the program sees the feet move; without it they stand still', async (t) => {
  // The fastest the visitor was seen to walk, said when the eye has stood still for a moment after moving.
  // The eye is put at a view in one step, which a program sees as one frame of a great speed: that is no walk.
  const main = `let most = 0, still = 0;
export function init() {}
export function frame(f) {
  if (!f.me) return;
  const speed = Math.hypot(f.me.velocity[0], f.me.velocity[2]);
  if (speed < 10) most = Math.max(most, speed);
  still = speed > 0 ? 0 : still + 1;
  if (still === 1) console.log('fastest ' + most.toFixed(2));
}`;
  const dir = folder({ size: [10, 4, 10], api: 1 }, main);
  const walked = await look(dir, '--view', 'inside-south', '--walk', '1.4');
  if (walked.err.startsWith('no pictures')) return t.skip('there is no browser');
  assert.equal(walked.status, 0, walked.out + walked.err);
  assert.match(walked.out, /^view inside-south: .*\(walked [\d.]+ m ahead and back at 1\.4 m\/s\)/m);
  const fastest = Math.max(...[...walked.out.matchAll(/fastest ([\d.]+)/g)].map((m) => Number(m[1])));
  assert.ok(fastest > 1.2 && fastest < 1.6, `the program saw the visitor walk at ${fastest} m/s`);
  const stood = await look(dir, '--view', 'inside-south');
  assert.equal(stood.status, 0, stood.out + stood.err);
  assert.doesNotMatch(stood.out, /walked/);
  assert.ok(![...stood.out.matchAll(/fastest ([\d.]+)/g)].some((m) => Number(m[1]) > 0.01), 'the program saw a standing eye walk');
  const bad = await look(dir, '--walk', 'fast');
  assert.equal(bad.status, 1);
  assert.match(bad.err, /--walk: a pace in metres a second/);
});
