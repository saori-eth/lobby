// The command `mv-host` with a host that needs no engine: `main` is given a `startHost` of its own, and
// everything else is the real thing. It is what `main.test.mjs` runs to see what `run` does around the
// one function that runs the engine.
//
// The host it starts:
//   * writes what it was handed to standard error, as one line `options <JSON>`, with the seeds given
//     only as their lengths;
//   * reports `node-ready` before it has started, and `block-live` just after;
//   * on `reload`, reads `scene.json` through the source it was handed and runs the check it was
//     handed, and answers with what they say;
//   * with `FAKE_HOST=retire`, is retired a moment after it started;
//   * with `FAKE_HOST=never`, never starts;
//   * with `FAKE_HOST=slow`, takes a second to start;
//   * reports a `visitor-left` and writes `stopped` to standard error when it is told to stop.

import { main } from '../../src/main.ts';

const KEY = '11'.repeat(32);
const IDENTITY = '22'.repeat(32);
const SCENE = '33'.repeat(32);

async function startHost(options) {
  const { source, check, report, identity, ...plain } = options;
  const handed = {
    ...plain,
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
  let inForce;
  let failures = 0;
  return {
    status: () => ({
      key: KEY,
      identity: IDENTITY,
      nodes: options.nodes.map((node) => ({ ...node, ready: true })),
      block: { box: options.box, maxVisitors: options.maxVisitors, live: true },
      scene: inForce ?? null,
      folderErrors: [],
      visitors: [],
      serving: 0,
      links: { open: 0, opening: 0 },
      counters: {
        sceneLoads: inForce === undefined ? 0 : 1, sceneLoadFailures: failures, scenesSent: 0, blobBytesSent: 0,
        blobBytesReceived: 0, blobSendsRefused: 0,
      },
    }),
    reload: async () => {
      const read = await source.read('scene.json', 1024 * 1024);
      const errors = 'unusable' in read ? [`scene.json: ${read.unusable.kind}`] : [];
      if (errors.length === 0 && check) errors.push(...(await check({ files: [], errors: [], entities: 0 })));
      if (errors.length > 0) {
        failures += 1;
        report({ event: 'folder-failed', lines: errors, inForce: inForce ?? null });
        return inForce === undefined ? { ok: false, errors } : { ok: false, errors, inForce };
      }
      const changed = inForce === undefined;
      inForce = SCENE;
      if (changed) report({ event: 'scene-loaded', manifest: SCENE, entities: 1, files: 1 });
      return { ok: true, manifest: SCENE, changed };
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
  identify: async () => ({ identity: IDENTITY, key: KEY }),
});
process.exitCode = status;
setTimeout(() => process.exit(status), 2000).unref();
