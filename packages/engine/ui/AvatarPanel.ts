import type { World } from '../World';
import { avatarPrompt } from '../extras/avatar/AvatarSteps';

const get = (id: string) => document.getElementById('avatar-' + id)!;
/** Copies a prompt for the person's coding agent, or has them copy it from the panel's own `message`. */
export async function copyPrompt(text: string, get: (id: string) => HTMLElement, copied = 'Prompt copied. Paste it into your coding agent with your description.'): Promise<void> {
  const field = get('message') as HTMLTextAreaElement;
  field.value = text;
  field.hidden = true;
  try {
    await navigator.clipboard.writeText(text);
    get('said').textContent = copied;
  } catch {
    field.hidden = false;
    field.select();
    get('said').textContent = 'Copy the selected prompt for your coding agent.';
  }
}

/** The tablet's page of what the person looks like: their avatar, the folder their agent makes it in, and what to tell the agent. */
export class AvatarPanel {
  readonly #off: (() => void)[];
  readonly #live = 'showDirectoryPicker' in globalThis;
  #angle = 0;
  /** How many pictures were asked for. Only the last of them is shown. */
  #asked = 0;

  constructor(readonly world: World) {
    const { avatars, userFolder } = world;
    const input = get('file') as HTMLInputElement;
    get('tab').hidden = false;
    get('folder').onclick = async () => {
      get('said').textContent = '';
      if (!this.#live) return input.click();
      try {
        await userFolder.open();
        await avatars.looked;
        get('said').textContent = 'The folder is ready. Open it in your coding agent and paste the prompt.';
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
    // A press on the picture shows them from the next side.
    get('preview').onclick = () => {
      this.#angle = (this.#angle + 1) % 4;
      this.#draw();
    };
    get('copy').onclick = () => void copyPrompt(avatarPrompt(userFolder.folder), get, 'Prompt copied. Paste it into your coding agent and say who you want to be.');
    this.#off = [avatars.on('changed', () => {
      get('said').textContent = '';
      this.#draw();
    }), userFolder.on('misplaced', () => this.#draw())];
    this.#draw();
  }

  #error(error: unknown): void {
    get('said').textContent = error instanceof Error ? error.message : String(error);
  }

  #draw(): void {
    const { draft, worn, error, warning } = this.world.avatars, { folder } = this.world.userFolder;
    const wearing = !!draft && draft.code === worn?.code;
    get('folder').classList.toggle('primary', !draft);
    get('folder').textContent = this.#live ? folder ? 'Change folder' : 'Choose folder' : 'Import avatar';
    // Where the browser opens no folder, the agent makes a file to import.
    get('copy').hidden = this.#live && !folder;
    get('wear').hidden = !draft || wearing || !!error;
    get('error').textContent = [error || warning, this.world.userFolder.misplaced('avatar')].filter(Boolean).join(' ');
    get('error').hidden = !get('error').textContent;
    const image = get('preview');
    image.hidden = !draft;
    if (draft) image.setAttribute('aria-label', `${wearing ? 'Wearing' : 'Preview'} · ${draft.sculpt ? 'sculpted' : draft.body} · ${draft.triangles} triangles`);
    image.classList.toggle('sculpted', !!draft?.sculpt);
    const asked = ++this.#asked;
    if (draft) void this.world.sculpts.picture(draft, this.#angle * Math.PI / 2, draft.sculpt ? 512 : 256).then((picture) => { if (asked === this.#asked) image.replaceChildren(picture); });
  }

  destroy(): void {
    for (const off of this.#off) off();
  }
}
