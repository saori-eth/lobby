// The world file: which nodes a world has, and where its page is. Every node, host and page of a world must
// hold the same list, so all of them read it from one file, `world.json` at the top of the repository:
//
//     { "page": "https://world.example/", "nodes": [{ "id": "<64 hex digits>", "url": "wss://node.example" }] }
//
// `page` is left out where the world has no public page. Then everybody's own computer serves it.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { nodeAddress, nodeList } from './args.ts';
import type { NodeAddress } from './args.ts';
import { Refusal, codeOf, messageOf } from './errors.ts';

/** The repository's own world file, wherever the command is called from. */
export const WORLD_FILE: string = fileURLToPath(new URL('../../../world.json', import.meta.url));

/** The address of the page as whoever visits serves it to themselves (docs/visit.md). */
export const LOCAL_PAGE = 'http://localhost:7701/';

/** What a world file says. */
export interface WorldFile {
  /** The address of the world's page, or `LOCAL_PAGE`. */
  page: string;
  /** The world's whole list of nodes. */
  nodes: NodeAddress[];
}

/** Reads the world file at `path`. It throws a `Refusal` with status 2 for one that is not in order or lists no node. */
export async function readWorld(path: string): Promise<WorldFile> {
  const where = `the world file ${path}`;
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new Refusal(`${where} cannot be read (${codeOf(error)})`);
  }
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (error) {
    throw new Refusal(`${where} is not JSON: ${messageOf(error)}`);
  }
  const { page = LOCAL_PAGE, nodes } = (typeof file === 'object' && file !== null ? file : {}) as Record<string, unknown>;
  if (!Array.isArray(nodes)) throw new Refusal(`${where} has no list "nodes"`);
  const list = nodes.map((node: unknown, index) => {
    const { id, url } = (node ?? {}) as Record<string, unknown>;
    return nodeAddress(String(id), String(url), `${where}, node ${index + 1}`);
  });
  if (list.length === 0) {
    throw new Refusal(
      `${where} lists no node, so there is nobody to ask for ground: write the world's nodes into it, name another file with --world <file>, or give each node with --node <id>@<ws url>`,
    );
  }
  if (typeof page !== 'string' || !/^https?:\/\/[^/]/.test(page) || !URL.canParse(page)) {
    throw new Refusal(`${where}: "page" is an address that starts with https:// or http://`);
  }
  return { nodes: nodeList(list, where), page: new URL(page).href };
}
