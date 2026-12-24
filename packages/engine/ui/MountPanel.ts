import type { World } from '../World';
import { MOUNT_BYTES, MOUNT_TRIANGLES, type MountDesign } from '../extras/avatar/MountDesign';
import { mountGuide, mountGuideAlone } from '../extras/avatar/MountGuide';
import { KIT, type KindName } from '../extras/avatar/MountKit';
import { RECIPE_BYTES } from '../extras/avatar/MountRecipe';
import { copyPrompt } from './AvatarPanel';

const get = (id: string) => document.getElementById('mount-' + id)!;
const NAMES = { ...Object.fromEntries(Object.entries(KIT).map(([kind, { name }]) => [kind, name])), own: 'Yours' };
const ask = 'Ask me what I want to ride and how it should feel if I haven\u2019t described it yet. ' +
  'Go through the five stages of the guide below in order. First sculpt it in high detail, show me the pictures, and wait until I say that it looks right. ' +
  'Only then reduce it to shapes, paint those, and mend them until they look like the sculpt. Show me the two beside each other at the end.';

/** What the person rides, in the tablet: one that everybody has, or their own from the folder of their avatar. */
export class MountPanel {
  readonly #off: (() => void)[];
  readonly #live = 'showDirectoryPicker' in globalThis;
  readonly #buttons: [string, HTMLButtonElement][];
  #drawn?: MountDesign;

  constructor(readonly world: World) {
    const { mounts, avatars } = world;
    this.#buttons = Object.entries(NAMES).map(([kind, name]) => {
      const button = document.createElement('button');
      button.textContent = name;
      button.onclick = () => mounts.choose(kind as KindName | 'own');
      return [kind, button];
    });
    get('kinds').replaceChildren(...this.#buttons.map(([, button]) => button));
    const sounds = get('sounds') as HTMLInputElement;
    sounds.checked = mounts.sounds;
    sounds.onchange = () => mounts.hear(sounds.checked);
    const input = get('file') as HTMLInputElement;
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
      const files = [...input.files ?? []];
      input.value = '';
      get('said').textContent = '';
      if (files.length) await mounts.take(files).catch(error => this.#error(error));
    };
    get('copy').onclick = () => void this.#copy();
    this.#off = [mounts.on('changed', () => this.#draw()), avatars.on('changed', () => this.#draw())];
    this.#draw();
  }

  #error(error: unknown): void {
    get('said').textContent = error instanceof Error ? error.message : String(error);
  }

  #copy(): Promise<void> {
    const { folder } = this.world.avatars;
    // The guide goes with it, for the MOUNT.md in there may be from an earlier Lobby.
    return copyPrompt(folder ? 'Make my Lobby mount in my avatar folder ' + JSON.stringify(folder) + '. ' + ask + ' The MOUNT.md in that folder is this guide, or an older one: you need not read it.\n\n' + mountGuide
      : 'Make my Lobby mount: a mount.json and a ride.js for me to import. ' + ask + '\n\n' + mountGuideAlone, get);
  }

  /** Draws the picture of the mount if it is another by now, and only where somebody has this page open. */
  show(): void {
    const { design } = this.world.mounts;
    if (design === this.#drawn || get('preview').closest('section')!.hidden) return;
    this.#drawn = design;
    void this.world.mounts.portraits(design, [Math.PI / 2], 384).then((pictures) => { if (this.#drawn === design) get('preview').replaceChildren(...pictures); });
  }

  #draw(): void {
    const { kind, own, design, lookError, codeError, warning, ready } = this.world.mounts;
    const { folder } = this.world.avatars;
    for (const [name, button] of this.#buttons) {
      button.hidden = name === 'own' && !own;
      button.setAttribute('aria-pressed', String(name === kind));
    }
    get('help').textContent = kind === 'own' ? 'It goes as its ride.js says.' : KIT[kind].help;
    this.show();
    get('folder').textContent = this.#live ? folder ? 'Change folder' : 'Choose folder' : 'Import files';
    get('copy').hidden = this.#live && !folder;
    get('note').textContent = folder
      ? 'mount.json and ride.js are in \u201c' + folder + '\u201d, beside your avatar. You ride each save at once.'
      : this.#live ? 'Your own mount lives in your avatar\u2019s folder. Choose that, or an empty one. Lobby adds mount.json and ride.js and copies a prompt for your coding agent.'
        : 'Copy the prompt to your coding agent, then import the mount.json and ride.js it makes. Live folders need a browser with directory access.';
    const wrong = [lookError && 'mount.json: ' + lookError, codeError && 'ride.js: ' + codeError, warning].filter(Boolean).join('\n');
    get('error').textContent = wrong;
    get('error').hidden = !wrong;
    get('state').hidden = kind !== 'own';
    get('state').textContent = `${design.bytes} / ${design.model ? RECIPE_BYTES : MOUNT_BYTES} bytes \u00b7 ${design.triangles} / ${MOUNT_TRIANGLES} triangles \u00b7 ` +
      (codeError ? 'ride.js stopped' : ready ? 'ride.js runs' : 'ride.js starts when you get on') + (lookError ? ' \u00b7 last good look' : '');
  }

  destroy(): void {
    for (const off of this.#off) off();
  }
}
