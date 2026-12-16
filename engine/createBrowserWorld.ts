// The world of a page: everything a visitor's browser runs. This is the one file that imports the
// systems' classes; a system reaches the others through the world, by their keys.

import { World } from './core/World';
import { Avatars } from './systems/Avatars';
import { Blocks } from './systems/Blocks';
import { Content } from './systems/Content';
import { Controls } from './systems/Controls';
import { Graphics } from './systems/Graphics';
import { Hud } from './systems/Hud';
import { Interiors } from './systems/Interiors';
import { Network } from './systems/Network';
import { Outsides } from './systems/Outsides';
import { Physics } from './systems/Physics';
import { Player } from './systems/Player';
import { Programs } from './systems/Programs';

/**
 * Makes a page's world with every system registered, and neither initialised nor started: `world.init`
 * does both, with the page's options.
 *
 * The order the systems are registered in is the order every phase of a tick calls them in, and the
 * order they are initialised and started in. The page leans on it:
 *
 *   * `hud` is first, so that it listens before `graphics` can say that it failed to start;
 *   * `graphics` is before whatever puts things in its scene or hands it spares, and its spares are
 *     compiled in the order the systems after it hand them over: an avatar, a block's box, a block's
 *     outside;
 *   * within `update`, `controls` says what the person asks for, `player` does it, and `interiors` stands
 *     them where a program that holds them has them instead;
 *   * within `lateUpdate`, `controls` settles the camera that sees it all, `player` reads the pose and has
 *     the network report what has come in, then `avatars` and `blocks` move what is drawn;
 *   * within `postLateUpdate`, `player` moves the person's own avatar, and `interiors`, after it, has
 *     everybody stand in the scene that is drawn;
 *   * `content` is before `programs`, which hears from it when a program is whole, and `outsides`
 *     is before `programs` too, which hands it what to draw; `blocks` is before all three, so that a
 *     block's box and its visit are up to date when they are asked for;
 *   * `interiors` is last, so that it draws an interior after everything else of the tick is done.
 */
export function createBrowserWorld(): World {
  const world = new World();
  world.register('hud', Hud);
  world.register('graphics', Graphics);
  world.register('network', Network);
  world.register('physics', Physics);
  world.register('controls', Controls);
  world.register('player', Player);
  world.register('avatars', Avatars);
  world.register('blocks', Blocks);
  world.register('content', Content);
  world.register('outsides', Outsides);
  world.register('programs', Programs);
  world.register('interiors', Interiors);
  return world;
}
