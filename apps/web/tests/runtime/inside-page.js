// The page half of tests/runtime/inside.mjs.
//
// It stands in for what builder GATE and builder SCENE own, in the fewest lines that let the sandbox
// worker (engine/sandbox/inside) and the mirror (engine/sandbox/mirror.ts) be tried for real:
//   - a hidden <iframe sandbox="allow-scripts" srcdoc> whose policy is the one the real frame has
//     (default-src 'none'; script-src '<hash>' 'unsafe-eval' blob:; worker-src blob:), with a frame
//     script that starts the worker and relays messages without reading them;
//   - NO GATE: this page speaks wire.ts Down and Up with the worker itself and believes what comes
//     up, which the real page never does. So nothing here shows what the gate holds;
//   - a renderer and a camera of its own, to see that the mirror's objects draw.
// The script drives it through window.mvTest.
import * as THREE from 'three/webgpu';
import { vec3 } from 'three/tsl';
import { workerSource } from 'mv-engine/sandbox/inside/index.ts';
import { writeGiven } from 'mv-engine/sandbox/control.ts';
import { createMirror } from 'mv-engine/sandbox/mirror.ts';
import { HAND, LIMITS, MAT, PLAYER, TICK } from 'mv-engine/sandbox/wire.ts';

const literal = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
/** The frame's one script: starts the worker, passes messages both ways, reads none. */
const FRAME = `(() => { const worker = new Worker(URL.createObjectURL(new Blob([MV_WORKER], { type: 'text/javascript' }))); worker.onmessage = (event) => parent.postMessage(event.data, '*'); addEventListener('message', (event) => { if (event.source === parent) worker.postMessage(event.data, [...event.ports]); }); })();`;

/** Starts one sandbox. Resolves, once the worker said 'ready', to its port and how long that took. */
async function openSandbox() {
  const t0 = performance.now();
  const script = `const MV_WORKER = ${literal(workerSource())};\n${FRAME}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script));
  let binary = '';
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  const policy = `default-src 'none'; script-src 'sha256-${btoa(binary)}' 'unsafe-eval' blob:; worker-src blob:`;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.style.display = 'none';
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><script>${script}</script>`;
  const fromFrame = [];
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the worker did not say ready in 20 s')), 20000);
    addEventListener('message', (event) => {
      if (event.source !== frame.contentWindow) return;
      fromFrame.push(event.data);
      if (event.data === 'ready') { clearTimeout(timer); resolve(); }
    });
  });
  document.body.append(frame);
  await ready;
  const readyMs = performance.now() - t0;
  const channel = new MessageChannel();
  frame.contentWindow.postMessage({ t: 'port' }, '*', [channel.port2]);
  return { frame, port: channel.port1, readyMs, fromFrame, policy };
}

// A plain stand-in for engine/sandbox/materials.ts, for when that file is not there or `plain` is asked for: numbers, colours, switches and maps, no node tables.
const CLASSES = { standard: THREE.MeshStandardNodeMaterial, physical: THREE.MeshPhysicalNodeMaterial, basic: THREE.MeshBasicNodeMaterial, points: THREE.PointsNodeMaterial, sprite: THREE.SpriteNodeMaterial, line: THREE.LineBasicNodeMaterial };
const plainMaterials = {
  buildUniform: (item) => ({ node: vec3(0, 0, 0), set() {} }),
  buildMaterial(item, alive) {
    const m = new CLASSES[item.type]();
    for (const key of Object.keys(item.num)) { if (key === 'normalScale') m.normalScale.set(item.num[key], item.num[key]); else m[key] = item.num[key]; }
    for (const key of Object.keys(item.colors)) m[key].setRGB(...item.colors[key]);
    for (const key of Object.keys(item.maps)) { const t = alive.tex(item.maps[key]); if (!t) throw new Error(`texture ${item.maps[key]} is not there`); m[key] = t; }
    m.transparent = (item.flags & MAT.TRANSPARENT) !== 0;
    m.side = item.flags & MAT.SIDE_DOUBLE ? THREE.DoubleSide : item.flags & MAT.SIDE_BACK ? THREE.BackSide : THREE.FrontSide;
    if (item.flags & MAT.ADDITIVE) m.blending = THREE.AdditiveBlending;
    if (item.flags & MAT.NO_DEPTH_WRITE) m.depthWrite = false;
    if (item.flags & MAT.FLAT) m.flatShading = true;
    if (item.flags & MAT.VERTEX_COLORS) m.vertexColors = true;
    return m;
  },
};

