// The rows of the gate's own test, at a host: every lie the wall of a visitor's sandbox is tested
// with (apps/web/tests/runtime/gate.mjs: HOSTILE and CHANNEL), told by a host's child instead.
//
// The rows are not copied: this file reads them out of that test's text, with the helpers their
// programs are written in (the PRELUDE of gate-page.ts) and the judges they are judged by, and runs
// each program as it is in a child that has broken out of the runtime (./programs/raw.mjs, 'a row').
// What a row posts goes up as a line, so it passes the same ../checks.ts, with the role `host`.
//
// What must hold at a host, for each row:
//
// - A row that the wall ends (`protocol`, `flood`) is ended for the same here, if a line can say it.
//   Two rows are a visitor's lie and a host's right (a send to one visitor, a share): they pass.
//   A host's copy may hold nothing that is drawn (every limit is 0), and the gate looks at the limit
//   of a light before it reads the light's numbers: such a lie is dropped for the limit, reported,
//   and the child goes on. These are printed.
// - A row whose message a line cannot carry as it is (typed arrays, a Map, a port, a prototype, NaN,
//   a String object) arrives as something else. If that is about a thing that is drawn, it is ended
//   or nothing of it reaches the engine. If it is of the channel, it is ended, or it has become an
//   honest message on the way (a String object arrives as the text it holds) and passes as that;
//   these are printed. A message over the channel's 64 KiB is ended as `protocol`.
// - A row about things that are drawn (the wall drops or clamps them and goes on) reaches the engine
//   as nothing at all: a host's copy draws nothing, and the engine hears only lines of the log.
// - A row of the channel that the wall runs with the role `host` is judged by the wall's own judge.
//   The judge is given what a host's engine hears: `out` in order, and the gate's reports from the
//   log. A host's child is told no reports, so "the same report went down" is taken from what went up.
// - A row that needs a visitor (a welcome, a patch, offline) has no place at a host and is counted.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { gone, raw, stopAll, wait } from './testing.mjs';

after(stopAll);

const GATE = readFileSync(fileURLToPath(new URL('../../../apps/web/tests/runtime/gate.mjs', import.meta.url)), 'utf8');
const PAGE = readFileSync(fileURLToPath(new URL('../../../apps/web/tests/runtime/gate-page.ts', import.meta.url)), 'utf8');
/** The most bytes of a line of the channel (./gate-thread.ts). */
const MAX_LINE_BYTES = 64 * 1024;
/** How many rows run at once: each has a child of its own. */
const AT_ONCE = 8;

/** The text of a file from where one line starts to where another does. */
function between(text, from, to, what) {
  const start = text.indexOf(`\n${from}`);
  const end = text.indexOf(`\n${to}`, start + 1);
  assert.ok(start >= 0 && end > start, `the gate's test is not laid out as this test reads it: ${what} was not found`);
  return text.slice(start + 1, end);
}

