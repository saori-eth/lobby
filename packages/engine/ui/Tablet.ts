import type { World } from '../World';
import { AvatarPanel } from './AvatarPanel';
import { EmotePanel } from './EmotePanel';
import { MountPanel } from './MountPanel';
import { OwnBlockPanel } from './OwnBlockPanel';
import { VoicePanel } from './VoicePanel';
import { PeoplePanel } from './PeoplePanel';
import { ChatBox } from './ChatBox';
import { HeldTablet } from './HeldTablet';
import { BLOCK_DISTANCE, PEOPLE_DISTANCE } from '../extras/world/streetDistance';
import { release } from '../wasm/mv_client_web';

const get = (id: string) => document.getElementById(id)!;
const input = (id: string) => get(id) as HTMLInputElement;
const touch = () => document.body.classList.contains('touch');

export function read(key: string): string | null {
  try { return localStorage.getItem('lobby.' + key); } catch { return null; }
}

export function save(key: string, value: string): void {
  try { localStorage.setItem('lobby.' + key, value); } catch { /* Session only. */ }
}

const desktop = [
  ['Look', 'Click, then move the mouse'], ['Move', 'W A S D or arrows'], ['Run', 'Shift'],
  ['Jump / rise', 'Space'], ['Ride (fly in a block)', 'F'], ['Crouch / descend', 'C'],
  ['Camera', 'V or scroll'], ['Block action', 'E'], ['Emotes', 'Hold G, aim and release'], ['Open / close tablet', 'Tab'],
  ['Navigate tablet', '↑ ↓ and Enter'], ['Chat', 'Enter, then Enter to send'],
  ['Diagnostics', 'I'], ['Release mouse', 'Esc'], ['Leave a block', 'Home → Leave block'],
];
const mobile = [
  ['Move', 'Left stick'], ['Run', 'Push farther'], ['Look', 'Drag'], ['Jump / rise', 'A'],
  ['Ride (fly in a block)', 'Double-tap A'], ['Camera', 'Pinch'], ['Emotes', 'Hold the smile and drag'],
  ['Leave a block', 'Home → Leave block'], ['Chat', 'Speech button, top right'],
];

export class Tablet {
  readonly dialog = get('holder') as HTMLDialogElement;
  readonly held: HeldTablet;
  readonly #launcher = get('launcher');
  readonly #pages = this.dialog.querySelectorAll<HTMLElement>('.pages');
  #audio?: (level: number) => void;
  #resumeLock = false;
  #voice?: VoicePanel;
  #avatar?: AvatarPanel;
  #mount?: MountPanel;
  #emotes?: EmotePanel;
  #own?: OwnBlockPanel;
  #people?: PeoplePanel;
  #chat?: ChatBox;

