import { Vector3 } from 'three';
import type { World } from '../World';
import { land } from '../extras/world/relief';
import type { VoiceStatus } from '../systems/ClientVoice';

const get = (id: string) => document.getElementById(id)!;

function text(node: Element, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

/**
 * The controls of voice: the button in the corner, which turns the microphone on and mutes it, the microphone's row in the
 * settings, which says why there is none and lets go of it, and the mark over whoever talks. What they do is ClientVoice's.
 * Who is near is muted among the tablet's friends (./PeoplePanel) and from their name in the chat (./ChatBox).
 */
export class VoicePanel {
  readonly #quick = get('quick-mic');
  readonly #button = get('mic') as HTMLButtonElement;
  readonly #stop = get('mic-stop');
  readonly #level = get('mic-level');
  readonly #speakers = new Map<string, HTMLElement>();
  readonly #point = new Vector3();
  readonly #unsubscribe: () => void;
  #last?: VoiceStatus;
  #state: VoiceStatus['mic'] = 'off';

  /** `show` opens the settings, where it says why there is no microphone. */
  constructor(readonly world: World, show: () => void) {
    const voice = world.voice;
    this.#unsubscribe = voice.on('status', status => {
      if (!this.#last) {
        const gain = world.audio.voice?.gain;
        if (gain) world.hud.volume(level => { gain.value = level; });
      }
      // Many snapshots change only the input level. Leave focus and the
      // accessibility tree alone until the listeners or speakers change.
      const last = this.#last;
      if (last?.mic !== status.mic || last.listeners !== status.listeners) this.#render(status.mic, status.listeners);
      this.#meter(status.level);
      this.#mark(new Set(status.people.filter(({ talking, muted }) => talking && !muted).map(({ id }) => id)));
      this.#last = status;
    });
    this.#quick.hidden = get('mic-setting').hidden = get('voice-note').hidden = false;
    // Without sound there is no voice, and nothing more is heard of it.
    this.#render(world.audio.context ? 'off' : 'unsupported');
    this.#button.onclick = () => {
      if (this.#state === 'asking') voice.stopMic();
      else if (this.#state === 'open' || this.#state === 'muted') voice.muteSelf(this.#state === 'open');
      else void voice.startMic();
    };
    this.#stop.onclick = voice.stopMic;
    this.#quick.onclick = () => {
      this.#quick.blur();
      if (['denied', 'unsupported', 'left'].includes(this.#state)) show();
      else this.#button.click();
    };
    window.addEventListener('keydown', this.#mute, true);
  }

  // A locked pointer cannot reach the mic. A key can silence it, never open it.
  readonly #mute = (event: KeyboardEvent) => {
    if (event.code !== 'KeyM' || event.altKey || event.metaKey || event.ctrlKey || event.repeat
        || this.#state !== 'open' || (event.target as Element)?.closest?.('input:not([type=range]), textarea, [contenteditable]')) return;
    event.preventDefault();
    this.world.voice.muteSelf(true);
  };

  #meter(level: number): void {
    const value = Math.round(100 * level);
    if (this.#level.getAttribute('aria-valuenow') === String(value)) return;
    this.#level.setAttribute('aria-valuenow', String(value));
    this.#level.querySelector('i')!.style.transform = 'scaleX(' + value / 100 + ')';
  }

  #render(mic: VoiceStatus['mic'], listeners = 0): void {
    this.#state = mic;
    const label = {
      off: 'Turn on mic', denied: 'Try again', asking: 'Cancel',
      open: 'Mute mic', muted: 'Unmute mic', unsupported: 'Mic unavailable', left: 'Disconnected',
    }[mic];
    const summary = {
      off: 'Microphone off', asking: 'Waiting for permission', denied: 'Microphone unavailable',
      open: listeners + ' can hear you', muted: 'Microphone muted',
      unsupported: this.world.audio.context ? 'Listen only' : 'Microphone unavailable', left: 'Voice disconnected',
    }[mic];
    const note = mic === 'denied' ? 'Check your microphone and browser permissions, then try again.'
      : mic === 'unsupported' ? 'Microphone capture is unavailable in this browser.'
      : mic === 'left' ? 'Reload Lobby to reconnect.'
      : 'Up to 8 people near you can listen, through a node that keeps your address from them. Press M to mute.';
    text(get('mic-status'), summary);
    text(get('voice-note'), note);
    text(this.#button, label);
    this.#button.disabled = mic === 'unsupported' || mic === 'left';
    this.#stop.hidden = mic !== 'open' && mic !== 'muted';
    get('mic-setting').classList.toggle('live', mic === 'open');
    const quick = this.#quick;
    const badge = quick.querySelector('span')!;
    badge.hidden = mic === 'off' || mic === 'unsupported';
    text(badge, badge.hidden ? '' : summary);
    quick.dataset.mic = mic;
    quick.title = mic === 'denied' ? 'Why there is no microphone' : label;
    quick.setAttribute('aria-label', mic === 'off' ? label : quick.title + ', ' + summary);
  }

  /** Has a mark over each of these, who talk, and over nobody else. */
  #mark(talking: Set<string>): void {
    for (const [id, mark] of this.#speakers) {
      if (talking.has(id)) continue;
      mark.remove();
      this.#speakers.delete(id);
    }
    for (const id of talking) {
      if (this.#speakers.has(id)) continue;
      const mark = (get('speaking') as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement;
      this.#speakers.set(id, mark);
      get('speakers').append(mark);
    }
  }

  draw(): void {
    const { entities: { people }, graphics } = this.world;
    for (const [id, mark] of this.#speakers) {
      const avatar = people.get(id)?.drawn();
      if (!avatar) {
        mark.hidden = true;
        continue;
      }
      const point = this.#point.copy(avatar.head.position);
      point.y += .38;
      if (!this.world.interiors.drawn) point.y += land.rise(point.x, point.z, avatar.position.y);
      point.project(graphics.view);
      const hidden = Math.abs(point.z) > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1;
      if (mark.hidden !== hidden) mark.hidden = hidden;
      if (hidden) continue;
      mark.style.transform = `translate(${(1 + point.x) * innerWidth / 2}px, ${(1 - point.y) * innerHeight / 2}px) translate(-50%, -100%)`;
    }
  }

  destroy(): void {
    this.#unsubscribe();
    this.#mark(new Set());
    window.removeEventListener('keydown', this.#mute, true);
  }
}
