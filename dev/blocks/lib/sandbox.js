import { scene, world, audio } from 'mv';
import { studio } from './studio.js';

// The dev loader reads this module and studio.js by their local names in each scene.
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
