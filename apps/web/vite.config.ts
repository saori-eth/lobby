import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { guideFiles } from '../../packages/engine/extras/host/HostFolder.ts';
import { readyWasm } from '../../packages/engine/extras/world/prebuilt.ts';

/** This directory, and the directories outside it that the page takes files from. */
const HERE = fileURLToPath(new URL('.', import.meta.url));
// The starter block, the one block folder in git. The world's page takes nothing from it: a block's program comes
// from its host. The dev server serves it for the author's check page alone, which reads a
// folder's files as text ('...?raw') and runs them behind the wall (runtime-check.html, see
// src/runtime-check.ts). The build has neither.
const DEV_BLOCKS = fileURLToPath(new URL('../../dev/blocks', import.meta.url));
// The engine: the world and its systems, which this page and a block's host both run. It is a package
// of the same workspace ('mv-engine'), imported by path and served as source.
const ENGINE = fileURLToPath(new URL('../../packages/engine', import.meta.url));
// The list of the world's nodes, which the page is made with (src/main.ts) and which is served beside it.
const WORLD = fileURLToPath(new URL('../../world.json', import.meta.url));
// Public agent files.
const SKILL = fileURLToPath(new URL('../../skills/lobby/SKILL.md', import.meta.url));
const BUILD_GUIDE = fileURLToPath(new URL('../../docs/build.md', import.meta.url));
const CONTRACT = fileURLToPath(new URL('../../packages/engine/program.d.ts', import.meta.url));
// The client's WASM, which says which release this is.
const CLIENT = new URL('../../packages/engine/wasm/mv_client_web.js', import.meta.url);
// PhysX, as the engine has it (packages/engine/extras/physics/loadPhysX.ts): its script finds its .wasm beside
// itself by its own address, so the dev server serves both from where the package is, and leaves them as they are
// rather than bundling the script on its own into a folder without the .wasm. A build keeps them side by side too.
const PHYSX = dirname(createRequire(`${ENGINE}/package.json`).resolve('physx-js-webidl'));

// The page imports the engine's WASM, which a fresh checkout does not have yet.
readyWasm();

/** What the world begins with but asks for only once it runs, one after the other: the client, PhysX and what makes it. */
const SOON = /^assets\/(mv_client_web_bg-[^/]*\.wasm|physx-js-webidl-[^/]*\.(js|wasm))$/;

/**
 * Names in the built page the files it does not load at once: those that run the blocks' programs, which
 * it needs at the first block. A `link` without a `rel` loads nothing: src/main.ts fetches them once the
 * page has begun. All that it does begin with is asked for right away, the large files behind the scripts.
 */
const later: Plugin = {
  name: 'mv-later',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (html, { bundle = {} }) => {
      // Arrival starts the world with import() so it can already draw. Fetch
      // the world's static imports alongside it, only warming block code later.
      const early = new Set<string>();
      const reached = (from: string, into: Set<string>, dynamic: boolean) => {
        const visit = (file: string) => {
          if (into.has(file)) return;
          into.add(file);
          const chunk = bundle[file];
          if (chunk?.type === 'chunk') [...chunk.imports, ...(dynamic ? chunk.dynamicImports : [])].forEach(visit);
        };
        for (const chunk of Object.values(bundle)) {
          if (chunk.type === 'chunk' && chunk.facadeModuleId === HERE + from) visit(chunk.fileName);
        }
      };
      reached('src/main.ts', early, false);
      // What the world's page may load at all: not what only the check page does.
      const world = new Set<string>();
      reached('src/main.ts', world, true);
      // How large each is that the loading screen counts (src/progress.ts).
      const sizeOf = (file: (typeof bundle)[string]) => String(file.type === 'chunk' ? file.code.length : file.source.length);
      return Object.keys(bundle)
        .filter((file) => file.startsWith('assets/') && !html.includes(file) && (world.has(file) || bundle[file].type === 'asset'))
        // Only load the extension picker when a visitor asks for it.
        .filter((file) => !/^assets\/(WalletVisit|Hyperliquid[^-]*)-/.test(file))
        // PhysX's script, which the gate fetches and sends a program that starts physics (sandbox/gate.ts). The page
        // runs its own copy, and a block that wants this one is rare, so nobody fetches it before then.
        .filter((file) => !(bundle[file].type === 'asset' && /\/physx-js-webidl-[^/]*\.m?js$/.test(file)))
        .map((file) => {
          const ahead = early.has(file) || SOON.test(file), wasm = file.endsWith('.wasm');
          return {
            tag: 'link', injectTo: 'head' as const,
            attrs: !ahead ? { 'data-later': true, href: `/${file}` } : {
              ...(wasm ? { rel: 'preload', as: 'fetch', type: 'application/wasm', crossorigin: true } : { rel: 'modulepreload' }),
              ...(early.has(file) ? {} : { fetchpriority: 'low' }), href: `/${file}`, 'data-bytes': sizeOf(bundle[file]),
            },
          };
        });
    },
  },
};

