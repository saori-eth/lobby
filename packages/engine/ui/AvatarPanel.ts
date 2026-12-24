import type { World } from '../World';
import { DESIGN_BYTES, TRIANGLES } from '../extras/avatar/AvatarDesign';
import { SCULPT_BYTES } from '../extras/sculpt/SculptCode';
import { avatarFormat, avatarWorkflow } from '../extras/avatar/AvatarKit';

const get = (id: string) => document.getElementById('avatar-' + id)!;
const prompt = 'Read AGENTS.md and build my Lobby avatar in avatar.json. ' +
  'Ask me what I want to look like if I haven’t described it yet. ' +
  'Use the format below if the folder guide is older. Any style suggestions in an older guide are optional.';

/** Copies a prompt for the person's coding agent, or has them copy it from the panel's own `message`. */
export async function copyPrompt(text: string, get: (id: string) => HTMLElement): Promise<void> {
  const field = get('message') as HTMLTextAreaElement;
  field.value = text;
  field.hidden = true;
  try {
    await navigator.clipboard.writeText(text);
    get('said').textContent = 'Prompt copied. Paste it into your coding agent with your description.';
  } catch {
    field.hidden = false;
    field.select();
    get('said').textContent = 'Copy the selected prompt for your coding agent.';
  }
}

export class AvatarPanel {
  readonly #off: () => void;
  readonly #live = 'showDirectoryPicker' in globalThis;
  #angle = 0;
  /** How many pictures were asked for. Only the last of them is shown. */
  #asked = 0;

  constructor(readonly world: World) {
    const avatars = world.avatars;
    const input = get('file') as HTMLInputElement;
    get('tab').hidden = false;
    get('folder').onclick = async () => {
      get('said').textContent = '';
      if (!this.#live) return input.click();
      try {
        await avatars.open();
        await this.#copy();
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) this.#error(error);
      }
    };
    input.onchange = async () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) await avatars.importFile(file).catch(error => this.#error(error));
    };
    get('wear').onclick = () => {
      if (!avatars.draft || avatars.error) return;
      avatars.wear(avatars.draft);
      get('said').textContent = document.body.classList.contains('touch') ? 'Wearing this avatar. Pinch to zoom out.' : 'Wearing this avatar. Use V for third person.';
    };
    get('reset').onclick = () => {
      avatars.wear();
      get('said').textContent = 'Back to the default avatar.';
    };
    get('disconnect').onclick = () => {
      avatars.disconnect();
      get('said').textContent = '';
      get('message').hidden = true;
    };
    get('turn').onclick = () => {
      this.#angle = (this.#angle + 1) % 4;
      this.#draw();
    };
    get('copy').onclick = () => void this.#copy();
    this.#off = avatars.on('changed', () => {
      get('said').textContent = '';
      this.#draw();
    });
    this.#draw();
  }

  #error(error: unknown): void {
    get('said').textContent = error instanceof Error ? error.message : String(error);
  }

  async #copy(): Promise<void> {
    const folder = this.world.avatars.folder;
    const text = folder ? 'Work in my Lobby avatar folder ' + JSON.stringify(folder) + '. ' + prompt + '\n\n' + avatarWorkflow + '\n\n' + avatarFormat
      : 'Create avatar.json for me to import into Lobby. Use my description or ask for one.\n\n' + avatarFormat;
    await copyPrompt(text, get);
  }

  #draw(): void {
    const { folder, draft, worn, error, warning } = this.world.avatars;
    const wearing = !!draft && draft.code === worn?.code;
    get('folder').classList.toggle('primary', !draft);
    get('folder').textContent = this.#live ? folder ? 'Change folder' : 'Choose folder' : 'Import avatar.json';
    get('note').textContent = folder
      ? 'Open “' + folder + '” in your coding agent. Each save updates this private preview.'
      : this.#live ? 'Choose an empty folder or reopen your avatar folder. Lobby adds a starter and copies a prompt for your coding agent.'
        : 'Copy the prompt to your coding agent, then import the avatar.json it makes. Live folders need a browser with directory access.';
    get('copy').hidden = this.#live && !folder;
    get('disconnect').hidden = !folder;
    get('reset').hidden = !worn;
    get('turn').hidden = !draft;
    get('wear').hidden = !draft || wearing || !!error;
    const state = wearing ? 'Wearing' : error ? 'Last good preview' : 'Preview';
    get('state').textContent = draft ? state + ' · ' + draft.body + ' · ' + draft.triangles + ' / ' + TRIANGLES +
      ' triangles · ' + draft.bytes.toLocaleString('en') + ' / ' + (draft.sculpt ? SCULPT_BYTES : DESIGN_BYTES).toLocaleString('en') + ' bytes' : 'Default avatar';
    get('error').textContent = error || warning;
    get('error').hidden = !error && !warning;
    const image = get('preview');
    image.hidden = !draft;
    const asked = ++this.#asked;
    if (draft) void this.world.sculpts.picture(draft, this.#angle * Math.PI / 2, draft.sculpt ? 512 : 256).then((picture) => { if (asked === this.#asked) image.replaceChildren(picture); });
  }

  destroy(): void {
    this.#off();
  }
}
