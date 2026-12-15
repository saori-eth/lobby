// What the page calls to have a block's blueprints built: it joins the page's own build worker
// (./worker.ts), which decides and judges, to the sandbox of each host (./sandbox.ts), where the
// code runs.
//
//   ../systems/Content.ts calls scene, ready and gone here, which tells the worker;
//   the worker asks for a build ('job'), which is run in the host's sandbox, one frame for each
//   pass, and its answer goes back ('built') with its buffer moved;
//   the worker reports chunks and states, which are handed on to ../systems/Content.ts.
//
// The page's thread does little here: it reads a blob the sandbox lacks, checks its length, and
// passes messages on. It runs no code of a blueprint and reads no byte of a mesh.

import type { Scene } from '../systems/Network';
import type { Built, EntityState, FromWorker, Job, PageLimits, ToWorker, WorkerEntity } from './protocol';
import { createSandbox, skipped, type Sandbox } from './sandbox';

export type { EntityState } from './protocol';

export interface Blueprints {
  /** A host named a manifest: the whole scene, and for each of its entities whether all its blobs are held. */
  scene(host: string, scene: Scene, ready: Uint8Array): void;
  /** More of a host's blobs arrived: for each entity of its scene whether all its blobs are held now. */
  ready(host: string, ready: Uint8Array): void;
  /** The visit to a host is over: its sandbox is ended, and nothing more is reported for it. */
  gone(host: string): void;
  /** A short reason, in the page's own words, why a host's entities are not built at all. Nothing if they are. */
  note(): string | undefined;
}

export interface BlueprintOptions {
  /** The bytes of a blob the client holds, by its hash in hex. A copy of its own each time. */
  blob(hash: string): Uint8Array | undefined;
  /** One merged chunk of a host's block, in the shape mv-mesh documents and in the block's frame. `null`: the chunk is empty now. */
  chunk(host: string, index: number, buffer: ArrayBuffer | null, vertices: number, triangles: number): void;
  /** Where entities of a host's scene stand now: those that changed, and after a new scene all of them. */
  states(host: string, states: EntityState[]): void;
  /** Run no blueprint's code at all: no worker and no frame is made. */
  safemode: boolean;
  /**
   * The identity a host's block belongs to, in hex, if the page knows it. The crash guard and a
   * host's budget of time are kept by it, so that a host cannot shed them by coming back as
   * another device. Where it is not known they are kept by the host's own name.
   */
  owner?(host: string): string | undefined;
}

/** What is kept of one visited host. */
interface Visited {
  /** The number of this visit, which every message about it carries. */
  visit: number;
  /** Whom the crash guard and the budget of time know this host as. */
  owner: string;
  /** Nothing of this host is built, because the page found the mark of a crash during its builds. */
  skipped: boolean;
  sandbox: Sandbox | undefined;
  /** The length of each blob that was read, by its hash. A hash names its bytes, so a length never changes. */
  lengths: Map<string, number>;
}

