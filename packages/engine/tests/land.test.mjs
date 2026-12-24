// The mountains on the horizon (../extras/world/land). Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { bakeLand } = await import('../extras/world/land.ts');
const { HORIZON } = await import('../extras/world/sky.ts');

const PER = 300, TOP = 0.2, land = bakeLand(PER, TOP, HORIZON);
const at = (x, y) => land.pixels.subarray((x * land.height + y) * 4, (x * land.height + y) * 4 + 4);
/** How many rows of a column the land covers. */
const covered = (x) => { let y = 0; while (y < land.height && at(x, y)[3] > 127) y++; return y; };

test('the land is the same on every page and goes on where it began', () => {
  assert.deepEqual(bakeLand(PER, TOP, HORIZON).pixels, land.pixels);
  assert.equal(land.width, Math.round(2 * Math.PI * PER));
  assert.ok(Math.abs(covered(0) - covered(land.width - 1)) <= 3);
});

test('mountains stand on the horizon all around, some high and some low, and none is cut off at the top', () => {
  const rows = Array.from({ length: land.width }, (_, x) => covered(x)), highest = Math.max(...rows);
  assert.ok(highest > 0.1 * PER && highest < land.height - 1, `${highest} of ${land.height}`);
  assert.ok(Math.min(...rows) < 0.03 * PER, 'there is no way out between them');
  assert.ok(rows.filter((row) => row > 0.04 * PER).length > land.width / 2);
  // Nothing hangs in the air: above the first gap there is only sky.
  for (let x = 0; x < land.width; x++) for (let y = rows[x] + 1; y < land.height; y++) assert.ok(at(x, y)[3] < 128, `${x}, ${y}`);
});

test('they are dark, and their feet are the haze that the street ends in', () => {
  let brightest = 0, sum = 0, count = 0;
  for (let x = 0; x < land.width; x++) for (let y = 0; y < covered(x); y++) {
    const [r, g, b] = at(x, y);
    brightest = Math.max(brightest, r, g, b);
    sum += (r + g + b) / 3;
    count++;
  }
  assert.ok(brightest < 150, `${brightest}`);
  assert.ok(sum / count < 50, `${sum / count}`);
  for (let x = 0; x < land.width; x += 7) at(x, 0).subarray(0, 3).forEach((n, c) => assert.ok(Math.abs(n - HORIZON[c] * 255) < 8, `${at(x, 0)}`));
});
