// What the person wears, and everybody around. An avatar is a small drawing, which goes with what they say of themselves,
// or a sculpted one (./ClientSculpts): a file of some fifteen thousand bytes, which gets to others by a way of its own.
// Whoever has a file wears that.
//
// Only Wear shares a drawing. A bad save leaves the last good preview and the worn avatar alone.
import { base64 } from '@scure/base';
import { System } from './System';
import { compileAvatar, DESIGN_BYTES, TRIANGLES, unpackAvatar, type Design } from '../extras/avatar/AvatarDesign';
import { AVATAR_FILE_LIMIT, avatarBuilder, avatarGuide, starterAvatar } from '../extras/avatar/AvatarKit';
import { png } from '../extras/avatar/AvatarPortrait';
import { SCULPT_BYTES } from '../extras/sculpt/SculptCode';
import { OpenedFolder } from '../extras/tab/TabFolder';

/** Where the browser keeps what the person wears: a drawing, or the file of a sculpted avatar. */
const KEY = 'lobby.avatar', SCULPT_KEY = 'lobby.avatar.sculpt';
/** What is looked for in a folder. If the first is there, it is what they work on. */
const SCULPT = 'avatar.sculpt', FILE = 'avatar.json';
const STATUS = 'avatar-status.txt';
const views = ['front', 'side', 'back'];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** What has everybody else get the file of this person, and brings those of the people around. A page may have none. */
interface Files {
  set(bytes?: Uint8Array): void;
  of(peer: string): Uint8Array | undefined;
  on(event: 'changed', heard: (peer: string) => void): unknown;
}

export class ClientAvatars extends System<{ changed: [] }> {
  #folder?: OpenedFolder;
  #timer?: ReturnType<typeof setTimeout>;
  #last?: string | null;
  #worn?: Design;
  /** The drawing that each person around says they wear, whether or not they have a file. */
  readonly #said = new Map<string, unknown>();
  draft?: Design;
  error = '';
  warning = '';

