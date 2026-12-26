// Who the person at this page is, if they are anybody, and who the people they meet say they are.
//
// An account is one thing: a seed phrase (../extras/nostr/phrase). It is the root seed of this browser in words, and the
// world identity that walks around and owns a block and the Nostr key that signs a name and follows both come from it.
// Every browser has a seed from the first visit on, so a guest makes an account by choosing a name, and on another device
// they paste the phrase and are the same person there. A page is one person for as long as it is open: to become another
// it keeps the other seed and loads again.
//
// Whoever has an account names their world identity in a record (`ws.lobby.device`) and shows it to everybody they are
// joined with (`Network.setAbout`): those check its signature, and that it names the identity the link proved, and then
// show the name over the person's head. All devices of an account have one identity, so there is one such record, and
// the newest one is right wherever it was signed. Whoever has no account is a guest, with no name, and can do all else
// but follow.
//
// The records go to the relays of the world (`relays` in world.json) and are kept in this browser too, so that a page
// without relays still shows its person's name to those it meets. The relays are ./ClientFollows' too.

import { System } from './System';
import type { WorldOptions } from '../World';
import type { KindName } from '../extras/avatar/MountKit';
import { becomeAnother, keepSignedIn, onAnother, signedIn } from '../extras/nostr/AccountStore';
import { NostrRelays, MINE } from '../extras/nostr/NostrRelays';
import { type OldAccount, forgetOldAccount, oldAccount } from '../extras/nostr/oldAccount';
import {
  type Draft, type NostrEvent, APP_KIND, DEVICE, FOLLOW, cleanName, deviceDraft, label, movedDraft, newer,
  publicKey, readDevice, readFollow, readMoved, readStatement, sign, tag, verified,
} from '../extras/nostr/nostr';

export interface Me {
  pubkey: string;
  /** What they call themselves, or '' while that is not known: on a new device, until a relay says it. */
  name: string;
}

/** Somebody nearby who said who they are, checked. */
export interface Known {
  pubkey: string;
  name: string;
  /** Their record, which is kept for whoever follows them. */
  event: NostrEvent;
}

export type AccountState = { state: 'out' } | { state: 'in'; me: Me };

export interface AccountEvents {
  /** The person made or has an account, or was renamed. */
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
  #seed: WorldOptions['seed'];
  /** The record of the person's identity, the newest there is. */
  #device?: NostrEvent;
  #avatar: { avatar?: string; avatarFile?: string } = {};
  #mount: { mount?: string; mountFile?: string } = {};
  /** Who the people nearby are, by peer. */
  readonly #known = new Map<string, Known>();
  #off?: () => void;
  /** What is being done to have the account here. One thing waits for the other, so that no two of them make it. */
  #begun: Promise<void> = Promise.resolve();

  /** Whoever hears the account's records from the relays: ./ClientFollows. */
  heard: (event: NostrEvent) => void = () => {};

  init(options: WorldOptions): void {
    this.#relayUrls = options.relays ?? [];
    this.#seed = options.seed;
  }

