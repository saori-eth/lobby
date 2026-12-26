// A box that is a stack of open rooms (the finish `rooms`): each some 8 m wide, open to the street behind one pane, and in it a small lit place with houses, stairs, a landing, a water tank and
// plants. A host sends one box for it. What is in the rooms is worked out here for each pixel, by following the ray of the eye into the room behind it until it meets something. So a room
// has its depth from wherever it is looked at, a room at a corner is seen into from both sides, and a wall of a thousand of them costs as many triangles as one.
//
// WHAT IS IN A ROOM goes by where in the world it is, so that every page has the same in it, today and tomorrow. Some sides of the rooms are closed: walls with windows of their own.
//
// THE TIDE. A box that is white takes its light from the city: it passes through all of `HUES` in `TIDE` seconds, by the clock of the world, so that people who stand beside each other see
// the same, and it runs over the city as a wave. Each room changes over at a moment of its own, a little before or after those beside it. Some take another colour than the rest for a while, and
// some go dark before it begins anew, with small lights on their walls, and come on one after the other. A box of any other colour is lit in that.
//
// FAR OFF a pixel covers more than there is to see. So what is in the rooms goes first, then their walls, and in the end a room is one light. What is in them goes sooner where a person has chosen
// to have the detail of blocks end nearer (`detail`).

