// What was said around the person, in the bottom left corner of the page, and over the heads of those who said it
// (../systems/ClientChat).
//
// The box is the latest lines over a bar to write in. Enter goes to the bar when nothing else takes the keys, and Enter
// sends; Escape, or Enter with nothing written, leaves it. While the bar is in use the pointer is free, and it is locked
// again when Enter leaves the bar, as that key is a press of the person's. The list folds away under the button beside
// the bar, which counts what arrives meanwhile. On a touch screen or a narrow window the box waits behind the chat
// button at the top, with a dot when something new was said, and has a way back and a button to send.
//
// A line is headed by the name its sayer had then: the person's own too, so that they see what the others see. Another's
// name is a button, which opens a card of that person over the bar: whom it is by the whole key, and Follow (or the way
// to sign in, which following needs) and Mute, the same as in the tablet's People tab (./PeoplePanel).
//
// A line stands over its sayer's head for a few seconds, where their name is otherwise, rises into place and fades. It
// is the size of something in the world, 0.3 m high for a line, but it is in the page over the picture, so a wall of a
// block between the two hides it only by the test of `#behind`.

import * as THREE from 'three';
import type { World } from '../World';
import type { Line } from '../systems/ClientChat';
import { label } from '../extras/nostr/nostr';
import { land } from '../extras/world/relief';

const get = (id: string) => document.getElementById(id)!;

/** How long a line stands over a head, and how long it takes to come and to go, in seconds; it rises by `RISE` metres meanwhile. */
const SHOW = 5;
const FADE = 0.4;
const RISE = 0.2;
/** A bubble's pixels (apps/web/index.html), in metres: a line of 50 and the 44 round it are 0.3 m. */
const BUBBLE_METRES = 0.3 / (50 + 22 * 2);
/** How far over the eyes the bottom of a bubble is, in metres, and how far away bubbles are seen. */
const BUBBLE_ABOVE = 0.37;
const BUBBLE_WITHIN = 50;
/** How many lines the box keeps, and how many of the page's own refusals. */
const LINES = 60;
const ALERTS = 5;
/** Text longer than this in a link is cut short. */
const LINK_LENGTH = 25;

const ease = (t: number) => 1 - (1 - Math.min(1, t)) ** 3;
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const compact = new Intl.NumberFormat('en', { notation: 'compact' });

interface Bubble {
  element: HTMLElement;
  /** Seconds since the line came. */
  since: number;
}

const OPEN = 'm6 6 4 4 4-4M6 11l4 4 4-4';
const SHUT = 'm6 14 4-4 4 4M6 9l4-4 4 4';

export class ChatBox {
  readonly #box = get('chat');
  readonly #list = get('chat-list');
  readonly #input = get('chat-input') as HTMLInputElement;
  readonly #back = get('chat-back') as HTMLButtonElement;
  readonly #send = get('chat-send') as HTMLButtonElement;
  readonly #toggle = get('chat-toggle') as HTMLButtonElement;
  readonly #badge = get('chat-badge');
  readonly #chevrons = get('chat-chevrons');
  readonly #unreads = get('chat-unreads') as HTMLButtonElement;
  readonly #show = get('chat-open') as HTMLButtonElement;
  readonly #dot = get('chat-dot');
  readonly #card = get('chat-card');
  /** The line whose sayer the card is about, while it is open. */
  #carded?: Line;
  readonly #touch = matchMedia('(pointer: coarse)');
  readonly #narrow = matchMedia('(max-width: 760px)');
  readonly #bubbles = new Map<string, Bubble>();
  readonly #point = new THREE.Vector3();
  readonly #depth = new THREE.Vector3();
  readonly #eye = new THREE.Vector3();
  readonly #off: (() => void)[] = [];
  #embedded = false;
  /** Whether the box is there on the street, and whether its list is unfolded. */
  #displayed = false;
  #unfolded = true;
  /** Lines of others that came while they could not be read, and whether the list is at its newest end. */
  #unread = 0;
  #atBottom = true;
  #relock = false;
  #last = performance.now() / 1000;

