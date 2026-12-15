// What runs inside the sandbox: the text of the worker a block's program lives in.
//
// A program is a stranger's code. It runs in the worker of a hidden sandboxed frame (../host.ts) for
// the whole visit, beside real three.js core and with no renderer. The worker's text is made here
// from nine parts:
//
//   three core      node_modules/three/build/three.core.js: scenes, meshes, geometries, materials,
//                   lights, maths. No renderer, no node system.
//   ../kit/tsl.js   'three/tsl' inside the sandbox: records a surface's expression as a node table.
//   ./remote.js     walks the program's scene and writes it as the wire (../wire.ts).
//   ./app.js        the part of 'mv' that speaks with the other end of the block: world.isHost, me
//                   and players(), app (state, send, on) and action. The host's process runs the
//                   same file for the host's copy of a program.
//   ./mv.js         the 'mv' module: scene, flush, asset, world, audio, and what ./app.js adds.
//   ./writer.js     the mesh writer a program draws its block's outside with.
//   ./modules.js    finds which file of a program imports which, and the order to load them in.
//   ./outside.js    the outside phase: the one call of a program's `outside`, and what came of it.
//                   The process a block's host checks a folder with evaluates these three texts too.
//   ./boot.js       the runtime: takes names away, loads the program's modules, runs the outside
//                   phase, calls init, enter, frame and leave, hands on what comes down the channel,
//                   and answers each tick with what changed.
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
