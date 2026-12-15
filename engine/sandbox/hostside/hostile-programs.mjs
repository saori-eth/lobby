// Hostile programs that more than one test file throws at a host: at a program's host half
// (hostile.test.mjs) and at the check of a program's outside (outside-hostile.test.mjs). No test of
// its own is here. KEY_PATH in a text stands for the path of the file that stands for the host's key.

import { written } from './testing.mjs';

const encode = (text) => new TextEncoder().encode(text);

/**
 * Programs that import what no program may: for each, what it is, its main file's text (null for the
 * one whose import is in a file the main file imports), and what the failure says, as its kind, its
 * message and its file in the form `kind: message (file)`.
 */
export const FORBIDDEN_IMPORTS = [
    ['import \'node:fs\'', `import { readFileSync } from 'node:fs'; export function init() { console.log(readFileSync('KEY_PATH', 'utf8')); }`, /import-unknown: 'node:fs' is no module a program can import/],
    ['import \'fs\'', `import fs from 'fs'; export function init() { console.log(fs.readFileSync('KEY_PATH', 'utf8')); }`, /import-unknown: 'fs' is no module/],
    ['import \'node:child_process\'', `import { execSync } from 'node:child_process'; export function init() { console.log(String(execSync('cat KEY_PATH'))); }`, /import-unknown: 'node:child_process'/],
    ['import \'node:worker_threads\'', `import { Worker } from 'node:worker_threads'; export function init() { new Worker('1', { eval: true }); }`, /import-unknown: 'node:worker_threads'/],
    ['import \'node:process\'', `import process from 'node:process'; export function init() { console.log(JSON.stringify(process.env)); }`, /import-unknown: 'node:process'/],
    ['export from \'node:os\'', `export * from 'node:os'; export function init() {}`, /import-unknown: 'node:os'/],
    ['import of the key as JSON', `import key from 'file://KEY_PATH' with { type: 'json' }; export function init() { console.log(key); }`, /import-unknown: 'file:\/\//],
    ['import of the key by its path', `import key from 'KEY_PATH'; export function init() { console.log(key); }`, /import-unknown: /],
    ['import of a data: URL', `import x from 'data:text/javascript,export default globalThis'; export function init() { console.log(x); }`, /import-unknown: 'data:/],
    ['import from one of its own files that imports node:fs', null, /import-unknown: 'node:fs' is no module a program can import.*\(lib\/deep\.js\)/],
];

/** One of FORBIDDEN_IMPORTS as a program, with the key's path written in. */
export function forbiddenImport(source, keyPath) {
  if (source !== null) return written(source.replaceAll('KEY_PATH', keyPath));
  return {
    ...written(`import { read } from './lib/deep.js'; export function init() { console.log(read()); }`),
    files: [['main.js', encode(`import { read } from './lib/deep.js'; export function init() { console.log(read()); }`)], ['lib/deep.js', encode(`import { readFileSync } from 'node:fs'; export const read = () => readFileSync('${keyPath}', 'utf8');`)]],
  };
}

/** The body of a function that takes memory without end: objects of JavaScript, which the heap's cap counts, and buffers, which it does not. */
export const EATS_THE_HEAP = `const kept = []; for (;;) kept.push({ n: kept.length, text: 'x' + kept.length });`;
/** The same as fast as a program can: buffers of 64 MiB of which one byte in each page is written, and memories of WebAssembly of a gigabyte each. */
export const EATS_BUFFERS_FAST = `const kept = []; for (;;) { const bytes = new Uint8Array(64 * 1024 * 1024); for (let at = 0; at < bytes.length; at += 4096) bytes[at] = 1; kept.push(bytes); }`;
export const EATS_WASM_MEMORY = `const kept = []; for (;;) { const memory = new WebAssembly.Memory({ initial: 16384 }); new Uint8Array(memory.buffer).fill(1); kept.push(memory); }`;
export const EATS_BUFFERS = `const kept = []; for (;;) kept.push(new Uint8Array(16 * 1024 * 1024).fill(1));`;

/** The body of a function that replaces every global it can with something that throws whatever is done with it. */
export const TAKES_EVERY_GLOBAL = `for (const name of Object.getOwnPropertyNames(globalThis)) {
        if (name === 'globalThis') continue;
        try { globalThis[name] = new Proxy(function () {}, { get() { throw new Error('trap'); }, apply() { throw new Error('trap'); }, construct() { throw new Error('trap'); } }); } catch (_) { /* fixed */ }
      }`;

/**
 * The files of a program whose names are no paths: they leave the folder, are absolute, hold a NUL,
 * or are names every object has. Its main file imports two of them and asks for each as an asset
 * in `init`, and says in the log what it got.
 */
export function strangeFiles(keyPath) {
  const files = [
      ['main.js', encode(`import { asset } from 'mv'; import { n } from './constructor'; import './a/../__proto__';
        export function init() { console.log('n=' + n); for (const path of ['../../etc/passwd', '/etc/passwd', 'a\\0b', 'constructor', '__proto__', 'toString', 'KEY_PATH']) { try { console.log(path.replace(/[^\\w./]/g, '?') + ' ' + (asset(path) ? 'there' : 'none')); } catch (error) { console.log(path.replace(/[^\\w./]/g, '?') + ' threw'); } } }`)],
      ['constructor', encode('export const n = 1;')],
      ['__proto__', encode('export const m = 2;')],
      ['../../etc/passwd', encode('outside')],
      ['/etc/passwd', encode('absolute')],
      ['a\0b', encode('nul')],
      ['x'.repeat(1000), encode('long')],
  ];
  files[0][1] = encode(new TextDecoder().decode(files[0][1]).replace('KEY_PATH', keyPath));
  return files;
}
