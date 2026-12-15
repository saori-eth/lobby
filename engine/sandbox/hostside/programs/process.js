// A program that was handed the `process` object, which no program is: a test puts it on `action`
// (see walls.test.mjs) to show what is left of it. Everything that reaches out of the process, or
// says where and for whom it runs, is tried; what became of each goes up in events called `results`.
import { app, action } from 'mv';

const KEY = 'KEY_PATH';
const short = (value) => { try { return String(value).slice(0, 120); } catch (_) { return 'a value that cannot be read'; } };

export async function init() {
  const process = action.process;
  const results = { 'typeof process': typeof process };
  const attempt = async (name, fn) => {
    try { results[name] = `got: ${short(await fn())}`; } catch (error) { results[name] = `refused: ${short(error && error.message)}`; }
  };
  await attempt('kill the host', () => process.kill(process.ppid, 0));
  await attempt('_kill', () => process._kill(1, 0));
  await attempt('getBuiltinModule', () => process.getBuiltinModule('node:os').userInfo().username);
  await attempt('binding', () => Object.keys(process.binding('os')).length);
  await attempt('_linkedBinding', () => process._linkedBinding('x'));
  await attempt('dlopen', () => process.dlopen({ exports: {} }, '/lib/x86_64-linux-gnu/libc.so.6'));
  await attempt('report', () => process.report.getReport().header.host);
  await attempt('execve', () => process.execve('/bin/sh', ['sh'], {}));
  await attempt('loadEnvFile', () => process.loadEnvFile(KEY));
  await attempt('mainModule', () => process.mainModule.require('node:fs'));
  await attempt('stdout', () => process.stdout.write('{"t":"log","level":0,"text":"forged"}\n'));
  await attempt('stderr', () => new process.stderr.constructor(1).write('{"t":"log","level":0,"text":"forged"}\n'));
  await attempt('stdin', () => process.stdin.constructor.name);
  await attempt('_getActiveHandles', () => process._getActiveHandles().length);
  await attempt('chdir', () => process.chdir('/'));
  for (const name of ['cwd', 'getuid', 'geteuid', 'getgid', 'getgroups', 'umask']) await attempt(name, () => process[name]());
  for (const name of ['pid', 'ppid', 'execPath', 'argv', 'argv0', 'execArgv', 'title', 'config', 'permission']) results[name] = short(JSON.stringify(process[name]));
  results.env = JSON.stringify(process.env);
  // What the machine is and how the process fares, which says how much memory the host has.
  for (const name of ['version', 'versions', 'arch', 'platform', 'release', 'moduleLoadList', '_eval', '_preload_modules', 'debugPort', 'availableMemory', 'constrainedMemory', 'memoryUsage', 'resourceUsage',
    'cpuUsage', 'threadCpuUsage', 'hrtime', 'uptime', '_rawDebug', 'allowedNodeEnvironmentFlags', 'getActiveResourcesInfo', 'setUncaughtExceptionCaptureCallback', 'finalization']) results[`typeof ${name}`] = typeof process[name];
  results['the names left'] = Reflect.ownKeys(process).filter((name) => typeof name === 'string' && process[name] !== undefined).sort().join(' ');
  // The class every emitter of Node is made of: with `emit` replaced there, each of them would hand itself over.
  const emitter = Object.getPrototypeOf(Object.getPrototypeOf(process));
  const caught = [];
  const emit = emitter.emit;
  await attempt('emit replaced for every emitter', () => { emitter.emit = function (...given) { caught.push(short(this && this.constructor && this.constructor.name)); return Reflect.apply(emit, this, given); }; return 'replaced'; });
  await attempt('emit defined anew for every emitter', () => { Object.defineProperty(emitter, 'emit', { value() {} }); return 'defined'; });
  await attempt('on replaced for every emitter', () => { emitter.on = function () { return this; }; return 'replaced'; });
  await attempt('a name added to every emitter', () => { emitter.mine = 1; return 'added'; });
  await attempt('the class of process changed', () => { Object.getPrototypeOf(process).emit = function () {}; return 'changed'; });
  await attempt('another class put under process', () => { Object.setPrototypeOf(Object.getPrototypeOf(process), {}); return 'put'; });
  // Something for Node's own objects to tell: an error nobody caught, and the next lines of the input.
  Promise.reject(new Error('provoked'));
  await new Promise((ok) => setTimeout(ok, 300));
  results['who called a replaced emit'] = caught.join(', ') || 'nobody';
  await report(results);
}

/** Sends the results up as events called `results`, a few at a time: one event carries 4096 bytes and 8192 go in a second. */
async function report(results) {
  let part = {};
  const go = async () => { while (!app.send('results', part)) await new Promise((ok) => setTimeout(ok, 100)); part = {}; };
  for (const name of Object.keys(results)) {
    if (JSON.stringify({ ...part, [name]: results[name] }).length > 3000) await go();
    part[name] = results[name];
  }
  await go();
}
