// What a world and a system promise. Run it with `node --test 'engine/core/*.test.mjs'`: Node takes the
// types off the two files as it loads them, so this tests the very files the page and a host run.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { System } from './System.ts';
import { World } from './World.ts';

const PHASES = [
  'preTick', 'preFixedUpdate', 'fixedUpdate', 'postFixedUpdate', 'preUpdate', 'update', 'postUpdate',
  'lateUpdate', 'postLateUpdate', 'commit', 'postTick',
];

/**
 * A kind of system that writes each call of `init`, `start`, a phase or `destroy` into `log`, as
 * `name.phase` followed by what the call was given.
 */
function logging(name, log) {
  class Logging extends System {}
  for (const phase of ['init', 'start', ...PHASES, 'destroy']) {
    Logging.prototype[phase] = (...given) => void log.push([`${name}.${phase}`, ...given]);
  }
  return Logging;
}

/** The names in a log, without what each call was given. */
const names = (log) => log.map(([name]) => name);

/** What the calls named `name` in a log were given, one entry for each call. */
const given = (log, name) => log.filter(([called]) => called === name).map(([, ...rest]) => rest);

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
}

/** A system that emits what it is told to, as a real one emits from its own methods. */
class Speaker extends System {
  say(name, ...words) {
    this.emit(name, ...words);
  }
}

test('a registered system is made with the world, put at its key and at the end of the list', () => {
  const world = new World();
  class A extends System {
    answer() {
      return 42;
    }
  }
  class B extends System {}
  const a = world.register('a', A);
  const b = world.register('b', B);
  assert.ok(a instanceof A);
  assert.ok(b instanceof B);
  assert.equal(world.a, a);
  assert.equal(world.b, b);
  assert.equal(world.a.answer(), 42);
  assert.equal(a.world, world);
  assert.deepEqual(world.systems, [a, b]);
});

test('a system is not yet at its key while its constructor runs', () => {
  const world = new World();
  let seen = 'not run';
  class A extends System {
    constructor(given) {
      super(given);
      seen = given.a;
    }
  }
  world.register('a', A);
  assert.equal(seen, undefined);
});

test('registering a key twice throws, and so does a key the world has itself', () => {
  const world = new World();
  class A extends System {}
  const first = world.register('a', A);
  assert.throws(() => world.register('a', A), /already has 'a'/);
  assert.throws(() => world.register('tick', A), /already has 'tick'/);
  assert.throws(() => world.register('register', A), /already has 'register'/);
  assert.equal(world.a, first);
  assert.deepEqual(world.systems, [first]);
});

test('init awaits each system in the order registered, then starts them all', async () => {
  const world = new World();
  const log = [];
  const options = { safemode: true };
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  class Slow extends System {
    async init(given) {
      log.push(['slow.init begins', given]);
      await held;
      log.push(['slow.init ends']);
    }
    start() {
      log.push(['slow.start']);
    }
  }
  world.register('slow', Slow);
  world.register('b', logging('b', log));

  const before = performance.now() / 1000;
  const done = world.init(options);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(names(log), ['slow.init begins']);
  release();
  await done;

  assert.deepEqual(names(log), ['slow.init begins', 'slow.init ends', 'b.init', 'slow.start', 'b.start']);
  assert.equal(log[0][1], options);
  assert.equal(given(log, 'b.init')[0][0], options);
  // `start` set the clock to now.
  assert.ok(world.time >= before && world.time <= performance.now() / 1000);
});

test('an init that fails ends init: nothing after it is initialised and nothing is started', async () => {
  const world = new World();
  const log = [];
  class Broken extends System {
    async init() {
      throw new Error('no gpu');
    }
  }
  world.register('a', logging('a', log));
  world.register('broken', Broken);
  world.register('c', logging('c', log));
  await assert.rejects(world.init({}), /no gpu/);
  assert.deepEqual(names(log), ['a.init']);
});

