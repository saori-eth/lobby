// The world of a page: everything a visitor's browser runs. This is the one file that imports the
// systems' classes; a system reaches the others, and whoever and whatever is nearby (`world.entities`),
// through the world, by their keys.

import { World } from './World';
import { ClientWallet } from './systems/ClientWallet';
import { ClientAvatars } from './systems/ClientAvatars';
import { ClientAccount } from './systems/ClientAccount';
import { ClientAddress } from './systems/ClientAddress';
import { ClientArrival } from './systems/ClientArrival';
import { ClientChat } from './systems/ClientChat';
import { ClientAuras } from './systems/ClientAuras';
import { ClientAudio } from './systems/ClientAudio';
import { ClientBuildings } from './systems/ClientBuildings';
import { ClientContent } from './systems/ClientContent';
import { ClientControls } from './systems/ClientControls';
import { ClientCrowd } from './systems/ClientCrowd';
import { ClientCrowdBench } from './systems/ClientCrowdBench';
import { ClientEmotes } from './systems/ClientEmotes';
import { ClientEntities } from './systems/ClientEntities';
import { ClientFollows } from './systems/ClientFollows';
import { ClientGraphics } from './systems/ClientGraphics';
import { ClientEntry } from './systems/ClientEntry';
import { ClientHud } from './systems/ClientHud';
import { ClientInteriors } from './systems/ClientInteriors';
import { Network } from './systems/Network';
import { ClientLight } from './systems/ClientLight';
import { ClientMounts } from './systems/ClientMounts';
import { ClientOutsides } from './systems/ClientOutsides';
import { ClientOwnBlock } from './systems/ClientOwnBlock';
import { ClientPaint } from './systems/ClientPaint';
import { ClientPanels } from './systems/ClientPanels';
import { ClientPersonFiles } from './systems/ClientPersonFiles';
import { ClientPhysics } from './systems/ClientPhysics';
import { ClientPlacing } from './systems/ClientPlacing';
import { ClientPointer } from './systems/ClientPointer';
import { ClientPrograms } from './systems/ClientPrograms';
import { ClientRecovery } from './systems/ClientRecovery';
import { ClientPresence } from './systems/ClientPresence';
import { ClientRooms } from './systems/ClientRooms';
import { ClientSculpts } from './systems/ClientSculpts';
import { ClientStage } from './systems/ClientStage';
import { ClientUserFolder } from './systems/ClientUserFolder';
import { ClientVoice } from './systems/ClientVoice';
import { ClientWindows } from './systems/ClientWindows';

