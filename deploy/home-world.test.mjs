import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readWorld } from '../apps/host/src/world.ts';

const script = fileURLToPath(new URL('./home-world.mjs', import.meta.url));

test('home hosts use the whole world and only the local node changes address', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'home-world-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'world.json');
  const home = join(dir, 'home.json');
  const local = { id: 'ab'.repeat(32), url: 'wss://local.example' };
  const remote = { id: 'cd'.repeat(32), url: 'wss://remote.example' };
  const page = 'https://world.example/';
  const bind = 'fly-global-services:443';
  const render = (id) => execFileSync(process.execPath, [script, file, id, bind], { stdio: 'pipe' });
  for (const nodes of [[local], [remote, local]]) {
    writeFileSync(file, JSON.stringify({ page, nodes }));
    writeFileSync(home, render(local.id));
    const expected = nodes.map((node) => node === local ? { ...local, url: `ws://${bind}` } : node);
    assert.deepEqual(await readWorld(home), { page, nodes: expected });
    assert.deepEqual(await readWorld(file), { page, nodes });
  }
  assert.throws(() => render('00'.repeat(32)), /MV_NODE_ID is missing/);
});
