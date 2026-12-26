// Voice between real pages over a real node: who is joined with whom, that they hear each other, and what the node
// carries of it (packages/engine/extras/voice/VoicePeers.ts).
//
// It launches headless Chromium, a private node and a dev server of its own, each on a free port of 127.0.0.1,
// and opens the page as that server serves it. A tone stands in for the microphone. What the sound itself does
// on a connection is checked by voice.mjs, without a node.
//
// Cases:
//   talk      Two people near each other. One opens the microphone by its button and the other gets frames and
//             hears the tone, then the other way round too. Mute ends the frames and nothing else. No connection
//             has a section for sound: it is all frames on the voice channel.
//   node      What goes between two pages that link only through the node and the node, by its kind and size, over two
//             spells of the same length: somebody comes nearer, talks and goes again, and before that as far the other
//             way, where nobody hears them. Voice adds only relayed frames, each of one frame of sound, and no signal.
//   distance  Not joined at 20 m nor at 14, joined at 10 and still at 14, parted at 18, and joined again at 10
//             over the same connection.
//   wall      One person in a block that a real host serves and one at its wall are not joined. Once both are
//             in they are. The host is nobody to talk with, and its link holds throughout.
//   relayed   One page that can make no direct connection (./no-direct.mjs). Where the relay carries the voice
//             channel the two hear each other; where it does not, neither lists the other, and nothing is sent.
//   crowd     Ten people within 11 m (MV_CROWD says how many). Nobody has more than eight, each has only who has
//             them, and it settles, also when all change places at once. When one goes, the nine who are left all have
//             each other.
//
// Run from the repository root, after building the node and what the page runs as WebAssembly:
//
//   cargo build -p mv-node && scripts/build-wasm.sh
//   node apps/web/tests/voice-network.mjs [case ...]
//
// MV_NODE, MV_WEB_URL, NODE_PATH and CHROMIUM_ARGS are as in page.mjs. The case `wall` needs WebGPU.
// Exits 0 if every case passes, 1 otherwise.

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { noDirect } from './no-direct.mjs';
import { TREE, webUrl } from './web-url.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const nodeBin = process.env.MV_NODE ?? resolve(process.env.CARGO_TARGET_DIR ?? join(TREE, 'target'), 'debug/mv-node');
const NODE_ID = 'cd'.repeat(32);
const WAIT_MS = 30_000;
/** How long a page may take to notice that somebody came or went, and to join or part. */
const SETTLED_MS = 1000;
/** Where the kinds of message stand that voice must not add to: their places in `ClientToNode` and `NodeToClient` (shared/proto). */
const SIGNAL = { sent: 2, got: 4 }, RELAY = { sent: 8, got: 14 }, RELAY_ON = { sent: 16, got: 22 };
/** The largest relayed frame that one frame of sound may make: its 7 bytes and some 120 of sound at 16 kbit/s, sealed and addressed. */
const VOICE_FRAME_MAX = 240;
const own = ['127.0.0.1', ...Object.values(networkInterfaces()).flat().map((each) => each.address)];

