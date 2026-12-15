import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/** This directory, and the directories outside it that the page takes files from. */
const HERE = fileURLToPath(new URL('.', import.meta.url));
// What surrounds a blueprint's module (crates/blueprint/js) is one source for the host and the page:
// the host compiles it in, the page imports the same files as text ('...?raw') and posts them into
// its sandbox.
const BLUEPRINT_JS = fileURLToPath(new URL('../../crates/blueprint/js', import.meta.url));
// The dev world's blocks. A development build reads the files of their programs as text ('...?raw')
// and runs them behind the wall (see src/dev-program.ts). The page imports none of them as a module.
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
    fs: { allow: [HERE, ENGINE, BLUEPRINT_JS, DEV_BLOCKS] },
  },
  // The page and the engine are two packages that both import three: the page gets one copy.
  resolve: { dedupe: ['three'] },
  // The page's own worker is a module: it imports what wasm-bindgen writes to engine/wasm, which finds
  // its .wasm file beside itself.
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // Two pages: the world, and the check of the sandbox on a headset (decision 42).
    rolldownOptions: { input: [`${HERE}index.html`, `${HERE}sandbox-check.html`] },
  },
});
