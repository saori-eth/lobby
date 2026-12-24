// The page's Content-Security-Policy, written from the world file it is served beside, since the policy names that
// file's nodes and relays, and the policies of the page's two frames. The public page's web server takes them
// from here (the install of lobby.ws's own server runs this), and apps/web/tests/built.mjs tries the built page with them.
//
//   node deploy/page-policy.mjs <world.json>    prints the Caddy lines that send them, for `import` (the page's Caddy file)
//
// What a script on the page can read, its policy is the second step that keeps from leaving: `connect-src` lets the
// page reach its own server, the world's nodes and the world's relays and the two Hyperliquid endpoints. The files
// of blocks come from wherever their hosts are, so a frame of its own fetches them (FILES_FRAME_PATH). A script on the
// page could have that frame carry something out, as it could a link to a host or a change of the page's address, which
// no policy here bounds either: what keeps strangers' scripts off the page is the first step. A page
// that is open while the list gains a node does not reach that node before it is loaded again. A world file it cannot
// make a policy of is refused, and then nothing is deployed.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The origins of `world` (a world file, as JSON makes it) that the page connects to: for each node the origin of its
 * WebSocket and of its HTTP answers (far previews, `fetchSkyline`), and for each relay its WebSocket's. A node's path
 * is left out, so that a node anywhere at that origin is allowed. It throws for an address that is no ws:// or wss://
 * address, and for an IPv6 one, which a policy cannot name.
 */
export function reached(world) {
  const nodes = Array.isArray(world?.nodes) ? world.nodes : [];
  const relays = Array.isArray(world?.relays) ? world.relays : [];
  const origins = new Set();
  const origin = (url, schemes) => {
    const address = typeof url === 'string' && URL.canParse(url) ? new URL(url) : undefined;
    if (!address || !(address.protocol in schemes)) throw new Error(`not an address of a node or relay: ${JSON.stringify(url)}`);
    if (address.hostname.startsWith('[')) throw new Error(`a policy cannot name an IPv6 address: ${url}`);
    if (!/^[\w.-]+$/.test(address.hostname)) throw new Error(`not a name a policy can hold: ${url}`);
    return schemes[address.protocol].map((scheme) => `${scheme}//${address.host}`);
  };
  for (const node of nodes) for (const one of origin(node?.url, { 'ws:': ['ws:', 'http:'], 'wss:': ['wss:', 'https:'] })) origins.add(one);
  for (const relay of relays) for (const one of origin(relay, { 'wss:': ['wss:'] })) origins.add(one);
  return [...origins];
}

/** The page's policy, a directive each, for `world`. */
export function pagePolicy(world) {
  return [
    "default-src 'none'", // what is not named below is not loaded: no font, sound or plugin from anywhere
    "img-src 'self'", // the page's own icons, which a browser may load under the page's policy
    // The page's own files alone: no script written in the page, none evaluated from text, none from a blob. A
    // block's program needs eval, and has it in its own frame, which does not take this policy over (FRAME_PATH).
    // 'wasm-unsafe-eval': the page compiles its WebAssembly (the client, PhysX), which is no script.
    "script-src 'self' 'wasm-unsafe-eval'",
    "script-src-attr 'none'", // no script in an attribute (`onerror=`), which is how text from a stranger would run one
    // 'self': the gate, the tab's clock and the light of the street, files of the page's own. blob: the sky's workers, which
    // the page carries in itself so that the sky is baked before anything else has come (apps/web/src/sky.ts). A worker takes this policy
    // over, so one that a script makes of text reaches nothing that script could not.
    "worker-src 'self' blob:",
    // 'self': the WebAssembly, the list of nodes, and a node behind the page's own server. Then the world's nodes,
    // their WebSockets and their previews, and its relays. Only the trusted wallet bridge needs Hyperliquid.
    `connect-src ${["'self'", ...reached(world), 'https://api.hyperliquid.xyz/info', 'https://api.hyperliquid.xyz/exchange'].join(' ')}`,
    "style-src 'unsafe-inline'", // the page's styles stand in index.html
    "base-uri 'none'", // nothing may move the page's addresses to another site
    "form-action 'none'", // there is no form
    // The frames that are loaded: the sandbox's (FRAME_PATH) and the one that fetches files (FILES_FRAME_PATH).
    "frame-src 'self'",
    "frame-ancestors 'self'", // no other site may show the page in a frame
    // No text becomes HTML or script: innerHTML, srcdoc, document.write and their kin throw, and the one policy that
    // may be made (apps/web/src/trusted.ts) lets workers start from the page's own files alone.
    "require-trusted-types-for 'script'",
    'trusted-types default',
  ];
}

/** Where the frame that block programs run in is served: FRAME_PATH of packages/engine/sandbox/sandboxes.ts. */
export const FRAME_PATH = '/sandbox.html';

/**
 * The policy of that frame, in its server's headers; the file has its own as well (apps/web/vite.config.ts), which
 * allows its one script by its hash. `sandbox allow-scripts`: the document has no origin however it is opened, also
 * at its address by itself or framed without the attribute, so that nothing that runs in it reaches the page's storage.
 * A program may evaluate text and compile WebAssembly ('unsafe-eval'), and runs in a worker from a blob: URL; it
 * reaches nothing (default-src 'none').
 */
export function framePolicy() {
  return ["default-src 'none'", "script-src 'unsafe-inline' 'unsafe-eval' blob:", 'worker-src blob:', 'sandbox allow-scripts'];
}

/** Where the frame that connects to blocks' hosts is served: FILES_FRAME_PATH of packages/engine/extras/transport/FilesFrame.ts. */
export const FILES_FRAME_PATH = '/files.html';

/**
 * The policy of that frame, in its server's headers; the file has its own as well (apps/web/vite.config.ts), which
 * allows its one script by its hash. It has no origin and connects to any address over HTTPS, with WebSockets too,
 * since a block's host is anywhere, and does nothing else.
 */
export function filesFramePolicy() {
  return ["default-src 'none'", "script-src 'unsafe-inline'", 'connect-src https: wss:', 'sandbox allow-scripts'];
}

/**
 * The Caddy lines that send the policies: the page's with everything that is not under /assets/ and not a frame,
 * and each frame's with the frame. They name matchers of their own, beside the `@page` of the Caddyfile that imports them.
 */
export function caddyLines(world) {
  return [
    `@mv_page_policy not path /assets/* ${FRAME_PATH} ${FILES_FRAME_PATH}`,
    `header @mv_page_policy Content-Security-Policy "${pagePolicy(world).join('; ')}"`,
    `@mv_frame_policy path ${FRAME_PATH}`,
    `header @mv_frame_policy Content-Security-Policy "${framePolicy().join('; ')}"`,
    `@mv_files_policy path ${FILES_FRAME_PATH}`,
    `header @mv_files_policy Content-Security-Policy "${filesFramePolicy().join('; ')}"`,
    '',
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [path] = process.argv.slice(2);
  if (!path) {
    console.error('usage: node deploy/page-policy.mjs <world.json>');
    process.exit(2);
  }
  try {
    process.stdout.write(caddyLines(JSON.parse(readFileSync(path, 'utf8'))));
  } catch (error) {
    console.error(`page-policy: ${path}: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