export function createBlueprints(options: BlueprintOptions): Blueprints {
  if (options.safemode) return { scene() {}, ready() {}, gone() {}, note: () => 'safe mode' };

  const hosts = new Map<string, Visited>();
  let visits = 0;
  let worker: Worker | undefined;
  let limits: PageLimits | undefined;
  /** What the page was asked before the worker said its limits, in the order it was asked. */
  const waiting: (() => void)[] = [];
  let broken: string | undefined;

  const post = (message: ToWorker, moved: Transferable[] = []) => worker?.postMessage(message, moved);

  /** Runs a task once the worker's limits are known, after every task that was asked before it. */
  function run(task: (limits: PageLimits) => void): void {
    if (!worker) {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<FromWorker>) => heard(event.data);
      worker.onerror = (event) => {
        broken = 'the builder stopped';
        console.error('the build worker failed:', event.message);
      };
    }
    if (limits) task(limits);
    else waiting.push(() => limits && task(limits));
  }

  /**
   * Reads the blobs of a job that the host's sandbox lacks, and checks their lengths first. Gives
   * the failure in place of the blobs if the job cannot be handed over. A blob's length is known
   * only once its bytes were read, so it is kept: a blob that is too long is read once, however
   * many entities name it.
   */
  function gather(held: Visited, sandbox: Sandbox, ask: Job, limits: PageLimits): [string, Uint8Array][] | Built {
    const refuse = (kind: string, message: string, retry: boolean): Built => ({ ok: false, kind, message, ended: false, retry });
    const missing = (hash: string) => refuse('blob-missing', `the blob ${hash.slice(0, 8)} is not held any more`, true);
    const read = new Map<string, Uint8Array>();
    let assets = 0;
    for (const [at, hash] of [ask.module, ...ask.assets].entries()) {
      let length = held.lengths.get(hash);
      if (length === undefined) {
        const bytes = options.blob(hash);
        if (!bytes) return missing(hash);
        read.set(hash, bytes);
        length = bytes.length;
        held.lengths.set(hash, length);
      }
      if (at === 0 && length > limits.maxModuleSourceLen) return refuse('module-too-long', `the module is ${length} bytes, and at most ${limits.maxModuleSourceLen} are run`, false);
      if (at > 0 && (assets += length) > limits.maxBlueprintAssetsLen) return refuse('assets-too-long', `the blueprint's assets are over ${limits.maxBlueprintAssetsLen} bytes together`, false);
    }
    const blobs: [string, Uint8Array][] = [];
    for (const hash of new Set([ask.module, ...ask.assets])) {
      if (sandbox.holds(hash)) continue;
      const bytes = read.get(hash) ?? options.blob(hash);
      if (!bytes) return missing(hash);
      blobs.push([hash, bytes]);
    }
    return blobs;
  }

  function heard(message: FromWorker): void {
    if (message.t === 'limits') {
      limits = message.limits;
      for (const task of waiting.splice(0)) task();
      return;
    }
    const held = hosts.get(message.host);
    // A message about a visit that is over is about nothing.
    if (!held || held.visit !== message.visit || !limits) return;
    if (message.t === 'chunk') options.chunk(message.host, message.index, message.buffer, message.vertices, message.triangles);
    else if (message.t === 'states') options.states(message.host, message.states);
    else if (message.t === 'done') held.sandbox?.end();
    else {
      const { job, ask } = message;
      const sandbox = (held.sandbox ??= createSandbox(held.owner, limits));
      const blobs = gather(held, sandbox, ask, limits);
      const answer = (built: Built) => post({ t: 'built', job, built }, built.ok ? [built.buffer] : []);
      if (Array.isArray(blobs)) void sandbox.build(ask, blobs).then(answer);
      else answer(blobs);
    }
  }

  return {
    scene(host, scene, ready) {
      const entities = scene.entities.map((entity): WorkerEntity => {
        const names = Array.from(scene.blueprints[entity.blueprint] ?? [], (place) => scene.blobs[place] ?? '');
        const floats = Float32Array.of(...entity.position, ...entity.rotation, entity.scale, ...entity.size);
        return { id: entity.id, module: names[0] ?? '', assets: names.slice(1), params: entity.params, floats };
      });
      const sent = ready.slice();
      run((limits) => {
        const held: Visited = hosts.get(host) ?? { visit: ++visits, owner: options.owner?.(host) ?? host, skipped: false, sandbox: undefined, lengths: new Map() };
        hosts.set(host, held);
        // Asked again with every manifest, so a host is built again once its time out is over.
        held.skipped = skipped(limits).some(([owner]) => owner === held.owner);
        if (!held.skipped) post({ t: 'scene', host, visit: held.visit, entities, ready: sent });
      });
    },
    ready(host, ready) {
      if (!worker) return;
      const sent = ready.slice();
      run(() => {
        const held = hosts.get(host);
        if (held && !held.skipped) post({ t: 'ready', host, visit: held.visit, ready: sent });
      });
    },
    gone(host) {
      if (!worker) return;
      run(() => {
        hosts.get(host)?.sandbox?.end();
        if (hosts.delete(host)) post({ t: 'gone', host });
      });
    },
    note() {
      if (broken) return broken;
      return Array.from(hosts.values()).some((held) => held.skipped) ? 'skipped after a crash' : undefined;
    },
  };
}
