// The inside of a scene as a block's program: what a scene's main.js exports as init, enter, frame
// and leave, made around the scene's model (its scene.js).
//
// The master of this file is dev/blocks/lib/sandbox.js. Each scene's folder holds a copy of it, because a
// program's files are plain files of its own folder, named by its block.json. Change the master and
// copy it over the copies: dev/blocks/tests/dev-blocks.test.mjs holds them equal.
import { scene, world, audio } from 'mv';
import { studio } from './studio.js';

export function sandbox(model) {
  let animate, clip, voice, start;
  return {
    init() {
      const s = studio(scene, model.seed);
      world.set({ toneMapping: 'aces', exposure: model.exposure, post: {
        bloom: { strength: model.strength, radius: 0.53, threshold: 1 }, vignette: 0.28,
      } });
      animate = model.build(s);
      s.flush();
    },
    enter() {
      clip ??= audio.buffer([model.sound()], 24000);
      voice = audio.play(clip, { loop: true, gain: 0.42 });
      start = undefined;
    },
    frame(f) {
      start ??= f.time;
      animate(f.time - start);
    },
    leave() { voice?.stop(); },
  };
}
