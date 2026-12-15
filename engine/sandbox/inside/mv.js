// The 'mv' module of a program: what it is given besides three (the contract's `mv`, the stage-2 part).
//
// A classic script of the sandbox worker. It leaves one function behind, which ./boot.js takes and
// calls once a program starts:
//
//   __mv_mv(THREE, { files, flush, app, role }) -> { mv, state }
//
// `mv` is the module's object: scene, flush, asset, world, audio, and what ./app.js adds, which is
// written there: world.isHost, world.me, world.players(), app and action. `app` is the `mv` half of
// what __mv_app gave. `state` is what ./remote.js reads when it writes the wire: the world's settings
// as the program last set them, and the sounds, voices and actions that wait to be sent. Nothing here
// sends anything: remote does, once a tick or on flush().
//
// In the host's copy of a program (`role` is 'host') nothing is drawn and nothing is heard: the scene
// is there and nobody reads it, and world.set and audio do nothing.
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
  };
  let nextSound = 1;
  let nextVoice = 1;
  const sounds = new Set();
  const finite = (value, low, high, otherwise) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : otherwise);
  const host = deps.role === 'host';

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
       * shadows, post { bloom { strength, radius, threshold }, vignette, grain, output }.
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
  // What ./app.js adds. `world` stays the one object, so `me` is read from the runtime each time.
  if (deps.app) {
    Object.defineProperty(mv.world, 'isHost', { value: deps.app.world.isHost, enumerable: true });
    Object.defineProperty(mv.world, 'me', { get: () => deps.app.world.me, enumerable: true });
    mv.world.players = deps.app.world.players;
    mv.app = deps.app.app;
    mv.action = deps.app.action;
  }
  return { mv, state };
};
