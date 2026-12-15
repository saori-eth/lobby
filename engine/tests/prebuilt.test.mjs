// How the shipped WASM comes to where the engine looks for it (../prebuilt.ts), tried on folders of the
// test's own. Run it with `node --test 'engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { readyWasm } from '../prebuilt.ts';

const FILES = ['mv_a.js', 'mv_a_bg.wasm', 'mv_b.js'];

/** A folder with a `prebuilt` in it whose files all say `text`, and where its `wasm` is to be. */
function folders(t, text) {
  const root = mkdtempSync(join(tmpdir(), 'mv-prebuilt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prebuilt = join(root, 'prebuilt');
  mkdirSync(prebuilt);
  const ship = (text) => {
    for (const file of FILES) writeFileSync(join(prebuilt, file), `${file} ${text}`);
    writeFileSync(join(prebuilt, 'sources'), text);
  };
  ship(text);
  return { root, prebuilt, wasm: join(root, 'wasm'), ship };
}

/** What the built files in this folder say, and that nothing half done lies about. */
function holds(wasm) {
  assert.deepEqual(readdirSync(wasm).filter((file) => file !== 'prebuilt-mark').sort(), FILES);
  const said = new Set(FILES.map((file) => readFileSync(join(wasm, file), 'utf8').replace(`${file} `, '')));
  assert.equal(said.size, 1, [...said].join(' | '));
  return [...said][0];
}

test('a checkout with no build gets a copy, and a newer one after a pull', (t) => {
  const { root, prebuilt, wasm, ship } = folders(t, 'one');
  readyWasm(prebuilt, wasm);
  assert.equal(holds(wasm), 'one');
  ship('two');
  readyWasm(prebuilt, wasm);
  assert.equal(holds(wasm), 'two');
  // A copy that fits is not written again: the page's dev server would reload for it.
  writeFileSync(join(wasm, 'mv_b.js'), 'touched');
  readyWasm(prebuilt, wasm);
  assert.equal(readFileSync(join(wasm, 'mv_b.js'), 'utf8'), 'touched');
  assert.deepEqual(readdirSync(root).sort(), ['prebuilt', 'wasm']);
});

test('what was built here is left alone', (t) => {
  const { prebuilt, wasm, ship } = folders(t, 'one');
  mkdirSync(wasm);
  for (const file of FILES) writeFileSync(join(wasm, file), `${file} built`);
  ship('two');
  readyWasm(prebuilt, wasm);
  assert.equal(holds(wasm), 'built');
});

test('many processes at the same moment each find every file whole', async (t) => {
  const { root, prebuilt, wasm, ship } = folders(t, 'one '.repeat(200_000));
  const readIt = `
    const { readyWasm } = await import(${JSON.stringify(new URL('../prebuilt.ts', import.meta.url).href)});
    const { readFileSync } = await import('node:fs');
    const [prebuilt, wasm, begin] = process.argv.slice(1);
    while (Date.now() < Number(begin));
    readyWasm(prebuilt, wasm);
    for (const file of ${JSON.stringify(FILES)}) {
      if (!readFileSync(wasm + '/' + file).equals(readFileSync(prebuilt + '/' + file))) throw new Error(file + ' is not the one shipped');
    }`;
  const all = () => {
    const begin = String(Date.now() + 700);
    return Promise.all(Array.from({ length: 8 }, () => new Promise((done) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', readIt, prebuilt, wasm, begin], { stdio: ['ignore', 'ignore', 'pipe'] });
      let said = '';
      child.stderr.on('data', (bytes) => (said += bytes));
      child.on('exit', (code) => done(code === 0 ? 'ok' : said));
    })));
  };
  for (const text of ['one ', 'two ', 'three ']) {
    ship(text.repeat(200_000));
    assert.deepEqual(await all(), Array(8).fill('ok'), text);
    assert.equal(holds(wasm), text.repeat(200_000));
  }
  assert.deepEqual(readdirSync(root).sort(), ['prebuilt', 'wasm']);
});
