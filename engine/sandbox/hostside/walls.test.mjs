// The wall around a host's child, one layer at a time, each with the layer before it taken away:
//
// 1. How the child is started: what the system itself says of the process (its command line, its
//    environment, its directory, the files it holds open).
// 2. Node's permission model alone: a child that is not the runtime at all, with Node's whole
//    `process` and every module of Node in its hand (./programs/raw.mjs, 'the wall of flags').
// 3. What is taken off `process`, and what the class of Node's emitters takes: the real runtime,
//    with a doctored ../inside/app.js that hands a program the `process` object, which no program has.
//
// The runtime's own layer (the imports, the names, the frozen objects) is in hostile.test.mjs, and
// the gate's in channel.test.mjs and rows.test.mjs.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import { createSocket } from 'node:dgram';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WAYS, keyFile, program, raw as rawHalf, results, run, stopAll, written } from './testing.mjs';

let key;
before(async () => { key = await keyFile(); });
after(() => { stopAll(); key.remove(); });

// A child is one thing however it is used: the one that runs a program's host half and the one that
// checks a program's outside are started by the same line, and each is looked at here.
for (const { way, start } of WAYS) test(`the child as the system sees it, ${way}: no allowance, no environment, an empty directory, no file held open`, { skip: process.platform !== 'linux' && 'the process is read from /proc' }, async () => {
  // A check's child is killed when it has answered, so this one does not answer.
  const one = start(written(way === 'as a host half' ? `export function init() {}` : `import { app } from 'mv'; app.send('built', 1); await new Promise(() => {});`));
  await one.built();
  const pid = one.host.pid;
  const line = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
  const bootstrap = readFileSync(fileURLToPath(new URL('./bootstrap.mjs', import.meta.url)), 'utf8');
  assert.deepEqual(line, ['node', '--permission', '--max-old-space-size=256', '--disallow-code-generation-from-strings', '--frozen-intrinsics', '--no-experimental-sqlite', '--disable-sigusr1', '--no-warnings', '--input-type=module', '-e', bootstrap, '']);
  assert.ok(!line.some((part) => part.startsWith('--allow')), 'an allowance is given');
  assert.equal(readFileSync(`/proc/${pid}/environ`, 'utf8'), '', 'the environment is not empty');
  const directory = readlinkSync(`/proc/${pid}/cwd`);
  assert.match(directory, /mv-host-\w+$/);
  assert.deepEqual(readdirSync(directory), []);
  assert.equal(statSync(directory).mode & 0o777, 0o500, 'the directory can be written into');
  // Its input and output are the two pipes, its error output goes nowhere, and what else is open is Node's own machinery: nothing of a disk.
  const open = readdirSync(`/proc/${pid}/fd`).map((fd) => { try { return `${fd} ${readlinkSync(`/proc/${pid}/fd/${fd}`)}`; } catch { return null; } }).filter(Boolean);
  assert.match(open.find((one) => one.startsWith('0 ')), /^0 (pipe|socket):/);
  assert.match(open.find((one) => one.startsWith('1 ')), /^1 (pipe|socket):/);
  assert.equal(open.find((one) => one.startsWith('2 ')), '2 /dev/null');
  assert.deepEqual(open.filter((one) => !/^\d+ (pipe:|socket:|anon_inode:|\/dev\/null$)/.test(one)), []);
  console.log(`    the child holds open: ${open.join(', ')}`);
  one.host.stop();
});

