// Two apps of the tablet. Account is the person's name and seed phrase (../systems/ClientAccount). Friends is the people nearby,
// those the person follows and those who follow them (../systems/ClientFollows), and going to a friend. What each does is the systems'.

import type { World } from '../World';
import { identityTint } from '../extras/world/tint';
import { label } from '../extras/nostr/nostr';
import { CELL_SIZE } from '../extras/world/grid';
import type { AccountState } from '../systems/ClientAccount';
import type { Person } from '../systems/ClientFollows';

const get = (id: string) => document.getElementById(id)!;
const button = (id: string) => get(id) as HTMLButtonElement;
const field = (id: string) => get(id) as HTMLInputElement | HTMLTextAreaElement;
const tint = (identity: string) => '#' + identityTint(identity).toString(16).padStart(6, '0');

/** One row of a list: a dot, a name over a line of words, and buttons, each with a key that keeps its focus across redraws. */
interface Row {
  key: string;
  colour?: string;
  name: string;
  note?: string;
  friend?: boolean;
  actions: { key: string; text: string; label: string; does: () => void; disabled?: boolean }[];
}

export class PeoplePanel {
  readonly #friends = get('friends');
  readonly #off: (() => void)[] = [];
  /** What `leave-confirm` does: signing out, or in as another. */
  #leave?: () => Promise<void>;

  /** `close` puts the tablet away, and `join` opens Account for a guest who wants an account. */
  constructor(readonly world: World, readonly close: () => void, join: () => void) {
    const { account, follows, network } = world;
    this.#off.push(
      account.on('changed', (state) => this.#state(state)),
      account.on('known', () => this.draw()),
      follows.on('changed', () => this.draw()),
      network.on('peerJoined', () => this.draw()),
      network.on('peerLeft', () => this.draw()),
    );
    button('create-account').onclick = async () => {
      const name = field('new-name').value.trim();
      if (!name) {
        this.#say('Choose a name first.', true);
        return field('new-name').focus();
      }
      await account.create(name);
      await this.#phrase();
    };
    button('sign-in').onclick = () => {
      const phrase = field('phrase-in').value;
      const { ownBlock } = world;
      // A guest's block hangs on the seed this browser has now.
      const block = ownBlock?.possible && (ownBlock.status().state !== 'none' || ownBlock.saved.length > 0);
      if (!block) return void this.#signIn(phrase);
      this.#ask('The block you have in this browser belongs to the guest you are now. Copy the seed phrase of this guest first, or you cannot change that block again.',
        'Sign in', () => this.#signIn(phrase));
    };
    button('copy-phrase').onclick = () => void this.#phrase();
    button('phrase-hide').onclick = () => this.reset();
    button('rename').onclick = () => this.#renaming(true);
    button('rename-cancel').onclick = () => this.#renaming(false);
    button('rename-save').onclick = () => {
      account.rename(field('rename-input').value);
      this.#renaming(false);
    };
    field('rename-input').onkeydown = (event) => {
      if (event.key === 'Enter') button('rename-save').click();
    };
    button('sign-out').onclick = () => this.#ask('Sign out of this browser? Only your seed phrase brings you back.', 'Sign out', () => account.signOut());
    button('leave-cancel').onclick = () => this.reset();
    button('leave-copy').onclick = async () => {
      const leave = this.#leave;
      await this.#phrase();
      // The question stands until it is answered.
      get('leaving').hidden = false;
      this.#leave = leave;
    };
    button('leave-confirm').onclick = () => void this.#leave?.();
    button('friends-account').onclick = join;
    button('findable').onclick = () => {
      follows.findable = !follows.findable;
    };
    this.#state(account.state);
  }

  /** Puts away what was opened: the phrase above all, which is not to stay on the screen. */
  reset(): void {
    // What was said about the words goes with them.
    if (!get('phrase-shown').hidden) this.#say('');
    for (const id of ['renaming', 'phrase-shown', 'leaving']) get(id).hidden = true;
    field('phrase-text').value = '';
    this.#say('', false, 'friends-said');
    this.#leave = undefined;
  }

