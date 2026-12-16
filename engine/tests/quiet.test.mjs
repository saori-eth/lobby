// How somebody who stands still, and is heard of once a second, is drawn by the others: the poses the real
// client sends (*Standing still* in crates/client-core) go through the buffer an avatar is drawn from
// (../lib/pose-interpolation.ts), and the path that is drawn is held against the one a sender that never
// goes quiet would have had. Run it with `node --test 'engine/tests/*.test.mjs'`; it needs the built
// `mv-node`, since two clients meet only at a node.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { NO_NODE, startNode } from './node.mjs';

const { PoseInterpolation } = await import('../lib/pose-interpolation.ts');
const { initSync, WebClient } = await import('../wasm/mv_client_web.js');
initSync({ module: new Uint8Array(readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url))) });

/** How far apart a client sends its poses to somebody near it, in milliseconds. */
const INTERVAL_MS = 125;
/** How long each pose is on its way, in milliseconds. */
const DELIVERY_MS = 40;
/** The walk: along x, at this many metres a second, and this share of the speed still missing goes in a second, as in the page. */
const SPEED = 9;
const DRAG = 10;
/** When the figure stops, in milliseconds after it began to walk, how long it stands and how long it then walks on. */
const STOPS = 2000;
const STANDS = 10_000;
const GOES_ON = 2000;
/**
 * How much later than that it walks on, in each of the walks: over more than the second between two poses of
 * the quiet, and in no step with the interval, since what a lost datagram costs depends on when it was sent.
 */
const LATER = Array.from({ length: 65 }, (_, n) => n * 17);

/** The walk as the page would step it at `rate` frames a second: where the figure is in each frame, and how fast. */
function walk(rate, walksOn) {
  const steps = [];
  let x = 0;
  let speed = 0;
  for (let frame = 0; (frame * 1000) / rate <= walksOn + GOES_ON; frame += 1) {
    const at = (frame * 1000) / rate;
    const wanted = at < STOPS || at >= walksOn ? SPEED : 0;
    speed += (wanted - speed) * (1 - Math.exp(-DRAG / rate));
    if (wanted === 0 && speed < 0.003) speed = 0;
    x += speed / rate;
    steps.push({ at, x, speed });
  }
  return steps;
}

/** The 29 numbers of a figure at `x` that moves along x at `speed`. */
function poseAt(x, speed) {
  const pose = new Float32Array(29);
  pose.set([x, 0, 0, speed, 0, 0, x, 1.6, 0]);
  pose[12] = 1;
  return pose;
}

/**
 * Two clients that met at a real node. Their link is made of nothing: what one sends the other has at
 * once. `pump(now)` carries out what both have queued, and puts each pose one of them hears into its
 * `heard`. Once this resolves the node is heard no more and time passes only as the caller says.
 */
async function meet(t) {
  const node = await startNode(t);
  const ends = [1, 2].map((n) => ({
    client: new WebClient(new Uint8Array(32).fill(n), new Uint8Array(32).fill(n + 2), Date.now()),
    socket: new WebSocket(node.url),
    heard: [],
  }));
  ends.forEach((end, n) => Object.assign(end, { other: ends[1 - n], key: end.client.key }));
  let wanted = 0;
  let over = false;
  const carryOut = (end, output, now) => {
    const { client } = end.other;
    switch (output.kind) {
      case 'send-node':
        if (!over) end.socket.send(output.bytes);
        break;
      case 'open-link':
        wanted += 1;
        if (wanted === 2) for (const each of ends) each.client.link_opened(each.other.key, now);
        break;
      case 'send-reliable':
        client.link_reliable(end.key, output.bytes, now);
        break;
      case 'send-datagram':
        client.link_datagram(end.key, output.bytes, now);
        break;
      case 'peer-pose':
        end.heard.push({ arrives: now + DELIVERY_MS, pose: output.pose, time: output.time, interval: output.interval });
        break;
    }
    output.free();
  };
  const pump = (now) => {
    let idle = 0;
    for (let n = 0; idle < 2; n = 1 - n) {
      idle += 1;
      for (let output = ends[n].client.poll(); output; output = ends[n].client.poll()) {
        idle = 0;
        carryOut(ends[n], output, now);
      }
    }
  };
  for (const { client, socket } of ends) {
    socket.binaryType = 'arraybuffer';
    t.after(() => socket.close());
    socket.onopen = () => client.node_connected(0, node.id, Date.now());
    socket.onmessage = ({ data }) => over || client.node_frame(0, new Uint8Array(data), Date.now());
  }
  const deadline = Date.now() + 15_000;
  while (ends.some(({ heard }) => heard.length === 0)) {
    assert.ok(Date.now() < deadline, 'the two clients did not meet');
    for (const { client } of ends) client.set_pose(poseAt(0, 0), Date.now());
    pump(Date.now());
    await new Promise((done) => setTimeout(done, 5));
  }
  over = true;
  return { walker: ends[0].client, watcher: ends[1], pump };
}

