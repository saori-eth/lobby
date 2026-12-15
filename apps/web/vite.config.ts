import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/** This directory, and the directories outside it that the page takes files from. */
const HERE = fileURLToPath(new URL('.', import.meta.url));
// The dev world's block folders. The world's page takes nothing from them: a block's program comes
// from its host. The dev server serves them for the author's check page alone, which reads a
// folder's files as text ('...?raw') and runs them behind the wall (runtime-check.html, see
// src/runtime-check.ts); that page is no part of a build.
const DEV_BLOCKS = fileURLToPath(new URL('../../dev/blocks', import.meta.url));
// The engine: the world and its systems, which this page and a block's host both run. It is a package
// of the same workspace ('mv-engine'), imported by path and served as source.
const ENGINE = fileURLToPath(new URL('../../engine', import.meta.url));

// The dev server listens on loopback only. devhub puts it on the tailnet over HTTPS, so any host
// name must be accepted here.
export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: Number(process.env.MV_DEV_WEB_PORT ?? 7701),
    strictPort: true,
    allowedHosts: true,
    // The dev server serves nothing else from outside this directory.
    fs: { allow: [HERE, ENGINE, DEV_BLOCKS] },
  },
  // The page and the engine are two packages that both import three: the page gets one copy.
  resolve: { dedupe: ['three'] },
  // The page's own worker is a module: it imports what wasm-bindgen writes to engine/wasm, which finds
  // its .wasm file beside itself.
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // One page: the world. The check page and the tests' pages are served by the dev server only.
    rolldownOptions: { input: [`${HERE}index.html`] },
  },
});
