// Used verbatim in the visitor's worker and the host's child. The Rust
// rule outside both sandboxes checks every field and recomputes both costs.
(typeof self === 'undefined' ? globalThis : self).__mv_writer = (() => {
  'use strict';
  const MAX_SHAPES = 4096;
  const MAX_VERTICES = 131072;
  const MAX_TRIANGLES = 65536;
  const MAX_SHEETS = 5;
  const MAX_PAINT = 65536;
  const PAINT = 5;
  const MOTION = 6;
  const MAX_MOTIONS = 32;
  const MAX_GROUPS = 256;
  const MAX_KEYS = 64;
  const MAX_MOVING = 512;
  const MAX_FLASHES = 3;
  /** How a motion gets from one pose to the next, and what else is told of it (packages/mesh/src/motion.rs). */
  const BLENDS = { smooth: 0, straight: 16, step: 32 };
  const JUMPS = 64;
  /** How far something may turn from one pose to the next, in degrees: with more nobody could tell which way. */
  const MOST_TURN = 100;
  // Above this height in metres a block has its heights in 1/64 m, so that they still fit in 16 bits.
  const TALL = 127;
  /** How often there comes to be clearly more light of something in one way round, out of how much there is in each pose (`Motion::flashes` in packages/mesh/src/motion.rs). */
  const flashes = lights => {
    const least = Math.max(...lights) * 0.1;
    let low = Infinity, high = 0, rises = false, count = 0;
    for (const round of [0, 1]) for (const now of lights) {
      if (rises) {
        high = Math.max(high, now);
        if (now < high - least) [rises, low] = [false, now];
      } else {
        low = Math.min(low, now);
        if (now > low + least) { [rises, high] = [true, now]; count += round; }
      }
    }
    return count;
  };
  const finishes = ['matte', 'metal', 'glass', 'emissive', 'windows', 'rooms'];
  const ROOMS = 5;

  class MeshError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  class MeshBuilder {
    #records = [];
    #shapes = 0;
    #vertices = 0;
    #triangles = 0;
    #error;
    #rise;
    #sheets = [];
    #paint = [];
    #motions = [];
    #groups = [];
    #moves = false;
    #moving = 0;
    constructor(height = 0) { this.#rise = height > TALL ? 64 : 256; }
    get shapes() { return this.#shapes; }
    get vertices() { return this.#vertices; }
    get triangles() { return this.#triangles; }

    _fail(code, reason) {
      this.#error ??= new MeshError(code, reason);
      throw this.#error;
    }

    #point(name, point, length = 3) {
      if (!Array.isArray(point) || point.length !== length) this._fail('argument', name + '(): expected a point with ' + length + ' coordinates');
      return point;
    }

    #write(kind, values, colour, finish, points = 0) {
      if (this.#error) throw this.#error;
      const name = ['box', 'beam', 'cylinder', 'ellipsoid', 'extrusion'][kind] + '(): ';
      let paint = finishes.indexOf(finish);
      if (paint < 0) {
        const sheet = this.#sheets.findIndex(one => one.sheet === finish);
        if (sheet < 0) this._fail('argument', name + 'unknown finish, choose ' + finishes.join(', ') + ' or a sheet of this mesh');
        paint = this.#sheets[sheet].far | sheet + 1 << 3;
      } else if (paint === ROOMS && kind) this._fail('argument', name + 'only a box can be made of rooms');
      if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffff) this._fail('argument', name + 'colour must be a 24-bit number (0xRRGGBB)');
      const record = [kind, paint, colour >> 16, colour >> 8 & 255, colour & 255, points];
      const v = values.map((value, i) => {
        if (!Number.isFinite(value)) this._fail('not-finite', name + 'each coordinate and dimension must be a finite number');
        const up = kind === 4 ? i < 2 : i === 1 || i === 4;
        const n = Math.round(value * (up ? this.#rise : 256));
        if (n < -32768 || n > 32767) this._fail('argument', name + 'dimension out of range');
        record.push(n & 255, n >> 8 & 255);
        return n;
      });
      const cone = kind === 2 && (!v[6] || !v[7]);
      const triangles = [12, 12, cone ? 32 : 64, 288, 4 * points - 4][kind];
      const vertices = [24, 24, cone ? 67 : 100, 187, 3 * triangles][kind];
      if (this.#shapes === MAX_SHAPES) this._fail('shapes', name + 'an outside has at most ' + MAX_SHAPES + ' shapes');
      if (this.#vertices + vertices > MAX_VERTICES) this._fail('vertices', name + 'an outside has at most ' + MAX_VERTICES + ' vertices');
      if (this.#triangles + triangles > MAX_TRIANGLES) this._fail('triangles', name + 'an outside has at most ' + MAX_TRIANGLES + ' triangles');
      this.#vertices += vertices;
      this.#triangles += triangles;
      this.#shapes++;
      this.#records.push(...record);
      return this;
    }

    box(x, y, z, width, height, depth, colour = 0xffffff, finish = 'matte') {
      return this.#write(0, [x,y,z,width,height,depth], colour, finish);
    }
    beam(a, b, width, depth, colour = 0xffffff, finish = 'matte') {
      return this.#write(1, [...this.#point('beam',a), ...this.#point('beam',b), width, depth], colour, finish);
    }
    cylinder(a, b, baseRadius, topRadius, colour = 0xffffff, finish = 'matte') {
      return this.#write(2, [...this.#point('cylinder',a), ...this.#point('cylinder',b), baseRadius, topRadius], colour, finish);
    }
    ellipsoid(center, radii, colour = 0xffffff, finish = 'matte') {
      return this.#write(3, [...this.#point('ellipsoid',center), ...this.#point('ellipsoid',radii)], colour, finish);
    }
    extrusion(profile, bottom, top, colour = 0xffffff, finish = 'matte') {
      if (!Array.isArray(profile) || profile.length < 3 || profile.length > 16) this._fail('argument', 'extrusion(): expected 3 to 16 convex XZ points');
      const values = [bottom,top];
      for (const point of profile) values.push(...this.#point('extrusion',point,2));
      return this.#write(4, values, colour, finish, profile.length);
    }
    // What is on a sheet goes out as text and is read outside, where whatever is wrong with it is told (extras/block/WallSheets.ts).
    sheet(look) {
      if (this.#error) throw this.#error;
      if (!look || typeof look !== 'object' || Array.isArray(look)) this._fail('argument', 'sheet(): expected an object with size, color and paint');
      if (this.#sheets.length === MAX_SHEETS) this._fail('argument', 'sheet(): an outside has at most ' + MAX_SHEETS + ' sheets');
      const far = finishes.indexOf(look.far === undefined ? 'matte' : look.far);
      if (far < 0 || far === ROOMS) this._fail('argument', 'sheet(): unknown far, choose ' + finishes.slice(0, ROOMS).join(', '));
      let text;
      try { text = JSON.stringify(look); } catch (_) { this._fail('argument', 'sheet(): expected plain numbers, texts and lists'); }
      this.#paint.push(text.replace(/[^\x20-\x7e]/g, letter => '\\u' + letter.charCodeAt(0).toString(16).padStart(4, '0')));
      if (this.#paint.join().length + 2 > MAX_PAINT) this._fail('argument', 'sheet(): the sheets of an outside have at most ' + MAX_PAINT + ' characters');
      const sheet = Object.freeze({ sheet: this.#sheets.length + 1 });
      this.#sheets.push({ sheet, far });
      return sheet;
    }
    #numbers(name, value, length, low, high) {
      const list = length === 1 ? [value] : value;
      if (!Array.isArray(list) || list.length !== length || !list.every(n => typeof n === 'number' && Number.isFinite(n))) this._fail('argument', name + (length === 1 ? ' is a number' : ' is a list of ' + length + ' numbers'));
      if (!list.every(n => n >= low && n <= high)) this._fail('argument', name + ' goes from ' + low + ' to ' + high);
      return list;
    }

    // What moves goes out as poses: `at` is asked here for each of them, and never again.
    motion(given) {
      if (this.#error) throw this.#error;
      const name = 'motion(): ';
      if (!given || typeof given !== 'object' || typeof given.at !== 'function') this._fail('argument', name + 'expected an object with seconds and at, a function that gives a pose for a time from 0 to 1');
      const { seconds, keys = 16, around = [0, 0, 0], at, blend = 'smooth' } = given;
      for (const key of Object.keys(given)) if (!['seconds', 'keys', 'around', 'at', 'blend'].includes(key)) this._fail('argument', name + 'there is no ' + key.slice(0, 24) + ', use seconds, keys, around, at and blend');
      this.#numbers(name + 'seconds', seconds, 1, 0.5, 600);
      if (!Number.isInteger(keys) || keys < 2 || keys > MAX_KEYS) this._fail('argument', name + 'keys is a whole number from 2 to ' + MAX_KEYS);
      this.#numbers(name + 'around', around, 3, -500, 500);
      if (!Object.hasOwn(BLENDS, blend)) this._fail('argument', name + 'choose the blend from ' + Object.keys(BLENDS).join(', '));
      if (this.#motions.length === MAX_MOTIONS) this._fail('argument', name + 'an outside has at most ' + MAX_MOTIONS + ' motions. Many groups can have the same one');
      const poses = [], turns = [];
      for (let i = 0; i <= keys; i++) {
        const pose = at(i / keys), when = name + 'at(' + +(i / keys).toFixed(3) + ')';
        if (!pose || typeof pose !== 'object') this._fail('argument', when + ' gave no pose. Return an object with any of move, turn, scale and glow');
        for (const key of Object.keys(pose)) if (!['move', 'turn', 'scale', 'glow'].includes(key)) this._fail('argument', when + ' has no ' + key.slice(0, 24) + ', use move, turn, scale and glow');
        const { move = [0, 0, 0], turn = [0, 0, 0], scale = 1, glow = 1 } = pose;
        this.#numbers(when + '.move', move, 3, -500, 500);
        this.#numbers(when + '.turn', turn, 3, -1e6, 1e6);
        const large = Array.isArray(scale) ? scale : [scale, scale, scale];
        this.#numbers(when + '.scale', large, 3, 0, 7.9);
        this.#numbers(when + '.glow', glow, 1, 0, 1);
        // Around x first, then around y and then around z.
        const [[a, d], [b, e], [c, f]] = turn.map(degrees => { const half = degrees * Math.PI / 360; return [Math.sin(half), Math.cos(half)]; });
        const quaternion = [a * e * f - d * b * c, d * b * f + a * e * c, d * e * c - a * b * f, d * e * f + a * b * c];
        poses.push([
          ...move.map((metres, axis) => Math.round(metres * (axis === 1 ? this.#rise : 256))),
          ...quaternion.map(n => Math.round(n * 32767)), ...large.map(n => Math.round(n * 4096)), Math.round(glow * 4096),
        ]);
        if (poses[i].some(n => n < -32768 || n > 32767)) this._fail('argument', when + ' moves too far');
        turns.push(turn);
      }
      const same = (a, b) => Math.abs(a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6]) / 32767 ** 2;
      // It comes back to where it began, or it is back there at once.
      const [begins, ends] = [poses[0], poses[keys]], jumps = begins.some((n, i) => (i < 3 || i > 6) && Math.abs(n - ends[i]) > 2) || same(begins, ends) < 0.99999;
      if (blend !== 'step') {
        let whole = 0;
        for (let i = 0; i < keys; i++) {
          const goes = Math.max(...turns[i].map((degrees, axis) => Math.abs(degrees - turns[i + 1][axis])));
          // Whoever counts degrees from 0 again after 360 does so once.
          const again = Math.abs(goes - 360) < 20 && !whole++;
          if (same(poses[i], poses[i + 1]) < Math.cos(MOST_TURN * Math.PI / 360) || (goes > MOST_TURN && !again)) this._fail('argument', name + 'it turns by more than ' + MOST_TURN + ' degrees from one key to the next: use more keys, or let it go round less often and in fewer seconds');
        }
      }
      const kept = jumps ? poses : poses.slice(0, keys), columns = [];
      let has = BLENDS[blend] | (jumps ? JUMPS : 0);
      for (const [bit, from, to, plain] of [[1, 0, 3, [0, 0, 0]], [2, 3, 7, [0, 0, 0, 32767]], [4, 7, 10, [4096, 4096, 4096]], [8, 10, 11, [4096]]]) {
        if (kept.every(pose => plain.every((n, i) => pose[from + i] === n))) continue;
        has |= bit;
        for (let i = from; i < to; i++) for (const pose of kept) columns.push(pose[i]);
      }
      if (!(has & 15)) this._fail('argument', name + 'nothing of it ever moves');
      const often = flashes(poses.map(pose => { const [x, y, z] = pose.slice(7, 10); return pose[10] * Math.max(x * y, y * z, x * z); })) / seconds;
      if (often > MAX_FLASHES) this._fail('argument', name + 'it flashes ' + +often.toFixed(1) + ' times a second, and at most ' + MAX_FLASHES + ' are allowed, since more can give people a seizure: take more seconds or fewer flashes');
      const token = Object.freeze({ motion: this.#motions.length + 1 });
      this.#motions.push({ token, around, seconds, numbers: [has | keys << 8, Math.round(3600 / seconds), ...columns] });
      return token;
    }

    moving(motion, draw, { delay = 0, around } = {}) {
      if (this.#error) throw this.#error;
      const name = 'moving(): ', number = this.#motions.findIndex(one => one.token === motion);
      if (number < 0) this._fail('argument', name + 'expected a motion of this mesh and a function that draws what has it');
      if (typeof draw !== 'function') this._fail('argument', name + 'expected a function that draws what moves');
      if (this.#moves) this._fail('argument', name + 'what moves cannot have something in it that moves by itself: work out both in one motion');
      if (this.#groups.length === MAX_GROUPS) this._fail('argument', name + 'an outside has at most ' + MAX_GROUPS + ' moving groups');
      const { seconds } = this.#motions[number], [later] = this.#numbers(name + 'delay', delay, 1, -1e6, 1e6);
      const place = this.#numbers(name + 'around', around ?? this.#motions[number].around, 3, -500, 500).map((metres, axis) => Math.round(metres * (axis === 1 ? this.#rise : 256)));
      if (place.some(n => n < -32768 || n > 32767)) this._fail('argument', name + 'around is too far off');
      const first = this.#shapes;
      this.#moves = true;
      try { draw(this); } finally { this.#moves = false; }
      this.#moving += this.#shapes - first;
      if (this.#moving > MAX_MOVING) this._fail('argument', name + 'at most ' + MAX_MOVING + ' shapes of an outside can move, and this makes it ' + this.#moving + '. Let what stands still be outside of moving()');
      if (this.#shapes > first) this.#groups.push({ number, first, count: this.#shapes - first, numbers: [Math.round((later / seconds - Math.floor(later / seconds)) * 65536) & 65535, place] });
      return this;
    }

    #written() {
      // Only the motions that something has.
      const used = [...new Set(this.#groups.map(group => group.number))], numbers = used.flatMap(n => this.#motions[n].numbers);
      let last = 0;
      numbers.push(this.#groups.length);
      for (const { number, first, count, numbers: [delay, place] } of this.#groups) {
        numbers.push(used.indexOf(number), delay, first - last, count, ...place);
        last = first + count;
      }
      const length = numbers.length * 2;
      this.#records.push(MOTION, used.length, length & 255, length >> 8 & 255, length >> 16, 0);
      for (const n of numbers) this.#records.push(n & 255, n >> 8 & 255);
    }

    finish() {
      if (this.#error) throw this.#error;
      if (this.#groups.length) this.#written();
      if (this.#paint.length && this.#shapes) {
        let text = '[' + this.#paint.join() + ']';
        if (text.length % 2) text += ' ';
        this.#records.push(PAINT, this.#paint.length, text.length & 255, text.length >> 8 & 255, text.length >> 16, 0);
        for (let i = 0; i < text.length; i++) this.#records.push(text.charCodeAt(i));
      }
      return { vertices:this.#vertices, triangles:this.#triangles, buffer:Uint8Array.from(this.#records).buffer };
    }
  }
  return { MeshBuilder, MeshError };
})();
