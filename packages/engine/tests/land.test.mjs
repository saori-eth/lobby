// The country around the city and how it is painted from afar (../extras/world/land). Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { BROAD, BROAD_CELL, CELL, CELLS, CITY, half, LOOK, Painter, raiseCountry, RUGGED, SPAN, spread } = await import('../extras/world/land.ts');
const { bakeStretch, HORIZON, HORIZON_TOP } = await import('../extras/world/sky.ts');

const country = raiseCountry(), painter = new Painter(country);
const EYE = 1.44, PER = 300, TOP = 0.35, land = painter.paint([0, EYE, 0], PER, TOP);
const at = (x, y) => land.pixels.subarray((x * land.height + y) * 4, (x * land.height + y) * 4 + 4);
/** How many rows of a column the land covers. */
const covered = (x) => { let y = 0; while (y < land.height && at(x, y)[3] > 127) y++; return y; };
const bare = (x, z) => spread(country.high, CELLS, CELL, x, z);

test('every page raises the same country', () => {
  const again = raiseCountry();
  for (const part of ['high', 'broad', 'ranges', 'shown']) assert.deepEqual(again[part], country[part], part);
});

test('the city is level, hills begin at its edge, and grow into mountains on all sides', () => {
  const most = [0, 0, 0], places = [0, 0, 0], around = Array(8).fill(0);
  let high = 0, near = 0, slopes = 0;
  for (let x = -SPAN / 2; x < SPAN / 2; x += 61) for (let z = -SPAN / 2; z < SPAN / 2; z += 67) {
    const far = Math.max(Math.abs(x), Math.abs(z)), n = far < CITY ? 0 : far < 700 ? 1 : 2, is = bare(x, z);
    most[n] = Math.max(most[n], Math.abs(is));
    places[n]++;
    if (is > 150) high++;
    if (n === 1) slopes += Math.hypot(bare(x + 4, z) - bare(x - 4, z), bare(x, z + 4) - bare(x, z - 4)) / 8, near++;
    const way = Math.floor((Math.atan2(z, x) / Math.PI + 1) * 4) % 8;
    if (Math.hypot(x, z) < 3000) around[way] = Math.max(around[way], is);
  }
  assert.ok(most[0] < 1e-3, `${most[0]}`);
  assert.ok(most[1] > 35 && most[1] < 110, `${most[1]}`);
  assert.ok(slopes / near > 0.1 && slopes / near < 0.2, `${slopes / near}`);
  assert.ok(Math.min(...around) > 200, `${around}`);
  assert.ok(most[2] > 600 && most[2] < 1200, `${most[2]}`);
  // There is room to live between them.
  assert.ok(high > places[2] * 0.2 && high < places[2] * 0.6, `${high} of ${places[2]}`);
});

test('it goes on over its edges, and is broadly what it is', () => {
  let step = 0, steps = 0;
  for (let k = 0; k < CELLS; k++) {
    step = Math.max(step, Math.abs(country.high[k * CELLS] - country.high[k * CELLS + CELLS - 1]));
    for (let i = 1; i < CELLS; i++) steps = Math.max(steps, Math.abs(country.high[k * CELLS + i] - country.high[k * CELLS + i - 1]));
  }
  assert.ok(step <= steps, `${step} over the edge, ${steps} within`);
  assert.equal(bare(1000 + SPAN, -3000), bare(1000, -3000));
  let sum = 0, broad = 0;
  for (const high of country.high) sum += high / country.high.length;
  for (const high of country.broad) broad += high / country.broad.length;
  assert.ok(Math.abs(sum - broad) < 0.1, `${sum} and ${broad}`);
  assert.equal(country.broad.length, BROAD * BROAD);
  assert.equal(BROAD * BROAD_CELL, SPAN);
});

test('what near rock is made of is rock all over', () => {
  let steep = 0, count = 0;
  for (let x = RUGGED[0]; x < RUGGED[0] + RUGGED[2]; x += 40) for (let z = RUGGED[1]; z < RUGGED[1] + RUGGED[2]; z += 40) {
    count++;
    if (Math.hypot(bare(x + 8, z) - bare(x - 8, z), bare(x, z + 8) - bare(x, z - 8)) / 16 > LOOK.steep[0]) steep++;
  }
  assert.ok(steep > count * 0.85, `${steep} of ${count}`);
});

