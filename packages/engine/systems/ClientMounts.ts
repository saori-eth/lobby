// What people ride on the street. Everybody walks there, and rides when they ask to (F, or two taps on the jump
// button): on the aircraft or the motorbike that everybody has, or on a mount of their own, which is two files in the folder of their
// avatar (./ClientAvatars). One is how it looks (../extras/avatar/MountDesign), and is data. The other is how it goes
// (../extras/avatar/MountRides), and is code, which this page alone runs, behind a wall (../extras/world/Riding). A save
// of either is ridden at once. Blocks are gone into on foot: every side of one stops whoever rides (./ClientPhysics), until
// they get off. Who is in one all the same, since it was put up around them, is on their feet there, and back on their
// mount as they come out.
//
// Others are told by the statement that also carries the avatar (./ClientAccount): it has the look in it while its
// person rides, or the name of the file it is in if it is a recipe, which goes to whoever is linked and does not have it
// (./ClientPersonFiles). Nobody is seen on another mount than theirs: they are waited for
// (../extras/avatar/MountRiders). Nothing else of it is sent: what all the mounts around leave behind and sound like is
// worked out here from how they move (../extras/avatar/MountEffects, ../extras/avatar/MountSound).
import * as THREE from 'three';
import { System } from './System';
import type { Avatar } from '../extras/avatar/Avatar';
import { Mount } from '../extras/avatar/Mount';
import { MOUNT_BYTES, MOUNT_TRIANGLES, compileMount, type MountDesign } from '../extras/avatar/MountDesign';
import { png, portrait } from '../extras/avatar/AvatarPortrait';
import { MountEffects } from '../extras/avatar/MountEffects';
import { MOUNT_FILE_LIMIT, mountGuide } from '../extras/avatar/MountGuide';
import { KIT, USUAL, isKind, mountText, type Kind, type KindName } from '../extras/avatar/MountKit';
import { MountRiders, type Seen } from '../extras/avatar/MountRiders';
import { PIXELS } from '../extras/avatar/MountBuild';
import { RECIPE_BYTES } from '../extras/avatar/MountRecipe';
import { MountSound } from '../extras/avatar/MountSound';
import { compileOwn, stock } from '../extras/avatar/MountStock';
import { startMountDemo } from '../extras/avatar/MountDemo';
import type { OpenedFolder } from '../extras/tab/TabFolder';
import { Riding, type OpenRide } from '../extras/world/Riding';

const KEY = 'lobby.mount';
const LOOK = 'mount.json';
const CODE = 'ride.js';
const GUIDE = 'MOUNT.md';
const STATUS = 'mount-status.txt';
/** How often the files in the folder are looked at, in milliseconds. */
const LOOK_MS = 1200;

/** The two files of a mount, as text. */
interface Files { look: string; code: string }
const begin = ({ look, ride }: Kind): Files => ({ look: mountText(look), code: ride });
const same = (a: Files, b?: Files) => a.look === b?.look && a.code === b.code;

/** Pictures of a mount from the front, or turned by each `yaw`, without anybody on it. `map` are its painted colours, if it is one of a recipe. */
function stills({ model, geometry }: MountDesign, yaws: readonly number[], size: number, map?: ImageData): HTMLCanvasElement[] {
  const still = model && map ? model.still() : geometry;
  still.computeBoundingBox();
  const { min, max } = still.boundingBox!;
  const metres = 2.15 * Math.max(max.x, -min.x, max.z, -min.z, (max.y - min.y) / 2);
  return yaws.map((yaw) => portrait({ geometry: still, scale: new THREE.Vector3(1, 1, 1), body: 'quadruped', map: model && map }, yaw, size, metres, (max.y + min.y + metres) / 2));
}

