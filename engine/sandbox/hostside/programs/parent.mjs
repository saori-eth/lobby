// A stand-in for the process of a block's host, for lifetime.test.mjs: it starts host halves as the
// engine would and then ends as its first argument says, so that the test can look at what is left.
//
//   node parent.mjs <end> <child> [count]
//
//   end     'wait'   runs until the test ends it with a signal
//           'exit'   calls process.exit(0) when it is told `end`
//           'throw'  throws an error nobody catches when it is told `end`
//   child   'honest' the real runtime with a program that does nothing: it reads its input, so it
//                    ends itself when the input closes
//           'hung'   the real runtime with a program that never returns from a frame
//           'deaf'   no runtime at all: a process that ignores every signal it can and never reads
//           'killer' no runtime at all: a process that kills the one that started it, which is this one
//
// It writes one line of JSON when the children are as far as they go, `{ "children": [pid, ...] }`,
// and takes a word on its input: `more` starts one more child and writes its line, `end` ends it
// as its first argument says.

// The engine's sources import each other without an extension, as the page's bundler resolves them.
import '../../../tests/resolve-ts.mjs';

import { readFileSync } from 'node:fs';

const { HostProgram } = await import('../HostProgram.ts');
const [end, kind, count = '1'] = process.argv.slice(2);
const encode = (text) => new TextEncoder().encode(text);
const raw = readFileSync(new URL('./raw.mjs', import.meta.url), 'utf8');

const KINDS = {
  honest: [{ files: [['main.js', encode('export function init() {}')]] }, {}],
  hung: [{ files: [['main.js', encode('export function init() {} export function frame() { for (;;) {} }')]] }, { tickMs: 600_000 }],
  deaf: [{ files: [['main.js', encode('ignores every signal and hangs')]] }, { tickMs: 600_000, texts: { child: raw } }],
  killer: [{ files: [['main.js', encode('kills its host')]] }, { texts: { child: raw } }],
};

/** Starts one child and resolves to its process id once it is as far as it goes. */
function start() {
  return new Promise((ok, no) => {
    const [options, settings] = KINDS[kind];
    const host = new HostProgram({ main: 'main.js', size: [10, 4, 10], seed: new Uint8Array(4), ...options }, {
      built() {
        // The hung one is in its endless frame a moment after its first tick.
        host.tick(1, 0, 0.05, new Float32Array(0));
        setTimeout(() => ok(host.pid), 300);
      },
      sends() {}, share() {}, log() {},
      ended: (why, message) => no(new Error(`${why}: ${message}`)),
    }, settings);
  });
}

const children = await Promise.all(Array.from({ length: +count }, start));
console.log(JSON.stringify({ children }));

process.stdin.setEncoding('utf8');
process.stdin.on('data', async (word) => {
  if (word.trim() === 'more') console.log(JSON.stringify({ children: [await start()] }));
  if (word.trim() !== 'end') return;
  if (end === 'exit') process.exit(0);
  if (end === 'throw') setTimeout(() => { throw new Error('the host\'s process fails'); }, 0);
});
