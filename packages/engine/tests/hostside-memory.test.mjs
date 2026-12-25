// How the gate measures a child (../sandbox/hostside/memory.ts): what it says is what the system says of the process in
// its longer way, and it says nothing of a process that is gone. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import './resolve-ts.mjs';

const { memoryReader } = await import('../sandbox/hostside/memory.ts');
const LINUX = process.platform === 'linux';

test('a process holds what the system says it holds, and one that is gone nothing', { skip: !LINUX }, async (t) => {
  const measure = await memoryReader('/proc');
  const said = (pid) => Number(/^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) * 1024;
  // A process that does nothing holds the same from one reading to the next.
  const child = spawn('sleep', ['60']);
  t.after(() => child.kill('SIGKILL'));
  let last = -1;
  while (last !== said(child.pid)) {
    last = said(child.pid);
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.equal(measure(child.pid), last);
  // Another process, and back again.
  assert.ok(Math.abs(measure(process.pid) - said(process.pid)) < 32 * 1024 * 1024);
  assert.equal(measure(child.pid), last);
  child.kill('SIGKILL');
  await new Promise((done) => child.on('exit', done));
  assert.equal(measure(child.pid), null);
  assert.equal(measure(child.pid), null);
  assert.ok(measure(process.pid) > 0, 'after a process that is gone another is measured');
});

test('pages count as large as the system says they are, and a system that does not say is asked the longer way', async (t) => {
  const proc = mkdtempSync(join(tmpdir(), 'mv-proc-'));
  t.after(() => rmSync(proc, { recursive: true, force: true }));
  mkdirSync(join(proc, 'self'));
  mkdirSync(join(proc, '77'));
  writeFileSync(join(proc, '77', 'statm'), '5000 300 200 10 0 90 0\n');
  writeFileSync(join(proc, '77', 'status'), 'Name:\tnode\nVmRSS:\t    1234 kB\n');
  const entries = (list) => {
    const words = new BigUint64Array(list.flat().map(BigInt));
    writeFileSync(join(proc, 'self', 'auxv'), new Uint8Array(words.buffer));
  };
  for (const page of [4096, 16384, 65536]) {
    entries([[16, 1], [6, page], [0, 0]]);
    assert.equal((await memoryReader(proc))(77), 300 * page);
  }
  for (const list of [[[16, 1], [0, 0]], [[6, 0], [0, 0]], [[6, 5000], [0, 0]]]) {
    entries(list);
    assert.equal((await memoryReader(proc))(77), 1234 * 1024);
  }
  rmSync(join(proc, 'self'), { recursive: true });
  assert.equal((await memoryReader(proc))(77), 1234 * 1024);
  assert.equal((await memoryReader(proc))(78), null);
});
