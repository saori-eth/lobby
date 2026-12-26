import type { OpenedFolder } from '../tab/TabFolder';
import { loadEmotes, MAX_CLIP, MAX_SOURCE, type Emote } from './EmoteDesign';
import { starterEmotes, stock, defaults } from './EmoteKit';
import { contactSheet } from './EmotePreview';
import { png } from './AvatarPortrait';
import type { Design } from './AvatarDesign';

const KEY = 'lobby.emotes';
const FILE = 'emotes.js';
const said = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Slots are one-based in the author's file. A manual choice of a stock motion can override a custom slot. */
export class EmoteLibrary {
  custom = new Map<number, Emote>();
  choices = defaults.map(() => 0);
  error = '';
  warning = '';
  #source = starterEmotes;
  #packed = '[]';
  #folder?: OpenedFolder;
  #timer?: ReturnType<typeof setTimeout>;
  #revision = 0;

  readonly changed: () => void;
  readonly design: () => Design | undefined;

  constructor(changed: () => void, design: () => Design | undefined) {
    this.changed = changed;
    this.design = design;
    try {
      const { source, packed, choices } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      if (typeof source !== 'string' || source.length > MAX_SOURCE || typeof packed !== 'string') return;
      this.custom = loadEmotes(packed);
      this.#packed = packed;
      this.#source = source;
      if (Array.isArray(choices) && choices.length === defaults.length && choices.every(n => Number.isInteger(n) && n >= 0 && n <= stock.length)) {
        this.choices = choices;
      }
    } catch { /* Use the original wheel. */ }
  }

  get clips(): Emote[] {
    return this.choices.map((choice, i) => stock[choice - 1] ?? this.custom.get(i + 1) ?? defaults[i]);
  }

  choose(index: number, choice: number): void {
    this.choices[index] = choice;
    this.#save();
  }

  #save(): void {
    this.warning = '';
    try {
      localStorage.setItem(KEY, JSON.stringify({ source: this.#source, packed: this.#packed, choices: this.choices }));
    } catch { this.warning = 'Could not save your emotes for next time.'; }
    this.changed();
  }

  async importFile(file: File): Promise<void> {
    if (file.size > MAX_SOURCE) throw Error('emotes.js must fit in 32 KiB.');
    await this.#compile(await file.text());
  }

  async #compile(source: string): Promise<void> {
    const revision = ++this.#revision;
    try {
      const packed = source === starterEmotes ? '[]' : await (await import('../../sandbox/rides')).bake(source);
      if (revision !== this.#revision) return;
      const custom = loadEmotes(packed);
      for (const slot of custom.keys()) this.choices[slot - 1] = 0;
      this.custom = custom;
      this.#source = source;
      this.#packed = packed;
      this.error = '';
      this.#save();
    } catch (error) {
      if (revision !== this.#revision) return;
      this.error = said(error);
      this.changed();
    }
  }

  follow(folder?: OpenedFolder): void {
    if (folder === this.#folder) return;
    this.close();
    this.#folder = folder;
    this.error = this.warning = '';
    this.changed();
    if (folder) void this.#check(folder);
  }

  close(): void {
    this.#revision++;
    clearTimeout(this.#timer);
    this.#folder = undefined;
  }

  async #check(folder: OpenedFolder, previous?: string | null): Promise<void> {
    let last = previous;
    try {
      if (previous === undefined && !(await folder.look(FILE))) await folder.write(FILE, this.#source);
      const file = await folder.read(FILE, MAX_SOURCE);
      if (this.#folder !== folder) return;
      if (!('bytes' in file)) {
        this.error = 'Cannot read emotes.js. Check folder access and the 32 KiB limit.';
        if (last !== null) {
          this.changed();
          await folder.write('emotes-status.txt', 'REJECTED\n' + this.error + '\n' + new Date().toISOString() + '\n');
          last = null;
        }
        return;
      }
      last = new TextDecoder().decode(file.bytes);
      if (last !== previous) {
        if (last !== this.#source || this.error) await this.#compile(last);
        if (this.#folder !== folder) return;
        const lines = this.error ? ['REJECTED', this.error] : ['OK', ...this.clips.map((clip, i) =>
          (i + 1) + ' ' + clip.name + ' · ' + (clip.bytes ? clip.bytes.length + ' / ' + MAX_CLIP + ' bytes' : 'built in'))];
        if (!this.error) {
          const image = await png(contactSheet(this.clips, this.design()));
          if (this.#folder !== folder) return;
          await folder.write('emotes-preview.png', image);
        }
        await folder.write('emotes-status.txt', [...lines, new Date().toISOString(), ''].join('\n'));
      }
    } catch (error) {
      if (folder !== this.#folder) return;
      this.warning = said(error);
      this.changed();
    } finally {
      if (folder === this.#folder) this.#timer = setTimeout(() => void this.#check(folder, last), 1200);
    }
  }
}
