// Watches the process it is loaded into, for tests/load.mjs: `node --import <this file> ...`.
//
// A timer that is due every `EVERY_MS` shows how long the process's one thread was held up: the longest
// time between two of its turns is the longest that anything else of the process waited. Once a second
// one line of JSON is added to the file `MV_LOOP_WATCH` names:
//
//     { "t": <ms since the process began>, "gapMs": <the longest time between two turns in that second>,
//       "rss": <bytes of memory the process holds>, "heapUsed": <bytes of it that are JavaScript's objects> }
//
// The timers keep no process alive, and a worker thread of the process, which is started with the same
// flags, watches nothing.

import { appendFileSync } from 'node:fs';
import { isMainThread } from 'node:worker_threads';

/** How often the timer is due, in milliseconds. */
const EVERY_MS = 10;
/** How often a line is written, in milliseconds. */
const LINE_MS = 1000;

const file = process.env.MV_LOOP_WATCH;
if (isMainThread && file) {
  let last = performance.now();
  let longest = 0;
  setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, EVERY_MS).unref();
  setInterval(() => {
    const { rss, heapUsed } = process.memoryUsage();
    appendFileSync(file, `${JSON.stringify({ t: Math.round(performance.now()), gapMs: Math.round(longest * 10) / 10, rss, heapUsed })}\n`);
    longest = 0;
  }, LINE_MS).unref();
}
