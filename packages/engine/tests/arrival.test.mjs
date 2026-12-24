import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { ClientArrival } = await import('../systems/ClientArrival.ts');

function page(connections, options = {}) {
  const nodes = connections.map((ready, i) => ({ id: `node${i}`, ready }));
  const network = new EventEmitter();
  network.nodes = () => nodes;
  const world = { network, time: 0, interiors: { loadingInside: false } };
  const arrival = new ClientArrival(world);
  const heard = [];
  arrival.on('progress', percent => heard.push(percent));
  arrival.on('ready', () => heard.push('ready'));
  arrival.on('block', () => heard.push('block'));
  arrival.init(options);
  const tick = time => {
    world.time = time;
    arrival.postTick();
  };
  return { nodes, network, arrival, world, interiors: world.interiors, heard, tick };
}

test('a link into a block waits through the first interior frame, once', () => {
  const { network, interiors, heard, tick } = page([true], { start: { x: 3, z: 4, yaw: 0 } });
  interiors.loadingInside = true;
  network.emit('skylineProgress', 'node0', 100);
  tick(0);
  tick(4);
  assert.deepEqual(heard, ['block', 99]);
  interiors.loadingInside = false;
  tick(5);
  interiors.loadingInside = true;
  tick(6);
  assert.deepEqual(heard, ['block', 99, 100, 'ready']);
});

test('the block wait is bounded and starts only after the neighbourhood arrives', () => {
  const { network, interiors, heard, tick } = page([true], { start: { x: 3, z: 4, yaw: 0 } });
  interiors.loadingInside = true;
  tick(0);
  network.emit('skylineProgress', 'node0', 100);
  tick(20);
  tick(29);
  assert.deepEqual(heard, ['block', 99]);
  tick(30);
  assert.deepEqual(heard, ['block', 99, 100, 'ready']);
});

test('arrival waits for every connected node and a committed frame, and never reopens', () => {
  const { network, heard, tick } = page([true, true]);
  tick(0);
  network.emit('skylineProgress', 'node0', 100);
  network.emit('skylineProgress', 'node1', 40);
  tick(1);
  network.emit('skylineProgress', 'node1', 20);
  tick(50);
  assert.deepEqual(heard, [70]);
  network.emit('skylineProgress', 'node1', 100);
  assert.deepEqual(heard, [70]);
  tick(51);
  network.emit('nodeLost', 'closed', 'node1');
  tick(52);
  assert.deepEqual(heard, [70, 100, 'ready']);
});

test('reconnect discards progress while loading and one offline node has a grace period', () => {
  const { nodes, network, heard, tick } = page([true, false]);
  network.emit('skylineProgress', 'node0', 100);
  tick(0);
  network.emit('nodeLost', 'closed', 'node0');
  nodes[0].ready = false;
  tick(12);
  nodes[0].ready = true;
  tick(13);
  assert.deepEqual(heard, [50]);
  network.emit('skylineProgress', 'node0', 100);
  tick(14);
  assert.deepEqual(heard, [50, 100, 'ready']);
});

test('a network that has failed for good holds nobody outside', () => {
  const { network, heard, tick } = page([false]);
  tick(0);
  assert.deepEqual(heard, []);
  network.emit('failed', 'no storage');
  tick(1);
  assert.deepEqual(heard, [100, 'ready']);
});

test('safe mode can paint without subscribing while ordinary startup needs an actual answer', () => {
  const { tick, heard, network } = page([true]);
  tick(0);
  tick(60);
  assert.deepEqual(heard, []);
  network.emit('skylineProgress', 'node0', 100);
  tick(61);
  assert.deepEqual(heard, [100, 'ready']);
  const safe = new ClientArrival({ network: null });
  safe.init({ safemode: true });
  assert.equal(safe.ready, false);
  safe.postTick();
  assert.equal(safe.ready, true);
});

test('the street is shown when the sky has been baked, however early the neighbourhood is there', () => {
  const { world, network, heard, tick } = page([true]);
  world.stage = { painted: false };
  network.emit('skylineProgress', 'node0', 100);
  tick(0);
  tick(5);
  assert.deepEqual(heard, [99]);
  world.stage.painted = true;
  tick(6);
  assert.deepEqual(heard, [99, 100, 'ready']);
});
