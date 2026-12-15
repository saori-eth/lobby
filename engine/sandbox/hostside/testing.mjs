// What the tests of this folder share: programs from ./programs, a host half that writes down what
// it hears, and ways to ask whether a process is still there. No test of its own is here.
//
// Run the tests with `node --test 'engine/sandbox/hostside/*.test.mjs'`.

// The engine's sources import each other without an extension, as the page's bundler resolves them.
import '../../tests/resolve-ts.mjs';

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const { HostProgram, BUILT_MS, TICK_MS } = await import('./HostProgram.ts');
export const { checkOutside, CheckUnmade, READY_MS } = await import('./OutsideCheck.ts');

export const HERE = fileURLToPath(new URL('.', import.meta.url));
const PROGRAMS = join(HERE, 'programs');

/** The text of a file of ./programs. */
export const text = (name) => readFileSync(join(PROGRAMS, name), 'utf8');

/** Every file below a folder, as [path, bytes], with paths as a program's files have them. */
function below(folder, prefix = '') {
  const found = [];
  for (const name of readdirSync(folder).sort()) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) found.push(...below(path, `${prefix}${name}/`));
    else found.push([`${prefix}${name}`, new Uint8Array(readFileSync(path))]);
  }
  return found;
}

/**
 * A program of ./programs as a host half takes it: `name.js` is its main file, and the files of the
 * folder `name-files`, if there is one, are its others. `change` is applied to the main file's text.
 */
export function program(name, change = (source) => source) {
  const files = [['main.js', new TextEncoder().encode(change(text(`${name}.js`)))]];
  if (existsSync(join(PROGRAMS, `${name}-files`))) files.push(...below(join(PROGRAMS, `${name}-files`)));
  return { main: 'main.js', files, size: [10, 4, 10], seed: new Uint8Array([1, 2, 3, 4]) };
}

/** A program of one file whose text is given. */
export const written = (source) => ({ main: 'main.js', files: [['main.js', new TextEncoder().encode(source)]], size: [10, 4, 10], seed: new Uint8Array([1, 2, 3, 4]) });

export const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Every host half a test started, so that none is left when the test is over. */
const started = new Set();

/**
 * Starts a host half and writes down everything it says, each as [kind, ...what it was called with],
 * with the moment in `at`. `until(test, ms)` resolves once `test(heard)` is true and rejects after `ms`.
 */
export function run(options, settings = {}) {
  const heard = [];
  const at = [];
  const waiting = new Set();
  const note = (...event) => {
    heard.push(event);
    at.push(performance.now());
    for (const look of waiting) look();
  };
  const host = new HostProgram(options, {
    built: () => note('built'),
    sends: (list) => note('sends', list),
    share: (patch) => note('share', patch),
    log: (level, line) => note('log', level, line),
    ended: (why, message) => note('ended', why, message),
  }, settings);
  started.add(host);
  const until = (test, ms = 20_000, what = 'what was waited for') => new Promise((ok, no) => {
    const timer = setTimeout(() => { waiting.delete(look); no(new Error(`${what} did not come in ${ms} ms; heard: ${JSON.stringify(heard).slice(0, 1500)}`)); }, ms);
    const look = () => { let found; try { found = test(heard); } catch (error) { found = false; } if (!found) return; clearTimeout(timer); waiting.delete(look); ok(found); };
    waiting.add(look);
    look();
  });
  const of = (kind) => heard.filter((event) => event[0] === kind);
  return {
    host, heard, at, until, of,
    built: (ms) => until((all) => all.some((event) => event[0] === 'built' || event[0] === 'ended') && (all.some((event) => event[0] === 'built') || Promise.reject(new Error(`it ended before it was built: ${JSON.stringify(all.find((event) => event[0] === 'ended'))}`))), ms, 'built'),
    ended: (ms) => until((all) => all.find((event) => event[0] === 'ended'), ms, 'the end'),
    logs: () => of('log').map((event) => event[2]),
    sends: () => of('sends').flatMap((event) => event[1]),
    /** Ticks twenty times a second with these people until stopped. Gives the function that stops it. */
    ticking(players = () => new Float32Array(0), from = 1) {
      let n = from;
      const t0 = performance.now();
      let last = t0;
      const timer = setInterval(() => { const now = performance.now(); host.tick(n, (now - t0) / 1000, (now - last) / 1000, players(n)); last = now; n += 1; }, 50);
      return () => clearInterval(timer);
    },
    /** Everything that was heard as one text, to look for what must never be in it. */
    everything: () => JSON.stringify(heard),
  };
}

/** Stops every host half started through `run` and every check started through `check`. A test file calls this when it is done. */
export function stopAll() {
  for (const host of started) host.stop();
  started.clear();
}

/** The name the version of a program goes by in these tests, where a test names no other: 32 bytes. */
export const NAME = Uint8Array.from({ length: 32 }, (_, at) => at + 1);

