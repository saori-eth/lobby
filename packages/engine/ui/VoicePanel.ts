import { Vector3 } from 'three';
import type { World } from '../World';
import { identityTint } from '../extras/world/tint';
import { land } from '../extras/world/relief';
import type { VoiceStatus } from '../systems/ClientVoice';

const get = (id: string) => document.getElementById(id)!;

function text(node: Element, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

/** The controls of voice: the microphone, who hears it, and who is near. What they do is ClientVoice's. */
export class VoicePanel {
  readonly #quick = get('quick-mic');
  readonly #button = get('mic') as HTMLButtonElement;
  readonly #stop = get('mic-stop');
  readonly #level = get('mic-level');
  readonly #rows = new Map<string, HTMLLIElement>();
  readonly #speakers = new Map<string, HTMLElement>();
  readonly #point = new Vector3();
  readonly #unsubscribe: () => void;
  #last?: VoiceStatus;
  #state: VoiceStatus['mic'] = 'off';

  constructor(readonly world: World, show: () => void) {
    const voice = world.voice;
    const tab = document.querySelector<HTMLButtonElement>('button[aria-controls=voices]')!;
    this.#unsubscribe = voice.on('status', status => {
      if (!this.#last) {
        const gain = world.audio.voice?.gain;
        if (gain) world.hud.volume(level => { gain.value = level; });
      }
      // Many snapshots change only the input level. Leave focus and the
      // accessibility tree alone until the listener or speaker list changes.
      const last = this.#last;
      if (last?.mic !== status.mic || last.listeners !== status.listeners) this.#render(status.mic, status.listeners);
      this.#meter(status.level);
      if (last?.people.length !== status.people.length || status.people.some((person, index) => {
        const old = last.people[index];
        return old.id !== person.id || old.identity !== person.identity || old.muted !== person.muted
          || old.talking !== person.talking || old.state !== person.state;
      })) this.#people(status.people);
      this.#last = status;
    });
    tab.hidden = this.#quick.hidden = false;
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
      if (['open', 'muted', 'asking'].includes(this.#state)) this.#button.click();
      else show();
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
    get('mic-input').classList.toggle('live', mic === 'open');
    const quick = this.#quick;
    const badge = quick.querySelector('span')!;
    const active = mic === 'open' || mic === 'muted' || mic === 'asking';
    badge.hidden = !active;
    text(badge, active ? summary : '');
    quick.dataset.mic = mic;
    quick.title = active ? label : 'Voice';
    quick.setAttribute('aria-label', active ? label + ', ' + summary : 'Open voice controls');
    quick.setAttribute('aria-haspopup', active ? 'false' : 'dialog');
  }

  #people(people: VoiceStatus['people']): void {
    const present = new Set(people.map(person => person.id));
    for (const [id, row] of this.#rows) {
      if (present.has(id)) continue;
      row.remove();
      this.#rows.delete(id);
      this.#speakers.get(id)?.remove();
      this.#speakers.delete(id);
    }
    for (const { id, identity, muted, talking, state } of people) {
      let row = this.#rows.get(id);
      if (!row) {
        row = document.createElement('li');
        const button = document.createElement('button');
        button.onclick = () => this.world.voice.setMuted(id, button.getAttribute('aria-pressed') !== 'true');
        row.append(document.createElement('i'), document.createElement('bdi'), document.createElement('small'), button);
        get('voice-list').append(row);
        this.#rows.set(id, row);
      }
      const key = identity ?? id;
      const who = key.slice(0, 8);
      text(row.querySelector('bdi')!, who);
      row.querySelector('i')!.style.background = '#' + identityTint(key).toString(16).padStart(6, '0');
      row.classList.toggle('talking', talking);
      text(row.querySelector('small')!, talking ? 'Talking' : '');
      const button = row.querySelector('button')!;
      const label = { failed: 'Unavailable', ready: muted ? 'Unmute' : 'Mute' }[state];
      button.disabled = state !== 'ready';
      button.setAttribute('aria-pressed', String(muted));
      button.setAttribute('aria-label', label + ' ' + who);
      text(button, label);
      if (talking && !muted && !this.#speakers.has(id)) {
        const template = get('speaking') as HTMLTemplateElement;
        const mark = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
        this.#speakers.set(id, mark);
        get('speakers').append(mark);
      } else if (!talking || muted) {
        this.#speakers.get(id)?.remove();
        this.#speakers.delete(id);
      }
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
    this.#people([]);
    window.removeEventListener('keydown', this.#mute, true);
  }
}