  get folder(): string | undefined { return this.#folder?.label; }
  /** The folder itself, which ./ClientMounts has its own files in. */
  get opened(): OpenedFolder | undefined { return this.#folder; }
  get worn(): Design | undefined { return this.#worn; }
  get #files(): Files | undefined { return (this.world as unknown as { avatarFiles?: Files }).avatarFiles; }
  /** Whether others get the files of sculpted avatars, or only see what is drawn in a few hundred bytes. */
  get shares(): boolean { return !!this.#files; }

  start(): void {
    const { network, entities } = this.world;
    // About is replaced as a whole, including when the name or avatar is removed.
    network.on('peerAbout', (peer, statement) => {
      let code: unknown;
      try { code = JSON.parse(new TextDecoder().decode(statement))?.avatar; } catch { /* Withdrawn. */ }
      if (!entities.people.has(peer)) return;
      this.#said.set(peer, code);
      if (!this.#files?.of(peer)) this.#dress(peer);
    });
    network.on('peerLeft', (peer) => { this.#said.delete(peer); });
    this.#files?.on('changed', (peer) => void this.#dress(peer));
    network.on('ready', () => entities.player.avatar?.wear(this.#worn));
    let sculpted: string | null = null;
    try {
      sculpted = localStorage.getItem(SCULPT_KEY);
      this.#worn = sculpted ? undefined : unpackAvatar(localStorage.getItem(KEY));
    } catch { /* Session only. */ }
    if (sculpted) void this.#again(sculpted);
    else if (this.#worn) this.#show();
  }

  /** The person has what they wore the last time, unless they have put on something else before it was there. */
  async #again(kept: string): Promise<void> {
    let design: Design | undefined;
    try { design = await this.world.sculpts.load(base64.decode(kept)); } catch { /* Not a file. */ }
    if (!design || this.#worn) return;
    this.#worn = design;
    this.#show();
  }

  /** Has what they wear be drawn here, and everybody else told of it. */
  #show(): void {
    const { entities, account } = this.world, design = this.#worn;
    this.draft ??= design;
    entities.player.avatar?.wear(design);
    account.setAvatar(design?.sculpt ? undefined : design?.code);
    this.#files?.set(design?.sculpt?.bytes);
    this.emit('changed');
  }

  /** Has somebody wear their file if it is here and any good, and else what they say. */
  async #dress(peer: string): Promise<void> {
    const { people } = this.world.entities, avatar = people.get(peer)?.avatar;
    if (!avatar) return;
    const bytes = this.#files?.of(peer), design = bytes && await this.world.sculpts.load(bytes).catch(() => undefined);
    // They keep what they wear until it is there, and by then they may have left or have another one.
    if (people.get(peer)?.avatar !== avatar || this.#files?.of(peer) !== bytes) return;
    if (design) return avatar.wear(design);
    const code = this.#said.get(peer);
    if (code !== avatar.design?.code) avatar.wear(unpackAvatar(code));
  }

  wear(design?: Design): void {
    this.#worn = design;
    this.warning = '';
    try {
      localStorage.removeItem(design?.sculpt ? KEY : SCULPT_KEY);
      if (design?.sculpt) localStorage.setItem(SCULPT_KEY, base64.encode(design.sculpt.bytes));
      else if (design) localStorage.setItem(KEY, design.code);
      else localStorage.removeItem(KEY);
    } catch {
      this.warning = 'Could not save the choice for next time.';
    }
    this.#show();
  }

  async open(): Promise<void> {
    const picker = globalThis as unknown as { showDirectoryPicker(options: object): Promise<FileSystemDirectoryHandle> };
    const handle = await picker.showDirectoryPicker({ id: 'mv-avatar', mode: 'readwrite' });
    const folder = new OpenedFolder(handle);
    // Never replace a project's instructions or previews when the wrong directory is picked.
    const entries = (handle as FileSystemDirectoryHandle & { keys(): AsyncIterableIterator<string> }).keys();
    const existing = !(await entries.next()).done;
    if (existing && !(await folder.look(FILE)) && !(await folder.look(SCULPT))) throw new Error('Choose an empty folder or one containing avatar.json or avatar.sculpt.');
    if (!existing) {
      await folder.write(FILE, starterAvatar);
      await folder.write('build.mjs', avatarBuilder);
    } else if (!(await folder.look(STATUS))) {
      for (const view of views) {
        if (await folder.look(`preview-${view}.png`)) throw new Error('Choose a separate avatar folder so your pictures stay intact.');
      }
    }
    for (const path of ['AGENTS.md', 'CLAUDE.md']) {
      if (!(await folder.look(path))) await folder.write(path, avatarGuide);
    }
    this.disconnect();
    this.#folder = folder;
    await this.#check(folder);
  }

  disconnect(): void {
    clearTimeout(this.#timer);
    this.#folder = undefined;
    this.#last = undefined;
    this.draft = this.#worn;
    this.error = this.warning = '';
    this.emit('changed');
  }

  async importFile(file: File): Promise<void> {
    if (file.size > SCULPT_BYTES) throw new Error('avatar.sculpt must be at most 64 KiB.');
    const bytes = new Uint8Array(await file.arrayBuffer()), sculpted = !/^\s*[[{]/.test(new TextDecoder().decode(bytes.subarray(0, 64)));
    if (!sculpted && file.size > AVATAR_FILE_LIMIT) throw new Error('avatar.json must be at most 32 KiB.');
    const design = sculpted ? await this.#sculpted(bytes) : compileAvatar(JSON.parse(new TextDecoder().decode(bytes)));
    this.disconnect();
    this.draft = design;
    this.emit('changed');
  }

  async #sculpted(bytes: Uint8Array): Promise<Design> {
    const design = await this.world.sculpts.load(bytes);
    if (!design) throw new Error('avatar.sculpt cannot be read. Make it again with the avatar kit.');
    return design;
  }

  async #check(folder: OpenedFolder): Promise<void> {
    try {
      const sculpted = await folder.look(SCULPT), read = await folder.read(sculpted ? SCULPT : FILE, sculpted ? SCULPT_BYTES : AVATAR_FILE_LIMIT);
      if (folder !== this.#folder) return;
      const text = 'bytes' in read ? sculpted ? `${sculpted.modified} ${sculpted.length}` : new TextDecoder().decode(read.bytes) : undefined;
      if ((text ?? null) === this.#last) return;
      this.#last = text ?? null;
      this.error = this.warning = '';
      let design = this.draft;
      try {
        if (!('bytes' in read)) throw new Error(sculpted ? 'Cannot read avatar.sculpt. Check access and the 64 KiB file limit.' : 'Cannot read avatar.json. Check access and the 32 KiB file limit.');
        design = sculpted ? await this.#sculpted(read.bytes) : compileAvatar(JSON.parse(text!));
        if (folder !== this.#folder) return;
        this.draft = design;
      } catch (error) {
        this.error = message(error);
      }
      this.emit('changed');
      if (!this.error && design) {
        for (const [i, view] of views.entries()) {
          const bytes = await png(await this.world.sculpts.picture(design, i * Math.PI / 2, 384));
          if (folder !== this.#folder) return;
          await folder.write(`preview-${view}.png`, bytes);
        }
      }
      if (folder === this.#folder) {
        const report = this.error ? 'REJECTED\n' + this.error : `OK\n${design!.triangles} / ${TRIANGLES} triangles, ${design!.bytes} / ${sculpted ? SCULPT_BYTES : DESIGN_BYTES} packed bytes`;
        await folder.write(STATUS, report + '\n' + new Date().toISOString() + '\n');
      }
    } catch (error) {
      if (folder !== this.#folder) return;
      this.warning = 'Reopen the folder to resume feedback. ' + message(error);
      this.emit('changed');
    } finally {
      if (folder === this.#folder) this.#timer = setTimeout(() => void this.#check(folder), 1200);
    }
  }

  destroy(): void {
    clearTimeout(this.#timer);
    this.#folder = undefined;
  }
}

declare module '../World' {
  interface Systems {
    avatars: ClientAvatars;
  }
}
