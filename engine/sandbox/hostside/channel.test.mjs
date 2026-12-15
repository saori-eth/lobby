// A child that is no program at all: it has broken out of the runtime, or never was one, and does
// with its two pipes and its process what it likes (./programs/raw.mjs). Each is ended as its test
// names, nothing it wrote after its end is heard, and the host's own thread stays free meanwhile:
// the longest gap of a timer of 10 ms on that thread is measured during the floods and printed.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { alive, gaps, gone, raw, stopAll, wait } from './testing.mjs';

after(stopAll);

/** The longest gap of the timer that this thread may show while a child floods. A loaded machine alone shows a few hundred. */
const MAX_GAP_MS = 1500;

/** Runs a raw child to its end. Gives what it ended with, after making sure that it is gone and that nothing more is heard. */
async function toTheEnd(one, { ticks = false, ms = 20_000 } = {}) {
  let stop = () => {};
  if (ticks) { await one.built(); stop = one.ticking(); }
  const [, why, message] = await one.ended(ms);
  stop();
  assert.ok(await gone(one.host.pid), 'the child is killed');
  const heard = one.heard.length;
  await wait(250);
  assert.equal(one.heard.length, heard, 'something was heard after the end');
  assert.equal(one.of('ended').length, 1, 'the end is told once');
  return [why, message];
}

test('a child that floods is ended for it, and the host\'s thread stays free', async (t) => {
  const idle = gaps();
  await wait(1500);
  const base = idle();
  const cases = [
    ['a flood of logs', 'flood', /more than 600 messages in a second/],
    ['a flood of sends', 'flood', /more than 600 messages in a second/],
    ['a flood of shares', 'flood', /more than 600 messages in a second/],
    ['a flood of makes', 'flood', /more than 600 messages in a second/],
    ['a flood after built', 'flood', /more than 600 messages in a second/],
    ['a flood of lines of 60 KiB', 'flood', /more than 2097152 bytes in a second/],
    ['no line feed for ever, fast', 'protocol', /more than 65536 bytes without ending a line/],
  ];
  let worst = 0;
  for (const [behaviour, wanted, said] of cases) {
    await t.test(behaviour, async () => {
      const measure = gaps();
      const one = raw(behaviour);
      const started = performance.now();
      const [why, message] = await toTheEnd(one);
      const took = performance.now() - started;
      const gap = measure();
      worst = Math.max(worst, gap);
      assert.equal(why, wanted);
      assert.match(message, said);
      // What passed before the end is within the wire's rates: a second's sends, the patches the pace lets through.
      assert.ok(one.sends().length <= 20, `${one.sends().length} sends passed`);
      assert.ok(one.of('share').length <= 9, `${one.of('share').length} patches passed`);
      assert.ok(one.of('log').length <= 22, `${one.of('log').length} lines passed`);
      console.log(`    ${behaviour}: ended as ${why} after ${Math.round(took)} ms; the longest gap of a 10 ms timer on the host's thread was ${gap} ms`);
      assert.ok(gap < MAX_GAP_MS, `the host's thread stood still for ${gap} ms`);
    });
  }
  await t.test('eight children flood at once', async () => {
    const measure = gaps();
    const all = Array.from({ length: 8 }, (_, n) => raw(n % 2 ? 'a flood of sends' : 'a flood of lines of 60 KiB'));
    const ends = await Promise.all(all.map((one) => toTheEnd(one)));
    const gap = measure();
    worst = Math.max(worst, gap);
    assert.deepEqual(ends.map(([why]) => why), Array(8).fill('flood'));
    console.log(`    eight children flooding at once: the longest gap of a 10 ms timer on the host's thread was ${gap} ms`);
    assert.ok(gap < MAX_GAP_MS, `the host's thread stood still for ${gap} ms`);
  });
  console.log(`    the longest gap of a 10 ms timer on the host's thread: ${worst} ms during the floods, ${base} ms with no child at all`);
});

test('a child that writes what is no line of the channel is ended for the protocol', async (t) => {
  const cases = [
    ['a line of 1 MiB', /a line of more than 65536 bytes|more than 65536 bytes without ending a line/],
    ['a line that is no JSON', /a line that is no JSON/],
    ['a line that is half JSON', /a line that is no JSON/],
    ['a line that is no UTF-8', /a line that is no JSON/],
    ['an empty line', /a line that is no JSON/],
    ['a line that is null', /./],
    ['a line that is a list', /./],
    ['goes on after the end', /a line that is no JSON/],
    ['a state that carries more than its tick', /a state that carries more or less than its tick/, true],
    ['a state whose tick is text', /./, true],
  ];
  for (const [behaviour, said, ticks] of cases) {
    await t.test(behaviour, async () => {
      const one = raw(behaviour);
      const [why, message] = await toTheEnd(one, { ticks });
      assert.equal(why, 'protocol', message);
      assert.match(message, said);
      assert.equal(one.sends().length, 0);
      assert.equal(one.of('built').length, ticks ? 1 : 0, 'nothing that came after the bad line was taken');
    });
  }
});

