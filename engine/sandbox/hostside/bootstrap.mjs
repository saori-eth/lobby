// What the process of a block's host half is started with: the one text Node is handed.
//
// ./gate-thread.ts starts Node with this text as its `-e` argument, so the process reads no file at
// all, and is allowed to read none: its permissions name no path. Everything else it runs comes down
// its standard input, as the lines written at the top of ./child.mjs. The first of them are the text
// of ./child.mjs itself, and this file's whole work is to take those, make a module of them and
// start it:
//
//   down  { "t": "text", "name": "child", "more": true | false, "data": "<base64 of UTF-8>" }
//         one or more, in order; the last says "more": false
//
// The module is given the name `mv-runtime:///child.mjs`, so no stack a program ever reads holds a
// path of the machine it runs on. What follows the child's text on the input is put back, unread,
// for the child to take.
//
// Nothing of a stranger's has run when this file is done, and nothing of this file runs afterwards.
// If the child's text cannot be started, one line of the log says so (a `log` of ../wire.ts, which
// is what the other end expects of this process) and the process ends with code 2.

import { registerHooks } from 'node:module';

const NAME = 'mv-runtime:///child.mjs';
const stdin = process.stdin;
const pieces = [];
let held = Buffer.alloc(0);

function failed(error) {
  const text = `the host half could not start: ${String(error && error.stack ? error.stack : error)}`.slice(0, 500);
  process.stdout.write(`${JSON.stringify({ t: 'log', level: 2, text })}\n`, () => process.exit(2));
}

function take(chunk) {
  held = held.length === 0 ? chunk : Buffer.concat([held, chunk]);
  for (let end = held.indexOf(10); end >= 0; end = held.indexOf(10)) {
    let line;
    try { line = JSON.parse(held.toString('utf8', 0, end)); } catch (error) { return failed(error); }
    held = held.subarray(end + 1);
    if (line === null || line.t !== 'text' || line.name !== 'child' || typeof line.data !== 'string') return failed('the first lines were not the child\'s text');
    pieces.push(Buffer.from(line.data, 'base64'));
    if (line.more === true) continue;
    // The child's text is whole. What came after it is the child's to read.
    stdin.off('data', take);
    stdin.off('end', gone);
    stdin.pause();
    if (held.length > 0) stdin.unshift(held);
    const source = Buffer.concat(pieces).toString('utf8');
    registerHooks({
      resolve: (specifier, context, next) => (specifier === NAME ? { url: NAME, shortCircuit: true } : next(specifier, context)),
      load: (url, context, next) => (url === NAME ? { format: 'module', source, shortCircuit: true } : next(url, context)),
    });
    import(NAME).catch(failed);
    return;
  }
}

/** The other end closed the input before the child's text was whole: nobody is there to run for. */
const gone = () => process.exit(0);

stdin.on('data', take);
stdin.on('end', gone);
