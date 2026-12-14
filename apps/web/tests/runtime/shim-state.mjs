// What the stand-ins of the street's shim share (see street-shim.mjs): the scene a program adds to, the
// camera its picture is taken through, and what it asked of the world.
//
// It is kept on the page's global object and not in this module: the program is imported from a blob
// (its import names rewritten), and the dev server may give one file two addresses after an edit, which
// would make two copies of a module's own state.
import { pass } from 'three/tsl';
import * as THREE from 'three/webgpu';

function make() {
  const scene = new THREE.Scene();
  const eye = new THREE.PerspectiveCamera(58, 16 / 9, 0.05, 200);
  return {
    scene,
    eye,
    /** The scene's picture before tone mapping: what `sceneColor` reads. */
    scenePass: pass(scene, eye),
    /** Everything `world.set` was given, the last value of each. */
    settings: {},
    /** Set by `world.set`, cleared by the page once it has carried the settings out. */
    changed: false,
    /** The program's files by path, for `asset`. */
    files: new Map(),
    /** What the program did with `flush` and `audio`, counted: the shim plays no sound. */
    calls: { flush: 0, buffer: 0, play: 0, set: 0, stop: 0, playing: 0, gain: 0 },
  };
}

/** The one state of this page. */
export const state = (globalThis.__streetShim ??= make());