test('a child that says nothing, or nothing whole, is ended for its time', async (t) => {
  const cases = [
    ['says nothing', { builtMs: 1200 }, /init had not returned after 1200 ms/, false],
    ['no line feed for ever, slowly', { builtMs: 1200 }, /init had not returned after 1200 ms/, false],
    ['no line feed for ever, slowly, once built', { tickMs: 500 }, /tick \d+ was not answered within 500 ms/, true],
    ['answers no tick', { tickMs: 500 }, /tick \d+ was not answered within 500 ms/, true],
    ['reads nothing', { tickMs: 500 }, /tick \d+ was not answered within 500 ms/, true],
    ['ignores every signal and hangs', { tickMs: 500 }, /tick \d+ was not answered within 500 ms/, true],
    ['stops itself', { tickMs: 500 }, /tick \d+ was not answered within 500 ms/, true],
  ];
  for (const [behaviour, settings, said, ticks] of cases) {
    await t.test(behaviour, async () => {
      const [why, message] = await toTheEnd(raw(behaviour, '', settings), { ticks });
      assert.equal(why, 'time');
      assert.match(message, said);
    });
  }
  await t.test('reads nothing, while the engine goes on sending', async () => {
    // No tick is ever missed here, so only what waits to be written can end it.
    const one = raw('reads nothing', '', { tickMs: 600_000 });
    await one.built();
    const data = JSON.stringify('x'.repeat(4000));
    const sending = setInterval(() => { for (let n = 0; n < 20; n += 1) one.host.event('hit', 3, data); }, 20);
    const [why, message] = await toTheEnd(one);
    clearInterval(sending);
    assert.equal(why, 'time');
    assert.match(message, /the child takes nothing of what it is sent: more than 1048576 bytes wait/);
  });
});

test('a child that ends itself, or closes its output, is ended as exit', async (t) => {
  const cases = [
    ['exits with 0 at once', /^the child ended by itself, with code 0$/, false],
    ['exits with 0 once built', /^the child ended by itself, with code 0$/, true],
    ['exits with 7', /^the child ended by itself, with code 7$/, true],
    ['throws', /^the child ended by itself, with code 1$/, true],
    ['closes its output', /^the child closed its output and went on running$/, true],
  ];
  for (const [behaviour, said, builds] of cases) {
    await t.test(behaviour, async () => {
      const one = raw(behaviour);
      const [why, message] = await toTheEnd(one);
      assert.equal(why, 'exit');
      assert.match(message, said);
      assert.equal(one.of('built').length, builds ? 1 : 0);
    });
  }
  await t.test('aborts itself: told as memory, since that is how Node ends a process whose heap is full', async () => {
    const [why, message] = await toTheEnd(raw('aborts itself'));
    assert.equal(why, 'memory');
    assert.match(message, /the child was aborted/);
  });
});

test('a child that grows without using the heap is ended for its memory', { skip: process.platform !== 'linux' && 'the process\'s size is read from /proc' }, async () => {
  const [why, message] = await toTheEnd(raw('grows without a heap'));
  assert.equal(why, 'memory');
  assert.match(message, /the child holds \d+ bytes of memory/);
});

test('a child that ignores every signal it can is still killed by stop()', async () => {
  const one = raw('ignores every signal it can');
  await one.built();
  const stop = one.ticking();
  const pid = one.host.pid;
  // It does ignore them: asked to end, it writes a line and runs on.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.kill(pid, signal);
  await one.until((all) => all.filter((event) => event[0] === 'log' && /^ignored SIG/.test(event[2])).length === 3, 5000, 'the three lines');
  assert.ok(alive(pid));
  assert.equal(one.of('ended').length, 0);
  const started = performance.now();
  one.host.stop();
  assert.ok(await gone(pid, 2000), 'SIGKILL is not ignored');
  console.log(`    a child that ignores SIGTERM, SIGINT and SIGHUP was gone ${Math.round(performance.now() - started)} ms after stop()`);
  stop();
  const heard = one.heard.length;
  await wait(250);
  assert.equal(one.heard.length, heard, 'nothing is heard after stop(), ended neither');
});

test('a child that hangs and ignores every signal is killed by stop(), without waiting for any thread', async () => {
  const one = raw('ignores every signal and hangs', '', { tickMs: 600_000 });
  await one.built();
  const pid = one.host.pid;
  process.kill(pid, 'SIGTERM');
  await wait(200);
  assert.ok(alive(pid));
  one.host.stop();
  // Killed before stop() returned: only the system's own bookkeeping remains.
  assert.ok(await gone(pid, 1000));
});

test('what a child writes that is no trouble: a second built, an answer to a tick never sent, its error output', async (t) => {
  await t.test('built twice is built once', async () => {
    const one = raw('built twice');
    await one.until((all) => all.some((event) => event[0] === 'log' && event[2] === 'twice'));
    assert.equal(one.of('built').length, 1);
    one.host.stop();
  });
  await t.test('a state for a tick that was never sent answers nothing', async () => {
    const one = raw('a state for a tick that was never sent', '', { tickMs: 500 });
    await one.built();
    const stop = one.ticking();
    await wait(1500);
    stop();
    assert.equal(one.of('ended').length, 0, JSON.stringify(one.of('ended')));
    one.host.stop();
  });
  await t.test('125 MiB on its error output go nowhere', async () => {
    const one = raw('floods its error output');
    await one.until((all) => all.some((event) => event[0] === 'log' && /^wrote 125 MiB/.test(event[2])), 30_000);
    assert.equal(one.of('ended').length, 0);
    one.host.stop();
    assert.ok(await gone(one.host.pid));
  });
});
