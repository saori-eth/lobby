// What a visitor's end of a block's program and the host's side of it make of each other. Run it with
// `node --test engine/systems/programs/visitor.test.mjs`.
//
// The visitor's end is the real one (./visitor.ts, the `VisitorChannel` a page's Programs system holds
// for a copy), without a page: what it would pass down to a copy is kept here, as a copy keeps it. The
// host is the real one too: a host world with its real hosting, its real host's side of the program
// (../HostPrograms.ts) and the real host half, a child process behind its gate, joined to the visitors
// by the network made of nothing of ../../tests/two-worlds.mjs. So what is pinned here is that the two
// files agree on the order of the frames: neither is tested against a stand-in the other's author wrote.
//
// Like ../../tests/programs.test.mjs it needs a system that shows a process's memory under /proc.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StandIn, frames, hostWorld, wait } from '../../tests/two-worlds.mjs';

const { VisitorChannel, JOIN_RETRY_MS } = await import('./visitor.ts');

/** The program of these tests: its host half counts what it is sent and says who sent it. */
const PROGRAM = `
import { world, app } from 'mv';
export function init() {
  if (!world.isHost) return;
  app.state.count = 0;
  app.on('add', (data, from) => {
    app.state.count += 1;
    app.state.by = from;
    app.send('added', { count: app.state.count, from, data });
  });
}
`;

/**
 * One visitor: the two-worlds stand-in for its key and its link, with a real `VisitorChannel` in the
 * place of what the stand-in makes of the frames. `down` is every message the channel passed down, and
 * `state`, `events` and `offline` are what a copy would hold after them.
 */
class Page extends StandIn {
  down = [];
  state = {};
  events = [];
  offline = true;
  /** Every frame this end handed the network, decoded, with what the network answered. */
  up = [];
  reports = [];
  #net;
  #timer;

