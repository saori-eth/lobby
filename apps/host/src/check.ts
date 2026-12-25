// The check a host makes of its folder before it serves it: the program's `outside`, run once.
//
// A block's program is a stranger's code as far as the machine that hosts it goes: its author may be an
// agent, and the host holds a key. So no line of it runs in this process. The engine runs it
// (`packages/engine/sandbox/hostside/OutsideCheck.ts`) in a child process that may read no file, open no
// connection and start no program, kills the child when it has answered or its time is up, and holds
// the mesh that comes back to the rule every visitor holds it to, with a host's stricter limits. This
// file hands a reading of the folder to that check and puts its answer into the words a host says.
//
// THE WORDS. A reading that passes is the counts of what was drawn, or the word that nothing is drawn.
// One that does not pass is one line:
//
//     outside: FAILED while running (<kind>): <file>:<line>:<column>: <message>
//     outside: REFUSED after building (<code>): <message>
//
// FAILED: the program did not run to the end of `outside`. `<kind>` is a `FailureKind` of the contract
// (`packages/engine/program.d.ts`). Two of them are said by this check alone, of a child that was ended: `memory`
// (it held more memory than a program's child may) and `ended` (it ended by itself, or wrote what no
// program's runtime writes). The place is as much of file, line and column as is known. REFUSED: a mesh
// was drawn and broke the mesh rule or the compressed size limit (`exterior-size`), or something is wrong
// with a sheet it is painted with (`sheet`).
//
// Everything in a FAILED line but its first three words comes out of the child, where the program runs
// beside the runtime that reports on it, so none of it is believed to be what it should: a kind that is
// not a word of small letters and hyphens is written `ended`, and a file and a message are written with
// every control character as an escape (`printable`), so that a line stays one line and a terminal that
// shows it is told nothing by the program.
//
// A check that could not be made is no verdict, and says nothing about the folder: the child could not be
// started or was not ready in time, or the check was stopped. The check's promise then fails, a host
// serves nothing on the strength of it, and asks again a little later. That is also what happens on
// every reading where the OS cannot report process memory. No unmonitored program runs.

import { exteriorReport } from '../../../packages/engine/extras/block/ExteriorReport.ts';
import { apiNote } from '../../../packages/engine/extras/host/HostFolder.ts';
import { outsideCheck } from './engine.ts';
import type { Checked, FolderCheck, FolderReading } from './types.ts';

/** What the engine's check found of one program: see `OutsideResult` in `packages/engine/sandbox/hostside/OutsideCheck.ts`. */
export type OutsideResult = import('../../../packages/engine/sandbox/hostside/OutsideCheck.ts').OutsideResult;
type OutsideVerdict = import('../../../packages/engine/sandbox/hostside/OutsideCheck.ts').OutsideVerdict;
type RunningCheck = import('../../../packages/engine/sandbox/hostside/OutsideCheck.ts').RunningCheck;
/** The drawing a host publishes of an outside that was drawn, or why there is none. */
export type Compression = import('../../../packages/engine/extras/block/ExteriorDetail.ts').Compression;

/** Packs what was drawn, if anything was, as it is published. */
export async function drawingOf({ verdict }: OutsideResult): Promise<Compression | undefined> {
  if (verdict.is !== 'drawn') return undefined;
  const { compressExterior } = await import('../../../packages/engine/extras/block/ExteriorDetail.ts');
  return compressExterior(verdict.raw);
}
/** What a test may change of a check: see `OutsideSettings` there. The command line changes nothing of it. */
export type CheckSettings = import('../../../packages/engine/sandbox/hostside/OutsideCheck.ts').OutsideSettings;

/** The 32 bytes a manifest's name in hex stands for. */
function nameBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

/**
 * Starts the check of a reading that loaded, on the bytes that were read. `done` gives what was found, or
 * fails if the check could not be made; `stop` ends it now. The child is handed the program's files, the
 * block's size and the manifest's name, and nothing else of the host: no key, no folder's path, no
 * environment. `settings` is for tests.
 */
export async function startCheck(
  reading: FolderReading,
  files: ReadonlyMap<string, Uint8Array>,
  settings: CheckSettings = {},
): Promise<RunningCheck> {
  const { checkOutside } = await outsideCheck();
  if (reading.main === undefined || reading.size === undefined || reading.name === undefined) {
    throw new Error('a folder that did not load cannot be checked');
  }
  return checkOutside({ main: reading.main, files: [...files], size: reading.size, name: nameBytes(reading.name) }, settings);
}

/** What a kind of failure looks like: a word of small letters and hyphens, as every `FailureKind` is. */
const A_KIND = /^[a-z][a-z-]{0,31}$/;

