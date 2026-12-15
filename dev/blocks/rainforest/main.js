import { audio, control, world } from 'mv';
import { sandbox } from './sandbox.js';
import * as model from './scene.js';
import { makeGame } from './game.js';

let game;
const place = sandbox({
  ...model,
  build(s) {
    return model.build(s, field => { game = makeGame(s, field, audio); });
  },
});
export const init = place.init;
export function enter() {
  place.enter();
  game.enter(control.take());
}
export function frame(f) {
  place.frame(f);
  if (!world.isHost) game.frame(f);
}
export function leave() {
  game.leave();
  place.leave();
}
export { outside } from './outside.js';