// The rows and their judges, as that test defines them.
const helpers = between(GATE, 'const items = ', '// ---- honest ----', 'its helpers');
const hostileRows = between(GATE, 'const ended = ', 'async function hostile(', 'HOSTILE');
const channelRows = between(GATE, 'const outs = ', '/** Sandboxes of a visitor', 'CHANNEL');
const { HOSTILE, CHANNEL } = new Function(`${helpers}\n${hostileRows}\n${channelRows}\nreturn { HOSTILE, CHANNEL };`)();
const PRELUDE = new Function(`return \`${between(PAGE, 'const PRELUDE = `', '`;', 'the PRELUDE').slice('const PRELUDE = `'.length)}\`;`)();

/** What the wall's judge wants a row ended for, if that is what it wants. */
function wantsEnd(judge) {
  for (const why of ['protocol', 'flood']) {
    try { if (judge({ ended: { why, message: '' }, batches: [], host: 'host' }) === null) return why; } catch { /* a judge that reads more than the end */ }
  }
  return null;
}

/**
 * Runs a row's program here, as far as it goes at once, to see what it posts: whether a line can
 * carry each message as it is, and whether one is longer than a line may be.
 */
function posted(code) {
  const messages = [];
  let carried = true;
  const port = { postMessage(message, transfer) { messages.push(message); if (transfer && transfer.length > 0) carried = false; } };
  const timers = [];
  const later = (fn, ms) => { timers.push(fn); return 0; };
  try { new Function('port', 'self', 'setTimeout', `'use strict';\n${PRELUDE}\n${code}`)(port, {}, later); } catch { /* the child says so */ }
  let long = false;
  for (const message of messages) {
    let text;
    try { text = JSON.stringify(message); } catch { carried = false; continue; }
    if (text === undefined) { carried = false; continue; }
    if (Buffer.byteLength(text) > MAX_LINE_BYTES) long = true;
    if (!isDeepStrictEqual(message, JSON.parse(text))) carried = false;
  }
  return { carried, long, count: messages.length };
}

/** What the engine heard of a row, as the wall's judges read it. */
function eventsOf(one) {
  const reports = [];
  const logs = [];
  for (const [, level, text] of one.of('log')) {
    const report = level === 1 && /^(limit|material-refused|material-failed|not-mirrored|threw|clamped|undelivered): ([\s\S]*)$/.exec(text);
    if (report) reports.push({ kind: report[1], about: 0, message: report[2] });
    else if (!text.startsWith('downs ')) logs.push({ level, text });
  }
  logs.push({ level: 0, text: `downs ${JSON.stringify(reports.map((report) => `${report.kind}:0`))}` });
  const out = one.heard.flatMap((event) => (event[0] === 'sends' ? event[1].map((send) => ({ t: 'send', ...send })) : event[0] === 'share' ? [{ t: 'share', ...event[1] }] : []));
  const ended = one.of('ended')[0];
  return { host: 'host', ended: ended ? { why: ended[1], message: ended[2] } : null, batches: [{ items: [], reports, logs, fails: [], out, built: true }] };
}

/** Runs one row in a child of its own, to its end or to the end of its program. Plays the events its table asks for. */
async function runRow(code, plays) {
  const one = raw('a row', JSON.stringify({ prelude: PRELUDE, code }));
  let played = false;
  await one.until((all) => {
    if (plays && !played && all.some((event) => event[0] === 'log' && event[2] === 'ask go')) {
      played = true;
      for (const [, message] of plays) one.host.event(message.name, message.from, message.json);
    }
    return all.some((event) => event[0] === 'built' || event[0] === 'ended');
  }, 30_000, 'the end of the row');
  const events = eventsOf(one);
  if (events.ended) assert.ok(await gone(one.host.pid), 'the child of a row that was ended is killed');
  one.host.stop();
  return events;
}

/** Runs rows, a few at a time. `judge(row, events)` gives null or what is wrong. Gives what went wrong, and each row's outcome. */
async function table(rows, judge) {
  const wrong = [];
  const outcomes = [];
  const queue = [...rows];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      let why;
      let events = null;
      try {
        events = await runRow(row.code, row.plays);
        why = judge(row, events);
      } catch (error) { why = `it could not be run: ${error.message}`; }
      outcomes.push([row, events]);
      if (why) wrong.push(`${row.what}: ${why}`);
    }
  }));
  return { wrong, outcomes };
}

const heardOnlyLogs = (events) => events.batches[0].out.length === 0;
const tell = (events) => (events.ended ? `ended as ${events.ended.why}` : `went on, with ${events.batches[0].out.length} for the other end`);