test('a tick runs the phases in order, and each phase over the systems in the order registered', () => {
  const world = new World();
  const log = [];
  world.register('a', logging('a', log));
  world.register('b', logging('b', log));
  world.resync(1000);
  world.tick(1050);

  // 50 ms hold two fixed steps of 20 ms.
  const order = [
    'preTick', 'preFixedUpdate', 'fixedUpdate', 'postFixedUpdate', 'fixedUpdate', 'postFixedUpdate',
    'preUpdate', 'update', 'postUpdate', 'lateUpdate', 'postLateUpdate', 'commit', 'postTick',
  ];
  assert.deepEqual(names(log), order.flatMap((phase) => [`a.${phase}`, `b.${phase}`]));

  for (const name of ['a', 'b']) {
    assert.deepEqual(given(log, `${name}.preTick`), [[]]);
    assert.deepEqual(given(log, `${name}.preFixedUpdate`), [[true]]);
    assert.deepEqual(given(log, `${name}.fixedUpdate`), [[1 / 50], [1 / 50]]);
    assert.deepEqual(given(log, `${name}.postFixedUpdate`), [[1 / 50], [1 / 50]]);
    near(given(log, `${name}.preUpdate`)[0][0], 0.5);
    for (const phase of ['update', 'postUpdate', 'lateUpdate', 'postLateUpdate']) {
      const calls = given(log, `${name}.${phase}`);
      assert.equal(calls.length, 1);
      near(calls[0][0], 0.05);
      assert.equal(calls[0][0], world.delta);
    }
    assert.deepEqual(given(log, `${name}.commit`), [[]]);
    assert.deepEqual(given(log, `${name}.postTick`), [[]]);
  }
});

test('the clock moves after preTick and before every other phase', () => {
  const world = new World();
  /** For each phase, the clock as each call of it found it. */
  const seen = {};
  class Watch extends System {}
  for (const phase of PHASES) {
    Watch.prototype[phase] = function () {
      const { time, delta, frame } = this.world;
      (seen[phase] ??= []).push({ time, delta, frame });
    };
  }
  world.register('watch', Watch);
  world.resync(2000);
  // 30 ms hold one fixed step, and the 5 ms after them none.
  world.tick(2030);
  world.tick(2035);

  assert.deepEqual(seen.preTick[0], { time: 2, delta: 0, frame: 0 });
  assert.deepEqual(seen.preTick[1], seen.update[0]);
  for (const phase of PHASES.slice(1)) {
    const fixed = phase === 'fixedUpdate' || phase === 'postFixedUpdate';
    assert.equal(seen[phase].length, fixed ? 1 : 2, phase);
    assert.equal(seen[phase][0].time, 2.03, phase);
    near(seen[phase][0].delta, 0.03);
    assert.equal(seen[phase][0].frame, 1, phase);
    if (fixed) continue;
    assert.equal(seen[phase][1].time, 2.035, phase);
    near(seen[phase][1].delta, 0.005);
    assert.equal(seen[phase][1].frame, 2, phase);
  }
});

test('the first tick after a resync is as long as the time since it', () => {
  const world = new World();
  world.resync(60_000);
  assert.equal(world.time, 60);
  world.tick(60_016);
  near(world.delta, 0.016);
  assert.equal(world.time, 60.016);
  assert.equal(world.frame, 1);
});

test('a resync with no time takes the clock to now', () => {
  const world = new World();
  const before = performance.now();
  world.resync();
  const after = performance.now();
  assert.ok(world.time >= before / 1000 && world.time <= after / 1000);
  world.tick(performance.now());
  assert.ok(world.delta < 0.05, `the first tick took ${world.delta} s`);
});

test('a tick after a long pause is as long as maxDelta, and the clock is not held back', () => {
  const world = new World();
  assert.equal(world.maxDelta, 0.1);
  const deltas = [];
  class A extends System {
    update(delta) {
      deltas.push(delta);
    }
  }
  world.register('a', A);
  world.resync(1000);
  world.tick(1016);
  world.tick(31_016);
  assert.equal(world.delta, 0.1);
  assert.equal(world.time, 31.016);
  world.tick(31_032);
  near(world.delta, 0.016);
  assert.equal(deltas.length, 3);
  assert.equal(deltas[1], 0.1);

  world.maxDelta = 0.25;
  world.tick(40_000);
  assert.equal(world.delta, 0.25);
});

test('a tick whose time is before the clock has a delta of 0', () => {
  const world = new World();
  const log = [];
  world.register('a', logging('a', log));
  world.resync(5000);
  world.tick(4000);
  assert.equal(world.delta, 0);
  assert.equal(world.time, 4);
  assert.deepEqual(given(log, 'a.update'), [[0]]);
  assert.deepEqual(given(log, 'a.fixedUpdate'), []);
  // The clock went back with it, so the next tick counts from there.
  world.tick(4016);
  near(world.delta, 0.016);
});