test('half floats are those that a graphics card reads', () => {
  const read = (h) => { const power = h >> 10 & 31, part = h & 1023; return (h & 0x8000 ? -1 : 1) * (power ? (1 + part / 1024) * 2 ** (power - 15) : part * 2 ** -24); };
  for (const n of [0, 1, -1, 0.5, 901.25, -12.03, 0.1, 1e-3, -3e-5, 6e-8, 65504]) assert.ok(Math.abs(read(half(n)) - n) <= Math.max(Math.abs(n) / 2048, 2 ** -25), `${n}: ${read(half(n))}`);
});

test('what the loading screen has of the horizon is a stretch of all of it, and of the hills that are near', () => {
  const eye = [120, 3, -40], some = bakeStretch(painter, eye, 1, 0.1), per = some.height / some.wide, first = Math.round(some.begins * per);
  const all = painter.paint(eye, per, HORIZON_TOP, 1, 0, undefined, 20);
  assert.ok(some.begins <= 0.95 && some.begins + some.wide >= 1.05 && some.wide < 0.11, `${some.begins} and ${some.wide} more`);
  assert.equal(some.width, all.height);
  let land = 0;
  for (let at = 0; at < some.data.length; at += 4) {
    const from = first * all.height * 4 + at, hides = all.pixels[from + 3];
    assert.equal(some.data[at + 3], hides);
    // Its colours are as much less as it hides less.
    assert.ok(Math.abs(some.data[at + 2] - all.pixels[from + 2] * hides / 255) <= 1);
    if (hides) land++;
  }
  assert.ok(land > 300, `${land}`);
  // From the edge of the city a hill is seen that is nearer than what the mirror has of the land.
  const hides = (nearest) => painter.paint([0, EYE, 6 - CITY], 100, TOP, 1, 0, undefined, nearest).pixels.reduce((sum, n, at) => sum + (at % 4 === 3 ? n : 0), 0);
  assert.ok(hides(20) > hides(300) * 1.01, `${hides(20)} and ${hides(300)}`);
});

test('the painted land is what the ground is: as high as it stands before the sky', () => {
  for (let column = 5; column < land.width; column += 53) {
    const turn = (column + 0.5) / PER;
    let most = 0;
    for (let far = 300; far < 8600; far += 4) most = Math.max(most, (bare(Math.cos(turn) * far, Math.sin(turn) * far) - EYE) / far);
    assert.ok(Math.abs(covered(column) - most * PER) < 1.6, `column ${column}: ${covered(column)}, and not ${most * PER}`);
  }
});

test('from a mountain one looks down on it', () => {
  const top = country.high.reduce((best, high, at) => (high > country.high[best] ? at : best), 0), [x, z] = [top % CELLS, Math.floor(top / CELLS)].map((n) => (n + 0.5 - CELLS / 2) * CELL);
  const from = painter.paint([x, country.high[top] + EYE, z], PER, TOP);
  const rows = (picture) => { let sum = 0; for (let i = 3; i < picture.pixels.length; i += 4) sum += picture.pixels[i] / 255; return sum / picture.width; };
  assert.ok(rows(from) < rows(land) / 4 && rows(land) > 5, `${rows(from)} and ${rows(land)}`);
});

test('mountains stand on the horizon all around, some high and some low, and none is cut off at the top', () => {
  assert.equal(land.width, Math.round(2 * Math.PI * PER));
  assert.ok(Math.abs(covered(0) - covered(land.width - 1)) <= 3);
  const rows = Array.from({ length: land.width }, (_, x) => covered(x)), highest = Math.max(...rows);
  assert.ok(highest > 0.1 * PER && highest < land.height - 1, `${highest} of ${land.height}`);
  assert.ok(Math.min(...rows) < highest * 0.25, `there is no way out between them: ${Math.min(...rows)} of ${highest}`);
  // Nothing hangs in the air: above the first gap there is only sky.
  for (let x = 0; x < land.width; x++) for (let y = rows[x] + 1; y < land.height; y++) assert.ok(at(x, y)[3] < 128, `${x}, ${y}`);
});

test('they are dark, and so is the land at their feet: no mist lies there', () => {
  let brightest = 0, sum = 0, count = 0;
  for (let x = 0; x < land.width; x++) for (let y = 0; y < covered(x); y++) {
    const [r, g, b] = at(x, y);
    brightest = Math.max(brightest, r, g, b);
    sum += (r + g + b) / 3;
    count++;
  }
  assert.ok(brightest < 150, `${brightest}`);
  assert.ok(sum / count < 50, `${sum / count}`);
  const feet = [0, 1, 2].map((c) => { let all = 0; for (let x = 0; x < land.width; x++) all += at(x, 0)[c] / land.width; return all; });
  assert.ok(feet.every((n, c) => n < HORIZON[c] * 255 * 0.75), `${feet}`);
});
