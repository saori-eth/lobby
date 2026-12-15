// The part of the 'mv' module through which a program speaks with the other end of its block, knows
// who is inside its box, and offers the visitor something to do. ./mv.js merges it into `mv`.
//
// A block's program runs as several copies of one text: one at the block's HOST, and one at every
// VISITOR, on the visitor's own machine. They share nothing but what goes through here. This file is
// the same at both ends: the worker of a visitor's sandbox evaluates it (./boot.js), and so does the
// process the host's half runs in. Which end a copy is comes with its start (`role`).
//
// WHAT A PROGRAM IS GIVEN (import { world, app, action } from 'mv')
//
//   world.isHost     true in the host's copy, false in a visitor's. It never changes.
//   world.me         the number this visitor goes by. 0 in the host's copy, and in a visitor's until
//                    its host has welcomed it and again when the host is gone.
//   world.players()  everyone inside the box that this copy knows of, as a new list of
//                      { id, position: [x, y, z], head: { position, rotation: [x, y, z, w] },
//                        hands: [left, right], each { position, rotation } or null }
//                    in the block's frame. In a visitor's copy the local visitor is the first, with
//                    `world.me` as id, and the others are the very objects of `frame.others`. The
//                    objects are written over at every frame: copy what you keep. A visitor's copy
//                    knows of nobody while its own visitor is outside the box.
//
//   app.state        The block's shared state: plain JSON data (null, true and false, finite numbers,
//                    strings, arrays, plain objects), at most 12 KiB as JSON, under top-level keys of
//                    at most 64 characters.
//                    In the host's copy it is a plain object. Write to it, or assign a new object to
//                    `app.state`. After `init`, after each `frame` and after each batch of events
//                    the runtime compares every top-level key, as JSON text, with what it last sent,
//                    and sends the keys that changed and the keys that are gone. It sends at most 8
//                    such patches a second and 6 KiB a second; what changes faster is sent as it
//                    stands when its turn comes, so a visitor may never see a value in between. A
//                    state that is too large, has a key that is too long, or cannot be written as
//                    JSON is not sent at all: the visitors keep what they have and the log says why.
//                    In a visitor's copy it is a frozen copy of what the host last sent, `{}` until
//                    the host has welcomed this copy. Writing to it throws. Every change gives
//                    `app.state` a NEW frozen object, so read it again when the `state` event comes.
//                    A change that would make it larger than a state may be is dropped whole, and the
//                    copy keeps what it has: no honest host sends one.
//                    The state belongs to one run of the host's program: a host that starts again
//                    starts from `{}`, and welcomes every visitor with that.
//
//   app.send(name, data)
//                    In a visitor's copy: to the host's copy. In the host's copy: to the copy of
//                    every visitor it has welcomed. `data` is anything JSON can write, at most 4096
//                    bytes as JSON, or nothing. Gives true if the message was sent or is held to be
//                    sent, false if it was not: more than 20 sends or 8 KiB in about a second. A
//                    name that is none, a name of a lifecycle event, data that JSON cannot write and
//                    data that is too large throw.
//                    A visitor's copy that its host has not welcomed yet holds up to 32 messages and
//                    16 KiB, and sends them in order once it is welcomed; one more gives false. What
//                    is held when the host goes away, or turns out to be another run, is dropped.
//                    Nothing says whether a message arrived. Whoever needs an answer asks again.
//   app.sendTo(id, name, data)
//                    The host's copy only: to the copy of the one visitor who goes by `id`. In a
//                    visitor's copy it throws.
//   app.on(name, fn), app.off(name, fn)
//                    Calls `fn(data, from)` for every event of that name. `from` is the number of
//                    the visitor whose copy sent it, in the host's copy, and 0 in a visitor's (it
//                    came from the host). `from` is the one thing about a message that is true
//                    whatever its sender wrote: `data` is whatever the other copy, or someone who
//                    changed it, chose to send.
//                    Three names are raised by the runtime itself and can never be sent:
//                      'enter'  fn(id): someone is inside the box who was not at the frame before
//                      'leave'  fn(id): someone who was is not any more
//                      'state'  fn(keys): in a visitor's copy, the top-level keys of app.state that
//                               changed; also once for every welcome, with whatever differs (perhaps
//                               nothing). State only ever arrives this way: `init` never waits for it.
//                    'enter' and 'leave' are about the others. The local visitor's own coming and
//                    going are the program's exported `enter` and `leave`. When the local visitor
//                    steps out, everyone else leaves as far as this copy can tell.
//                    A name is a letter and then up to 31 letters, digits and _ . : -
//
//   action({ label, at, distance, onTrigger })
//                    Offers the visitor something to do at a place: while they are inside the box
//                    and within `distance` metres of `at` (0.5 to 8, 2 if none is given), the page
//                    may show `label` as a prompt, and calls `onTrigger()` in this copy when the
//                    visitor uses it. It runs at that visitor alone: the host and the others learn
//                    of it only if the program sends. `at` is an Object3D, whose place in the world
//                    is read again at every sync and sent again once it has moved more than a
//                    centimetre, or [x, y, z] in the block's frame. A label is up to 40 characters of
//                    one line. At most 32 actions are shown at a time; one declared beyond that
//                    waits until another is removed. Gives { set({ label, at, distance }), remove() }.
//                    The runtime calls `onTrigger` only when the page says that the visitor used the
//                    action: nothing a program does makes the page believe so. In the host's copy
//                    `action` does nothing.
//
// WHAT THIS FILE HOLDS, AND WHAT IT DOES NOT
//
// Nothing here is a check anyone relies on: a program shares this realm and can replace whatever it
// reaches. The gate (../checks.ts) checks every message again and ends a sandbox that leaves the wire.
// What this file takes care of is that an honest program never does: names, sizes, rates and numbers
// are brought to what ../wire.ts says before anything is sent, and a mistake is a thrown error or a
// line in the log and never a message of the wrong shape. The built-ins it needs most are put aside
// when the script is evaluated, before any program runs.
//
// THE TWO SIDES
//
//   __mv_app({ role, wire, size, limits, send, log, fail, now, later }) -> { mv, runtime }
//
// `wire` is APP_TABLES of ../wire.ts. `send(message)` posts one message of the wire's `Up`, `log(level,
// text)` writes the log, `fail(error)` reports what a handler threw, `now()` is a clock in
// milliseconds and `later(fn, ms)` a timer. `mv` is what ./mv.js merges: { world: { isHost, me,
// players }, app, action }. `runtime` is for whoever runs the program:
//
//   runtime.down(d)      a message of the wire's `Down`: welcome, patch, event, offline, act
//   runtime.people(f, from, count, local)
//                        reads `count` records of the wire's PLAYER from the floats `f`, starting at
//                        `from`; raises 'leave' and 'enter' for the difference to the last call;
//                        gives the list that is `frame.others`, always the same array. `local` is
//                        the frame's `me` in a visitor's copy, null in the host's.
//   runtime.gone()       the local visitor stepped out: nobody is known any more
//   runtime.settle()     after init, after each frame, after each batch of events: the host's copy
//                        sends what changed of the state, if the pace allows
//   runtime.items()      the `act` items and drops to put into the next make
(() => {
  'use strict';
  // Put aside before any program runs.
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const freeze = Object.freeze;
  const keysOf = Object.keys;
  const define = Object.defineProperty;
  const isArray = Array.isArray;
  const isInteger = Number.isInteger;
  const isFinite = Number.isFinite;

  /** The start of anything as text. A stranger's value may throw when it is read. */
  const text = (value) => { try { return `${value}`.slice(0, 200); } catch (_) { return 'a value that cannot be read'; } };

  /** The bytes of a text as UTF-8. Half of a surrogate pair counts as the three bytes of the mark that would stand for it. */
  function bytesOf(string) {
    let bytes = 0;
    for (let at = 0; at < string.length; at++) {
      const unit = string.charCodeAt(at);
      if (unit < 0x80) bytes += 1;
      else if (unit < 0x800) bytes += 2;
      else if (unit >= 0xd800 && unit < 0xdc00 && at + 1 < string.length && string.charCodeAt(at + 1) >= 0xdc00 && string.charCodeAt(at + 1) <= 0xdfff) { bytes += 4; at++; }
      else bytes += 3;
    }
    return bytes;
  }

  /** Whether a text holds no half of a surrogate pair. */
  function whole(string) {
    for (let at = 0; at < string.length; at++) {
      const unit = string.charCodeAt(at);
      if (unit < 0xd800 || unit > 0xdfff) continue;
      if (unit >= 0xdc00 || at + 1 >= string.length) return false;
      const next = string.charCodeAt(at + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      at++;
    }
    return true;
  }

  const plain = (value) => value !== null && typeof value === 'object' && !isArray(value);

  /** Freezes what JSON.parse made, all the way down. */
  function deepFreeze(value) {
    if (value === null || typeof value !== 'object') return value;
    if (isArray(value)) for (let at = 0; at < value.length; at++) deepFreeze(value[at]);
    else for (const key of keysOf(value)) deepFreeze(value[key]);
    return freeze(value);
  }

  /** Sets a key as a property of the object itself, whatever the key is called. */
  const put = (object, key, value) => define(object, key, { value, enumerable: true, writable: true, configurable: true });

  globalThis.__mv_app = function (deps) {
    const W = deps.wire;
    const isHost = deps.role === 'host';
    const NAME = new RegExp(W.EVENT_NAME);
    const STEERS = new RegExp(W.LABEL_STEERS, 'gu');
    const isName = (name) => typeof name === 'string' && name.length <= 32 && NAME.test(name);
    const isLifecycle = (name) => W.LIFECYCLE_NAMES.indexOf(name) >= 0;
    const NAME_RULE = 'a letter, then up to 31 letters, digits and _ . : -';

    /** Lines of the log that are said once however often their cause comes. */
    const said = new Set();
    const once = (line) => { if (said.has(line) || said.size > 200) return; said.add(line); deps.log(1, line); };

    // ----------------------------------------------------------------------------------------
    // Events
    // ----------------------------------------------------------------------------------------

    /** The functions that listen, by name, in the order they were added. */
    const handlers = new Map();

    function on(name, fn) {
      if (!isName(name)) throw new TypeError(`app.on: '${text(name)}' is no name of an event (${NAME_RULE})`);
      if (typeof fn !== 'function') throw new TypeError('app.on takes a name and a function');
      let list = handlers.get(name);
      if (!list) handlers.set(name, (list = []));
      if (list.indexOf(fn) < 0) list.push(fn);
    }

    function off(name, fn) {
      const list = handlers.get(name);
      const at = list ? list.indexOf(fn) : -1;
      if (at >= 0) list.splice(at, 1);
    }

    /** Calls one function of the program's. What it throws, now or as a promise, is reported and stops nothing. */
    function call(fn, a, b) {
      try {
        const result = fn(a, b);
        if (result && typeof result.then === 'function') result.then(undefined, deps.fail);
      } catch (error) { deps.fail(error); }
    }

    /** Raises an event. A handler may add and remove handlers, its own among them: one removed is not called any more, one added is called from the next event on. */
    function emit(name, a, b) {
      const list = handlers.get(name);
      if (!list || list.length === 0) return;
      for (const fn of list.slice()) if (list.indexOf(fn) >= 0) call(fn, a, b);
    }

    // ----------------------------------------------------------------------------------------
    // Sending
    // ----------------------------------------------------------------------------------------

    /** A visitor's copy: its host has welcomed it. The host's copy is always joined. */
    let joined = isHost;
    let me = 0;
    let epoch = 0;
    /** When the last sends went up and the bytes of each, as a ring: the oldest is at `sentNext`. */
    const sentAt = [];
    const sentBytes = [];
    for (let n = 0; n < W.MAX_SENDS_A_SECOND; n++) { sentAt[n] = -Infinity; sentBytes[n] = 0; }
    let sentNext = 0;
    /** The sends that wait: those of a copy that is not welcomed, and after the welcome those that the rates have not let through yet. */
    let held = [];
    let heldBytes = 0;
    let draining = false;

    /** Whether one more send of this many bytes fits into the rates now. */
    function room(bytes, at) {
      if (at - sentAt[sentNext] < W.SEND_WINDOW_MS) return false;
      let sum = bytes;
      for (let n = 0; n < sentAt.length; n++) if (at - sentAt[n] < W.SEND_WINDOW_MS) sum += sentBytes[n];
      return sum <= W.MAX_SEND_BYTES_A_SECOND;
    }

    function post(message, bytes, at) {
      sentAt[sentNext] = at;
      sentBytes[sentNext] = bytes;
      sentNext = (sentNext + 1) % sentAt.length;
      // Which run of the host half this is for. What waited is for the run it is let out in: what waited for another was forgotten.
      message.epoch = isHost ? 0 : epoch;
      deps.send(message);
    }

    /** Sends what is held, in order, as far as the rates allow, and comes back for the rest. */
    function drain() {
      draining = false;
      if (!joined) return;
      const at = deps.now();
      while (held.length > 0 && room(held[0].bytes, at)) {
        const next = held.shift();
        heldBytes -= next.bytes;
        post(next.message, next.bytes, at);
      }
      if (held.length > 0) { draining = true; deps.later(drain, 100); }
    }

    function forgetHeld() {
      held = [];
      heldBytes = 0;
    }

    function out(to, name, data, what) {
      if (!isName(name)) throw new TypeError(`${what}: '${text(name)}' is no name of an event (${NAME_RULE})`);
      if (isLifecycle(name)) throw new TypeError(`${what}: '${name}' is raised by the runtime and cannot be sent`);
      // JSON.stringify throws for what JSON cannot write (a circle, a BigInt), and the caller hears it.
      const made = data === undefined ? '' : stringify(data);
      // A function or a symbol has no JSON at all: the event goes without data.
      const json = typeof made === 'string' ? made : '';
      const bytes = bytesOf(json);
      if (bytes > W.MAX_SEND_BYTES) throw new RangeError(`${what}: the data is ${bytes} bytes as JSON, and one message carries ${W.MAX_SEND_BYTES}`);
      const message = { t: 'send', name, json, to, epoch: 0 };
      if (!joined || held.length > 0) {
        // Not welcomed yet, or behind messages that still wait: it is held, so that the order stays.
        if (held.length >= W.MAX_HELD_SENDS || heldBytes + bytes > W.MAX_HELD_SEND_BYTES) {
          once(`limit: ${what} gave false: ${W.MAX_HELD_SENDS} messages or ${W.MAX_HELD_SEND_BYTES} bytes wait already${joined ? '' : ' for the host to welcome this copy'}`);
          return false;
        }
        held.push({ message, bytes });
        heldBytes += bytes;
        return true;
      }
      const at = deps.now();
      if (!room(bytes, at)) return false;
      post(message, bytes, at);
      return true;
    }

    const send = (name, data) => out(0, name, data, 'app.send');

    function sendTo(id, name, data) {
      if (!isHost) throw new Error('app.sendTo is the host\'s: a visitor\'s copy speaks to its host, with app.send');
      if (!isInteger(id) || id < 1 || id > W.MAX_NUMBER) throw new RangeError(`app.sendTo: '${text(id)}' is no number a visitor goes by`);
      return out(id, name, data, 'app.sendTo');
    }

    // ----------------------------------------------------------------------------------------
    // The shared state
    // ----------------------------------------------------------------------------------------

    /** The host's copy: the program's own object. */
    let state = {};
    /** The host's copy: the JSON text of every key as it was last sent. A visitor's: of every key of `view`. */
    let texts = new Map();
    /** A visitor's copy: the frozen object `app.state` gives. */
    let view = freeze({});
    /** The host's copy: no patch goes before this moment, and whether a timer waits for it. */
    let shareAt = -Infinity;
    let shareWaits = false;
    /** Why the state is not sent, while it is not. */
    let trouble = '';

    /** The JSON text of every top-level key of the host's state, or the sentence that says why the state cannot be sent. */
    function written() {
      const found = new Map();
      let total = 2;
      for (const key of keysOf(state)) {
        const value = stringify(state[key]);
        // What JSON leaves out of an object is no part of the state.
        if (typeof value !== 'string') continue;
        if (key.length > W.MAX_KEY_CHARS || !whole(key)) return `app.state has a key that is longer than ${W.MAX_KEY_CHARS} characters or is no whole text`;
        total += bytesOf(stringify(key)) + 1 + bytesOf(value) + (found.size > 0 ? 1 : 0);
        found.set(key, value);
      }
      if (total > W.MAX_STATE_BYTES) return `app.state is ${total} bytes as JSON, over the ${W.MAX_STATE_BYTES} it may have`;
      return found;
    }

    function shareLater(ms) {
      if (shareWaits) return;
      shareWaits = true;
      deps.later(() => { shareWaits = false; settle(); }, Math.max(1, Math.ceil(ms)));
    }

    /** The host's copy: sends the keys that changed and the keys that are gone, if the pace allows it now. */
    function settle() {
      if (!isHost) return;
      const at = deps.now();
      // Not yet: whatever the state is when its turn comes is what goes, so the latest wins.
      if (at < shareAt) return shareLater(shareAt - at);
      let found;
      try { found = written(); } catch (error) { found = `app.state cannot be written as JSON: ${text(error)}`; }
      if (typeof found === 'string') {
        if (found !== trouble) { trouble = found; deps.log(1, `${found}. Nothing of it is sent, and the visitors keep the last state.`); }
        return;
      }
      trouble = '';
      const parts = [];
      const changed = [];
      const del = [];
      let more = false;
      for (const [key, value] of found) {
        if (texts.get(key) === value) continue;
        parts.push(`${stringify(key)}:${value}`);
        changed.push(key);
      }
      for (const key of texts.keys()) {
        if (found.has(key)) continue;
        if (del.length < W.MAX_SHARE_NAMES) del.push(key); else more = true;
      }
      if (parts.length === 0 && del.length === 0) return;
      const set = `{${parts.join(',')}}`;
      let bytes = bytesOf(set);
      for (const key of del) bytes += bytesOf(key);
      deps.send({ t: 'share', set, del });
      for (const key of changed) texts.set(key, found.get(key));
      for (const key of del) texts.delete(key);
      shareAt = at + Math.max(W.SHARE_GAP_MS, (bytes / W.SHARE_BYTES_A_SECOND) * 1000);
      if (more) shareLater(shareAt - at);
    }

    /** A visitor's copy: takes a whole state. Gives the keys that differ from the one before. */
    function replace(json) {
      const parsed = json === null ? {} : parse(json);
      if (!plain(parsed)) throw new TypeError('the state is no object');
      const next = {};
      const found = new Map();
      const changed = [];
      for (const key of keysOf(parsed)) {
        const value = deepFreeze(parsed[key]);
        const written = stringify(value);
        put(next, key, value);
        found.set(key, written);
        if (texts.get(key) !== written) changed.push(key);
      }
      for (const key of texts.keys()) if (!found.has(key)) changed.push(key);
      view = freeze(next);
      texts = found;
      return changed;
    }

    /**
     * A visitor's copy: lays a patch over the state. Gives the keys that changed, or null if the patch
     * would take the state over MAX_STATE_BYTES: the copy then keeps the state it has, whole, and nothing
     * of the patch. That is the rule the host's side folds by too (../../systems/programs/host.ts), so an
     * honest host never sends such a patch, and one that does could otherwise fill this copy's memory key
     * by key. Half a patch would be a state that the host never had. The patches after it are laid over the
     * state that was kept, and the next welcome replaces that state whole.
     */
    function patch(json) {
      const parsed = parse(json);
      if (!plain(parsed)) throw new TypeError('the patch is no object');
      const set = parsed.set === undefined ? {} : parsed.set;
      const del = parsed.del === undefined ? [] : parsed.del;
      if (!plain(set) || !isArray(del)) throw new TypeError('the patch has no set of keys and list of keys');
      const next = {};
      const found = new Map(texts);
      const changed = [];
      for (const key of keysOf(view)) put(next, key, view[key]);
      for (const key of keysOf(set)) {
        const value = deepFreeze(set[key]);
        const written = stringify(value);
        put(next, key, value);
        if (found.get(key) !== written) changed.push(key);
        found.set(key, written);
      }
      for (let at = 0; at < del.length; at++) {
        const key = del[at];
        if (typeof key !== 'string' || !found.has(key)) continue;
        delete next[key];
        found.delete(key);
        changed.push(key);
      }
      let total = 2 + Math.max(0, found.size - 1);
      for (const [key, value] of found) total += bytesOf(stringify(key)) + 1 + bytesOf(value);
      if (total > W.MAX_STATE_BYTES) return null;
      view = freeze(next);
      texts = found;
      return changed;
    }

    // ----------------------------------------------------------------------------------------
    // What comes down
    // ----------------------------------------------------------------------------------------

    function down(d) {
      if (d === null || typeof d !== 'object') return;
      if (d.t === 'act') return triggered(d.id);
      if (d.t === 'event') {
        if (!joined || !isName(d.name) || isLifecycle(d.name) || typeof d.json !== 'string') return;
        const from = isHost ? d.from : 0;
        if (isHost && !(isInteger(from) && from >= 1 && from <= W.MAX_NUMBER)) return;
        let data;
        if (d.json !== '') {
          // The other copy's data is text until here, and may be no JSON at all.
          try { data = parse(d.json); } catch (_) { return once(`an event '${d.name}' came with data that is no JSON and was dropped`); }
        }
        return emit(d.name, data, from);
      }
      // The rest is a visitor's.
      if (isHost) return;
      if (d.t === 'offline') {
        joined = false;
        me = 0;
        forgetHeld();
        return;
      }
      if (d.t === 'welcome') {
        let changed;
        try { changed = replace(typeof d.state === 'string' ? d.state : null); }
        catch (error) { once(`the state the host sent could not be read and is taken as empty: ${text(error)}`); changed = replace(null); }
        // Another run of the host's program: what waited was meant for the one before.
        if (joined && d.epoch !== epoch) forgetHeld();
        joined = true;
        epoch = d.epoch;
        me = isInteger(d.me) && d.me >= 1 && d.me <= W.MAX_NUMBER ? d.me : 0;
        emit('state', changed, 0);
        return drain();
      }
      if (d.t === 'patch') {
        if (!joined || typeof d.state !== 'string') return;
        let changed;
        try { changed = patch(d.state); } catch (error) { return once(`a change of the state could not be read and was dropped: ${text(error)}`); }
        if (changed === null) return once(`limit: a change of the state was dropped: with it app.state would be over the ${W.MAX_STATE_BYTES} bytes as JSON it may have. This copy keeps the state it has.`);
        if (changed.length > 0) emit('state', changed, 0);
      }
    }

    // ----------------------------------------------------------------------------------------
    // The people inside
    // ----------------------------------------------------------------------------------------

    /** Everyone a tick told of, by their number, and the same people as the list that is `frame.others`. */
    const known = new Map();
    const others = [];
    /** A visitor's copy: the local visitor as one of the players, while inside. */
    let self = null;

    function hand(hands, which, f, at) {
      const H = W.HAND;
      if (!(f[at + H.TRACKED] > 0.5)) { hands[which] = null; return; }
      const held = hands[which] || (hands[which] = { position: [0, 0, 0], rotation: [0, 0, 0, 1] });
      for (let k = 0; k < 3; k++) held.position[k] = f[at + H.POSITION + k];
      for (let k = 0; k < 4; k++) held.rotation[k] = f[at + H.ROTATION + k];
    }

    function people(f, from, count, local) {
      const P = W.PLAYER;
      const fits = Math.floor((f.length - from) / P.LENGTH);
      const most = Math.min(W.MAX_PLAYERS, fits, count > 0 ? Math.floor(count) : 0);
      const seen = new Set();
      const entered = [];
      others.length = 0;
      for (let n = 0; n < most; n++) {
        const at = from + n * P.LENGTH;
        const id = f[at + P.ID];
        if (!isInteger(id) || id < 1 || id > W.MAX_NUMBER || seen.has(id)) continue;
        seen.add(id);
        let one = known.get(id);
        if (!one) {
          one = { id, position: [0, 0, 0], head: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, hands: [null, null] };
          known.set(id, one);
          entered.push(id);
        }
        for (let k = 0; k < 3; k++) { one.position[k] = f[at + P.POSITION + k]; one.head.position[k] = f[at + P.HEAD + k]; }
        for (let k = 0; k < 4; k++) one.head.rotation[k] = f[at + P.HEAD_ROTATION + k];
        hand(one.hands, 0, f, at + P.LEFT);
        hand(one.hands, 1, f, at + P.RIGHT);
        others.push(one);
      }
      const left = [];
      for (const id of known.keys()) if (!seen.has(id)) left.push(id);
      for (const id of left) known.delete(id);
      if (local && !isHost) {
        if (!self || self.position !== local.position) self = { id: me, position: local.position, head: local.head, hands: local.hands };
      }
      // The list is as this tick says before any handler runs.
      for (const id of left) emit('leave', id, 0);
      for (const id of entered) emit('enter', id, 0);
      return others;
    }

    function gone() {
      const left = [...known.keys()];
      known.clear();
      others.length = 0;
      self = null;
      for (const id of left) emit('leave', id, 0);
    }

    function players() {
      const list = [];
      if (self) { self.id = me; list.push(self); }
      for (let n = 0; n < others.length; n++) list.push(others[n]);
      return list;
    }

    // ----------------------------------------------------------------------------------------
    // Actions
    // ----------------------------------------------------------------------------------------

    /** Every action that was not removed, in the order declared, and those that are shown by their id. */
    const declared = new Set();
    const shown = new Map();
    /** Drops that wait for the next make. */
    let drops = [];
    let lastId = 0;
    const size = deps.size;
    const most = deps.limits && deps.limits.actions > 0 ? deps.limits.actions : 0;

    function cleanLabel(value) {
      const given = typeof value === 'string' ? value : text(value);
      let label = '';
      let points = 0;
      for (const point of given.slice(0, W.MAX_TEXT_CHARS).replace(STEERS, '')) { if (++points > W.MAX_ACT_LABEL_CHARS) break; label += point; }
      if (label !== given) once(`an action's label was cut to ${W.MAX_ACT_LABEL_CHARS} characters, or characters that steer text were taken out of it: '${label}'`);
      return label;
    }

    /** Where an action is now, inside the box. */
    function placeOf(at) {
      let x = NaN, y = NaN, z = NaN;
      try {
        if (at.isObject3D) { at.updateWorldMatrix(true, false); const e = at.matrixWorld.elements; x = +e[12]; y = +e[13]; z = +e[14]; }
        else { x = +at[0]; y = +at[1]; z = +at[2]; }
      } catch (_) { /* a place that cannot be read is the middle of the floor */ }
      const into = (value, low, high) => (isFinite(value) ? Math.min(high, Math.max(low, value)) : 0);
      return [into(x, -size[0] / 2, size[0] / 2), into(y, 0, size[1]), into(z, -size[2] / 2, size[2] / 2)];
    }

    /** Takes the fields of `given` that are there. */
    function take(record, given) {
      if (given.at !== undefined) {
        const at = given.at;
        if (at === null || typeof at !== 'object' || !(at.isObject3D || at.length >= 3)) throw new TypeError('an action\'s at is an Object3D or [x, y, z]');
        record.at = at;
      }
      if (given.label !== undefined) record.label = cleanLabel(given.label);
      if (given.distance !== undefined) {
        const [low, high, standard] = W.ACT_DISTANCE;
        record.distance = typeof given.distance === 'number' && isFinite(given.distance) ? Math.min(high, Math.max(low, given.distance)) : standard;
      }
      record.changed = true;
    }

    function action(options) {
      if (options === null || typeof options !== 'object') throw new TypeError('action takes { label, at, distance, onTrigger }');
      if (typeof options.onTrigger !== 'function') throw new TypeError('action: onTrigger is a function');
      if (options.at === undefined) throw new TypeError('action: at is an Object3D or [x, y, z]');
      // Nobody stands in front of the host's copy.
      if (isHost) return { set() {}, remove() {} };
      const record = { id: 0, label: '', at: null, distance: W.ACT_DISTANCE[2], onTrigger: options.onTrigger, changed: true, sent: [NaN, NaN, NaN] };
      take(record, options);
      declared.add(record);
      return {
        set(next) {
          if (!declared.has(record) || next === null || typeof next !== 'object') return;
          take(record, next);
        },
        remove() {
          if (!declared.delete(record)) return;
          if (record.id === 0) return;
          shown.delete(record.id);
          drops.push(record.id);
          record.id = 0;
        },
      };
    }

    /** The `act` items and drops for the next make: what was removed, what is new or changed, and what moved. */
    function items() {
      const list = [];
      if (drops.length > 0) { list.push({ k: 'drop', what: 'act', ids: drops }); drops = []; }
      for (const record of declared) {
        if (record.id === 0) {
          if (shown.size >= most) { once(`limit: more than ${most} actions at a time: one more is not shown until another is removed`); continue; }
          // An id is not given out again while a trigger for its last holder may still be on its way: the whole space goes round first.
          do { lastId = (lastId % W.MAX_ID) + 1; } while (shown.has(lastId));
          record.id = lastId;
          shown.set(record.id, record);
          record.changed = true;
        }
        const at = placeOf(record.at);
        const dx = at[0] - record.sent[0], dy = at[1] - record.sent[1], dz = at[2] - record.sent[2];
        // NaN the first time, which is no "not moved".
        if (!record.changed && dx * dx + dy * dy + dz * dz <= W.ACT_MOVED * W.ACT_MOVED) continue;
        record.changed = false;
        record.sent = at;
        list.push({ k: 'act', id: record.id, label: record.label, at: [at[0], at[1], at[2]], distance: record.distance });
      }
      return list;
    }

    function triggered(id) {
      const record = shown.get(id);
      // Removed while the trigger was on its way: nothing happens.
      if (record) call(record.onTrigger);
    }

    // ----------------------------------------------------------------------------------------

    const app = freeze({
      get state() { return isHost ? state : view; },
      set state(value) {
        if (!isHost) throw new TypeError('app.state is the host\'s to write: in a visitor\'s copy it is a frozen copy');
        if (!plain(value)) throw new TypeError('app.state is an object of keys');
        state = value;
      },
      send, sendTo, on, off,
    });
    const world = { isHost, get me() { return me; }, players };

    return { mv: { world, app, action }, runtime: { down, people, gone, settle, items } };
  };
})();
