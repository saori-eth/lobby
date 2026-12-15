// What the thread that started a child and the gate's thread of that child say to each other.
//
// ./ChildRun.ts starts the gate's thread (./gate-thread.ts) with a `ThreadStart`, tells it `ToThread`
// and hears `FromThread`. Both are threads of the host's own process, so the shapes are believed. This
// file holds the shapes alone and imports nothing, so that the command line of a host, whose types are
// checked without a browser's, can read what ./OutsideCheck.ts promises without reading the gate.

/**
 * Why a child was ended: `protocol`, `flood` and `clock` are the gate's own words (../checks.ts); `time`
 * is a child that was not ready, not built or did not answer a tick in its time; `memory` one that held
 * more than it may, or a machine that does not say how much a process holds; `exit` a child that ended
 * by itself, or could not be started.
 */
export type EndedWhy = 'protocol' | 'flood' | 'clock' | 'time' | 'memory' | 'exit';

/**
 * What a child is started for: `half` runs a program's host half for as long as the block is hosted
 * (./HostProgram.ts), `outside` loads a program, calls its `outside` once and answers with the mesh
 * (./OutsideCheck.ts).
 */
export type Job = 'half' | 'outside';

/** What the gate's thread is started with. `pid` is shared memory of one number: the child's process id, as soon as there is one. */
export interface ThreadStart {
  job: Job;
  main: string;
  files: [path: string, bytes: Uint8Array][];
  size: [number, number, number];
  /** The block's seed, for a half. A check is handed none. */
  seed: Uint8Array;
  /** The name of the program's version (the manifest's name, 32 bytes), for a check: its first four bytes start `block.random`. */
  name: Uint8Array;
  /** How long a half has until its `init` has returned, and how long a tick may stay unanswered, in milliseconds. */
  builtMs: number;
  tickMs: number;
  /** How long the child of a check has from its start until it says that it is ready, in milliseconds. */
  readyMs: number;
  /** How long a check gives a program to load and to draw, in milliseconds. 0 means the rule's own number (`hostOutsideMs` of ../../wasm/mv_mesh_web). */
  outsideMs: number;
  /** For tests: what stands in for the text of ./child.mjs and of ../inside/app.js. */
  texts: { child?: string; app?: string };
  /** The folder in which the system tells of its processes: `/proc`. */
  proc: string;
  pid: Int32Array;
}

export type ToThread =
  | { t: 'tick'; n: number; time: number; delta: number; players: Float32Array }
  | { t: 'event'; name: string; from: number; json: string }
  | { t: 'stop' };

/** What a program's host half sends to the visitors' copies, as it passed the gate (`NetUp` of ../wire.ts). */
export type Sent = { t: 'send'; name: string; json: string; to: number } | { t: 'share'; set: string; del: string[] };

/** A failure as a program's runtime words one (`Failure` of ../wire.ts): a stranger's text, cut by the gate. */
export interface Failed {
  kind: string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
}

/**
 * The answer of a check, after the gate held it to the wire and the rule (`mv_mesh::place`, with a
 * host's limits) judged the mesh. At most one of `mesh`, `refused` and `failed` is there; none of them:
 * the main file exports no `outside`. `inside` is the child's word for whether it exports an `init`.
 */
export interface OutsideAnswer {
  /** The mesh as the program drew it: its counts, its bytes as they came, and how far the rule found it to reach (six numbers: the lowest corner and the highest, in metres from the block's corner). */
  mesh: { vertices: number; triangles: number; raw: Uint8Array; reach: number[] } | null;
  /** The rule the mesh broke, by its code, and one sentence that says where. */
  refused: { code: string; message: string } | null;
  /** Why the program drew no mesh, in its runtime's words. */
  failed: Failed | null;
  inside: boolean;
  /** The milliseconds from the moment the program was told to begin until its answer was whole. */
  ms: number;
}

export type FromThread =
  /** The child process is there. `dir` is its working directory. */
  | { t: 'spawned'; pid: number; dir: string }
  /** What passed the gate since the last batch, in the order it came: lines of the log, then `out`. `built` once, when `init` has returned. */
  | { t: 'batch'; logs: [level: number, text: string][]; out: Sent[]; built: boolean }
  /** The answer of a check, once. The child is killed as it is posted. */
  | ({ t: 'outside' } & OutsideAnswer)
  /**
   * The child is ended for cause, once. `begun` says whether a stranger's code had been started by
   * then: always true for a half that was written its start, and for a check only once its program was
   * told to begin. An end before that says nothing about the program.
   */
  | { t: 'ended'; why: EndedWhy; message: string; begun: boolean }
  /** This thread runs. */
  | { t: 'beat' }
  /** The child process is no more, and what it was given is cleaned up. */
  | { t: 'gone' };
