// The command that tries a ride (../ride.mjs), on rides that go, that ask for too much and that are wrong. Run it with node --test tools/mount/tests/ride.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import '../node.mjs';

const { mountGuide, rideExample } = await import('../../../packages/engine/extras/avatar/MountGuide.ts');
const { motorbike } = await import('../../../packages/engine/extras/avatar/MountRides.ts');
const folder = mkdtempSync(join(tmpdir(), 'ride-tool-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const put = (name, text) => { writeFileSync(join(folder, name), text); return join(folder, name); };
const tried = (code, ...rest) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [new URL('../ride.mjs', import.meta.url).pathname, put('ride.js', code), ...rest], { encoding: 'utf8' });
  return { status, out: stdout, err: stderr, row: (held) => stdout.split('\n').map((line) => line.trim().split(/ {2,}/)).find(([name]) => name === held) };
};
const look = (roll) => put(`leans${roll}.json`, JSON.stringify({ parts: [{ name: 'hull', color: '#335577', box: [0, 500, 0, 400, 360, 1000] }], moves: [['body', 'roll', 'turn', roll]] }));

test('what the guide shows runs, and the table has how it goes, turns, climbs and leans', () => {
  assert.ok(mountGuide.includes(rideExample) && mountGuide.includes('node tools/mount/ride.mjs ride.js'));
  const shown = tried(rideExample, look(20));
  assert.equal(shown.status, 0, shown.err);
  assert.match(shown.out, /OK: it runs\.\n$/);
  assert.ok(!/LOOK|CUT OFF|IDLE/.test(shown.out), shown.out);
  assert.equal(shown.row('W')[2], '0.0 to 14.0');
  assert.equal(shown.row('W Shift')[2], '14.0 to 21.0');
  const [, , , , turns, slides, , leans] = shown.row('W D');
  assert.ok(/^1\d\d right$/.test(turns) && /right$/.test(slides) && /^(1\d|20) right$/.test(leans), `${turns} ${slides} ${leans}`);
  assert.match(shown.row('Space')[3], /up to 0\.[89]$/);
  assert.match(shown.row('F: off').at(-1), /stands/);
  const bike = tried(motorbike);
  assert.ok(bike.status === 0 && /^0 to 4\d$/.test(bike.row('W Space')[6]), bike.out);
});

test('it says what the page cuts off, what does nothing, and what a rider would miss', () => {
  const { status, out } = tried(`let up = false;
    function ride(me, keys, dt) {
      if (me.grounded) up = false;
      if (keys.up) up = true;
      me.fly = up;
      steer(Math.abs(keys.x) * 2);
      drive({ speed: 40, push: 20 });
      if (up) me.velocity.y = keys.down ? -9 : 30;
      me.pitch = up ? 1.5 : 0;
      me.roll = 0.3;
      me.position.y = 2;
    }`, look(-20));
  assert.equal(status, 0);
  for (const said of [/CUT OFF with W held, .*: it wants to go 2\d\.\d m\/s, and nothing goes faster along the ground than 21\.6\./, /CUT OFF .* to rise at 30\.0 m\/s/, /CUT OFF .*me\.pitch is 1\.50.*1\.3 \(74 degrees\)/,
    /IDLE: me\.roll is nothing/, /IDLE: me\.position is there to be read/, /LOOK: they look 90 degrees to the left/, /LOOK: it leans out of its turn/]) assert.match(out, said);
  // Down on the street it still flies.
  assert.match(tried('function ride(me, keys) { me.fly = true; me.velocity.y = (keys.up - keys.down) * 6; }', '--keys', 'Space:1 C:2').out, /LOOK: with C held it has come down, and still flies/);
});

test('what is wrong is told with its line, and what never ends is given up', () => {
  for (const [code, said] of [
    ['function ride(me, keys, dt) {\n  steer(2;\n}', /^WRONG: ride\.js, line 2: SyntaxError: .*\n    steer\(2;/],
    ['let a = 0;\nfunction ride(me, keys, dt) {\n  if (keys.down) nothing.at = 4;\n}', /^WRONG: ride\.js, line 3: ReferenceError: nothing is not defined\n    if \(keys\.down\)[^]*with W C held/],
    ['function ride(me, keys, dt) {\n  me.velocity.x = keys.X * 3;\n}', /^WRONG: ride\.js: velocity\.x is no longer a number\./],
    ['function ride(me) {\n  while (me.time > 0.2);\n}', /^WRONG: ride\.js: It took too long to answer\./],
    ['fetch("https://127.0.0.1/");\nfunction ride() {}', /^WRONG: ride\.js, line 1: ReferenceError/],
    ['function rode() {}', /^WRONG: ride\.js: Write a function ride\(me, keys, dt\)\./],
  ]) {
    const { status, err } = tried(code);
    assert.equal(status, 1, code);
    assert.match(err, said);
  }
  const { status, err } = tried(motorbike, '--keys', 'W:2 bad:1');
  assert.ok(status === 2 && /There is no key bad/.test(err), err);
});
