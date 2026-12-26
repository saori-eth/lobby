import { System } from './System';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import { EmoteWheel } from '../ui/EmoteWheel';
import { EmoteLibrary } from '../extras/avatar/EmoteLibrary';
import { unpackEmote, type Emote } from '../extras/avatar/EmoteDesign';
import { stock } from '../extras/avatar/EmoteKit';
import type { Avatar } from '../extras/avatar/Avatar';

function perform(avatar: Avatar, clip?: Emote, age = 0): void {
  if (!clip || (!clip.loop && age >= clip.duration)) return avatar.play(null);
  avatar.play((pose, { time }) => clip.animate(pose, clip.loop ? (time + age) % clip.duration : Math.min(time + age, clip.duration)),
    clip.loop ? Infinity : clip.duration - age);
}

export class ClientEmotes extends System<{ changed: [] }> {
  library!: EmoteLibrary;
  #wheel!: EmoteWheel;
  readonly #events = new AbortController();
  readonly #cache = new WeakMap<Avatar, Map<number, Emote>>();
  #playing?: Emote;
  #until = 0;
  #finger?: number;

  init(): void {
    this.library = new EmoteLibrary(() => this.emit('changed'), () => this.world.avatars.worn);
    this.#wheel = new EmoteWheel();
  }

  start(): void {
    const { network, entities, controls, userFolder } = this.world;
    userFolder.on('changed', () => this.library.follow(userFolder.opened?.parts.emotes));
    network.on('peerEmote', (peer, id, age, bytes) => {
      const avatar = entities.people.get(peer)?.avatar;
      if (!avatar) return;
      if (id < 9 || id > 16) return perform(avatar, stock.find(clip => clip.id === id), age);
      const cache = this.#cache.get(avatar) ?? new Map<number, Emote>();
      if (bytes.length) {
        cache.delete(id);
        try { cache.set(id, unpackEmote(bytes)); } catch { /* Ignore malformed replacements. */ }
        this.#cache.set(avatar, cache);
      }
      perform(avatar, cache.get(id), age);
    });
    controls.bind({
      priority: ControlPriorities.PLAYER,
      onKeyDown: (code, held) => {
        if (code !== 'KeyG' || !this.#available()) return false;
        if (!held && !this.open) this.#show();
        // A program that doesn't steer still receives its raw keys.
        return !document.body.classList.contains('inside');
      },
      onKeyUp: code => { if (code === 'KeyG' && this.#finger === undefined) this.#release(); },
      onWheel: () => this.open,
      onPointerMove: (dx, dy) => {
        if (!this.open) return false;
        this.#wheel.move(dx, dy);
        return true;
      },
    });
    controls.on('back', this.#cancel);
    controls.on('cleared', this.#cancel);
    const options = { signal: this.#events.signal };
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement) this.#cancel();
    }, options);
    document.addEventListener('pointermove', event => {
      if (this.open && !document.pointerLockElement && this.#finger === undefined) {
        this.#wheel.aim(event.clientX - innerWidth / 2, event.clientY - innerHeight / 2, true);
      }
    }, options);
    const button = document.getElementById('emote-pad')!;
    let x = 0, y = 0;
    button.addEventListener('pointerdown', e => {
      if (this.open || !this.#available()) return;
      this.#finger = e.pointerId;
      x = e.clientX;
      y = e.clientY;
      button.setPointerCapture(e.pointerId);
      this.#show();
    }, options);
    button.addEventListener('pointermove', e => {
      if (e.pointerId === this.#finger) this.#wheel.aim(e.clientX - x, e.clientY - y);
    }, options);
    button.addEventListener('pointerup', e => { if (e.pointerId === this.#finger) this.#release(); }, options);
    button.addEventListener('pointercancel', e => { if (e.pointerId === this.#finger) this.#cancel(); }, options);
    button.addEventListener('lostpointercapture', e => { if (e.pointerId === this.#finger) this.#cancel(); }, options);
  }

  get open(): boolean { return !this.#wheel.element.hidden; }

  #available(): boolean {
    const { entities, interiors, mounts, placing, pointer } = this.world;
    return !!entities.player.avatar && !entities.player.grip && !interiors.steering && !mounts.riding &&
      !placing.active && !pointer.cursor && !document.querySelector('dialog[open],input:focus,textarea:focus');
  }

  #show(): void { this.#wheel.show(this.library.clips, this.#playing); }

  #cancel = (): void => {
    this.#finger = undefined;
    this.#wheel.element.hidden = true;
  };

  #release(): void {
    if (!this.open) return;
    const at = this.#wheel.selected;
    this.#cancel();
    if (at >= 0 && this.#available()) this.play(this.library.clips[at], at);
  }

  play(clip: Emote, at = 0): void {
    if (!this.#available()) return;
    if (clip.loop && this.#playing === clip) return this.stop();
    this.#playing = clip;
    this.#until = clip.loop ? Infinity : this.world.time + clip.duration;
    perform(this.world.entities.player.avatar!, clip);
    this.world.network.setEmote(clip.id ?? 9 + at, clip.bytes);
  }

  stop(): void {
    if (!this.#playing) return;
    this.#playing = undefined;
    this.world.entities.player.avatar?.play(null);
    this.world.network.setEmote(0);
  }

  update(): void {
    if (this.open) {
      if (!this.#available()) this.#cancel();
      else this.#wheel.animate(this.world.time);
    }
    if (!this.#playing) return;
    const { controls: { input }, time, entities, mounts, interiors } = this.world;
    if (time >= this.#until || entities.player.grip || mounts.riding || interiors.steering ||
      (this.#playing.fullBody && (input.x || input.z || input.lift))) this.stop();
  }

  destroy(): void {
    this.#events.abort();
    this.#wheel?.element.remove();
    this.library?.close();
  }
}

declare module '../World' {
  interface Systems { emotes: ClientEmotes }
}
