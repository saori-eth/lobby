// What runs inside the sandbox: the text of the worker a block's program lives in.
//
// A program is a stranger's code. It runs in the worker of a hidden sandboxed frame (../host.ts) for
// the whole visit, beside real three.js core and with no renderer. The worker's text is made here
// from five parts:
//
//   three core      node_modules/three/build/three.core.js: scenes, meshes, geometries, materials,
//                   lights, maths. No renderer, no node system.
//   ../kit/tsl.js   'three/tsl' inside the sandbox: records a surface's expression as a node table.
//   ./remote.js     walks the program's scene and writes it as the wire (../wire.ts).
//   ./mv.js         the 'mv' module: scene, flush, asset, world, audio.
//   ./boot.js       the runtime: takes names away, loads the program's modules, calls init, enter,
//                   frame and leave, and answers each tick with what changed.
//
// How the worker starts and what it speaks is written at the top of ./boot.js.
import kitJs from '../kit/tsl.js?raw';
import { assembleWorker } from './assemble';

let source: string | null = null;

/**
 * The whole text of the sandbox worker: a CLASSIC worker script, to be started from a blob: URL
 * inside the sandboxed frame. On the worker's own channel it posts the string 'ready' once, is then
 * sent { t: 'port' } with one MessagePort, and speaks ../wire.ts Down and Up on that port from then
 * on. The string 'stop' is answered with the string 'stopped', after which the worker closes itself.
 */
export function workerSource(): string {
  if (source === null) source = assembleWorker(kitJs);
  return source;
}
