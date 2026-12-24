// Who the person at this page is, if they are anybody, and who the people they meet say they are.
//
// An account is a Nostr key (../extras/nostr/nostr). It comes from a passkey (../extras/nostr/Passkey), from a key the person makes
// here and saves themselves, from one they paste, or from a browser extension that signs for them (NIP-07). Whoever
// signs in names the world identity of this browser in a record (`ws.lobby.device`) and shows it to everybody they are
// joined with (`Network.setAbout`): those check its signature, and that it names the identity the link proved, and then
// show the name over the person's head. Whoever is signed out is a guest, with no name, and can do all else but follow.
//
// The records go to the relays of the world (`relays` in world.json) and are kept in this browser too, so that a page
// without relays still shows its person's name to those it meets. The relays are ./ClientFollows' too.

import { System } from './System';
import type { WorldOptions } from '../World';
import type { KindName } from '../extras/avatar/MountKit';
import { forgetAccount, loadAccount, storeAccount } from '../extras/nostr/AccountStore';
import { NostrRelays, MINE } from '../extras/nostr/NostrRelays';
import { createPasskey, fromPasskey, PasskeyError } from '../extras/nostr/Passkey';
import {
  type Draft, type NostrEvent, APP_KIND, DEVICE, PROFILE_KIND, RENEW_SECONDS, cleanName, deviceDraft, label, newSecret,
  nsec, readDevice, readProfileName, readSecret, readStatement, sign, tag, verified, publicKey,
} from '../extras/nostr/nostr';

/** What a browser extension of NIP-07 offers. */
interface Extension {
  getPublicKey(): Promise<string>;
  signEvent(draft: Draft): Promise<NostrEvent>;
}

const extension = (): Extension | undefined => (globalThis as { nostr?: Extension }).nostr;

/** How the person is signed in. */
export type Way = 'passkey' | 'key' | 'extension';

export interface Me {
  pubkey: string;
  name: string;
  way: Way;
}

/** Somebody nearby who said who they are, checked. */
export interface Known {
  pubkey: string;
  name: string;
  /** Their record, which is kept for whoever follows them. */
  event: NostrEvent;
}

export type AccountState =
  | { state: 'out'; error?: string }
  | { state: 'busy'; doing: string }
  /** A passkey was made and has to be used once more for its key. */
  | { state: 'again'; name: string }
  | { state: 'in'; me: Me };

export interface AccountEvents {
  /** The person signed in or out, was renamed, or something is being done or went wrong. */
  changed: [state: AccountState];
  /** What is known of who the person at `peer` is changed: `known(peer)` says it now. */
  known: [peer: string];
}

/** Where this browser keeps the account's records, by its key. */
const RECORDS = 'lobby.records.';

export class ClientAccount extends System<AccountEvents> {
  #state: AccountState = { state: 'out' };
  #secret?: Uint8Array;
  #relays?: NostrRelays;
  #relayUrls: readonly string[] = [];
  /** The record of this page's identity, as it was last signed. */
  #device?: NostrEvent;
  #avatar: { avatar?: string; avatarFile?: string } = {};
  #mount: { mount?: string; mountFile?: string } = {};
  /** Who the people nearby are, by peer. */
  readonly #known = new Map<string, Known>();
  /** What a profile of the person said their name was, for an account that has no record here yet. */
  #profileName = '';
  #renewal?: ReturnType<typeof setTimeout>;

  /** Whoever hears the account's records from the relays: ./ClientFollows. */
  heard: (event: NostrEvent) => void = () => {};

  init(options: WorldOptions): void {
    this.#relayUrls = options.relays ?? [];
  }

