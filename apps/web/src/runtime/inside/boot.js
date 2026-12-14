// The runtime of the sandbox worker: what runs a block's program for the whole visit.
//
// This file is one function. ./assemble.ts wraps it and calls it with the texts of the other parts
// (three core, the node kit, ./remote.js, ./mv.js) and the tables of ../wire.ts, so that nothing of
// the runtime is a global a program can read by name. The worker is a CLASSIC worker started from a
// blob: URL by the sandboxed frame (../host.ts): a module worker from a blob: URL does not start
// inside a sandboxed frame in Chromium. Modules are loaded with import(), which a classic worker has.
//
// WHAT HOLDS THE WALL, AND WHAT THIS FILE HOLDS
//
// The frame's policy keeps a program from the network and from every origin's storage, and the gate
// (../gate.ts) checks every message that goes up. This file proves nothing to the page: the program
// shares this realm with three, the kit and everything below, and can replace any built-in after its
// first line has run. So nothing here is a check the page relies on. What this file does hold:
//
// 1. No graphics context of the program's own. The policy does not cover OffscreenCanvas, and a
//    WebGL or WebGPU context in a worker is the program's own shaders on the visitor's GPU with no
//    page in between. getContext is replaced, before any stranger's code runs, by a function that
//    gives a '2d' context and null for everything else. It calls the original through a Reflect.apply
//    held in this closure and passes the literal '2d', never the caller's value, so replacing
//    Function.prototype.call or handing in an object that changes its mind does nothing. The
//    replacement cannot be written over or deleted, and the original function is held nowhere a
//    program can reach: a worker has no other realm to fetch a fresh one from (no frames, and Worker
//    is taken away below). navigator.gpu and navigator.ml go with it, and the coders that reach the
//    same hardware.
// 2. The names of the network and of storage are taken away, as the second line behind the policy.
// 3. The worker's own postMessage and close are taken away. The runtime keeps its copies: what goes
//    to the frame's thread (which is the page's thread in most browsers) is two short strings.
//
// THE START, on the worker's own channel, through the frame, which relays and reads nothing:
//   up    'ready'                          once, when three core, the kit, remote and mv are evaluated
//   down  { t: 'port' } with a MessagePort  from then on everything is on that port (../wire.ts)
//   down  'stop'                           answered with 'stopped'; the worker then closes itself
//
// ON THE PORT, as ../wire.ts says: 'start' loads the program's modules and calls init; 'enter',
// 'tick' (frame, then what changed is sent: ./remote.js) and 'leave' follow.
//
// MODULES. A program is ES modules as files. Each file's static imports are found by a small scanner
// (comments, strings, templates and regular expressions are stepped over), every specifier is
// replaced by the blob: URL of the module it names, and the files are imported one by one,
// dependencies first, so a failure names its file. 'three', 'three/tsl' and 'mv' are modules made
// here. Nothing is fetched from anywhere: a blob: URL is this worker's own memory. import() with a
// computed name and import.meta are left as written and fail when they run.
//
// FAILURES, by the kinds of the contract (FailureKind): file-missing, import-unknown, import-cycle,
// syntax, no-init, threw. The place (file, line, column) is read from the error's stack where the
// engine writes one: it does for an error that was thrown, and Chromium writes none for a module
// that does not parse, so `syntax` names the file only there. A throw in init is one 'fail' and no
// interior. A throw in frame, enter, leave, a timer or a promise is sent once for each distinct
// message, and the calls go on.
//
// HOW MUCH IS SENT. The gate ends a sandbox that sends more than MAX_MESSAGES_A_SECOND. A program
// that logs in a loop or calls flush() a thousand times must not end itself that way, so logs,
// failures and flushes are counted here and dropped past a budget, with one line that says so.
function boot(MV_PARTS, MV_WIRE) {
  'use strict';
  const scope = self;

  // Put aside before any stranger's code runs. A program can replace every one of these names
  // afterwards; the copies here are what the runtime calls.
  const apply = Reflect.apply;
  const post = scope.postMessage.bind(scope);
  const close = scope.close.bind(scope);
  const evaluate = scope.importScripts.bind(scope);
  const urlOf = URL.createObjectURL.bind(URL);
  const forget = URL.revokeObjectURL.bind(URL);
  const BlobOf = Blob;
  const now = performance.now.bind(performance);
  const getter = (holder, name) => Object.getOwnPropertyDescriptor(holder, name).get;
  const dataOf = getter(MessageEvent.prototype, 'data');
  const portsOf = getter(MessageEvent.prototype, 'ports');
  const portPost = MessagePort.prototype.postMessage;
  const listen = EventTarget.prototype.addEventListener;
  const prevent = Event.prototype.preventDefault;
  const decoder = new TextDecoder('utf-8');
  const decode = TextDecoder.prototype.decode;
  const SyntaxErrorOf = SyntaxError;
  const consoleOf = scope.console;

  const MAX_TEXT = MV_WIRE.MAX_TEXT_CHARS;
  /** Of the gate's MAX_MESSAGES_A_SECOND, what logs, failures and flushes may use in one second. Ticks are always answered. */
  const SOFT_BUDGET = { log: MV_WIRE.MAX_LOGS_A_SECOND - 1, fail: 20, flush: 60 };

  /** The start of anything as text. Whatever a program throws or logs is a stranger's value: reading it may throw. */
  const text = (value) => {
    try { return `${typeof value === 'string' ? value : (value && value.stack && value.message !== undefined ? value.message : value)}`.slice(0, MAX_TEXT); }
    catch (_) { return 'a value that cannot be read'; }
  };

  // ------------------------------------------------------------------------------------------
  // Sending
  // ------------------------------------------------------------------------------------------

  let port = null;
  let stopped = false;
  const timing = { core: 0, ready: 0 };
  const spent = { second: 0, log: 0, fail: 0, flush: 0, saidSo: false };

  /** Whether one more message of a soft kind fits in this second. */
  function afford(kind) {
    const second = Math.floor(now() / 1000);
    if (second !== spent.second) { spent.second = second; spent.log = 0; spent.fail = 0; spent.flush = 0; spent.saidSo = false; }
    if (spent[kind] >= SOFT_BUDGET[kind]) return false;
    spent[kind]++;
    return true;
  }

  function send(message, transfer) {
    if (port === null || stopped) return;
    try { apply(portPost, port, [message, transfer || []]); }
    catch (error) {
      // Something in the message could not be cloned or moved. That is the runtime's fault or a
      // program that changed a built-in under it: say so in a message that always clones.
      try { apply(portPost, port, [{ t: 'log', level: 2, text: `the runtime could not send '${text(message && message.t)}': ${text(error)}` }, []]); } catch (_) { /* nothing left to say it with */ }
    }
  }

  function log(level, value) {
    if (!afford('log')) {
      // The one line that says so is the last of the gate's own count for this second.
      if (!spent.saidSo) { spent.saidSo = true; send({ t: 'log', level: 1, text: `more than ${SOFT_BUDGET.log} lines of the log in one second: the rest of this second's are dropped` }); }
      return;
    }
    send({ t: 'log', level, text: text(value) });
  }

  // ------------------------------------------------------------------------------------------
  // Errors nobody caught: a timer's, a promise's
  // ------------------------------------------------------------------------------------------

  /** Where each module of the program was put: its blob: URL by its path, to find a file in a stack. */
  const urls = new Map();
  /** Messages of failures already sent, so that a frame that throws sixty times a second is one line. */
  const told = new Set();

  /** The first place in an error's stack that lies in a file of the program. */
  function place(error) {
    const found = {};
    let stack = '';
    try { stack = `${error && error.stack}`; } catch (_) { return found; }
    const named = /mv-program:\/\/\/([^\s:()]+):(\d+):(\d+)/.exec(stack);
    if (named) { found.file = named[1].slice(0, MAX_TEXT); found.line = +named[2]; found.column = +named[3]; return found; }
    for (const [path, url] of urls) {
      const at = stack.indexOf(url);
      if (at < 0) continue;
      const numbers = /^:(\d+):(\d+)/.exec(stack.slice(at + url.length, at + url.length + 32));
      found.file = path.slice(0, MAX_TEXT);
      if (numbers) { found.line = +numbers[1]; found.column = +numbers[2]; }
      return found;
    }
    // Firefox and Safari say where a module did not parse on the error itself.
    try { if (typeof error.lineNumber === 'number') { found.line = error.lineNumber; if (typeof error.columnNumber === 'number') found.column = error.columnNumber; } } catch (_) { /* no place */ }
    return found;
  }

  /** Sends a failure. `once` drops one whose message was sent before. */
  function fail(kind, error, extra, once) {
    const message = text(error);
    if (once) {
      if (told.has(message) || told.size >= 500 || !afford('fail')) return;
      told.add(message);
    }
    const out = { t: 'fail', kind, message, ...(extra || {}), ...place(error) };
    for (const key of ['line', 'column']) if (!(Number.isInteger(out[key]) && out[key] >= 0 && out[key] < 2 ** 31)) delete out[key];
    if (typeof out.file !== 'string') delete out.file;
    send(out);
  }

  // These listeners are the first, so they hear an error before any listener of the program. An
  // error nobody caught would otherwise be passed on to the frame, on the page's thread.
  apply(listen, scope, ['error', (event) => { apply(prevent, event, []); let error; try { error = event.error === undefined || event.error === null ? event.message : event.error; } catch (_) { error = 'an error that cannot be read'; } fail('threw', error, null, true); }, { capture: true }]);
  apply(listen, scope, ['unhandledrejection', (event) => { apply(prevent, event, []); let reason; try { reason = event.reason; } catch (_) { reason = 'a rejection that cannot be read'; } fail('threw', reason, null, true); }, { capture: true }]);

  // ------------------------------------------------------------------------------------------
  // The parts: three core, the kit, remote, mv
  // ------------------------------------------------------------------------------------------

  const blobOf = (source) => urlOf(new BlobOf([source], { type: 'text/javascript' }));
  /** Evaluates one classic script of the runtime. */
  const run = (source, name) => { const url = blobOf(`${source}\n//# sourceURL=mv-runtime:///${name}`); try { evaluate(url); } finally { forget(url); } };

  /** The names a module of three/webgpu has and three core has not, each given the core class it stands for. */
  const ALIASES = {
    MeshStandardNodeMaterial: 'MeshStandardMaterial', MeshPhysicalNodeMaterial: 'MeshPhysicalMaterial', MeshBasicNodeMaterial: 'MeshBasicMaterial',
    SpriteNodeMaterial: 'SpriteMaterial', PointsNodeMaterial: 'PointsMaterial', LineBasicNodeMaterial: 'LineBasicMaterial',
  };
  const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

  async function start() {
    const t0 = now();
    // three core is an ES module: it is imported as one, from this worker's own memory. Its URL is
    // kept for as long as the worker lives, since the program's modules import it by that URL.
    const coreUrl = blobOf(MV_PARTS.core);
    const THREE = await import(coreUrl);
    timing.core = now() - t0;

    run(MV_PARTS.kit, 'kit/tsl.js');
    const kit = scope.__mv_tsl;
    delete scope.__mv_tsl;
    if (!kit || typeof kit.encode !== 'function' || typeof kit.isNode !== 'function' || !kit.exports) throw new Error('the node kit did not leave __mv_tsl behind');
    run(MV_PARTS.remote, 'inside/remote.js');
    const makeRemote = scope.__mv_remote;
    delete scope.__mv_remote;
    run(MV_PARTS.mv, 'inside/mv.js');
    const makeMv = scope.__mv_mv;
    delete scope.__mv_mv;

    takeNamesAway();

    /** The modules a program imports by a bare name, each a blob: URL. Made once: every file of the program shares them. */
    const builtin = {};
    const hold = {};
    const HOLD = '__mv_hold';
    scope[HOLD] = hold;
    const aliasLines = Object.entries(ALIASES).filter(([, to]) => to in THREE).map(([name, to]) => `export { ${to} as ${name} } from ${JSON.stringify(coreUrl)};`);
    builtin.three = blobOf(`export * from ${JSON.stringify(coreUrl)};\n${aliasLines.join('\n')}\n`);
    hold.tsl = kit.exports;
    builtin['three/tsl'] = blobOf(`const kit = self.${HOLD}.tsl;\nexport const { ${Object.keys(kit.exports).filter((name) => IDENTIFIER.test(name) && name !== 'default').join(', ')} } = kit;\n`);

    const runtime = { limits: null, remote: null, mv: null, program: null, alive: false, frame: makeFrame() };

    apply(listen, scope, ['message', (event) => {
      const data = apply(dataOf, event, []);
      if (data === 'stop') { stopped = true; post('stopped'); close(); return; }
      if (port !== null || data === null || typeof data !== 'object' || data.t !== 'port') return;
      const given = apply(portsOf, event, [])[0];
      if (!given) return;
      port = given;
      // For whoever measures: how long this worker took to come up.
      send({ t: 'log', level: 0, text: `runtime: three core evaluated in ${Math.round(timing.core)} ms, ready in ${Math.round(timing.ready)} ms` });
      port.onmessage = (down) => { if (!stopped) onDown(apply(dataOf, down, [])); };
    }]);

    function onDown(d) {
      if (d === null || typeof d !== 'object') return;
      if (d.t === 'start') { if (runtime.limits === null) begin(d).catch((error) => fail('threw', error)); return; }
      if (!runtime.alive) return;
      if (d.t === 'enter') { call('enter'); sync(0); }
      else if (d.t === 'leave') { call('leave'); sync(0); }
      else if (d.t === 'tick') { readTick(runtime.frame, d.f); call('frame', runtime.frame); sync(d.n); }
      // A 'report' is for the author's tools, which read it at the page. Nothing in here needs it.
    }

    /** Calls one of the program's functions. A throw is reported and the visit goes on. */
    function call(name, argument) {
      const fn = runtime.program[name];
      if (typeof fn !== 'function') return;
      try {
        const result = fn(argument);
        if (result && typeof result.then === 'function') result.then(undefined, (error) => fail('threw', error, null, true));
      } catch (error) { fail('threw', error, null, true); }
    }

    function sync(n) {
      try { runtime.remote.sync(n); }
      catch (error) { fail('threw', new Error(`the scene could not be sent: ${text(error)}`), null, true); if (n !== 0) send({ t: 'state', n, s: runtime.remote.emptyState() }); }
    }

    async function begin(d) {
      const t1 = now();
      runtime.limits = d.limits;
      const files = new Map();
      for (const pair of d.files) files.set(normal(pair[0]), pair[1]);
      const made = makeMv(THREE, { files, flush: () => { if (runtime.remote && afford('flush')) sync(0); } });
      runtime.mv = made;
      runtime.remote = makeRemote(THREE, kit, MV_WIRE, { limits: d.limits, send, log, now, mv: made.state, scene: made.mv.scene });
      hold.mv = made.mv;
      builtin.mv = blobOf(`const mv = self.${HOLD}.mv;\nexport const { ${Object.keys(made.mv).join(', ')} } = mv;\nexport default mv;\n`);

      let namespace;
      try { namespace = await load(files, normal(d.main), builtin); }
      catch (error) { fail(error && error.mvKind ? error.mvKind : 'threw', error, error && error.mvFile ? { file: error.mvFile } : null); return; }
      finally { delete scope[HOLD]; }
      if (typeof namespace.init !== 'function') { fail('no-init', `${d.main} exports no function init`, { file: text(d.main) }); return; }
      runtime.program = namespace;
      const block = { size: [d.size[0], d.size[1], d.size[2]], limits: Object.freeze({ ...d.limits }), backend: d.backend, immersive: d.immersive, seed: d.seed };
      try { await namespace.init(Object.freeze(block)); }
      catch (error) { fail('threw', error); return; }
      runtime.alive = true;
      sync(0);
      send({ t: 'built', ms: Math.round(now() - t1) });
    }

    timing.ready = now() - t0;
    post('ready');
  }

  // ------------------------------------------------------------------------------------------
  // Names
  // ------------------------------------------------------------------------------------------

  function takeNamesAway() {
    // No graphics context but '2d' (see the top of the file).
    const Canvas = scope.OffscreenCanvas;
    if (Canvas) {
      const original = Canvas.prototype.getContext;
      const getContext = function getContext(kind) { return kind === '2d' ? apply(original, this, ['2d', arguments.length > 1 ? arguments[1] : undefined]) : null; };
      Object.defineProperty(Canvas.prototype, 'getContext', { value: getContext, writable: false, configurable: false, enumerable: true });
    }
    const TAKEN_AWAY = [
      'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport',
      'RTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport', 'RTCDtlsTransport', 'RTCSctpTransport', 'RTCRtpSender', 'RTCRtpReceiver',
      'RTCRtpScriptTransformer', 'RTCEncodedVideoFrame', 'RTCEncodedAudioFrame', 'webkitRTCPeerConnection',
      'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'importScripts',
      'webkitRequestFileSystem', 'webkitRequestFileSystemSync', 'webkitResolveLocalFileSystemURL', 'webkitResolveLocalFileSystemSyncURL',
      'VideoDecoder', 'VideoEncoder', 'ImageDecoder', 'AudioDecoder', 'AudioEncoder',
      'postMessage', 'close',
    ];
    for (const name of TAKEN_AWAY) remove(scope, name);
    const nav = scope.navigator;
    if (nav) for (const name of ['gpu', 'ml', 'storage', 'locks', 'serviceWorker', 'storageBuckets', 'usb', 'hid', 'serial', 'bluetooth', 'connection', 'permissions']) remove(nav, name);

    // The console becomes the log that goes up. Several values are joined as the console joins them.
    const line = (level) => function () { let joined = ''; for (let i = 0; i < arguments.length && joined.length < MAX_TEXT; i++) joined += (i ? ' ' : '') + text(arguments[i]); log(level, joined); };
    const replaced = { log: line(0), info: line(0), debug: line(0), warn: line(1), error: line(2) };
    for (const name of Object.keys(replaced)) { try { Object.defineProperty(consoleOf, name, { value: replaced[name], writable: true, configurable: true }); } catch (_) { /* the browser's console stays */ } }
  }

  /** Takes a name from an object and from everything it inherits from. A browser that will not let go of one still has the policy. */
  function remove(holder, name) {
    for (let at = holder; at; at = Object.getPrototypeOf(at)) {
      try { delete at[name]; } catch (_) { /* kept */ }
      try { if (Object.prototype.hasOwnProperty.call(at, name)) Object.defineProperty(at, name, { value: undefined, writable: false, configurable: false }); } catch (_) { /* kept */ }
    }
  }

  // ------------------------------------------------------------------------------------------
  // Modules
  // ------------------------------------------------------------------------------------------

  /** A file's path as the program's files are keyed: no './', no empty parts, '..' resolved. Null if it leaves the folder. */
  function normal(path) {
    const out = [];
    for (const part of `${path}`.split('/')) {
      if (part === '' || part === '.') continue;
      if (part === '..') { if (out.length === 0) return null; out.pop(); continue; }
      out.push(part);
    }
    return out.join('/');
  }

  const failure = (kind, message, file) => { const error = new Error(message); error.mvKind = kind; error.mvFile = file; return error; };

  /**
   * The static imports of a module's text: for each, where its specifier stands (between the quotes)
   * and what it says. `import x from 'a'`, `import 'a'`, `export ... from 'a'`. Comments, strings,
   * templates and regular expressions are stepped over so that a word inside one is not taken for an
   * import. This is a scanner and no parser: text it misreads is left as it was, and the engine
   * then refuses the bare name itself, which is reported as import-unknown.
   */
  function findImports(source) {
    const found = [];
    const n = source.length;
    const IMPORT = /import\s*(?:[\w$\s{},*]+?\s*from\s*)?(['"])([^'"\n]*)\1/y;
    const EXPORT = /export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"\n]*)\1/y;
    const BEFORE_REGEX = '(,=:[!&|?{};+-*%<>~^';
    const WORDS_BEFORE_REGEX = ['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'];
    const templates = [];
    let braces = 0;
    let last = '';
    let lastWord = '';
    let i = 0;
    const template = (from) => {
      let at = from;
      while (at < n) {
        const c = source[at];
        if (c === '\\') { at += 2; continue; }
        if (c === '`') return at + 1;
        if (c === '$' && source[at + 1] === '{') { templates.push(braces); braces++; return at + 2; }
        at++;
      }
      return n;
    };
    while (i < n) {
      const c = source[i];
      if (c === '/' && source[i + 1] === '/') { const end = source.indexOf('\n', i); i = end < 0 ? n : end; continue; }
      if (c === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i + 2); i = end < 0 ? n : end + 2; continue; }
      if (c === '"' || c === "'") {
        i++;
        while (i < n && source[i] !== c && source[i] !== '\n') i += source[i] === '\\' ? 2 : 1;
        i++; last = '"'; lastWord = ''; continue;
      }
      if (c === '`') { i = template(i + 1); last = '"'; lastWord = ''; continue; }
      if (c === '{') { braces++; i++; last = c; lastWord = ''; continue; }
      if (c === '}') {
        braces--;
        if (templates.length > 0 && templates[templates.length - 1] === braces) { templates.pop(); i = template(i + 1); last = '"'; lastWord = ''; continue; }
        i++; last = c; lastWord = ''; continue;
      }
      if (c === '/') {
        const regexHere = last === '' || BEFORE_REGEX.includes(last) || (lastWord !== '' && WORDS_BEFORE_REGEX.includes(lastWord));
        if (regexHere) {
          i++;
          let inClass = false;
          while (i < n && source[i] !== '\n' && (inClass || source[i] !== '/')) { if (source[i] === '\\') i++; else if (source[i] === '[') inClass = true; else if (source[i] === ']') inClass = false; i++; }
          i++; last = '"'; lastWord = ''; continue;
        }
        i++; last = c; lastWord = ''; continue;
      }
      if (/[A-Za-z_$]/.test(c)) {
        let end = i + 1;
        while (end < n && /[\w$]/.test(source[end])) end++;
        const word = source.slice(i, end);
        if ((word === 'import' || word === 'export') && last !== '.') {
          const pattern = word === 'import' ? IMPORT : EXPORT;
          pattern.lastIndex = i;
          const hit = pattern.exec(source);
          if (hit) {
            const to = pattern.lastIndex - 1;
            found.push({ from: to - hit[2].length, to, name: hit[2], line: source.slice(0, i).split('\n').length });
            i = pattern.lastIndex; last = '"'; lastWord = ''; continue;
          }
        }
        i = end; last = 'a'; lastWord = word; continue;
      }
      if (c > ' ') { last = /[0-9]/.test(c) ? 'a' : c; lastWord = ''; }
      i++;
    }
    return found;
  }

  /**
   * Loads the program: resolves every file reachable from `main`, gives each a blob: URL with its
   * imports rewritten, and imports them dependencies first. Resolves to the main module's namespace.
   * Rejects with an error that carries the failure's kind and file.
   */
  async function load(files, main, builtin) {
    if (main === null || !files.has(main)) throw failure('file-missing', `the program's main file is not among its files`, text(main));
    const sources = new Map();
    const imports = new Map();
    const order = [];
    const state = new Map();
    const visit = (path, trail) => {
      if (state.get(path) === 2) return;
      if (state.get(path) === 1) throw failure('import-cycle', `${[...trail.slice(trail.indexOf(path)), path].join(' imports ')}: the files of a program may not import each other in a circle`, path);
      state.set(path, 1);
      const source = apply(decode, decoder, [files.get(path)]);
      const list = findImports(source);
      sources.set(path, source);
      imports.set(path, list);
      for (const item of list) {
        if (Object.prototype.hasOwnProperty.call(builtin, item.name)) { item.url = () => builtin[item.name]; continue; }
        if (!item.name.startsWith('./') && !item.name.startsWith('../')) throw Object.assign(failure('import-unknown', `'${item.name}' is no module a program can import: 'three', 'three/tsl', 'mv' and its own files by a path that starts with ./ or ../`, path), { mvLine: item.line });
        const base = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
        const target = normal(base + item.name);
        if (target === null || !files.has(target)) throw Object.assign(failure('file-missing', `'${item.name}' is not among the program's files`, path), { mvLine: item.line });
        visit(target, [...trail, path]);
        item.url = () => urls.get(target);
      }
      state.set(path, 2);
      order.push(path);
    };
    try { visit(main, []); }
    catch (error) { if (error && error.mvLine) { const told = failure(error.mvKind, error.message, error.mvFile); told.stack = `mv-program:///${error.mvFile}:${error.mvLine}:1`; throw told; } throw error; }

    let namespace;
    try {
      for (const path of order) {
        let source = sources.get(path);
        const list = imports.get(path);
        // From the last import to the first, so that the places found stay true while text is replaced.
        for (let k = list.length - 1; k >= 0; k--) source = source.slice(0, list[k].from) + list[k].url() + source.slice(list[k].to);
        const url = blobOf(`${source}\n//# sourceURL=mv-program:///${path.replace(/[^\w./-]/g, '_')}`);
        urls.set(path, url);
        try { namespace = await import(url); }
        catch (error) {
          const said = text(error);
          let kind = 'threw';
          if (error instanceof SyntaxErrorOf && !place(error).file) kind = 'syntax';
          // The engine could not resolve a name the scanner did not see as an import.
          else if (/module specifier|Failed to resolve|bare specifier/i.test(said)) kind = 'import-unknown';
          const told = failure(kind, said, path);
          try { told.stack = `${error && error.stack}`; told.lineNumber = error.lineNumber; told.columnNumber = error.columnNumber; } catch (_) { /* no place */ }
          throw told;
        }
      }
    } finally {
      // Loaded or not, nothing imports these again. The names stay in `urls` to find files in stacks.
      for (const url of urls.values()) forget(url);
    }
    return namespace;
  }

  // ------------------------------------------------------------------------------------------
  // The frame a program is handed
  // ------------------------------------------------------------------------------------------

  /** The object `frame` is called with, reused for every tick (the contract says: copy what you keep). */
  function makeFrame() {
    return {
      time: 0, delta: 0,
      me: { position: [0, 0, 0], velocity: [0, 0, 0], head: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, hands: [null, null], ray: { origin: [0, 0, 0], direction: [0, 0, -1] }, grounded: false },
      others: [], events: [],
    };
  }

  /** Writes a tick's floats (TICK in ../wire.ts) into the frame object. */
  function readTick(frame, f) {
    const T = MV_WIRE.TICK;
    if (!(f instanceof Float32Array) || f.length < T.LENGTH) return;
    frame.time = f[T.TIME];
    frame.delta = f[T.DELTA];
    const me = frame.me;
    for (let k = 0; k < 3; k++) { me.position[k] = f[T.FEET + k]; me.velocity[k] = f[T.VELOCITY + k]; me.head.position[k] = f[T.HEAD + k]; me.ray.origin[k] = f[T.HEAD + k]; }
    const x = f[T.HEAD_ROTATION], y = f[T.HEAD_ROTATION + 1], z = f[T.HEAD_ROTATION + 2], w = f[T.HEAD_ROTATION + 3];
    me.head.rotation[0] = x; me.head.rotation[1] = y; me.head.rotation[2] = z; me.head.rotation[3] = w;
    // The head's forward: (0, 0, -1) turned by its rotation.
    me.ray.direction[0] = -2 * (x * z + w * y); me.ray.direction[1] = -2 * (y * z - w * x); me.ray.direction[2] = -(1 - 2 * (x * x + y * y));
    me.grounded = f[T.GROUNDED] > 0.5;
  }

  start().catch((error) => {
    // The runtime itself did not come up. There is no port yet, and the frame is owed one of two
    // strings only, so the page learns of it by 'ready' never coming. Say why where a developer looks.
    try { consoleOf.error('mv runtime:', error); } catch (_) { /* no console */ }
  });
}
