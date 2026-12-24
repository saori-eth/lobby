// The files of people: what somebody rides and what they look like, each as one file, too large for what a person says of
// themselves (`Network.setAbout`), which carries only the files' names and lengths (./ClientAccount). This page has its own
// person's for whoever it is linked with, and asks the others for theirs (`Network.setPersonFile`, `Network.wantPersonFile`).
// A file goes on the links between the pages, like all that players tell each other: a node passes it on and keeps nothing of
// it, and a page sends it once to each person met. It is kept here by its name and its length, as a statement says them, so
// nothing is fetched twice, and whoever says a wrong length for somebody else's file has none.
//
// WHAT SOMEBODY RIDES COMES FIRST. A mount is a twentieth of the largest avatar, and its rider is not in the picture before it
// is there (../extras/avatar/MountRiders), while whoever wears an avatar looks some other way until that has come. So everybody
// is asked for their mount at once, and for avatars a few at a time. The other end sends every mount before any avatar too.
//
// What is in a file is nothing to this system: whoever wants to know asks `of` or `find`, and listens to `changed`. Who puts on
// another keeps the one before until that has come.
import { System } from './System';

export type FileKind = 'mount' | 'avatar';

/** How a kind of file goes by in a statement, the most bytes one has (`PersonFile` in shared/proto), how many are on their way at once, so that a crowd
 * does not fill a thin connection, and after how many milliseconds one holds nobody else up any more. They are asked for in this order. */
const KINDS: Record<FileKind, { field: string; most: number; atOnce: number; slow: number }> = {
  mount: { field: 'mountFile', most: 4_096, atOnce: Infinity, slow: 1_500 },
  avatar: { field: 'avatarFile', most: 65_536, atOnce: 4, slow: 3_000 },
};
const EVERY = Object.keys(KINDS) as FileKind[];
/** How long one that could not be had is left alone the first time. It is twice as long each time, up to the second. */
const AGAIN_MS = 10_000, AGAIN_MOST_MS = 320_000;
/** How many bytes are kept of files that nobody around has, whose people may come back, and what each counts for beside its own. */
const KEPT_BYTES = 4 * 1024 * 1024, NAME_BYTES = 64;

interface Said { text: string; name: string; length: number }

/** What a statement says of a file: its name in hex and its length, as `<name>:<length>`. */
export const fileText = (name: string, length: number): string => `${name}:${length}`;

/** The name and the length in such a text, or undefined for anything else: so is one that is too long for its kind. */
export function readFileText(kind: FileKind, text: unknown): Said | undefined {
  const [said, name, length] = typeof text === 'string' ? (/^([0-9a-f]{64}):([1-9][0-9]{0,4})$/.exec(text) ?? []) : [];
  return said && Number(length) <= KINDS[kind].most ? { text: said, name, length: Number(length) } : undefined;
}

/** The file that somebody around says they have. */
interface Named extends Said {
  /** When they were asked for it, while it is on its way. */
  asked?: number;
  /** How often it could not be had of them, and until when they are not asked again. */
  missed: number;
  rests: number;
  /** The one they had before, until this one is here or cannot be had. */
  before?: Uint8Array;
}

export class ClientPersonFiles extends System<{ changed: [kind: FileKind, peer: string] }> {
  /** The person's own. */
  readonly #own: Partial<Record<FileKind, { text: string; bytes: Uint8Array }>> = {};
  /** What the people around say they have, by peer. */
  readonly #named: Record<FileKind, Map<string, Named>> = { mount: new Map(), avatar: new Map() };
  /** The files that have come, by what a statement says of them, the one that was last heard of at the end: one that several have is here once. */
  readonly #files = new Map<string, Uint8Array>();