// Whatever may hang, the whole run ends, and no process of its own outlives it. It takes about two minutes.
const children = [];
process.on('exit', () => children.forEach((child) => child.kill()));
setTimeout(() => {
  console.error('The test took over ten minutes');
  process.exit(1);
}, 600_000).unref();

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function freePort() {
  return new Promise((done, failed) => {
    const server = createServer();
    server.on('error', failed);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function startNode() {
  const port = await freePort();
  const child = spawn(nodeBin, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  await new Promise((done, failed) => {
    createInterface({ input: child.stdout }).on('line', (line) => line.includes('listening') && done());
    child.on('error', failed);
    child.on('exit', (code) => failed(new Error(`the node exited with ${code} before it listened`)));
  });
  return { address: `${NODE_ID}@ws://127.0.0.1:${port}` };
}

/** The dev server MV_WEB_URL names, or one of its own that watches no files and has its own cache, as in page.mjs. */
async function startWeb() {
  if (process.env.MV_WEB_URL) return { url: await webUrl(), close: async () => {} };
  const { createServer: createVite } = await import('vite');
  const root = join(TREE, 'apps/web');
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-voice-test-'));
  const vite = await createVite({
    root, configFile: join(root, 'vite.config.ts'), cacheDir, logLevel: 'error',
    plugins: [{
      name: 'mv-test-alone',
      configResolved(config) { config.server.watch = null; },
      // A local tool publishes the loopback ports that answer it.
      configureServer(server) {
        server.middlewares.use((request, _response, next) => (request.headers['user-agent'] === 'devhub' ? request.socket.destroy() : next()));
      },
    }],
    server: { port: await freePort(), strictPort: true },
  });
  await vite.listen();
  return { url: `http://127.0.0.1:${vite.config.server.port}/`, close: async () => {
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  } };
}

/** What the case that is running has opened and started: each ends one of them. */
const started = [];
/** What its pages threw. */
const errors = [];

/** Serves a copy of a block's folder with a key and a control socket of its own, its corner at 29,29. */
function startHost(folder) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-voice-test-'));
  cpSync(folder, join(dir, 'block'), { recursive: true });
  const child = spawn(process.execPath, [
    join(TREE, 'apps/host/bin/mv-host.mjs'), 'run', join(dir, 'block'), '--node', node.address, '--corner', '29,29',
    '--key', join(dir, 'host.key'), '--rtc-bind', '127.0.0.1', '--direct', '--control', join(dir, 'control.sock'),
  ], { cwd: TREE, stdio: ['ignore', 'ignore', 'inherit'] });
  children.push(child);
  started.push(async () => {
    if (child.exitCode === null) {
      const gone = new Promise((done) => child.once('exit', done));
      child.kill();
      await gone;
    }
    rmSync(dir, { recursive: true, force: true });
  });
}

// Runs in the page before anything of its own. `test` is what the checks read there.
function reachIn(nodePort) {
  const test = (window.test = { made: [], frames: { sent: {}, got: {} }, asked: 0, changes: [] });
  // What goes to the node and comes from it, by the first byte, which is the kind of the message, and the size.
  const count = (way, data) => {
    const bytes = new Uint8Array(data.buffer ?? data);
    const key = `${bytes[data.byteOffset ?? 0]}:${data.byteLength}`;
    test.frames[way][key] = (test.frames[way][key] ?? 0) + 1;
  };
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args);
      this.node = new URL(this.url).port === nodePort;
      if (this.node) this.addEventListener('message', ({ data }) => count('got', data));
    }
    send(data) {
      if (this.node) count('sent', data);
      super.send(data);
    }
  };
  window.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(...args) {
      super(...args);
      this.poses = 0;
      this.frames = 0;
      test.made.push(this);
    }
    createDataChannel(label, options) {
      const channel = super.createDataChannel(label, options);
      if (label === 'pose') channel.addEventListener('message', () => this.poses++);
      // A message of the voice channel longer than a byte is a frame of sound.
      if (label === 'voice') channel.addEventListener('message', ({ data }) => { if (data.byteLength > 1) this.frames++; });
      return channel;
    }
  };
  // `mv` is set once every system has started, and nobody can have been joined by then.
  let mv;
  Object.defineProperty(window, 'mv', { configurable: true, get: () => mv, set(value) {
    mv = value;
    const { voice, audio: { context, master } } = mv.engine;
    test.status = { mic: 'off', listeners: 0, people: [] };
    voice.on('status', (status) => {
      const ids = (people) => people.map(({ id }) => id).sort().join();
      if (ids(status.people) !== ids(test.status.people)) test.changes.push({ at: Date.now(), ids: status.people.map(({ id }) => id) });
      test.status = status;
    });
    const analyser = context.createAnalyser();
    master.connect(analyser);
    const tone = context.createOscillator(), gain = context.createGain();
    tone.connect(gain);
    tone.start();
    navigator.mediaDevices.getUserMedia = async () => {
      test.asked++;
      const out = context.createMediaStreamDestination();
      gain.connect(out);
      return out.stream;
    };
    test.look = async () => {
      const { entities, network } = mv.engine;
      const at = entities.player.drive.head.position;
      const near = {};
      const traffic = (await mv.engine.voice.traffic()).people;
      for (const [id, person] of entities.people) {
        // The connection is the test's to look at: voice does not ask for it. A relayed link has none, and for it the
        // frames that were played stand in for those that came.
        const link = network.voice.link(id), head = person.drawn()?.head.position;
        const one = (near[id] = { route: network.peerRoute(id), open: network.voice.open(id), host: entities.blocks.has(id),
          connection: test.made.indexOf(link?.connection), distance: head ? Math.hypot(head.x - at.x, head.y - at.y, head.z - at.z) : Infinity,
          poses: link?.connection.poses, packets: link ? link.connection.frames : traffic[id]?.frames ?? 0, played: traffic[id]?.frames ?? 0 });
        const stats = link ? await link.connection.getStats() : new Map();
        for (const row of stats.values()) {
          if (row.type === 'transport') one.local = stats.get(stats.get(row.selectedCandidatePairId)?.localCandidateId)?.address;
        }
      }
      const heard = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(heard);
      const { status: { mic, listeners, people }, asked, made } = test;
      return { key: network.key, mic, listeners, people, asked, near, peak: Math.max(...heard), made: made.length,
        sections: made.map((pc) => [pc.localDescription, pc.remoteDescription].reduce((most, each) => Math.max(most, each?.sdp.match(/^m=audio/gm)?.length ?? 0), 0)) };
    };
  } });
}