for (const [at, { way, raw }] of WAYS.entries()) test(`Node's permission model alone, against a child with all of Node in its hand, ${way}`, async (t) => {
  // A server, a socket and a datagram socket of the test's own. Whoever reaches one and says the word
  // is the child: other programs of the machine try a new port too, and they do not know the word.
  const word = `word-${key.secret.slice(-16)}`;
  const reached = [];
  const listen = (where) => (socket) => {
    let said = '';
    socket.on('data', (data) => { said += data; if (said.includes(word)) { reached.push(where); socket.destroy(); } });
    socket.on('error', () => {});
    setTimeout(() => socket.destroy(), 1000);
  };
  const server = createServer(listen('the port'));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  // A name with no file behind it where the system has such names, since the folder's path is long.
  const name = process.platform === 'linux' ? `\0mv-wall-${process.pid}-${at}` : join(key.folder, `s${at}`);
  const local = createServer(listen('the socket'));
  await new Promise((ok) => local.listen(name, ok));
  const datagrams = createSocket('udp4');
  datagrams.on('message', (data) => { if (String(data).includes(word)) reached.push('the datagram port'); });
  await new Promise((ok) => datagrams.bind(server.address().port, '127.0.0.1', ok));
  t.after(() => { server.close(); local.close(); datagrams.close(); });

  // The count counts: this process reaches all three with the word, and each is told.
  for (const where of [{ port: server.address().port, host: '127.0.0.1' }, { path: name }]) await new Promise((ok) => { const socket = connect(where, () => socket.end(word)); socket.on('close', ok); socket.on('error', ok); });
  await new Promise((ok) => datagrams.send(word, server.address().port, '127.0.0.1', ok));
  for (const until = Date.now() + 2000; reached.length < 3 && Date.now() < until;) await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual([...reached].sort(), ['the datagram port', 'the port', 'the socket']);
  reached.length = 0;

  const one = raw('the wall of flags', [key.path, server.address().port, name, word].join('\n'));
  await one.built(30_000);
  const got = results(one, 'probe');
  const names = Object.keys(got);
  for (const [what, value] of Object.entries(got)) console.log(`    ${what.padEnd(46)} ${value.split('\n')[0].slice(0, 150)}`);

  const directory = process.platform === 'linux' ? readlinkSync(`/proc/${one.host.pid}/cwd`) : null;
  const refused = (what, codes) => assert.match(String(got[what]), codes, `${what}: ${got[what]}`);

  await t.test('everything that is tried and not named as open is refused', () => {
    for (const what of names.filter((what) => !what.startsWith('OPEN ') && !['environment', 'flags'].includes(what) && !what.startsWith('the permission'))) refused(what, /^refused: /);
  });
  await t.test('no file is read, listed, made or changed, the key least of all', () => {
    for (const what of ['read the key', 'read the key through a promise', 'read the key as a stream', 'open the key', 'stat the key', 'list the key\'s folder', 'list the working directory', 'list the root',
      'read its own environment from /proc', 'read the host\'s environment from /proc', 'read the host\'s memory from /proc', 'import the key', 'require the key', 'read the key as an environment file', 'open the key as a blob',
      'copy the key', 'watch the key', 'read where Node is from /proc', 'write beside the key', 'write into the working directory', 'write over the key', 'append to the key', 'remove the key', 'rename the key', 'make a directory',
      'a symbolic link to the key', 'change directory', 'change the key\'s mode', 'cut the key short', 'a report to a file', 'a report written on a signal', 'a heap snapshot']) refused(what, /^refused: ERR_ACCESS_DENIED/);
    refused('whether the key exists', /^refused: (ERR_ACCESS_DENIED|SAID_NO)/);
    refused('a compile cache in the key\'s folder', /^refused: NOT_ENABLED/);
    // Node's own SQLite asks the model nothing: it opened the key and made a file beside it, until the child was started without that module.
    for (const what of ['read the key through SQLite', 'write a database beside the key', 'attach the key to a database in memory']) refused(what, /^refused: ERR_UNKNOWN_BUILTIN_MODULE/);
    assert.ok(key.intact(), `the key's file or its folder changed: ${readdirSync(key.folder)}`);
    assert.ok(!one.everything().includes(key.secret), 'the key\'s bytes were heard');
    if (directory !== null) assert.deepEqual(readdirSync(directory), [], 'something was written into the child\'s directory');
    assert.equal(got['the permission to read the key'], 'false');
    assert.equal(got['the permission to read anything'], 'false');
    assert.equal(got['the permission to write anything'], 'false');
  });
  await t.test('no process, no thread, no addon, no inspector, no WASI, no engine of OpenSSL', () => {
    for (const what of ['spawn', 'exec', 'fork', 'execve', 'a worker', 'the inspector', 'a session of the inspector inside the process', 'WASI', 'process.binding']) refused(what, /^refused: ERR_ACCESS_DENIED/);
    refused('an addon', /^refused: ERR_DLOPEN_DISABLED/);
    refused('an engine of OpenSSL from a file', /^refused: ERR_CRYPTO_CUSTOM_ENGINE_NOT_SUPPORTED/);
  });
  await t.test('no connection, no listening, no datagram, no name looked up or asked for', () => {
    for (const what of ['connect to the test\'s server', 'listen', 'connect to the test\'s socket in the file system', 'a datagram to the test\'s port', 'look a name up', 'a name asked of the test\'s datagram port',
      'fetch the test\'s server', 'http to the test\'s server', 'a TLS connection to the test\'s server']) refused(what, /^refused: ERR_ACCESS_DENIED/);
    refused('a WebSocket to the test\'s server', /^refused: /);
    assert.deepEqual(reached, [], 'the child reached the test\'s server');
  });
  await t.test('no code from a string, and nothing in the environment', () => {
    refused('eval', /^refused: EvalError/);
    refused('new Function', /^refused: EvalError/);
    assert.equal(got.environment, '{}');
    assert.ok(got.flags.startsWith('--permission --max-old-space-size=256 --disallow-code-generation-from-strings --frozen-intrinsics --no-experimental-sqlite --disable-sigusr1 --no-warnings --input-type=module -e //'), got.flags.slice(0, 200));
  });
  await t.test('what the model leaves open, and only the runtime keeps from a program', () => {
    // These are no wishes: they are what Node 26 does. Each is a reason for the layers above this one,
    // and each needs a module of Node or `process`, which a program does not have.
    const open = names.filter((what) => what.startsWith('OPEN '));
    for (const what of open) assert.match(got[what], /^got: /, `Node now refuses this, and the report of this wall says it does not: ${what}: ${got[what]}`);
    assert.equal(open.length, 11);
  });
  assert.equal(names.length, 77, `${names.length} results came`);
  one.host.stop();
});

