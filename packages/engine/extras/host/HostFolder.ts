// What the folder of a block means: its block.json and the files beside it, as one program.
//
// A host serves a folder. The `HostBlock` system (../../systems/HostBlock.ts) reads the files and understands
// none of them: it asks a `FolderFormat` which files the folder's one fixed file names and what they
// all amount to. This file is that format for the folder of a block. It reads nothing itself, touches
// no file system and no clock, and what it gives depends on the bytes alone, so it runs wherever a
// world runs.
//
// THE FOLDER. A folder holds a file named block.json and the files it names:
//
//     { "size": [6, 4, 6], "main": "main.js", "files": ["lantern.js", "main.js"] }
//
// - `size` is needed: the block's box along x, y (up) and z, three whole numbers of metres. Each is at
//   least 1; x and z are at most MAX_SIDE_M and y at most what `mostHeight` gives for them.
// - `main` is the path of the file that is run. It is DEFAULT_MAIN if left out.
// - `files` is every file of the program, as a list of 1 to MAX_FILES paths, the main file among them
//   and none of them twice. It is the main file alone if left out.
// - `api` is the version of the contract the program was written for (`PROGRAM_API`). It may be left out.
//   A folder with an older one or none is still read and checked, and its author is told (`apiNote`). One
//   with a newer one is refused: this copy of the engine does not know what it asks for.
// - `sleeps` is true for a program whose host half may be stopped while nobody is at the block, and is started
//   again for the next who comes (../../systems/HostPrograms.ts). It is false if left out.
// - Any other member is refused, by its name.
// - No file of the program is one of GUIDE_FILES, which whatever hosts the folder writes there for whoever
//   builds in it (`guideFiles`): they are never served.
// - block.json itself is one of the program's files, packed with the rest whether `files` names it or
//   not, when its `api` is newer than API_UNSAID: so every copy of the program, at every visitor and at
//   the host, reads the same `api` from it (`programApi` of ../../sandbox/wire), for whatever a later
//   version does differently. A block that says API_UNSAID or none is packed as `files` says, and every
//   copy takes it for API_UNSAID.
// - A path uses `/`, starts in the folder and stays in it: it is not empty, holds no `\`, no `:` and no
//   control character, has no part that is empty, `.` or `..` (so it neither starts nor ends with `/`),
//   and is at most MAX_PATH_BYTES bytes of UTF-8. This is the rule a manifest holds its paths to
//   (`mv_proto::program_path_allowed`), checked here first so that a path that breaks it is never
//   handed to whoever reads the folder.
// - A file is 1 to MAX_FILE_BYTES bytes long, and the files are at most MAX_PROGRAM_BYTES together.
//   Two files with the same bytes count twice here, though they are one blob of the manifest: the
//   folder's own size is what a person can see and what bounds the reading.
//
// What became of the folder is a `FolderReading`: the program packed as a manifest, with its name, or
// one line for each thing that is wrong. A line begins with the file it is about and `: `, which is
// `block.json` for everything the block file itself says and the file's own path for a file that
// cannot be used. Everything wrong is said at once, so that one reading shows an author all of it.
//
// The manifest is made by `packProgram` of ../../wasm/mv_client_web, which whoever makes the format hands
// in (a host in Node loads it from a file, a page fetches it). It is asked only with what passed the
// rules above. That matters for `size`: the packing takes numbers of 16 bits and cuts what it is given
// to fit without a word, so the three whole numbers in range are established here.

import type { FolderFormat, FolderReading, Unusable } from '../../systems/HostBlock';

/**
 * The version of the contract every copy of a program takes it for when none of its files says one:
 * `DEFAULT_API` of ../../sandbox/wire, which this file does not import, as a host's own type check knows
 * nothing of a page. A block whose api is newer has its block.json packed with its program.
 */
export const API_UNSAID = 1;

/**
 * The version of the contract between a program and the engine (../../program.d.ts). It goes up by one when a
 * program that worked may no longer work or look as it did, inside or outside. Each version after the first has
 * a part in docs/versions.md that says what to change, and world.json has the same number in `api`, by which
 * hosts that run hear of it. What is only added does not change it. Each release names it (docs/versions.md).
 */
export const PROGRAM_API = 2;

/**
 * The newest version of the contract before versions started again at 1 with release 1. A block written before then
 * may say up to this, and is to say 1.
 */
export const API_BEFORE_RELEASE_1 = 5;

/** What the author of a program written for version `api` is to be told, in one line, or undefined if it is the one here. */
export function apiNote(api: number | undefined): string | undefined {
  if (api === PROGRAM_API) return undefined;
  const said = api === undefined ? 'does not say which version of the contract it is written for' : `is written for version ${api} of the contract`;
  return `${BLOCK_FILE} ${said}, and this is version ${PROGRAM_API}: read docs/versions.md, change the program where it says so, and set "api" to ${PROGRAM_API}`;
}

