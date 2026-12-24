// Numbers packed by how likely they are. Each is told as a few yes or no answers, and what was answered before in the same place (`Odds`) says how
// much room the next answer takes: one that is nearly always the same takes next to nothing. It is a binary range coder with a carry.
//
// WRITING AND READING are the same lines wherever something is packed: every call of `Packer` writes the value it is given and gives it back, and the same
// call of `Unpacker` gives the value that was written. Whoever describes a format so describes it once (./Strokes, ../sculpt/SculptCode, ../avatar/MountRecipe).
//
// What is read may come from a stranger. A read never fails and never goes on for long, whatever the bytes are: past their end it reads zeros. Whether
// what came out makes sense is for whoever reads it to say.

const TOP = 2 ** 24, FULL = 2 ** 32;
/** The odds are in so many parts. */
const BITS = 15, EVEN = 2 ** (BITS - 1);

/** What was answered before to each question of a kind. Two memories, a quick and a slow one, are asked together. */
export class Odds {
  readonly quick: Uint16Array;
  readonly slow: Uint16Array;
  constructor(count: number) {
    this.quick = new Uint16Array(count).fill(EVEN);
    this.slow = new Uint16Array(count).fill(EVEN);
  }
  /** How likely a no is, never quite sure. */
  no(at: number): number { return Math.min(2 ** BITS - 32, Math.max(32, (this.quick[at] + this.slow[at]) >> 1)); }
  learn(at: number, yes: number): void {
    const to = yes ? 0 : 2 ** BITS;
    this.quick[at] += (to - this.quick[at]) >> 4;
    this.slow[at] += (to - this.slow[at]) >> 7;
  }
}

/** What a number is told with: how many digits it has, and then the first of them. */
const CLASSES = 24, FINE = 8;
export class NumberOdds {
  readonly digits = new Odds(CLASSES);
  readonly first = new Odds(CLASSES * FINE);
  readonly sign = new Odds(3);
}

export abstract class Bits {
  /** One answer, 0 or 1. */
  abstract bit(odds: Odds, at: number, value?: number): number;
  /** An answer that nothing is known of. */
  protected abstract even(value: number): number;

  /** A whole number of `count` bits, each told by those before it. */
  tree(odds: Odds, count: number, value = 0, from = 0): number {
    let node = 1;
    for (let i = count - 1; i >= 0; i--) node = node * 2 + this.bit(odds, from + node, (value >> i) & 1);
    return node - (1 << count);
  }

  /** A whole number from 0 on, the smaller the shorter, and below 2 to the 24th. */
  count({ digits, first }: NumberOdds, value = 0): number {
    const long = 32 - Math.clz32(value);
    let digit = 0;
    while (digit < CLASSES - 1 && this.bit(digits, digit, Number(digit < long))) digit++;
    if (digit < 2) return digit;
    // The digits after the first, of which three are told by those before them.
    let sum = 1;
    for (let i = digit - 2; i >= 0; i--) {
      const next = (value >> i) & 1, known = digit - 2 - i;
      sum = sum * 2 + (known < 3 ? this.bit(first, digit * FINE + sum, next) : this.even(next));
    }
    return sum;
  }

  /** A whole number that may be below 0. `like` says which way the one before it went, from 0 to 2. */
  signed(odds: NumberOdds, value = 0, like = 0): number {
    const far = this.count(odds, Math.abs(value));
    return far && this.bit(odds.sign, like, Number(value < 0)) ? -far : far;
  }
}

export class Packer extends Bits {
  readonly #bytes: number[] = [];
  #low = 0;
  #range = FULL - 1;
  /** The last byte that a carry may still change, and how many of 255 come after it. */
  #held = -1;
  #full = 0;

  bit(odds: Odds, at: number, value = 0): number {
    const split = (this.#range >>> BITS) * odds.no(at);
    if (value) {
      this.#low += split;
      this.#range -= split;
    } else this.#range = split;
    odds.learn(at, value);
    this.#settle();
    return value;
  }
  protected even(value: number): number {
    this.#range = Math.floor(this.#range / 2);
    if (value) this.#low += this.#range;
    this.#settle();
    return value;
  }
  #settle(): void {
    while (this.#range < TOP) {
      this.#range *= 256;
      this.#shift();
    }
  }
  #shift(): void {
    const carry = this.#low >= FULL ? 1 : 0, next = Math.floor(this.#low / TOP) & 255;
    if (carry || next < 255) {
      if (this.#held >= 0) this.#bytes.push((this.#held + carry) & 255);
      for (; this.#full; this.#full--) this.#bytes.push((255 + carry) & 255);
      this.#held = next;
    } else this.#full++;
    this.#low = (this.#low % TOP) * 256;
  }
  /** How many bytes there are so far, and what part of the next one: what is told by its odds may take less than a bit. */
  get taken(): number { return this.#bytes.length + this.#full + (this.#held < 0 ? 0 : 1) + (32 - Math.log2(this.#range)) / 8; }
  /** All that was written. */
  bytes(): Uint8Array {
    for (let i = 0; i < 5; i++) this.#shift();
    let count = this.#bytes.length;
    // Zeros at the end are read anyway.
    while (count && !this.#bytes[count - 1]) count--;
    return Uint8Array.from(this.#bytes.slice(0, count));
  }
}

export class Unpacker extends Bits {
  readonly #from: Uint8Array;
  #at = 0;
  #code = 0;
  #range = FULL - 1;
  constructor(from: Uint8Array, at = 0) {
    super();
    this.#from = from;
    this.#at = at;
    for (let i = 0; i < 4; i++) this.#code = this.#code * 256 + this.#next();
  }
  /** How many bytes past the end were asked for. A few are, of what was written whole. */
  get beyond(): number { return Math.max(0, this.#at - this.#from.length); }
  #next(): number { return this.#from[this.#at++] ?? 0; }

  bit(odds: Odds, at: number): number {
    const split = (this.#range >>> BITS) * odds.no(at), value = this.#code >= split ? 1 : 0;
    if (value) {
      this.#code -= split;
      this.#range -= split;
    } else this.#range = split;
    odds.learn(at, value);
    this.#settle();
    return value;
  }
  protected even(): number {
    this.#range = Math.floor(this.#range / 2);
    const value = this.#code >= this.#range ? 1 : 0;
    if (value) this.#code -= this.#range;
    this.#settle();
    return value;
  }
  #settle(): void {
    while (this.#range < TOP) {
      this.#range *= 256;
      this.#code = (this.#code * 256 + this.#next()) % FULL;
    }
  }
}