  constructor(t, one, index) {
    super(one.network, index);
    this.#net = one.network;
    this.channel = new VisitorChannel(Uint8Array.from(one.manifest().match(/../g), (pair) => parseInt(pair, 16)), {
      send: (bytes) => {
        const answer = this.#net.linked.has(this.key) && this.#net.visiting.has(this.key) ? 'queued' : 'not-linked';
        this.up.push({ ...frames.decode(bytes), answer });
        // As the real network hands it over: later, and never from inside the call.
        if (answer === 'queued') queueMicrotask(() => this.raw(bytes.slice()));
        return answer;
      },
      down: (message) => {
        this.down.push(message);
        if (message.t === 'welcome') {
          this.state = JSON.parse(message.state);
          this.events = [];
          this.offline = false;
        } else if (message.t === 'patch') {
          const patch = JSON.parse(message.state);
          Object.assign(this.state, patch.set);
          for (const key of patch.del) delete this.state[key];
        } else if (message.t === 'event') this.events.push([message.name, message.from, message.json === '' ? undefined : JSON.parse(message.json)]);
        else this.offline = true;
      },
      report: (text) => this.reports.push(text),
    }, performance.now());
    this.#timer = setInterval(() => this.channel.tick(performance.now()), 16);
    t.after(() => clearInterval(this.#timer));
  }

  /** What the network hands over from the host. */
  take(bytes) {
    this.channel.receive(bytes, performance.now());
  }

  link() {
    super.link();
    this.channel.linkUp(performance.now());
    return this;
  }

  unlink() {
    super.unlink();
    this.channel.linkLost(performance.now());
    return this;
  }

  /** The copy sends an event to its host half, as the wall's hook hands it over. */
  say(name, data, epoch = this.channel.info().epoch) {
    this.channel.sends([{ name, json: data === undefined ? '' : JSON.stringify(data), to: 0, epoch }], performance.now());
  }

  /** The sessions of the joins the network took, in order. */
  get joins() {
    return this.up.filter((frame) => frame.kind === 'join' && frame.answer === 'queued').map((frame) => frame.session);
  }
}

/** A host whose half has built, and the pages 1 to `count`, admitted, linked, open and welcomed. */
async function welcomed(t, count) {
  const one = await hostWorld(t, { source: PROGRAM });
  await one.until(() => one.heard('built').length > 0, 20_000, 'the host half');
  const pages = [];
  for (let index = 1; index <= count; index += 1) {
    const page = new Page(t, one, index).arrive().link();
    page.channel.setOpen(true, performance.now());
    pages.push(page);
    await one.until(() => page.channel.info().state === 'welcomed', 5_000, `the welcome of page ${index}`);
  }
  await one.until(() => pages.every((page) => page.channel.info().people === count), 5_000, 'the rosters');
  return { ...one, pages };
}

/** Everything a channel dropped, as one number. */
const dropped = (page) => Object.values(page.channel.info().dropped).reduce((sum, each) => sum + each, 0);

test('a join is welcomed: the number, the state, and a roster kept at the page; a send reaches the half with the number of its visit, and the event and the patch come down', async (t) => {
  const { pages: [ann, bob], until, programs } = await welcomed(t, 2);
  assert.deepEqual(ann.down[0], { t: 'welcome', me: 1, epoch: 1, state: '{"count":0}' });
  assert.deepEqual(bob.down[0], { t: 'welcome', me: 2, epoch: 1, state: '{"count":0}' });
  // One join was enough for each, and the table of each names both by their keys.
  assert.deepEqual([ann.joins.length, bob.joins.length], [1, 1]);
  assert.deepEqual([...ann.channel.numbers()].sort(), [[ann.key, 1], [bob.key, 2]]);
  assert.deepEqual([...bob.channel.numbers()].sort(), [[ann.key, 1], [bob.key, 2]]);

  bob.say('add', { from: 1, liar: true });
  await until(() => ann.events.length === 1 && bob.events.length === 1 && ann.state.count === 1 && bob.state.count === 1, 5_000, 'the event and the patch');
  // The event is from the host (0); who sent the `add` is in what the half wrote, by the number of the visit.
  assert.deepEqual(ann.events, [['added', 0, { count: 1, from: 2, data: { from: 1, liar: true } }]]);
  assert.deepEqual(ann.state, { count: 1, by: 2 });
  assert.deepEqual(bob.state, { count: 1, by: 2 });
  // Nothing a copy was passed carries a key.
  for (const page of [ann, bob]) assert.equal(JSON.stringify(page.down).includes(ann.key.slice(0, 16)) || JSON.stringify(page.down).includes(bob.key.slice(0, 16)), false);
  // Neither end dropped anything of the other's.
  assert.deepEqual([dropped(ann), dropped(bob)], [0, 0]);
  assert.equal(programs.status().counters.framesRefused, 0);
});

test('a reload of the host half: the copy is told offline by the roster that takes its own number, and welcomed again on the session it has, with the next epoch and the state from nothing', async (t) => {
  const { pages: [ann, bob], until, hosting, manifest } = await welcomed(t, 2);
  ann.say('add');
  await until(() => bob.state.count === 1, 5_000, 'the first count');
  assert.deepEqual(await hosting.reload(), { ok: true, manifest: manifest(), changed: false });
  await until(() => ann.offline && bob.offline, 5_000, 'offline');
  assert.deepEqual(ann.down.at(-1), { t: 'offline' });
  assert.deepEqual([ann.channel.info().state, ann.channel.info().people], ['joining', 0]);
  await until(() => ann.channel.info().welcomes === 2 && bob.channel.info().welcomes === 2, 20_000, 'the second welcome');
  assert.deepEqual(ann.down.at(-1).t === 'welcome' ? ann.down.at(-1) : ann.down.findLast((message) => message.t === 'welcome'), { t: 'welcome', me: 1, epoch: 2, state: '{"count":0}' });
  assert.deepEqual(ann.state, { count: 0 });
  // Every join of the page asked with one session: the host welcomed it again by itself.
  assert.equal(new Set(ann.joins).size, 1);
  assert.equal(ann.channel.info().offlines, 1);
  await until(() => ann.channel.info().people === 2, 5_000, 'the roster of the new epoch');
  // A send of the new epoch counts from nothing.
  bob.say('add');
  await until(() => ann.state.count === 1 && ann.state.by === 2, 5_000, 'the count of the new epoch');
  assert.deepEqual([dropped(ann), dropped(bob)], [0, 0]);
});

test('a link that drops and opens again: offline, and the same session is welcomed again with the number it had', async (t) => {
  const { pages: [ann, bob], until } = await welcomed(t, 2);
  bob.unlink();
  assert.equal(bob.offline, true);
  await until(() => ann.channel.info().people === 1, 5_000, 'the roster without the one whose link dropped');
  // A send into no link is dropped, and the copy is told nothing twice.
  bob.say('add');
  assert.equal(bob.channel.info().offlines, 1);
  await wait(100);
  bob.link();
  await until(() => bob.channel.info().state === 'welcomed', 5_000, 'the welcome on the new link');
  assert.deepEqual(bob.down.findLast((message) => message.t === 'welcome'), { t: 'welcome', me: 2, epoch: 1, state: '{"count":0}' });
  assert.equal(new Set(bob.joins).size, 1);
  await until(() => ann.channel.info().people === 2 && bob.channel.info().people === 2, 5_000, 'the rosters after the link came back');
  assert.equal(dropped(ann), 0);
  // What the page dropped is its own send into no link, and no frame of the host.
  assert.deepEqual(bob.channel.info().dropped, { rate: 0, unreadable: 0, misdirected: 0, session: 0, early: 0, stale: 0, roster: 0, unsent: 1 });
});

test('the visit ends and begins again: part, then a new session, a new number, and the state whole', async (t) => {
  const { pages: [ann, bob], until } = await welcomed(t, 2);
  ann.say('add');
  await until(() => bob.state.count === 1, 5_000, 'the count');
  // The page closes the channel as the visit ends; the node says the same to the host a little later.
  bob.channel.setOpen(false, performance.now());
  assert.deepEqual([bob.offline, bob.up.at(-1).kind, bob.up.at(-1).session], [true, 'part', bob.joins[0]]);
  await until(() => ann.channel.info().people === 1, 5_000, 'the roster after the part');
  bob.unlink().leave();
  await wait(100);
  bob.arrive().link();
  bob.channel.setOpen(true, performance.now());
  await until(() => bob.channel.info().state === 'welcomed', 5_000, 'the welcome of the return');
  assert.deepEqual(bob.down.at(-1), { t: 'welcome', me: 3, epoch: 1, state: '{"count":1,"by":1}' });
  assert.equal(new Set(bob.joins).size, 2);
  await until(() => ann.channel.numbers().get(bob.key) === 3, 5_000, 'the new number in the other page\'s table');
});

test('a welcome this end dropped for its rate is asked for again with a new session, which the host answers', async (t) => {
  const { pages: [ann], until } = await welcomed(t, 1);
  ann.say('add');
  await until(() => ann.state.count === 1, 5_000, 'the count');
  // A flood as from a hostile host empties what the rates hold; then the half's patch finds them empty.
  const junk = frames.encode({ kind: 'send', to: 'visitor', epoch: 1, name: 'junk', data: '' });
  for (let n = 0; n < 500; n += 1) ann.channel.receive(junk, performance.now());
  ann.channel.receive(frames.encode({ kind: 'state', epoch: 1, rev: 99, patch: '{"set":{"count":7},"del":[]}' }), performance.now());
  await until(() => ann.channel.info().welcomes === 2, 3 * JOIN_RETRY_MS + 5_000, 'the welcome of the new session');
  assert.equal(ann.offline, false);
  assert.equal(ann.channel.info().offlines, 1);
  assert.equal(new Set(ann.joins).size >= 2, true);
  // The state is the host's, whole, and the number is the one the visit has.
  assert.deepEqual(ann.down.findLast((message) => message.t === 'welcome'), { t: 'welcome', me: 1, epoch: 1, state: '{"count":1,"by":1}' });
  assert.deepEqual(ann.state, { count: 1, by: 1 });
  assert.equal(ann.reports.length >= 1 && /dropped \(\d+ rate\)/.test(ann.reports[0]), true);
});