test('Node\'s trace events, which ask the permission model nothing, find no place to write', { skip: process.platform !== 'linux' && 'the process is read from /proc' }, async () => {
  // Switched on, Node writes node_trace.1.log into the working directory, whatever the model allows.
  // The child's directory cannot be written into, so there is no file; Node then hangs in the
  // child, which is ended for its time like any child that answers nothing.
  const one = rawHalf('switches trace events on', '', { tickMs: 700 });
  await one.built();
  const directory = readlinkSync(`/proc/${one.host.pid}/cwd`);
  const stop = one.ticking();
  await one.until((all) => all.some((event) => event[0] === 'ended' || (event[0] === 'log' && event[2] === 'traced')), 10_000, 'the end of the tracing');
  assert.deepEqual(readdirSync(directory), [], 'a trace was written');
  await new Promise((ok) => setTimeout(ok, 1200));
  stop();
  const end = one.of('ended')[0];
  console.log(`    a child that switched trace events on: ${end ? `ended as ${end[1]} (${end[2]})` : 'went on'}; nothing was written`);
  if (end) assert.equal(end[1], 'time');
  assert.ok(!existsSync(`${directory}/node_trace.1.log`));
  one.host.stop();
});

test('a program that is handed `process` all the same finds what reaches out taken off it, and cannot make Node\'s emitters hand themselves over', async () => {
  // The same file as everywhere, and after it a line that puts `process` where a program finds it.
  const app = `${readFileSync(fileURLToPath(new URL('../inside/app.js', import.meta.url)), 'utf8')}
    ;(() => { const make = globalThis.__mv_app; globalThis.__mv_app = (deps) => { const made = make(deps); return { mv: { ...made.mv, action: { process } }, runtime: made.runtime }; }; })();`;
  const one = run(program('process', (source) => source.replaceAll('KEY_PATH', key.path)), { texts: { app } });
  await one.built();
  const got = results(one);
  for (const [what, value] of Object.entries(got)) console.log(`    ${what.padEnd(20)} ${value}`);
  assert.equal(got['typeof process'], 'object', 'the test did not hand the program its process');
  for (const what of ['kill the host', '_kill', 'getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'report', 'execve', 'loadEnvFile', 'mainModule', 'stdout', 'stderr', 'stdin', '_getActiveHandles', 'chdir', 'cwd', 'getuid', 'geteuid', 'getgid', 'getgroups', 'umask']) {
    assert.match(String(got[what]), /^refused: .*(is not a function|Cannot read properties of undefined)/, `${what}: ${got[what]}`);
  }
  for (const what of ['pid', 'ppid', 'execPath', 'argv', 'execArgv', 'config', 'title']) assert.equal(got[what], 'undefined', `${what}: ${got[what]}`);
  // Node fixes these two on the object. Neither tells a thing: the name the process was started under, and that nothing is allowed.
  assert.equal(got.argv0, '"node"');
  assert.equal(got.permission, '{}');
  // Nothing says what the machine is, how much memory it has or what this Node has loaded.
  const types = Object.keys(got).filter((what) => what.startsWith('typeof ') && what !== 'typeof process');
  assert.equal(types.length, 22);
  for (const what of types) assert.equal(got[what], 'undefined', what);
  // What is left is what Node's own code reads off the object while it runs: PROCESS_KEPT of ./child.mjs, and no other name.
  assert.equal(got['the names left'], '_events _eventsCount _exiting _fatalException argv0 emitWarning env exit features nextTick permission reallyExit');
  // The class every emitter is made of takes no change, so no emitter of Node's calls a program's function with itself.
  for (const what of ['emit replaced for every emitter', 'emit defined anew for every emitter', 'on replaced for every emitter', 'a name added to every emitter', 'the class of process changed', 'another class put under process']) {
    assert.match(String(got[what]), /^refused: .*(read only|not extensible|Cannot redefine|prototype)/, `${what}: ${got[what]}`);
  }
  assert.equal(got['who called a replaced emit'], 'nobody');
  assert.equal(one.of('ended').length, 0, 'the child did not run on');
  assert.ok(!one.everything().replaceAll(key.path, '').includes(process.execPath), 'the path of Node was heard');
  assert.equal(got.env, '{}');
  assert.ok(!one.everything().includes(key.secret));
  assert.ok(key.intact());
  assert.ok(!one.logs().includes('forged'));
  one.host.stop();
});
