// Where the browser suites of this folder load their pages from.
//
// programs.mjs and the suites of ./runtime each drive a browser against a dev server that serves
// apps/web of the tree under test, and start none themselves. That server is named in MV_WEB_URL
// and in nothing else. There is no default: the dev world's server answers on a developer's machine
// too, and it serves another tree, so a suite that fell back to it would test code that is not the
// code it was started from, and pass or fail for that.
//
// `webUrl()` gives the address with a slash at its end. It ends the process with status 2, and a
// line that says what to do, when the variable is not set, when nothing answers there, and when the
// server there says that it serves another tree. A dev server says so by itself: it names the files
// it serves from outside its root by their whole path (`/@fs/...`), and the page's entry loads the
// engine that way. A server that names no such path (one that serves a built page) is taken at its
// word.

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The tree these suites belong to: the folder that holds `apps` and `engine`. */
export const TREE = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
/** The file of the page that is asked for, to see which tree the server serves: it imports the engine. */
const ENTRY = 'src/main.ts';
/** How long the server has to answer that one request. */
const ANSWER_MS = 30_000;
/** The status a suite ends with when it was not run at all. */
export const NOT_RUN = 2;

/** The trees a served file names: every path before `/engine/` among its `/@fs/` imports. */
export function treesNamed(text) {
  return [...new Set([...text.matchAll(/\/@fs(\/[^"'?\s]*?)\/engine\//g)].map((found) => found[1]))];
}

function refuse(why) {
  console.error(`not run: ${why}`);
  process.exit(NOT_RUN);
}

/** The address of the dev server of this tree, ending in a slash. Ends the process if there is none (the top of this file). */
export async function webUrl() {
  const given = process.env.MV_WEB_URL;
  if (!given) {
    refuse('MV_WEB_URL is not set. This suite loads its pages from a dev server of the tree it tests and starts none itself: start one '
      + '(cd apps/web && MV_DEV_WEB_PORT=<port> node node_modules/vite/bin/vite.js) and name it, as in MV_WEB_URL=http://127.0.0.1:<port>/. '
      + 'There is no default, since the dev world\'s server serves another tree.');
  }
  const base = given.endsWith('/') ? given : `${given}/`;
  let text = '';
  try {
    const answer = await fetch(`${base}${ENTRY}`, { signal: AbortSignal.timeout(ANSWER_MS) });
    text = answer.ok ? await answer.text() : '';
  } catch (error) {
    refuse(`nothing answers at MV_WEB_URL (${base}): ${String(error?.cause?.message ?? error?.message ?? error)}`);
  }
  const other = treesNamed(text).find((tree) => tree !== TREE.replaceAll('\\', '/'));
  if (other !== undefined) refuse(`the server at MV_WEB_URL (${base}) serves ${other}, and this suite belongs to ${TREE}: it would test another tree's code.`);
  return base;
}
