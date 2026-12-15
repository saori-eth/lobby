// The folder of a block, as this command line reaches it: the engine's format for it
// (`engine/host/block.ts`) with the packing of the client state machine's module handed in, and the one
// reading a host makes of a folder before it runs, to learn the size of its box.
//
// What a folder may hold is written in `engine/host/block.ts` and nowhere else.

import { readFile } from 'node:fs/promises';

import { initSync, packProgram } from '../../../engine/wasm/mv_client_web.js';

import { blockFolder } from './engine.ts';
import { Refusal } from './errors.ts';
import type { FolderFormat, FolderSource } from './types.ts';

/** The client state machine's module, beside its bindings. It packs a program as a manifest. */
const CLIENT_MODULE = new URL('../../../engine/wasm/mv_client_web_bg.wasm', import.meta.url);

/** The module's bytes, read once for the process. */
let clientBytes: Promise<Uint8Array<ArrayBuffer>> | undefined;

/**
 * The bytes of the client state machine's module. It rejects if the file is not there, which is what a
 * checkout without the built WASM gives (`scripts/build-wasm.sh` builds it).
 */
export function clientModule(): Promise<Uint8Array<ArrayBuffer>> {
  clientBytes ??= readFile(CLIENT_MODULE).then((bytes) => new Uint8Array(bytes));
  return clientBytes;
}

/**
 * The format of a block's folder, for a host to read a folder with and for `validate` to read one. The
 * module that packs is started once for the process, however often this is called.
 */
export async function loadFormat(): Promise<FolderFormat> {
  const [{ createBlockFormat }, bytes] = await Promise.all([blockFolder(), clientModule()]);
  // Starting the module again changes nothing: it is the one the network of a host world starts too.
  initSync({ module: bytes });
  return createBlockFormat(packProgram);
}

/**
 * The size a folder's block.json gives, `[x, y, z]` in whole metres, read once through `source` by the
 * rules every reading of the folder keeps. `mv-host run` asks this before it claims anything, because
 * the box it claims is the corner it was told and this size.
 *
 * It throws a `Refusal` with status 2 for a folder whose block.json cannot be read or is none: the
 * message holds one line for each thing wrong, as a host that runs would say them. The other files are
 * not looked at: a host starts with a folder whose program is broken, stands in its block and serves
 * nothing until the folder is mended.
 */
export async function sizeOf(source: FolderSource): Promise<[x: number, y: number, z: number]> {
  const { BLOCK_FILE, BLOCK_FILE_LIMIT, readBlockFile } = await blockFolder();
  const read = await source.read(BLOCK_FILE, BLOCK_FILE_LIMIT);
  const format = await loadFormat();
  // The format says why a file has no bytes in the words every reading uses.
  const lines = 'bytes' in read ? readBlockFile(read.bytes) : { errors: format.load(new Map([[BLOCK_FILE, read.unusable]])).errors };
  if ('block' in lines) return lines.block.size;
  throw new Refusal(
    `${source.label} cannot be hosted, because the size of its block is not known:\n${lines.errors.map((line) => `  ${line}`).join('\n')}`,
  );
}