/**
 * Opens the page as a person of its own, standing at `x`,`z`. It tries the direct way (`?direct`) unless `direct` is
 * false, when it links through nodes alone as a page does by default. With `rtc` false it can make no connection at all.
 */
async function openPage(name, x, z, { direct = true, rtc = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } });
  started.push(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT_MS);
  page.on('pageerror', (error) => errors.push(`${name} threw: ${error.message}`));
  await page.addInitScript(reachIn, new URL(node.address.split('@')[1]).port);
  if (!rtc) await page.addInitScript(noDirect);
  await page.goto(`${web.url}?node=${encodeURIComponent(node.address)}&at=${x},${z}${direct ? '&direct' : ''}`);
  await page.waitForFunction(() => window.mv?.engine.network.key && document.getElementById('hud').textContent.includes('fps'));
  return { name, page, close: () => context.close(), look: () => page.evaluate(() => window.test.look()) };
}

const put = ({ page }, x, z) => page.evaluate(([x, z]) => window.mv.world.rig.position.set(x, 0, z), [x, z]);
const speak = ({ page }) => page.evaluate(() => window.mv.engine.voice.startMic());

/** Looks at all `pages` until what they show passes `is`, and gives it. */
async function until(what, pages, is, within = 15_000) {
  for (const end = Date.now() + within; ; await wait(50)) {
    const seen = await Promise.all(pages.map((each) => each.look()));
    if (is(seen)) return seen;
    if (Date.now() > end) throw new Error(`${what} in ${within} ms: ${JSON.stringify(seen)}`);
  }
}

// What a page shows of the one other person there is. A block's host is no person.
const other = ({ near }) => Object.values(near).find(({ host }) => !host);
const joined = (seen) => seen.people.length === 1 && seen.people[0].state === 'ready';
const apart = (metres) => (seen) => Math.abs((other(seen)?.distance ?? Infinity) - metres) < 0.1;
const hears = (before) => (seen) => joined(seen) && seen.people[0].talking && seen.peak > 0.01 && other(seen).packets > other(before).packets + 10;
/** Waits until each of two draws the other `metres` away with the voice channel open, and then as long as a change may take. */
async function standing(metres, pages) {
  await until(`they do not stand ${metres} m apart with the voice channel open`, pages, (all) => all.every((seen) => apart(metres)(seen) && other(seen).open), WAIT_MS);
  await wait(SETTLED_MS);
  return Promise.all(pages.map((each) => each.look()));
}
/** How many frames of sound and how many poses each page gets in `ms`, in which everybody sways: who stands still sends few poses. */
async function flow(pages, ms = 1000) {
  await Promise.all(pages.map(({ page }) => page.evaluate(() => {
    const { position } = window.mv.world.rig, { z } = position;
    let n = 0;
    const timer = setInterval(() => { position.z = z + Math.sin(n++ / 5) / 10; }, 30);
    window.test.stop = () => { clearInterval(timer); position.z = z; };
  })));
  const before = await Promise.all(pages.map((each) => each.look()));
  await wait(ms);
  const after = await Promise.all(pages.map((each) => each.look()));
  await Promise.all(pages.map(({ page }) => page.evaluate(() => window.test.stop())));
  return after.map((seen, i) => ({ packets: other(seen).packets - other(before[i]).packets, poses: other(seen).poses - other(before[i]).poses }));
}

