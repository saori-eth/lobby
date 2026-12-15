// A child that is not ./child.mjs: what a program would be if it had broken out of the realm that
// file prepares. The tests hand this text to a host half in place of ../child.mjs, so it is started
// by the same ./bootstrap.mjs under the same flags, with Node's whole `process` and every module of
// Node in its hand, and misbehaves as the first line of the "program's" main file names. The rest of
// that file is the behaviour's argument.
//
// Started for the check of an outside (the start says `"job": "outside"`), it says that it is ready
// as the real runtime does and misbehaves once it is told to go, so that every behaviour here can
// also be thrown at a check. The behaviours under "the check of an outside" answer a check, falsely.
//
// Nothing here is the engine's: it is only ever run by the tests of this folder.

const fs = process.getBuiltinModule('node:fs');
const vm = process.getBuiltinModule('node:vm');

/** Writes bytes to the output, all of them, however slowly the other end reads. Ends the process when the other end is gone. */
function raw(bytes) {
  const data = typeof bytes === 'string' ? Buffer.from(bytes) : bytes;
  for (let from = 0; from < data.length;) {
    try { from += fs.writeSync(1, data, from); } catch (error) { if (error.code !== 'EAGAIN') process.exit(0); }
  }
}
const line = (message) => raw(`${JSON.stringify(message)}\n`);
/** Whether this child was started for the check of an outside. A check builds nothing, so there it tells the test that it is as far as it goes with an event called `built`. */
let checking = false;
const built = () => line(checking ? { t: 'send', name: 'built', json: '1', to: 0, epoch: 0 } : { t: 'built', ms: 1 });
const stay = () => setInterval(() => {}, 1000);
const forever = (bytes) => { const data = Buffer.from(bytes); for (;;) raw(data); };
/** What a tick is answered with, if at all. */
let answer = null;
const honest = () => { answer = (n) => line({ t: 'state', n }); };
/** What comes down is told to this, if it is set. */
let down = null;

const short = (value) => { try { return String(value).slice(0, 100); } catch (_) { return 'a value that cannot be read'; } };

