// Throws from everywhere in the names of two blocks, and prints whose each throw was found to be (../whose.test.mjs).

import { EventEmitter } from 'node:events';
import { createServer, connect } from 'node:net';

import { allBound, bound, inName, whoseThrow } from '../../src/whose.ts';

const name = (block) => (error) => console.log(`${block} ${error.message}`);
const [one, two, nobody] = ['one', 'two', 'nobody'].map(name);
const hear = (error) => (whoseThrow() ?? nobody)(error);
process.on('uncaughtException', hear);
process.on('unhandledRejection', hear);
const fail = (from) => {
  throw new Error(from);
};
const pause = () => new Promise((done) => setTimeout(done, 20));

for (const [block, broke] of [['one', one], ['two', two]]) {
  inName(broke, () => {
    setTimeout(fail, 1, 'timer');
    setImmediate(fail, 'immediate');
    void Promise.reject(new Error('promise'));
    void (async () => (await pause(), fail('later')))();
  });
  await pause();
  // After this one Node leaves the name lying about.
  inName(broke, () => process.nextTick(fail, 'tick'));
  await pause();
  setTimeout(fail, 1, `after ${block}`);
  await pause();
}

// A server takes its sockets in nobody's name, and a library calls from wherever it is.
const library = new EventEmitter();
let said;
inName(two, () => {
  library.on('plain', bound(fail));
  const events = allBound({ word: 'as it is', message: (text) => fail(text), gives: () => 7 });
  said = [events.word, events.gives()];
  library.on('events', (text) => events.message(text));
});
const server = createServer((socket) => socket.on('data', () => (socket.end(), library.emit('plain', 'bound'), library.emit('events', 'all bound'), fail('unbound'))));
await new Promise((done) => server.listen(0, '127.0.0.1', done));
connect(server.address().port, '127.0.0.1').on('error', () => {}).write('hello');
await pause();
server.close();
console.log(said.join(' '));

// In nobody's name a callback is what it was.
const callbacks = { fail };
console.log(bound(fail) === fail && allBound(callbacks) === callbacks);