  constructor(readonly world: World, replay: () => void) {
    this.held = new HeldTablet(world, this.dialog, get('face'));
    for (const tab of this.dialog.querySelectorAll('#home, nav button, .pages button')) {
      tab.addEventListener('click', () => this.#select(tab.getAttribute('aria-controls')!));
    }
    get('tablet').addEventListener('click', () => this.open());
    get('close').addEventListener('click', () => this.close());
    // Both ends of the press: a drag that begins on the tablet and slips off its edge leaves it open.
    let beside = false;
    const misses = (event: Event) => !(event.target as Element).closest('#face');
    this.dialog.addEventListener('pointerdown', event => { beside = misses(event); });
    this.dialog.addEventListener('click', event => {
      if (beside && misses(event)) this.close();
    });
    this.dialog.addEventListener('cancel', event => {
      event.preventDefault();
      this.close();
    });
    window.addEventListener('keydown', this.#key, true);
    get('replay').addEventListener('click', () => {
      this.close();
      replay();
    });
    // The page's own way out of a block, which no program has a say in.
    get('leave-block').addEventListener('click', () => {
      this.world.interiors.leave();
      this.close();
    });
    get('share').addEventListener('click', () => void this.#share());
    const safe = new URLSearchParams(location.search).has('safemode');
    if (safe) {
      get('safe').querySelector('span')!.textContent = 'Leave safe mode';
      get('safe').querySelector('small')!.textContent = 'Reload with block programs';
    }
    get('safe').addEventListener('click', () => this.#reload('safemode', !safe));
    get('clear').addEventListener('click', () => {
      get('confirm').hidden = false;
      get('clear').hidden = true;
      get('cancel').focus();
    });
    get('cancel').addEventListener('click', () => {
      this.#reset();
      get('clear').focus();
    });
    get('forget').addEventListener('click', () => this.#reload('forget', true));

    const percent = (slider: HTMLInputElement) => {
      const show = () => { get(slider.id + '-value').textContent = slider.value + '%'; };
      slider.addEventListener('input', show);
      show();
    };
    const speed = input('speed');
    speed.value = read('speed') ?? '100';
    percent(speed);
    world.controls.sensitivity = speed.valueAsNumber / 100;
    speed.oninput = () => {
      world.controls.sensitivity = speed.valueAsNumber / 100;
      save('speed', speed.value);
    };
    const volume = input('volume');
    volume.value = read('volume') ?? '100';
    percent(volume);
    volume.oninput = () => {
      this.#audio?.(volume.valueAsNumber / 100);
      save('volume', volume.value);
    };
    // How far off people and what they ride are seen.
    const distance = input('distance');
    distance.min = String(PEOPLE_DISTANCE.min);
    distance.max = String(PEOPLE_DISTANCE.max);
    const see = (metres: number | null) => {
      world.crowd.see(metres);
      distance.value = String(world.crowd.end);
      get('distance-value').textContent = `${world.crowd.end} m`;
    };
    see(Number(read('distance')) || null);
    distance.oninput = () => {
      see(distance.valueAsNumber);
      save('distance', String(world.crowd.end));
    };
    // How far off blocks have all of their detail.
    const blocks = input('block-distance');
    blocks.min = String(BLOCK_DISTANCE.min);
    blocks.max = String(BLOCK_DISTANCE.max);
    const build = (metres: number | null) => {
      world.buildings.see(metres);
      blocks.value = String(world.buildings.distance);
      get('block-distance-value').textContent = `${world.buildings.distance} m`;
    };
    build(Number(read('block-distance')) || null);
    blocks.oninput = () => {
      build(blocks.valueAsNumber);
      save('block-distance', String(world.buildings.distance));
    };
    // Only draw the boxes of blocks when the person has turned them on.
    const outlines = this.dialog.querySelectorAll('button[data-outlines]');
    const outline = (on: boolean) => {
      world.graphics.blockOutlines = on;
      for (const option of outlines) option.setAttribute('aria-pressed', String((option.getAttribute('data-outlines') === 'on') === on));
    };
    outline(read('outlines') === 'on');
    for (const option of outlines) option.addEventListener('click', () => {
      const value = option.getAttribute('data-outlines')!;
      outline(value === 'on');
      save('outlines', value);
    });
    const choices = this.dialog.querySelectorAll('button[data-quality]');
    const choose = (value: string | null) => {
      const quality = value === 'low' || value === 'high' ? value : 'auto';
      world.graphics.setQuality(quality);
      for (const option of choices) option.setAttribute('aria-pressed', String(option.getAttribute('data-quality') === quality));
    };
    choose(read('quality'));
    for (const option of choices) option.addEventListener('click', () => {
      const quality = option.getAttribute('data-quality')!;
      choose(quality);
      save('quality', quality);
    });
  }

  start(): void {
    // Which release this page is (docs/versions.md), as the network's module says once it has loaded.
    void this.world.network.loaded.then(() => {
      const line = get('release');
      line.textContent = `Release ${release()}`;
      line.hidden = false;
    }, () => {});
    // A page of tests may run without an account or chat, as without placing.
    if (this.world.account) this.#people = new PeoplePanel(this.world, () => this.close(), () => this.#account());
    if (this.world.chat) this.#chat = new ChatBox(this.world, () => this.dialog.open, () => {
      this.open();
      if (this.dialog.open) this.#account();
    });
    if (this.world.avatars) this.#avatar = new AvatarPanel(this.world);
    if (this.world.emotes) this.#emotes = new EmotePanel(this.world);
    if (this.world.mounts) this.#mount = new MountPanel(this.world);
    if (this.world.ownBlock?.possible) this.#own = new OwnBlockPanel(this.world, () => this.close(false));
    if (!this.world.voice) return;
    this.#voice = new VoicePanel(this.world, () => {
      this.open();
      if (!this.dialog.open) return;
      this.#select('settings');
      get('mic-setting').scrollIntoView({ block: 'nearest' });
    });
  }

  draw(): void {
    this.#voice?.draw();
    this.#chat?.draw();
    if (this.dialog.open && !this.world.graphics.hidden) this.held.draw();
  }

  /** The owner of the master gain can attach at any time. */
  audio(set?: (level: number) => void): void {
    this.#audio = set;
    input('volume').disabled = !set;
    get('sound-note').hidden = !!set;
    set?.(input('volume').valueAsNumber / 100);
  }

  readonly #key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const toggle = event.key === 'Tab' && !event.shiftKey;
    if (this.dialog.open) {
      if (toggle || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) this.close();
      } else if (!this.#launcher.hidden && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const icons = [...this.#launcher.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
        const index = icons.findIndex(item => item === document.activeElement);
        const next = event.key === 'ArrowRight' ? index + 1 : (index < 0 ? -1 : index - 1);
        icons[(next + icons.length) % icons.length]?.focus();
      } else if (!(event.target instanceof HTMLSelectElement) && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        // Leave Left/Right to sliders and Shift+Tab to the browser.
        event.preventDefault();
        const items = [...this.dialog.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled')]
          .filter(item => item.getClientRects().length);
        const index = items.findIndex(item => item === document.activeElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        items[(index + step + items.length) % items.length]?.focus();
      }
      return;
    }
    if (toggle && (document.activeElement === document.body || document.pointerLockElement)) {
      event.preventDefault();
      if (!event.repeat) this.open();
    }
  };

  open(): void {
    if (this.dialog.open || document.body.classList.contains('loading')) return;
    this.#chat?.close(false);
    this.#chat?.closeCard();
    this.#resumeLock = !!document.pointerLockElement;
    this.#select('launcher');
    get('speed-label').textContent = touch() ? 'Look speed' : 'Mouse speed';
    get('bindings').replaceChildren(...(touch() ? mobile : desktop).flatMap(([action, keys]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = action;
      dd.textContent = keys;
      return [dt, dd];
    }));
    this.held.raise();
    get('close').focus({ preventScroll: true });
  }

  close(resume = true): void {
    if (!this.dialog.open) return;
    // The browser may otherwise keep focus on a hidden button until the next frame.
    this.dialog.querySelector<HTMLElement>(':focus')?.blur();
    this.held.lower();
    get('tablet').blur();
    const canvas = this.world.graphics.renderer.domElement;
    if (resume && this.#resumeLock) {
      (canvas.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
    }
  }

  /** Opens the app where a guest makes an account. */
  #account(): void {
    this.#select('account');
    if (!this.world.account.me) get('new-name').focus({ preventScroll: true });
  }

  #select(page: string): void {
    const fromLauncher = this.#launcher.contains(document.activeElement);
    this.#reset();
    const tab = this.dialog.querySelector(`.pages [aria-controls="${page}"]`);
    const app = tab?.parentElement?.dataset.app ?? page;
    for (const group of this.#pages) {
      group.hidden = group.dataset.app !== app;
      for (const button of group.querySelectorAll('button')) {
        if (button === tab) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      }
    }
    const home = page === 'launcher';
    const icon = this.#launcher.querySelector(`[aria-controls="${app}"]`);
    this.#launcher.hidden = !home;
    get('home').hidden = home;
    get('title').textContent = icon?.textContent?.trim() ?? 'Home';
    for (const section of this.dialog.querySelectorAll('section')) section.hidden = section.id !== page;
    this.#mount?.show();
    this.#emotes?.show();
    get(page).scrollTop = 0;
    if (this.dialog.open && (home || fromLauncher)) {
      get(home ? 'close' : 'home').focus({ preventScroll: true });
    }
    this.#people?.draw();
  }

  #reset(): void {
    get('confirm').hidden = true;
    get('clear').hidden = false;
    get('copied').textContent = '';
    get('own-said').textContent = '';
    get('address').hidden = true;
    this.#people?.reset();
  }

  #reload(key: string, enabled: boolean): void {
    const url = this.world.address.current();
    url.searchParams.delete('forget');
    if (enabled) url.searchParams.set(key, '');
    else url.searchParams.delete(key);
    location.replace(url.href);
  }

  async #share(): Promise<void> {
    const url = this.world.address.share();
    try {
      await navigator.clipboard.writeText(url);
      get('copied').textContent = 'Link copied';
    } catch {
      const field = input('address');
      field.value = url;
      field.hidden = false;
      field.select();
    }
  }

  destroy(): void {
    window.removeEventListener('keydown', this.#key, true);
    this.close(false);
    this.#voice?.destroy();
    this.#people?.destroy();
    this.#chat?.destroy();
    this.#own?.destroy();
    this.#avatar?.destroy();
    this.#mount?.destroy();
    this.#emotes?.destroy();
    this.held.destroy();
  }
}
