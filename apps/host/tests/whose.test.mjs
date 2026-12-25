// Whose a throw is that nobody caught, in a process that hosts several blocks (../src/whose.ts). It is judged in a
// process of its own, since a test's own process hears such throws itself.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { run } from './helpers.mjs';

test("what is thrown in one block's work is found to be that block's, wherever it comes from, and what has no name is nobody's", async (t) => {
  const { status, out, err } = await run(t, fileURLToPath(new URL('./fixtures/whose.mjs', import.meta.url)), []);
  assert.deepEqual([status, err], [0, '']);
  const lines = out.split('\n');
  for (const block of ['one', 'two']) {
    const of = lines.splice(0, 6);
    assert.deepEqual(of.slice(0, 4).sort(), ['immediate', 'later', 'promise', 'timer'].map((from) => `${block} ${from}`));
    assert.deepEqual(of.slice(4), [`${block} tick`, `nobody after ${block}`]);
  }
  assert.deepEqual(lines, ['two bound', 'two all bound', 'nobody unbound', 'as it is 7', 'true']);
});