/**
 * Makes a page's world with every system registered, and neither initialised nor started: `world.init`
 * does both, with the page's options.
 *
 * The order the systems are registered in is the order every phase of a tick calls them in, and the
 * order they are initialised and started in. The page leans on it:
 *
 *   * `hud` is first, so that it listens before `graphics` or `stage` can say that it failed to start;
 *   * `stage` is right after `graphics`, whose rig stands in its scene, and before whatever puts things in
 *     that scene or hands it spares, which are compiled in the order the systems after it hand them over:
 *     a panel, an avatar, a block's box, a block's outside;
 *   * `panels` is right after `stage`, which has it draw, and before whatever may have a panel among its nodes;
 *   * `physics` begins to load PhysX when it is made, while the systems before it start, and its `init` waits
 *     for it, so that it is there before `entities` makes the person's body. In the fixed steps it brings the
 *     blocks and the solid things of the insides up to date first (`preFixedUpdate`), the person's body, which
 *     is hot, asks for its step before PhysX takes it (`fixedUpdate`), and the body is drawn between its last two
 *     steps before anybody looks at it (`preUpdate`). In `update` it cooks what is new of the insides, before
 *     `interiors` asks whether a block's inside is cooked;
 *   * `controls` says what the person asks for before the fixed steps (`preFixedUpdate`), in which their body
 *     moves by it; within `update`, `entities` turns them and says what they ask of it, and `interiors` stands
 *     them where a program that holds them has them instead;
 *   * `pointer` is right after `controls`, among whose bindings it is the highest: what it is over on a panel is
 *     settled in its `update`, before `interiors` hands a program what the visitor presses and where the pointer is;
 *   * within `lateUpdate`, `stage` has what the people inside a block hang under stand at the world's origin,
 *     since `entities` moves them by places in the world;
 *   * within `lateUpdate`, `controls` settles the camera that sees it all, `entities` has the person's pose
 *     read and the network report what has come in, and then moves what is drawn of everybody and of the
 *     blocks, and `voice`, after it, picks whom to talk with and how loud each of them is by where they stand now;
 *   * within `postLateUpdate`, `entities` moves the person's own avatar, and `interiors`, after it, has
 *     everybody stand in the scene that is drawn;
 *   * so the `postLateUpdate` of `stage` comes after the camera, the other people and the blocks have moved
 *     and before anything is drawn (`interiors` draws in its own, `graphics` in `commit`): the moment for a
 *     change to what is drawn. It has no work there yet;
 *   * `voice` is after `network`, whose side of it has to be there when it starts, and after `entities`,
 *     which knows who a peer is by the time `voice` hears that they joined;
 *   * `content` is before `programs`, which hears from it when a program is whole, and `outsides`
 *     is before `programs` too, which hands it what to draw; `entities` is before all three, so that a
 *     block's box and its visit are up to date when they are asked for, and has the programs' records;
 *   * `buildings` is after `stage`, whose sky it mirrors and which has it draw, and `network`, which tells it of the blocks;
 *   * `placing` goes by the camera, which `controls` has settled by `postLateUpdate`, and by where the
 *     person and the blocks are then, so it is after `entities`;
 *   * `ownBlock` is after `entities`, whose blocks it looks for one of the person's own among;
 *   * `rooms` is after `entities`, so that a block is there when it is said how many people are inside;
 *   * `recovery` only listens, for the renderer losing its device, and has no work in a tick;
 *   * `account`, `follows` and `chat` are after `entities` and `voice`, whom they ask who a peer is and who is muted,
 *     and `follows` after `account`, which it hears from and which hands it the records of the relays;
 *   * `personFiles` is after `account`, whose statement names its files, and before `avatars` and `mounts`, which ask it
 *     for somebody's file as they hear the same statement;
 *   * `sculpts` is after `entities` and before `interiors`, so that within `postLateUpdate` it knows where everybody is
 *     that the picture has, and before `avatars`, which has it load one when it starts;
 *   * `userFolder` is before `avatars`, `mounts` and `emotes`, which follow what is in it. It has no work in a tick;
 *   * `mounts` is after `entities`, whose person asks it what they ride, and takes them off it once they have
 *     moved if they are in a block, before `interiors` asks whether they ride;
 *   * `paint` is after `sculpts` and `mounts`, which tell it who is around in their `postLateUpdate`, and before `interiors`,
 *     so that whoever is painted is drawn so in the same picture;
 *   * `crowd` writes the ghosts on the street when the stage has gathered everybody for the picture, which
 *     `interiors` has it do in its `postLateUpdate`, so its place among the others is of no matter but for its spares;
 *     `crowdBench`, which only a page opened with `?crowd=` has do anything, makes up people for it to draw and
 *     measures how long that takes;
 *   * `windows` draws the street for the windows of an inside, when `interiors` has it do so right before its picture;
 *   * `interiors` is last to draw in postLateUpdate. In commit, `entry` follows `graphics` so the
 *     transition can cover the street and fade out over the first frames inside.
 */
export function createClientWorld(): World {
  const world = new World();
  world.register('hud', ClientHud);
  world.register('graphics', ClientGraphics);
  world.register('stage', ClientStage);
  world.register('entry', ClientEntry);
  world.register('panels', ClientPanels);
  world.register('network', Network);
  world.register('physics', ClientPhysics);
  world.register('controls', ClientControls);
  world.register('pointer', ClientPointer);
  world.register('entities', ClientEntities);
  world.register('placing', ClientPlacing);
  world.register('audio', ClientAudio);
  world.register('voice', ClientVoice);
  world.register('content', ClientContent);
  world.register('outsides', ClientOutsides);
  world.register('light', ClientLight);
  world.register('buildings', ClientBuildings);
  world.register('arrival', ClientArrival);
  world.register('ownBlock', ClientOwnBlock);
  world.register('wallet', ClientWallet);
  world.register('programs', ClientPrograms);
  world.register('rooms', ClientRooms);
  world.register('presence', ClientPresence);
  world.register('address', ClientAddress);
  world.register('recovery', ClientRecovery);
  world.register('crowd', ClientCrowd);
  world.register('crowdBench', ClientCrowdBench);
  world.register('account', ClientAccount);
  world.register('personFiles', ClientPersonFiles);
  world.register('sculpts', ClientSculpts);
  world.register('userFolder', ClientUserFolder);
  world.register('avatars', ClientAvatars);
  world.register('mounts', ClientMounts);
  world.register('paint', ClientPaint);
  world.register('windows', ClientWindows);
  world.register('emotes', ClientEmotes);
  world.register('follows', ClientFollows);
  world.register('chat', ClientChat);
  world.register('auras', ClientAuras);
  world.register('interiors', ClientInteriors);
  return world;
}
