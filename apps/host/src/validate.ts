// `mv-host validate <folder>`: the check a host makes of a folder before it serves it, made once for a
// folder nobody hosts, and its one verdict printed. It reads the folder as a host reads it
// (`readFolder` of `packages/engine/systems/HostBlock.ts`, through the source of `./folder.ts`, by the format of
// `./format.ts`) and checks it as a host checks it (`./check.ts`), so what passes here is served and
// what is served passed here.
//
// WHAT IT PRINTS, on standard output, and the status it ends with:
//
//     outside: ok                                                                      status 0
//       1071 of 65535 vertices, 800 of 32768 triangles, 14 of 500 ms
//       reaches 5.04 x 2.5 x 5.04 m of its 6 x 3 x 6 m box
//       Compressed exterior uses 213 of 16384 bytes.
//     program: 6 files, 1429 bytes; main.js exports outside
//
//     outside: none                                                                    status 0
//       main.js exports no outside: the block has no look from the street
//     program: 1 file, 310 bytes; main.js exports init
//       this check runs the outside alone: init, enter, frame and leave were not run
//
//     outside: FAILED while running (not-finite)                                       status 1
//       parts/lamp.js:4:8: cylinder(): each coordinate and dimension must be a finite number
//
//     outside: REFUSED after building (mesh-outside)                                   status 1
//       shape 7 (box) is 2.0000 m beyond the high face of the block's box along y
//
//     parts/lamp.js: there is no such file in the folder                               status 2
//
// A program written for an older version of the contract, or that does not say for which, gets one more
// line, `note: `, that says where to read what has changed. It changes no verdict.
//
// Status 2 is a folder that cannot be used as it lies there: one line for each thing wrong, each
// beginning with the file it is about (`block.json` for what block.json itself says). No line of its
// program was run. After any verdict that ran the program, what the program logged follows, at most a
// hundred lines, each as `  log: `, `  warn: ` or `  error: ` and the text, with every control character
// in it written as an escape.
//
// A check that could not be made is no verdict: it is said on standard error and the status is 4. That
// is what every call gives where the system cannot report process memory: see `./check.ts`.

import { readFile } from 'node:fs/promises';

import { compressExterior, exteriorReport } from '../../../packages/engine/extras/block/ExteriorDetail.ts';
import { apiNote } from '../../../packages/engine/extras/host/HostFolder.ts';
import { initSync, limits } from '../../../packages/engine/wasm/mv_mesh_web.js';

import { notPassed, printable, startCheck } from './check.ts';
import type { OutsideResult } from './check.ts';
import { realFolder } from './control.ts';
import { engineImports } from './engine.ts';
import { messageOf } from './errors.ts';
import { createFolderSource } from './folder.ts';
import { loadFormat } from './format.ts';
import type { FolderReading } from './types.ts';

/** The module that holds the rule's numbers, beside its bindings. */
const MESH_MODULE = new URL('../../../packages/engine/wasm/mv_mesh_web_bg.wasm', import.meta.url);

/** The status of a check that could not be made: none of 0, 1 and 2, which are verdicts. */
export const UNMADE_STATUS = 4;

/** What the levels of a program's log are called. */
const LEVELS = ['log', 'warn', 'error'];

/** A number of metres as a person reads it: at most two places after the point, and no zeros at its end. */
function metres(value: number): string {
  return String(Number(value.toFixed(2)));
}

/** How many of something, with the word for it. */
function counted(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

/** The lines a result is printed as, for a reading that loaded: the head of this file shows each form. */
export function report(
  reading: FolderReading,
  bytes: number,
  result: OutsideResult,
  most: { vertices: number; triangles: number; ms: number },
  compressedBytes?: number | null,
): string[] {
  const { verdict } = result;
  const main = reading.main ?? '';
  const lines: string[] = [];
  const wrong = notPassed(verdict, compressedBytes);
  if (wrong) {
    lines.push(wrong.verdict, `  ${wrong.reason}`);
  } else {
    if (verdict.is === 'drawn') {
      const [lowX = 0, lowY = 0, lowZ = 0, highX = 0, highY = 0, highZ = 0] = verdict.reach;
      const [x, y, z] = reading.size ?? [0, 0, 0];
      lines.push(
        'outside: ok',
        `  ${verdict.vertices} of ${most.vertices} vertices, ${verdict.triangles} of ${most.triangles} triangles, ${Math.ceil(result.ms)} of ${most.ms} ms`,
        `  reaches ${metres(highX - lowX)} x ${metres(highY - lowY)} x ${metres(highZ - lowZ)} m of its ${x} x ${y} x ${z} m box`,
      );
      const detail = exteriorReport(compressedBytes);
      if (detail) lines.push(`  ${detail.text}`);
    } else {
      lines.push('outside: none', `  ${main} exports no outside: the block has no look from the street`);
    }
    const exports = [verdict.is === 'drawn' ? 'outside' : undefined, result.inside ? 'init' : undefined].filter(Boolean);
    lines.push(`program: ${counted(reading.files.length, 'file')}, ${counted(bytes, 'byte')}; ${main} exports ${exports.join(' and ')}`);
    lines.push(
      result.inside
        ? '  this check runs the outside alone: init, enter, frame and leave were not run'
        : `  ${main} exports no init: the block has no inside`,
    );
  }
  // What a program logs is a stranger's text: it is printed so that it stays on its line.
  for (const [level, text] of result.log) lines.push(`  ${LEVELS[level] ?? 'log'}: ${printable(text)}`);
  return lines;
}

/**
 * Carries out `mv-host validate` on `folder` and gives the status to exit with. `out` and `err` write
 * one line each to standard output and standard error. It throws a `Refusal` with status 2 for a path
 * that is no folder. `check` is what starts the check: `startCheck` unless a test gives its own.
 */
export async function validateFolder(
  folder: string,
  out: (line: string) => void,
  err: (line: string) => void,
  check: typeof startCheck = startCheck,
): Promise<number> {
  const real = await realFolder(folder);
  const format = await loadFormat();
  engineImports();
  const { readFolder, bytesOf } = await import('../../../packages/engine/systems/HostBlock.ts');
  const { files } = await readFolder(createFolderSource(real), format);
  const reading = format.load(files);
  if (reading.errors.length > 0 || reading.manifest === undefined) {
    for (const line of reading.errors.length > 0 ? reading.errors : [`${format.blockFile}: gave no manifest`]) out(line);
    return 2;
  }
  const program = bytesOf(reading, files);
  let result: OutsideResult;
  try {
    result = await (await check(reading, program)).done;
  } catch (error) {
    err(`mv-host: the check could not be made: ${messageOf(error)}`);
    return UNMADE_STATUS;
  }
  initSync({ module: await readFile(MESH_MODULE) });
  const rule = limits();
  const most = { vertices: rule.maxMeshVertices, triangles: rule.maxMeshTriangles, ms: rule.hostOutsideMs };
  rule.free();
  const bytes = [...program.values()].reduce((sum, file) => sum + file.length, 0);
  const detail = result.verdict.is === 'drawn' ? await compressExterior(result.verdict.raw) : undefined;
  for (const line of report(reading, bytes, result, most, detail?.compressedBytes)) out(line);
  const note = apiNote(reading.api);
  if (note !== undefined) out(`note: ${note}`);
  return notPassed(result.verdict, detail?.compressedBytes) ? 1 : 0;
}
