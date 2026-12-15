// A private node for a test: the built `mv-node`, started on a loopback port nothing else uses and ended
// with the test. The tests of the network run the real client state machine, and a state machine signs
// in only to a real node, so this is the one thing they do not fake.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/** The repository this file lies in. */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** How long a node may take until it listens, in milliseconds. */
const LISTEN_WITHIN_MS = 10_000;

/**
 * The path of a built program of this repository, or undefined if it is not built. `variable` names the
 * environment variable that says where it is; without it, the release build and then the debug build are
 * looked for under `CARGO_TARGET_DIR` and then under `target` of the repository.
 */
export function built(name, variable) {
  const named = process.env[variable];
  if (named) return existsSync(named) ? named : undefined;
  const targets = [process.env.CARGO_TARGET_DIR, resolve(ROOT, 'target')];
  for (const target of targets.filter(Boolean)) {
    for (const build of ['release', 'debug']) {
      const path = resolve(target, build, name);
      if (existsSync(path)) return path;
    }
  }
  return undefined;
}

/** The built node, or undefined: a test that needs one is skipped without it. `MV_NODE` names another. */
export const NODE_BIN = built('mv-node', 'MV_NODE');

/** The built bot, which is a host's check of a folder, or undefined. `MV_BOT` names another. */
export const BOT_BIN = built('mv-bot', 'MV_BOT');

/** What a test that needs the node is skipped with, or false if the node is there. */
export const NO_NODE = NODE_BIN ? false : 'needs the built mv-node (cargo build --release -p mv-node), or MV_NODE';

/** A loopback port nothing listens on at this moment. */
export function freePort() {
  return new Promise((done, failed) => {
    const server = createServer();
    server.on('error', failed);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** The id of the node number `index` of a test: 64 hex digits that differ from node to node. */
export const nodeId = (index) => (0xa0 + index).toString(16).repeat(32);

/**
 * Starts a private node on 127.0.0.1 and resolves once it listens. `id` is its id in hex, `world` the ids
 * of the other nodes on its world's list, and `port` the port to listen on, or a free one. It gives the
 * node's `id`, `port` and `url`, its `address` as a network's `nodes` option takes it, `stop()`, which ends
 * the process and resolves once it is gone, and `again()`, which starts a node with the same id on the
 * same port once this one has been stopped. The node is killed when the test `t` is over.
 */
export async function startNode(t, { id = nodeId(0), world = [], port } = {}) {
  const listening = port ?? (await freePort());
  const args = ['--bind', `127.0.0.1:${listening}`, '--id', id, '--stats', '0'];
  for (const other of world) args.push('--world', other);
  const child = spawn(NODE_BIN, args, { stdio: ['ignore', 'pipe', 'inherit'] });
  const gone = new Promise((done) => child.on('exit', done));
  t.after(() => void child.kill('SIGKILL'));
  await new Promise((done, failed) => {
    const timer = setTimeout(() => failed(new Error('the node did not listen in time')), LISTEN_WITHIN_MS);
    const over = (how) => (value) => {
      clearTimeout(timer);
      how(value);
    };
    createInterface({ input: child.stdout }).on('line', (line) => line.includes('listening') && over(done)());
    child.on('exit', (code) => over(failed)(new Error(`the node exited with ${code} before it listened`)));
  });
  const url = `ws://127.0.0.1:${listening}`;
  return {
    id,
    port: listening,
    url,
    address: { id, url },
    pid: child.pid,
    stop: () => {
      child.kill('SIGKILL');
      return gone;
    },
    again: () => startNode(t, { id, world, port: listening }),
  };
}
