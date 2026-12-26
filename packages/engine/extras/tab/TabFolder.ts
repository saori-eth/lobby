// A folder of the person's computer that they opened for the page, for what they build with an agent and the page
// shows at once: their avatar, mount and emotes (./UserFolder says what is where). The agent writes files there, and the
// page looks at them, and writes down there what became of them.

/** What a look at a file says without reading it, or null if there is none. */
type Look = { modified: number; length: number } | null;
/** Why a file cannot be had. */
type Unusable = { kind: 'not-found' | 'not-a-file' | 'permission-denied' | 'unreadable' } | { kind: 'too-long'; length: number };
type Found = { look: Look; bytes: Uint8Array } | { look: Look; unusable: Unusable };

/** Why a file of an opened folder cannot be had, from what the browser threw. */
function unusable(error: unknown): Unusable {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotFoundError') return { kind: 'not-found' };
  if (name === 'TypeMismatchError') return { kind: 'not-a-file' };
  return { kind: name === 'NotAllowedError' ? 'permission-denied' : 'unreadable' };
}

/** A folder opened with `showDirectoryPicker`. The browser follows no link out of it, and gives plain files alone. */
export class OpenedFolder {
  readonly label: string;
  readonly handle: FileSystemDirectoryHandle;

  constructor(handle: FileSystemDirectoryHandle) {
    this.handle = handle;
    this.label = handle.name;
  }

  async #file(path: string): Promise<File> {
    const parts = path.split('/');
    let folder = this.handle;
    for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
    return (await folder.getFileHandle(parts[parts.length - 1]!)).getFile();
  }

  async look(path: string): Promise<Look> {
    try {
      const file = await this.#file(path);
      return { modified: file.lastModified, length: file.size };
    } catch {
      return null;
    }
  }

  async read(path: string, limit: number): Promise<Found> {
    let look: Look = null;
    try {
      const file = await this.#file(path);
      look = { modified: file.lastModified, length: file.size };
      if (file.size > limit) return { look, unusable: { kind: 'too-long', length: file.size } };
      return { look, bytes: new Uint8Array(await file.arrayBuffer()) };
    } catch (error) {
      return { look, unusable: unusable(error) };
    }
  }

  /** Whether nothing is in it. */
  async empty(): Promise<boolean> {
    const entries = (this.handle as FileSystemDirectoryHandle & { keys(): AsyncIterableIterator<string> }).keys();
    return !!(await entries.next()).done;
  }

  /** A folder in this one, which is made if there is none. */
  async folder(name: string): Promise<OpenedFolder> {
    return new OpenedFolder(await this.handle.getDirectoryHandle(name, { create: true }));
  }

  /** Takes a file away from the top of the folder. */
  async remove(path: string): Promise<void> {
    await this.handle.removeEntry(path);
  }

  /** Writes a file at the top of the folder. It fails if the browser or the person refuses. */
  async write(path: string, bytes: Uint8Array | string): Promise<void> {
    const out = await (await this.handle.getFileHandle(path, { create: true })).createWritable();
    await out.write(bytes as FileSystemWriteChunkType);
    await out.close();
  }
}