async function talk() {
  const both = [await openPage('ann', 0, 0), await openPage('bob', 4, 0)];
  const [ann, bob] = both;
  const before = await until('two people 4 m apart are not joined', both, (all) => all.every((seen) => joined(seen) && apart(4)(seen)), WAIT_MS);
  check(before.every(({ asked, mic }) => !asked && mic === 'off'), 'a page asked for the microphone by itself');
  await wait(500);
  check((await flow(both)).every(({ packets }) => packets === 0), 'frames came with no microphone open');

  await ann.page.waitForSelector('#arrival', { state: 'detached' });
  await ann.page.click('#quick-mic');
  const [spoke, heard] = await until('bob does not hear ann', both, ([, seen]) => hears(before[1])(seen));
  check(spoke.mic === 'open' && spoke.listeners === 1 && heard.asked === 0, `ann's page says ${JSON.stringify(spoke)}`);
  check(other(spoke).packets === 0 && spoke.peak < 0.001, 'ann hears somebody who has no microphone open');
  await speak(bob);
  await until('ann does not hear bob while both talk', both, (all) => all.every((seen, i) => hears([spoke, heard][i])(seen)));
  const talking = await flow(both);

  await ann.page.click('#quick-mic');
  await wait(500);
  const muted = await flow(both, 1500);
  check(muted[1].packets === 0 && muted[0].packets > 10, `with ann muted the pages got ${JSON.stringify(muted)}`);
  check(muted.every(({ poses }) => poses > 5), `the poses stopped: ${JSON.stringify(muted)}`);
  await put(bob, 6, 0);
  await until('nobody sees bob move', both, (all) => all.every(apart(6)));
  const quiet = await bob.look();
  check(quiet.peak < 0.001 && joined(quiet), `muted, ann is ${JSON.stringify(quiet)}`);
  await ann.page.click('#quick-mic');
  const end = await until('bob does not hear ann again', both, ([, seen]) => hears(quiet)(seen));
  check(end.every((seen) => seen.made === 1 && seen.sections[0] === 0 && own.includes(other(seen).local)), `their connections are not what they were: ${JSON.stringify(end)}`);
  return `frames in 1 s ${talking.map(({ packets }) => packets)} and poses ${talking.map(({ poses }) => poses)}, bob heard ${heard.peak.toFixed(3)}; muted no frame in 1.5 s and poses ${muted.map(({ poses }) => poses)}`;
}