/**
 * What the real client sends of each of the walks, one after the other, as the client at the other end
 * reports it, with the times of that walk.
 */
async function sentOf(t, walks) {
  const { walker, watcher, pump } = await meet(t);
  let over = Math.ceil(Date.now());
  return walks.map((steps) => {
    // Long enough after whatever came before that the first frame of the walk is sent at once.
    const start = over + 2000;
    watcher.heard.length = 0;
    for (const { at, x, speed } of steps) {
      walker.set_pose(poseAt(x, speed), start + at);
      pump(start + at);
    }
    over = Math.ceil(start + steps.at(-1).at);
    const zero = watcher.heard[0].time;
    return watcher.heard.map((each) => ({ ...each, arrives: each.arrives - start, time: each.time - zero }));
  });
}

/** What a client sends that never goes quiet: the pose of each frame that comes an interval or more after the last it sent. */
function restless(steps) {
  const sent = [];
  for (const { at, x, speed } of steps) {
    if (sent.length > 0 && at - sent.at(-1).time < INTERVAL_MS) continue;
    sent.push({ arrives: at + DELIVERY_MS, pose: poseAt(x, speed), time: at, interval: INTERVAL_MS });
  }
  return sent;
}

/** Where the figure is drawn along x in each frame, from the poses of `sent` but the one with the number `lost`. */
function drawn(steps, sent, lost) {
  const buffer = new PoseInterpolation();
  const coming = sent.filter((_, n) => n !== lost);
  const path = [];
  for (const { at } of steps) {
    while (coming.length > 0 && coming[0].arrives <= at) {
      const { pose, time, interval } = coming.shift();
      buffer.push(pose, time / 1000, interval / 1000, at / 1000);
    }
    const now = buffer.sample(at / 1000);
    if (now) path.push({ at, x: now.from[0] + (now.to[0] - now.from[0]) * now.alpha });
  }
  return path;
}

/**
 * The worst of a path that was drawn, from the time `from` to `until`: the furthest step forwards and
 * backwards between two frames, and how far it was behind and ahead of the figure.
 */
function worst(steps, path, from = 0, until = Infinity) {
  const of = { forwards: 0, back: 0, behind: 0, ahead: 0 };
  const first = steps.length - path.length;
  path.forEach(({ at, x }, n) => {
    if (at < from || at > until) return;
    const step = n > 0 ? x - path[n - 1].x : 0;
    const behind = steps[first + n].x - x;
    of.forwards = Math.max(of.forwards, step);
    of.back = Math.max(of.back, -step);
    of.behind = Math.max(of.behind, behind);
    of.ahead = Math.max(of.ahead, -behind);
  });
  return of;
}

/** The mean of each number over all of `cases`. */
const mean = (cases) => Object.fromEntries(Object.keys(cases[0]).map((name) => [name, cases.reduce((sum, of) => sum + of[name], 0) / cases.length]));

