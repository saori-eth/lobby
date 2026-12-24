// Has Node take the engine's sources as they are, and `three` from where the engine has it. Whoever runs a tool of this folder imports it first.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import '../../packages/engine/tests/resolve-ts.mjs';

const ENGINE = new URL('../../packages/engine/World.ts', import.meta.url).href;
registerHooks({ resolve: (name, context, next) => next(name, name === 'three' ? { ...context, parentURL: ENGINE } : context) });
globalThis.location ??= { search: '' };

/** What sculpts were made into, so that one that has not changed is there at once: the last few of them, each under what its file and the tools say. */
const KEPT = process.env.MV_SCULPTS ?? join(import.meta.dirname, '../../apps/web/node_modules/.cache/mount-sculpts'), FEW = 6;
/** Its numbers, one list after the other. */
const LISTS = [['at', Float32Array], ['normal', Float32Array], ['index', Uint32Array], ['dye', Uint32Array]];

function kept(key) {
  try {
    const file = join(KEPT, key), all = readFileSync(file), size = all.readUInt32LE(0), { parts, triangles, rider } = JSON.parse(all.toString('utf8', 4, 4 + size)), now = new Date();
    let from = 4 + size;
    const next = (count, Kind) => { const some = new Kind(all.buffer.slice(all.byteOffset + from, all.byteOffset + (from += count * 4))); return some; };
    const made = parts.map(({ name, finish, counts }) => { const [at, normal, index, dye] = LISTS.map(([, Kind], i) => Array.from(next(counts[i], Kind))); return { name, finish, form: { at, normal, index }, dye }; });
    utimesSync(file, now, now);
    return { parts: made, triangles, rider };
  } catch { return undefined; }
}
function keep(key, { parts, triangles, rider }) {
  try {
    const lists = parts.map(({ form, dye }) => LISTS.map(([name, Kind]) => Buffer.from(Kind.from(form[name] ?? dye).buffer))), head = Buffer.from(JSON.stringify({ parts: parts.map(({ name, finish }, i) => ({ name, finish, counts: lists[i].map(({ length }) => length / 4) })), triangles, rider })), size = Buffer.alloc(4);
    size.writeUInt32LE(head.length);
    mkdirSync(KEPT, { recursive: true });
    // Whoever looks at the same time finds all of it or nothing.
    writeFileSync(join(KEPT, `${key}.${process.pid}`), Buffer.concat([size, head, ...lists.flat()]));
    renameSync(join(KEPT, `${key}.${process.pid}`), join(KEPT, key));
    const old = readdirSync(KEPT).map((name) => [name, statSync(join(KEPT, name)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(FEW);
    for (const [name] of old) rmSync(join(KEPT, name), { force: true });
  } catch { /* It is built again the next time. */ }
}

/** What the sculpt in a file is made of, and the rider that it tells of. What is wrong with it is told with the line it is on. */
export async function readSculpt(file) {
  const { sculpted } = await import('./sculpt.ts'), path = resolve(file), url = pathToFileURL(path).href, text = readFileSync(path, 'utf8');
  // One that takes something from another file may change without a change to its own.
  const alone = !/\bimport\b|\brequire\b/.test(text), key = alone && createHash('sha256').update(readFileSync(new URL('./sculpt.ts', import.meta.url))).update(text).digest('hex').slice(0, 32), there = alone && kept(key);
  if (there) return there;
  try {
    const { default: make, rider } = await import(url), made = { ...sculpted(make), rider };
    if (alone) keep(key, made);
    return made;
  } catch (error) {
    // Where something does not parse only Node itself says.
    const said = error instanceof SyntaxError ? spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' }).stderr : '';
    const line = said.match(/^.*:(\d+)\r?\n/)?.[1] ?? String(error.stack).split('\n').find((one) => one.includes(url))?.split(url)[1]?.match(/^:(\d+)/)?.[1];
    throw new Error(`${file}${line ? `, line ${line}` : ''}: ${error.message}`, { cause: error });
  }
}
/** Which names are there twice in one object of a JSON text: `JSON.parse` takes the last one and says nothing. */
export function twice(text) {
  const open = [], found = new Set();
  for (const [token, , after] of text.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?|[{}]/g)) {
    if (token === '{') open.push(new Set());
    else if (token === '}') open.pop();
    else if (after) { const name = token.slice(0, -after.length), names = open.at(-1); if (names?.has(name)) found.add(name); names?.add(name); }
  }
  return found;
}
/** A sculpt as one soup, for measuring. Parts of one name are one. */
export function soupOf({ parts }) {
  const names = [...new Set(parts.map(({ name }) => name))], at = [], index = [], part = [];
  for (const { name, form } of parts) {
    const from = at.length / 3, own = names.indexOf(name);
    for (const n of form.at) at.push(n);
    for (let t = 0; t < form.index.length; t++) { index.push(form.index[t] + from); if (t % 3 === 0) part.push(own); }
  }
  return { at: Float32Array.from(at), index: Uint32Array.from(index), part: Uint16Array.from(part), names };
}
/** The mesh of a recipe as one soup. A part without a name is told by its number. */
export function recipeSoup(source, { place, part, index }) {
  const called = source.parts.map((one, i) => one.name ?? `part ${i + 1}`), names = [...new Set(called)];
  return { at: place, index, part: Uint16Array.from({ length: index.length / 3 }, (_, t) => names.indexOf(called[part[index[t * 3]]])), names };
}
