// The folder of the person's computer that has all they make of themselves with a coding agent: their avatar, mount and
// emotes, each in a folder of its own (../extras/tab/UserFolder). They choose it in the tablet, at any of the three, and
// ./ClientAvatars, ./ClientMounts and ./ClientEmotes each follow the one that is theirs for as long as it is open.
import { System } from './System';
import { OpenedFolder } from '../extras/tab/TabFolder';
import { misplaced, userFolder, type Part, type UserFolder } from '../extras/tab/UserFolder';

/** How often it is looked for files that lie in the wrong place, in milliseconds. */
const LOOK_MS = 2400;

/** `changed`: another folder is open, or none. `misplaced`: other files than before lie in the wrong place. */
export class ClientUserFolder extends System<{ changed: []; misplaced: [] }> {
  opened?: UserFolder;
  #misplaced: Awaited<ReturnType<typeof misplaced>> = {};
  #timer?: ReturnType<typeof setTimeout>;

  /** What the person called it, if one is open. */
  get folder(): string | undefined { return this.opened?.name; }

  /** Has the person choose a folder. If it cannot be the one it says why, and the one that is open stays. */
  async open(): Promise<void> {
    const picker = globalThis as unknown as { showDirectoryPicker(options: object): Promise<FileSystemDirectoryHandle> };
    this.#follow(await userFolder(new OpenedFolder(await picker.showDirectoryPicker({ id: 'mv-user', mode: 'readwrite' }))));
  }

  close(): void {
    if (this.opened) this.#follow();
  }

  #follow(folder?: UserFolder): void {
    clearTimeout(this.#timer);
    this.opened = folder;
    this.#misplaced = {};
    this.emit('changed');
    if (folder) void this.#look(folder);
  }

  async #look(folder: UserFolder): Promise<void> {
    const found = await misplaced(folder);
    if (folder !== this.opened) return;
    if (JSON.stringify(found) !== JSON.stringify(this.#misplaced)) {
      this.#misplaced = found;
      this.emit('misplaced');
    }
    this.#timer = setTimeout(() => void this.#look(folder), LOOK_MS);
  }

  /** What to tell the person if files of this part lie at the top of the folder, or nothing. */
  misplaced(part: Part): string {
    const files = this.#misplaced[part], { folder } = this;
    if (!files) return '';
    return `Lobby does not see ${files.join(' and ')} at the top of \u201c${folder}\u201d. Have your agent read AGENTS.md there and move ${files.length > 1 ? 'them' : 'it'} into \u201c${folder}/${part}\u201d.`;
  }

  destroy(): void {
    clearTimeout(this.#timer);
    this.opened = undefined;
  }
}

declare module '../World' {
  interface Systems {
    userFolder: ClientUserFolder;
  }
}