/** Why a block written for version `api`, newer than this copy knows, is refused, and what to do. */
function newerApi(api: number): string {
  const said = `it is written for version ${api} of the contract, and this copy knows ${PROGRAM_API}`;
  const update = 'bring this copy up to date (git pull, or load the page again)';
  if (api > API_BEFORE_RELEASE_1) return `${said}: ${update}`;
  return `"api" is ${api} and this copy knows ${PROGRAM_API}. Made before release 1? Set "api" to 1 and save. Otherwise, ${update}.`;
}

/** The file every folder of a block has. */
export const BLOCK_FILE = 'block.json';

/**
 * The files whatever hosts a block's folder writes into it for whoever builds there, the page or `mv-host`: the guide to
 * building a block (docs/build.md) as AGENTS.md, a CLAUDE.md that points to it, and the contract. They are made by
 * `guideFiles`, written again whenever they are not what they are to be, and never served.
 */
export const GUIDE_FILES = ['AGENTS.md', 'CLAUDE.md', 'program.d.ts'] as const;

/** Whether `path` is one of GUIDE_FILES, as a folder that does not tell capitals apart may take it. */
const isGuide = (path: string): boolean => GUIDE_FILES.some((name) => name.toLowerCase() === path.toLowerCase());

/**
 * The guides for a block's folder (GUIDE_FILES), from the text of docs/build.md and of program.d.ts, for this version of
 * the contract and `release` (`release()` of ../../wasm/mv_client_web). Each begins with a line that says where it comes
 * from, and that it is replaced, so that nobody keeps notes in it.
 */
export function guideFiles(guide: string, contract: string, release: string): Map<string, Uint8Array> {
  const said = `Written by lobby.ws for program API ${PROGRAM_API}, release ${release}. It is replaced on every update, so keep your own notes in NOTES.md.`;
  const texts: [path: (typeof GUIDE_FILES)[number], text: string][] = [
    ['AGENTS.md', `<!-- ${said} -->\n\n${guide}`],
    ['CLAUDE.md', '<!-- Written by lobby.ws and replaced on every update: the guide is AGENTS.md. -->\n@AGENTS.md\n'],
    ['program.d.ts', `// ${said}\n\n${contract}`],
  ];
  return new Map<string, Uint8Array>(texts.map(([path, text]) => [path, new TextEncoder().encode(text)]));
}

/** The main file of a block.json that names none. */
export const DEFAULT_MAIN = 'main.js';

/**
 * The longest a block.json may be, in bytes. The longest honest one names MAX_FILES paths of
 * MAX_PATH_BYTES bytes, which with their quotes and commas are under 140 KiB; this leaves room for
 * line breaks and for characters written as escapes.
 */
export const BLOCK_FILE_LIMIT = 256 * 1024;

/** The most files a program has (`mv_proto::MAX_PROGRAM_FILES`). */
export const MAX_FILES = 1024;

/** The most bytes of a file's path, as UTF-8 (`mv_proto::MAX_PROGRAM_PATH_LEN`). */
export const MAX_PATH_BYTES = 128;

/** The most bytes of one file, which is the most a blob can have. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** The most bytes of all the files of a program together (`mv_proto::MAX_PROGRAM_LEN`). */
export const MAX_PROGRAM_BYTES = 64 * 1024 * 1024;

/**
 * The longest side of a block's box along x and z, in whole metres (`BLOCK_MAX_SIDE_M`). In the four districts around the start of the world a side is at most 60 m
 * (`BLOCK_MAX_SIDE_CENTRAL_M`), which is a rule of the ground and not of the folder.
 */
export const MAX_SIDE_M = 232;
/**
 * How tall a block may be, in whole metres (`BLOCK_MAX_HEIGHT_M`, `BLOCK_ANY_HEIGHT_M`, `BLOCK_MAX_SLENDER`): any may be
 * `ANY_HEIGHT_M`, and one that is wide enough `MAX_SLENDER` times the longer of its sides, up to `MAX_HEIGHT_M`.
 */
export const MAX_HEIGHT_M = 500, ANY_HEIGHT_M = 64, MAX_SLENDER = 10;
/** The most metres that a block of these sides may be tall (`mv_proto::most_height`). */
export const mostHeight = (width: number, depth: number): number => Math.min(MAX_HEIGHT_M, Math.max(ANY_HEIGHT_M, MAX_SLENDER * Math.max(width, depth)));

/** The members a block.json has. */
const MEMBERS = ['size', 'main', 'files', 'api', 'sleeps'];

/** What `packProgram` of ../../wasm/mv_client_web gives: the manifest's bytes and its name in hex. `free` gives its memory back. */
export interface PackedProgram {
  readonly manifest: Uint8Array;
  readonly name: string;
  free(): void;
}

