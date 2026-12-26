// Voices between three pages, with made-up tones and no node: each pair has a data channel of its own for voice, as
// the voice channel of a direct link is (packages/engine/extras/voice/VoicePeers.ts says what goes on it).
//
// It checks that frames go only while somebody speaks and to whoever may hear them, that mute, volume, parting and
// release hold, and what the sound costs: bytes and frames a second, the delay from one page's microphone to
// another's speakers on loopback, and how long this browser takes to encode and decode.
//
// MV_WEB_URL must name this checkout's loopback dev server. NODE_PATH locates Playwright. It takes half a minute.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { webUrl } from './web-url.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const url = await webUrl();
assert.equal(new URL(url).hostname, '127.0.0.1');
const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--allow-loopback-in-peer-connection',
    '--disable-features=WebRtcHideLocalIpsWithMdns', '--autoplay-policy=no-user-gesture-required'],
});
const pages = [], errors = [];
// Whatever else may hang, the whole run ends.
setTimeout(() => {
  console.error('The test took over three minutes');
  process.exit(1);
}, 180_000).unref();
// A page that never answers fails the test. Playwright itself gives up on neither of these.
const LIMIT_MS = 20_000;
const limited = (label, work) => {
  let timer;
  return Promise.race([work, new Promise((_, fail) => { timer = setTimeout(() => fail(Error(label + ' took too long')), LIMIT_MS); })])
    .finally(() => clearTimeout(timer));
};
const call = (id, method, arg) => limited(`page ${id} ${method}`, pages[id].evaluate(([name, arg]) => window.test[name](arg), [method, arg]));
const read = () => Promise.all(pages.map((_, i) => call(i, 'read')));
const all = data => data.flatMap(page => Object.values(page.peers));
const until = async (label, check) => {
  for (let i = 0; i < 100; i++) {
    const data = await read();
    if (check(data)) return data;
    await wait(100);
  }
  throw Error(label + ' timed out ' + JSON.stringify(await read()));
};
/** Frames each page had from each other, as six counts. */
const counts = data => all(data).map(link => link.received);
const join = () => Promise.all(pages.map((_, i) => call(i, 'select', ['0', '1', '2'].filter(id => Number(id) !== i))));
const flowing = async () => {
  const before = counts(await read());
  return until('all six streams', data => counts(data).every((n, i) => n > before[i] + 3)
    && data.every(page => page.status.listeners === 2 && page.peak > 0.01));
};

