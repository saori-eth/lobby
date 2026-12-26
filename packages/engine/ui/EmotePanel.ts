import type { World } from '../World';
import { emoteGuide, stock } from '../extras/avatar/EmoteKit';
import { MAX_CLIP } from '../extras/avatar/EmoteDesign';
import { preview } from '../extras/avatar/EmotePreview';
import { drawIcon, emoteIcon } from './EmoteWheel';
import { copyPrompt } from './AvatarPanel';

const get = (id: string) => document.getElementById('emote-' + id)!;

export class EmotePanel {
  readonly #off: (() => void)[];
  readonly #choice = get('choice') as HTMLSelectElement;
  #index = 0;
  #frame = 0;

  constructor(readonly world: World) {
    const { avatars, emotes, userFolder } = world;
    const input = get('file') as HTMLInputElement;
    const error = (e: unknown) => {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      get('said').textContent = e instanceof Error ? e.message : String(e);
    };
    get('folder').hidden = !('showDirectoryPicker' in globalThis);
    get('folder').onclick = () => void userFolder.open().catch(error);
    get('import').onclick = () => input.click();
    input.onchange = () => {
      const file = input.files?.[0];
      input.value = '';
      get('said').textContent = '';
      if (file) void emotes.library.importFile(file).catch(error);
    };
    get('copy').onclick = () => void copyPrompt((userFolder.folder
      ? 'Edit emotes.js in the folder "emotes" of my Lobby folder ' + JSON.stringify(userFolder.folder) + '. '
      : 'Create emotes.js for me to import into Lobby. ') + 'Ask what gestures I want if I have not described them.\n\n' + emoteGuide, get);
    this.#choice.onchange = () => emotes.library.choose(this.#index, Number(this.#choice.value));
    this.#off = [emotes.on('changed', () => this.show()), avatars.on('changed', () => this.show()), userFolder.on('misplaced', () => this.show())];
  }

  show(): void {
    cancelAnimationFrame(this.#frame);
    if (get('slots').closest('section')!.hidden) return;
    const { library } = this.world.emotes, { folder } = this.world.userFolder;
    const clips = library.clips, selected = clips[this.#index];
    const custom = library.custom.get(this.#index + 1);
    this.#choice.replaceChildren(new Option(custom?.name ?? 'Default', '0'), ...stock.map((clip, i) => new Option(clip.name, String(i + 1))));
    this.#choice.value = String(library.choices[this.#index]);
    get('slots').replaceChildren(...clips.map((clip, i) => {
      const button = document.createElement('button'), name = document.createElement('span'), icon = emoteIcon();
      name.textContent = clip.name;
      drawIcon(icon, clip);
      button.append(icon, name);
      button.setAttribute('aria-label', 'Slot ' + (i + 1) + ', ' + clip.name);
      button.setAttribute('aria-pressed', String(i === this.#index));
      button.onclick = () => {
        this.#index = i;
        this.show();
        get('slots').closest('section')!.scrollTop = 0;
        get('slots').querySelector<HTMLButtonElement>('[aria-pressed=true]')!.focus({ preventScroll: true });
      };
      return button;
    }));
    get('name').textContent = selected.name;
    get('budget').textContent = (selected.bytes ? selected.bytes.length + ' / ' + MAX_CLIP + ' bytes' : 'Built in') +
      ' · ' + selected.duration + 's' + (selected.loop ? ' · Loop' : '');
    get('folder').textContent = folder ? 'Change folder' : 'Choose folder';
    get('note').textContent = folder ? 'Watching emotes.js in “' + folder + '/emotes”. Each good save updates your wheel.' :
      'Make custom motions in emotes.js. Import a file or edit it live in your Lobby folder. Only played motions are shared.';
    get('error').textContent = [library.error, library.warning, this.world.userFolder.misplaced('emotes')].filter(Boolean).join(' ');
    get('error').hidden = !get('error').textContent;
    const canvas = get('preview') as HTMLCanvasElement;
    const start = performance.now();
    let last = -Infinity;
    const draw = (time: number) => {
      if (!canvas.closest('dialog')?.open || canvas.closest('section')!.hidden) return;
      if (time - last >= 50) {
        preview(canvas, selected, ((time - start) / 1000) % selected.duration, this.world.avatars.worn);
        last = time;
      }
      this.#frame = requestAnimationFrame(draw);
    };
    draw(start);
  }

  destroy(): void {
    cancelAnimationFrame(this.#frame);
    for (const off of this.#off) off();
  }
}
