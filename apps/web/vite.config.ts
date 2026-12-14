import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/** This directory, and the directories outside it that the page takes files from. */
const HERE = fileURLToPath(new URL('.', import.meta.url));
// What surrounds a blueprint's module (crates/blueprint/js) is one source for the host and the page:
// the host compiles it in, the page imports the same files as text ('...?raw') and posts them into
// its sandbox.
const BLUEPRINT_JS = fileURLToPath(new URL('../../crates/blueprint/js', import.meta.url));
// The dev world's blocks. The program of one of them is trusted content of the dev world, which the
// page imports and runs as its own code in development builds (see src/dev-program.ts).
const DEV_BLOCKS = fileURLToPath(new URL('../../dev/blocks', import.meta.url));

// The dev server listens on loopback only. devhub puts it on the tailnet over HTTPS, so any host
// name must be accepted here.
export default defineConfig({
  resolve: {
    // A program lies outside this directory and imports three by name ('three/webgpu', 'three/tsl',
    // 'three/addons/...'). Looked for from where the program lies, three would not be found; found
    // some other way, it would be a second copy, whose objects the page's renderer does not take for
    // its own. So three is always the one copy in this directory's node_modules, whoever asks.
    dedupe: ['three'],
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.MV_DEV_WEB_PORT ?? 7701),
    strictPort: true,
    allowedHosts: true,
    // The dev server serves nothing else from outside this directory.
    fs: { allow: [HERE, BLUEPRINT_JS, DEV_BLOCKS] },
  },
  // The page's own worker is a module: it imports what wasm-bindgen writes to src/wasm, which finds
  // its .wasm file beside itself.
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // Two pages: the world, and the check of the sandbox on a headset (decision 42).
    rolldownOptions: { input: [`${HERE}index.html`, `${HERE}sandbox-check.html`] },
  },
});
