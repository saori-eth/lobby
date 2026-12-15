import { sandbox } from './sandbox.js';
import { capybara } from './capybara.js';
import * as model from './scene.js';

// The scene first, then the animal the visitor is in it.
const place = sandbox(model), animal = capybara();
export const init = (block) => { place.init(block); animal.init(block); };
export const enter = () => { place.enter(); animal.enter(); };
export const frame = (f) => { place.frame(f); animal.frame(f); };
export const leave = () => { place.leave(); animal.leave(); };
export { outside } from './outside.js';