/** The worst of all: of every one of `cases` the greatest. */
const greatest = (cases) => Object.fromEntries(Object.keys(cases[0]).map((name) => [name, Math.max(...cases.map((of) => of[name]))]));

for (const rate of [30, 60]) {
  test(`somebody who stops, stands ten seconds and walks on is drawn as if they had never gone quiet, at ${rate} frames a second`, { skip: NO_NODE }, async (t) => {
    const walks = LATER.map((later) => walk(rate, STOPS + STANDS + later));
    const sent = await sentOf(t, walks);
    const before = walks.map(restless);

    // The sender did go quiet, and said so to nobody: it names the interval of somebody who walks all along.
    sent.forEach((poses, n) => {
      const still = poses.filter(({ time }) => time > STOPS + 1500 && time < STOPS + STANDS + LATER[n] - 50);
      const seconds = (STANDS + LATER[n] - 1550) / 1000;
      assert.ok(Math.abs(still.length - seconds) <= 1, `${still.length} poses in the ${seconds} s in which nothing moved`);
      assert.ok(poses.every(({ interval }) => interval === INTERVAL_MS));
    });

    const check = (said, now, then) => {
      assert.ok(now.back <= 0.001, `${said} the figure slides back ${now.back} m`);
      assert.ok(now.ahead <= then.ahead + 0.01, `${said} the figure is drawn ${now.ahead} m ahead of where it is`);
      assert.ok(now.forwards <= then.forwards + 0.01, `${said} the figure jumps ${now.forwards} m in a frame, and ${then.forwards} m if it was never quiet`);
      assert.ok(now.behind <= then.behind + 0.01, `${said} the figure lags ${now.behind} m, and ${then.behind} m if it was never quiet`);
    };
    const tell = (said, now, then) => t.diagnostic(`${said}: ${JSON.stringify(now)}, never quiet: ${JSON.stringify(then)}`);

    // With nothing lost each walk is drawn as it was.
    const whole = walks.map((steps, n) => [sent[n], before[n]].map((poses) => worst(steps, drawn(steps, poses))));
    whole.forEach(([now, then], n) => check(`with nothing lost, setting out ${LATER[n]} ms later,`, now, then));
    tell('nothing lost', greatest(whole.map(([now]) => now)), greatest(whole.map(([, then]) => then)));

    // Each datagram of one walk is lost in turn: the worst that can happen to it is no worse.
    const anyLost = [sent, before].map(([poses]) => greatest(poses.slice(1).map((_, n) => worst(walks[0], drawn(walks[0], poses, n + 1)))));
    check('with any one datagram lost', ...anyLost);
    tell('any one lost', ...anyLost);

    // The second in which it sets out, with one of the datagrams lost that it is drawn from: the poses of the
    // second before, the one that says until when it stood there, and the first of the new walk. The two senders
    // lose different poses here, so a walk is drawn better or worse than it was by what moment it began at. What
    // holds is that the worst moment is no worse, nor all of them taken together.
    const settingOut = [sent, before].map((all) =>
      walks.map((steps, n) => {
        const on = STOPS + STANDS + LATER[n];
        const near = all[n].flatMap(({ time }, lost) => (time > on - 1100 && time < on + 2 * INTERVAL_MS ? [lost] : []));
        return greatest(near.map((lost) => worst(steps, drawn(steps, all[n], lost), on, on + 1000)));
      }),
    );
    check('setting out with one datagram lost', ...settingOut.map(greatest));
    check('setting out with one datagram lost, on average,', ...settingOut.map(mean));
    tell('setting out, one lost', ...settingOut.map(greatest));
    const apart = (name) => Math.max(...walks.map((_, n) => settingOut[0][n][name] - settingOut[1][n][name]));
    t.diagnostic(`setting out, one lost: at one moment worse by up to ${apart('forwards')} m in a frame and ${apart('behind')} m of lag`);
  });
}