/**
 * A stranger's text as it may be printed: every control character, and the two characters that break a
 * line without being one, written as an escape, a line break as `\n`. What comes back holds no line
 * break and nothing a terminal acts on.
 */
export function printable(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (character) =>
    character === '\n' ? '\\n' : `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Where a failure is, as much as is known, with `: ` after it, or nothing. */
function place(found: { file?: string; line?: number; column?: number }): string {
  if (found.file === undefined) return '';
  const file = printable(found.file);
  if (found.line === undefined) return `${file}: `;
  return `${file}:${found.line}${found.column === undefined ? '' : `:${found.column}`}: `;
}

/**
 * A verdict that does not pass, as the two parts a host and `mv-host validate` both say: the verdict with
 * its kind or code in brackets, and the reason. `undefined` for a verdict that passes.
 */
export function notPassed(verdict: OutsideVerdict, drawing?: Compression): { verdict: string; reason: string } | undefined {
  if (verdict.is === 'failed') {
    const kind = A_KIND.test(verdict.kind) ? verdict.kind : 'ended';
    return { verdict: `outside: FAILED while running (${kind})`, reason: `${place(verdict)}${printable(verdict.message)}` };
  }
  if (verdict.is === 'refused') {
    return { verdict: `outside: REFUSED after building (${verdict.code})`, reason: verdict.message };
  }
  if (drawing?.wrong !== undefined) return { verdict: 'outside: REFUSED after building (sheet)', reason: printable(drawing.wrong) };
  const detail = exteriorReport(drawing?.compressedBytes);
  if (detail?.refused) return { verdict: 'outside: REFUSED after building (exterior-size)', reason: detail.text };
  return undefined;
}

/** What a host is told of a check that was made: no line, what was drawn and whether the program has an inside, or the one line that says why not. */
export function checkedOf(result: OutsideResult, drawing?: Compression): Checked {
  const { verdict } = result;
  const wrong = notPassed(verdict, drawing);
  if (wrong) return { errors: [`${wrong.verdict}: ${wrong.reason}`] };
  // Whether the program has an inside is its own word, heard in the same run: a host runs the host half only of one that has.
  if (verdict.is !== 'drawn') return { errors: [], outside: null, inside: result.inside };
  return {
    errors: [],
    outside: { vertices: verdict.vertices, triangles: verdict.triangles, ms: result.ms, reach: [...verdict.reach] },
    inside: result.inside,
  };
}

/** A host's check, and how the host ends it when it stops. */
export type HostCheck = FolderCheck & {
  /**
   * Ends the check that is under way, if one is, with its child, and has every later call fail without
   * starting anything. The promise is done once nothing of a check is left. A second call does the same.
   */
  stop(): Promise<void>;
};

/**
 * The check a host hands its world: every call checks the reading it is given, on the bytes it is given,
 * and nothing else of the folder. Its promise gives no line and the outside for a reading that passes, and
 * the one line of the head of this file for one that does not. It fails if the check could not be made,
 * with an error that says why in one sentence without its first word's capital, to be read after `the
 * check could not be made: `. `settings` is for tests.
 */
export function createCheck(settings: CheckSettings = {}): HostCheck {
  /** The checks under way. A host makes one at a time, and whoever else calls may make more. */
  const running = new Set<RunningCheck>();
  let stopped = false;
  const check = async (reading: FolderReading, files: ReadonlyMap<string, Uint8Array>): Promise<Checked> => {
    if (stopped) throw new Error('the host is stopping');
    const one = await startCheck(reading, files, settings);
    running.add(one);
    // A host that stopped while the check was being started does not wait for it.
    if (stopped) one.stop();
    try {
      const result = await one.done;
      const detail = await drawingOf(result);
      const checked = checkedOf(result, detail);
      // What is wrong may well be that the contract has changed since the program was written.
      const note = apiNote(reading.api);
      if (checked.errors.length > 0 && note !== undefined) checked.errors.push(note);
      if (result.verdict.is === 'drawn' && checked.outside && detail) {
        const { decodeShapes } = await import('../../../packages/engine/extras/block/ExteriorShapes.ts');
        const { pack } = await import('../../../packages/engine/extras/block/FacadePreview.ts');
        checked.outside.compressedBytes = detail.compressedBytes;
        checked.exterior = detail.exterior;
        checked.facade = pack(decodeShapes(result.verdict.raw, reading.size![1]), reading.size!);
      }
      return checked;
    } finally {
      running.delete(one);
    }
  };
  const stop = async (): Promise<void> => {
    stopped = true;
    const ends = [...running].map((one) => one.done.then(
      () => {},
      () => {},
    ));
    for (const one of running) one.stop();
    await Promise.all(ends);
  };
  return Object.assign(check, { stop });
}
