// Which blocks have a program, for now: the dev world's home blocks, and no others.
//
// The street is trusted content of the dev world itself. Its program is a file of this repository
// (dev/blocks/street/program.js) that the page imports and runs as its own code, with the page's
// renderer in its hands. That is only right because it is ours: nothing a host sends is ever run this
// way. A stranger's program comes through the sandbox instead, and what the page then holds is its own
// mirror of that program's scene, behind the same `Interior` (see ./interior).
//
// The other home blocks (the rave, Mulholland, the penthouse, the rainforest) come through that
// sandbox: the files of the block's folder that make up its sandboxed program (main.js and what it
// imports) are read as text and run behind the wall (./runtime/program), in the block's own box and not
// turned by the page. With `?sandboxed` in the page's address the street comes through it too, to be
// compared with the trusted one; that program turns itself.
//
// The files still come from this repository, through the dev server, and not from the block's host;
// which block has a program is this table and not something its host says.
//
// It exists in development builds only. In a production build the table is empty and no program is
// part of what is built.

import type { BlockInfo } from './blocks';
import type { Program, ProgramSource } from './interior';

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

/** The street, from this file. */
const STREET = '../../../dev/blocks/street/program.js';

/**
 * How the street is turned in its block's box, in quarter turns to the left as seen from above.
 * Three of them put the street's east end, where its entry is, in the box's south wall: the wall beside
 * where the page starts. The box (MV_DEV_HOMES in scripts/dev.sh) is the street's extent turned this
 * way, 19 m wide and 24 m deep, and what is seen of the street from outside is turned by the same number
 * (dev/blocks/street/scene.json).
 */
const STREET_TURNS = 3;

/**
 * The program in a folder under dev/blocks as a program behind the wall, for a block: its host keeps
 * the sandbox, its owner the crash guard's mark, and its box is the program's frame. The files are the
 * folder's .js files but the block's outside and the trusted program, as the check page reads them
 * (./runtime-check). A file that is a link is read as what it leads to, under its own name.
 */
function sandboxed(name: string): (block: BlockInfo) => Promise<Program> {
  return async (block) => {
    const folder = `../../../dev/blocks/${name}/`;
    const sources = import.meta.glob<string>('../../../dev/blocks/*/*.js', { query: '?raw', import: 'default' });
    const paths = Object.keys(sources).filter((path) => path.startsWith(folder) && !['exterior.js', 'program.js'].includes(path.slice(folder.length)));
    if (!paths.includes(`${folder}main.js`)) throw new Error(`dev/blocks/${name}/main.js is not there`);
    const files = await Promise.all(paths.map(async (path): Promise<[string, Uint8Array]> => [path.slice(folder.length), new TextEncoder().encode(await sources[path]())]));
    const { sandboxedProgram } = await import('./runtime/program');
    return sandboxedProgram({ main: 'main.js', files }, block.host, block.owner, [block.size.x, block.size.y, block.size.z]);
  };
}

function devPrograms(): Map<string, ProgramSource> {
  const everySandboxed = new URLSearchParams(location.search).has('sandboxed');
  // Every trusted program under dev/blocks, each loaded when it is first asked for. Named this way,
  // and not by one plain import, the street's file may be missing without the page failing to load:
  // the panel then says so when the street is visited.
  const found = import.meta.glob<Program>('../../../dev/blocks/*/program.js');
  const street = found[STREET] ?? (() => Promise.reject(new Error('dev/blocks/street/program.js is not there')));
  return new Map(
    Object.entries(HOMES).map(([owner, name]): [string, ProgramSource] => [
      owner,
      name === 'street' && !everySandboxed ? { load: street, turns: STREET_TURNS } : { load: sandboxed(name), turns: 0 },
    ]),
  );
}

const PROGRAMS: ReadonlyMap<string, ProgramSource> = import.meta.env.DEV ? devPrograms() : new Map();

/** How the program of this identity's block is got, if its block has one. */
export function programOf(owner: string): ProgramSource | undefined {
  return PROGRAMS.get(owner);
}