/**
 * `packProgram` of ../../wasm/mv_client_web: packs a program's files as a manifest. It throws, with a
 * sentence that says what is wrong, for what a manifest cannot hold.
 */
export type PackProgram = (size: number[], main: string, paths: string[], files: Uint8Array[]) => PackedProgram;

/** What a block.json says, once it is one. */
export interface Block {
  size: [x: number, y: number, z: number];
  main: string;
  /** Every file of the program, in the order block.json lists them. */
  files: string[];
  /** The version of the contract it is written for, if it says so. */
  api?: number;
  /** Whether its host half may be stopped while nobody is at the block. Left out if it says nothing of it. */
  sleeps?: boolean;
}

const encoder = new TextEncoder();

/** A value as a line quotes it: as JSON, cut short. */
function shown(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/** Why a path may not be a file of a program, or null if it may. */
export function pathProblem(path: string): string | null {
  if (path === '') return 'is empty';
  if (path.includes('\\')) return 'holds a \\, and a path uses / alone';
  if (path.includes(':')) return 'holds a :, which no path of a program may';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(path)) return 'holds a control character';
  if (path.startsWith('/')) return 'starts with /, and a path starts in the folder';
  const parts = path.split('/');
  if (parts.includes('')) return 'has an empty part (two / in a row, or a / at its end)';
  if (parts.includes('.') || parts.includes('..')) return 'has a part that is . or .., and a path names a file in the folder plainly';
  const length = encoder.encode(path).length;
  if (length > MAX_PATH_BYTES) return `is ${length} bytes long, and a path has at most ${MAX_PATH_BYTES}`;
  return null;
}

/**
 * Reads the bytes of a block.json. Gives what it says, or one line for each thing wrong with it, each
 * beginning with `block.json: `.
 */
export function readBlockFile(bytes: Uint8Array): { block: Block } | { errors: string[] } {
  const wrong = (what: string) => ({ errors: [`${BLOCK_FILE}: ${what}`] });
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return wrong('it is not text in UTF-8');
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return wrong(`it is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    return wrong('it must hold one object, as in { "size": [6, 4, 6], "main": "main.js", "files": ["main.js"] }');
  }
  const said = json as Record<string, unknown>;
  const errors: string[] = [];
  const say = (what: string) => errors.push(`${BLOCK_FILE}: ${what}`);
  for (const key of Object.keys(said)) {
    if (!MEMBERS.includes(key)) say(`${shown(key)} is not a member a block.json has, which are "size", "main", "files", "api" and "sleeps"`);
  }

  const size = said.size;
  const most = [MAX_SIDE_M, Array.isArray(size) ? mostHeight(Number(size[0]) || 0, Number(size[2]) || 0) : 0, MAX_SIDE_M];
  const sized = Array.isArray(size) && size.length === 3 && size.every((side, axis) => typeof side === 'number' && Number.isInteger(side) && side >= 1 && side <= most[axis]!);
  if (!sized) {
    const rule = `[x, y, z] in whole metres, each at least 1, x and z at most ${MAX_SIDE_M}, and y at most ${ANY_HEIGHT_M} or ${MAX_SLENDER} times the longer of x and z, whichever is more, up to ${MAX_HEIGHT_M}`;
    say(size === undefined ? `it has no "size", which is needed: the block's box as ${rule}` : `"size" must be ${rule}, and is ${shown(size)}`);
  }

  let main = DEFAULT_MAIN;
  if (said.main !== undefined) {
    if (typeof said.main !== 'string') say(`"main" must be the path of the file that is run, and is ${shown(said.main)}`);
    else main = said.main;
  }

  let files: string[] = [main];
  if (said.files !== undefined) {
    const list = said.files;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_FILES || !list.every((path) => typeof path === 'string')) {
      say(`"files" must be a list of 1 to ${MAX_FILES} paths${Array.isArray(list) ? `, and is a list of ${list.length}${list.every((path) => typeof path === 'string') ? '' : ' that are not all text'}` : `, and is ${shown(list)}`}`);
      files = [];
    } else {
      files = list as string[];
      const twice = files.find((path, at) => files.indexOf(path) !== at);
      if (twice !== undefined) say(`"files" names ${shown(twice)} twice`);
      if (typeof said.main !== 'string' && said.main !== undefined) {
        // What is wrong with "main" is said above, and once is enough.
      } else if (!files.includes(main)) {
        say(`"files" must hold the main file, ${shown(main)}${said.main === undefined ? ', which is the main file because "main" names no other' : ''}`);
      }
    }
  }
  for (const path of new Set(files)) {
    const problem = pathProblem(path);
    if (problem !== null) say(`the path ${shown(path)} ${problem}`);
    else if (isGuide(path)) say(`"files" names ${shown(path)}, which whatever hosts the folder writes there for whoever builds in it and never serves: give the program's file another name`);
  }
  const api = said.api;
  if (api !== undefined && !(Number.isInteger(api) && (api as number) >= 1)) say(`"api" must be the version of the contract, a whole number from 1, and is ${shown(api)}`);
  else if ((api as number) > PROGRAM_API) say(newerApi(api as number));
  const sleeps = said.sleeps;
  if (sleeps !== undefined && typeof sleeps !== 'boolean') say(`"sleeps" must be true or false, and is ${shown(sleeps)}`);
  if (errors.length > 0) return { errors };
  return {
    block: {
      size: size as [number, number, number], main, files,
      ...(api === undefined ? {} : { api: api as number }),
      ...(sleeps === undefined ? {} : { sleeps: sleeps as boolean }),
    },
  };
}