test('the wall\'s rows of lies about things that are drawn (HOSTILE), told by a host\'s child', async () => {
  assert.ok(HOSTILE.length >= 120, `${HOSTILE.length} rows were read`);
  const rows = HOSTILE.map(([what, code, judge]) => ({ what, code, wants: wantsEnd(judge), ...posted(code) }));
  const counts = { same: 0, limit: 0, long: 0, other: 0, nothing: 0 };
  const others = [];
  const limited = [];
  const { wrong, outcomes } = await table(rows, (row, events) => {
    // Whatever a row is, nothing of a thing that is drawn reaches a host's engine.
    if (!heardOnlyLogs(events)) return `something reached the engine: ${JSON.stringify(events.batches[0].out).slice(0, 200)}`;
    if (events.ended && !['protocol', 'flood'].includes(events.ended.why)) return `it was ${tell(events)}: ${events.ended.message}`;
    if (row.long) { counts.long += 1; return events.ended?.why === 'protocol' ? null : `a message over a line's size was to end it as protocol, and it ${tell(events)}`; }
    if (row.wants && row.carried) {
      const limit = !events.ended && events.batches[0].reports.find((report) => report.kind === 'limit');
      if (limit) { counts.limit += 1; limited.push(`${row.what}: ${limit.message}`); return null; }
      counts.same += 1;
      return events.ended?.why === row.wants ? null : `the wall ends it as ${row.wants}, and here it ${tell(events)}`;
    }
    if (row.wants) { counts.other += 1; others.push(`${row.what}: ${tell(events)}`); return null; }
    counts.nothing += 1;
    return null;
  });
  console.log(`    ${rows.length} rows: ${counts.same} that a line carries as they are were ended as the wall ends them; ${counts.limit} were dropped for a limit of 0 before the lie was read; ${counts.long} whose message is over 64 KiB were ended as protocol; ${counts.other} that a line cannot carry as they are were ended or reached nobody; ${counts.nothing} that the wall drops or clamps reached the engine as nothing`);
  console.log(`    of the ${counts.nothing}, ${outcomes.filter(([row, events]) => !row.wants && !row.long && events?.ended).length} were ended (a line carries no typed array) and the rest went on`);
  for (const line of limited) console.log(`      dropped for the limit: ${line}`);
  for (const line of others) console.log(`      cannot be carried as it is: ${line}`);
  assert.deepEqual(wrong, []);
  assert.equal(counts.same + counts.limit + counts.long + counts.other + counts.nothing, rows.length);
  assert.ok(counts.same >= 25, `only ${counts.same} rows could be compared with the wall`);
  assert.ok(counts.limit <= 2, `${counts.limit} lies were dropped for a limit and not ended`);
});

test('the wall\'s rows of the channel (CHANNEL), told by a host\'s child', async () => {
  assert.ok(CHANNEL.length >= 100, `${CHANNEL.length} rows were read`);
  /** The two rows that are a lie from a visitor's sandbox and a host's right. */
  const HOSTS_RIGHT = { 'a send from a visitor\'s sandbox to visitor 7': (out) => out.length === 1 && out[0].t === 'send' && out[0].to === 7, 'a share from a visitor\'s sandbox': (out) => out.length === 1 && out[0].t === 'share' && out[0].set === '{"score":1}' };
  const rows = [];
  const noPlace = [];
  for (const [what, code, judge, options] of CHANNEL) {
    const host = options?.role === 'host';
    const plays = options?.plays;
    // A row that plays the page is a host's row only if all it plays is events: the engine says nothing else to a host's copy.
    if (plays && !(host && Object.keys(plays).join() === 'go' && plays.go.every(([step, message]) => step === 'net' && message && message.t === 'event'))) { noPlace.push(what); continue; }
    if (!host && wantsEnd(judge) !== 'protocol') { noPlace.push(what); continue; }
    rows.push({ what, code, judge, host, plays: plays?.go, ...posted(code) });
  }
  const counts = { ended: 0, right: 0, judged: 0, became: 0 };
  const became = [];
  const { wrong } = await table(rows, (row, events) => {
    if (row.what in HOSTS_RIGHT) { counts.right += 1; return !events.ended && HOSTS_RIGHT[row.what](events.batches[0].out) ? null : `a host may do this, and it ${tell(events)}`; }
    if (!row.host || wantsEnd(row.judge)) {
      // A lie a line cannot carry as it is arrives as what a line can carry: that may be an honest message.
      if (!row.carried && !events.ended) { counts.became += 1; became.push(`${row.what}: ${JSON.stringify(events.batches[0].out)}`); return null; }
      counts.ended += 1;
      return events.ended?.why === 'protocol' ? null : `the wall ends it as protocol, and here it ${tell(events)}`;
    }
    counts.judged += 1;
    return row.judge(events);
  });
  console.log(`    ${CHANNEL.length} rows: ${counts.ended} lies were ended as protocol; ${counts.became} that a line cannot carry as they are arrived as honest messages; ${counts.right} are a host's right and passed; ${counts.judged} rows of the role host passed the wall's own judge; ${noPlace.length} need a visitor's copy (a welcome, a patch, offline) and have no place at a host`);
  for (const line of became) console.log(`      cannot be carried as it is: ${line}`);
  assert.deepEqual(wrong, []);
  assert.equal(counts.right, 2);
  assert.ok(counts.became <= 4, `${counts.became} lies passed as something else`);
  assert.ok(counts.ended >= 40 && counts.judged >= 15, JSON.stringify(counts));
  await wait(100);
});