async function nodeFrames() {
  // Both link only through the node, as pages do unless they are told `?direct`.
  const both = [await openPage('ann', 0, 0, { direct: false }), await openPage('bob', 20, 0, { direct: false })];
  const [, bob] = both;
  await Promise.all(both.map(speak));
  await standing(20, both);
  // What opening the links still has to say to the node is over.
  await wait(3000);
  const frames = () => Promise.all(both.map(({ page }) => page.evaluate(() => structuredClone(window.test.frames))));
  // The relay was opened by a handshake in signals and then carries the link in short relayed frames, so both are
  // something that this count sees.
  const kinds = (page, way, kind) => Object.keys(page[way]).filter((key) => key.startsWith(`${kind}:`));
  for (const page of await frames()) for (const way of ['sent', 'got']) {
    check(kinds(page, way, SIGNAL[way]).length > 0, `no signal was seen ${way} as the relay opened: ${JSON.stringify(page)}`);
    check(kinds(page, way, RELAY_ON[way]).length > 0, `no relayed frame was seen ${way} as the link opened: ${JSON.stringify(page)}`);
  }
  const spell = async (x) => {
    const before = await frames();
    const end = Date.now() + 10_000;
    await wait(1000);
    await put(bob, x, 0);
    await wait(6000);
    const seen = await Promise.all(both.map((each) => each.look()));
    await put(bob, 20, 0);
    await wait(end - Date.now());
    const after = await frames();
    const added = {};
    for (const way of ['sent', 'got']) {
      added[way] = {};
      for (const [i, page] of after.entries()) for (const [key, n] of Object.entries(page[way])) {
        const more = n - (before[i][way][key] ?? 0);
        if (more) added[way][key] = (added[way][key] ?? 0) + more;
      }
    }
    return { seen, added };
  };
  const without = await spell(30);
  const voiced = await spell(10);
  check(without.seen.every((seen) => seen.people.length === 0 && other(seen).packets === 0), 'somebody 30 m away was heard');
  check(voiced.seen.every((seen) => joined(seen) && other(seen).packets > 80), `nobody talked: ${JSON.stringify(voiced.seen)}`);
  console.log(`      kind:size of the frames both pages had with the node in 10 s\n      without voice ${JSON.stringify(without.added)}\n      with voice    ${JSON.stringify(voiced.added)}`);
  let voice = 0, bytes = 0, largest = 0;
  for (const way of ['sent', 'got']) {
    const quiet = without.added[way], loud = voiced.added[way];
    for (const [key, n] of Object.entries(loud)) {
      const [kind, size] = key.split(':').map(Number);
      check(kind !== SIGNAL[way] && kind !== RELAY[way], `with voice ${n} frames ${key} were ${way}`);
      // A message that comes every few seconds falls once more into one spell than into the other.
      const more = n - (quiet[key] ?? 0);
      if (more <= 2) continue;
      // What voice adds is relayed frames, each of one frame of sound.
      check(kind === RELAY_ON[way] && size <= VOICE_FRAME_MAX, `with voice ${n} frames ${key} were ${way}, and ${quiet[key] ?? 0} without`);
      if (way === 'sent') [voice, bytes, largest] = [voice + more, bytes + more * size, Math.max(largest, size)];
    }
  }
  check(voice > 160, `only ${voice} more relayed frames went to the node with voice`);
  return `${voiced.seen.map((seen) => other(seen).packets)} frames of sound, all relayed: ${voice} more frames sent, ${Math.round(bytes / voice)} bytes on average and ${largest} at most, and no signal`;
}

async function distance() {
  const both = [await openPage('ann', 0, 0), await openPage('bob', 20, 0)];
  const [, bob] = both;
  await Promise.all(both.map(speak));
  const none = (all) => all.every((seen) => seen.people.length === 0 && seen.listeners === 0);
  check(none(await standing(20, both)), 'joined at 20 m');
  await put(bob, 14, 0);
  const far = await standing(14, both);
  check(none(far), 'joined at 14 m before they were near');
  await put(bob, 10, 0);
  const near = await until('not heard at 10 m', both, (all) => all.every((seen, i) => hears(far[i])(seen)));
  await put(bob, 14, 0);
  check((await standing(14, both)).every(joined), 'parted at 14 m');
  check((await flow(both)).every(({ packets }) => packets > 10), 'no frames at 14 m');
  await put(bob, 18, 0);
  const parted = await standing(18, both);
  check(none(parted), `still joined at 18 m: ${JSON.stringify(parted)}`);
  const silent = await flow(both, 1500);
  check(silent.every(({ packets, poses }) => packets === 0 && poses > 5), `at 18 m the pages got ${JSON.stringify(silent)}`);
  await put(bob, 10, 0);
  const from = Date.now();
  const again = await until('not heard on coming back', both, (all) => all.every((seen, i) => hears(parted[i])(seen)));
  check(again.every((seen, i) => seen.made === 1 && seen.sections[0] === 0 && other(seen).connection === other(near[i]).connection), `it took another connection, or one has sound: ${JSON.stringify(again)}`);
  return `heard again ${Date.now() - from} ms after coming back, over the same connection`;
}