export class ClientMounts extends System<{ changed: [] }> {
  /** Which of the mounts they ride: one that everybody has, or their own. */
  kind: KindName | 'own' = USUAL;
  /** Their own, if they made one: its look as it was last good, and its code as it is. */
  own?: Files;
  /** What the look of the one they ride comes to, and how it goes. */
  design: MountDesign = stock(USUAL);
  code = KIT[USUAL].ride;
  /** Why the look of their own is not taken, why a ride does not run, and why the folder is not followed. */
  lookError = '';
  codeError = '';
  warning = '';
  riding = false;
  /** What runs a ride. A test puts its own here. */
  open?: OpenRide;
  /** Whether mounts are heard. */
  sounds = true;
  /** Whether they chose what they ride, or made it. Whoever did not has what is usual (`USUAL`), also once that is another. */
  #chosen = false;
  readonly #ride = new Riding();
  #effects?: MountEffects;
  #sound?: MountSound;
  /** Those that somebody rides on the street. */
  readonly #ridden = new Set<Mount>();
  /** The code that runs, or is about to. */
  #running?: string;
  /** The folder that is followed, when it is looked at next, and what its two files were. */
  #folder?: OpenedFolder;
  #timer?: ReturnType<typeof setTimeout>;
  #last?: string;
  /** Reports are written one after the other. */
  #reported: Promise<void> = Promise.resolve();
  /** Whether a block had them get off, which has them back on as they leave it. */
  #resume = false;
  /** Whether they get on because they came out of a block. */
  #out = false;
  #demo?: (delta: number) => void;
  /** What the others are seen on. */
  readonly #riders = new MountRiders({
    far: (peer) => {
      const { interiors, entities, graphics } = this.world, at = interiors.drawn ? undefined : entities.people.get(peer)?.drawn()?.position;
      return at?.distanceTo(graphics.view.position);
    },
    rides: (peer) => this.world.entities.people.get(peer)?.avatar.mount?.design.code,
    hold: (peer) => this.world.entities.people.get(peer)?.hold(),
    see: (peer, on) => this.#see(peer, on),
    file: (said) => this.world.personFiles.find(said),
    missed: (peer) => this.world.personFiles.missed('mount', peer),
    painted: (model) => model.painted || this.world.paint.failed(model),
  });

  init(): void {
    this.#ride.onready = () => {
      this.#report();
      this.emit('changed');
    };
    this.#ride.onfail = (text) => {
      this.codeError = text;
      this.#running = undefined;
      this.ride(false);
      this.#report();
      this.emit('changed');
    };
    // The renderer builds what a mount is drawn with before the first one comes by.
    this.world.stage.keep(new Mount(stock(USUAL)).object);
    this.#effects = new MountEffects();
    this.world.stage.add(this.#effects.object);
    this.world.stage.keep(...this.#effects.spares());
    try {
      const { sounds, kind, chosen, own } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      if (sounds === false) this.sounds = false;
      if (typeof own?.look === 'string' && typeof own.code === 'string') this.own = { look: own.look, code: own.code };
      // Pages of before said what somebody rode whether they had chosen it or not, and only whoever had made their own could choose.
      this.#chosen = !!chosen || !!this.own;
      // It runs when they first get on, so code that stops the page does not do so at every start.
      if (this.#chosen && (isKind(kind) || (kind === 'own' && this.own))) this.#take(kind);
    } catch { /* This visit only. */ }
  }

  start(): void {
    const { network, entities, avatars, personFiles } = this.world;
    avatars.on('changed', () => this.#follow(avatars.opened));
    network.on('ready', () => { if (this.riding) this.#tell(); });
    network.on('peerAbout', (peer, statement) => {
      if (!entities.people.has(peer)) return;
      let said: { mount?: unknown; mountFile?: unknown } | undefined;
      try { said = JSON.parse(new TextDecoder().decode(statement)) ?? undefined; } catch { /* Taken back. */ }
      this.#riders.told(peer, said?.mount, said?.mountFile === undefined ? undefined : personFiles.said('mount', peer) ?? '');
    });
    // Whoever joins again is somebody new here, and is waited for anew.
    network.on('peerJoined', (peer) => this.#riders.left(peer));
    network.on('peerLeft', (peer) => this.#riders.left(peer));
    if (new URLSearchParams(location.search).has('mountdemo')) this.#demo = startMountDemo(this.world, this.#riders);
  }

  /** Has the person at `peer` be seen on this mount, floating along without one, or on their feet. */
  #see(peer: string, on: Seen): void {
    const person = this.world.entities.people.get(peer);
    if (!person) return;
    const { avatar } = person, design = on === 'floating' ? undefined : on;
    // Only whoever was seen on their feet is seen getting on.
    const settled = !person.seen || (!!design && (!!avatar.mount || avatar.floats));
    avatar.floats = on === 'floating';
    person.held = false;
    if (design?.code !== avatar.mount?.design.code) this.put(avatar, design, settled);
  }

  /** Tells the others what the person rides now. A page of an older release, which knows of no recipes, shows them on what everybody has. */
  #tell(): void {
    const { personFiles, account } = this.world, { code, model } = this.design;
    const recipe = this.riding && !isKind(code) ? model?.bytes : undefined, file = personFiles.set('mount', recipe);
    account.setMount(this.riding ? (recipe ? 'motorbike' : code) : undefined, file);
  }

  /** Whether the ride has loaded, and so runs or can be got on. */
  get ready(): boolean {
    return this.#ride.ready;
  }

  #keep(): void {
    try { localStorage.setItem(KEY, JSON.stringify({ sounds: this.sounds, kind: this.kind, chosen: this.#chosen, own: this.own })); } catch { /* This visit only. */ }
  }

  /** Their own mount, or what one of their own begins with: the one that they ride. */
  get #files(): Files {
    return this.own ?? begin(KIT[this.kind === 'own' ? USUAL : this.kind]);
  }

  /** Has this one be the one in use. */
  #take(kind: KindName | 'own'): void {
    const { look, code } = kind === 'own' ? this.own! : begin(KIT[kind]);
    this.lookError = this.codeError = '';
    try {
      this.design = kind === 'own' ? compileOwn(JSON.parse(look)) : stock(kind);
      this.kind = kind;
      this.code = code;
    } catch (error) {
      // A look that an older page took and this one does not.
      this.lookError = said(error);
    }
  }

  /** Has them ride this one from now on, at once if they are on another. */
  choose(kind: KindName | 'own'): void {
    if (kind === 'own' && !this.own) return;
    this.#chosen = true;
    if (kind === this.kind) return this.#keep();
    this.#take(kind);
    this.#keep();
    this.#change();
  }

  /** What they ride is another, or goes another way. */
  #change(): void {
    if (this.riding) {
      this.#tell();
      void this.#run();
    }
    this.emit('changed');
  }

  /** Has mounts be heard, or not. */
  hear(on: boolean): void {
    this.sounds = on;
    this.#keep();
  }

  /**
   * Takes the two files of their own mount, and has them ride it. Of a look that is no good it says why in `lookError`, and
   * the last good one stays. The code is started, to say in `codeError` if it does not run.
   */
  write({ look, code }: Files): void {
    let error = '';
    try {
      compileMount(JSON.parse(look));
    } catch (wrong) {
      error = said(wrong);
      look = this.#files.look;
    }
    this.own = { look, code };
    this.#chosen = true;
    this.#take('own');
    this.lookError = error;
    this.#keep();
    this.#change();
    void this.#run().then(() => this.ready && this.#report());
  }

  /** The same from files that they picked, one or both, where a page cannot follow a folder. */
  async take(files: Iterable<File>): Promise<void> {
    const found = { ...this.#files };
    for (const file of files) {
      const which = file.name.endsWith('.json') ? 'look' : file.name.endsWith('.js') ? 'code' : undefined;
      if (!which) throw new Error(`Choose ${LOOK}, ${CODE} or both.`);
      if (file.size > MOUNT_FILE_LIMIT) throw new Error(`${file.name} must be at most ${MOUNT_FILE_LIMIT / 1024} KiB.`);
      found[which] = await file.text();
    }
    compileMount(JSON.parse(found.look));
    this.write(found);
  }

  /** Follows the files of a mount in the folder of their avatar from now on, or none. */
  #follow(folder?: OpenedFolder): void {
    if (folder === this.#folder) return;
    clearTimeout(this.#timer);
    this.#folder = folder;
    this.#last = undefined;
    this.warning = '';
    if (!folder) this.lookError = '';
    else void this.#furnish(folder);
    this.emit('changed');
  }

  /** Writes what the folder lacks, and nothing over what is there: it begins with the mount that they ride. */
  async #furnish(folder: OpenedFolder): Promise<void> {
    const { look, code } = this.#files;
    try {
      for (const [path, text] of [[LOOK, look], [CODE, code], [GUIDE, mountGuide]]) {
        if (!(await folder.look(path))) await folder.write(path, text);
      }
    } catch (error) {
      if (folder === this.#folder) this.#lose(error);
      return;
    }
    if (folder === this.#folder) await this.#check(folder);
  }

  #lose(error: unknown): void {
    this.warning = 'Reopen the folder to have its mount followed. ' + said(error);
    this.emit('changed');
  }

  async #check(folder: OpenedFolder): Promise<void> {
    const [look, code] = await Promise.all([LOOK, CODE].map(async (path) => {
      const read = await folder.read(path, MOUNT_FILE_LIMIT);
      return 'bytes' in read ? new TextDecoder().decode(read.bytes) : undefined;
    }));
    if (folder !== this.#folder) return;
    const now = JSON.stringify([look, code]), first = this.#last === undefined;
    if (now !== this.#last) {
      this.#last = now;
      if (look === undefined || code === undefined) this.#lose(new Error(`Cannot read ${look === undefined ? LOOK : CODE}, which may be ${MOUNT_FILE_LIMIT / 1024} KiB long.`));
      else {
        this.warning = '';
        const files = { look, code };
        // Nobody is put on another mount for opening a folder in which nothing has been made.
        if (!first || ![this.own, ...Object.values(KIT).map(begin)].some((one) => same(files, one))) this.write(files);
        else this.emit('changed');
      }
    }
    this.#timer = setTimeout(() => void this.#check(folder), LOOK_MS);
  }

  /** Pictures of a mount from the front, or turned by each `yaw`, once it is painted. */
  async portraits(design: MountDesign, yaws: readonly number[], size: number): Promise<HTMLCanvasElement[]> {
    const { model } = design, colours = model && await model.bring() ? await this.world.paint.colours(model, PIXELS) : undefined;
    return stills(design, yaws, size, colours && new ImageData(new Uint8ClampedArray(colours.buffer as ArrayBuffer), PIXELS, PIXELS));
  }

  /** Writes into the folder what came of its files, for whoever makes them. */
  #report(): void {
    const folder = this.#folder;
    if (!folder || this.kind !== 'own') return;
    const { design, lookError, codeError } = this;
    this.#reported = this.#reported.then(async () => {
      if (folder !== this.#folder) return;
      const shown = lookError ? [] : await this.portraits(design, [0, Math.PI / 2, Math.PI], 384);
      if (!lookError) for (const [i, view] of ['front', 'side', 'back'].entries()) {
        await folder.write(`mount-${view}.png`, await png(shown[i]));
      }
      await folder.write(STATUS, [
        lookError || codeError ? 'REJECTED' : 'OK',
        `${LOOK}: ${lookError || `${design.bytes} / ${design.model ? RECIPE_BYTES : MOUNT_BYTES} packed bytes, ${design.triangles} / ${MOUNT_TRIANGLES} triangles`}`,
        `${CODE}: ${codeError || 'runs'}`,
        ...(!lookError && design.model ? (await design.model.sheet()).notes : []),
        new Date().toISOString(), '',
      ].join('\n'));
    }).catch((error) => {
      if (folder === this.#folder) this.#lose(error);
    });
  }

  /** Has the code run that the person has written, if it does not. */
  async #run(): Promise<void> {
    if (this.#running === this.code) return;
    this.#running = this.code;
    this.codeError = '';
    this.world.entities.player.body.riding = undefined;
    this.#ride.close();
    this.emit('changed');
    this.open ??= (await import('../sandbox/rides')).openRide;
    // What was written meanwhile runs by the later call.
    if (this.#running === this.code) this.#ride.use(this.code, this.open);
    else {
      this.#running = undefined;
      await this.#run();
    }
  }

  /** Has `avatar` ride a mount of this design on the street, or stand on their feet: `settled`, so that nobody sees them get there. */
  put(avatar: Avatar, design?: MountDesign, settled = false): void {
    const { stage } = this.world;
    if (avatar.mount) stage.remove(avatar.mount.object);
    const mount = design && new Mount(design);
    avatar.ride(mount, settled);
    if (mount) stage.add(mount.object);
  }

  toggle(): void {
    this.ride(!this.riding);
  }

  ride(on: boolean): void {
    this.#resume = false;
    if (this.riding === on) return;
    this.riding = on;
    if (on) void this.#run();
    this.#tell();
    if (!on) {
      const { body } = this.world.entities.player;
      body.riding = undefined;
      body.toggleFlying(false);
    }
    this.emit('changed');
  }

  /** `entities` has turned the person and taken what they pressed by now. */
  update(delta: number): void {
    const { entities, interiors } = this.world;
    this.#riders.update(performance.now());
    const { player } = entities;
    const { body, avatar } = player;
    // PhysX leaves the feet of somebody in flight a few thousandths of a millimetre under the ground, and a box begins at it.
    const { x, y, z } = body.position;
    const away = interiors.steering || !!entities.blockAt({ x, y: Math.max(0, y), z });
    if (this.riding && away) {
      this.ride(false);
      this.#resume = true;
    } else if (this.#resume && !away && !interiors.entering) {
      this.ride(true);
      this.#out = true;
    }
    const { design, riding } = this;
    if (riding && this.#ride.ready && !body.riding && !interiors.entering) {
      this.#ride.mount(body.yaw, this.#out);
      this.#out = false;
      body.riding = this.#ride;
    }
    if (avatar && avatar.mount?.design !== (riding ? design : undefined)) {
      this.put(avatar, riding ? design : undefined);
    }
    this.#demo?.(delta);
  }

  /** Everybody has been moved by now, and nothing drawn yet. */
  postLateUpdate(delta: number): void {
    if (!this.#effects) return;
    const { entities, graphics, interiors, audio, paint } = this.world;
    this.#ridden.clear();
    const street = !interiors.drawn;
    if (street) for (const { avatar } of [entities.player, ...entities.people.values()]) {
      if (avatar?.mount?.object.visible) this.#ridden.add(avatar.mount);
    }
    const { view } = graphics;
    // Who is painted, and when, is for ./ClientPaint to say.
    for (const { shown: { model }, object } of this.#ridden) if (model?.ready) paint.near(model, object.position.distanceTo(view.position));
    for (const [model, away] of this.#riders.made()) paint.near(model, away);
    this.#effects.update(this.#ridden, view.position, delta);
    if (!audio?.context || !audio.master) return;
    if (this.sounds && this.#ridden.size) this.#sound ??= new MountSound(audio.context, audio.master);
    const heard = !!this.#sound?.update(this.sounds ? this.#ridden : [], view.matrixWorld, delta);
    audio.want(heard, 'mounts');
  }

  destroy(): void {
    clearTimeout(this.#timer);
    this.#folder = undefined;
    this.#ride.close();
  }
}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

declare module '../World' {
  interface Systems {
    mounts: ClientMounts;
  }
}