  #say(text: string, wrong = false, where = 'account-said'): void {
    get(where).textContent = text;
    get(where).classList.toggle('wrong', wrong);
  }

  /** Copies the seed phrase and shows it, for whoever writes it down or whose browser does not copy. */
  async #phrase(): Promise<void> {
    this.reset();
    const phrase = await this.world.account.phrase();
    field('phrase-text').value = phrase;
    get('phrase-shown').hidden = false;
    try {
      await navigator.clipboard.writeText(phrase);
      this.#say('Copied.');
    } catch {
      field('phrase-text').select();
      this.#say('Your browser did not copy it. Copy the words above yourself.', true);
    }
  }

  async #signIn(phrase: string): Promise<void> {
    this.reset();
    try {
      await this.world.account.signIn(phrase);
      field('phrase-in').value = '';
    } catch (error) {
      this.#say(error instanceof Error ? error.message : String(error), true);
    }
  }

  /** Asks before the person this browser is goes from it. */
  #ask(question: string, does: string, leave: () => Promise<void>): void {
    this.reset();
    get('leaving-note').textContent = question;
    button('leave-confirm').textContent = does;
    this.#leave = leave;
    get('leaving').hidden = false;
    button('leave-cancel').focus();
  }

  #renaming(on: boolean): void {
    this.reset();
    get('renaming').hidden = !on;
    if (!on) return;
    field('rename-input').value = this.world.account.me?.name ?? '';
    field('rename-input').focus();
  }

  #state(state: AccountState): void {
    const inside = state.state === 'in';
    get('signed-out').hidden = inside;
    get('signed-in').hidden = !inside;
    get('follow-lists').hidden = !inside;
    get('friends-guest').hidden = inside;
    if (inside) {
      const { me } = state;
      this.#say(!me.name ? 'Choose a name, so people know what to call you.'
        : this.world.account.relayCount ? '' : 'This world keeps no records on relays: your name and follows stay in this browser.');
      get('me-label').textContent = label(me.pubkey, me.name);
      (get('me-dot') as HTMLElement).style.background = tint(this.world.network.identity ?? '00');
    }
    this.draw();
  }

  /** Draws the lists again, if they can be seen: the tablet calls it when it opens. */
  draw(): void {
    if (this.#friends.hidden) return;
    const { account, follows, voice, entities } = this.world;
    const signedIn = !!account.me;
    const findable = follows.findable;
    button('findable').textContent = findable ? 'On' : 'Off';
    button('findable').setAttribute('aria-pressed', String(findable));

    const nearby: Row[] = follows.nearby().map(({ peer, known }) => {
      const person = entities.people.get(peer)!;
      const muted = !!voice?.isMuted(peer);
      const following = !!known && follows.isFollowing(known.pubkey);
      const actions: Row['actions'] = [];
      if (signedIn && known) {
        actions.push({ key: 'follow', text: following ? 'Unfollow' : 'Follow', label: (following ? 'Unfollow ' : 'Follow ') + account.label(peer),
          does: () => follows.follow(known.pubkey, !following) });
      }
      actions.push({ key: 'mute', text: muted ? 'Unmute' : 'Mute', label: (muted ? 'Unmute ' : 'Mute ') + account.label(peer),
        does: () => {
          voice?.setMuted(peer, !muted);
          this.draw();
        } });
      const note = known ? undefined : 'A guest, whom nobody can follow yet';
      return { key: peer, colour: tint(person.identity), name: (following ? '★ ' : '') + account.label(peer), note, actions };
    });
    this.#list('nearby-list', nearby, 'Nobody is near you.');

    if (!signedIn) return;
    const people = follows.people();
    const me = entities.player.body.position;
    const row = (person: Person): Row => {
      const name = label(person.pubkey, person.name);
      const actions: Row['actions'] = [];
      const friend = person.friend;
      let note = person.following && person.follower ? 'You follow each other' : person.follower ? 'Follows you' : '';
      if (friend) {
        const [x, z] = [(friend.cell.x + 0.5) * CELL_SIZE, (friend.cell.z + 0.5) * CELL_SIZE];
        const away = Math.hypot(x - me.x, z - me.z);
        note = entities.people.has(friend.peer) ? 'Here, near you' : `About ${Math.max(50, Math.round(away / 50) * 50)} m away`;
        actions.push({ key: 'go', text: 'Go', label: 'Go to ' + name, does: () => this.#go(person.pubkey, name) });
      }
      actions.push(person.following
        ? { key: 'follow', text: 'Unfollow', label: 'Unfollow ' + name, does: () => follows.follow(person.pubkey, false) }
        : { key: 'follow', text: 'Follow back', label: 'Follow ' + name, does: () => follows.follow(person.pubkey, true) });
      const identity = friend ? entities.people.get(friend.peer)?.identity : undefined;
      return { key: person.pubkey, colour: identity && tint(identity), name: (person.following ? '★ ' : '') + name, note, friend: !!friend, actions };
    };
    this.#list('following-list', people.filter((person) => person.following).map(row), 'Follow people nearby to find them again later.');
    this.#list('followers-list', people.filter((person) => person.follower && !person.following).map(row), 'Nobody else follows you yet.');
  }

  #go(pubkey: string, name: string): void {
    const place = this.world.follows.placeOf(pubkey);
    if (!place) return this.#say(`${name} is not where you can go now.`, true, 'friends-said');
    if (!this.world.entities.player.goTo(place.x, place.z, place.yaw)) return this.#say('A block is steering you.', true, 'friends-said');
    this.close();
  }

  /** Writes a list, keeping the button that had the focus. */
  #list(id: string, rows: Row[], empty: string): void {
    const list = get(id);
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    const items = rows.map((row) => {
      const item = document.createElement('li');
      const dot = document.createElement('i');
      dot.style.background = row.colour ?? '#5b6474';
      const text = document.createElement('span');
      const name = document.createElement('bdi');
      name.textContent = row.name;
      text.append(name);
      if (row.note) {
        const note = document.createElement('small');
        note.textContent = row.note;
        if (row.friend) note.className = 'friend';
        text.append(note);
      }
      item.append(dot, text);
      for (const action of row.actions) {
        const press = document.createElement('button');
        press.textContent = action.text;
        press.setAttribute('aria-label', action.label);
        press.dataset.focus = `${row.key}/${action.key}`;
        press.disabled = !!action.disabled;
        press.onclick = action.does;
        item.append(press);
      }
      return item;
    });
    if (!items.length) {
      const none = document.createElement('li');
      none.className = 'none';
      none.textContent = empty;
      items.push(none);
    }
    list.replaceChildren(...items);
    if (focused) list.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
  }

  destroy(): void {
    for (const off of this.#off) off();
  }
}