  start(): void {
    const { network } = this.world;
    // A statement is replaced as a whole, so one without a file takes it back.
    network.on('peerAbout', (peer, statement) => {
      let said: Record<string, unknown> | undefined;
      try { said = JSON.parse(new TextDecoder().decode(statement)) ?? undefined; } catch { /* Withdrawn. */ }
      for (const kind of EVERY) this.#names(kind, peer, readFileText(kind, said?.[KINDS[kind].field]));
    });
    network.on('peerLeft', (peer) => { for (const kind of EVERY) this.#names(kind, peer); });
    network.on('personFile', (from, name, bytes) => {
      // Whoever else was asked for the same is not waited for any more.
      const text = fileText(name, bytes.length);
      for (const kind of EVERY) for (const [peer, file] of this.#named[kind]) {
        if (file.text === text && file.asked !== undefined && peer !== from) network.wantPersonFile(kind, peer);
      }
      this.take(name, bytes);
    });
    network.on('personFileMissed', (peer, name) => {
      for (const kind of EVERY) {
        const file = this.#named[kind].get(peer);
        if (file?.name !== name || file.asked === undefined) continue;
        file.asked = undefined;
        file.rests = performance.now() + Math.min(AGAIN_MS * 2 ** file.missed++, AGAIN_MOST_MS);
        if (!file.before) continue;
        file.before = undefined;
        this.emit('changed', kind, peer);
      }
    });
  }

  update(): void {
    const now = performance.now();
    for (const kind of EVERY) this.#ask(kind, now);
  }

  /** Asks the next ones for their files: who has let nobody down first, and of those the nearest. */
  #ask(kind: FileKind, now: number): void {
    const named = this.#named[kind], { atOnce, slow } = KINDS[kind], coming = new Set<string>();
    for (const { text, asked } of named.values()) if (asked !== undefined && now - asked < slow) coming.add(text);
    if (coming.size >= atOnce) return;
    // Whoever has the same as somebody else is not asked for it as well.
    const waiting = [...named].filter(([, { text, asked, rests }]) => asked === undefined && rests <= now && !coming.has(text) && !this.find(text));
    if (!waiting.length) return;
    const { people } = this.world.entities, here = this.world.graphics.rig.position;
    const metres = new Map(waiting.map(([peer]) => [peer, people.get(peer)?.root.position.distanceTo(here) ?? Infinity]));
    waiting.sort(([one, a], [other, b]) => a.missed - b.missed || metres.get(one)! - metres.get(other)!);
    for (const [peer, file] of waiting) {
      if (coming.size >= atOnce) return;
      if (coming.has(file.text)) continue;
      coming.add(file.text);
      file.asked = now;
      this.world.network.wantPersonFile(kind, peer, file);
    }
  }

  /** The person's own file of this kind from now on, or none any more. Returns what their statement is to say of it: nothing if there is none, it is too long,
   * or the network has not begun. */
  set(kind: FileKind, bytes?: Uint8Array): string | undefined {
    const before = this.#own[kind], name = this.world.network.setPersonFile(kind, bytes), text = name && bytes && fileText(name, bytes.length);
    this.#own[kind] = text ? { text, bytes } : undefined;
    // Somebody else may have it.
    if (before && before.text !== text) this.#keep(before.text, before.bytes);
    return text;
  }

  /** What the person at `peer` says of their file, or undefined if they have none. */
  said(kind: FileKind, peer: string): string | undefined {
    return this.#named[kind].get(peer)?.text;
  }

  /** The file of the person at `peer`, or the one before while it is on its way. Undefined if they have none, or none has come. */
  of(kind: FileKind, peer: string): Uint8Array | undefined {
    const file = this.#named[kind].get(peer);
    return file && (this.find(file.text) ?? file.before);
  }

  /** Whether the file of the person at `peer` could not be had of them, and has not come from anybody since. */
  missed(kind: FileKind, peer: string): boolean {
    const file = this.#named[kind].get(peer);
    return !!file?.missed && !this.find(file.text);
  }

  /** The file that a statement says so, if it is here. Whoever has the same as this person has it from here. */
  find(text: string): Uint8Array | undefined {
    return this.#files.get(text) ?? EVERY.map((kind) => this.#own[kind]).find((own) => own?.text === text)?.bytes;
  }

  /** Takes the file of this name, for all who say it. Returns what a statement says of it. */
  take(name: string, bytes: Uint8Array): string {
    const text = fileText(name, bytes.length), theirs = EVERY.flatMap((kind) => [...this.#named[kind]].filter(([, file]) => file.text === text).map(([peer, file]) => ({ kind, peer, file })));
    this.#keep(text, bytes);
    for (const { file } of theirs) file.asked = file.before = undefined;
    for (const { kind, peer } of theirs) this.emit('changed', kind, peer);
    return text;
  }

  /** The person at `peer` has this file from now on, or none. */
  #names(kind: FileKind, peer: string, file?: Said): void {
    const named = this.#named[kind], before = named.get(peer);
    if (before?.text === file?.text) return;
    const had = this.of(kind, peer);
    if (file) named.set(peer, { ...file, missed: 0, rests: 0, before: had });
    else named.delete(peer);
    if (before?.asked !== undefined) this.world.network.wantPersonFile(kind, peer);
    const kept = file && this.#files.get(file.text);
    if (kept) this.#keep(file.text, kept);
    else this.#trim();
    if (had !== this.of(kind, peer)) this.emit('changed', kind, peer);
  }

  #keep(text: string, bytes: Uint8Array): void {
    this.#files.delete(text);
    this.#files.set(text, bytes);
    this.#trim();
  }

  /** Lets go of the files that were heard of the longest ago, of those that nobody around has. */
  #trim(): void {
    const had = new Set(EVERY.flatMap((kind) => [...this.#named[kind].values()].map(({ text }) => text)));
    let bytes = 0;
    for (const [text, file] of [...this.#files].reverse()) if (!had.has(text) && (bytes += file.length + NAME_BYTES) > KEPT_BYTES) this.#files.delete(text);
  }
}

declare module '../World' {
  interface Systems {
    personFiles: ClientPersonFiles;
  }
}