  constructor(readonly world: World, readonly tabletOpen: () => boolean, readonly signIn: () => void) {
    document.querySelector<HTMLButtonElement>('[aria-controls=social-chat]')!.hidden = false;
    const { account, follows, network } = world;
    const redraw = () => this.#drawCard();
    this.#off.push(
      world.chat.on('said', (line) => this.#line(line)),
      account.on('changed', redraw),
      account.on('known', redraw),
      follows.on('changed', redraw),
      network.on('peerLeft', redraw),
    );
    this.#card.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.closeCard();
    });
    const outside = (event: PointerEvent) => {
      const target = event.target as Element;
      if (this.#carded && !this.#card.contains(target) && !target.closest?.('.chat-name')) this.closeCard();
    };
    window.addEventListener('pointerdown', outside, true);
    this.#off.push(() => window.removeEventListener('pointerdown', outside, true));
    window.addEventListener('keydown', this.#key, true);
    this.#input.addEventListener('focus', () => this.#typing(true));
    this.#input.addEventListener('blur', () => this.#typing(false));
    this.#input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.close(false);
      }
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      this.#submit();
    });
    this.#back.addEventListener('click', () => {
      this.close(false);
      this.#display(false);
    });
    // Pressed, the button would take the focus from the bar and fold the keyboard away first.
    this.#send.addEventListener('pointerdown', (event) => event.preventDefault());
    this.#send.addEventListener('click', () => this.#submit());
    this.#toggle.addEventListener('click', () => this.#unfold(!this.#unfolded));
    this.#unreads.addEventListener('click', () => this.#toBottom());
    this.#show.addEventListener('click', () => {
      this.#show.blur();
      this.#display(true);
      this.#unfold(true);
    });
    this.#list.addEventListener('scroll', () => {
      // The list runs upwards, so its newest end is at 0 and going back is below it.
      this.#atBottom = this.#list.scrollTop > -8;
      this.#seen();
    });
    const fits = () => this.#display(!this.#touch.matches && !this.#narrow.matches);
    for (const media of [this.#touch, this.#narrow]) {
      media.addEventListener('change', fits);
      this.#off.push(() => media.removeEventListener('change', fits));
    }
    fits();
  }

  /** Whether the bar is being written in. */
  get isOpen(): boolean {
    return document.activeElement === this.#input;
  }

  readonly #key = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || this.isOpen) return;
    const canvas = this.world.graphics.renderer.domElement;
    const free = document.activeElement === document.body || document.activeElement === canvas || !!document.pointerLockElement;
    // Enter puts down a block that is being drawn (../systems/ClientPlacing): it is not for the bar then.
    if (!free || this.tabletOpen() || this.world.interiors.steering || this.world.placing?.active || document.body.classList.contains('loading')) return;
    event.preventDefault();
    event.stopPropagation();
    this.open();
  };

  /** Goes to the bar, with the box there and its list unfolded. */
  open(): void {
    if (this.tabletOpen() || document.body.classList.contains('loading')) return;
    this.closeCard();
    this.#relock = !!document.pointerLockElement;
    if (this.#relock) document.exitPointerLock();
    this.#display(true);
    this.#unfold(true);
    this.#input.focus({ preventScroll: true });
  }

  /** Leaves the bar, and locks the pointer again if `relock` and it was locked when the bar was gone to. */
  close(relock = true): void {
    if (this.isOpen) this.#input.blur();
    if (relock && this.#relock && !this.world.interiors.steering) {
      (this.world.graphics.renderer.domElement.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
    }
    this.#relock = false;
  }

  /** Share the draft, history and person cards with Social, preserving how the street chat was left. */
  embed(on: boolean): void {
    if (this.#embedded === on) return;
    this.closeCard();
    this.#embedded = on;
    if (on) get('social-chat').append(this.#box);
    else get('bubbles').after(this.#box);
    this.#toggle.hidden = on;
    this.#input.placeholder = on ? 'Message nearby' : 'enter...';
    this.#typing(false);
    this.#display(this.#displayed);
    this.#list.hidden = !on && !this.#unfolded;
    if (on) this.#toBottom();
  }

  #submit(): void {
    const text = this.#input.value;
    if (!text.trim()) return this.close();
    const { sent, why } = this.world.chat.say(text);
    if (!sent) {
      if (why) this.#alert(why);
      return;
    }
    this.#input.value = '';
    this.#toBottom();
    if (!this.#embedded) this.close();
  }

  #typing(typing: boolean): void {
    this.#box.classList.toggle('typing', typing);
    this.#send.hidden = !this.#embedded && !(typing && this.#touch.matches);
  }

  #display(displayed: boolean): void {
    this.#displayed = displayed;
    this.#box.hidden = !this.#embedded && !displayed;
    this.#show.hidden = displayed;
    this.#back.hidden = this.#embedded || !this.#touch.matches;
    this.#seen();
  }

  #unfold(unfolded: boolean): void {
    this.#unfolded = unfolded;
    this.#list.hidden = !unfolded;
    this.#toggle.setAttribute('aria-expanded', String(unfolded));
    this.#toggle.setAttribute('aria-label', unfolded ? 'Hide chat' : 'Show chat');
    this.#chevrons.setAttribute('d', unfolded ? OPEN : SHUT);
    if (unfolded) this.#toBottom();
    this.#seen();
  }

  #toBottom(): void {
    this.#list.scrollTo({ top: 0 });
    this.#atBottom = true;
    this.#seen();
  }

  /** Counts what came from others while it could not be read, and clears the count once the newest is in sight. */
  #seen(came = 0): void {
    if ((this.#embedded || (this.#displayed && this.#unfolded)) && this.#atBottom) this.#unread = 0;
    else this.#unread += came;
    const unread = this.#unread;
    this.#badge.hidden = this.#unfolded || unread === 0;
    this.#badge.textContent = compact.format(unread);
    this.#dot.hidden = this.#displayed || unread === 0;
    this.#show.setAttribute('aria-label', unread ? `Show chat, ${unread} unread` : 'Show chat');
    this.#unreads.hidden = !((this.#embedded || this.#unfolded) && !this.#atBottom && unread > 0);
  }

  /** The list runs from the bottom up: what is newest is first. */
  #add(item: HTMLElement): void {
    this.#list.prepend(item);
    while (this.#list.children.length > LINES + ALERTS) this.#list.lastElementChild!.remove();
  }

  #line(line: Line): void {
    const item = document.createElement('div');
    item.className = 'chat-line';
    const bubble = document.createElement('div');
    bubble.className = 'glass chat-bubble';
    const meta = document.createElement('p');
    meta.className = 'chat-meta';
    const who = document.createElement(line.peer === 'local' ? 'span' : 'button');
    who.className = 'chat-name';
    who.textContent = line.who;
    if (who instanceof HTMLButtonElement) {
      who.type = 'button';
      who.title = 'Follow or mute';
      who.setAttribute('aria-haspopup', 'dialog');
      who.addEventListener('click', () => this.#openCard(line));
    }
    const when = document.createElement('span');
    when.className = 'chat-time';
    when.textContent = time(Date.now());
    meta.append(who, when);
    const text = document.createElement('p');
    text.className = 'chat-text';
    text.append(...words(line.text));
    bubble.append(meta, text);
    item.append(bubble);
    this.#add(item);
    this.#seen(line.peer === 'local' ? 0 : 1);
    this.#bubble(line);
  }

  /** Puts the card of a person away. */
  closeCard(): void {
    if (!this.#carded) return;
    const focused = this.#card.contains(document.activeElement);
    this.#carded = undefined;
    this.#card.hidden = true;
    this.#card.replaceChildren();
    if (focused) (document.activeElement as HTMLElement | null)?.blur();
  }

  #openCard(line: Line): void {
    if (this.#carded === line) return this.closeCard();
    this.#carded = line;
    this.#drawCard();
    this.#card.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }

  /** Writes the card again, as what is known of its person stands now, keeping the button that had the focus. */
  #drawCard(): void {
    const line = this.#carded;
    if (!line) return;
    const { account, follows, voice, entities } = this.world;
    const known = account.known(line.peer);
    const pubkey = known?.pubkey ?? line.pubkey;
    const here = entities.people.has(line.peer);
    const name = pubkey ? label(pubkey, known?.name ?? (follows.nameOf(pubkey) || line.name || '')) : line.who;
    const following = !!pubkey && follows.isFollowing(pubkey);
    const focused = this.#card.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;

    const title = document.createElement('p');
    title.className = 'chat-card-name';
    const bdi = document.createElement('bdi');
    bdi.textContent = (following ? '★ ' : '') + name;
    title.append(bdi);
    const note = document.createElement('p');
    note.className = 'chat-card-note';
    note.textContent = !pubkey ? 'A guest: they can be followed once they sign in.'
      : pubkey === account.me?.pubkey ? 'This is you, on another page.'
      : !account.me ? 'Sign in to follow them and find them again later.'
      : following ? 'You follow them.' : 'Follow them to find them again later.';
    const actions = document.createElement('div');
    actions.className = 'chat-card-actions';
    const press = (key: string, text: string, does: () => void, primary = false) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = primary ? 'glass primary' : 'glass';
      button.textContent = text;
      button.dataset.focus = key;
      button.addEventListener('click', does);
      actions.append(button);
      return button;
    };
    if (pubkey && pubkey !== account.me?.pubkey) {
      if (!account.me) {
        press('sign-in', 'Sign in', () => {
          this.closeCard();
          this.signIn();
        }, true);
      } else {
        press('follow', following ? 'Unfollow' : 'Follow', () => void follows.follow(pubkey, !following), !following)
          .setAttribute('aria-label', (following ? 'Unfollow ' : 'Follow ') + name);
      }
    }
    if (here && voice) {
      const muted = voice.isMuted(line.peer);
      press('mute', muted ? 'Unmute' : 'Mute', () => {
        voice.setMuted(line.peer, !muted);
        this.#drawCard();
      }).setAttribute('aria-label', (muted ? 'Unmute ' : 'Mute ') + name);
    }
    press('close', 'Close', () => this.closeCard());
    this.#card.setAttribute('aria-label', name);
    this.#card.replaceChildren(title, note, actions);
    this.#card.hidden = false;
    if (focused) this.#card.querySelector<HTMLElement>(`[data-focus="${focused}"]`)?.focus({ preventScroll: true });
  }

  /** Something only this page says, such as why a line did not go. */
  #alert(text: string): void {
    const item = document.createElement('div');
    item.className = 'glass chat-alert';
    item.setAttribute('role', 'status');
    const said = document.createElement('p');
    said.textContent = text;
    item.append(said);
    this.#add(item);
    for (const old of Array.from(this.#list.querySelectorAll('.chat-alert')).slice(ALERTS)) old.remove();
    if (this.#embedded) this.#toBottom();
    else this.#unfold(true);
  }

  #bubble(line: Line): void {
    let bubble = this.#bubbles.get(line.peer);
    if (!bubble) {
      const element = document.createElement('div');
      element.className = 'bubble';
      element.hidden = true;
      get('bubbles').append(element);
      bubble = { element, since: 0 };
      this.#bubbles.set(line.peer, bubble);
    } else if (bubble.since >= FADE) {
      // A new line starts the time again; one still coming in goes on coming in.
      bubble.since = bubble.since < SHOW ? FADE : 0;
    }
    bubble.element.textContent = line.text;
    const person = this.world.entities.people.get(line.peer);
    if (person) person.speaking = true;
  }

  /** Stands every bubble over its head, in this tick's picture. */
  draw(): void {
    const { entities, graphics, interiors } = this.world;
    const now = performance.now() / 1000;
    const delta = Math.min(now - this.#last, 0.25);
    this.#last = now;
    const view = graphics.view as THREE.PerspectiveCamera;
    view.getWorldPosition(this.#eye);
    for (const [peer, bubble] of this.#bubbles) {
      bubble.since += delta;
      const person = peer === 'local' ? undefined : entities.people.get(peer);
      if (person) person.speaking = bubble.since < SHOW;
      if (bubble.since > SHOW + FADE || (peer !== 'local' && !person)) {
        bubble.element.remove();
        this.#bubbles.delete(peer);
        continue;
      }
      const leaving = bubble.since > SHOW;
      const k = leaving ? ease((bubble.since - SHOW) / FADE) : ease(bubble.since / FADE);
      const who = peer === 'local' ? (entities.player.avatar?.object.visible ? entities.player.drive : undefined) : person?.drawn();
      const head = who?.head.position;
      let hidden = !head;
      if (head) {
        const point = this.#point.copy(head);
        point.y += BUBBLE_ABOVE + (leaving ? RISE * k : -RISE * (1 - k));
        hidden = point.distanceTo(this.#eye) > BUBBLE_WITHIN || (!interiors.drawn && this.#behind(point));
        // How many pixels of the page a metre is, that far in front of the eye.
        const depth = -this.#depth.copy(point).applyMatrix4(view.matrixWorldInverse).z;
        const perMetre = innerHeight / (2 * Math.tan(THREE.MathUtils.degToRad(view.fov) / 2) * Math.max(depth, 0.01));
        if (!interiors.drawn) point.y += land.rise(point.x, point.z, who!.position.y);
        point.project(view);
        hidden ||= depth <= 0 || Math.abs(point.x) > 1.2 || Math.abs(point.y) > 1.2;
        if (!hidden) {
          const style = bubble.element.style;
          style.transform = `translate(${(1 + point.x) * innerWidth / 2}px, ${(1 - point.y) * innerHeight / 2}px) scale(${perMetre * BUBBLE_METRES}) translate(-50%, -100%)`;
          style.opacity = String(leaving ? 1 - k : k);
        }
      }
      if (bubble.element.hidden !== hidden) bubble.element.hidden = hidden;
    }
  }

  /** Whether the box of a block stands between the eye and this point on the street. */
  #behind(point: THREE.Vector3): boolean {
    const eye = this.#eye;
    const around = this.world.entities.blockAt(eye);
    for (const block of this.world.entities.blocks.values()) {
      if (block === around) continue;
      let [near, far] = [0, 1];
      for (const axis of ['x', 'y', 'z'] as const) {
        const from = eye[axis];
        const by = point[axis] - from;
        const low = axis === 'y' ? 0 : block.min[axis];
        const high = low + block.size[axis];
        if (Math.abs(by) < 1e-9) {
          if (from < low || from > high) {
            far = -1;
            break;
          }
          continue;
        }
        let [enter, leave] = [(low - from) / by, (high - from) / by];
        if (enter > leave) [enter, leave] = [leave, enter];
        near = Math.max(near, enter);
        far = Math.min(far, leave);
        if (near > far) break;
      }
      if (near <= far && far > 0) return true;
    }
    return false;
  }

  destroy(): void {
    for (const off of this.#off) off();
    window.removeEventListener('keydown', this.#key, true);
    for (const bubble of this.#bubbles.values()) bubble.element.remove();
  }
}

/** The words of a line, a web address among them a link that opens elsewhere, cut short if long. */
function words(text: string): (string | HTMLElement)[] {
  return text.split(/(\s+)/).map((word) => {
    const url = link(word);
    if (!url) return word;
    const a = document.createElement('a');
    a.href = url.href;
    a.target = '_blank';
    a.rel = 'noreferrer noopener';
    a.textContent = word.length > LINK_LENGTH ? `${word.slice(0, LINK_LENGTH)}…` : word;
    return a;
  });
}

function link(word: string): URL | undefined {
  if (!/^(https?:\/\/|www\.)\S+\.\S+/i.test(word)) return;
  try {
    const url = new URL(/^www\./i.test(word) ? `https://${word}` : word);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
  } catch {
    return;
  }
}