async function wall() {
  startHost(join(TREE, 'apps/web/tests/runtime/programs/people'));
  const both = [await openPage('ann', 45, 37), await openPage('bob', 33.5, 45)];
  const [ann, bob] = both;
  if ((await ann.page.evaluate(() => window.mv.world.backend)) !== 'webgpu') throw new Error('without WebGPU no inside is drawn');
  // In metres from the middle of the block, which is 8 m wide.
  const stand = ({ page }, x, z) => page.evaluate(([x, z]) => {
    const [{ min, size }] = window.mv.entities.blocks.values();
    window.mv.world.rig.position.set(min.x + size.x / 2 + x, 0, min.z + size.z / 2 + z);
  }, [x, z]);
  const inside = ({ page }, is) => page.waitForFunction((is) => (window.mv.interiors.drawn !== undefined) === is, is);
  const hostOf = ({ near }) => Object.entries(near).find(([, { host }]) => host);
  const none = (all) => all.every((seen) => seen.people.length === 0 && seen.listeners === 0);

  await Promise.all(both.map(speak));
  await stand(ann, 2, 5);
  await stand(bob, -1, 5);
  // A metre from the wall, standing still: at the door, where the inside gets ready.
  for (const { page } of both) await page.waitForFunction(() => ['ready', 'entered'].includes(window.mv.interiors.list()[0]?.state));
  const street = await until('not heard outside', both, (all) => all.every((seen) => hears({ near: { any: { packets: 0 } } })(seen)));
  check(street.every((seen) => hostOf(seen)?.[1].route === 'direct' && hostOf(seen)[1].distance < 12), `the host is not near and linked: ${JSON.stringify(street)}`);
  // A page asks no host to talk. One that did, because it knew of no block yet, would lose nothing by it.
  for (const [i, { page }] of both.entries()) {
    check(await page.evaluate((host) => window.mv.engine.network.voice.send(host, Uint8Array.of(1)), hostOf(street[i])[0]), 'nothing could be sent to the host');
  }
  await wait(SETTLED_MS);
  await stand(ann, 0, 2.5);
  await inside(ann, true);
  const first = await standing(Math.hypot(1, 2.5), both);
  check(none(first), `joined through the wall: ${JSON.stringify(first)}`);
  check((await flow(both)).every(({ packets }) => packets === 0), 'frames came through the wall');
  await stand(bob, -1, 2.5);
  await inside(bob, true);
  await until('not heard inside', both, (all) => all.every((seen, i) => hears(first[i])(seen)));
  await stand(ann, 2, 5);
  await inside(ann, false);
  const end = await standing(Math.hypot(3, 2.5), both);
  check(none(end), `joined through the wall after one went out: ${JSON.stringify(end)}`);
  for (const [i, seen] of end.entries()) {
    const [host, { route }] = hostOf(seen);
    check(route === 'direct' && seen.made === 2, `${both[i].name}'s link to the host did not hold: ${route}, ${seen.made} connections made`);
    check(!(await both[i].page.evaluate((host) => window.test.changes.some(({ ids }) => ids.includes(host)), host)), 'the host was somebody to talk with');
  }
  return 'joined on the street and when both are in, apart with the wall between them, whoever is in; the links to the host held';
}

async function relayed() {
  const both = [await openPage('ann', 0, 0, { direct: false, rtc: false }), await openPage('bob', 4, 0)];
  await Promise.all(both.map(speak));
  await until('they do not see each other relayed', both, (all) => all.every((seen) => apart(4)(seen) && other(seen).route === 'relay'), WAIT_MS);
  // Long enough for bob's page to try a direct connection once more.
  await wait(16_000);
  const seen = await Promise.all(both.map((each) => each.look()));
  check(seen[0].made === 0 && seen[1].made > 0 && seen.every(({ sections }) => sections.every((n) => n === 0)), `the connections are ${JSON.stringify(seen)}`);
  if (seen.every((each) => other(each).open)) {
    const heard = await until('they do not hear each other relayed', both, (all) => all.every((each, i) => hears(seen[i])(each)));
    return `the relay carries the voice channel, and each heard the other: ${heard.map((each) => other(each).played)} frames played`;
  }
  check(seen.every((each) => !other(each).open && each.people.length === 0 && each.mic === 'open' && each.listeners === 0 && each.peak < 0.001),
    `they are ${JSON.stringify(seen)}`);
  return `the relay carries no voice channel here, so neither lists the other, and none of bob's ${seen[1].made} connections has a section for sound`;
}