  start(): void {
    const { network } = this.world;
    network.on('ready', () => this.#introduce());
    network.on('peerAbout', (peer, statement) => this.#about(peer, statement));
    network.on('peerLeft', (peer) => {
      if (this.#known.delete(peer)) this.emit('known', peer);
    });
    // Another page of this browser signed in or out: this one is that person too, or no longer.
    this.#off = onAnother(() => location.reload());
    void this.#next(() => this.#resume()).catch((error) => console.warn('The account is not here until the page loads again.', error));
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
   * label, with the key, is among the tablet's friends (`label`), where it matters whom one follows.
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

  // ---- the account ----

  /** The person's seed phrase, which is all there is to keep. A guest has one too. */
  async phrase(): Promise<string> {
    const { phraseOf } = await import('../extras/nostr/phrase');
    return phraseOf(this.#rootSeed());
  }

  /** Makes an account of the guest at this page, under this name. */
  async create(name: string): Promise<void> {
    const cleaned = cleanName(name);
    if (!cleaned) return;
    // The account of an older release is still there if the page could not take it over.
    await this.#next(async () => { if (!signedIn()) await this.#make(cleaned, await oldAccount()); });
  }

  /** Has this browser be the person with this seed phrase, and loads the page again. It fails if it is none, and says why. */
  async signIn(text: string): Promise<void> {
    const { readPhrase } = await import('../extras/nostr/phrase');
    this.#leave(readPhrase(text));
  }

  /** Has this browser forget the person, and loads the page again for a new guest. Only the seed phrase brings them back. */
  async signOut(): Promise<void> {
    await forgetOldAccount();
    this.#leave();
  }

  #leave(seed?: Uint8Array): void {
    becomeAnother(seed);
    this.world.ownBlock?.forgetPlace();
    location.reload();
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
  rename(name: string): void {
    const me = this.me;
    const cleaned = cleanName(name);
    if (!me || !cleaned || cleaned === me.name) return;
    this.#set({ state: 'in', me: { ...me, name: cleaned } });
    this.#introduce();
  }

  /** Signs a draft as the person. */
  sign(draft: Draft): NostrEvent {
    if (!this.#secret) throw new Error('nobody is signed in');
    return sign(this.#secret, draft);
  }

  /** Keeps a record of the account in this browser and gives it to the relays. */
  publish(event: NostrEvent): void {
    this.#keep(event);
    this.#relays?.publish(event);
  }

  /** The records of the account this browser keeps, and the one by which an old key says that it moved here. */
  kept(pubkey = this.me?.pubkey): NostrEvent[] {
    if (!pubkey) return [];
    try {
      const events = JSON.parse(localStorage.getItem(RECORDS + pubkey) ?? '[]') as unknown[];
      return events.filter((event): event is NostrEvent => verified(event) && (event.pubkey === pubkey || readMoved(event) === pubkey));
    } catch {
      return [];
    }
  }

  // ---- inside ----

  #rootSeed(): Uint8Array {
    const seed = typeof this.#seed === 'function' ? this.#seed() : this.#seed;
    if (!seed) throw new Error('This page does not know who you are');
    return seed;
  }

  /** Does this once what is under way is done, also if that failed. */
  #next(work: () => Promise<void>): Promise<void> {
    const done = this.#begun.then(work);
    this.#begun = done.catch(() => {});
    return done;
  }

  async #resume(): Promise<void> {
    if (!this.#seed) return;
    const old = signedIn() ? undefined : await oldAccount();
    // Another page of this browser may have been quicker.
    if (signedIn()) await this.#enter();
    else if (old) await this.#make('', old);
  }

  /** Takes up the account of this browser's seed, under a new name or the one it has. */
  async #enter(name = ''): Promise<void> {
    const { nostrKey } = await import('../extras/nostr/phrase');
    this.#secret = await nostrKey(await this.phrase());
    const pubkey = publicKey(this.#secret);
    const kept = this.kept(pubkey);
    this.#device = kept.find((event) => readDevice(event));
    this.#relays = this.#relayUrls.length ? new NostrRelays(this.#relayUrls, (event) => this.#heard(event)) : undefined;
    this.#relays?.keep(kept);
    this.#relays?.watch(MINE, [{ authors: [pubkey], kinds: [APP_KIND], '#t': [DEVICE, FOLLOW] }]);
    this.#set({ state: 'in', me: { pubkey, name: name || this.#recorded() } });
    this.#show();
    this.#introduce();
  }

  /**
   * Makes an account of this browser's seed, under this name or the one it had, with the follows of the one an older release
   * kept here. The browser has it only when all of it is done. If something fails or the page is closed before, the person is
   * still a guest, and the next page does all of it again, which comes to the same.
   */
  async #make(name: string, old: OldAccount | undefined): Promise<void> {
    const kept = old ? this.kept(old.secret ? publicKey(old.secret) : old.pubkey) : [];
    const named = kept.filter((event) => readDevice(event, 0)).sort((a, b) => b.created_at - a.created_at)[0];
    await this.#enter(name || (named && readDevice(named, 0)?.name));
    for (const event of kept) {
      const follow = readFollow(event);
      if (follow?.on) this.world.follows?.follow(follow.pubkey);
    }
    if (old?.secret) {
      const moved = sign(old.secret, movedDraft(this.me!.pubkey));
      this.#keep(moved, this.me!.pubkey);
      this.#relays?.publish(moved);
    }
    keepSignedIn();
  }

  /** What the person's record says they are called. */
  #recorded(): string {
    return (this.#device && readDevice(this.#device)?.name) || '';
  }

  /** Signs the record of the person's identity if there is none yet that says their name, and shows it. */
  #introduce(): void {
    const { me } = this;
    const { identity } = this.world.network;
    // Without a name there is nothing to say: a relay may still have the record that another device signed.
    if (!me?.name || !identity || this.#recorded() === me.name) return;
    const now = Math.floor(Date.now() / 1000);
    this.#device = this.sign(deviceDraft(identity, me.name, Math.max(now, (this.#device?.created_at ?? 0) + 1)));
    this.publish(this.#device);
    this.#show();
  }

  /** A record came from a relay: one of the account, which another device of the person's may have signed, or another's. */
  #heard(event: NostrEvent): void {
    const { me } = this;
    if (me && event.pubkey === me.pubkey) {
      this.#keep(event);
      const device = readDevice(event);
      if (device && (!this.#device || newer(event, this.#device))) {
        this.#device = event;
        if (device.name !== me.name) this.#set({ state: 'in', me: { ...me, name: device.name } });
        this.#show();
      }
    }
    this.heard(event);
  }

  /** Keeps a record of an account in this browser, in place of an older one at its address. */
  #keep(event: NostrEvent, account = event.pubkey): void {
    const kept = this.kept(account);
    const at = (one: NostrEvent) => `${one.kind}:${tag(one, 'd')}`;
    const older = kept.find((one) => at(one) === at(event));
    if (older && (older.created_at > event.created_at || older.id === event.id)) return;
    const events = [...kept.filter((one) => one !== older), event];
    try {
      localStorage.setItem(RECORDS + account, JSON.stringify(events));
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
    this.#off?.();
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