test('a tick runs the fixed steps that have come due and keeps the rest', () => {
  const world = new World();
  assert.equal(world.fixedDelta, 1 / 50);
  const log = [];
  world.register('a', logging('a', log));
  world.resync(0);

  /** One tick at `time` ms: how many fixed steps it ran, what `preFixedUpdate` was told, and `alpha`. */
  const tick = (time) => {
    log.length = 0;
    world.tick(time);
    const steps = given(log, 'a.fixedUpdate');
    assert.deepEqual(given(log, 'a.postFixedUpdate'), steps);
    for (const [delta] of steps) assert.equal(delta, 1 / 50);
    const [[will]] = given(log, 'a.preFixedUpdate');
    const [[alpha]] = given(log, 'a.preUpdate');
    return { steps: steps.length, will, alpha };
  };

  // 5 ms: no step yet, a quarter of the way to one.
  let ran = tick(5);
  assert.deepEqual([ran.steps, ran.will], [0, false]);
  near(ran.alpha, 0.25);
  // 25 ms more make 30: one step, and 10 ms kept.
  ran = tick(30);
  assert.deepEqual([ran.steps, ran.will], [1, true]);
  near(ran.alpha, 0.5);
  // 45 ms more make 55: two steps, and 15 ms kept.
  ran = tick(75);
  assert.deepEqual([ran.steps, ran.will], [2, true]);
  near(ran.alpha, 0.75);
  // 3 ms more make 18: no step.
  ran = tick(78);
  assert.deepEqual([ran.steps, ran.will], [0, false]);
  near(ran.alpha, 0.9);
  // A long pause counts as maxDelta, 100 ms, which make 118: five steps and no more.
  ran = tick(60_000);
  assert.deepEqual([ran.steps, ran.will], [5, true]);
  near(ran.alpha, 0.9);
  // A resync moves the clock and leaves what was kept: 4 ms more make 22.
  world.resync(90_000);
  ran = tick(90_004);
  assert.deepEqual([ran.steps, ran.will], [1, true]);
  near(ran.alpha, 0.1);
});

test('the fixed step is as long as fixedDelta says', () => {
  const world = new World();
  const log = [];
  world.register('a', logging('a', log));
  world.fixedDelta = 1 / 20;
  world.resync(0);
  world.tick(80);
  assert.deepEqual(given(log, 'a.fixedUpdate'), [[1 / 20]]);
  near(given(log, 'a.preUpdate')[0][0], 0.6);
});

test('what is hot is called before the systems, in its four phases', () => {
  const world = new World();
  const log = [];
  world.register('a', logging('a', log));
  const hot = {};
  // A hot item is given no phase but the four, also if it has a method of that name.
  for (const phase of PHASES) hot[phase] = (...args) => void log.push([`hot.${phase}`, ...args]);
  world.setHot(hot, true);
  world.resync(0);
  world.tick(30);

  assert.deepEqual(names(log), [
    'a.preTick',
    'a.preFixedUpdate',
    'hot.fixedUpdate', 'a.fixedUpdate', 'a.postFixedUpdate',
    'a.preUpdate',
    'hot.update', 'a.update', 'a.postUpdate',
    'hot.lateUpdate', 'a.lateUpdate',
    'hot.postLateUpdate', 'a.postLateUpdate',
    'a.commit',
    'a.postTick',
  ]);
  assert.deepEqual(given(log, 'hot.fixedUpdate'), [[1 / 50]]);
  for (const phase of ['update', 'lateUpdate', 'postLateUpdate']) {
    assert.deepEqual(given(log, `hot.${phase}`), [[world.delta]]);
  }
});

test('hot items are called in the order they became hot, and no longer once taken off', () => {
  const world = new World();
  const log = [];
  world.register('a', logging('a', log));
  // Each has only the phase it needs.
  const first = { update: () => log.push(['first.update']) };
  const second = { update: () => log.push(['second.update']), lateUpdate: () => log.push(['second.lateUpdate']) };
  const updates = () => names(log).filter((name) => /^(first|second)\.|^a\.(update|lateUpdate)$/.test(name));
  world.setHot(first, true);
  world.setHot(second, true);
  // An item that is hot already keeps its place.
  world.setHot(first, true);
  world.resync(0);

  world.tick(10);
  assert.deepEqual(updates(), ['first.update', 'second.update', 'a.update', 'second.lateUpdate', 'a.lateUpdate']);

  log.length = 0;
  world.setHot(first, false);
  world.tick(20);
  assert.deepEqual(updates(), ['second.update', 'a.update', 'second.lateUpdate', 'a.lateUpdate']);

  log.length = 0;
  world.setHot(first, true);
  world.tick(30);
  assert.deepEqual(updates(), ['second.update', 'first.update', 'a.update', 'second.lateUpdate', 'a.lateUpdate']);

  log.length = 0;
  world.setHot(first, false);
  world.setHot(second, false);
  world.setHot(second, false);
  world.tick(40);
  assert.deepEqual(updates(), ['a.update', 'a.lateUpdate']);
});

test('a hot item taken off during a phase is not called later in that phase', () => {
  const world = new World();
  const log = [];
  const second = { update: () => log.push('second.update') };
  const first = {
    update() {
      log.push('first.update');
      world.setHot(second, false);
    },
  };
  world.setHot(first, true);
  world.setHot(second, true);
  world.resync(0);
  world.tick(10);
  world.tick(20);
  assert.deepEqual(log, ['first.update', 'first.update']);
});