async function crowd() {
  const size = Number(process.env.MV_CROWD ?? 10);
  const all = await Promise.all(Array.from({ length: size }, (_, i) => openPage(`p${i}`, i * 1.2, 0)));
  const ids = (seen) => seen.people.map(({ id }) => id);
  const pairs = (seen) => {
    const sets = new Map(seen.map((each) => [each.key, ids(each)]));
    check(sets.size === seen.length, 'two pages have one key');
    for (const [key, set] of sets) {
      check(set.length <= 8, `somebody talks with ${set.length}`);
      for (const id of set) check(sets.get(id)?.includes(key), 'one talks with somebody who does not talk with them');
    }
    return [...sets.values()].map((set) => set.length);
  };
  const linked = (seen) => seen.every(({ near }) => Object.values(near).length === seen.length - 1 && Object.values(near).every(({ open }) => open));
  const still = async (what, pages, from) => {
    await until(`${what}: not everybody has an open voice channel to everybody`, pages, linked, WAIT_MS);
    from ??= Date.now();
    const changes = () => Promise.all(pages.map(({ page }) => page.evaluate(() => window.test.changes.at(-1)?.at ?? 0)));
    while (Date.now() - Math.max(...await changes(), from) < 5000) {
      check(Date.now() - from < WAIT_MS, `${what}: it does not settle`);
      await wait(200);
    }
    const seen = await until(`${what}: somebody is not ready`, pages, (seen) => seen.every(({ people }) => people.every(({ state }) => state === 'ready')), 5000);
    return { seen, counts: pairs(seen), took: Math.max(0, Math.max(...await changes()) - from) };
  };
  // Each turns away at most those beyond eight, so no more pairs than that are missing.
  const most = size * (size - 1) / 2, least = most - size * Math.max(0, size - 9);
  const enough = ({ counts }) => check(counts.reduce((sum, n) => sum + n) / 2 >= least, `less than ${least} of ${most} pairs talk: ${counts}`);
  const first = await still(`${size} people`, all);
  enough(first);
  const moved = Date.now();
  await Promise.all(all.map((each, i) => put(each, ((i * 3) % size) * 1.2, i / 10)));
  const full = await still('after all changed places', all, moved);
  enough(full);
  await speak(all[0]);
  const listening = full.seen.slice(1).map((seen) => ids(seen).includes(full.seen[0].key));
  await until('not just those who are joined hear the first', all.slice(1), (seen) => seen.every(({ near }, i) => (near[full.seen[0].key].packets > 10) === listening[i]));
  await all[size - 1].close();
  await until('whoever went is still there', all.slice(0, -1), (seen) => seen.every(({ near }) => !(full.seen[size - 1].key in near)), WAIT_MS);
  const fewer = await still('after one went', all.slice(0, -1));
  check(size > 10 || fewer.counts.every((n) => n === size - 2), `after one went they talk with ${fewer.counts}`);
  return `they talk with ${first.counts}, settled ${first.took} ms after the last link; all moved, with ${full.counts} after ${full.took} ms, and ${listening.filter(Boolean).length} heard the first; one gone, with ${fewer.counts}`;
}

const cases = { talk, node: nodeFrames, distance, wall, relayed, crowd };
const named = process.argv.slice(2);
for (const name of named) {
  if (name in cases) continue;
  console.error(`no case is called ${name}; there are: ${Object.keys(cases).join(', ')}`);
  process.exit(1);
}

const node = await startNode();
const web = await startWeb();
const browser = await chromium.launch({ args: [
  ...(process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean),
  '--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns', '--autoplay-policy=no-user-gesture-required',
] });
let failed = false;
for (const [name, run] of Object.entries(cases)) {
  if (named.length && !named.includes(name)) continue;
  const from = Date.now();
  let line;
  try {
    line = `ok    ${name}: ${await run()}`;
    check(!errors.length, errors.join('; '));
  } catch (error) {
    failed = true;
    line = `FAIL  ${name}: ${error.message}`;
  }
  console.log(`${line} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
  for (const end of started.splice(0)) await end();
  errors.length = 0;
}
await browser.close();
await web.close();
process.exit(failed ? 1 : 0);
