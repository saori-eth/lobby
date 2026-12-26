// Accounts as they were up to release 1.63: a Nostr key of its own beside the root seed, from a passkey, pasted, made here
// or held by a browser extension. A browser that still has one takes its name and follows over into the account of its
// seed phrase (../../systems/ClientAccount), once. The old key is left where it is until the person signs out, so that a
// page of the older release still finds it. This file can go when nobody comes with such an account any more.

import { asked, openDatabase, within } from '../stores/database';

const DATABASE = 'lobby-account';
const TABLE = 'account';
const KEY = 'current';

export interface OldAccount {
  /** Its key, or none for an extension's account, of which the browser knew the public key alone. */
  secret?: Uint8Array;
  pubkey?: string;
}

interface Row {
  way: 'key' | 'extension';
  pubkey?: string;
  seal?: CryptoKey;
  iv?: Uint8Array<ArrayBuffer>;
  sealed?: ArrayBuffer;
}

export function oldAccount(): Promise<OldAccount | undefined> {
  const read = async (): Promise<OldAccount | undefined> => {
    // To open a database that is not there would make it.
    if (!(await indexedDB.databases()).some(({ name }) => name === DATABASE)) return undefined;
    const database = await openDatabase(DATABASE, (made) => void made.createObjectStore(TABLE));
    let row: Row | undefined;
    try {
      row = (await asked(database.transaction(TABLE).objectStore(TABLE).get(KEY))) as Row | undefined;
    } finally {
      database.close();
    }
    if (row?.way === 'extension') return { pubkey: row.pubkey };
    if (row?.way !== 'key' || !row.seal || !row.iv || !row.sealed) return undefined;
    return { secret: new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv }, row.seal, row.sealed)) };
  };
  return within(read(), undefined);
}

export function forgetOldAccount(): Promise<void> {
  return within(new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  }), undefined);
}
