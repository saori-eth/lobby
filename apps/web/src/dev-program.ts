// Which blocks have a program: a table of the development build, which names the dev world's home
// blocks and no others.
//
// A program runs behind the wall (mv-engine/sandbox/program) and nowhere else. Its files are the files of the
// block's folder under dev/blocks that make up its program: main.js and what it imports. The page reads
// them as text from this repository, through the dev server, and hands that text to the sandbox. It
// imports none of them and evaluates none of them itself.
//
// The block's host does not deliver the program yet, and which block has one is this table and not
// something its host says.
//
// A production build has an empty table and holds no program.

import type { BlockInfo } from 'mv-engine/systems/Blocks';
import type { Program, ProgramSource } from 'mv-engine/systems/Interiors';

/**
 * The home blocks' hosts, by identity, and the folder under dev/blocks each serves. They are the bots
 * scripts/dev.sh starts with a seed of their own each (MV_DEV_HOMES, seeds 7001 to 7005 in this order),
 * so that each is the same identity every time.
 */
const HOMES: Record<string, string> = {
  bc945f51cee67ffd56ac26768dfb92eb8f8890324c2f1233b050c11cb4ff83a0: 'street',
  b17f951e28e526bf50d3f22f365fcabd2054c1982cfcc00747fde92828243f4b: 'rave',
  '8df656cff4b08de8d3e34ffdf6b6711535ba6ca83fe9c0a13e82b34eaa4218f1': 'mulholland',
  '1455871f5c9b166aea11eb9f0cf70c7cd7a9b2bfc5714ea4751016f61579aac6': 'penthouse',
  b312c7e0c1d8e787754c4e552f4d6a343039cd4f9bd80e8b0bcc3e1296f1dd31: 'rainforest',
};

/**
 * The program in a folder under dev/blocks as a program behind the wall, for a block: its host keeps
 * the sandbox, its owner the crash guard's mark, and its box is the program's frame. The files are the
 * folder's .js files as the check page reads them (./runtime-check): all but exterior.js, which is the
 * block's outside, and program.js, which is what the stand-alone preview (dev/blocks/preview.html)
 * shows a block with. A file that is a link is read as what it leads to, under its own name.
 */
function sandboxed(name: string): (block: BlockInfo) => Promise<Program> {
  return async (block) => {
    const folder = `../../../dev/blocks/${name}/`;
    const sources = import.meta.glob<string>('../../../dev/blocks/*/*.js', { query: '?raw', import: 'default' });
    const paths = Object.keys(sources).filter((path) => path.startsWith(folder) && !['exterior.js', 'program.js'].includes(path.slice(folder.length)));
    if (!paths.includes(`${folder}main.js`)) throw new Error(`dev/blocks/${name}/main.js is not there`);
    const files = await Promise.all(paths.map(async (path): Promise<[string, Uint8Array]> => [path.slice(folder.length), new TextEncoder().encode(await sources[path]())]));
    const { sandboxedProgram } = await import('mv-engine/sandbox/program');
    return sandboxedProgram({ main: 'main.js', files }, block.host, block.owner, [block.size.x, block.size.y, block.size.z]);
  };
}

function devPrograms(): Map<string, ProgramSource> {
  return new Map(Object.entries(HOMES).map(([owner, name]): [string, ProgramSource] => [owner, { load: sandboxed(name) }]));
}

const PROGRAMS: ReadonlyMap<string, ProgramSource> = import.meta.env.DEV ? devPrograms() : new Map();

/** How the program of this identity's block is got, if its block has one. */
export function programOf(owner: string): ProgramSource | undefined {
  return PROGRAMS.get(owner);
}