test('a throw ends the tick, and the next tick is a whole one', () => {
  const world = new World();
  const log = [];
  let broken = true;
  class Breaks extends System {
    update() {
      if (broken) throw new Error('broke');
    }
  }
  world.register('a', logging('a', log));
  world.register('breaks', Breaks);
  world.register('c', logging('c', log));
  world.resync(0);
  assert.throws(() => world.tick(10), /broke/);
  assert.deepEqual(names(log), [
    'a.preTick', 'c.preTick', 'a.preFixedUpdate', 'c.preFixedUpdate', 'a.preUpdate', 'c.preUpdate', 'a.update',
  ]);

  broken = false;
  log.length = 0;
  world.tick(15);
  assert.equal(names(log).at(-1), 'c.postTick');
  assert.equal(given(log, 'c.update').length, 1);
});

test('listeners hear an emit in the order they were added, with what was emitted', () => {
  const speaker = new Speaker(new World());
  const log = [];
  speaker.on('placed', (...words) => log.push(['first', ...words]));
  speaker.on('placed', (...words) => log.push(['second', ...words]));
  speaker.on('gone', (...words) => log.push(['other', ...words]));
  const bounds = new Int32Array(6);
  speaker.say('placed', 'host', bounds);
  assert.deepEqual(log, [['first', 'host', bounds], ['second', 'host', bounds]]);
  assert.equal(log[0][2], bounds);
  // The listeners were told before `say` returned, and a name nobody listens to is emitted to nobody.
  speaker.say('gone');
  speaker.say('unheard', 1);
  assert.deepEqual(log.slice(2), [['other']]);
});

test('a listener is taken off by what on returned, and only that one', () => {
  const speaker = new Speaker(new World());
  const log = [];
  const offFirst = speaker.on('said', () => log.push('first'));
  speaker.on('said', () => log.push('second'));
  speaker.say('said');
  offFirst();
  speaker.say('said');
  // Taking it off again does nothing.
  offFirst();
  speaker.say('said');
  assert.deepEqual(log, ['first', 'second', 'second', 'second']);
});

test('a function that listens twice is two listeners', () => {
  const speaker = new Speaker(new World());
  const log = [];
  const twice = () => log.push('twice');
  speaker.on('said', twice);
  speaker.on('said', () => log.push('between'));
  const offLater = speaker.on('said', twice);
  speaker.say('said');
  assert.deepEqual(log, ['twice', 'between', 'twice']);
  log.length = 0;
  offLater();
  speaker.say('said');
  assert.deepEqual(log, ['twice', 'between']);
});

test('a listener taken off during an emit is not called, and one added during it hears the next', () => {
  const speaker = new Speaker(new World());
  const log = [];
  let offThird;
  const offFirst = speaker.on('said', () => {
    log.push('first');
    offFirst();
    offThird();
    speaker.on('said', () => log.push('added'));
  });
  speaker.on('said', () => log.push('second'));
  offThird = speaker.on('said', () => log.push('third'));
  speaker.say('said');
  assert.deepEqual(log, ['first', 'second']);
  log.length = 0;
  speaker.say('said');
  assert.deepEqual(log, ['second', 'added']);
});

test('a listener that throws is not caught, and the ones after it are not told', () => {
  const speaker = new Speaker(new World());
  const log = [];
  speaker.on('said', () => log.push('first'));
  speaker.on('said', () => {
    throw new Error('deaf');
  });
  speaker.on('said', () => log.push('third'));
  assert.throws(() => speaker.say('said'), /deaf/);
  assert.deepEqual(log, ['first']);
});

test('systems listen to each other through the world', async () => {
  const world = new World();
  const heard = [];
  class Blocks extends Speaker {}
  class Content extends System {
    start() {
      this.world.blocks.on('placed', (host) => heard.push(host));
    }
  }
  world.register('blocks', Blocks);
  world.register('content', Content);
  await world.init({});
  world.blocks.say('placed', 'abc');
  assert.deepEqual(heard, ['abc']);
});

test('destroy ends the systems in the reverse of the order registered', () => {
  const world = new World();
  const log = [];
  world.register('a', logging('a', log));
  world.register('b', logging('b', log));
  world.register('c', logging('c', log));
  world.destroy();
  assert.deepEqual(log, [['c.destroy'], ['b.destroy'], ['a.destroy']]);
});

test('a system that overrides nothing can be initialised, ticked and destroyed', async () => {
  const world = new World();
  world.register('plain', System);
  await world.init({});
  world.tick(performance.now() + 30);
  world.destroy();
  assert.equal(world.frame, 1);
});
