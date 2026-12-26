import type { World } from '../World';
import { DESIGN_BYTES, TRIANGLES } from '../extras/avatar/AvatarDesign';
import { SCULPT_BYTES } from '../extras/sculpt/SculptCode';
import { avatarFormat, avatarWorkflow } from '../extras/avatar/AvatarKit';
import { avatarSteps, stepPrompt } from '../extras/avatar/AvatarSteps';

const get = (id: string) => document.getElementById('avatar-' + id)!;
/** Where the browser keeps how far they are with their own, and how they described it. */
const STEP = 'lobby.avatar.step', WHO = 'lobby.avatar.who';
const kept = (key: string): string => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } };
const keep = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* This visit only. */ } };
/** What makes a drawing, the other way to an avatar. */
const prompt = 'Read the AGENTS.md in it and draw my Lobby avatar in avatar.json, as a drawing and not as a sculpture. ' +
  'Ask me what I want to look like if I haven’t described it yet. ' +
  'Use the format below if the folder guide is older. Any style suggestions in an older guide are optional.';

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

export class AvatarPanel {
  readonly #off: (() => void)[];
  readonly #live = 'showDirectoryPicker' in globalThis;
  #angle = 0;
  #step = Math.min(avatarSteps.length - 1, Math.max(0, Number(kept(STEP)) || 0));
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
        get('said').textContent = 'The folder is ready. Open it in your coding agent, and copy the prompt of the first step.';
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
      userFolder.close();
      get('said').textContent = '';
      get('message').hidden = true;
    };
    get('turn').onclick = () => {
      this.#angle = (this.#angle + 1) % 4;
      this.#draw();
    };
    get('quick').onclick = () => void this.#drawing();
    get('copy').onclick = () => void copyPrompt(stepPrompt(this.#step, userFolder.folder, who.value), get, 'Prompt copied. Paste it into your coding agent.');
    get('fix').onclick = () => void copyPrompt(avatarSteps[this.#step].fix, get, 'Copied. Paste it into your coding agent, and say in the gap what is wrong.');
    get('next').onclick = () => this.#go(this.#step + 1);
    const who = get('who') as HTMLTextAreaElement;
    who.value = kept(WHO);
    who.oninput = () => keep(WHO, who.value);
    get('steps').replaceChildren(...avatarSteps.map(({ title }, i) => {
      const button = document.createElement('button');
      button.textContent = String(i + 1);
      button.title = title;
      button.setAttribute('aria-label', `Step ${i + 1}: ${title}`);
      button.onclick = () => this.#go(i);
      return button;
    }));
    this.#go(this.#step);
    this.#off = [avatars.on('changed', () => {
      get('said').textContent = '';
      this.#draw();
    }), userFolder.on('misplaced', () => this.#draw())];
    this.#draw();
  }

  #error(error: unknown): void {
    get('said').textContent = error instanceof Error ? error.message : String(error);
  }

  /** Shows one of the steps to an avatar of their own. */
  #go(step: number): void {
    const { title, see } = avatarSteps[(this.#step = step)];
    keep(STEP, String(step));
    for (const [i, button] of [...get('steps').children].entries()) button.setAttribute('aria-pressed', String(i === step));
    get('step').textContent = title;
    get('see').textContent = 'You should get: ' + see[0].toLowerCase() + see.slice(1);
    get('next').hidden = step === avatarSteps.length - 1;
    get('said').textContent = '';
    get('message').hidden = true;
  }

  async #drawing(): Promise<void> {
    const { folder } = this.world.userFolder;
    const text = folder ? 'Work in the folder "avatar" of my Lobby folder ' + JSON.stringify(folder) + '. ' + prompt + '\n\n' + avatarWorkflow + '\n\n' + avatarFormat
      : 'Create avatar.json for me to import into Lobby. Use my description or ask for one.\n\n' + avatarFormat;
    await copyPrompt(text, get);
  }

  #draw(): void {
    const { draft, worn, error, warning } = this.world.avatars, { folder } = this.world.userFolder;
    const wearing = !!draft && draft.code === worn?.code;
    get('folder').classList.toggle('primary', !draft);
    get('folder').textContent = this.#live ? folder ? 'Change folder' : 'Choose folder' : 'Import avatar.sculpt';
    get('note').textContent = folder
      ? 'Your coding agent works in “' + folder + '/avatar”. What it saves there shows up here, and only you see it.'
      : 'Your coding agent sculpts it, cuts it down and paints it, in five steps. ' + (this.#live ? 'Choose an empty folder for all you make, such as “user”, or the one you have.'
        : 'Import the avatar.sculpt that it makes. This browser cannot look into a folder.');
    get('disconnect').hidden = !folder;
    get('reset').hidden = !worn;
    get('turn').hidden = !draft;
    get('wear').hidden = !draft || wearing || !!error;
    const state = wearing ? 'Wearing' : error ? 'Last good preview' : 'Preview', kind = draft?.sculpt ? 'sculpted' : draft?.body;
    get('state').textContent = draft ? state + ' · ' + kind + ' · ' + draft.triangles + ' / ' + TRIANGLES +
      ' triangles · ' + draft.bytes.toLocaleString('en') + ' / ' + (draft.sculpt ? SCULPT_BYTES : DESIGN_BYTES).toLocaleString('en') + ' bytes' : 'Default avatar';
    get('error').textContent = [error || warning, this.world.userFolder.misplaced('avatar')].filter(Boolean).join(' ');
    get('error').hidden = !get('error').textContent;
    const image = get('preview');
    image.hidden = !draft;
    image.classList.toggle('sculpted', !!draft?.sculpt);
    const asked = ++this.#asked;
    if (draft) void this.world.sculpts.picture(draft, this.#angle * Math.PI / 2, draft.sculpt ? 512 : 256).then((picture) => { if (asked === this.#asked) image.replaceChildren(picture); });
  }

  destroy(): void {
    for (const off of this.#off) off();
  }
}
