// THE SKYLINE: what of the land nobody sees because nearer land stands before it. From the street that is most of it: the plains behind the first hills, and all that lies behind the first mountains.
//
// For each way from the eye it is known how steeply one has to look at least to see over the land that is nearer than so many metres (`#least`). A square of land is hidden if its highest place, seen from its
// nearest, is below that in every way that leads over it. The eye goes on for some metres before all that is worked out anew, and the land is drawn less exactly than it is, so what hides counts for
// less than it is and what is hidden for more (`LESS`, `MORE`): a square too many costs a little, and one too few would be a hole.

/** How many ways there are all the way round, and how many distances along each: from `FIRST` metres on, each so many times as far as the one before. */
const WAYS = 512, RINGS = 42, FIRST = 96, GROWS = 1.115;
const FARS = Float64Array.from({ length: RINGS }, (_, n) => FIRST * GROWS ** n), TURN = WAYS / (2 * Math.PI);
/** How much lower what hides counts, in metres and as a share of how far off it is, and how much higher what is hidden does. */
const LESS = [3, 0.002] as const, MORE = 1;
/** So near to where it was looked from last, in metres, the same goes on being true, and so far the eye may be from there before `from` is asked again. Going up counts four times, since one sees farther from there. */
const STILL = 6, GOES = 8;

/** How wide the squares are that are asked for, in metres, and how many of them are remembered along each side. */
export const SQUARE = 256;
const SQUARES = 128;

export class Skyline {
  readonly #least = new Float32Array(WAYS * RINGS);
  /** Which ways are known from where the eye is, and what that place counts as. */
  readonly #known = new Uint32Array(WAYS);
  #turn = 0;
  #x = 0;
  #y = 0;
  #z = 0;
  readonly #high: (x: number, z: number) => number;

  readonly #top: (x: number, z: number, side: number) => number;
  /** What was said of each square since `#turn`, twice that and 1 more if it is hidden. A square has its place by the remainder of its number, and all of them together are wider than the ground. */
  readonly #said = new Uint32Array(SQUARES * SQUARES);

  /** `high` is how high the land is at a place, in metres, which need not be exact, and `top` how high it is at most in a square. */
  constructor(high: (x: number, z: number) => number, top: (x: number, z: number, side: number) => number) {
    this.#high = high;
    this.#top = top;
  }

  /** From here on it is looked from this place, `y` being counted as the land is. `anew` if that is another than before. */
  from(x: number, y: number, z: number, anew: boolean): void {
    if (!anew && Math.hypot(x - this.#x, 4 * (y - this.#y), z - this.#z) < STILL) return;
    [this.#x, this.#y, this.#z] = [x, y, z];
    this.#turn++;
  }

  /** Whether nothing is to be seen of a square with sides of `SQUARE` metres that begins at `x`, `z`. The squares that are asked for lie side by side, always the same. */
  hides(x: number, z: number): boolean {
    const at = (Math.floor(z / SQUARE) & SQUARES - 1) * SQUARES + (Math.floor(x / SQUARE) & SQUARES - 1);
    if (this.#said[at] >> 1 !== this.#turn) this.#said[at] = 2 * this.#turn + Number(this.#hides(x, z, SQUARE));
    return (this.#said[at] & 1) === 1;
  }

  #hides(x: number, z: number, side: number): boolean {
    const west = x - this.#x, north = z - this.#z, near = Math.hypot(Math.max(west, 0, -west - side), Math.max(north, 0, -north - side)) - GOES;
    if (near < FIRST) return false;
    const up = this.#top(x, z, side) + MORE - this.#y, far = Math.hypot(Math.max(Math.abs(west), Math.abs(west + side)), Math.max(Math.abs(north), Math.abs(north + side))) + GOES;
    const slope = up / (up > 0 ? near : far), ring = Math.min(RINGS - 1, Math.floor(Math.log(near / FIRST) / Math.log(GROWS)));
    // All the ways that lead over it, and a few beside it: as wide as a circle around it looks.
    const [x0, z0] = [west + side / 2, north + side / 2], middle = Math.atan2(z0, x0), wide = Math.asin(Math.min(1, side * Math.SQRT1_2 / Math.hypot(x0, z0)));
    for (let way = Math.floor((middle - wide) * TURN), last = Math.ceil((middle + wide) * TURN); way <= last; way++) if (this.#over(way & WAYS - 1)[ring] <= slope) return false;
    return true;
  }

  /** One of the ways, worked out when it is first asked for. */
  #over(way: number): Float32Array {
    const least = this.#ways[way];
    if (this.#known[way] === this.#turn) return least;
    this.#known[way] = this.#turn;
    const x = Math.cos(way / TURN), z = Math.sin(way / TURN);
    let most = -Infinity;
    for (let n = 0; n < RINGS; n++) {
      const far = FARS[n], up = this.#high(this.#x + x * far, this.#z + z * far) - LESS[0] - LESS[1] * far - this.#y;
      least[n] = most = Math.max(most, up / far);
    }
    return least;
  }
  readonly #ways = Array.from({ length: WAYS }, (_, n) => this.#least.subarray(n * RINGS, (n + 1) * RINGS));
}
