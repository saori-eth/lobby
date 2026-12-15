import { sandbox } from './sandbox.js';
import * as model from './scene.js';

export const { init, enter, frame, leave } = sandbox(model);
export { outside } from './outside.js';
