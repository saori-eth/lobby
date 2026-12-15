// The folder format: what turns a block folder's files into the manifest a host publishes. It is written
// in Rust (crates/folder) and reaches the host as a small WASM module, `mv-folder-web`, generated into
// `engine/wasm`. This file wraps that module as the `FolderFormat` the engine's hosting system asks for,
// so that a folder loads here exactly as it loads for `mv-bot validate`, error lines and all.

import { readFile } from 'node:fs/promises';

import initFolder, { FolderFiles, folder_load, folder_names, limits } from '../../../engine/wasm/mv_folder_web.js';

import type { FolderFormat, FolderReading, Unusable } from './types.ts';

/** The scene file of a block folder: the one file every folder has. */
const SCENE_FILE = 'scene.json';

/** The module's bytes, beside its bindings. */
const MODULE = new URL('../../../engine/wasm/mv_folder_web_bg.wasm', import.meta.url);

/** The module being loaded, from the first call of `loadFormat` on. */
let loading: Promise<unknown> | undefined;

/**
 * Loads the folder format. The module is read and started once for the process, however often this is
 * called. It rejects if the module's file is not there, which is what a checkout without the built WASM
 * gives (`scripts/build-wasm.sh` builds it).
 *
 * Of the format it gives: `sceneFile` is `scene.json`; the two limits are the module's, in bytes; `names`
 * gives the files a scene file names, and none for bytes that are no scene file; `load` hands the module
 * every file it was given, its bytes or why it has none, and gives what the module makes of them.
 */
export async function loadFormat(): Promise<FolderFormat> {
  loading ??= readFile(MODULE).then((bytes) => initFolder({ module_or_path: bytes }));
  await loading;
  const [sceneFileLimit, fileLimit] = limits();
  if (sceneFileLimit === undefined || fileLimit === undefined) throw new Error('the folder format names no limits');
  return {
    sceneFile: SCENE_FILE,
    sceneFileLimit,
    fileLimit,
    names: (sceneFile: Uint8Array): string[] => folder_names(sceneFile),
    load(files: Map<string, Uint8Array | Unusable>): FolderReading {
      const given = new FolderFiles();
      try {
        for (const [path, file] of files) {
          if (file instanceof Uint8Array) given.file(path, file);
          else given.unusable(path, file.kind, file.kind === 'too-long' ? file.length : 0);
        }
        const read = folder_load(given);
        try {
          const { manifest, name } = read;
          const reading: FolderReading = { files: read.files, errors: read.errors, entities: read.entities };
          if (manifest !== undefined && name !== undefined) Object.assign(reading, { manifest, name });
          return reading;
        } finally {
          read.free();
        }
      } finally {
        given.free();
      }
    },
  };
}
