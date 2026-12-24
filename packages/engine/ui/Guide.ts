import type { World } from '../World';
import { read, save } from './Tablet';

// The caller chooses the nearest eligible action and clears it on removal or
// leaving range. A button must not survive a change of visit.
export interface BlockAction {
  host: string;
  label: string;
  trigger(): void;
}

export class Guide {
  readonly #button = document.getElementById('action')!;
  readonly #hint = document.getElementById('hint')!;
  #current?: BlockAction;
  #look = false;
  #walk = false;
  #jump = false;
  #done = read('tour') === 'done';
  #shown = '';
  #last = 0;
  /** When they got on the aircraft, and when it first left the ground, until they have been told how it is flown. */
  #on = 0;
  #off = 0;
  #told = read('flight') === 'told';

  constructor(readonly world: World) {
    this.#button.addEventListener('click', () => {
      this.#button.blur();
      this.activate(false);
    });
    world.controls.on('looked', () => { this.#look = true; });
  }

  action(action?: BlockAction): void {
    this.#current = action;
    const text = this.#button.querySelector('bdi')!;
    const label = action?.label ?? '';
    text.textContent = typeof label === 'string'
      ? Array.from(label.slice(0, 160).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')).slice(0, 40).join('').trim()
      : '';
    this.#button.hidden = !text.textContent || !action || !this.#eligible(action);
  }

  #eligible(action: BlockAction): boolean {
    const { interiors } = this.world;
    return !interiors.steering && interiors.drawn === action.host;
  }

  activate(held: boolean): boolean {
    const action = this.#current;
    if (this.#button.hidden || !action || !this.#eligible(action)) return false;
    if (!held) action.trigger();
    return true;
  }

  replay(): void {
    this.#look = this.#walk = this.#jump = this.#done = this.#told = false;
    this.#last = 0;
    save('tour', 'started');
    save('flight', '');
  }

  update(): void {
    const { interiors, controls, entities: { player }, mounts, time } = this.world;
    if (this.#current && !this.#eligible(this.#current)) this.action();
    if (this.#fly()) return;
    if (this.#done) return;
    if (interiors.drawn || interiors.steering) {
      this.#show('');
      return;
    }
    if (controls.input.x || controls.input.z) this.#walk = true;
    if (controls.input.lift > 0 && player.body.velocity.y > 0) this.#jump = true;
    const phone = document.body.classList.contains('touch');
    if (!this.#look && !this.#walk) this.#show(phone ? 'Drag to look around' : document.pointerLockElement ? 'Move the mouse to look around' : 'Click to look around');
    else if (!this.#walk) this.#show(phone ? 'Push the stick to move' : 'Move', 'WASD');
    else if (!this.#jump && mounts?.riding) this.#show('');
    else if (!this.#jump) this.#show(phone ? 'Tap A to jump' : 'Jump', 'Space');
    else {
      this.#last ||= time;
      if (time - this.#last < 4) this.#show('Walk into a block to explore');
      else if (time - this.#last < 8) this.#show(phone ? 'Tap the tablet for settings and controls' : 'Open tablet', 'Tab');
      else this.#finish();
    }
  }

  /** How to fly the aircraft that everybody has, for as long as it takes to have tried it. Says whether it is there. */
  #fly(): boolean {
    if (this.#told) return false;
    const { mounts, time, entities: { player } } = this.world;
    if (!mounts?.riding || mounts.kind !== 'aircraft') {
      if (this.#on) this.#show('');
      this.#on = this.#off = 0;
      return false;
    }
    this.#on ||= time;
    if (player.body.position.y > 0.3) this.#off ||= time;
    if ((this.#off && time - this.#off > 12) || time - this.#on > 30) {
      this.#told = true;
      save('flight', 'told');
      this.#show('');
      return false;
    }
    if (document.body.classList.contains('touch')) this.#show('Hold A to climb. The stick flies where you look: look down to come down');
    else this.#show('climbs, C comes down, WASD flies, Shift is faster, F gets off', 'Space');
    return true;
  }

  #finish(): void {
    this.#done = true;
    this.#show('');
    save('tour', 'done');
  }

  #show(message: string, key?: string): void {
    if (this.#shown === message) return;
    this.#shown = message;
    this.#hint.replaceChildren();
    if (key && !document.body.classList.contains('touch')) {
      const cap = document.createElement('kbd');
      cap.textContent = key;
      this.#hint.append(cap, ' ');
    }
    this.#hint.append(message);
  }
}
