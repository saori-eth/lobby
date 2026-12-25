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
  // Above this height in metres a block has its heights in 1/64 m, so that they still fit in 16 bits.
  const TALL = 127;
  const finishes = ['matte', 'metal', 'glass', 'emissive', 'windows'];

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
      }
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
      if (far < 0) this._fail('argument', 'sheet(): unknown far, choose ' + finishes.join(', '));
      let text;
      try { text = JSON.stringify(look); } catch (_) { this._fail('argument', 'sheet(): expected plain numbers, texts and lists'); }
      this.#paint.push(text.replace(/[^\x20-\x7e]/g, letter => '\\u' + letter.charCodeAt(0).toString(16).padStart(4, '0')));
      if (this.#paint.join().length + 2 > MAX_PAINT) this._fail('argument', 'sheet(): the sheets of an outside have at most ' + MAX_PAINT + ' characters');
      const sheet = Object.freeze({ sheet: this.#sheets.length + 1 });
      this.#sheets.push({ sheet, far });
      return sheet;
    }
    finish() {
      if (this.#error) throw this.#error;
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
