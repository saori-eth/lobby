// THE PAINTER of sculpted avatars: one shader that paints the pictures of all of them, by the numbers that ./SculptCanvas makes of their strokes. It never
// sees more of an avatar than those. It runs once for each, over its mesh laid out flat, and so may take its time: a picture of the world never pays for it.
//
// Two pictures come of it. The first is the colour, in the numbers of a screen, and how much light comes to a place, up to 0.8. Above that it shines by
// itself. The second is which way the surface leans off the mesh, how rough it is and how much metal.
//
// A stroke says a colour, a finish and how high it is. What it does not say, and nobody has to, is done here: it is darker where things meet and beside
// whatever stands out, and each finish has its grain.
//
// The recipe of strokes and most of this shader are those of the painted vehicles, which have edges to wear and dirt to gather besides. One painter for
// both is meant to come of them.
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, abs, array, atan, attribute, dFdx, dFdy, dot, float, floor, fract, int, ivec2, max, min, mix, mrt, oneMinus, property, select, sign, smoothstep, sqrt, texture3D, textureLoad, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { HEAD, KIND, ROW, ROWS, SAYS, SPACE, WIDE, type Sheet } from './SculptCanvas';
import { Cells } from './SculptCells';
import { MADE } from './SculptStrokes';

type Scalar = THREE.Node<'float'>;
type Whole = THREE.Node<'int'>;
type Vec2 = THREE.Node<'vec2'>;
type Vec3 = THREE.Node<'vec3'>;
type Vec4 = THREE.Node<'vec4'>;

/** What each finish is like: how rough, how much metal, and how much of leather's grain, of a weave, of brushing and of a cast it has. */
const LOOK: Record<typeof MADE[number], [rough: number, metal: number, grain: number, weave: number, brushed: number, cast: number]> = {
  paint: [0.24, 0.3, 0, 0, 0, 0], satin: [0.52, 0, 0, 0, 0, 0.35], metal: [0.36, 1, 0, 0, 1, 0.12], chrome: [0.14, 1, 0, 0, 0.1, 0], rubber: [0.82, 0, 0, 0, 0, 1], leather: [0.58, 0, 1, 0, 0, 0],
  carbon: [0.3, 0.3, 0, 1, 0, 0], glass: [0.1, 0.3, 0, 0, 0, 0], glow: [0.3, 0, 0, 0, 0, 0], cloth: [0.9, 0, 0, 0, 0, 0], skin: [0.6, 0, 0, 0, 0, 0],
};
/** The ways that light comes from, spread evenly. */
const RAYS = 20, WAYS = Array.from({ length: RAYS }, (_, i) => { const y = 1 - (2 * i + 1) / RAYS, out = Math.sqrt(1 - y * y), angle = i * 2.39996; return vec3(Math.cos(angle) * out, y, Math.sin(angle) * out); });

const scatter = Fn(([at]: [Vec3]) => {
  const p = fract(at.mul(0.1031)).toVar();
  p.addAssign(dot(p, p.zyx.add(31.32)));
  return fract(p.x.add(p.y).mul(p.z));
});
/** From 0 to 1, smoothly from place to place, about 1 apart. */
const noise = Fn(([at]: [Vec3]) => {
  const cell = floor(at).toVar(), t = fract(at).toVar(), s = t.mul(t).mul(oneMinus(t.mul(2)).add(2)).toVar(), of = (x: number, y: number, z: number) => scatter(cell.add(vec3(x, y, z)) as Vec3) as unknown as Scalar;
  const row = (y: number, z: number) => mix(of(0, y, z), of(1, y, z), s.x);
  return mix(mix(row(0, 0), row(1, 0), s.y), mix(row(0, 1), row(1, 1), s.y), s.z);
});
const cloud = (at: Vec3): Scalar => noise(at) as unknown as Scalar;

/** How it is all looked up while it is painted. */
class Easel {
  readonly table = Object.assign(new THREE.DataTexture(new Float32Array(ROW * ROWS * 4), ROW, ROWS, THREE.RGBAFormat, THREE.FloatType), { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, needsUpdate: true });
  readonly cells = Object.assign(new THREE.Data3DTexture(new Uint8Array(Cells.COUNTS[0] * Cells.COUNTS[1] * Cells.COUNTS[2]), ...Cells.COUNTS), { format: THREE.RedFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, unpackAlignment: 1, needsUpdate: true });
  readonly low = uniform(new THREE.Vector3());
  readonly size = uniform(16);
  /** Which way up a picture is, which the two kinds of renderer do not agree on. */
  readonly up = uniform(-1);
  /** How many pixels wide it is painted. */
  readonly wide = uniform(1024);
  readonly material = new THREE.NodeMaterial();

