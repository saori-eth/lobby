// THE SKYLINE: what of the land nobody sees because nearer land stands before it. From the street that is most of it: the plains behind the first hills, and all that lies behind the first mountains.
//
// For each way from the eye it is known how steeply one has to look at least to see over the land that is nearer than so many metres (`#least`). A square of land is hidden if its highest place, seen from its
// nearest, is below that in every way that leads over it. The eye goes on a little before the ground is laid anew, and the land is drawn less exactly than it is, so what hides counts for
// less than it is and what is hidden for more (`LESS`, `MORE`): a square too many costs a little, and one too few would be a hole.

/** How many ways there are all the way round, and how many distances along each: from `FIRST` metres on, each so many times as far as the one before. */
const WAYS = 512, RINGS = 46, FIRST = 48, GROWS = 1.115;
const FARS = Float64Array.from({ length: RINGS }, (_, n) => FIRST * GROWS ** n), TURN = WAYS / (2 * Math.PI);
/** How much lower what hides counts, in metres and as a share of how far off it is, and how much higher what is hidden does. */
const LESS = [1.5, 0.002] as const, MORE = 1;
/** So near to where it was looked from last, in metres, the same goes on being true, and so far the eye may be from there before `from` is asked again. */
const STILL = 0.5, GOES = 2.5;

export class Skyline {
  readonly #least = new Float32Array(WAYS * RINGS);
  /** Which ways are known from where the eye is, and what that place counts as. */
  readonly #known = new Uint32Array(WAYS);
  #turn = 0;
  #x = 0;
  #y = 0;
  #z = 0;
  readonly #high: (x: number, z: number) => number;

  /** `high` is how high the land is at a place, in metres, which need not be exact. */
  constructor(high: (x: number, z: number) => number) { this.#high = high; }

  /** From here on it is looked from this place, `y` being counted as the land is. `anew` if that is another than before. */
  from(x: number, y: number, z: number, anew: boolean): void {
    if (!anew && Math.hypot(x - this.#x, y - this.#y, z - this.#z) < STILL) return;
    [this.#x, this.#y, this.#z] = [x, y, z];
    this.#turn++;
  }

  /** Whether nothing is to be seen of a square with sides of `side` metres that begins at `x`, `z`, and of which no place is higher than `top`. */
  hides(x: number, z: number, side: number, top: number): boolean {
    const west = x - this.#x, north = z - this.#z, near = Math.hypot(Math.max(west, 0, -west - side), Math.max(north, 0, -north - side)) - GOES;
    if (near < FIRST) return false;
    const up = top + MORE - this.#y, far = Math.hypot(Math.max(Math.abs(west), Math.abs(west + side)), Math.max(Math.abs(north), Math.abs(north + side))) + GOES;
    const slope = up / (up > 0 ? near : far), ring = Math.min(RINGS - 1, Math.floor(Math.log(near / FIRST) / Math.log(GROWS)));
    const middle = Math.atan2(north + side / 2, west + side / 2);
    let left = 0, right = 0;
    for (let n = 0; n < 4; n++) {
      const way = Math.atan2(north + (n >> 1) * side, west + (n & 1) * side) - middle, turned = way - Math.round(way / (2 * Math.PI)) * 2 * Math.PI;
      left = Math.min(left, turned);
      right = Math.max(right, turned);
    }
    for (let way = Math.floor((middle + left) * TURN), last = Math.ceil((middle + right) * TURN); way <= last; way++) if (this.#over(way & WAYS - 1)[ring] <= slope) return false;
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
