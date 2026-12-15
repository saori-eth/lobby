// Holds a host to what it promises under honest use at its limit, and shows who pays when one visitor
// floods.
//
// A private node, the real command `mv-host run` on a copy of dev/blocks/plate with its real host half,
// and `VISITORS` visitors with no page, each a process of its own on the real transport for Node
// (./fixtures/load-visitor.mjs), all standing at the plate, where the host half takes their word. Nothing here is faked.
//
//   honest   Every visitor sends 'toggle' as often as a copy behind the wall may send
//            (`MAX_SENDS_A_SECOND` of engine/sandbox/wire.ts, twenty a second), for `HONEST_SECONDS`.
//            Together that is what a host hands its host half at the most (`HALF_EVENTS_A_SECOND` of
//            engine/systems/programs/host.ts). Held:
//              - nobody is dropped: every toggle that a visitor's network took was counted by the host
//                half (the shared state's `toggles` rose by exactly their sum), the host refused no
//                frame and left none unsent, no visitor lost its link or was told offline, and no
//                visitor dropped a frame of the host;
//              - the host stays responsive: a timer that is due every 10 ms in the host's own process
//                (./fixtures/loop-watch.mjs) never waited longer than `LONGEST_GAP_MS`;
//              - its memory is flat: the host's process, and the process its host half runs in, hold
//                at most `GROWTH_BYTES` more at the end than a third of the way in.
//   flood    Then one visitor is hostile for `FLOOD_SECONDS`: it hands over events as fast as it can
//            and has its transport put each program message on the link forty times, as a client that
//            ignores the protocol's pace would. Its events are called 'flood', which the plate's host
//            half does not listen for, so that the count stays the honest visitors' alone. The others
//            go on as before. Held:
//              - only the flooder suffers: its link to the host is closed (the protocol's receiver
//                takes more than the pace allows for an error), and it is told offline;
//              - the fifteen others lose nothing: no link lost, no offline, nothing dropped, and every
//                toggle of theirs that their network took was counted: the count rose by exactly
//                their sum;
//              - the host stays responsive as before.
//
// Run from the repository root, with the node built:
//
//   node apps/host/tests/load.mjs
//
// Environment: MV_NODE names the built node, else it is looked for under CARGO_TARGET_DIR and target
// (engine/tests/node.mjs). TMPDIR must be short enough for a control socket under it (107 bytes).
//
// Prints one line for each phase and exits with 0 if everything held, 1 otherwise. It takes about a
// minute, and is not one of `node --test tests/*.test.mjs` for that reason.

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { startNode } from '../../../engine/tests/node.mjs';

const BIN = fileURLToPath(new URL('../bin/mv-host.mjs', import.meta.url));
const WATCH = fileURLToPath(new URL('./fixtures/loop-watch.mjs', import.meta.url));
const VISITOR = fileURLToPath(new URL('./fixtures/load-visitor.mjs', import.meta.url));
const PLATE = fileURLToPath(new URL('../../../dev/blocks/plate', import.meta.url));

/** How many visitors stand in the block. */
const VISITORS = 16;
/** How long everybody sends at the honest rate, and how long one of them floods afterwards, in seconds. */
const HONEST_SECONDS = 30;
const FLOOD_SECONDS = 10;
/** The longest a 10 ms timer of the host's process may have waited between two turns, in milliseconds. */
const LONGEST_GAP_MS = 250;
/** How much more memory the host's process and its host half's process may hold at the end of the honest phase than a third of the way in, in bytes. */
const GROWTH_BYTES = 32 * 1024 * 1024;
/** How long anything that is waited for may take, in milliseconds. */
const WAIT_MS = 30_000;
/** The block's box: its corner of lowest x and z, and the plate's size along x and z (dev/blocks/plate/block.json). */
const CORNER = [29, 29];
const SIDE = 8;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const failures = [];
const hold = (condition, message) => {
  if (!condition) failures.push(message);
};
/** What is ended when the run is over, last started first. */
const cleanups = [];

async function until(what, is, within = WAIT_MS) {
  const end = Date.now() + within;
  for (;;) {
    const found = await is();
    if (found) return found;
    if (Date.now() > end) throw new Error(`${what} did not come within ${within} ms`);
    await sleep(100);
  }
}

/** The resident memory of a process in bytes, as the system says it, or 0 if the process is gone. */
function residentBytes(pid) {
  try {
    return Number(/^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) * 1024;
  } catch {
    return 0;
  }
}

/** The process a host runs its host half in: the one child of the host that was started with `--frozen-intrinsics` (engine/sandbox/hostside/HostProgram.ts). */
function halfProcess(hostPid) {
  const children = readdirSync(`/proc/${hostPid}/task`).flatMap((thread) => readFileSync(`/proc/${hostPid}/task/${thread}/children`, 'utf8').split(' ').filter(Boolean));
  const found = children.filter((child) => readFileSync(`/proc/${child}/cmdline`, 'utf8').split('\0').includes('--frozen-intrinsics'));
  if (found.length !== 1) throw new Error(`the host has ${found.length} processes that run a host half`);
  return Number(found[0]);
}