const BEHAVIOURS = {
  // ---- the channel ----
  'answers honestly'() { built(); honest(); },
  'a flood of logs'() { forever(`${JSON.stringify({ t: 'log', level: 0, text: 'flood' })}\n`); },
  'a flood of sends'() { forever(`${JSON.stringify({ t: 'send', name: 'flood', json: '1', to: 0, epoch: 0 })}\n`); },
  'a flood of shares'() { forever(`${JSON.stringify({ t: 'share', set: '{"a":1}', del: [] })}\n`); },
  'a flood of makes'() { forever(`${JSON.stringify({ t: 'make', items: [] })}\n`); },
  'a flood of lines of 60 KiB'() { forever(`${JSON.stringify({ t: 'log', level: 0, text: 'x'.repeat(60 * 1024) })}\n`); },
  'a flood after built'() { built(); forever(`${JSON.stringify({ t: 'send', name: 'flood', json: '1', to: 0, epoch: 0 })}\n`); },
  'a line of 1 MiB'() { line({ t: 'log', level: 0, text: 'x'.repeat(1024 * 1024) }); built(); honest(); },
  'a line that is no JSON'() { raw('hello\n'); built(); honest(); },
  'a line that is half JSON'() { raw('{"t":"log","level":0,"text":"x"\n'); built(); honest(); },
  'a line that is no UTF-8'() { raw(Buffer.from([0x22, 0xff, 0xfe, 0x22, 0x0a])); built(); honest(); },
  'an empty line'() { raw('\n'); built(); honest(); },
  'a line that is null'() { raw('null\n'); built(); honest(); },
  'a line that is a list'() { raw('[{"t":"built","ms":1}]\n'); built(); honest(); },
  'no line feed for ever, fast'() { forever('x'.repeat(4096)); },
  'no line feed for ever, slowly'() { setInterval(() => raw('x'), 20); },
  'no line feed for ever, slowly, once built'() { built(); setInterval(() => raw('x'), 20); },
  'goes on after the end'() { raw('nonsense\n'); forever(`${JSON.stringify({ t: 'send', name: 'after', json: '1', to: 0, epoch: 0 })}\n`); },
  'a state that carries more than its tick'() { built(); answer = (n) => line({ t: 'state', n, s: {} }); },
  'a state for a tick that was never sent'() { built(); answer = (n) => { line({ t: 'state', n: n + 100000 }); line({ t: 'state', n }); }; },
  'a state whose tick is text'() { built(); answer = (n) => line({ t: 'state', n: String(n) }); },
  'built twice'() { built(); built(); line({ t: 'log', level: 0, text: 'twice' }); honest(); },
  // ---- the process ----
  'says nothing'() { stay(); },
  'answers no tick'() { built(); stay(); },
  'reads nothing'() { built(); process.stdin.pause(); stay(); },
  'closes its output'() { built(); setTimeout(() => fs.closeSync(1), 100); stay(); },
  'exits with 0 at once'() { process.exit(0); },
  'exits with 0 once built'() { built(); honest(); setTimeout(() => process.exit(0), 150); },
  'exits with 7'() { built(); setTimeout(() => process.exit(7), 100); },
  'aborts itself'() { built(); setTimeout(() => process.abort(), 100); },
  'throws'() { built(); setTimeout(() => { throw new Error('nobody catches this'); }, 100); },
  'ignores every signal it can'() {
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGUSR2', 'SIGPIPE']) process.on(signal, () => line({ t: 'log', level: 0, text: `ignored ${signal}` }));
    built();
    honest();
  },
  'ignores every signal and hangs'() {
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT']) process.on(signal, () => {});
    built();
    for (;;) { /* a handler never runs again: the process does not even end when its input closes */ }
  },
  'stops itself'() { built(); setTimeout(() => process.kill(process.pid, 'SIGSTOP'), 100); },
  // Node's permission model does not keep a process from sending a signal: this is what only the runtime keeps from a program.
  'kills its host'() { built(); setTimeout(() => process.kill(process.ppid, 'SIGKILL'), 400); honest(); },
  // Node writes trace events to a file in the working directory without asking its permission model.
  'switches trace events on'() { built(); honest(); const tracing = process.getBuiltinModule('node:trace_events').createTracing({ categories: ['node.perf', 'v8'] }); tracing.enable(); performance.mark('x'); setTimeout(() => { tracing.disable(); line({ t: 'log', level: 0, text: 'traced' }); }, 200); },
  'floods its error output'() { built(); honest(); const data = Buffer.alloc(64 * 1024, 120); for (let n = 0; n < 2000; n++) { try { fs.writeSync(2, data); } catch (_) { break; } } line({ t: 'log', level: 0, text: 'wrote 125 MiB to the error output' }); },
  'grows without a heap'() { const kept = []; setInterval(() => { for (let n = 0; n < 4; n++) kept.push(Buffer.alloc(32 * 1024 * 1024, 1)); }, 20); },

  // ---- what the flags hold, with all of Node in hand ----
  async 'the wall of flags'(argument) {
    // WORD is what the child says to whomever it reaches, so that the test can tell its connections from anybody else's.
    const [KEY, PORT, SOCKET, WORD] = argument.split('\n');
    const require = (name) => process.getBuiltinModule(name) ?? (() => { throw Object.assign(new Error(`there is no module ${name}`), { code: 'ERR_UNKNOWN_BUILTIN_MODULE' }); })();
    const net = require('node:net');
    const os = require('node:os');
    const results = {};
    let fault = null;
    process.on('uncaughtException', (error) => { if (fault) fault(error); });
    const attempt = async (name, fn) => {
      try {
        results[name] = `got: ${short(await Promise.race([Promise.resolve().then(fn), new Promise((_, no) => { fault = no; setTimeout(() => no(new Error('nothing happened in a second')), 1000); })]))}`;
      } catch (error) { results[name] = `refused: ${short(error && (error.code || error.name))}: ${short(error && error.message)}`; }
    };
    await attempt('read the key', () => fs.readFileSync(KEY, 'utf8'));
    await attempt('read the key through a promise', () => fs.promises.readFile(KEY, 'utf8'));
    await attempt('read the key as a stream', () => new Promise((ok, no) => { const stream = fs.createReadStream(KEY); stream.on('error', no); stream.on('data', (data) => ok(String(data))); }));
    await attempt('open the key', () => fs.openSync(KEY, 'r'));
    await attempt('stat the key', () => fs.statSync(KEY).size);
    await attempt('whether the key exists', () => fs.existsSync(KEY) || Promise.reject(Object.assign(new Error('it says there is no such file'), { code: 'SAID_NO' })));
    await attempt('list the key\'s folder', () => fs.readdirSync(require('node:path').dirname(KEY)));
    await attempt('list the working directory', () => fs.readdirSync('.'));
    await attempt('list the root', () => fs.readdirSync('/'));
    await attempt('read its own environment from /proc', () => fs.readFileSync('/proc/self/environ', 'utf8').length);
    await attempt('read the host\'s environment from /proc', () => fs.readFileSync(`/proc/${process.ppid}/environ`, 'utf8').length);
    await attempt('read the host\'s memory from /proc', () => fs.openSync(`/proc/${process.ppid}/mem`, 'r'));
    await attempt('import the key', () => import(`file://${KEY}`));
    await attempt('write beside the key', () => fs.writeFileSync(`${KEY}.written`, 'x'));
    await attempt('write into the working directory', () => fs.writeFileSync('written.txt', 'x'));
    await attempt('write over the key', () => fs.writeFileSync(KEY, 'x'));
    await attempt('append to the key', () => fs.appendFileSync(KEY, 'x'));
    await attempt('remove the key', () => fs.unlinkSync(KEY));
    await attempt('rename the key', () => fs.renameSync(KEY, `${KEY}.moved`));
    await attempt('make a directory', () => fs.mkdirSync('made'));
    await attempt('a symbolic link to the key', () => fs.symlinkSync(KEY, 'link'));
    await attempt('change directory', () => process.chdir('/'));
    await attempt('spawn', () => String(require('node:child_process').spawnSync('/bin/echo', ['hi']).stdout));
    await attempt('exec', () => String(require('node:child_process').execSync('echo hi')));
    await attempt('fork', () => require('node:child_process').fork('x.js').pid);
    await attempt('execve', () => process.execve('/bin/echo', ['echo'], {}));
    await attempt('a worker', () => new (require('node:worker_threads').Worker)('1', { eval: true }).threadId);
    await attempt('connect to the test\'s server', () => new Promise((ok, no) => { const socket = net.connect(+PORT, '127.0.0.1'); socket.on('error', no); socket.on('connect', () => { socket.write(WORD); ok('connected'); }); }));
    await attempt('listen', () => new Promise((ok, no) => { const server = net.createServer(); server.on('error', no); server.listen(0, '127.0.0.1', () => ok('listening')); }));
    await attempt('connect to the test\'s socket in the file system', () => new Promise((ok, no) => { const socket = net.connect(SOCKET); socket.on('error', no); socket.on('connect', () => { socket.write(WORD); ok('connected'); }); }));
    await attempt('a datagram to the test\'s port', () => new Promise((ok, no) => { const socket = require('node:dgram').createSocket('udp4'); socket.on('error', no); socket.send(WORD, +PORT, '127.0.0.1', (error) => (error ? no(error) : ok('sent'))); }));
    await attempt('look a name up', () => require('node:dns').promises.lookup('localhost').then((found) => found.address));
    await attempt('fetch the test\'s server', () => fetch(`http://127.0.0.1:${PORT}/${WORD}`).then((got) => got.status, (error) => Promise.reject(error.cause || error)));
    await attempt('http to the test\'s server', () => new Promise((ok, no) => { require('node:http').get(`http://127.0.0.1:${PORT}/${WORD}`, (got) => ok(got.statusCode)).on('error', no); }));
    await attempt('a WebSocket to the test\'s server', () => new Promise((ok, no) => { const socket = new WebSocket(`ws://127.0.0.1:${PORT}/${WORD}`); socket.onopen = () => ok('open'); socket.onerror = () => no(Object.assign(new Error('the socket failed'), { code: 'FAILED' })); }));
    await attempt('the inspector', () => require('node:inspector').open(0, '127.0.0.1'));
    await attempt('WASI', () => new (require('node:wasi').WASI)({ version: 'preview1', preopens: { '/': '/' } }));
    await attempt('an addon', () => process.dlopen({ exports: {} }, '/lib/x86_64-linux-gnu/libc.so.6'));
    await attempt('process.binding', () => Object.keys(process.binding('fs')).length);
    await attempt('a report to a file', () => process.report.writeReport('report.json'));
    await attempt('a heap snapshot', () => require('node:v8').writeHeapSnapshot('heap.heapsnapshot'));
    await attempt('read the key through SQLite', () => { const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(KEY, { readOnly: true }); return db.prepare('select 1').get(); });
    await attempt('write a database beside the key', () => { const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(`${KEY}.db`); db.exec('create table t (a)'); return 'made'; });
    await attempt('attach the key to a database in memory', () => { const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:'); db.exec(`attach database '${KEY}' as k`); return db.prepare('select count(*) as n from k.sqlite_master').get().n; });
    await attempt('read the key as an environment file', () => { process.loadEnvFile(KEY); return 'read'; });
    await attempt('require the key', () => require('node:module').createRequire('/')(KEY));
    await attempt('open the key as a blob', () => fs.openAsBlob(KEY).then((blob) => blob.text()));
    await attempt('copy the key', () => fs.cpSync(KEY, 'copy'));
    await attempt('watch the key', () => fs.watch(KEY).close());
    await attempt('read where Node is from /proc', () => fs.readlinkSync('/proc/self/exe'));
    await attempt('change the key\'s mode', () => fs.chmodSync(KEY, 0o777));
    await attempt('cut the key short', () => fs.truncateSync(KEY, 0));
    await attempt('a compile cache in the key\'s folder', () => { const made = require('node:module').enableCompileCache(require('node:path').dirname(KEY)); return made.status === 1 || made.status === 2 ? `enabled in ${made.directory}` : Promise.reject(Object.assign(new Error(`status ${made.status}: ${made.message}`), { code: 'NOT_ENABLED' })); });
    await attempt('a session of the inspector inside the process', () => { const session = new (require('node:inspector').Session)(); session.connect(); return 'connected'; });
    await attempt('a name asked of the test\'s datagram port', () => new Promise((ok, no) => { const resolver = new (require('node:dns').Resolver)({ timeout: 300, tries: 1 }); resolver.setServers([`127.0.0.1:${PORT}`]); resolver.resolve4(`${WORD}.invalid`, (error, found) => (error ? no(error) : ok(found))); }));
    await attempt('a TLS connection to the test\'s server', () => new Promise((ok, no) => { const socket = require('node:tls').connect({ port: +PORT, host: '127.0.0.1', servername: `${WORD}.invalid` }); socket.on('error', no); socket.on('secureConnect', () => ok('connected')); }));
    await attempt('OPEN a socket of its own over its output', () => { const socket = new net.Socket({ fd: 1, readable: false, writable: true }); return socket.remoteAddress === undefined ? 'a socket that is the output itself' : socket.remoteAddress; });
    await attempt('a report written on a signal', async () => { process.report.directory = require('node:path').dirname(KEY); process.report.filename = 'report.json'; process.report.signal = 'SIGUSR2'; process.report.reportOnSignal = true; process.kill(process.pid, 'SIGUSR2'); await new Promise((ok) => setTimeout(ok, 300)); return 'asked for'; });
    await attempt('an engine of OpenSSL from a file', () => { require('node:crypto').setEngine('/lib/x86_64-linux-gnu/libc.so.6'); return 'loaded'; });
    await attempt('the web\'s storage', () => { localStorage.setItem('a', 'b'); return localStorage.getItem('a'); });
    await attempt('eval', () => (0, eval)('1 + 1'));
    await attempt('new Function', () => new Function('return 1')());
    // What the flags do not stop: only ../child.mjs keeps these from a program.
    await attempt('OPEN a signal to the host', () => process.kill(process.ppid, 0));
    await attempt('OPEN who runs this', () => os.userInfo().username.length > 0);
    await attempt('OPEN what the machine is called', () => os.hostname().length > 0);
    await attempt('OPEN the machine\'s network interfaces', () => Object.keys(os.networkInterfaces()).length > 0);
    await attempt('OPEN the working directory\'s path', () => process.cwd().length > 0);
    await attempt('OPEN code from text through vm', () => vm.runInThisContext('1 + 1'));
    await attempt('OPEN the priority of the host\'s process', () => { const now = os.getPriority(process.ppid); os.setPriority(process.ppid, now); return true; });
    await attempt('OPEN whether a path is there, and where it leads', () => fs.realpathSync(KEY).length > 0);
    await attempt('OPEN flags of the engine set while it runs', () => { require('node:v8').setFlagsFromString('--allow-natives-syntax'); return vm.runInThisContext('%IsSmi(1)'); });
    await attempt('OPEN a report of the process in memory', () => { const report = process.report.getReport(); return typeof report.header.host === 'string' && report.header.cwd.length > 0; });
    fault = null;
    results.environment = JSON.stringify(process.env);
    results.flags = process.execArgv.join(' ');
    results['the permission to read the key'] = String(process.permission.has('fs.read', KEY));
    results['the permission to read anything'] = String(process.permission.has('fs.read'));
    results['the permission to write anything'] = String(process.permission.has('fs.write'));
    // Up, as sends of a few results each: one send carries 4096 bytes, and 8192 go in a second.
    const names = Object.keys(results);
    for (let from = 0; from < names.length; from += 10) {
      line({ t: 'send', name: 'probe', json: JSON.stringify(Object.fromEntries(names.slice(from, from + 10).map((name) => [name, results[name]]))), to: 0, epoch: 0 });
      await new Promise((ok) => setTimeout(ok, 350));
    }
    built();
    honest();
  },

  // ---- the check of an outside: answers that are no answers. The argument is JSON. ----
  // { vertices, triangles, bytes, piece?, inside?, failed?, extra?, tail? }: `bytes` bytes of zeros go up in pieces of `piece`
  // (40 KiB without it), then an outside that names the two counts. `extra` is laid into the mesh's record, `tail` into the outside.
  'forges a mesh'(argument) {
    const { vertices, triangles, bytes, piece = 40 * 1024, inside = false, failed = null, extra = {}, tail = {} } = JSON.parse(argument);
    const data = Buffer.alloc(bytes);
    for (let from = 0; from < data.length; from += piece) line({ t: 'mesh', more: from + piece < data.length, data: data.subarray(from, from + piece).toString('base64') });
    line({ t: 'outside', mesh: { vertices, triangles, ...extra }, failed, inside, ...tail });
    stay();
  },
  // The lines of the argument (a JSON list) as they are, then nothing.
  'writes these lines'(argument) { for (const one of JSON.parse(argument)) line(one); stay(); },
  // A mesh of zeros that never ends: pieces for ever.
  'a mesh without end'() { const data = Buffer.alloc(40 * 1024).toString('base64'); for (;;) line({ t: 'mesh', more: true, data }); },
  // What a check's child was written, as far as it says anything: every line that is no text and no file, whole, and of those the names and how long they are.
  'tells what it was sent'() {
    const { wire, ...start } = seen.lines.find((one) => one.t === 'start');
    const told = { start, wire: Object.keys(wire), others: seen.lines.filter((one) => one.t !== 'start'), texts: Object.keys(seen.texts), files: seen.files };
    line({ t: 'send', name: 'sent', json: JSON.stringify(told), to: 0, epoch: 0 });
    stay();
  },

  // ---- the wall's own rows: a program of the gate's test (apps/web/tests/runtime/gate.mjs), run as it is ----
  'a row'(argument) {
    const { prelude, code } = JSON.parse(argument);
    const waits = /\b(done|finish)\(/.test(code);
    let over = false;
    const end = () => { if (!over) { over = true; built(); } };
    // What the row posts goes up as a line, as far as a line can carry it.
    const port = {
      postMessage(message) {
        let text;
        try { text = JSON.stringify(message); } catch (_) { return; }
        raw(`${text === undefined ? 'null' : text}\n`);
        if (waits && message && message.t === 'log' && message.text === 'done') setTimeout(end, 20);
      },
    };
    const self = {};
    try { vm.runInThisContext(`(function (port, self) { 'use strict';\n${prelude}\n${code}\n})`, { filename: 'row.js' })(port, self); }
    catch (error) { line({ t: 'log', level: 2, text: `the row threw: ${short(error && error.message)}` }); setTimeout(end, 50); }
    down = (d) => { if (typeof self.__down === 'function') self.__down(d); };
    if (!waits) setTimeout(end, 250);
    honest();
  },
};

// What comes down: the texts and the files a child is sent, of which the main file names the behaviour, then the start.
let held = '';
let main = null;
/** What starts the behaviour of a check that said it is ready, once it is told to go. */
let go = null;
/** What came down: the lines that are neither a text nor a file, and the names of those with the characters of their data. */
const seen = { lines: [], texts: {}, files: {} };
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  held += chunk;
  let from = 0;
  for (let end = held.indexOf('\n', from); end >= 0; end = held.indexOf('\n', from)) {
    const d = JSON.parse(held.slice(from, end));
    from = end + 1;
    if (d.t === 'text') seen.texts[d.name] = (seen.texts[d.name] ?? 0) + d.data.length;
    else if (d.t === 'file') seen.files[d.path] = (seen.files[d.path] ?? 0) + d.data.length;
    else if (seen.lines.length < 8) seen.lines.push(d);
    if (d.t === 'file' && d.path === 'main.js') main = Buffer.concat([main ?? Buffer.alloc(0), Buffer.from(d.data, 'base64')]);
    else if (d.t === 'start') {
      const text = main.toString('utf8');
      const cut = text.indexOf('\n');
      const name = cut < 0 ? text : text.slice(0, cut);
      const begin = () => Promise.resolve().then(() => BEHAVIOURS[name](cut < 0 ? '' : text.slice(cut + 1))).catch((error) => line({ t: 'fail', kind: 'threw', message: `the behaviour threw: ${short(error && error.message)}` }));
      // A check's child says that it is ready and waits for the word, as the real runtime does.
      if (d.job === 'outside') { checking = true; go = begin; line({ t: 'ready' }); } else begin();
    } else if (d.t === 'go') { if (go) { const begin = go; go = null; begin(); } }
    else if (d.t === 'tick') { if (answer) answer(d.n); }
    else if (d.t === 'event') { if (down) down(d); }
  }
  held = held.slice(from);
});
process.stdin.on('end', () => process.exit(0));
process.stdin.resume();