  start(): void {
    const { network } = this.world;
    network.on('ready', () => {
      if (this.#state.state === 'in') void this.#introduce();
    });
    network.on('peerAbout', (peer, statement) => this.#about(peer, statement));
    network.on('peerLeft', (peer) => {
      if (this.#known.delete(peer)) this.emit('known', peer);
    });
    void this.#resume();
  }

  get state(): AccountState {
    return this.#state;
  }

  get me(): Me | undefined {
    return this.#state.state === 'in' ? this.#state.me : undefined;
  }

  get relays(): NostrRelays | undefined {
    return this.#relays;
  }

  get relayCount(): number {
    return this.#relayUrls.length;
  }

  /** Who the person at `peer` says they are, checked. */
  known(peer: string): Known | undefined {
    return this.#known.get(peer);
  }

  /** How the person at `peer` is written: their name and key, or `Guest` and the start of their identity. */
  label(peer: string): string {
    const known = this.#known.get(peer);
    if (known) return label(known.pubkey, known.name);
    const identity = this.world.entities.people.get(peer)?.identity ?? peer;
    return `Guest ${identity.slice(0, 4)}`;
  }

  /**
   * How the person at `peer` (or `local`, the person at this page) is shown in the world, over their head and in the chat:
   * the name alone, or `Guest`, and the start of the key only while somebody else around goes by the same name. The full
   * label, with the key, is in the People tab (`label`), where it matters whom one follows.
   */
  shownName(peer: string): string {
    const name = this.#plain(peer);
    const key = this.#keyOf(peer);
    const { entities } = this.world;
    const others = ['local', ...entities.people.keys()].filter((other) => other !== peer && this.#keyOf(other) !== key);
    return others.some((other) => this.#plain(other) === name) ? `${name} #${key.slice(0, 4)}` : name;
  }

  #plain(peer: string): string {
    const known = peer === 'local' ? this.me : this.#known.get(peer);
    return known ? known.name || 'Someone' : 'Guest';
  }

  #keyOf(peer: string): string {
    const known = peer === 'local' ? this.me : this.#known.get(peer);
    if (known) return known.pubkey;
    return (peer === 'local' ? this.world.network.identity : this.world.entities.people.get(peer)?.identity) ?? peer;
  }

  /** The person's own label, or undefined for a guest. */
  get myLabel(): string | undefined {
    const me = this.me;
    return me && label(me.pubkey, me.name);
  }

  // ---- signing in and out ----

  /** Makes an account with a new passkey, under this name. */
  async createWithPasskey(name: string): Promise<void> {
    const cleaned = cleanName(name);
    await this.#busy('Waiting for your passkey…', async () => {
      try {
        await this.#signIn({ secret: await createPasskey(cleaned), way: 'passkey', name: cleaned });
      } catch (error) {
        if (error instanceof PasskeyError && error.failure === 'again') {
          this.#set({ state: 'again', name: cleaned });
          return;
        }
        throw error;
      }
    });
  }

  /** Signs in with a passkey made here before: the one of `again`, or whichever the person picks. */
  async signInWithPasskey(): Promise<void> {
    const name = this.#state.state === 'again' ? this.#state.name : '';
    await this.#busy('Waiting for your passkey…', async () => {
      await this.#signIn({ secret: await fromPasskey(), way: 'passkey', name });
    });
  }

  /** Makes an account with a key that is kept in this browser, which the person saves themselves. */
  async createWithKey(name: string): Promise<void> {
    await this.#busy('Making a key…', () => this.#signIn({ secret: newSecret(), way: 'key', name: cleanName(name) }));
  }

  /** Signs in with a secret key the person pasted. Returns whether it is one. */
  async signInWithKey(text: string): Promise<boolean> {
    const secret = readSecret(text);
    if (!secret) return false;
    await this.#busy('Signing in…', () => this.#signIn({ secret, way: 'key', name: '' }));
    return true;
  }

  get extensionPossible(): boolean {
    return !!extension();
  }

  /** Signs in with the browser's Nostr extension, which signs every record itself. */
  async signInWithExtension(): Promise<void> {
    const nostr = extension();
    if (!nostr) return this.#set({ state: 'out', error: 'No Nostr extension was found in this browser.' });
    await this.#busy('Asking your extension…', async () => {
      const pubkey = (await nostr.getPublicKey()).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(pubkey)) throw new Error('the extension gave no key');
      await this.#signIn({ pubkey, way: 'extension', name: '' });
    });
  }

  /** The secret key, to be shown to the person who asks for it, or undefined for an extension's account. */
  secretKey(): string | undefined {
    return this.#secret && nsec(this.#secret);
  }

  /** A drawing belongs to this peer, even for a guest. It is never an account credential.
   * The optional top-level field is outside the signed fields of the device event.
   * Older pages still verify the name. Only the original event goes to Nostr. `avatarFile` says the file the person's avatar
   * is in (./ClientPersonFiles), if it is one: the drawing beside it is what a page shows that knows no files, and any page
   * until the file has come. */
  setAvatar(code?: string, avatarFile?: string): void {
    if (this.#avatar.avatar === code && this.#avatar.avatarFile === avatarFile) return;
    this.#avatar = { avatar: code, avatarFile };
    this.#show();
  }

  /** What the person rides now, beside their drawing: it is there while they ride and gone when they are on foot. `mountFile`
   * says the file it is in, if it is one of their own (./ClientPersonFiles). Older pages leave that be and show what `mount` says. */
  setMount(mount?: string, mountFile?: string): void {
    if (this.#mount.mount === mount && this.#mount.mountFile === mountFile) return;
    this.#mount = mount ? { mount, mountFile } : {};
    this.#show();
  }

  #show(): void {
    const { network } = this.world, avatar = this.#avatar, mount = this.#mount;
    const say = (more: object): boolean => network.setAbout(new TextEncoder().encode(JSON.stringify({ ...this.#device, ...more })));
    // A large drawing may leave no room for a mount. Then it is the motorbike, which every page has, those of older releases too.
    for (const one of mount.mount ? [mount, { mount: 'motorbike' satisfies KindName }] : []) if (say({ ...avatar, ...one })) return;
    if ((avatar.avatar || avatar.avatarFile) && say(avatar)) return;
    if (!this.#device || !say({})) network.setAbout(new Uint8Array());
  }

  /** Changes the person's name, for everybody from now on. */
  async rename(name: string): Promise<void> {
    const me = this.me;
    const cleaned = cleanName(name);
    if (!me || !cleaned || cleaned === me.name) return;
    this.#set({ state: 'in', me: { ...me, name: cleaned } });
    await this.#introduce(true);
  }

  /** Forgets the account in this browser. Its records stay at the relays, and it can be signed in with again. */
  async signOut(): Promise<void> {
    clearTimeout(this.#renewal);
    this.#relays?.close();
    this.#relays = undefined;
    this.#secret = undefined;
    this.#device = undefined;
    this.#show();
    await forgetAccount();
    this.#set({ state: 'out' });
  }

  /** Signs a draft as the person, by the key or the extension. */
  async sign(draft: Draft): Promise<NostrEvent> {
    const me = this.me;
    if (!me) throw new Error('nobody is signed in');
    if (this.#secret) return sign(this.#secret, draft);
    const event = await extension()?.signEvent(draft);
    if (!verified(event) || event.pubkey !== me.pubkey) throw new Error('the extension did not sign');
    return event;
  }

  /** Keeps a record of the account in this browser and gives it to the relays. */
  publish(event: NostrEvent): void {
    this.#keep(event);
    this.#relays?.publish(event);
  }

  /** The records of the account this browser keeps. */
  kept(pubkey = this.me?.pubkey): NostrEvent[] {
    if (!pubkey) return [];
    try {
      const events = JSON.parse(localStorage.getItem(RECORDS + pubkey) ?? '[]') as unknown[];
      return events.filter((event): event is NostrEvent => verified(event) && event.pubkey === pubkey);
    } catch {
      return [];
    }
  }

  // ---- inside ----

  async #resume(): Promise<void> {
    const stored = await loadAccount().catch(() => undefined);
    if (!stored || this.#state.state !== 'out') return;
    if (stored.way === 'extension') {
      if (extension()) await this.#signIn({ pubkey: stored.pubkey, way: 'extension', name: '' }, false);
    } else {
      await this.#signIn({ secret: stored.secret, way: stored.passkey ? 'passkey' : 'key', name: '' }, false);
    }
  }

  async #busy(doing: string, work: () => Promise<void>): Promise<void> {
    const before = this.#state;
    this.#set({ state: 'busy', doing });
    try {
      await work();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#set(before.state === 'in' ? before : { state: 'out', error: message });
    }
  }

  async #signIn(how: { secret?: Uint8Array; pubkey?: string; way: Way; name: string }, store = true): Promise<void> {
    const pubkey = how.secret ? publicKey(how.secret) : how.pubkey!;
    this.#secret = how.secret;
    if (store) {
      const kept = how.secret ? { way: 'key' as const, secret: how.secret, passkey: how.way === 'passkey' } : { way: 'extension' as const, pubkey };
      await storeAccount(kept).catch(() => {});
    }
    this.#relays?.close();
    this.#relays = this.#relayUrls.length ? new NostrRelays(this.#relayUrls, (event) => this.#heard(event)) : undefined;
    const kept = this.kept(pubkey);
    this.#relays?.keep(kept);
    this.#relays?.watch(MINE, [
      { authors: [pubkey], kinds: [APP_KIND], '#t': [DEVICE, 'ws.lobby.follow'] },
      { authors: [pubkey], kinds: [PROFILE_KIND], limit: 1 },
    ]);
    // The name the person gave now, or the newest any device of theirs was given.
    const named = kept.filter((event) => readDevice(event)).sort((a, b) => b.created_at - a.created_at);
    const name = how.name || (named[0] && readDevice(named[0])?.name) || '';
    this.#device = undefined;
    this.#set({ state: 'in', me: { pubkey, name, way: how.way } });
    await this.#introduce(!!how.name);
  }

  /** Signs the record of this page's identity, if it is not signed or is to be renewed or `again`, and shows it. */
  async #introduce(again = false): Promise<void> {
    const me = this.me;
    const identity = this.world.network.identity;
    if (!me || !identity) return;
    const now = Math.floor(Date.now() / 1000);
    const kept = this.kept(me.pubkey).find((event) => readDevice(event)?.identity === identity);
    const device = this.#device ?? kept;
    const left = Number(tag(device ?? { tags: [] }, 'expiration')) - now;
    const fits = device && readDevice(device)?.name === me.name && left > RENEW_SECONDS;
    let event = fits && !again ? device : undefined;
    if (!event) {
      try {
        event = await this.sign(deviceDraft(identity, me.name, Math.max(now, (device?.created_at ?? 0) + 1)));
      } catch {
        return;
      }
      this.publish(event);
    } else this.#relays?.publish(event);
    if (this.me?.pubkey !== me.pubkey) return;
    this.#device = event;
    this.#show();
    clearTimeout(this.#renewal);
    this.#renewal = setTimeout(() => void this.#introduce(true), Math.min(2 ** 31 - 1, Math.max(60, Number(tag(event, 'expiration')) - now - RENEW_SECONDS) * 1000));
  }

  /** A record of the account came from a relay: a newer name from another device of theirs, or a profile. */
  #heard(event: NostrEvent): void {
    const me = this.me;
    if (!me || event.pubkey !== me.pubkey) return this.heard(event);
    if (event.kind === PROFILE_KIND) {
      this.#profileName = readProfileName(event);
      if (!me.name && this.#profileName) void this.rename(this.#profileName);
      return;
    }
    if (event.kind !== APP_KIND) return;
    this.#keep(event);
    const device = readDevice(event);
    if (device?.name && device.name !== me.name && (!this.#device || event.created_at > this.#device.created_at)) {
      void this.rename(device.name);
    }
    this.heard(event);
  }

  /** Keeps a record in this browser, in place of an older one at its address. */
  #keep(event: NostrEvent): void {
    const kept = this.kept(event.pubkey);
    const at = (one: NostrEvent) => `${one.kind}:${tag(one, 'd')}`;
    const older = kept.find((one) => at(one) === at(event));
    if (older && (older.created_at > event.created_at || older.id === event.id)) return;
    const events = [...kept.filter((one) => one !== older), event];
    try {
      localStorage.setItem(RECORDS + event.pubkey, JSON.stringify(events));
    } catch {
      // A full storage keeps what it had: the relays have the rest.
    }
  }

  /** Somebody joined said who they are. */
  #about(peer: string, statement: Uint8Array): void {
    const identity = this.world.entities.people.get(peer)?.identity;
    const read = identity ? readStatement(statement, identity) : undefined;
    const before = this.#known.get(peer);
    if (read) this.#known.set(peer, { pubkey: read.event.pubkey, name: read.name, event: read.event });
    else this.#known.delete(peer);
    if (before || read) this.emit('known', peer);
  }

  #set(state: AccountState): void {
    this.#state = state;
    this.emit('changed', state);
  }

  destroy(): void {
    clearTimeout(this.#renewal);
    this.#relays?.close();
  }
}

declare module '../World' {
  interface Systems {
    account: ClientAccount;
  }
  interface WorldOptions {
    /** The relays the account's records are kept at, as `wss://` addresses. None keeps them in this browser alone. */
    relays?: readonly string[];
  }
}
