// Avatar files: an avatar as one file, too large for what a person says of themselves (`Network.setAbout`), which carries
// only the file's name and length (./ClientAccount). This page has its own person's for whoever it is linked with, and asks
// the others for theirs (`Network.setPersonFile`, `Network.wantPersonFile`). A file goes on the links between the pages, like
// all that players tell each other: a node passes it on and keeps nothing of it, and a page sends it once to each person met.
//
// What is in a file is nothing to this system: whoever wants to know asks `of` and listens to `changed`. Until the first has
// come, and wherever one cannot be had, a person looks as they do without: their avatar code, or the default avatar
// (./ClientAvatars). Who puts on another keeps the one before until that has come.
import { System } from './System';

/** The most bytes a file has: `MAX_PERSON_FILE_LEN` in shared/proto. */
export const AVATAR_FILE_BYTES = 65_536;
/** How many are on their way at once, so that a crowd does not fill a thin connection. One that takes longer than `SLOW_MS` holds nobody else up. */
const AT_ONCE = 4, SLOW_MS = 3_000;
/** How long one that could not be had is left alone the first time. It is twice as long each time, up to the second. */
const AGAIN_MS = 10_000, AGAIN_MOST_MS = 320_000;
/** How often it is seen to who is next, in milliseconds. */
const LOOK_MS = 100;
/** How many files are kept of people who are gone, who may come back. */
const KEPT = 64;

/** What a statement says of its person's file: its name in hex and its length, as `<name>:<length>`. */
export const avatarFileText = (name: string, length: number): string => `${name}:${length}`;

/** The name and the length in such a text, or undefined for anything else. */
export function readAvatarFileText(text: unknown): { name: string; length: number } | undefined {
  const [, name, length] = typeof text === 'string' ? (/^([0-9a-f]{64}):([1-9][0-9]{0,4})$/.exec(text) ?? []) : [];
  return name && Number(length) <= AVATAR_FILE_BYTES ? { name, length: Number(length) } : undefined;
}

/** The file that somebody around says they have. */
interface Named {
  name: string;
  length: number;
  /** When they were asked for it, while it is on its way. */
  asked?: number;
  /** How often it could not be had of them, and until when they are not asked again. */
  missed: number;
  rests: number;
  /** The one they had before, until this one is here or cannot be had. */
  before?: Uint8Array;
}

export class ClientAvatarFiles extends System<{ changed: [peer: string] }> {
  /** The person's own, and its name once the network has begun. */
  #own?: Uint8Array;
  #name?: string;
  /** What the people around say they have, by peer, and the files that have come, by name: one that several have is here once. */
  readonly #named = new Map<string, Named>();
  readonly #files = new Map<string, Uint8Array>();
  #lookAt = 0;

  start(): void {
    const { network } = this.world;
    network.on('ready', () => { if (this.#own) this.#show(); });
    // A statement is replaced as a whole, so one without a file takes it back.
    network.on('peerAbout', (peer, statement) => {
      let said: unknown;
      try { said = JSON.parse(new TextDecoder().decode(statement))?.avatarFile; } catch { /* Withdrawn. */ }
      this.#names(peer, readAvatarFileText(said));
    });
    network.on('peerLeft', (peer) => this.#names(peer));
    network.on('personFile', (peer, name, bytes) => this.#came(peer, name, bytes));
    network.on('personFileMissed', (peer, name) => {
      const file = this.#named.get(peer);
      if (file?.name !== name) return;
      file.asked = undefined;
      file.rests = performance.now() + Math.min(AGAIN_MS * 2 ** file.missed++, AGAIN_MOST_MS);
      if (!file.before) return;
      file.before = undefined;
      this.emit('changed', peer);
    });
  }

  /** Asks the next ones for their files: who has let nobody down first, and of those the nearest. */
  update(): void {
    const now = performance.now();
    if (now < this.#lookAt) return;
    this.#lookAt = now + LOOK_MS;
    const waiting = [...this.#named].filter(([, file]) => file.asked === undefined && file.rests <= now && !this.#held(file.name));
    if (!waiting.length) return;
    const coming = new Set<string>();
    for (const { name, asked } of this.#named.values()) if (asked !== undefined && now - asked < SLOW_MS) coming.add(name);
    const { people } = this.world.entities, here = this.world.graphics.rig.position;
    const metres = new Map(waiting.map(([peer]) => [peer, people.get(peer)?.root.position.distanceTo(here) ?? Infinity]));
    waiting.sort(([one, a], [other, b]) => a.missed - b.missed || metres.get(one)! - metres.get(other)!);
    for (const [peer, file] of waiting) {
      if (coming.size >= AT_ONCE) return;
      // Whoever wears the same as somebody else is not asked for it as well.
      if (coming.has(file.name)) continue;
      coming.add(file.name);
      file.asked = now;
      this.world.network.wantPersonFile(peer, file);
    }
  }

  /** The person's own file from now on, or none any more: at most `AVATAR_FILE_BYTES`. */
  set(bytes?: Uint8Array): void {
    this.#own = bytes;
    this.#show();
  }

  /** The person's own file. */
  get own(): Uint8Array | undefined {
    return this.#own;
  }

  /** The name in hex of the person's own file, once the network has begun. */
  get name(): string | undefined {
    return this.#name;
  }

  /** The file of the person at `peer`, or the one before while it is on its way. Undefined if they have none, or none has come. */
  of(peer: string): Uint8Array | undefined {
    const file = this.#named.get(peer);
    return file && (this.#held(file.name) ?? file.before);
  }

  /** The others are told of it once it is there for them. */
  #show(): void {
    this.#name = this.world.network.setPersonFile(this.#own);
    this.world.account.setAvatarFile(this.#name && avatarFileText(this.#name, this.#own!.length));
  }

  /** Whoever wears the same as this person has it from here. */
  #held(name: string): Uint8Array | undefined {
    return name === this.#name ? this.#own : this.#files.get(name);
  }

  /** The person at `peer` has this file from now on, or none. */
  #names(peer: string, file?: { name: string; length: number }): void {
    const before = this.#named.get(peer);
    if (before?.name === file?.name) return;
    const had = this.of(peer);
    if (file) this.#named.set(peer, { ...file, missed: 0, rests: 0, before: had });
    else this.#named.delete(peer);
    if (before?.asked !== undefined) this.world.network.wantPersonFile(peer);
    if (had !== this.of(peer)) this.emit('changed', peer);
    this.#trim();
  }

  #came(from: string, name: string, bytes: Uint8Array): void {
    const theirs = [...this.#named].filter(([, file]) => file.name === name);
    this.#files.set(name, bytes);
    for (const [peer, file] of theirs) {
      if (file.asked !== undefined && peer !== from) this.world.network.wantPersonFile(peer);
      file.asked = file.before = undefined;
    }
    for (const [peer] of theirs) this.emit('changed', peer);
    this.#trim();
  }

  /** Lets go of the files that came first, of those that nobody around has. */
  #trim(): void {
    const worn = new Set([...this.#named.values()].map(({ name }) => name)), gone = [...this.#files.keys()].filter((name) => !worn.has(name));
    for (const name of gone.slice(0, -KEPT)) this.#files.delete(name);
  }
}

declare module '../World' {
  interface Systems {
    avatarFiles: ClientAvatarFiles;
  }
}