/**
 * Starts the check of a program's outside and writes down what comes of it. `options` is a program
 * as `program` and `written` make one (its seed is not handed on: a check has none) and may carry a
 * `name`. `outcome` resolves, and never fails, to `{ result }` for a check that was made or to
 * `{ unmade }`, the error's message, for one that could not be.
 *
 * It has the surface of what `run` gives, as far as a check has one, so that a test can throw the
 * same program at a host half and at a check: `host.pid` and `host.stop()`, `sends()`, `logs()`,
 * `everything()`, and `built(ms)`, which here waits for an event called `built` that the program
 * sends when it is as far as it goes (a check builds nothing).
 */
export function check(options, settings = {}) {
  const sent = [];
  const waiting = new Set();
  const look = () => { for (const one of waiting) one(); };
  const running = checkOutside(
    { main: options.main, files: options.files, size: options.size, name: options.name ?? NAME },
    { ...settings, sent: (name, json) => { sent.push({ name, json }); look(); } },
  );
  started.add(running);
  let over = null;
  const outcome = running.done.then((result) => ({ result }), (error) => ({ unmade: String(error && error.message) })).then((found) => { over = found; look(); return found; });
  const until = (test, ms, what) => new Promise((ok, no) => {
    const timer = setTimeout(() => { clearInterval(looking); waiting.delete(one); no(new Error(`${what} did not come in ${ms} ms; sent: ${JSON.stringify(sent).slice(0, 1000)}; outcome: ${JSON.stringify(over).slice(0, 1000)}`)); }, ms);
    const one = () => { const found = test(); if (!found) return; clearTimeout(timer); clearInterval(looking); waiting.delete(one); ok(found); };
    // Looked at when something is heard, and a few times a second besides: a child's process id comes without a word.
    const looking = setInterval(one, 20);
    waiting.add(one);
    one();
  });
  return {
    running, sent, outcome, until,
    host: { get pid() { return running.pid; }, stop: () => running.stop() },
    sends: () => sent,
    /** As `run` has it, for the one kind a check can have: an end that is the program's failure, or a check that could not be made. A check that ran to its verdict was not ended. */
    of: (kind) => (kind === 'ended' && over && (over.unmade !== undefined || over.result.verdict.is === 'failed') ? [['ended', over]] : []),
    logs: () => (over && over.result ? over.result.log.map((line) => line[1]) : []),
    built: (ms = 20_000) => until(() => sent.some((send) => send.name === 'built') || (over && Promise.reject(new Error(`the check was over before the program was as far as it goes: ${JSON.stringify(over).slice(0, 1000)}`))), ms, 'the event built'),
    /** The check's verdict, once it is made. Fails if it could not be made. */
    verdict: async () => { const found = await outcome; if (!found.result) throw new Error(`the check could not be made: ${found.unmade}`); return found.result.verdict; },
    /** Everything that was heard as one text, to look for what must never be in it. */
    everything: () => JSON.stringify([sent, over, over && over.result && over.result.verdict.raw ? Buffer.from(over.result.verdict.raw).toString('latin1') : '']),
  };
}

let client = null;

/**
 * A folder with a block.json as the program a check is handed: the files block.json names, and the
 * name its manifest has (`packProgram` of ../../wasm/mv_client_web), which is what a host hands its
 * check. The folder is read plainly, by none of a host's rules: it is one of this repository's own.
 */
export async function folderProgram(folder) {
  if (client === null) {
    client = await import('../../wasm/mv_client_web.js');
    client.initSync({ module: readFileSync(fileURLToPath(new URL('../../wasm/mv_client_web_bg.wasm', import.meta.url))) });
  }
  const block = JSON.parse(readFileSync(join(folder, 'block.json'), 'utf8'));
  const main = block.main ?? 'main.js';
  const paths = block.files ?? [main];
  const bytes = paths.map((path) => new Uint8Array(readFileSync(join(folder, path))));
  const packed = client.packProgram(block.size, main, paths, bytes);
  const name = Uint8Array.from(Buffer.from(packed.name, 'hex'));
  packed.free();
  return { main, files: paths.map((path, at) => [path, bytes[at]]), size: block.size, name };
}

/** A program of several files whose texts are given by path; `main.js` is its main file. */
export const files = (texts) => ({ main: 'main.js', files: Object.entries(texts).map(([path, source]) => [path, new TextEncoder().encode(source)]), size: [10, 4, 10], seed: new Uint8Array([1, 2, 3, 4]) });

/**
 * ./child.mjs with one word changed: a check runs its program as the host's copy and not as a
 * visitor's. A visitor's copy holds what it sends until its host welcomes it, which nobody does in a
 * check, and the host's copy sends at once: so a test that must hear, while the check still runs,
 * what a hostile program found, has it checked by this text. Nothing else of the child differs, and
 * the walls such a test is about are the process's, which the copy has no part in.
 */
