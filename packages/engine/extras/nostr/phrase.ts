// The seed phrase: the one thing a person has to keep. It is their root seed (./AccountStore) written as the 24 words of
// BIP-39, so whoever has the words has everything the person is: the identity that walks around and owns their block,
// and the Nostr key that signs their name and whom they follow. Nothing else is ever to be saved or moved.
//
// The Nostr key is derived from the words as NIP-06 says, so another program for Nostr that takes a seed phrase finds
// the same account. The way back does not exist: who learns the Nostr key learns nothing of the seed.

import { HDKey } from '@scure/bip32';
import { entropyToMnemonic, mnemonicToEntropy, mnemonicToSeed } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

/** How many words a phrase has: 32 bytes and their checksum, at 11 bits a word. */
export const WORDS = 24;
/** Where NIP-06 has the first account of a phrase. */
const PATH = "m/44'/1237'/0'/0/0";

/** The words of a root seed. */
export function phraseOf(seed: Uint8Array): string {
  return entropyToMnemonic(seed, wordlist);
}

/**
 * The root seed of a phrase as somebody pastes or types it: in capitals or not, on one line or many, numbered or not.
 * It fails with what is wrong with it, in words for the person.
 */
export function readPhrase(text: string): Uint8Array {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const unknown = words.find((word) => !wordlist.includes(word));
  if (unknown) throw new Error(`“${unknown.slice(0, 20)}” is not a word of a seed phrase.`);
  if (words.length !== WORDS) throw new Error(`Your seed phrase has ${WORDS} words. ${words.length === 1 ? 'This is 1.' : `These are ${words.length}.`}`);
  try {
    return mnemonicToEntropy(words.join(' '), wordlist);
  } catch {
    throw new Error('These words do not belong together. Check for one that is wrong or out of place.');
  }
}

/** The secret Nostr key of a phrase. It takes some hundredths of a second, and lets the page draw meanwhile. */
export async function nostrKey(phrase: string): Promise<Uint8Array> {
  return HDKey.fromMasterSeed(await mnemonicToSeed(phrase)).derive(PATH).privateKey!;
}
