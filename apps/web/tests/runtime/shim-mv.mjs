// The shim's 'mv' (see street-shim.mjs): the scene, and the calls a program makes, written down for the
// page to carry out on its own renderer. Sound is counted and not played.
import { state } from './shim-state.mjs';

export const scene = state.scene;

export function flush() {
  state.calls.flush += 1;
}

export function asset(path) {
  const bytes = state.files.get(path);
  if (!bytes) throw new Error(`the program lists no file ${path}`);
  return bytes.slice().buffer;
}

export const world = {
  set(settings) {
    Object.assign(state.settings, settings);
    state.changed = true;
  },
};

export const audio = {
  buffer(channels, sampleRate) {
    if (!(channels.length === 1 || channels.length === 2) || channels.some((c) => !(c instanceof Float32Array) || c.length !== channels[0].length)) throw new Error('audio.buffer takes one or two Float32Arrays of one length');
    if (!(sampleRate >= 8000 && sampleRate <= 96000)) throw new Error('audio.buffer takes a rate from 8,000 to 96,000');
    state.calls.buffer += 1;
    return state.calls.buffer;
  },
  play(buffer, options = {}) {
    state.calls.play += 1;
    state.calls.playing += 1;
    state.calls.gain = options.gain ?? 1;
    let stopped = false;
    return {
      set(change) { state.calls.set += 1; if (change.gain !== undefined) state.calls.gain = change.gain; },
      stop() { if (!stopped) { stopped = true; state.calls.stop += 1; state.calls.playing -= 1; } },
    };
  },
};