export const AS_THE_HOSTS_COPY = (() => {
  const child = readFileSync(join(HERE, 'child.mjs'), 'utf8');
  const changed = child.replace(`const CHECK_COPY = 'visitor';`, `const CHECK_COPY = 'host';`);
  if (changed === child) throw new Error('child.mjs no longer says which copy a check runs');
  return changed;
})();

/** What makes a program that runs in `init` run in a check, where `init` is never called: `init` is awaited at the top of the main file, and an event called `built` says when it is done. */
export const atTheTop = (source) => `${source}\nawait init();\n{ const { app } = await import('mv'); while (!app.send('built', 1)) await new Promise((ok) => setTimeout(ok, 100)); }\n`;

/**
 * The two ways a stranger's program runs at a host, for tests that throw one program at both: as a
 * host half, and as the check of its outside. `start(program, settings)` starts it and gives what
 * `run` gives, or `check`; `change` makes a main file that works in `init` do that work where this
 * way runs it; `settings` are the times that give such a program room. The check runs the program as
 * the host's copy (`AS_THE_HOSTS_COPY`), so that what it sends is heard.
 */
export const WAYS = [
  { way: 'as a host half', start: (options, settings = {}) => run(options, settings), change: (source) => source, raw: (behaviour, argument = '', settings = {}) => raw(behaviour, argument, settings) },
  {
    way: 'as the check of an outside',
    start: (options, settings = {}) => check(options, { outsideMs: 60_000, texts: { child: AS_THE_HOSTS_COPY }, ...settings }),
    change: atTheTop,
    raw: (behaviour, argument = '', settings = {}) => check(written(argument === '' ? behaviour : `${behaviour}\n${argument}`), { outsideMs: 60_000, ...settings, texts: { child: text('raw.mjs') } }),
  },
];

/** Whether a process is there. A process that has ended and is only waited for by its parent is not. */
export function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop()[0] !== 'Z'; } catch { return existsSync('/proc') ? false : true; }
}

/** Resolves to true once a process is gone, to false if it is still there after `ms`. */
export async function gone(pid, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (!alive(pid)) return true;
  return !alive(pid);
}

/**
 * Watches what the system says of a child while it lives, every millisecond: the most memory it
 * ever held (`VmHWM`, which the system keeps) and what it was told of the child's place when memory
 * runs out (`oom_score_adj`). `stop()` gives `{ mostBytes, firstToEnd }`: 0 and null if it saw nothing.
 */
export function held(one) {
  let mostBytes = 0;
  let firstToEnd = null;
  const looking = setInterval(() => {
    const pid = one.host.pid;
    if (!(pid > 0)) return;
    try {
      const most = /^VmHWM:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
      if (most) mostBytes = Math.max(mostBytes, +most[1] * 1024);
      firstToEnd = +readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8');
    } catch { /* it ended meanwhile */ }
  }, 1);
  return { stop() { clearInterval(looking); return { mostBytes, firstToEnd }; } };
}

/** The process ids whose command line holds `needle`, where the system lists them in /proc. */
export function processes(needle) {
  const found = [];
  if (!existsSync('/proc')) return found;
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try { if (readFileSync(`/proc/${name}/cmdline`, 'utf8').includes(needle) && alive(+name)) found.push(+name); } catch { /* it ended meanwhile */ }
  }
  return found;
}

/** Measures the longest gap between two runs of a timer of 10 ms on this thread, until `stop()` gives it in milliseconds. */
export function gaps() {
  let last = performance.now();
  let longest = 0;
  const timer = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 10);
  return () => { clearInterval(timer); return Math.round(Math.max(longest, performance.now() - last) * 10) / 10; };
}

/** The events called `name` that a program sent, each an object of results, laid into one. */
export function results(one, name = 'results') {
  const all = {};
  for (const send of one.sends()) if (send.name === name) Object.assign(all, JSON.parse(send.json));
  return all;
}

/**
 * A file that stands for the host's key, in a folder of its own: its text is found nowhere else, so
 * that whatever holds it has read the file. `intact()` says whether the file and its folder are as
 * they were made.
 */
export async function keyFile() {
  const { mkdtempSync, realpathSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { randomBytes } = await import('node:crypto');
  // The temp folder as it is without a link in its path: a child that asks where the key's path leads is
  // answered without reading a link, which is what the tests of the permission model tell of.
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'mv-key-'));
  const path = join(folder, 'host.key');
  const secret = `KEY-${randomBytes(24).toString('hex')}`;
  writeFileSync(path, secret);
  return {
    folder, path, secret,
    intact: () => readdirSync(folder).join() === 'host.key' && readFileSync(path, 'utf8') === secret,
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}

/**
 * A host half whose child is not ./child.mjs but ./programs/raw.mjs, which misbehaves as `behaviour`
 * names: started by the same bootstrap under the same flags, with all of Node in its hand.
 */
export const raw = (behaviour, argument = '', settings = {}) => run(written(argument === '' ? behaviour : `${behaviour}\n${argument}`), { ...settings, texts: { child: text('raw.mjs') } });