  constructor() {
    const { material } = this;
    material.side = THREE.DoubleSide;
    material.depthTest = material.depthWrite = material.fog = false;
    material.vertexNode = Fn(() => { const uv = attribute('uv', 'vec2'); return vec4(uv.x.mul(2).sub(1), uv.y.mul(2).sub(1).mul(this.up), 0, 1); })();
    // The second picture is written down on the way to the first.
    const lie = property('vec4', 'sculptLie');
    material.fragmentNode = mrt({ colour: Fn(() => this.#paint(lie as unknown as THREE.PropertyNode<'vec4'>))(), lie });
  }

  #at(index: Whole): Vec4 { return textureLoad(this.table, ivec2(index.bitAnd(ROW - 1), index.shiftRight(Math.log2(ROW)))) as unknown as Vec4; }

  /** How far `p` is from a path of so many segments that begins at `first`, how far along it that is, how far aside, and how far beyond its ends. It is below 0 inside of one that is closed, if `closed`. */
  #path(p: Vec2, first: Whole, many: Whole, closed: THREE.Node<'bool'>): Vec4 {
    const least = float(1e12).toVar(), along = float(0).toVar(), aside = float(0).toVar(), beyond = float(0).toVar(), inside = float(1).toVar(), from = this.#at(first).xyz.toVar();
    Loop({ start: int(0), end: many, type: 'int', condition: '<' }, ({ i }) => {
      const to = this.#at(first.add(i as unknown as Whole).add(1)).xyz.toVar(), way = to.xy.sub(from.xy).toVar(), here = p.sub(from.xy).toVar(), long = max(dot(way, way), 1e-6).toVar();
      const t = dot(here, way).div(long).toVar(), off = here.sub(way.mul(t.clamp(0, 1))).toVar(), far = dot(off, off).toVar();
      If(far.lessThan(least), () => {
        const by = sqrt(long).toVar();
        least.assign(far);
        along.assign(from.z.add(t.mul(by)));
        aside.assign(way.x.mul(here.y).sub(way.y.mul(here.x)).div(by));
        beyond.assign(max(select((i as unknown as Whole).equal(0), t.negate(), float(-1)), select((i as unknown as Whole).equal(many.sub(1)), t.sub(1), float(-1))).mul(by));
      });
      // Each edge that is crossed on the way out turns it over.
      If(select(from.y.lessThanEqual(p.y), int(1), int(0)).notEqual(select(to.y.lessThanEqual(p.y), int(1), int(0))), () => {
        If(here.x.lessThan(way.x.mul(here.y).div(way.y)), () => { inside.assign(inside.negate()); });
      });
      from.assign(to);
    });
    const far = sqrt(least).toVar();
    return vec4(select(closed, far.mul(inside), far), along, select(closed, far.mul(inside), aside), beyond) as unknown as Vec4;
  }

  #paint(second: THREE.PropertyNode<'vec4'>): Vec4 {
    const place = attribute('place', 'vec3').toVar(), normal = attribute('facing', 'vec3').normalize().toVar(), way = attribute('way', 'vec2').toVar(), ground = attribute('ground', 'vec4').toVar(), list = attribute('list', 'vec2');
    const fine = attribute('scale', 'float').mul(this.wide).toVar(), pixel = float(1).div(fine).toVar();
    // The last number is whether it is all of one colour where nothing is painted on it: cloth and skin are, and what is made of anything else has a little of a cloud in it.
    const looks = array(MADE.map((name) => vec4(LOOK[name][0], LOOK[name][1], name === 'glow' ? 1 : 0, name === 'cloth' || name === 'skin' ? 1 : 0))), grains = array(MADE.map((name) => vec4(LOOK[name][2], LOOK[name][3], LOOK[name][4], LOOK[name][5])));
    const finish = (which: Scalar): [Vec4, Vec4] => { const i = int(which.add(0.5)); return [looks.element(i) as unknown as Vec4, grains.element(i) as unknown as Vec4]; };
    const [look0, grain0] = finish(ground.w), colour = ground.rgb.toVar(), look = look0.toVar(), grain = grain0.toVar(), high = float(0).toVar(), open = float(1).toVar();
    const patch = cloud(place.mul(0.021) as Vec3).mul(0.6).add(cloud(place.mul(0.06).add(9) as Vec3).mul(0.4)).toVar(), start = int(list.x.add(0.5)).toVar();

    Loop({ start: int(0), end: int(list.y.add(0.5)), type: 'int', condition: '<' }, ({ i }) => {
      const head = int(this.#at(start.add(i as unknown as Whole)).x.add(0.5)).toVar(), told = this.#at(head).toVar(), box = this.#at(head.add(1)).toVar();
      const kind = int(told.x.add(0.5)).toVar(), space = int(told.y.add(0.5)).toVar(), many = int(told.z.add(0.5)).toVar(), flags = int(told.w.add(0.5)).toVar(), round = flags.bitAnd(4).notEqual(0), marked = flags.bitAnd(8).notEqual(0);
      const p = select(space.equal(SPACE.side), place.zy, select(space.equal(SPACE.top), place.xz, select(space.equal(SPACE.front), place.xy, way))).toVar() as unknown as Vec2;
      If(p.x.greaterThan(box.x).and(p.y.greaterThan(box.y)).and(p.x.lessThan(box.z)).and(p.y.lessThan(box.w)), () => {
        const how = this.#at(head.add(2)).toVar(), dye = this.#at(head.add(3)).toVar(), own = this.#at(head.add(4)).toVar(), bars = this.#at(head.add(5)).toVar(), into = this.#at(head.add(6)).toVar(), run = this.#at(head.add(7)).toVar(), last = this.#at(head.add(8)).toVar(), first = head.add(HEAD).toVar();
        // How far it is from its edge, below 0 inside, and where along it and beside it.
        const swung = vec2(0).toVar(), far = float(-1e4).toVar(), along = p.x.toVar(), aside = p.y.toVar(), half = how.x.toVar();
        If(kind.equal(KIND.line).or(kind.equal(KIND.area)), () => {
          const found = this.#path(p, first, many, kind.equal(KIND.area)).toVar();
          along.assign(found.y);
          aside.assign(found.z);
          far.assign(select(kind.equal(KIND.area), select(half.lessThan(0), found.x, abs(found.x).sub(half)), select(round.or(found.w.lessThan(0)), found.x.sub(half), max(abs(found.z).sub(half), found.w))));
          first.addAssign(many.add(1));
        }).ElseIf(kind.equal(KIND.ring).or(kind.equal(KIND.disc)), () => {
          const middle = select(marked, this.#at(first), own).toVar(), out = p.sub(middle.xy).toVar();
          const off = out.length().sub(middle.z).toVar();
          If(kind.equal(KIND.ring), () => {
            aside.assign(off);
            swung.assign(vec2(out.length(), middle.z));
            along.assign(fract(atan(out.x, out.y).div(Math.PI * 2)).mul(middle.z).mul(Math.PI * 2));
          });
          far.assign(select(half.lessThan(0), off, abs(off).sub(half)));
        }).ElseIf(kind.equal(KIND.text), () => {
          const from = p.sub(own.xy).mul(last.zw).toVar(), [c, s] = [own.w.cos(), own.w.sin()], dots = vec2(from.x.mul(c).add(from.y.mul(s)), from.y.mul(c).sub(from.x.mul(s))).mul(float(7).div(own.z)).toVar();
          const column = int(floor(dots.x)).toVar(), row = int(6).sub(int(floor(dots.y))).toVar(), letter = column.div(6).toVar(), dot_ = column.sub(letter.mul(6)).toVar();
          far.assign(1e4);
          If(dots.x.greaterThan(0).and(row.greaterThanEqual(0)).and(row.lessThan(7)).and(letter.lessThan(many)).and(dot_.lessThan(5)), () => {
            const two = this.#at(first.add(letter.shiftRight(1))).toVar(), rows = select(letter.bitAnd(1).equal(0), two.xy, two.zw).toVar(), upper = row.lessThan(4);
            const bits = int(select(upper, rows.x, rows.y).add(0.5)), shift = select(upper, int(3), int(6)).sub(row).mul(5).add(int(4).sub(dot_));
            far.assign(select(bits.shiftRight(shift).bitAnd(1).equal(1), float(-1e4), float(1e4)));
          });
        });
        If(marked, () => {
          const end = this.#at(first).toVar(), most = select(kind.equal(KIND.ring), end.w, end.x), which = floor(along.sub(own.w).div(own.z).add(0.5)).clamp(0, select(kind.equal(KIND.line), most, float(1e5))).toVar();
          // Those of a ring stand straight on it, however long they are.
          const on = along.sub(own.w).sub(which.mul(own.z)).toVar(), turn = on.div(max(swung.y, 1)).toVar();
          If(swung.y.greaterThan(0), () => {
            on.assign(swung.x.mul(turn.sin()));
            aside.assign(swung.x.mul(turn.cos()).sub(swung.y));
          });
          const out = abs(vec2(on, aside)).toVar(), least = min(own.x, own.y).toVar(), over = out.sub(own.xy.sub(least)).toVar();
          far.assign(select(round, max(over, 0).length().add(min(max(over.x, over.y), 0)).sub(least), max(out.x.sub(own.x), out.y.sub(own.y))));
        });
        If(bars.x.greaterThan(0), () => {
          // They go along a line and a ring, and straight across everything else.
          const bar = select(kind.equal(KIND.line).or(kind.equal(KIND.ring)), vec2(along, aside), p);
          far.assign(max(far, abs(fract(bar.x.mul(bars.z.cos()).add(bar.y.mul(bars.z.sin())).div(bars.x)).sub(0.5)).mul(bars.x).sub(bars.y)));
        });

        const side = select(space.equal(SPACE.side), normal.x, select(space.equal(SPACE.top), normal.y, normal.z)).toVar(), which = flags.bitAnd(3), towards = select(which.equal(0), abs(side), select(which.equal(1), side, side.negate()));
        const depth = select(space.equal(SPACE.side), select(which.equal(0), abs(place.x), place.x), select(space.equal(SPACE.top), place.y, place.z)), within = select(depth.greaterThanEqual(last.x).and(depth.lessThanEqual(last.y)), float(1), float(0));
        const seen = select(space.lessThan(SPACE.around), smoothstep(0.06, 0.24, towards).mul(within), float(1)).mul(how.w).mul(oneMinus(bars.w.mul(smoothstep(0.42, 0.6, patch)))).toVar();
        const edge = max(how.z, pixel.mul(0.7)).toVar(), much = oneMinus(smoothstep(edge.negate(), edge, far)).toVar();
        const gone = select(run.x.equal(0).and(run.y.equal(0)), along, dot(p, run.xy).sub(run.z)).mul(run.w).clamp(0, 1).toVar();
        seen.mulAssign(select(into.w.equal(1), oneMinus(gone), float(1)));
        // Beside what stands out, and at the foot of the walls of what is sunk, it is darker.
        const by = how.y.toVar(), foot = oneMinus(smoothstep(0, abs(by).mul(1.3).add(pixel), abs(far))).toVar();
        open.mulAssign(oneMinus(select(by.greaterThan(0), oneMinus(much).mul(foot).mul(by.div(5).min(1)).mul(0.5), much.mul(by.negate().div(7).clamp(0, 1)).mul(foot.mul(0.6).add(0.08))).mul(seen)));
        much.mulAssign(seen);
        high.addAssign(by.mul(much));
        If(dye.x.greaterThanEqual(0), () => { colour.assign(mix(colour, select(into.w.greaterThan(1.5), mix(dye.xyz, into.xyz, gone), dye.xyz), much)); });
        If(dye.w.greaterThanEqual(0), () => {
          const [next, skin] = finish(dye.w);
          look.assign(mix(look, next, much));
          grain.assign(mix(grain, skin, much));
        });
      });
    });

    // WHAT EACH IS MADE OF shows close by. A coat of lacquer hides most of it.
    const lacquer = smoothstep(0, 0.2, abs(look.y.sub(0.3))).mul(0.8).add(0.2).toVar(), clouded = lacquer.mul(oneMinus(look.w)).toVar();
    const [small, mid] = [cloud(place.mul(0.42) as Vec3).toVar(), cloud(place.mul(0.11) as Vec3).toVar()], glows = look.z.toVar();
    const along = way.div(5.2).toVar(), over = fract(along.x.add(along.y).mul(0.5)).toVar(), thread = select(over.lessThan(0.5), fract(along.x), fract(along.y)), light = select(over.lessThan(0.5), float(1), float(0)).toVar();
    const brush = cloud(vec3(way.x.mul(0.03), way.y.mul(0.9), 3) as Vec3).sub(0.5).toVar(), hide = abs(cloud(place.mul(0.3) as Vec3).sub(0.5)).mul(-1.6).add(small.mul(0.4)).toVar();
    high.addAssign(hide.mul(grain.x).add(small.mul(grain.w).mul(0.45)).add(thread.mul(oneMinus(thread)).mul(grain.y).mul(1.6)));
    colour.mulAssign(oneMinus(grain.y.mul(oneMinus(light)).mul(0.4)).mul(brush.mul(grain.z).mul(0.22).add(1)).mul(mid.sub(0.5).mul(0.1).mul(oneMinus(glows)).mul(clouded).add(1)));
    look.x.addAssign(brush.mul(grain.z).mul(0.16).add(mid.sub(0.5).mul(0.09).mul(clouded)).sub(light.mul(grain.y).mul(0.08)));

    // HOW MUCH LIGHT COMES TO IT, past everything else that is there.
    const from = place.sub(this.low).div(this.size).toVar(), sum = float(0).toVar(), all = float(0).toVar(), ways = array(WAYS), counts = vec3(...Cells.COUNTS);
    Loop({ start: int(0), end: int(RAYS), type: 'int', condition: '<' }, ({ i }) => {
      const ray = (ways.element(i as unknown as Whole) as unknown as Vec3).toVar(), faces = dot(ray, normal).toVar();
      If(faces.greaterThan(0.17), () => {
        const least = float(1).toVar();
        Loop({ start: int(0), end: int(7), type: 'int', condition: '<' }, ({ i: k }) => {
          const t = float(k).mul(float(k).mul(0.22).add(0.9)).add(0.5).toVar(), spot = from.add(normal.mul(1.35)).add(ray.mul(t)), there = (texture3D(this.cells, spot.zyx.div(counts), 0) as unknown as Vec4).x;
          least.assign(min(least, oneMinus(there.mul(oneMinus(t.div(15))).mul(1.6).min(1))));
        });
        sum.addAssign(least.mul(faces));
        all.addAssign(faces);
      });
    });
    const shade = sum.div(all.max(0.01)).mul(open).toVar();

    // WHICH WAY IT LEANS is how its height changes from one pixel to the next, both ways of the picture.
    const down = sign(dFdy(attribute('uv', 'vec2').y)), steep = vec2(dFdx(high), dFdy(high).mul(down)).mul(fine).clamp(-1.6, 1.6), lie = vec3(steep.negate(), 1).normalize();
    second.assign(vec4(lie.xy.mul(0.5).add(0.5), look.x.clamp(0.04, 1), look.y.clamp(0, 1)));
    return vec4(colour.clamp(0, 1), mix(shade.mul(0.8).clamp(0, 0.8), float(1), glows)) as unknown as Vec4;
  }
}

const camera = new THREE.OrthographicCamera();

/** One that paints one avatar after the other, each in several steps, so that no picture of the world waits long for it. */
export class SculptPainter {
  readonly #easel = new Easel();
  /** What it paints on, as wide as the largest picture there is. */
  readonly sheet: THREE.RenderTarget;
  /** Another one for the colours alone, which are read back from the graphics card. */
  readonly #small: THREE.RenderTarget;
  readonly #scene = new THREE.Scene();
  readonly #mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.#easel.material);
  #steps: Sheet['steps'] = [];
  #next = 0;

  /** `wide` is how many pixels the largest picture is wide, and `still` how many the one is that is read back. */
  constructor(wide: number, still: number) {
    const target = (size: number, mipmaps: boolean) => {
      const made = new THREE.RenderTarget(size, size, { count: 2, depthBuffer: false, generateMipmaps: mipmaps, minFilter: mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter });
      for (const [i, name] of ['colour', 'lie'].entries()) Object.assign(made.textures[i], { name, colorSpace: THREE.NoColorSpace });
      return made;
    };
    this.sheet = target(wide, true);
    this.#small = target(still, false);
    this.#mesh.frustumCulled = false;
    this.#scene.add(this.#mesh);
    this.#lay(new Float32Array(WIDE * 3), new Uint32Array(3));
  }

  #lay(corners: Float32Array, index: Uint32Array): void {
    this.#mesh.geometry.dispose();
    const geometry = (this.#mesh.geometry = new THREE.BufferGeometry()), buffer = new THREE.InterleavedBuffer(corners, WIDE);
    let at = 0;
    for (const [name, count] of SAYS) {
      geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, count, at));
      at += count;
    }
    // The renderer counts the corners by this one.
    geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 4));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
  }

  /** Lays out what is painted next. */
  begin({ corners, index, steps, table, cells, low, size }: Sheet): void {
    const easel = this.#easel;
    this.#lay(corners, index);
    this.#steps = steps;
    this.#next = 0;
    (easel.table.image.data as Float32Array).set(table);
    (easel.cells.image.data as Uint8Array).set(cells);
    easel.table.needsUpdate = easel.cells.needsUpdate = true;
    easel.low.value.set(...low);
    easel.size.value = size;
  }

  /** Paints so much more of it, in thousands of segments. Says whether that was the last of it. */
  step(renderer: THREE.WebGPURenderer, work: number): boolean {
    const [from] = this.#steps[this.#next], first = this.#next === 0;
    let count = 0;
    for (let done = 0; this.#next < this.#steps.length && (!count || done + this.#steps[this.#next][2] <= work); this.#next++) {
      count += this.#steps[this.#next][1];
      done += this.#steps[this.#next][2];
    }
    const last = this.#next === this.#steps.length;
    // The smaller sizes are made once, of all of it.
    for (const texture of this.sheet.textures) texture.mipmapsAutoUpdate = last;
    this.#draw(renderer, this.sheet, from, count, first);
    return last;
  }

  #draw(renderer: THREE.WebGPURenderer, to: THREE.RenderTarget, from: number, count: number, clear: boolean): void {
    const before = renderer.getRenderTarget(), color = renderer.getClearColor(new THREE.Color() as never), alpha = renderer.getClearAlpha(), clears = renderer.autoClear;
    const { isWebGLBackend: webgl } = renderer.backend as { isWebGLBackend?: boolean };
    this.#easel.up.value = webgl ? 1 : -1;
    this.#easel.wide.value = to.width;
    this.#mesh.geometry.setDrawRange(from, count);
    try {
      renderer.setRenderTarget(to);
      renderer.autoClear = false;
      if (clear) {
        renderer.setClearColor(0x606060, 0.6);
        renderer.clear();
      }
      renderer.render(this.#scene, camera);
    } finally {
      renderer.setRenderTarget(before);
      renderer.setClearColor(color, alpha);
      renderer.autoClear = clears;
    }
  }

  /** The colours of what is laid out, small and painted all at once, for whoever draws it without the graphics card. */
  async colours(renderer: THREE.WebGPURenderer): Promise<Uint8Array> {
    const { width } = this.#small, { index } = this.#mesh.geometry;
    this.#draw(renderer, this.#small, 0, index!.count, true);
    const read = await renderer.readRenderTargetPixelsAsync(this.#small, 0, 0, width, width, 0);
    return new Uint8Array(read.buffer as ArrayBuffer, read.byteOffset, width * width * 4).slice();
  }

  end(): void {
    this.#lay(new Float32Array(WIDE * 3), new Uint32Array(3));
    this.#steps = [];
  }

  /**
   * Has the renderer build what it paints with, by painting nothing. Building ahead (`compileAsync`) is not for this: that goes on between the frames,
   * and has the renderer draw the world for the targets of this in the meantime.
   */
  prepare(renderer: THREE.WebGPURenderer): void {
    this.#steps = [[0, 3, 0]];
    this.#next = 0;
    this.step(renderer, 0);
  }

  dispose(): void {
    this.#mesh.geometry.dispose();
    this.#easel.material.dispose();
    this.#easel.table.dispose();
    this.#easel.cells.dispose();
    this.sheet.dispose();
    this.#small.dispose();
  }
}