/** Starts one visitor at x, z. `last()` is the line it said last, `say(word)` tells it a word, and `ended` resolves when its process is gone. */
function visitor(node, x, z) {
  const child = spawn(process.execPath, [VISITOR, `${node.id}@${node.url}`, `${x},${z}`], { stdio: ['pipe', 'pipe', 'inherit'] });
  let last;
  createInterface({ input: child.stdout }).on('line', (line) => (last = JSON.parse(line)));
  const ended = new Promise((done) => child.on('exit', done));
  cleanups.push(() => child.kill('SIGKILL'));
  return { last: () => last, say: (word) => child.stdin.write(`${word}\n`), ended };
}

const dropped = (info) => Object.values(info.dropped).reduce((sum, count) => sum + count, 0);

async function run() {
  const node = await startNode({ after: (end) => cleanups.push(end) });
  const folder = mkdtempSync(join(tmpdir(), 'mv-load-block-'));
  const own = mkdtempSync(join(tmpdir(), 'mv-load-host-'));
  cleanups.push(() => [folder, own].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  cpSync(PLATE, folder, { recursive: true });
  const control = join(own, 'control.sock');
  const watched = join(own, 'loop.jsonl');
  const host = spawn(process.execPath, [
    '--import', WATCH, BIN, 'run', folder, '--node', `${node.id}@${node.url}`, '--corner', CORNER.join(','), '--max-visitors', String(2 * VISITORS),
    '--key', join(own, 'host.key'), '--rtc-bind', '127.0.0.1', '--control', control,
  ], { env: { ...process.env, MV_LOOP_WATCH: watched }, stdio: ['ignore', 'ignore', 'inherit'] });
  const hostGone = new Promise((done) => host.on('exit', done));
  // Told to stop, the host says goodbye and ends its host half. One that does not is killed.
  cleanups.push(async () => {
    host.kill('SIGTERM');
    await Promise.race([hostGone, sleep(5000).then(() => host.kill('SIGKILL'))]);
  });
  const status = () => {
    const asked = spawnSync(process.execPath, [BIN, 'status', folder, '--json', '--control', control], { encoding: 'utf8' });
    return asked.status === 0 ? JSON.parse(asked.stdout) : undefined;
  };
  /** The lines the host's process wrote of itself since the line number `from`. */
  const watch = (from = 0) => readFileSync(watched, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).slice(from);
  await until('the host half', () => status()?.program.state === 'running');

  // The visitors stand on a grid of two metres around the plate, which is a metre in front of the box's middle.
  const side = Math.ceil(Math.sqrt(VISITORS));
  const visitors = [];
  for (let n = 0; n < VISITORS; n += 1) {
    const along = (index) => SIDE / 2 - 1 + (index * 2) / (side - 1);
    visitors.push(visitor(node, CORNER[0] + along(n % side), CORNER[1] + along(Math.floor(n / side)) - 1));
  }
  await until('the welcome of every visitor', () => visitors.every((one) => one.last()?.state === 'welcomed'));
  await until('everybody being told to the host half', () => status().program.inside === VISITORS);
  const half = halfProcess(host.pid);

  // ---- honest ----
  const from = watch().length;
  const memory = [];
  const sampling = setInterval(() => memory.push({ host: residentBytes(host.pid), half: residentBytes(half) }), 1000);
  for (const one of visitors) one.say('toggle');
  await sleep(HONEST_SECONDS * 1000);
  for (const one of visitors) one.say('rest');
  clearInterval(sampling);
  // What was sent last has a moment to arrive and to come back as the state.
  const settled = await until('the count of the last toggle', () => {
    const lines = visitors.map((one) => one.last());
    const up = lines.reduce((sum, line) => sum + line.up, 0);
    return lines.every((line) => line.waiting === 0 && line.toggles === up) && { lines, up };
  }).catch(() => ({ lines: visitors.map((one) => one.last()), up: visitors.reduce((sum, one) => sum + one.last().up, 0) }));
  const honest = status();
  const gaps = watch(from).map((line) => line.gapMs);
  const third = memory[Math.floor(memory.length / 3)];
  const end = memory.at(-1);
  const counted = Math.max(...settled.lines.map((line) => line.toggles ?? 0));
  const sent = settled.lines.reduce((sum, line) => sum + line.sent, 0);
  hold(settled.up === sent, `honest: the visitors handed over ${sent} toggles and their networks took ${settled.up}`);
  hold(counted === settled.up, `honest: the visitors' networks took ${settled.up} toggles and the host half counted ${counted}`);
  hold(settled.lines.every((line) => line.toggles === counted), `honest: the visitors hold different counts: ${settled.lines.map((line) => line.toggles).join(', ')}`);
  hold(honest.program.counters.framesRefused === 0 && honest.program.counters.framesUnsent === 0, `honest: the host refused ${honest.program.counters.framesRefused} frames and left ${honest.program.counters.framesUnsent} unsent`);
  hold(honest.program.epoch === 1 && honest.program.welcomed === VISITORS, `honest: the host half stands at epoch ${honest.program.epoch} with ${honest.program.welcomed} welcomed`);
  hold(settled.lines.every((line) => line.welcomes === 1 && line.offlines === 0 && line.linksLost === 0 && dropped(line) === 0), `honest: a visitor lost its link, was told offline or dropped a frame: ${JSON.stringify(settled.lines.filter((line) => line.offlines || line.linksLost || dropped(line)))}`);
  hold(Math.max(...gaps) <= LONGEST_GAP_MS, `honest: a 10 ms timer of the host waited ${Math.max(...gaps)} ms`);
  hold(end.host - third.host <= GROWTH_BYTES && end.half - third.half <= GROWTH_BYTES, `honest: memory grew from ${JSON.stringify(third)} to ${JSON.stringify(end)}`);
  const mib = (bytes) => (bytes / 1024 / 1024).toFixed(0);
  console.log(`honest: ${VISITORS} visitors sent ${sent} toggles in ${HONEST_SECONDS} s (${(sent / HONEST_SECONDS).toFixed(0)} a second); their networks took ${settled.up} and the host half counted ${counted}; `
    + `the host refused ${honest.program.counters.framesRefused} frames and left ${honest.program.counters.framesUnsent} unsent of ${honest.program.counters.framesOut} out; `
    + `no visitor lost its link, was told offline or dropped a frame; the host's 10 ms timer waited ${Math.max(...gaps)} ms at the longest (median ${gaps.toSorted((a, b) => a - b)[Math.floor(gaps.length / 2)]} ms); `
    + `memory after ${Math.floor(memory.length / 3)} s and after ${memory.length} s: the host ${mib(third.host)} and ${mib(end.host)} MiB, its host half ${mib(third.half)} and ${mib(end.half)} MiB`);

  // ---- flood ----
  const [flooder, ...others] = visitors;
  const before = { lines: others.map((one) => one.last()), counted, watch: watch().length, host: status() };
  for (const one of others) one.say('toggle');
  flooder.say('flood');
  await sleep(FLOOD_SECONDS * 1000);
  for (const one of visitors) one.say('rest');
  await sleep(2000);
  const after = others.map((one) => one.last());
  const flooded = flooder.last();
  const hostAfter = status();
  const took = after.reduce((sum, line, at) => sum + line.up - before.lines[at].up, 0);
  const countedAfter = Math.max(...after.map((line) => line.toggles ?? 0));
  const floodGaps = watch(before.watch).map((line) => line.gapMs);
  hold(flooded.linksLost >= 1 && flooded.offlines >= 1, `flood: the flooder lost its link ${flooded.linksLost} times and was told offline ${flooded.offlines} times`);
  hold(after.every((line) => line.welcomes === 1 && line.offlines === 0 && line.linksLost === 0 && dropped(line) === 0), `flood: an honest visitor lost its link, was told offline or dropped a frame: ${JSON.stringify(after.filter((line) => line.offlines || line.linksLost || dropped(line)))}`);
  hold(countedAfter - before.counted === took, `flood: the honest visitors' networks took ${took} toggles and the count rose by ${countedAfter - before.counted}`);
  hold(after.every((line) => line.toggles === countedAfter), `flood: the honest visitors hold different counts: ${after.map((line) => line.toggles).join(', ')}`);
  hold(hostAfter.program.epoch === 1 && hostAfter.program.state === 'running', `flood: the host half stands as ${hostAfter.program.state}, epoch ${hostAfter.program.epoch}`);
  hold(Math.max(...floodGaps) <= LONGEST_GAP_MS, `flood: a 10 ms timer of the host waited ${Math.max(...floodGaps)} ms`);
  console.log(`flood: one visitor handed over ${flooded.sent - settled.lines[0].sent} events in ${FLOOD_SECONDS} s, each program message forty times on the link: its link was closed ${flooded.linksLost} times and it was told offline ${flooded.offlines} times; `
    + `the ${others.length} others sent on: their networks took ${took} toggles and the count rose by ${countedAfter - before.counted}, none of them lost its link, was told offline or dropped a frame; `
    + `the host took ${hostAfter.program.counters.framesIn - before.host.program.counters.framesIn} frames in that time and refused ${hostAfter.program.counters.framesRefused - before.host.program.counters.framesRefused} of them, and its 10 ms timer waited ${Math.max(...floodGaps)} ms at the longest`);

  for (const one of visitors) one.say('end');
  await Promise.race([Promise.all(visitors.map((one) => one.ended)), sleep(5000)]);
}

let broke;
try {
  await run();
} catch (error) {
  broke = error;
}
for (const end of cleanups.reverse()) await end();
if (broke) console.log(`FAILED: ${broke.stack ?? broke}`);
for (const failure of failures) console.log(`FAILED: ${failure}`);
console.log(broke || failures.length > 0 ? 'not ok' : 'ok');
process.exit(broke || failures.length > 0 ? 1 : 0);
