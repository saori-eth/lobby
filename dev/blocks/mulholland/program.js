import { program } from '../lib/interior.js';
import * as model from './scene.js';

export const { create, extent, entry } = program(model);
export { views } from './scene.js';
