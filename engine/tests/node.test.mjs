// A test that needs the built node fails without it, and is skipped only when that is asked for
// (./node.mjs). A run that skipped them without a word would end green with the tests that start a
// real node not run: the ones of the network, of hostile strangers, of a host stopped in a check.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const NODE_MJS = fileURLToPath(new URL('./node.mjs', import.meta.url));

/** What ./node.mjs says in a process of its own where no built node is found, with these variables besides. */
function withoutANode(env) {
  const script = `
    const { NO_NODE, NODE_BIN, startNode } = await import(${JSON.stringify(NODE_MJS)});
    let thrown = null;
    try { await startNode({ after() {} }); } catch (error) { thrown = String(error.message); }
    console.log(JSON.stringify({ skip: NO_NODE, bin: NODE_BIN ?? null, thrown }));`;
  const { MV_NO_NODE: _unwanted, ...rest } = process.env;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...rest, MV_NODE: '/nowhere/mv-node', ...env }, encoding: 'utf8' }));
}

test('without a built node, a test that needs one is not skipped: it runs, and fails saying what is missing', () => {
  const found = withoutANode({});
  assert.equal(found.bin, null);
  assert.equal(found.skip, false, 'the tests that need a node would be skipped without a word');
  assert.match(found.thrown, /^the built mv-node was not found \(MV_NODE names \/nowhere\/mv-node\)\. Build it .* or set MV_NO_NODE=1 to skip the tests that need a node\.$/);
});

test('with MV_NO_NODE=1 they are skipped, and the reason says who asked', () => {
  const found = withoutANode({ MV_NO_NODE: '1' });
  assert.match(found.skip, /^MV_NO_NODE=1: /);
});
