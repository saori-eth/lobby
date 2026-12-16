// The 'mv' module of a program: what it is given besides three (the contract's `mv`, the stage-2 part).
//
// A classic script of the sandbox worker. It leaves one function behind, which ./boot.js takes and
// calls once a program starts:
//
//   __mv_mv(THREE, { files, flush, app, role, wire, log }) -> { mv, state, control }
//
// `mv` is the module's object: scene, flush, asset, world, audio, control, and what ./app.js adds,
// which is written there: world.isHost, world.me, world.players(), app and action. `app` is the `mv`
// half of what __mv_app gave, `wire` the tables of ../wire.ts, `log(level, text)` writes to the log.
// `state` is what ./remote.js reads when it writes the wire: the world's settings as the program last
// set them, the sounds, voices and actions that wait to be sent, and the hold the program has on its
// visitor. Nothing here sends anything: remote does, once a tick or on flush().
//
// `control` is for ./boot.js, which calls it as the visit goes: `enter()` before the program's
// enter, `tick(f, me)` before its frame, `leave()` after its leave, `drop()` when one of them threw. `control.input` is the object a
// program finds as `f.input`, one for the whole life of the program.
//
// THE HOLD (the wire's rule 10). `control.take()` gives a handle, and from the next tick on every
// answer asks for the visitor with what the handle's `player` and `camera` say. The handle is held
// until the program releases it or throws, the visitor leaves, or a tick says that the page took them
// back for this visit. That the page has not answered yet, or stops giving for a moment because the program
// was silent, does not end it: the program goes on asking. The page decides, always.
//
// In the host's copy of a program (`role` is 'host') nothing is drawn and nothing is heard: the scene
// is there and nobody reads it, and world.set and audio do nothing. Nobody stands in front of it:
// `control.take()` gives a handle that holds nothing, and the input stays at rest.
//
// Everything a program hands over here is its own to get wrong. Numbers are brought into the ranges
// of ../wire.ts before they are queued, since the gate ends a sandbox for a message of the wrong
// shape and a program's mistake in a number must not do that.
self.__mv_mv = function (THREE, deps) {
  'use strict';
  const state = {
    /** The settings of world.set, merged over each other. */
    world: {},
    /** Raised each time an environment is set, so that the page photographs it again. */
    envVersion: 0,
    /** Sound and voice items and drops that wait for the next send, and the buffers they move. */
    items: [], transfer: [],
    /** The program's hold on its visitor, for ./remote.js to write as the wire's `ctl`: { player, camera, last }, `last` being what was sent last. Null while it has none or is not told yet where the visitor is. */
    hold: null,
  };
  let nextSound = 1;
  let nextVoice = 1;
  const sounds = new Set();
  const finite = (value, low, high, otherwise) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : otherwise);
  const host = deps.role === 'host';

  const { CONTROL, CTL, KEY_BITS, TICK, CTL_FOV } = deps.wire;

  // ---- what the visitor steers and presses ----

  /** The bit of each key the wire names, by its code. */
  const bits = new Map(deps.wire.KEY_CODES.map((code, bit) => [code, bit]));
  /** The keys that are down, and those that were at the tick before, as the wire's floats of bits. */
  let keys = new Uint32Array(CONTROL.LENGTH - CONTROL.KEYS);
  let before = new Uint32Array(CONTROL.LENGTH - CONTROL.KEYS);
  const isDown = (list, name, code) => {
    const bit = bits.get(code);
    if (bit === undefined) {
      let said = 'what was given';
      try { said = `'${code}'`; } catch (_) { /* a value that cannot be read */ }
      throw new TypeError(`input.${name}: ${said} is no key a program can read: a key goes by its KeyboardEvent.code, as in 'KeyE', 'Space' or 'ShiftLeft'`);
    }
    return (list[Math.floor(bit / KEY_BITS)] >>> (bit % KEY_BITS) & 1) === 1;
  };
  const move = [0, 0];
  const input = Object.freeze({
    move,
    down: (code) => isDown(keys, 'down', code),
    pressed: (code) => isDown(keys, 'pressed', code) && !isDown(before, 'pressed', code),
  });
  const rest = () => { move[0] = 0; move[1] = 0; keys.fill(0); before.fill(0); };

  // ---- the hold on the visitor ----

  /** The visitor is inside; a tick of this visit said that they were taken back; where they are by the last tick of this visit, or null before the first. */
  let inside = false;
  let refused = false;
  let me = null;
  /** The live claim, or null: { live, player, camera, last }. `state.hold` is the same once it is placed. */
  let claim = null;
  const end = () => { if (claim !== null) claim.live = false; claim = null; state.hold = null; };
  const noted = new Set();
  /** Says once why a take gave nothing. */
  const why = (text) => { if (!noted.has(text)) { noted.add(text); deps.log(1, `control.take: ${text}`); } };

  // A place that a program has not written yet is -0 in every number, which no ordinary write leaves
  // behind: so a program that stands its visitor at the origin in enter() is told from one that says nothing.
  const unwritten = (v) => Object.is(v.x, -0) && Object.is(v.y, -0) && Object.is(v.z, -0);

  /** Gives what the program has not written the visitor's own place and look, so that a take alone moves nothing. */
  function settle(made) {
    const { player, camera } = made;
    const [dx, , dz] = me.ray.direction;
    if (unwritten(player.position)) player.position.fromArray(me.position);
    if (Object.is(player.yaw, -0)) player.yaw = Math.atan2(-dx, -dz);
    if (camera.parent === null) {
      if (unwritten(camera.position)) camera.position.fromArray(me.head.position);
      if (unwritten(camera.quaternion)) camera.quaternion.fromArray(me.head.rotation);
    }
    made.last.set(me.position, CTL.PLAYER);
    made.last.set(me.head.position, CTL.CAMERA);
    made.last.set(me.head.rotation, CTL.ROTATION);
    made.last[CTL.FOV] = CTL_FOV[2];
    state.hold = made;
  }

  function take() {
    if (claim !== null) return claim.handle;
    const player = Object.seal(Object.defineProperties({}, {
      position: { value: new THREE.Vector3(-0, -0, -0), enumerable: true },
      yaw: { value: -0, writable: true, enumerable: true },
    }));
    const camera = new THREE.PerspectiveCamera(CTL_FOV[2]);
    camera.position.set(-0, -0, -0);
    camera.quaternion.set(-0, -0, -0, 1);
    const made = { live: false, player, camera, last: new Float32Array(CTL.LENGTH), handle: null };
    made.handle = Object.freeze({
      get held() { return made.live; },
      player, camera,
      release() { if (made.live) end(); },
    });
    if (host) return made.handle;
    if (!inside) { why('the visitor is not inside the box: take control in enter() or later'); return made.handle; }
    if (refused) { why('the visitor has taken themselves back: control is to be had again when they have left and come in again'); return made.handle; }
    made.live = true;
    claim = made;
    if (me !== null) settle(made);
    return made.handle;
  }

  const mv = {
    /** The root of everything the program draws. It is mirrored to the page. */
    scene: new THREE.Scene(),

    /** Sends what the scene holds now, without waiting for init or frame to return. */
    flush() { deps.flush(); },

    /** The bytes of one of the program's files, as a copy of the caller's own. */
    asset(path) {
      const bytes = deps.files.get(`${path}`.split('/').filter((part) => part !== '' && part !== '.').join('/'));
      if (!bytes) throw new Error(`asset('${path}'): the program lists no such file`);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },

    world: {
      /**
       * Changes the settings named and leaves the others: environment (a Scene of meshes with
       * MeshBasicMaterial, or null), environmentIntensity, environmentBlur, toneMapping, exposure,
       * shadows, people, fly, post { bloom { strength, radius, threshold }, vignette, grain, output }.
       */
      set(settings) {
        if (settings === null || typeof settings !== 'object') throw new TypeError('world.set takes an object of settings');
        if (host) return;
        for (const key of Object.keys(settings)) {
          if (key === 'post') state.world.post = settings.post === null ? {} : { ...(state.world.post || {}), ...settings.post };
          else state.world[key] = settings[key];
          if (key === 'environment') state.envVersion++;
        }
      },
    },

    audio: {
      /** Hands over samples, one Float32Array for each channel (1 or 2), all of one length. The arrays are MOVED away: the page plays them and the program does not need them again. */
      buffer(channels, sampleRate) {
        if (!Array.isArray(channels) || channels.length < 1 || channels.length > 2 || !channels.every((c) => c instanceof Float32Array && c.length === channels[0].length && c.length > 0)) {
          throw new TypeError('audio.buffer takes one or two Float32Arrays of one length');
        }
        if (!(sampleRate >= 8000 && sampleRate <= 96000)) throw new RangeError('audio.buffer: the sample rate is between 8,000 and 96,000');
        // Nobody hears the host's copy: the samples stay where they are and the number stands for them.
        if (host) { const id = nextSound++; sounds.add(id); return id; }
        // Each channel goes as an array over a buffer of its own: a view into a larger buffer, or two channels over one buffer, are copied.
        const own = channels.map((c, k) => (c.byteOffset === 0 && c.byteLength === c.buffer.byteLength && !(k === 1 && c.buffer === channels[0].buffer) ? c : c.slice()));
        const id = nextSound++;
        sounds.add(id);
        state.items.push({ k: 'sound', id, rate: Math.round(sampleRate), channels: own });
        for (const c of own) state.transfer.push(c.buffer);
        return id;
      },

      /** Plays a buffer. Returns a voice: set({ gain, rate }) changes it, stop() ends it. */
      play(buffer, options) {
        if (!sounds.has(buffer)) throw new Error('audio.play: no such buffer');
        if (host) return { set() {}, stop() {} };
        const o = options || {};
        const voice = { k: 'voice', id: nextVoice++, sound: buffer, loop: o.loop === true, gain: finite(o.gain, 0, 1, 1), rate: finite(o.rate, 0.25, 4, 1) };
        let live = true;
        state.items.push({ ...voice });
        return {
          set(change) {
            if (!live || change === null || typeof change !== 'object') return;
            voice.gain = finite(change.gain, 0, 1, voice.gain);
            voice.rate = finite(change.rate, 0.25, 4, voice.rate);
            state.items.push({ ...voice });
          },
          stop() { if (live) { live = false; state.items.push({ k: 'drop', what: 'voice', ids: [voice.id] }); } },
        };
      },
    },
  };
  /** The one way to hold the visitor: see THE HOLD at the top. */
  mv.control = Object.freeze({ take });
  // What ./app.js adds. `world` stays the one object, so `me` is read from the runtime each time.
  if (deps.app) {
    Object.defineProperty(mv.world, 'isHost', { value: deps.app.world.isHost, enumerable: true });
    Object.defineProperty(mv.world, 'me', { get: () => deps.app.world.me, enumerable: true });
    mv.world.players = deps.app.world.players;
    mv.app = deps.app.app;
    mv.action = deps.app.action;
  }
  const control = {
    input,
    enter() { inside = true; refused = false; me = null; },
    /** Reads what a tick says of control, once `visitor`, the frame's `me`, is written. */
    tick(f, visitor) {
      const at = TICK.CONTROL;
      [before, keys] = [keys, before];
      for (let k = 0; k < keys.length; k++) keys[k] = f[at + CONTROL.KEYS + k];
      move[0] = f[at + CONTROL.MOVE]; move[1] = f[at + CONTROL.MOVE + 1];
      me = visitor;
      if (f[at + CONTROL.HELD] === 2) { refused = true; end(); }
      if (claim !== null && state.hold === null) settle(claim);
    },
    /** The program threw: it holds nobody until it takes again. */
    drop: end,
    leave() { end(); rest(); inside = false; refused = false; me = null; },
  };
  return { mv, state, control };
};
