// The page's own build worker: it decides what is built, judges what comes back and merges what
// passed (decision 43).
//
// It is trusted and never runs a blueprint's code. That runs in a sandboxed frame the page makes
// for each host (./sandbox.ts); this worker only asks the page for a build ('job') and takes the
// answer ('built') as a stranger's, to be checked by mv_mesh::place before anything is kept. It
// holds mv-mesh-web, which is that check, the build key and the merger.
//
// One build is out at a time, over all hosts, and a host's builds are asked one after the other
// until none is left: that is a pass, and the page ends the host's sandbox when it is over
// ('done'). So one sandbox runs at a time, a module that takes the tab down did so during one
// host's pass, and a host cannot hold the others up for longer than its clocks allow. A pass is
// also over when a build's answer says that the sandbox was ended: if the host has a build left
// after that, it is asked in a pass of its own when the host's turn comes again.

import init, { limits as meshLimits } from '../wasm/mv_mesh_web.js';
import { bubbleLen, HostBubble } from './chunks';
import type { FromWorker, ToWorker } from './protocol';

const scope = self as unknown as { postMessage(message: FromWorker, transfer?: Transferable[]): void; onmessage: ((event: MessageEvent<ToWorker>) => void) | null };

/** Every host the page visits, by its name, with the number of the visit. */
const hosts = new Map<string, { visit: number; bubble: HostBubble }>();
/** The host whose pass is open. */
let pass: string | undefined;
/** The host that had the last pass. */
let last = '';
/** The build that is out. */
let out: { host: string; job: number; key: string } | undefined;
let jobs = 0;
let maxBubbleLen = 0;

/** Tells the page what changed for a host: chunks, their buffers moved, and states. */
function flush(host: string): void {
  const held = hosts.get(host);
  if (!held) return;
  const { chunks, states } = held.bubble.changes();
  for (const chunk of chunks) scope.postMessage({ t: 'chunk', host, visit: held.visit, ...chunk }, chunk.buffer ? [chunk.buffer] : []);
  if (states.length > 0) scope.postMessage({ t: 'states', host, visit: held.visit, states });
}

/**
 * Asks for the next build if none is out: of the host whose pass is open, and when it has none
 * left, of the next host in turn after it, so that a host that always has work does not keep the
 * others waiting.
 */
function pump(): void {
  if (out) return;
  const names = [...hosts.keys()];
  const from = pass !== undefined ? names.indexOf(pass) : names.indexOf(last) + 1;
  for (let turn = 0; turn < names.length; turn++) {
    const host = names[(Math.max(0, from) + turn) % names.length];
    const held = hosts.get(host);
    const next = held?.bubble.next();
    if (held && next) {
      pass = host;
      last = host;
      out = { host, job: ++jobs, key: next.key };
      scope.postMessage({ t: 'job', host, visit: held.visit, job: out.job, ask: next.ask });
      return;
    }
    // The open pass has nothing left: its sandbox is ended before another host's is made.
    if (held && host === pass) {
      scope.postMessage({ t: 'done', host, visit: held.visit });
      held.bubble.passOver();
      pass = undefined;
    }
  }
}

function heard(message: ToWorker): void {
  if (message.t === 'scene') {
    let held = hosts.get(message.host);
    if (held && held.visit !== message.visit) {
      held.bubble.free();
      held = undefined;
    }
    if (!held) {
      held = { visit: message.visit, bubble: new HostBubble(maxBubbleLen) };
      hosts.set(message.host, held);
    }
    held.bubble.scene(message.entities, message.ready);
    flush(message.host);
  } else if (message.t === 'ready') {
    const held = hosts.get(message.host);
    if (held?.visit !== message.visit) return;
    held.bubble.ready(message.ready);
    flush(message.host);
  } else if (message.t === 'gone') {
    hosts.get(message.host)?.bubble.free();
    hosts.delete(message.host);
    // The page ended the host's sandbox itself. An answer that is still on its way finds no build out.
    if (out?.host === message.host) out = undefined;
    if (pass === message.host) pass = undefined;
  } else {
    if (out?.job !== message.job) return;
    const { host, key } = out;
    out = undefined;
    const held = hosts.get(host);
    held?.bubble.built(key, message.built);
    flush(host);
    // The sandbox was ended under this build. The page is told that the pass is over, so that the host's next build opens a new one.
    if (held && pass === host && !message.built.ok && message.built.ended) {
      scope.postMessage({ t: 'done', host, visit: held.visit });
      pass = undefined;
    }
  }
  pump();
}

// Messages wait for mv-mesh-web to load and are then taken in the order they came.
const up = init().then(() => {
  const limits = meshLimits();
  maxBubbleLen = bubbleLen(limits.maxBubbleVertices, limits.maxBubbleTriangles);
  scope.postMessage({
    t: 'limits',
    limits: {
      maxMeshLen: limits.maxMeshLen,
      maxModuleSourceLen: limits.maxModuleSourceLen,
      maxBlueprintAssetsLen: limits.maxBlueprintAssetsLen,
      buildMs: limits.buildMs,
      passMs: limits.passMs,
      hostBudgetMs: limits.hostBudgetMs,
      hostWindowMs: limits.hostWindowMs,
      crashSkipMs: limits.crashSkipMs,
    },
  });
  limits.free();
});
scope.onmessage = (event) => void up.then(() => heard(event.data));
