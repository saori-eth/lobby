// The command `mv-host` with a host that needs no engine: `main` is given a `startHost` of its own, and
// everything else is the real thing. It is what `main.test.mjs` runs to see what `run` does around the
// one function that runs the engine.
//
// The host it starts:
//   * writes what it was handed to standard error, as one line `options <JSON>`, with the seeds given
//     only as their lengths, the store as its path and the secrets as their names and sites;
//   * reports `node-ready` before it has started, and `block-live` just after;
//   * on `reload`, reads the folder through the source it was handed, as a host's world does, has the
//     real format load it and runs the check it was handed on what was read, and answers with what they
//     say;
//   * with `FAKE_HOST=retire`, is retired a moment after it started;
//   * with `FAKE_HOST=never`, never starts;
//   * with `FAKE_HOST=slow`, takes a second to start;
//   * with a file `fault` in the folder it serves, does what that says shortly after it started: `throw` throws out of a
//     timer, `wasm` throws what WASM throws, `retire` is retired. With `refuse` it does not start;
//   * with `FAKE_IDENTITIES=1`, is of another identity with each key file, as `identify` of this file says, and says
//     in its status whether it runs a host half;
//   * with `FAKE_STATUS=<file>`, answers `status` with the members of the JSON in that file in place of its own;
//   * reports a `visitor-left` and writes `stopped` to standard error when it is told to stop.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { engineImports } from '../../src/engine.ts';
import { loadFormat } from '../../src/format.ts';
import { main } from '../../src/main.ts';

engineImports();
const { readFolder, bytesOf } = await import('../../../../packages/engine/systems/HostBlock.ts');

const KEY = '11'.repeat(32);
const IDENTITY = '22'.repeat(32);

/** Who the seeds of a key file are. */
const identityOf = (seeds) => (process.env.FAKE_IDENTITIES ? createHash('sha256').update(seeds.rootSeed).digest('hex') : IDENTITY);

async function startHost(options) {
  const { source, check, report, identity, store, secrets, ...plain } = options;
  const handed = {
    ...plain,
    ...(store === undefined ? {} : { store: store.path }),
    ...(secrets === undefined ? {} : { secrets: [...secrets].map(([name, { site }]) => [name, site]) }),
    label: source.label,
    check: check !== undefined,
    seeds: [identity.rootSeed, identity.deviceSeed].map((seed) => (seed instanceof Uint8Array ? seed.length : -1)),
  };
  console.error(`options ${JSON.stringify(handed)}`);
  report({ event: 'node-ready', node: options.nodes[0].id });
  if (process.env.FAKE_HOST === 'never') await new Promise(() => {});
  if (process.env.FAKE_HOST === 'slow') await new Promise((resolve) => setTimeout(resolve, 1000));
  setTimeout(() => report({ event: 'block-live' }), 10);

  let retire;
  const retired = new Promise((resolve) => void (retire = resolve));
  if (process.env.FAKE_HOST === 'retire') {
    setTimeout(() => {
      report({ event: 'node-lost', node: options.nodes[0].id, reason: 'bye: Replaced' });
      retire();
    }, 200);
  }
  const fault = existsSync(join(options.folder, 'fault')) ? readFileSync(join(options.folder, 'fault'), 'utf8') : '';
  if (fault === 'refuse') throw new Error('the fake host does not start');
  setTimeout(() => {
    if (fault === 'throw') throw new Error('the fake host broke');
    if (fault === 'wasm') throw new WebAssembly.RuntimeError('unreachable');
    if (fault === 'retire') retire();
  }, 100);
  let inForce;
  let files = 0;
  let outside = null;
  let failures = 0;
  let folderErrors = [];
  return {
    status: () => ({
      release: '1.1',
      key: KEY,
      identity: identityOf(identity),
      nodes: options.nodes.map((node) => ({ ...node, ready: true, state: 'ready', lastLost: null })),
      block: { box: options.box, maxVisitors: options.maxVisitors, live: true },
      scene: inForce ?? null,
      files,
      outside,
      folderErrors,
      notes: [],
      visitors: [],
      serving: 0,
      links: { open: 0, opening: 0 },
      ...(process.env.FAKE_IDENTITIES ? { program: { state: options.hostHalf ? 'none' : 'off' } } : {}),
      counters: {
        sceneLoads: inForce === undefined ? 0 : 1, sceneLoadFailures: failures, scenesSent: 0, blobBytesSent: 0,
        blobBytesReceived: 0, blobSendsRefused: 0,
      },
      ...(process.env.FAKE_STATUS ? JSON.parse(readFileSync(process.env.FAKE_STATUS, 'utf8')) : {}),
    }),
    reload: async () => {
      const format = await loadFormat();
      const read = await readFolder(source, format);
      const reading = format.load(read.files);
      let errors = reading.errors;
      let checked = { errors: [] };
      if (errors.length === 0 && check) {
        try {
          checked = await check(reading, bytesOf(reading, read.files));
          errors = checked.errors;
        } catch (error) {
          errors = [`the check could not be made: ${error.message}`];
        }
      }
      folderErrors = errors;
      if (errors.length > 0) {
        failures += 1;
        report({ event: 'folder-failed', lines: errors, inForce: inForce ?? null });
        return inForce === undefined ? { ok: false, errors } : { ok: false, errors, inForce };
      }
      const changed = inForce !== reading.name;
      inForce = reading.name;
      files = reading.files.length;
      outside = checked.outside ? { drawn: true, ...checked.outside } : { drawn: false };
      if (changed) report({ event: 'scene-loaded', manifest: inForce, files, outside });
      return { ok: true, manifest: inForce, changed };
    },
    stop: async () => {
      // What a host reports while it leaves is not printed: `stopping` is the last line.
      report({ event: 'visitor-left', peer: 'ee'.repeat(32) });
      console.error('stopped');
    },
    retired,
  };
}

const status = await main(process.argv.slice(2), {
  startHost,
  identify: async (seeds) => ({ identity: identityOf(seeds), key: KEY }),
});
process.exitCode = status;
setTimeout(() => process.exit(status), 2000).unref();
