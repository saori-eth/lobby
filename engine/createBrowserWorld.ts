// The world of a page: everything a visitor's browser runs. This is the one file that imports the
// systems' classes; a system reaches the others through the world, by their keys.

import { World } from './core/World';
import { Avatars } from './systems/Avatars';
import { Blocks } from './systems/Blocks';
import { Content } from './systems/Content';
import { Controls } from './systems/Controls';
import { Follow } from './systems/Follow';
import { Graphics } from './systems/Graphics';
import { Hud } from './systems/Hud';
import { Interiors } from './systems/Interiors';
import { Network } from './systems/Network';
import { Player } from './systems/Player';

/**
 * Makes a page's world with every system registered, and neither initialised nor started: `world.init`
 * does both, with the page's options.
 *
 * The order the systems are registered in is the order every phase of a tick calls them in, and the
 * order they are initialised and started in. The page leans on it:
 *
 *   * `hud` is first, so that it listens before `graphics` can say that it failed to start;
 *   * `graphics` is before whatever puts things in its scene or hands it spares, and its spares are
 *     compiled in the order the systems after it hand them over: an avatar, a block's box, a scene's
 *     boxes, a chunk;
 *   * within `lateUpdate`, `player` reads the pose and has the network report what has come in, then
 *     `avatars` and `blocks` move what is drawn, then `follow` picks the camera that sees it all;
 *   * `interiors` is last, so that it draws an interior after everything else of the tick is done.
 */
export function createBrowserWorld(): World {
  const world = new World();
  world.register('hud', Hud);
  world.register('graphics', Graphics);
  world.register('network', Network);
  world.register('controls', Controls);
  world.register('player', Player);
  world.register('avatars', Avatars);
  world.register('blocks', Blocks);
  world.register('follow', Follow);
  world.register('content', Content);
  world.register('interiors', Interiors);
  return world;
}
