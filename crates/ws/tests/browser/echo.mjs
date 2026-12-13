// Checks the WebSocket server against a real browser (Chromium, driven by Playwright).
//
// Usage, from anywhere, with cargo on the PATH:
//
//     node crates/ws/tests/browser/echo.mjs            starts the echo example itself
//     node crates/ws/tests/browser/echo.mjs ws://...   uses an echo server that is already running
//
// The page connects with the standard `WebSocket` API, exactly as the browser client will, and
// checks that binary frames come back intact and in order, that an idle connection survives the
// server's ping deadline (the browser answers pings by itself), that the server's rules close the
// connection (text frame, oversize frame), and that an ordinary close is clean.
//
// The page is served from a throwaway HTTP server on 127.0.0.1 rather than being `about:blank`:
// Chromium refuses to let `about:blank` (which has no origin) connect to a local address, with
// ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS, before the request ever reaches the server.
//
// Playwright must be where `require('playwright')` finds it. If it is installed somewhere else,
// point NODE_PATH at that `node_modules` directory. Its Chromium must already be installed.
//
// Exits with 0 if every check passed and 1 otherwise.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Playwright is installed where `require` finds it, which `import` does not search.
const { chromium } = createRequire(import.meta.url)('playwright');

const crateDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Starts the echo example and resolves with its process and the URL it printed. */
function startEchoServer() {
  return new Promise((resolvePromise, reject) => {
    // A ping every 200 ms, so that a connection that did not answer pings would be closed after 400 ms.
    const child = spawn('cargo', ['run', '--quiet', '-p', 'mv-ws', '--example', 'echo', '--', '127.0.0.1:0', '200'], {
      cwd: crateDir,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`the echo server exited early with code ${code}`)));
    const lines = createInterface({ input: child.stdout });
    lines.once('line', (line) => {
      if (line.startsWith('ws://')) resolvePromise({ child, url: line.trim() });
      else reject(new Error(`unexpected first line from the echo server: ${line}`));
    });
  });
}

/** Serves an empty page on a free local port and resolves with the server and the page's URL. */
function startPageServer() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><title>mv-ws echo check</title>');
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolvePromise({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}

/** Runs inside the page. Returns a list of { name, ok, detail }. */
async function checksInPage(url) {
  const results = [];
  const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: String(detail) });
  const pattern = (seed, len) => {
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = (i * 31 + seed) & 0xff;
    return bytes;
  };
  const same = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);
  const withTimeout = (promise, what) =>
    Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), 20000)),
    ]);

  /** Opens a connection and collects everything that happens on it. */
  const open = async () => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const inbox = [];
    const waiting = [];
    const deliver = (item) => (waiting.length ? waiting.shift()(item) : inbox.push(item));
    ws.onmessage = (event) => deliver({ data: event.data });
    ws.onclose = (event) => deliver({ closed: { code: event.code, wasClean: event.wasClean } });
    const next = (what) =>
      withTimeout(new Promise((res) => (inbox.length ? res(inbox.shift()) : waiting.push(res))), what);
    await withTimeout(
      new Promise((res, rej) => {
        ws.onopen = res;
        ws.onerror = () => rej(new Error(`could not connect to ${url}`));
      }),
      'the connection to open',
    );
    return { ws, next };
  };

  try {
    // Binary frames come back intact and in order, including an empty one and a 60 KB one.
    {
      const { ws, next } = await open();
      const frames = [pattern(1, 3), new Uint8Array(0), pattern(2, 60 * 1024), pattern(3, 126), pattern(4, 64 * 1024)];
      for (const frame of frames) ws.send(frame);
      for (const [i, frame] of frames.entries()) {
        const got = await next(`echo ${i}`);
        const isBuffer = got.data instanceof ArrayBuffer;
        check(
          `a binary frame of ${frame.length} bytes is echoed intact as an ArrayBuffer`,
          isBuffer && same(new Uint8Array(got.data), frame),
          isBuffer ? `${got.data.byteLength} bytes` : JSON.stringify(got),
        );
      }

      // The page sends nothing for several ping deadlines of the echo server this script starts.
      // The connection stays open because the browser answers the server's pings.
      await new Promise((res) => setTimeout(res, 2500));
      ws.send(pattern(7, 5));
      const afterIdle = await next('the echo after idling');
      check(
        'an idle connection outlives the ping deadline',
        afterIdle.data instanceof ArrayBuffer && same(new Uint8Array(afterIdle.data), pattern(7, 5)),
        JSON.stringify(afterIdle),
      );

      // An ordinary close from the page completes cleanly.
      ws.close(1000);
      const got = await next('the close');
      check('closing from the page is clean', got.closed && got.closed.wasClean, JSON.stringify(got));
    }

    // A text frame is against the rules: the server closes the connection.
    {
      const { ws, next } = await open();
      ws.send('text is not allowed');
      const got = await next('the close after a text frame');
      check('a text frame closes the connection', got.closed, JSON.stringify(got));
      check('  and the server gives close code 1003', got.closed && got.closed.code === 1003, JSON.stringify(got));
    }

    // So is a frame over the server's limit of 64 KiB.
    {
      const { ws, next } = await open();
      ws.send(pattern(5, 64 * 1024 + 1));
      const got = await next('the close after an oversize frame');
      check('an oversize frame closes the connection', got.closed, JSON.stringify(got));
    }

    // The server is still serving after all that.
    {
      const { ws, next } = await open();
      ws.send(pattern(6, 10));
      const got = await next('the last echo');
      check(
        'a new connection still works afterwards',
        got.data instanceof ArrayBuffer && same(new Uint8Array(got.data), pattern(6, 10)),
        JSON.stringify(got),
      );
      ws.close();
    }
  } catch (error) {
    check('the checks ran to the end', false, error.message);
  }
  return results;
}

let server = null;
let pages = null;
let browser = null;
let failed = true;
try {
  let url = process.argv[2];
  if (!url) {
    server = await startEchoServer();
    url = server.url;
  }
  console.log(`echo server at ${url}`);
  pages = await startPageServer();

  browser = await chromium.launch();
  console.log(`browser: Chromium ${browser.version()}`);
  const page = await browser.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(`browser console: ${message.text()}`);
  });
  await page.goto(pages.url);
  const results = await page.evaluate(checksInPage, url);

  for (const { name, ok, detail } of results) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` (${detail})`}`);
  }
  failed = results.length === 0 || results.some((result) => !result.ok);
  console.log(failed ? 'FAILED' : `PASSED (${results.length} checks)`);
} catch (error) {
  console.error(`FAILED: ${error.stack || error}`);
} finally {
  if (browser) await browser.close();
  if (pages) pages.server.close();
  if (server) {
    server.child.removeAllListeners('exit');
    server.child.kill();
  }
}
process.exit(failed ? 1 : 0);