/** Why a file has no bytes to give, as a line says it after the file's path. */
function whyNot(unusable: Unusable, limit: number): string {
  switch (unusable.kind) {
    case 'link':
      return 'it is a link, or lies in a folder that is one, and a link is not followed wherever it leads: put a copy in its place';
    case 'not-a-file':
      return 'it is not a plain file';
    case 'not-found':
      return 'there is no such file in the folder';
    case 'is-a-directory':
      return 'it is a folder, and not a file';
    case 'not-a-directory':
      return 'a part of its path that has to be a folder is something else';
    case 'permission-denied':
      return 'the system does not let this host read it';
    case 'unreadable':
      return 'it cannot be read';
    case 'not-read':
      return `it was not read: the files before it are more than ${MAX_PROGRAM_BYTES} bytes together already`;
    case 'too-long':
      return `it is ${unusable.length} bytes long, and may be at most ${limit}`;
  }
}

/**
 * The format of a block's folder, for a `HostBlock` to read a folder with. `pack` is `packProgram` of
 * ../../wasm/mv_client_web, loaded by whoever calls this.
 */
export function createBlockFormat(pack: PackProgram): FolderFormat {
  return {
    blockFile: BLOCK_FILE,
    blockFileLimit: BLOCK_FILE_LIMIT,
    fileLimit: MAX_FILE_BYTES,
    totalLimit: MAX_PROGRAM_BYTES,

    names(blockFile: Uint8Array): string[] {
      const read = readBlockFile(blockFile);
      return 'block' in read ? [...read.block.files] : [];
    },

    load(files: Map<string, Uint8Array | Unusable>): FolderReading {
      const blockFile = files.get(BLOCK_FILE);
      if (blockFile === undefined) return { files: [], errors: [`${BLOCK_FILE}: it was not read`] };
      if (!(blockFile instanceof Uint8Array)) return { files: [], errors: [`${BLOCK_FILE}: ${whyNot(blockFile, BLOCK_FILE_LIMIT)}`] };
      const read = readBlockFile(blockFile);
      if ('errors' in read) return { files: [], errors: read.errors };
      const { block } = read;

      const errors: string[] = [];
      const bytes: Uint8Array[] = [];
      let total = 0;
      // The block file goes with the program, also where `files` does not name it, once its api is newer than a copy takes a program for that says none.
      const packs = block.files.includes(BLOCK_FILE) || (block.api ?? API_UNSAID) <= API_UNSAID ? block.files : [...block.files, BLOCK_FILE];
      for (const path of packs) {
        const file = files.get(path);
        if (file === undefined) errors.push(`${path}: it was not read`);
        else if (!(file instanceof Uint8Array)) errors.push(`${path}: ${whyNot(file, MAX_FILE_BYTES)}`);
        else if (file.length === 0) errors.push(`${path}: the file has 0 bytes, and a file of a program has 1 to ${MAX_FILE_BYTES}`);
        else {
          bytes.push(file);
          total += file.length;
        }
      }
      if (total > MAX_PROGRAM_BYTES) errors.push(`${BLOCK_FILE}: the files it names are ${total} bytes together${bytes.length < packs.length ? ' as far as they were read' : ''}, and a program has at most ${MAX_PROGRAM_BYTES}`);
      if (errors.length > 0) return { files: block.files, errors };

      let packed: PackedProgram;
      try {
        packed = pack([...block.size], block.main, packs, bytes);
      } catch (error) {
        // The packing's own sentence. It begins with a path where one file is at fault; anything else is about the folder as block.json describes it.
        const said = error instanceof Error ? error.message : String(error);
        const named = packs.some((path) => said.startsWith(`${path}: `));
        return { files: block.files, errors: [named ? said : `${BLOCK_FILE}: ${said}`] };
      }
      try {
        return { files: packs, errors: [], manifest: packed.manifest, name: packed.name, size: [...block.size], main: block.main, ...(block.api === undefined ? {} : { api: block.api }), ...(block.sleeps ? { sleeps: true } : {}) };
      } finally {
        packed.free();
      }
    },
  };
}
