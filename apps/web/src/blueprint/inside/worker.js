// The script of the worker inside the sandboxed frame: the one place a stranger's module runs at a
// visitor (decision 42).
//
// The page (../sandbox.ts) puts this text behind one line that holds what surrounds a module,
// `const MV_SCRIPTS = [writer.js, prelude.js];`, the same two files the host compiles in
// (crates/blueprint/js). They are evaluated here as the scripts they are, and leave
// globalThis.mvBuild behind.
//
// One job comes in at a time and exactly one answer goes out for it:
//   in   { id, cap, module, assets, blobs, params, size, seed }
//        `module` and `assets` name blobs by their hashes; `blobs` is [hash, bytes] for each of
//        them this worker was not sent before; `cap` is the longest buffer a mesh may have.
//   out  { id, vertices, triangles, buffer }       the mesh, its buffer moved
//   or   { id, kind, message, line, column }       why there is none
//
// The last message of a pass is 'stop'. This script answers 'stopped' and closes the worker, so
// that nothing in it runs again. The page takes that answer as proof that the host's code is at
// rest, and lets go of the host's crash mark on it (../sandbox.ts). A worker that a module holds
// never gets to answer, and that is what the page then knows.
//
// What keeps the module from the network and from every origin's storage is the frame's policy,
// not this file. What this file keeps is the page's thread. A message is copied on that thread
// in most browsers, at about a second for every 100 MiB, and so is every error nobody caught. So
// the module is left no way to send either: postMessage is taken from it, every error is caught
// here, and an answer is made of two counts, one buffer of a checked length and a few short
// texts, with built-ins that were put aside before any module ran. The module shares this realm
// and can change every built-in afterwards, which is why nothing below calls one by its name.
// The page still believes no answer: it checks the shape again, and whether the bytes are a mesh
// is for the check outside (mv_mesh::place).
(() => {
  'use strict';
  const scope = self;
  const post = scope.postMessage.bind(scope);
  const evaluate = scope.importScripts.bind(scope);
  const urlOf = URL.createObjectURL.bind(URL);
  const forget = URL.revokeObjectURL.bind(URL);
  const BlobOf = Blob;
  const apply = Reflect.apply;
  const cut = String.prototype.slice;
  const find = String.prototype.indexOf;
  const match = RegExp.prototype.exec;
  const byteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;
  // An engine that does not know `resizable` has no buffer that can grow.
  const resizable = (Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable') || {}).get;
  const close = scope.close.bind(scope);
  const prevent = Event.prototype.preventDefault;
  const stop = Event.prototype.stopImmediatePropagation;
  const dataOf = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data').get;

  // An error nobody caught is passed on to the frame, on the page's thread, unless it is caught
  // here. This listener is the first and hears the event before any other, so no module can keep
  // the event from it. It also keeps the event from every listener of a module: an error thrown
  // by a listener while an error is told has no event of its own, so nothing here could catch it.
  for (const type of ['error', 'unhandledrejection']) {
    scope.addEventListener(type, (event) => {
      apply(prevent, event, []);
      apply(stop, event, []);
    }, { capture: true });
  }

  // The network and the storage are shut by the frame's policy, and taking their names away is
  // the second line only. Without Worker a module that loops holds one thread and no more.
  // Without postMessage and reportError it has nothing to send. Without timers and the scheduler
  // it has no task of its own to run in once its build has returned, and close is this script's
  // to call, since a closed worker answers no build. Code of a module can still run after its
  // build returned: a promise of the engine's own (Blob.text, import) calls it back, and so does a
  // chain of promises that never ends. Such work holds up the next build of the same host and
  // nobody else's, and the page's own worker gives a build that ran into the clock behind another
  // module one more try before it holds it to be at fault (../chunks.ts).
  const TAKEN_AWAY = [
    'Worker', 'SharedWorker', 'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport',
    'importScripts', 'indexedDB', 'caches', 'BroadcastChannel', 'MessageChannel', 'MessagePort',
    'setTimeout', 'setInterval', 'requestAnimationFrame', 'scheduler', 'close', 'postMessage', 'reportError',
    // A canvas of the worker's own gives a module a graphics context with no page in between: its
    // own shaders on the visitor's GPU, loops and all, which was measured to take the page's
    // pictures from 60 a second to 7. A build draws nothing, so the canvas goes, and with it the
    // coders that reach the same hardware.
    'OffscreenCanvas', 'VideoDecoder', 'VideoEncoder', 'ImageDecoder',
  ];
  for (const name of TAKEN_AWAY) {
    for (let holder = scope; holder; holder = Object.getPrototypeOf(holder)) {
      try { delete holder[name]; } catch (_) { /* a browser that keeps it has the policy still */ }
    }
  }
  // WebGPU, where a browser gives it to a worker.
  try { delete Object.getPrototypeOf(scope.navigator).gpu; } catch (_) { /* none to take */ }

  for (const script of MV_SCRIPTS) {
    const url = urlOf(new BlobOf([script], { type: 'text/javascript' }));
    try { evaluate(url); } finally { forget(url); }
  }
  const build = globalThis.mvBuild;

  /** Every blob this worker was sent, by its hash. */
  const held = new Map();
  /** Every module that was loaded, by its hash: its URL, and its namespace or why it did not load. */
  const modules = new Map();

  /** The most characters of a failure's kind and of its message that are sent up. The page cuts them again. */
  const MAX_KIND = 32;
  const MAX_MESSAGE = 1000;
  /** The most characters a line and a column take behind the module's URL in a stack. */
  const MAX_PLACE = 32;

  /** The start of anything as text, of at most so many characters. A template gives a string or throws, and the cut is the one put aside. */
  const text = (value, most) => apply(cut, `${value}`, [0, most]);

  /**
   * Why a job gave no mesh. The line and the column are those of the first frame of the error's
   * stack that lies in the module's own file. Whatever was thrown is a stranger's, so every
   * reading of it is guarded, and what is sent is short text and whole numbers whatever it was.
   */
  function failure(id, kind, error, url) {
    let message = 'the error cannot be read';
    let line;
    let column;
    try {
      const said = error ? error.kind : undefined;
      if (typeof said === 'string') kind = said;
      const told = error ? error.message : undefined;
      message = text(told !== undefined ? told : error, MAX_MESSAGE);
      const stack = `${(error && error.stack) || ''}`;
      const at = url ? apply(find, stack, [url + ':']) : -1;
      const place = at < 0 ? null : apply(match, /^(\d+):(\d+)/, [apply(cut, stack, [at + url.length + 1, at + url.length + 1 + MAX_PLACE])]);
      if (place) {
        line = place[1] >>> 0;
        column = place[2] >>> 0;
      }
    } catch (_) { /* the message says so */ }
    return { id, kind: text(kind, MAX_KIND), message, line, column };
  }

  /** Loads a module once. import() is the only way in: the frame's policy allows no code from text. */
  async function load(hash) {
    let module = modules.get(hash);
    if (!module) {
      module = { url: urlOf(new BlobOf([held.get(hash)], { type: 'text/javascript' })), namespace: undefined, error: undefined };
      modules.set(hash, module);
      try { module.namespace = await import(module.url); } catch (error) { module.error = error === undefined ? new Error('the module threw undefined') : error; } finally { forget(module.url); }
    }
    return module;
  }

  /** Runs one job and posts its one answer. */
  async function run({ id, cap, module: name, assets: names, blobs, params, size, seed }) {
    let module;
    let answer;
    let moved = [];
    try {
      for (const [hash, bytes] of blobs) held.set(hash, bytes);
      module = await load(name);
      if (module.error !== undefined) answer = failure(id, 'load', module.error, module.url);
      else {
        const assets = names.map((hash) => held.get(hash));
        const mesh = build(module.namespace, { params, size, assets, seed });
        // A module can reach past the writer and have it hand over anything, so each of these three readings may run its code:
        // a count through its valueOf, the buffer through a getter. The length is therefore read last, when no code of the
        // module runs any more before the answer is posted, and from a buffer that cannot grow by itself. Both are read with
        // getters that were put aside, which throw for whatever is not a buffer.
        const vertices = mesh.vertices >>> 0;
        const triangles = mesh.triangles >>> 0;
        const buffer = mesh.buffer;
        const grows = resizable !== undefined && apply(resizable, buffer, []);
        const length = apply(byteLength, buffer, []);
        if (grows) answer = failure(id, 'mesh-length', 'the mesh is in a buffer that can be resized, so its length is not known', undefined);
        else if (length > cap) answer = failure(id, 'mesh-length', `the mesh is ${length} bytes, and one at its caps is ${cap}`, undefined);
        else {
          answer = { id, vertices, triangles, buffer };
          moved = [buffer];
        }
      }
    } catch (error) {
      answer = failure(id, 'threw', error, module && module.url);
    }
    try { post(answer, moved); } catch (error) { post(failure(id, 'threw', error, undefined)); }
  }

  scope.addEventListener('message', (event) => {
    // Only the frame's own message is a job: an event a module made up is not trusted, and no script can make that flag up.
    if (!event.isTrusted) return;
    // The job is read before anything of a module can run again, and no listener a module left behind hears of it.
    apply(stop, event, []);
    const job = apply(dataOf, event, []);
    if (job === 'stop') {
      // The pass is over. Nothing between here and the end of this listener calls a name a module could have replaced, and
      // a closed worker starts no task again, so the answer is true when the page reads it.
      post('stopped');
      close();
      return;
    }
    run(job);
  }, { capture: true });

  post('ready');
})();