let renderer = null;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0e14);
const camera = new THREE.PerspectiveCamera(60, 960 / 540, 0.1, 500);
async function draw(view) {
  if (renderer === null) { renderer = new THREE.WebGPURenderer({ canvas: document.getElementById('view'), antialias: true }); await renderer.init(); renderer.shadowMap.enabled = true; }
  if (view) { camera.position.set(...view.eye); camera.lookAt(...view.look); camera.fov = view.fov || 60; camera.updateProjectionMatrix(); }
  const t0 = performance.now();
  await renderer.renderAsync(scene, camera);
  return { ms: performance.now() - t0, backend: renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2', memory: { ...renderer.info.memory }, calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles };
}

/** The bytes of the typed arrays in a list of items, by whether the sandbox copied them or moved the program's own. */
function bytesOf(items, into) {
  for (const item of items) {
    if (item.k === 'geom') { for (const name in item.attrs) into.copied += item.attrs[name].a.byteLength; if (item.index) into.copied += item.index.byteLength; }
    else if (item.k === 'tex') { if (item.data) into.copied += item.data.byteLength; else into.moved += item.w * item.h * 4; }
    else if (item.k === 'uni') into.copied += item.value.byteLength;
    else if (item.k === 'sound') for (const c of item.channels) into.moved += c.byteLength;
  }
}

const sessions = new Map();
let nextSession = 1;

window.mvTest = {
  /**
   * Starts a sandbox with a program and waits until it is built or failed (or `waitMs` went by).
   * spec: { files: { path: text }, main, size, plain, waitMs, keep, role, early, outside, init, name }. `early` is messages of the wire's
   * Down that are posted right behind 'start', so that they come while init still runs. Returns what came up.
   *
   * `outside` asks for the outside phase (the wire's rule 9), `init` is whether the inside is wanted
   * (it is, unless this says false) and `name` is the name of the program's version as plain numbers
   * (32 zeros without it). With the phase asked for, the answer comes back as `outside`: whether an
   * inside follows, the mesh (its bytes as base64) and the failure of the phase, if it says one. The
   * start is then over when the answer says that no inside follows or none was wanted ('outside',
   * or 'failed' if the answer or a message before it said a failure), and a failure before the
   * answer does not end it. `order` is what came up, in order, as far as the order of a start goes:
   * the answer, each failure, 'built', and every line of the log that begins with 'order '.
   */
  async start(spec) {
    const sandbox = await openSandbox();
    let materials = plainMaterials;
    let materialsUsed = 'plain stand-in';
    if (!spec.plain) { try { materials = await import('mv-engine/sandbox/materials.ts'); materialsUsed = 'engine/sandbox/materials.ts'; } catch (error) { materialsUsed = `plain stand-in (materials.ts did not load: ${error.message})`; } }
    const session = {
      id: nextSession++, sandbox, logs: [], fails: [], reports: [], others: [], kinds: {}, bytes: { copied: 0, moved: 0 }, makes: 0, states: 0, built: null, applyMs: 0,
      waiters: [], lastState: null, stateBytes: 0, errors: [],
      // What the program said to the other end of its block, and the actions it declared, each with the moment it came up.
      sends: [], shares: [], acts: [],
      // The answer of the outside phase, or null while there is none, and the order of what came up.
      outside: null, outsides: 0, order: [],
      // The tick that each state with a `ctl` answered, 0 for none.
      ctls: [],
    };
    session.mirror = createMirror({
      buildMaterial: materials.buildMaterial, buildUniform: materials.buildUniform,
      special: { mirror: () => vec3(0.02, 0.02, 0.03), sceneColor: () => vec3(0, 0, 0), bloom: () => vec3(0, 0, 0) },
      other: (item) => session.others.push(item.k === 'drop' ? `drop ${item.what} ${item.ids}` : item.k === 'world' ? { ...item } : { k: item.k, id: item.id, rate: item.rate, gain: item.gain, loop: item.loop, sound: item.sound, channels: item.channels ? item.channels.map((c) => c.length) : undefined }),
      report: (kind, about, message) => session.reports.push({ kind, about, message }),
    });
    scene.add(session.mirror.root);
    sessions.set(session.id, session);
    const encoder = new TextEncoder();
    const files = Object.entries(spec.files).map(([path, text]) => [path, encoder.encode(text)]);
    const done = new Promise((resolve) => { session.settle = resolve; setTimeout(() => resolve('timeout'), spec.waitMs || 20000); });
    sandbox.port.onmessage = (event) => {
      const up = event.data;
      try {
        if (up.t === 'make') {
          session.makes++;
          // Actions are no things of the scene: as the page does (engine/sandbox/program.ts), they are taken out before the mirror.
          const drawn = [];
          for (const item of up.items) {
            if (item.k === 'act') session.acts.push({ id: item.id, label: item.label, at: item.at, distance: item.distance });
            else if (item.k === 'drop' && item.what === 'act') session.acts.push({ drop: item.ids });
            else drawn.push(item);
          }
          for (const item of drawn) session.kinds[item.k] = (session.kinds[item.k] || 0) + 1;
          bytesOf(drawn, session.bytes); const t0 = performance.now(); session.mirror.apply(drawn); session.applyMs += performance.now() - t0;
        }
        else if (up.t === 'send') session.sends.push({ name: up.name, json: up.json, to: up.to, at: performance.now() })
        else if (up.t === 'share') session.shares.push({ set: up.set, del: up.del, at: performance.now() })
        else if (up.t === 'state') {
          session.states++;
          session.stateBytes = up.s.m.byteLength + up.s.slots.byteLength + up.s.im.byteLength + up.s.uv.byteLength + up.s.attrs.reduce((sum, a) => sum + a.a.byteLength, 0);
          session.lastState = { n: up.n, slots: up.s.slots.length, inst: Array.from(up.s.inst), vis: Array.from(up.s.vis), uni: up.s.uni.length / 2, attrs: up.s.attrs.map((a) => `${a.geom}.${a.name}`), bytes: session.stateBytes, ctl: up.s.ctl ? Array.from(up.s.ctl) : null };
          if (up.s.ctl) session.ctls.push(up.n);
          const t0 = performance.now(); session.mirror.applyState(up.s); session.lastState.applyMs = performance.now() - t0;
          for (const waiter of session.waiters.splice(0)) waiter(up.n);
        } else if (up.t === 'log') { session.logs.push({ level: up.level, text: up.text }); if (up.text.startsWith('order ')) session.order.push(up.text.slice(6)); }
        else if (up.t === 'fail') {
          session.fails.push(up);
          session.order.push(`fail ${up.kind}`);
          // While the answer of the outside phase is owed, the start is not over: the answer comes whatever failed.
          if (session.built === null && !(spec.outside && session.outside === null)) session.settle('failed');
        } else if (up.t === 'outside') {
          session.outsides++;
          session.order.push('outside');
          let base64 = null;
          if (up.mesh) {
            const bytes = new Uint8Array(up.mesh.buffer);
            let binary = '';
            for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
            base64 = btoa(binary);
          }
          session.outside = { inside: up.inside, failed: up.failed, mesh: up.mesh && { vertices: up.mesh.vertices, triangles: up.mesh.triangles, bytes: up.mesh.buffer.byteLength, base64 }, keys: Object.keys(up).sort().join(), atMs: performance.now() - t0 };
          if (!up.inside || spec.init === false) session.settle(session.fails.length > 0 || up.failed ? 'failed' : 'outside');
        } else if (up.t === 'built') { session.built = up.ms; session.builtAt = performance.now(); session.order.push('built'); session.settle('built'); }
      } catch (error) { session.errors.push(String(error && error.stack || error)); }
    };
    const t0 = performance.now();
    sandbox.port.postMessage({ t: 'start', main: spec.main, files, size: spec.size || [24, 22, 19], limits: { ...LIMITS, ...(spec.limits || {}) }, backend: 'webgpu', immersive: false, seed: crypto.getRandomValues(new Uint8Array(32)), role: spec.role || 'visitor', outside: spec.outside === true, init: spec.init !== false, name: Uint8Array.from(spec.name || new Array(32).fill(0)) }, files.map((f) => f[1].buffer));
    for (const message of spec.early || []) sandbox.port.postMessage(message);
    const outcome = await done;
    // 'built' comes after the make and the state of init, in order, so everything is applied by now.
    return { session: session.id, outcome, readyMs: sandbox.readyMs, startToAppliedMs: performance.now() - t0, materialsUsed, ...this.read(session.id) };
  },

  /** What a session holds now. */
  read(id) {
    const s = sessions.get(id);
    let drawnThings = 0, lights = 0, triangles = 0;
    s.mirror.root.traverse((o) => {
      if (o.isLight) lights++;
      else if (o.isMesh || o.isSprite || o.isPoints || o.isLine) {
        drawnThings++;
        if (o.isMesh && o.geometry) { const g = o.geometry; const n = g.index ? g.index.count : g.attributes.position.count; triangles += Math.min(n, g.drawRange.count) / 3 * (o.isInstancedMesh ? o.count : 1); }
      }
    });
    return {
      logs: s.logs.slice(), fails: s.fails.slice(), reports: s.reports.slice(), others: s.others.slice(), kinds: { ...s.kinds }, bytes: { ...s.bytes }, makes: s.makes, states: s.states, builtMs: s.built,
      applyMs: s.applyMs, lastState: s.lastState, errors: s.errors.slice(), mirror: { drawnThings, lights, triangles, envThings: s.mirror.envRoot.children.length, lightsVersion: s.mirror.lightsVersion }, fromFrame: s.sandbox.fromFrame.slice(),
      sends: s.sends.slice(), shares: s.shares.slice(), acts: s.acts.slice(), now: performance.now(),
      outside: s.outside, outsides: s.outsides, order: s.order.slice(), ctls: s.ctls.slice(),
    };
  },

  /** Posts one message of the wire's Down to the worker as it is: there is no gate here to hold it to anything. */
  down(id, message) { sessions.get(id).sandbox.port.postMessage(message); },

  /**
   * Sends one tick and waits for its answer. spec: { n, time, delta, feet, head, rotation (the head's), given: { held, move, keys: [code] },
   * floats (how many of the tick's are sent), hands: [hand, hand], others: [{ id, position, head, rotation, left, right }] },
   * a hand being { position, rotation } or null. Returns the round trip in ms, or -1 if no answer came.
   */
  async tick(id, spec) {
    const s = sessions.get(id);
    const others = spec.others || [];
    const f = new Float32Array(TICK.OTHERS + 1 + others.length * PLAYER.LENGTH);
    f[TICK.TIME] = spec.time || 0; f[TICK.DELTA] = 1 / 60; f[TICK.HEAD + 1] = 1.6; f[TICK.HEAD_ROTATION + 3] = 1; f[TICK.GROUNDED] = 1;
    const hand = (at, h) => { if (!h) return; f[at + HAND.TRACKED] = 1; f.set(h.position, at + HAND.POSITION); f.set(h.rotation || [0, 0, 0, 1], at + HAND.ROTATION); };
    (spec.hands || []).forEach((h, which) => hand(TICK.HANDS + which * HAND.LENGTH, h));
    if (spec.delta !== undefined) f[TICK.DELTA] = spec.delta;
    f.set(spec.feet || [0, 0, 0], TICK.FEET);
    f.set(spec.head || [0, 1.6, 0], TICK.HEAD);
    f.set(spec.rotation || [0, 0, 0, 1], TICK.HEAD_ROTATION);
    if (spec.given) writeGiven(f, { held: 0, move: [0, 0], grounded: true, ...spec.given, keys: new Set(spec.given.keys) });
    f[TICK.OTHERS] = spec.count === undefined ? others.length : spec.count;
    others.forEach((o, n) => {
      const at = TICK.OTHERS + 1 + n * PLAYER.LENGTH;
      f[at + PLAYER.ID] = o.id; f.set(o.position || [0, 0, 0], at + PLAYER.POSITION); f.set(o.head || [0, 1.6, 0], at + PLAYER.HEAD); f.set(o.rotation || [0, 0, 0, 1], at + PLAYER.HEAD_ROTATION);
      hand(at + PLAYER.LEFT, o.left); hand(at + PLAYER.RIGHT, o.right);
    });
    const t0 = performance.now();
    const answered = new Promise((resolve) => s.waiters.push(resolve));
    s.sandbox.port.postMessage({ t: 'tick', n: spec.n, f: spec.floats ? f.slice(0, spec.floats) : f });
    const n = await Promise.race([answered, new Promise((resolve) => setTimeout(() => resolve(-1), 5000))]);
    return n === -1 ? -1 : performance.now() - t0;
  },

  /** Ticks for `ms` milliseconds at about sixty a second, all with this time. Returns how many were answered. */
  async ticksFor(id, ms, startN, time) {
    const until = performance.now() + ms;
    let n = 0;
    while (performance.now() < until) {
      if ((await this.tick(id, { n: startN + n, time })) < 0) break;
      n++;
      await new Promise((resolve) => setTimeout(resolve, 12));
    }
    return n;
  },

  enter(id) { sessions.get(id).sandbox.port.postMessage({ t: 'enter' }); },
  leave(id) { sessions.get(id).sandbox.port.postMessage({ t: 'leave' }); },

  /** Sends `count` ticks, each after the one before was answered. Returns the round trips in ms (tick posted to state applied). */
  async ticks(id, count, startN, time0) {
    const s = sessions.get(id);
    const trips = [];
    for (let i = 0; i < count; i++) {
      const f = new Float32Array(TICK.LENGTH);
      f[TICK.TIME] = (time0 || 0) + i / 60; f[TICK.DELTA] = 1 / 60; f[TICK.HEAD + 1] = 1.6; f[TICK.HEAD_ROTATION + 3] = 1; f[TICK.GROUNDED] = 1;
      const t0 = performance.now();
      const answered = new Promise((resolve) => s.waiters.push(resolve));
      s.sandbox.port.postMessage({ t: 'tick', n: (startN || 1) + i, f });
      const n = await Promise.race([answered, new Promise((resolve) => setTimeout(() => resolve(-1), 5000))]);
      if (n === -1) { trips.push(-1); break; }
      trips.push(performance.now() - t0);
    }
    return { trips, ...this.read(id) };
  },

  draw,

  /** A matrix of the mirror, to see that it moved: the position of the nth drawn thing. */
  positionOf(id, name) { const o = sessions.get(id).mirror.root.children.find((c) => c.name === name); return o ? [o.matrix.elements[12], o.matrix.elements[13], o.matrix.elements[14]] : null; },

  /** Asks the worker to stop through the frame, and says whether it answered 'stopped'. */
  async stop(id) {
    const s = sessions.get(id);
    s.sandbox.frame.contentWindow.postMessage('stop', '*');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const answered = s.sandbox.fromFrame.includes('stopped');
    s.sandbox.frame.remove();
    scene.remove(s.mirror.root);
    s.mirror.dispose();
    sessions.delete(id);
    return answered;
  },
};
window.mvTestReady = true;
