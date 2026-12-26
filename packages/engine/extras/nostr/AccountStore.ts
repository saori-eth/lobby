// Where this browser keeps who the person is: the root seed, from which everything else of them comes (./phrase), and
// whether they made an account of it. Every browser has a seed from its first visit on, and a guest is somebody whose
// seed has no name yet. So an account is made without a new key, and a guest's block is theirs after it.

const SEED = 'mv.root-seed';
const SIGNED_IN = 'lobby.account';

/** The person's root seed: made once and kept in this browser. It throws in a browser that refuses its storage. */
export function browserSeed(): Uint8Array {
  const stored = localStorage.getItem(SEED);
  if (stored && /^[0-9a-f]{64}$/.test(stored)) {
    return Uint8Array.from(stored.match(/../g)!, (byte) => parseInt(byte, 16));
  }
  return keep(crypto.getRandomValues(new Uint8Array(32)));
}

function keep(seed: Uint8Array): Uint8Array {
  localStorage.setItem(SEED, Array.from(seed, (byte) => byte.toString(16).padStart(2, '0')).join(''));
  return seed;
}

/** Whether the person has an account, and is no guest. */
export function signedIn(): boolean {
  return localStorage.getItem(SIGNED_IN) !== null;
}

/** The guest of this browser has an account from now on. */
export function keepSignedIn(): void {
  localStorage.setItem(SIGNED_IN, 'yes');
}

/** This browser is the person with the account of this seed from the next time a page loads on, or a new guest without one. */
export function becomeAnother(seed?: Uint8Array): void {
  // The seed goes last: the other pages of this browser load again when they hear that it is another.
  if (seed) keepSignedIn();
  else localStorage.removeItem(SIGNED_IN);
  keep(seed ?? crypto.getRandomValues(new Uint8Array(32)));
}

/** Calls `changed` when another page of this browser became somebody else. Returns what takes it off again. */
export function onAnother(changed: () => void): () => void {
  const heard = (event: StorageEvent) => {
    if (event.key === SEED && event.oldValue !== null) changed();
  };
  globalThis.addEventListener?.('storage', heard);
  return () => globalThis.removeEventListener?.('storage', heard);
}
