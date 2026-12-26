// The browser suites of this folder take the page from the server MV_WEB_URL names and from no
// other (./web-url.mjs): no second name for it, no default, and never another tree's server.
//
// Run with `NODE_PATH=/path/to/node_modules node --test apps/web/tests/web-url.test.mjs`, where that folder
// holds Playwright, which the suites it starts load first. It starts no browser. It starts one small
// server of its own on 127.0.0.1 and a free port, which stands in for a dev server of another tree.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TREE, treesNamed } from './web-url.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** Every suite that drives a browser against a dev server it does not start itself. */
const SUITES = ['channel.mjs', 'press.mjs', 'programs.mjs', 'things.mjs', 'voice.mjs', 'runtime/compute.mjs', 'runtime/control-lag.mjs', 'runtime/gate.mjs', 'runtime/gpu-lost.mjs', 'runtime/inside.mjs', 'runtime/measure.mjs', 'runtime/nodes.mjs', 'runtime/outside.mjs', 'runtime/physics.mjs', 'runtime/scene.mjs', 'runtime/street-views.mjs', 'runtime/wall.mjs'];
/** Those that start a server of their own. */
const SERVE_THEMSELVES = ['built.mjs', 'own-block.mjs', 'page.mjs', 'people.mjs', 'sculpts.mjs', 'voice-network.mjs'];

/** Runs a suite with these variables in place of MV_WEB_URL and MV_DEV_URL, and gives how it ended and what it wrote. */
function started(suite, env) {
  const { MV_WEB_URL: _web, MV_DEV_URL: _dev, ...rest } = process.env;
  return new Promise((ok) => {
    const child = spawn(process.execPath, [join(HERE, suite)], { env: { ...rest, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    child.stdout.on('data', (chunk) => { said += chunk; });
    child.stderr.on('data', (chunk) => { said += chunk; });
    const late = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('close', (code, signal) => { clearTimeout(late); ok({ code, signal, said }); });
  });
}

test('every suite that drives a browser is judged here, or serves its page itself', () => {
  const files = ['', 'runtime/'].flatMap((folder) => readdirSync(join(HERE, folder)).filter((name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs')).map((name) => folder + name));
  const driving = files.filter((file) => readFileSync(join(HERE, file), 'utf8').includes("('playwright')"));
  assert.deepEqual(driving.sort(), [...SUITES, ...SERVE_THEMSELVES].sort());
});

test('no suite names the dev world\'s server, or a second variable for the address', () => {
  for (const suite of SUITES) {
    const source = readFileSync(join(HERE, suite), 'utf8');
    assert.ok(!source.includes('7701'), `${suite} names the dev world's port`);
    assert.ok(!source.includes('MV_DEV_URL'), `${suite} reads MV_DEV_URL`);
    assert.ok(!/process\.env\.MV_WEB_URL/.test(source), `${suite} reads MV_WEB_URL itself, and not through web-url.mjs`);
    assert.match(source, /await webUrl\(\)/, `${suite} does not ask web-url.mjs for the address`);
  }
});

test('a suite that is given no address is not run, and says what to do', async () => {
  for (const suite of SUITES) {
    const { code, said } = await started(suite, {});
    assert.equal(code, 2, `${suite} ended with ${code}: ${said.slice(-300)}`);
    assert.match(said, /^not run: MV_WEB_URL is not set\./m, suite);
  }
});

test('a suite that is given the old variable alone is not run either', async () => {
  const { code, said } = await started('runtime/outside.mjs', { MV_DEV_URL: 'http://127.0.0.1:9/' });
  assert.equal(code, 2, said.slice(-300));
  assert.match(said, /MV_WEB_URL is not set/);
});

test('a suite is not run against nothing, nor against a server of another tree', async () => {
  // Port 9 of loopback: nothing listens there.
  const nothing = await started('programs.mjs', { MV_WEB_URL: 'http://127.0.0.1:9/' });
  assert.equal(nothing.code, 2, nothing.said.slice(-300));
  assert.match(nothing.said, /^not run: nothing answers at MV_WEB_URL/m);

  const asked = [];
  const other = createServer((request, response) => {
    // A local tool probes loopback ports with a plain GET: see `startWeb` in ./page.mjs.
    if (request.headers['user-agent'] === 'devhub') return request.socket.destroy();
    asked.push(request.url);
    response.setHeader('content-type', 'text/javascript');
    response.end('import { createClientWorld } from "/@fs/somewhere/else/packages/engine/createClientWorld.ts";\n');
  });
  await new Promise((ok) => other.listen(0, '127.0.0.1', ok));
  try {
    const found = await started('runtime/wall.mjs', { MV_WEB_URL: `http://127.0.0.1:${other.address().port}` });
    assert.equal(found.code, 2, found.said.slice(-300));
    assert.match(found.said, /^not run: the server at MV_WEB_URL \(http:\/\/127\.0\.0\.1:\d+\/\) serves \/somewhere\/else, and this suite belongs to /m);
    assert.deepEqual(asked, ['/src/main.ts'], 'the other tree\'s server was asked for more than the one file');
  } finally {
    await new Promise((ok) => other.close(ok));
  }
});

test('the trees a served file names are read from its imports', () => {
  assert.deepEqual(treesNamed(`import "/@fs${TREE}/packages/engine/a.ts"; import '/@fs${TREE}/packages/engine/b/c.ts?v=1'; import "/src/x.ts";`), [TREE]);
  assert.deepEqual(treesNamed('import "/assets/index-abc.js";'), []);
});