/** The release this page is of, as the client's WASM says it. It is loaded here only, once readyWasm has put it in place. */
async function releaseOf(): Promise<string> {
  const client = (await import(/* @vite-ignore */ CLIENT.href)) as { initSync(of: { module: BufferSource }): unknown; release(): string };
  client.initSync({ module: readFileSync(new URL('mv_client_web_bg.wasm', CLIENT)) });
  return client.release();
}

/** The public skill plus the same guide and contract the page writes in a block folder. */
async function agentFiles(): Promise<Map<string, Uint8Array>> {
  const guides = guideFiles(readFileSync(BUILD_GUIDE, 'utf8'), readFileSync(CONTRACT, 'utf8'), await releaseOf());
  return new Map<string, Uint8Array>([
    ['SKILL.md', readFileSync(SKILL)],
    ['AGENTS.md', guides.get('AGENTS.md')!],
    ['program.d.ts', guides.get('program.d.ts')!],
  ]);
}

/**
 * Serves the three public files under /agent/. The public page's web server must send them as text: Caddy would call a .ts file a video.
 */
const agent: Plugin = {
  name: 'mv-agent',
  async generateBundle() {
    for (const [name, bytes] of await agentFiles()) this.emitFile({ type: 'asset', fileName: `agent/${name}`, source: bytes });
  },
  configureServer(server) {
    server.middlewares.use('/agent', (request, response, next) => {
      const name = request.url?.split('?')[0]?.replace(/^\//, '') ?? '';
      agentFiles().then((files) => {
        const bytes = files.get(name);
        if (!bytes) return next();
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' }).end(bytes);
      }, next);
    });
  },
};

/**
 * Puts world.json beside the page, as it is: there every page that is open, and every node and host that goes
 * by the world of this page, reads the list again and again (packages/engine/extras/world/WorldList.ts).
 */
const list: Plugin = {
  name: 'mv-list',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'world.json', source: readFileSync(WORLD) });
  },
  configureServer(server) {
    server.middlewares.use('/world.json', (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }).end(readFileSync(WORLD));
    });
  },
};

/**
 * The document of the frame a block's program runs in (mv-engine/sandbox/sandboxes.ts, FRAME_PATH): its one script,
 * ../../packages/engine/sandbox/inside/frame.js, and a policy that allows that script by its hash and nothing of any
 * other place. The page's server adds a policy of its own, which also makes the document sandboxed however it is
 * opened (deploy/page-policy.mjs); the dev server does not, and has this one alone. Being a file, the frame does not
 * take over the page's policy, which can then forbid what a program needs (`eval`).
 */
function sandboxDocument(): string {
  return frameDocument('../../packages/engine/sandbox/inside/frame.js', (hash) => `script-src ${hash} 'unsafe-eval' blob:; worker-src blob:`);
}
/**
 * The document of the frame that connects to blocks' hosts over HTTPS (mv-engine/extras/transport/FilesFrame.ts,
 * FILES_FRAME_PATH), made in the same way: it may connect to any address over HTTPS, which the page may not.
 */
function filesDocument(): string {
  return frameDocument('../../packages/engine/extras/transport/filesFrame.js', (hash) => `script-src ${hash}; connect-src https: wss:`);
}
/** A document of the script in this file and nothing else, with the policy `allow` makes of the script's hash. */
function frameDocument(file: string, allow: (hash: string) => string): string {
  const script = readFileSync(new URL(file, import.meta.url), 'utf8');
  const hash = createHash('sha256').update(script).digest('base64');
  const policy = `default-src 'none'; ${allow(`'sha256-${hash}'`)}`;
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><script>${script}</script>`;
}
const FRAMES = { 'sandbox.html': sandboxDocument, 'files.html': filesDocument };
const frames: Plugin = {
  name: 'mv-frames',
  generateBundle() {
    for (const [fileName, make] of Object.entries(FRAMES)) this.emitFile({ type: 'asset', fileName, source: make() });
  },
  configureServer(server) {
    for (const [name, make] of Object.entries(FRAMES)) {
      server.middlewares.use(`/${name}`, (_request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }).end(make());
      });
    }
  },
};

// The dev server listens on loopback only. devhub puts it on the tailnet over HTTPS, so any host
// name must be accepted here.
export default defineConfig({
  // What scripts/dev.sh says of itself in the environment, for src/main.ts.
  envPrefix: ['VITE_', 'MV_DEV_WORLD', 'MV_DEV_RELAYS'],
  plugins: [later, list, agent, frames],
  server: {
    host: '127.0.0.1',
    port: Number(process.env.MV_DEV_WEB_PORT ?? 7701),
    strictPort: true,
    allowedHosts: true,
    // The dev server serves nothing else from outside this directory.
    fs: { allow: [HERE, ENGINE, DEV_BLOCKS, WORLD, BUILD_GUIDE, PHYSX] },
  },
  optimizeDeps: { exclude: ['physx-js-webidl'] },
  // The page and the engine are two packages that both import three: the page gets one copy.
  resolve: { dedupe: ['three'] },
  // The page's own worker is a module: it imports what wasm-bindgen writes to packages/engine/wasm, which finds
  // its .wasm file beside itself.
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // The world alone: the check page and the tests' pages are served by the dev server only.
    rolldownOptions: { input: `${HERE}index.html` },
  },
});