try {
  for (let i = 0; i < 3; i++) {
    const page = await browser.newPage();
    pages.push(page);
    page.on('pageerror', err => { console.error(err); errors.push(String(err)); });
    await page.goto(url + 'tests/voice.html?' + i);
    await page.waitForFunction(() => !!window.test);
  }
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    const offer = await call(i, 'describe', [String(j)]);
    const answer = await call(j, 'describe', [String(i), offer]);
    await call(i, 'answer', [String(j), answer]);
  }
  await until('channels', data => all(data).every(p => p.open));
  await join();
  await until('listening', data => data.every(p => !p.requests && p.status.people.length === 2 && p.status.people.every(v => v.state === 'ready')));
  await wait(500);
  assert.ok(counts(await read()).every(n => n === 0), 'frames came with no microphone open');
  await pages[0].click('#mic');
  await until('listen without microphone', data => data.slice(1).every(p => !p.requests && p.peers[0].received > 3 && p.peak > .01));
  const listener = pages[1];
  assert.equal(await pages[0].textContent('#mic-status'), '2 can hear you');
  assert.equal(await listener.textContent('#mic'), 'Turn on mic');
  await listener.waitForSelector('#speakers .speaker:not([hidden])', { timeout: LIMIT_MS });
  await listener.focus('#volume');
  await listener.keyboard.press('Home');
  await until('no voice volume', data => data[1].peak < .001 && data[2].peak > .01);
  await listener.keyboard.press('End');
  await until('voice volume restored', data => data[1].peak > .01);
  await call(1, 'mute', ['0', true]);
  await until('one person muted', data => data[1].peak < .001 && data[2].peak > .01);
  await listener.waitForSelector('#speakers .speaker', { state: 'detached', timeout: LIMIT_MS });
  // Whom we muted does not hear us either, and what they say is not decoded.
  await pages[1].click('#mic');
  await wait(1500);
  const deaf = await read();
  await wait(1000);
  const still = await read();
  assert.equal(still[0].peers[1].received, deaf[0].peers[1].received, 'somebody muted heard us');
  assert.equal(still[1].peers[0].frames, deaf[1].peers[0].frames, 'somebody muted was played');
  await call(1, 'mute', ['0', false]);
  await until('one person audible again', data => data[1].peak > .01);
  await pages[2].click('#mic');
  const start = await flowing();
  const span = 3000;
  await wait(span);
  const talk = await read();
  const frames = counts(talk).map((n, i) => n - counts(start)[i]);
  const sent = all(talk).map((link, i) => [link.wire.messages - all(start)[i].wire.messages, link.wire.bytes - all(start)[i].wire.bytes]);
  const perSecond = frames.map(n => n * 1000 / span);
  const bytes = sent.reduce((sum, [, b]) => sum + b, 0) / sent.reduce((sum, [n]) => sum + n, 0);
  const encodedPerSecond = talk.map((page, i) => (page.encoded - start[i].encoded) * 1000 / span);
  console.log('Frames a second from each to each', perSecond.map(n => n.toFixed(1)).join(' '), '; encoded a second', encodedPerSecond.map(n => n.toFixed(1)).join(' '));
  console.log('Bytes a frame on the channel', bytes.toFixed(1), '(7 of them the frame header), so', (bytes * 1000 / 60).toFixed(0), 'B/s to each listener');
  assert.ok(perSecond.every(n => n > 14 && n < 19), 'about 16.7 frames a second');
  assert.ok(encodedPerSecond.every(n => n > 14 && n < 19), 'each frame is encoded once for everybody');
  assert.ok(bytes > 20 && bytes < 300, 'a frame of 16 kbit/s');
  for (const page of talk) for (const link of Object.values(page.peers)) {
    assert.equal(link.lost, 0);
    assert.equal(link.missed, 0);
    assert.ok(link.late <= 2 && link.jumps === 0, JSON.stringify(link));
  }
  console.log('Jitter buffers wait', all(talk).map(link => (link.wait * 1000).toFixed(0)).join(' '), 'ms');
  for (let i = 0; i < 3; i++) await call(i, 'tone', false);
  // The microphone holds on for a second and a half after the last word.
  await wait(2100);
  const quiet = counts(await read());
  await wait(1500);
  assert.deepEqual(counts(await read()), quiet, 'frames went in silence');
  const resumed = Date.now();
  for (let i = 0; i < 3; i++) await call(i, 'tone', true);
  await flowing();
  console.log('No frames in 1.5 s of silence. All six resumed within', Date.now() - resumed, 'ms');

  // From one page's microphone to another's speakers: a burst after a silence, at the page's output either way.
  for (let i = 1; i < 3; i++) await call(i, 'tone', false);
  const delays = [];
  for (let round = 0; round < 5; round++) {
    await call(0, 'tone', false);
    await wait(2500);
    const heard = call(1, 'heard');
    const said = await call(0, 'burst', 200);
    delays.push(await heard - said);
  }
  console.log('Mouth to ear on loopback, ms:', delays.map(ms => ms.toFixed(0)).join(' '));
  assert.ok(delays.every(ms => ms > 60 && ms < 400), 'between the frame and the most jitter it waits for');
  for (let i = 0; i < 3; i++) await call(i, 'tone', true);

  await pages[0].keyboard.press('m');
  assert.equal(await pages[0].textContent('#mic'), 'Unmute mic');
  await wait(500);
  const muted = (await read()).slice(1).map(p => p.peers[0].received);
  await wait(700);
  assert.deepEqual((await read()).slice(1).map(p => p.peers[0].received), muted);
  await pages[0].keyboard.press('m');
  assert.equal(await pages[0].textContent('#mic'), 'Unmute mic');
  await pages[0].click('#quick-mic');
  await flowing();
  await call(0, 'select', []);
  await call(1, 'select', ['2']);
  await call(2, 'select', ['1']);
  await wait(450);
  const parted = await read();
  assert.equal(parted[0].status.listeners, 0);
  const left = counts(parted);
  await wait(500);
  assert.equal((await read())[1].peers[0].received, left[2], 'a parted page still sent');
  await join();
  const after = await flowing();
  for (let i = 0; i < 3; i++) await pages[i].click('#mic');
  await wait(500);
  const rejoined = counts(await read());
  await wait(700);
  assert.deepEqual(counts(await read()), rejoined, 'a rejoined sender bypassed mute');
  for (let i = 0; i < 3; i++) await pages[i].click('#mic');
  await flowing();
  for (const p of all(after)) {
    assert.equal(p.errors, 0);
    assert.ok(p.open && p.audio === 0, 'no connection has a section for sound');
  }

  const bench = await call(0, 'bench', 60);
  console.log(`60 s of speech-like sound: encoded in ${bench.encoding.toFixed(0)} ms, decoded in ${bench.decoding.toFixed(0)} ms,`,
    `${bench.frames} frames of ${(bench.bytes / bench.frames).toFixed(0)} bytes on average`);
  // The last frame takes what the encoder held back at the end.
  assert.ok(bench.inOrder && bench.frames - 1000 <= 1 && bench.decoded === bench.frames * 2880, JSON.stringify(bench));

  await call(0, 'hide');
  assert.equal((await read())[0].mic, 'ended');
  await call(0, 'native');
  await pages[0].click('#mic');
  await until('browser capture', data => data[0].mic === 'live');
  for (let i = 0; i < 3; i++) await call(i, 'leave');
  assert.ok((await read()).every(p => p.mic === 'ended'));
  assert.ok((await read()).every(p => p.context === 'suspended'), 'nobody is left to hear');
  await call(0, 'sandbox');
  const frame = pages[0].locator('iframe');
  assert.equal(await frame.getAttribute('allow'), "microphone 'none'");
  const child = await (await frame.elementHandle()).contentFrame();
  assert.equal(await child.evaluate(() => document.featurePolicy.allowsFeature('microphone')), false);
  assert.equal(await pages[0].evaluate(() => document.featurePolicy.allowsFeature('microphone')), true);
  assert.equal(await limited('capture in the frame', child.evaluate(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
      return false;
    } catch (error) {
      return ['NotAllowedError', 'SecurityError'].includes(error.name);
    }
  })), true);
  assert.deepEqual(errors, []);
  for (let i = 0; i < 3; i++) await call(i, 'stop');
  console.log('OK: frames only in speech, mute both ways, rejoin, release and block frame policy');
} finally {
  await limited('closing', browser.close());
}
