// A control socket served by itself, with no host behind it: what `control.test.mjs` runs as its
// second process.
//
//     node control-server.mjs <socket path> [<folder to keep at 0700>]
//
// It answers `status` with the status below, keeps a journal of three events, and on every `reload`
// adds a `scene-loaded` and answers that it loaded; with `CONTROL_RELOAD=fail` it adds a
// `folder-failed` and answers that it did not. It prints `listening <path>` once it serves, and closes
// the socket and exits with 0 when it is told to terminate.

import { serveControl } from '../../src/control.ts';
import { Journal } from '../../src/journal.ts';

export const STATUS = {
  key: '11'.repeat(32),
  identity: '22'.repeat(32),
  nodes: [
    { id: 'ab'.repeat(32), url: 'ws://127.0.0.1:7700', ready: true, state: 'ready', lastLost: 'disconnected' },
    { id: 'ba'.repeat(32), url: 'ws://127.0.0.1:7702', ready: false, state: 'signing-in', lastLost: 'no answer to the sign-in within 15 s' },
    { id: 'bc'.repeat(32), url: 'ws://127.0.0.1:7703', ready: false, state: 'waiting', lastLost: null },
  ],
  block: { box: [2, 2, 10, 10, 10], maxVisitors: 16, live: true },
  scene: '33'.repeat(32),
  files: 6,
  outside: { drawn: true, vertices: 961, triangles: 712, ms: 13.5, reach: [0.5, 0, 0.5, 5.5, 2.5, 5.5] },
  folderErrors: [],
  visitors: ['cd'.repeat(32), 'ef'.repeat(32)],
  serving: 1,
  links: { open: 3, opening: 1 },
  program: {
    state: 'waiting',
    epoch: 4,
    // A sentence that quotes the program, which may hold anything: here what would clear a terminal.
    lastEnd: { epoch: 4, why: 'time', message: 'a tick was not answered within 2000 ms\u001b[2J' },
    retryMs: 4200,
    welcomed: 0,
    inside: 0,
    counters: { framesIn: 120, framesRefused: 3, events: 96, framesOut: 480, framesUnsent: 1, welcomes: 5 },
  },
  counters: {
    sceneLoads: 1, sceneLoadFailures: 0, scenesSent: 2, blobBytesSent: 4096, blobBytesReceived: 0, blobSendsRefused: 0,
  },
};

const [path, folder] = process.argv.slice(2);
if (path !== undefined) {
  const journal = new Journal();
  journal.add({ event: 'node-ready', node: 'ab'.repeat(32) }, 1000);
  journal.add({ event: 'block-live' }, 2000);
  journal.add({ event: 'visitor-joined', peer: 'cd'.repeat(32) }, 3000);
  let reloads = 0;
  try {
    const control = await serveControl({ path, folder }, {
      status: async () => STATUS,
      reload: async () => {
        reloads += 1;
        if (process.env.CONTROL_RELOAD === 'fail') {
          const lines = ['outside: FAILED while running (threw): parts/lamp.js:3:13: no'];
          journal.add({ event: 'folder-failed', lines, inForce: STATUS.scene });
          return { ok: false, errors: lines, inForce: STATUS.scene };
        }
        journal.add({ event: 'scene-loaded', manifest: '44'.repeat(32), files: 5, outside: { drawn: false } });
        return { ok: true, manifest: '44'.repeat(32), changed: reloads === 1 };
      },
      logs: (query) => journal.answer(query),
    });
    process.on('SIGTERM', async () => {
      await control.close();
      process.exit(0);
    });
    console.log(`listening ${control.path}`);
  } catch (error) {
    console.error(error.message);
    process.exit(error.status ?? 1);
  }
}