import {
  Fn, If, abs, attribute, cameraPosition, clamp, dot, exp, float, floor, fract, max, min, mix, positionWorld,
  reflect, renderGroup, select, sign, smoothstep, step, texture, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { endingHere } from '../world/distance';
import { land, raised } from '../world/relief';
import { skyUV } from '../world/skyTexture';
import type { Haze } from '../light/Haze';
import { MIRRORS, detail, parted, pixel } from './BuildingMaterial';
import type { Corners } from './OutsideMaterial';

type Float = THREE.Node<'float'>;
type Bool = THREE.Node<'bool'>;
type Vec2 = THREE.Node<'vec2'>;
type Vec3 = THREE.Node<'vec3'>;
type Vec4 = THREE.Node<'vec4'>;

/** About how large a room is, in metres. As many whole ones as fit best are in a box. */
export const ROOM = [8, 7, 8] as const;
/** The light of the city, one colour after the other, as they are on the screen. */
const HUES = [0xff8a24, 0xff8814, 0xffaa00, 0x2cc832, 0x00c8b0, 0x0aa8ff, 0x4a68ff, 0xa456ff, 0xff4ccc, 0xff4c8c, 0x16bcf8, 0xb0d0e4];
/** What some rooms have while the others are pink, and what a few have while the others are orange. */
const TEAL = 0x00ccc0, RED = 0xf02c0c;
/** How long it takes to pass through all of them, in seconds, and over how many metres of the city there is all of them at once. */
const TIDE = 12, WAVE = 6000;
/** How far apart the rooms beside each other change over, as a share of all of it. */
const APART = 0.11;
/** How many of the sides of the rooms are closed. */
const CLOSED = 0.3;
/** How far the ledge of a roof goes out, and how far everything in a room keeps from its panes, in metres. */
const LEDGE = 0.12, CLEAR = 0.03;

const tide = uniform(0).setGroup(renderGroup);
/** Where the light of the city stands now, `now` being the milliseconds of the world's clock. */
export function flow(now: number): void { tide.value = (now / 1000 / TIDE) % 1; }

/** A display colour as the light it stands for, as the street's materials have it. */
const linear = (colour: number) => vec3(...[16, 8, 0].map((shift) => ((colour >> shift & 255) / 255) ** 2) as [number, number, number]) as unknown as Vec3;
const flat = <N extends THREE.Node>(node: N): N => varying(node as never).setInterpolation(THREE.InterpolationSamplingType.FLAT) as unknown as N;

/** Four numbers from 0 to 1 that hang on a place alone. */
function chance(place: Vec3): Vec4 {
  const a = fract(vec4(place.x, place.y, place.z, place.x).mul(vec4(0.1031, 0.103, 0.0973, 0.1099))).toVar();
  a.addAssign(dot(a, a.wzxy.add(33.33)));
  return fract(a.xxyz.add(a.yzzw).mul(a.zywx)).toVar() as unknown as Vec4;
}

/** The light of the city so far along `HUES`, 1 being once through all of them. */
function hue(at: Float): Vec3 {
  // It stays in each for a moment.
  const passes = fract(at).mul(HUES.length), along = floor(passes).add(smoothstep(0.12, 0.88, fract(passes)));
  return HUES.map((colour, i) => linear(colour).mul(abs(along.sub(i).add(1.5 * HUES.length).mod(HUES.length).sub(HUES.length / 2)).oneMinus().max(0)))
    .reduce((sum, one) => sum.add(one) as Vec3) as Vec3;
}

export function roomsMaterial(sky: THREE.Texture, haze: Haze, corners: Corners = parted(false)): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial(), { placed, up, away: near, rest } = corners;
  material.fog = false;
  const side = attribute('side', 'float') as unknown as Float;
  const out = side.lessThan(0).and(vec2(near, cameraPosition.y).length().greaterThan(MIRRORS));
  material.positionNode = select(out, vec3(0), placed.mul(vec3(1, side, 1)));
  raised(material, up);

  // The box: its lowest corner, how large it is, how many rooms are in it and how large each of them is.
  const from = attribute('partFrom', 'vec4') as unknown as Vec4, to = attribute('partTo', 'vec4') as unknown as Vec4;
  const whole = vec3(from.w, to.y.sub(from.y), to.w) as unknown as Vec3, size = flat(whole);
  const lowest = vec3(from.x.sub(from.w.div(2)), from.y, from.z.sub(to.w.div(2))) as unknown as Vec3, low = flat(lowest);
  const many = flat(max(floor(whole.div(vec3(...ROOM)).add(0.5)), 1) as unknown as Vec3);
  // Some graphics chips, of phones above all, round what they pass on from the corners to a pixel by some hundred thousandths of it. Of a place in the world that is a centimetre a kilometre from
  // the start, and all that is in a room would shake by several. So a pixel gets the way there from the eye, of which as much is far less than a pixel, and works out all else from that and
  // from where the eye is from the box, which is the same for all of it. In the ground a box is seen from as deep under it as the eye is above.
  // What moves is looked into as if it had stayed and the eye had moved.
  const viewer = vec3(cameraPosition.x, abs(cameraPosition.y).sub(up).mul(side), cameraPosition.z) as unknown as Vec3, eye = rest ? rest.eye(viewer) : viewer;
  const goes = varying((rest?.placed ?? placed).sub(eye)) as unknown as Vec3, stood = flat(eye.sub(lowest) as unknown as Vec3);
  const world = rest && (varying(placed) as unknown as Vec3), glow = rest && flat(rest.glow);
  const facing = flat(rest?.facing ?? corners.facing), stands = flat(up), turned = flat(side), tint = corners.tint;

  const across = positionWorld.xz.sub(cameraPosition.xz), away = across.length();
  const horizon = varying(endingHere(haze.horizon(across as unknown as Vec2, away as unknown as Float))) as unknown as Vec3;
  const air = varying(haze.before(away as unknown as Float).mul(haze.thinner(positionWorld.y as unknown as Float))) as unknown as Float;

  material.fragmentNode = Fn(() => {
    const n = facing.toVar(), looks = goes.toVar(), within = stood.add(looks).toVar(), p = world ?? low.add(within), far = looks.length().toVar();
    const d = looks.div(far).toVar(), straight = abs(dot(n, d)).max(0.12);
    /** How many metres of the wall a pixel covers. */
    const foot = far.mul(pixel).div(straight).toVar();

    // ---- which room it is ----
    const room = size.div(many).toVar(), cell = clamp(floor(within.sub(n.mul(0.02)).div(room)), vec3(0), many.sub(1)).toVar();
    // Where the pane is does not hang on how a place on it was rounded: else what stands right behind it would come and go.
    const q = mix(clamp(within.sub(cell.mul(room)), vec3(0), room), step(vec3(0), n).mul(room), step(vec3(0.5), abs(n))).toVar(), middle = low.add(cell.add(0.5).mul(room)).toVar();
    const name = floor(middle.mul(2).add(0.5)).toVar(), h = chance(name as unknown as Vec3);
    /** Whether the side of this room that faces this way is a wall. Whoever looks in and whoever looks out find the same. */
    const walled = (way: Vec3) => chance(name.add(way.mul(vec3(37, 61, 83))) as unknown as Vec3).x.lessThan(CLOSED) as unknown as Bool;
    const level = abs(n.y).greaterThan(0.5).toVar(), closed = level.or(walled(n as unknown as Vec3)).toVar();

    // ---- its light ----
    const wave = tide.sub(middle.x.mul(0.8).add(middle.z).add(middle.y.mul(1.6)).div(WAVE));
    const beat = fract(wave.add(h.x.sub(0.5).mul(APART))).toVar(), city = hue(beat as unknown as Float).toVar();
    city.assign(mix(city, linear(TEAL), select(h.y.greaterThan(0.77), smoothstep(0.55, 0.62, beat).mul(smoothstep(0.86, 0.8, beat)), 0)));
    city.assign(mix(city, linear(RED), select(h.y.lessThan(0.08), smoothstep(0, 0.05, beat).mul(smoothstep(0.24, 0.17, beat)), 0)));
    // Some have a paler light, and a few a warm one that stays.
    city.assign(select(h.z.greaterThan(0.965), vec3(1, 0.62, 0.3), select(h.z.greaterThan(0.86), city.mul(0.7).add(vec3(0.2, 0.19, 0.18)), city)));
    const white = min(tint.r, min(tint.g, tint.b)).greaterThan(0.995), sleeps = fract(h.w.mul(7.31).add(h.y)), wakes = sleeps.mul(0.42).add(0.01);
    const dark = select(white.and(sleeps.lessThan(0.3)), max(smoothstep(0.9, 0.94, beat), smoothstep(wakes.add(0.02), wakes, beat)), 0).toVar();
    const own = tint.rgb.mul(tint.rgb).mul(h.x.mul(0.3).add(0.8));
    const strong = select(h.w.lessThan(0.08), 0.12, h.w.mul(h.w).mul(0.95).add(0.55));
    const light = mix(select(white, city, own).mul(strong).mul(1.25), vec3(0.012, 0.03, 0.045), dark).mul(glow ?? 1).toVar();

    // ---- what the ray meets ----
    const t = float(0).toVar(), N = vec3(n).toVar(), what = float(0).toVar(), from0 = vec3(0).toVar(), night = float(0).toVar();
    /** Where the lamp under the ceiling is, and the lantern at the house. */
    const lamp = room.mul(vec3(h.x.mul(0.4).add(0.3), 0.93, h.z.mul(0.4).add(0.3))).toVar(), lantern = room.mul(vec3(0.5, 0.4, 0.5)).toVar();
    const seenAt = foot.mul(select(turned.lessThan(0), 2.5, 1)).div(min(detail, 1)).toVar(), full = smoothstep(1.1, 0.5, seenAt).toVar(), slight = seenAt.lessThan(h.x.mul(0.08).add(0.1)).toVar();
    If(closed.not(), () => {
      const safe = d.add(step(abs(d), vec3(1e-6)).mul(2e-6)).toVar(), inv = vec3(1).div(safe).toVar(), ahead = step(vec3(0), safe).toVar();
      const ends = ahead.mul(room).sub(q).mul(inv).toVar();
      t.assign(min(ends.x, min(ends.y, ends.z)));
      const axis = select(ends.x.lessThanEqual(t), vec3(1, 0, 0), select(ends.y.lessThanEqual(t), vec3(0, 1, 0), vec3(0, 0, 1))).toVar();
      N.assign(axis.mul(sign(safe)).negate());
      // The far side of a room at a corner of the box may be open too.
      const edge = dot(axis, mix(cell, many.sub(1).sub(cell), ahead)).lessThan(0.5).and(axis.y.lessThan(0.5));
      If(edge, () => { night.assign(select(walled(N.negate() as unknown as Vec3), 0, 1)); });

      If(full.greaterThan(0), () => {
        const a = chance(name.add(vec3(11, 5, 7)) as unknown as Vec3), b = chance(name.add(vec3(3, 29, 13)) as unknown as Vec3), corner = step(vec2(0.5), b.xy).toVar();
        /** A solid from one corner to the other: `is` says what it is made of. Its sides lean by `lean` metres up for each along x. It ends before the panes: in one it would be neither before nor behind the eye. */
        const solid = (lowest: Vec3, highest: Vec3, is: number, lean?: Float) => {
          const [o, w] = lean ? [q.sub(vec3(0, q.x.mul(lean), 0)), inv.toVar()] : [q, inv];
          if (lean) w.assign(vec3(inv.x, float(1).div(d.y.sub(d.x.mul(lean)).toVar()), inv.z));
          const one = max(lowest, vec3(CLEAR, -99, CLEAR)).sub(o).mul(w), two = min(highest, vec3(room.x.sub(CLEAR), 99, room.z.sub(CLEAR))).sub(o).mul(w), first = min(one, two).toVar(), last = max(one, two);
          const enters = max(first.x, max(first.y, first.z)).toVar(), leaves = min(last.x, min(last.y, last.z));
          If(enters.greaterThan(0).and(enters.lessThan(leaves)).and(enters.lessThan(t)), () => {
            t.assign(enters);
            N.assign(select(first.x.greaterThanEqual(enters), vec3(1, 0, 0), select(first.y.greaterThanEqual(enters), vec3(0, 1, 0), vec3(0, 0, 1))).mul(sign(safe)).negate());
            what.assign(is);
            from0.assign(lowest);
            night.assign(0);
          });
        };
        /** What is flat and has holes: `there` says where it is, across and up from the floor. */
        const card = (z: Float, there: (x: Float, y: Float) => Bool, is: number) => {
          const at = z.sub(q.z).mul(inv.z).toVar(), x = q.x.add(d.x.mul(at)), y = q.y.add(d.y.mul(at));
          If(slight.and(at.greaterThan(0)).and(at.lessThan(t)).and(there(x as unknown as Float, y as unknown as Float)), () => {
            t.assign(at);
            N.assign(vec3(0, 0, sign(safe.z).negate()));
            what.assign(is);
            from0.assign(vec3(0));
            night.assign(0);
          });
        };

        /** The low corner of what is so large, `at` from 0 to 1 through the room, with as much around it as the ledge of a roof takes. */
        const inside = (at: Vec3, large: Vec3) => at.mul(room.sub(large).sub(vec3(LEDGE * 2 + CLEAR * 2, 0, LEDGE * 2 + CLEAR * 2)).max(0)).add(vec3(LEDGE + CLEAR, 0, LEDGE + CLEAR));

        // A house in one corner, and what stands across from it.
        const house = room.mul(mix(vec3(0.27, 0.32, 0.24), vec3(0.56, 0.68, 0.42), a.xyz)).toVar(), stood = inside(vec3(corner.x, 0, corner.y) as unknown as Vec3, house as unknown as Vec3).toVar();
        solid(stood as unknown as Vec3, stood.add(house) as unknown as Vec3, 1);
        const shed = room.mul(mix(vec3(0.14, 0.12, 0.14), vec3(0.4, 0.4, 0.34), b.yzw)).toVar(), put = inside(vec3(corner.x.oneMinus(), 0, a.w) as unknown as Vec3, shed as unknown as Vec3).toVar();
        solid(put as unknown as Vec3, put.add(shed) as unknown as Vec3, 2);
        // The ledge of a roof makes a house of a box.
        solid(stood.add(vec3(-LEDGE, house.y, -LEDGE)) as unknown as Vec3, stood.add(house).add(vec3(LEDGE, 0.14, LEDGE)) as unknown as Vec3, 3);
        lantern.assign(stood.add(house.mul(vec3(0.5, 0.72, 0.5))).add(vec3(0, 0, corner.y.mul(-2).add(1).mul(house.z.mul(0.5).add(0.3)))));

        // A landing along the wall across from the house, its rail, and stairs up to it.
        const high = room.y.mul(b.z.mul(0.14).add(0.42)).toVar(), deep = room.z.mul(a.x.mul(0.1).add(0.2)).toVar(), shut = corner.y.greaterThan(0.5), rim = select(shut, deep, room.z.sub(deep)).toVar();
        If(b.w.greaterThan(0.42), () => {
          solid(vec3(0, high, select(shut, 0, rim)) as unknown as Vec3, vec3(room.x, high.add(0.16), select(shut, rim, room.z)) as unknown as Vec3, 7);
          card(rim as unknown as Float, (x, y) => {
            const over = y.sub(high);
            return over.greaterThan(0).and(over.lessThan(1.05)).and(over.greaterThan(0.95).or(abs(fract(x.div(0.34)).sub(0.5)).lessThan(0.09))) as unknown as Bool;
          }, 3);
          const lean = select(corner.x.greaterThan(0.5), 0.85, -0.85).toVar(), run = high.div(0.85), begins = select(corner.x.greaterThan(0.5), 0.3, room.x.sub(0.3)).toVar();
          const [z0, z1] = [select(shut, rim, rim.sub(0.95)), select(shut, rim.add(0.95), rim)], foot0 = begins.mul(lean).negate(), [x0, x1] = [min(begins, begins.add(run.mul(sign(lean)))), max(begins, begins.add(run.mul(sign(lean))))];
          solid(vec3(x0, foot0.sub(0.18), z0) as unknown as Vec3, vec3(x1, foot0.add(0.1), z1) as unknown as Vec3, 8, lean as unknown as Float);
          card(select(shut, z1, z0) as unknown as Float, (x, y) => {
            const over = y.sub(x.mul(lean)).sub(foot0);
            return x.greaterThan(x0).and(x.lessThan(x1)).and(over.greaterThan(0)).and(over.lessThan(1)).and(over.greaterThan(0.92).or(abs(fract(x.div(0.45)).sub(0.5)).lessThan(0.06))) as unknown as Bool;
          }, 3);
        });

        // A cable from wall to wall, and something small on the floor.
        card(room.z.mul(a.z.mul(0.5).add(0.25)) as unknown as Float, (x, y) => abs(y.sub(room.y.mul(0.74)).sub(x.sub(room.x.mul(a.x)).pow(2).mul(0.022))).lessThan(0.022) as unknown as Bool, 3);
        const crate = room.mul(vec3(b.z.mul(0.5).add(0.2), 0, b.w.mul(0.6).add(0.15))).toVar();
        solid(crate as unknown as Vec3, crate.add(vec3(a.z.mul(0.9).add(0.5), a.y.mul(0.7).add(0.4), a.x.mul(0.7).add(0.5))) as unknown as Vec3, 6);

        // A water tank on the roof of the house, where there is room for one.
        If(a.w.greaterThan(0.5).and(room.y.sub(house.y).greaterThan(2.4)), () => {
          const at = stood.add(house.mul(vec3(0.5, 1, 0.5))).toVar(), wide = min(house.x, house.z).mul(0.34).min(0.85).toVar(), o = q.xz.sub(at.xz), w = d.xz;
          const A = dot(w, w).max(1e-6), B = dot(o, w), root = B.mul(B).sub(A.mul(dot(o, o).sub(wide.mul(wide)))).toVar();
          If(root.greaterThan(0), () => {
            const meets = B.negate().sub(root.sqrt()).div(A).toVar(), y = q.y.add(d.y.mul(meets)).sub(at.y).toVar(), around = o.add(w.mul(meets)).toVar();
            // Under it are its legs, with air in between.
            const legs = y.lessThan(0.6).and(abs(abs(around.x).sub(wide.mul(0.7))).greaterThan(0.09));
            If(meets.greaterThan(0).and(meets.lessThan(t)).and(y.greaterThan(0)).and(y.lessThan(1.95)).and(legs.not()), () => {
              t.assign(meets);
              N.assign(vec3(around.x.div(wide), 0, around.y.div(wide)));
              what.assign(4);
              night.assign(0);
            });
          });
        });

        // Something green, on the shed or beside it.
        If(b.x.greaterThan(0.3), () => {
          const wide = a.y.mul(0.6).add(0.6).min(min(room.x, room.z).mul(0.4)).toVar(), edge0 = wide.add(CLEAR), on0 = put.add(shed.mul(vec3(0.5, 1, 0.5)));
          const at = vec3(clamp(on0.x, edge0, room.x.sub(edge0)), on0.y.add(wide.mul(0.7)), clamp(on0.z, edge0, room.z.sub(edge0))).toVar(), o = q.sub(at).toVar(), B = dot(o, d).toVar(), root = B.mul(B).sub(dot(o, o)).add(wide.mul(wide)).toVar();
          If(root.greaterThan(0), () => {
            const meets = B.negate().sub(root.sqrt()).toVar(), on = o.add(d.mul(meets)).toVar();
            const leaf = chance(floor(on.div(0.13)).add(name) as unknown as Vec3).x.mul(0.55).add(chance(floor(on.div(0.42).add(0.3)).add(name) as unknown as Vec3).y.mul(0.45));
            If(meets.greaterThan(0).and(meets.lessThan(t)).and(leaf.greaterThan(smoothstep(0, 0.95, root.sqrt().div(wide)).oneMinus())), () => {
              t.assign(meets);
              N.assign(on.div(wide));
              what.assign(5);
              night.assign(0);
            });
          });
        });
      });
    });

    // ---- what it looks like there ----
    const P = q.add(d.mul(t)).toVar(), A = abs(N).toVar();
    const flatOn = select(A.x.greaterThan(0.7), P.zy.sub(from0.zy), select(A.y.greaterThan(0.7), P.xz.sub(from0.xz), P.xy.sub(from0.xy))).toVar();
    const built = what.greaterThan(0.5).and(what.lessThan(2.5)).toVar(), shell = what.lessThan(0.5).toVar();
    /** What a pixel covers there, seen from the eye. */
    const cover = far.add(t).mul(pixel).toVar(), fine = smoothstep(0.42, 0.1, cover).toVar();
    const own1 = name.add(N.mul(vec3(5, 9, 13))).add(floor(from0.mul(4))).toVar();

    // The walls are put together from panels of all sizes, each a little lighter or darker: every piece of a wide grid is cut in two somewhere, and each half across that again.
    const grid = vec2(3.7, 3.1), big = floor(flatOn.div(grid)).toVar(), on = flatOn.sub(big.mul(grid)).toVar(), key = dot(own1, vec3(1, 7, 3)).toVar();
    const r = chance(vec3(big, key) as unknown as Vec3), upright = r.x.greaterThan(0.4).toVar(), first = select(upright, on.x.sub(grid.x.mul(r.y.mul(0.5).add(0.25))), on.y.sub(grid.y.mul(r.y.mul(0.5).add(0.25)))).toVar();
    const r2 = chance(vec3(big.add(vec2(step(0, first).mul(17), 5)), key) as unknown as Vec3), other = select(upright, on.y.sub(grid.y.mul(r2.y.mul(0.7).add(0.15))), on.x.sub(grid.x.mul(r2.y.mul(0.7).add(0.15)))).toVar();
    const lone = fract(r2.x.add(step(0, other).mul(0.37))).toVar(), tone = lone.mul(lone).mul(0.52).add(0.5).toVar();
    const joint = min(min(min(on.x, grid.x.sub(on.x)), min(on.y, grid.y.sub(on.y))), min(abs(first), abs(other)));
    tone.mulAssign(smoothstep(0, cover.add(0.025), joint).mul(0.3).add(0.7));
    // Vents, marks and holes, and the dirt under them.
    const spots = flatOn.div(vec2(0.62, 0.5)).toVar(), r3 = chance(vec3(floor(spots), key.add(3)) as unknown as Vec3), off = abs(fract(spots).sub(0.5)).sub(r3.yz.mul(0.22).add(0.06)).toVar();
    const mark = smoothstep(0.03, -0.03, max(off.x, off.y)).mul(step(r3.x, 0.075)), below = smoothstep(0.03, -0.03, off.x).mul(step(fract(spots.y), 0.5)).mul(step(r3.x, 0.2)).mul(0.14);
    tone.mulAssign(float(1).sub(mark.mul(r3.w.mul(0.35).add(0.3)).add(below).mul(smoothstep(0.12, 0.04, cover))));
    const dye = select(r2.z.greaterThan(0.968), vec3(1, 0.36, 0.2), mix(vec3(0.78, 0.92, 1), vec3(1, 0.94, 0.8), r2.w)).toVar();
    const paint = dye.mul(mix(0.6, tone, smoothstep(0.9, 0.3, cover))).toVar();
    If(built, () => {
      // A house has boards or plaster, and is lighter than the walls.
      const plaster = select(h.y.greaterThan(0.55), vec3(0.78, 0.77, 0.73), select(h.y.greaterThan(0.16), vec3(0.5, 0.52, 0.53), vec3(0.5, 0.33, 0.22)));
      paint.assign(plaster.mul(tone.mul(0.45).add(0.62)));
    });
    const things = select(what.lessThan(3.5), vec3(0.2, 0.21, 0.23), select(what.lessThan(4.5), vec3(0.42, 0.33, 0.27).mul(step(0.12, fract(P.y.div(0.55))).mul(0.4).add(0.6)),
      select(what.lessThan(5.5), vec3(0.12, 0.34, 0.09).mul(chance(floor(P.div(0.11)) as unknown as Vec3).x.add(0.35)), select(what.lessThan(6.5), select(h.x.greaterThan(0.75), vec3(0.8, 0.45, 0.1), vec3(0.3, 0.31, 0.33)),
        // The landing has beams under it, and the stairs their steps.
        select(what.lessThan(7.5), vec3(0.46, 0.46, 0.45).mul(step(0.16, fract(P.x.div(0.8))).mul(0.4).add(0.6)), vec3(0.4, 0.41, 0.42).mul(step(0.3, fract(P.x.div(0.3))).mul(0.55).add(0.45)))))));
    paint.assign(select(shell.or(built), paint, things));

    // Windows of their own in the walls and the houses, some of them lit.
    const shines = vec3(0).toVar(), pitch = select(built, vec2(1.35, 1.75), vec2(2.35, 2.35)), pane = flatOn.div(pitch).toVar(), which = floor(pane), at = fract(pane).sub(0.5).mul(pitch).toVar();
    const w = chance(vec3(which, dot(own1, vec3(3, 1, 11)).add(5)) as unknown as Vec3), large = vec2(w.z.mul(0.2).add(0.24), w.w.mul(0.32).add(0.34)).toVar();
    const has = A.y.lessThan(0.5).and(shell.or(built)).and(w.x.lessThan(select(built, 0.7, select(closed, 0.4, 0.4)))).and(level.not()).toVar();
    If(has, () => {
      const beyond = abs(at).sub(large).toVar(), inside = max(beyond.x, beyond.y).toVar(), soft = cover.mul(0.5).add(0.008);
      const frame = smoothstep(soft, soft.negate(), inside.sub(0.09)).toVar(), glass = smoothstep(soft, soft.negate(), inside).mul(smoothstep(soft.negate(), soft, abs(at.x).sub(0.025))).toVar();
      const lit = w.y.lessThan(0.6), glow = select(w.y.lessThan(0.36), vec3(1, 0.64, 0.3), vec3(0.95, 0.94, 0.88)).mul(w.w.mul(0.9).add(0.8));
      const mean = smoothstep(0.62, 0.26, cover);
      paint.assign(mix(paint, mix(vec3(0.72, 0.7, 0.66), vec3(0.03, 0.04, 0.05), glass), frame.mul(mean)));
      shines.assign(select(lit, glow.mul(glass).mul(mean), vec3(0)));
    });
    // A sign over the door of some houses.
    If(what.greaterThan(0.5).and(what.lessThan(1.5)).and(h.z.lessThan(0.4)).and(A.y.lessThan(0.5)), () => {
      const s = abs(flatOn.sub(vec2(1.15, 2.05))).sub(vec2(0.72, 0.2)), on = smoothstep(0.03, -0.02, max(s.x, s.y));
      const letter = step(0.42, fract(flatOn.x.mul(3.1))).mul(step(abs(s.y.add(0.2)), 0.11));
      shines.assign(mix(shines, select(h.x.greaterThan(0.5), vec3(1.5, 0.4, 0.12), vec3(1.5, 1.2, 0.8)).mul(letter.oneMinus().mul(0.75).add(0.25)), on.mul(fine)));
    });

    // The light: the lamp of the room, in its colour, and the lantern, which is warm.
    const seen = vec3(0).toVar(), warm = vec3(1, 0.6, 0.26);
    If(closed, () => {
      // Outside it is what the rooms around it and the street give. Some walls take the colour of the light and others keep their own.
      const plain = select(h.x.greaterThan(0.68), 0.9, 0.12), wide = mix(vec3(0.52, 0.37, 0.27).mul(light.dot(vec3(0.3, 0.5, 0.2)).mul(0.45).add(0.36)), light.mul(0.6).add(0.02), plain.oneMinus());
      const rises = fract(within.y.div(room.y)).mul(0.5).add(0.62), spot = within.sub(size.mul(0.5)).div(size.mul(0.5));
      // The underside of what juts out is lit from below, and brightest in its middle.
      const under = light.mul(exp(dot(spot.xz, spot.xz).mul(-1.4)).mul(1.1).add(0.34)), over = light.mul(0.03).add(vec3(0.014, 0.022, 0.032));
      seen.assign(paint.mul(select(level, select(n.y.lessThan(0), under, over), wide.mul(rises))).add(shines.mul(0.9)));
    }).Else(() => {
      // Houses and things have a light of their own beside that of the room, and keep their colours in it.
      const own2 = select(shell, light, light.mul(0.42).add(vec3(0.34, 0.33, 0.3).mul(light.dot(vec3(0.3, 0.55, 0.15)).mul(0.6).add(0.3)))).toVar();
      const goes = lamp.sub(P).toVar(), square = dot(goes, goes).toVar(), falls = dot(N, goes.div(square.sqrt())).max(0).mul(0.8).add(select(N.y.lessThan(-0.3), 0.6, 0.24)).div(square.mul(0.03).add(1));
      // Under the ceiling the lamp lies along it.
      const over = exp(dot(goes.xz, goes.xz).mul(-0.16)).mul(1.5).add(0.36);
      const gap = min(P, room.sub(P)).toVar(), nook = min(select(A.x.greaterThan(0.5), 9, gap.x), min(select(A.y.greaterThan(0.5), 9, gap.y), select(A.z.greaterThan(0.5), 9, gap.z)));
      const shade = select(shell, smoothstep(0, 1.1, nook).mul(0.42).add(0.58), 1);
      const beside = lantern.sub(P), warms = full.mul(select(h.y.greaterThan(0.25), 1, 0)).toVar(), near1 = float(0.75).div(dot(beside, beside).mul(1.5).add(0.6)).mul(warms);
      seen.assign(paint.mul(own2.mul(select(N.y.lessThan(-0.5).and(shell), over, falls.mul(2.6))).mul(shade).add(warm.mul(near1))).add(shines));
      // The floor is smooth enough to show the lamp.
      If(shell.and(N.y.greaterThan(0.5)), () => {
        const up = vec3(d.x, d.y.negate(), d.z).toVar(), goes = lamp.sub(P).toVar(), off = goes.sub(up.mul(dot(goes, up).max(0)));
        seen.addAssign(light.mul(exp(dot(off, off).mul(-0.55))).mul(0.6));
      });
      // From inside a lit room the pane across a corner mirrors it, more darkly.
      seen.assign(mix(seen, seen.mul(0.4).add(vec3(0.006, 0.012, 0.018)), night));
      // The air in it is lit too, and both lamps are seen themselves, with a little of a halo.
      seen.addAssign(light.mul(t.mul(0.012).min(0.2)));
      // Small lights all over the walls of a dark one.
      const spark = fract(spots).sub(0.5).sub(r3.yz.sub(0.5).mul(0.6)).mul(vec2(0.62, 0.5)).length(), small = max(0.035, cover.mul(0.8));
      seen.addAssign(mix(vec3(0.7, 0.86, 1), vec3(1, 0.8, 0.5), step(0.5, r3.y)).mul(smoothstep(small, small.mul(0.3), spark)).mul(step(0.62, r3.w)).mul(dark).mul(float(0.04).div(small).min(1)).mul(select(shell, 1.6, 0)));
      const halo = (where: Vec3, tight: number) => {
        const goes = where.sub(q).toVar(), along = clamp(dot(goes, d), 0, t).toVar(), off = goes.sub(d.mul(along));
        return exp(dot(off, off).mul(-tight));
      };
      seen.addAssign(mix(light, vec3(1), 0.35).mul(halo(lamp as unknown as Vec3, 9)).mul(1.4).mul(full));
      seen.addAssign(warm.mul(halo(lantern as unknown as Vec3, 40).mul(2.6).add(halo(lantern as unknown as Vec3, 3).mul(0.22))).mul(warms));
      // What a room is from so far off that no more can be told.
      const whole = light.mul(q.y.div(room.y).mul(0.36).add(0.52));
      seen.assign(mix(seen, whole, smoothstep(0.7, 2.2, foot)));
      // The pane.
      const back = reflect(d, n).toVar(), slant = float(1).sub(abs(dot(n, d))).pow(4);
      const mirrors = texture(sky, skyUV(vec3(back.x, abs(back.y).add(0.05), back.z).normalize() as unknown as Vec3)).level(float(1.6)).rgb;
      seen.addAssign(mirrors.mul(mirrors).mul(slant.mul(0.7).add(0.1)));
    });

    // The bars between the panes, never thinner than a pixel and as much fainter for it.
    const rests = min(q, room.sub(q)).toVar(), bar = min(select(abs(n.x).greaterThan(0.5), 9, rests.x), min(select(level, 9, rests.y), select(abs(n.z).greaterThan(0.5), 9, rests.z)));
    const thick = max(0.09, foot.mul(0.6)), much = smoothstep(thick.add(foot.mul(0.6)), thick.sub(foot.mul(0.3)), bar).mul(float(0.09).div(thick).clamp(0.22, 1)).mul(select(level, 0.4, 1));
    seen.assign(mix(seen, vec3(0.2, 0.225, 0.25).mul(0.45).add(light.mul(0.16)), much));

    const color = float(1).sub(exp(seen.mul(-1.55))).max(0).sqrt().min(0.965).toVar(), gone = float(1).toVar();
    If(turned.lessThan(0), () => {
      // In the ground, as the other buildings are there (./OutsideMaterial).
      const lost = smoothstep(420, 0, p.y).mul(0.72).add(0.12).oneMinus().max(smoothstep(MIRRORS * 0.5, MIRRORS, far)).oneMinus().mul(land.shows(p.xz as unknown as Vec2, p.y as unknown as Float, stands)).oneMinus();
      gone.assign(lost);
    }).Else(() => { color.assign(mix(color, horizon, air)); });
    return vec4(color, gone);
  })();
  return material;
}
