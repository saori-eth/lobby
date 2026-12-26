import type { Shape } from './ExteriorShapes';

// Shared host and browser preview. One six-byte solid carries both corners
// at 5 bits per axis, shape and finish at 3 bits each, and 12-bit colour.
// First six solids for the horizon, at most 36 for the approach.
function footprint({ kind, values: v }: Shape) {
  const box = (p: number[], r: number[]) => [p.map((x,i) => x-r[i]), p.map((x,i) => x+r[i])];
  if (kind === 0 || kind === 3) return box(v.slice(0,3), v.slice(3).map(x => kind === 0 ? x/2 : x));
  if (kind === 4) {
    const xs = v.slice(2).filter((_,i) => i%2 === 0);
    const zs = v.slice(2).filter((_,i) => i%2 === 1);
    return [[Math.min(...xs),v[0],Math.min(...zs)], [Math.max(...xs),v[1],Math.max(...zs)]];
  }
  const radius = kind === 2 ? Math.max(v[6],v[7]) : Math.max(v[6],v[7])/2;
  const pad = v[0] === v[3] && v[2] === v[5] ? [radius,0,radius] : [radius,radius,radius];
  return [v.slice(0,3).map((x,i) => Math.min(x,v[i+3])-pad[i]), v.slice(0,3).map((x,i) => Math.max(x,v[i+3])+pad[i])];
}

/** A solid as it goes on the wire, with the extent it had before it was snapped to the grid. */
interface Part {
  trim: boolean;
  score: number;
  min: number[];
  max: number[];
  type: number;
  finish: number;
  rgb: number;
  lo: number[];
  hi: number[];
  /** Which way each face of it has moved while faces were kept apart, so that none moves back. */
  way?: number[];
}

/** Whether these faces of a part may move along an axis this way, and that they now have. */
function may(part: Part, axis: number, sides: number[], delta: number) {
  part.way ??= [0,0,0,0,0,0];
  if (sides.some(side => part.way![axis*2+side] === -delta)) return false;
  for (const side of sides) part.way[axis*2+side] = delta;
  return true;
}

const encode = ({ min, max, type, finish, rgb }: Part) =>
  [...min,...max].reduce((sum,n,i) => sum + n * 2**(5*i),0) + type * 2**30 + finish * 2**33 + rgb * 2**36;

function bytesOf(bits: number[]) {
  const bytes = new Uint8Array(bits.length*6);
  bits.forEach((value,i) => {
    for (let j=0; j<6; j++) bytes[i*6+j] = Math.floor(value / 2**(8*j)) & 255;
  });
  return bytes;
}

/** A flat face of a decoded solid: the axis it faces along, which way, where, and the extent of the solid. */
interface Face { axis: number; side: number; at: number; box: number[][] }

/** The flat faces of a box and of the caps of an upright cylinder. Others are curved or turned and never lie flat on one another. */
function faces({ kind, values: v }: Shape): Face[] {
  let box: number[][];
  if (kind === 0) box = [0,1,2].map(i => [v[i]-v[i+3]/2, v[i]+v[i+3]/2]);
  else if (kind === 2 && v[0] === v[3] && v[2] === v[5]) {
    const r = Math.max(v[6],v[7]);
    box = [[v[0]-r,v[0]+r], [Math.min(v[1],v[4]),Math.max(v[1],v[4])], [v[2]-r,v[2]+r]];
  } else return [];
  const out: Face[] = [];
  for (let axis=0; axis<3; axis++) for (const side of [0,1]) {
    if (kind === 2 && (axis !== 1 || !v[6+side])) continue;
    const at = box[axis][side];
    // The bottom of what stands on the ground is never seen.
    if (axis === 1 && side === 0 && at < 1e-3) continue;
    out.push({ axis, side, at, box });
  }
  return out;
}

/** Where two solids of different paint have a face in the same plane, facing the same way and overlapping: each would show through the other. */
export function* coplanar(a: Shape, b: Shape) {
  if (a.colour === b.colour && a.finish === b.finish) return;
  // Two lights that only cross meet in a spot, which is lit either way.
  const lights = a.finish === 3 && b.finish === 3;
  for (const f of faces(a)) for (const g of faces(b)) {
    if (f.axis !== g.axis || f.side !== g.side || Math.abs(f.at-g.at) > 1e-4) continue;
    const shared = [0,1,2].filter(i => i !== f.axis).map(i => Math.min(f.box[i][1],g.box[i][1]) - Math.max(f.box[i][0],g.box[i][0]));
    if (shared.every(n => n > 1e-3) && !(lights && shared.every(n => n < CROSSING))) yield f;
  }
}

/** How wide, in metres, the spot where two lights cross may be at most: lines of light are no wider than a quarter of a metre. */
const CROSSING = .4;

/** Moves one face of a part a step of the grid in or out, if the part stays a valid solid. */
function step(part: Part, axis: number, side: number, inward: boolean) {
  const delta = inward === !!side ? -1 : 1;
  if (axis === 1 && part.min[1] === part.max[1]) {
    const y = part.min[1] + delta;
    if (y < 0 || y > 31 || !may(part,1,[0,1],delta)) return false;
    part.min[1] = part.max[1] = y;
    return true;
  }
  const ends = side ? part.max : part.min;
  const n = ends[axis] + delta;
  if ((side ? n <= part.min[axis] || n > 31 : n >= part.max[axis] || n < 0) || !may(part,axis,[side],delta)) return false;
  ends[axis] = n;
  return true;
}

/** Moves a part that is one step thick a whole step in, when neither face could move alone. */
function shift(part: Part, axis: number, side: number) {
  const delta = side ? -1 : 1;
  const [a, b] = [part.min[axis] + delta, part.max[axis] + delta];
  if (Math.min(a,b) < 0 || Math.max(a,b) > 31 || !may(part,axis,[0,1],delta)) return false;
  part.min[axis] = a;
  part.max[axis] = b;
  return true;
}

/**
 * The grid is coarse, so detail that stood a little in front of a wall would land in the wall's plane,
 * and the two would flicker. Of two such faces the one that was further in moves a step further in, or
 * moves whole if it is one step thick, or else the other moves a step out: the face that was in front
 * stays in front.
 */
function separate(parts: Part[], size: number[]) {
  const outer = (part: Part, axis: number, side: number) => side ? part.hi[axis] : -part.lo[axis];
  const drawn = (shape: Shape, axis: number, side: number) => { const at = faces(shape).find(f => f.axis === axis && f.side === side)?.box[axis][side]; return at === undefined ? -Infinity : side ? at : -at; };
  // Each face moves only one way and stays on the grid, so this ends long before the cap.
  for (let moves=0; moves<64*parts.length; moves++) {
    const shapes = parts.map(part => decode(bytesOf([encode(part)]),size,true)[0]);
    const seen = parts.map(part => decode(bytesOf([encode(part)]),size)[0]);
    let moved = false;
    search: for (let j=1; j<parts.length; j++) for (let i=0; i<j; i++) {
      for (const { axis, side } of coplanar(shapes[i],shapes[j])) {
        // Where both stood in the same plane to begin with, the later and smaller one gives way.
        const [inner, other] = outer(parts[i],axis,side) < outer(parts[j],axis,side) ? [i,j] : [j,i];
        // Light is drawn a little out of its plane (see `decode`): where that has the one in front in front, nothing moves.
        if (drawn(seen[other],axis,side) > drawn(seen[inner],axis,side) + 1e-4) continue;
        moved = step(parts[inner],axis,side,true) || shift(parts[inner],axis,side) || step(parts[other],axis,side,false);
        if (moved) break search;
      }
    }
    if (!moved) return;
  }
}

export function pack(given: Shape[], size: number[]) {
  // A preview stands still, so what goes from place to place is not in it, unless there is nothing else.
  const still = given.filter(({ moves }) => !moves || moves.still), shapes = still.length ? still : given;
  const narrow = Math.min(1, Math.min(...size)/12);
  const parts: Part[] = shapes.map(shape => {
    const { kind, finish, colour, values } = shape;
    const [lo,hi] = footprint(shape);
    const [x,y,z] = hi.map((v,i) => v-lo[i]);
    // Do not inflate a line of sub-metre trim into a row of pillars, nor a strip laid on a wall into a ledge.
    const [least,second] = [x,y,z].sort((a,b) => a-b);
    const trim = kind !== 1 && (Math.max(x,z) < narrow || (least < .04 && second < narrow));
    const score = kind === 1 ? Math.hypot(x,y,z) * Math.max(.1,values[6]) : (x*y + z*y + .32*x*z) * (finish === 3 ? 1.4 : 1);
    const vertical = values[0] === values[3] && values[2] === values[5];
    let type = kind === 3 ? 1 : 0;
    if (kind === 2 && vertical) {
      const [base,top] = values[1] < values[4] ? values.slice(6) : [values[7],values[6]];
      type = !top ? 3 : base > top*1.5 ? 5 : top > base*1.5 ? 6 : 2;
    }
    const q = (n: number,i: number) => Math.max(0,Math.min(31,Math.round((n/size[i]+(i===1 ? 0 : .5))*31)));
    const min = lo.map((n,i) => Math.min(30,q(n,i)));
    const max = hi.map((n,i) => Math.max(min[i]+1,q(n,i)));
    // Spare pairs of equal Y coordinates encode thin slabs and lighting.
    if (y < size[1]/31*.7) min[1] = max[1] = q((lo[1]+hi[1])/2,1);
    // A beam needs its endpoints, not the corners of its bounding box.
    if (kind === 1) {
      type = values[6] > 1 ? 7 : 4;
      for (let i=0; i<3; i++) {
        min[i] = q(values[i],i);
        max[i] = q(values[i+3],i);
      }
      // Even a building made entirely of tiny details needs a cheap LOD.
      // A collapsed beam gets a single small landmark in its grid cell.
      if (min.every((n,i) => n === max[i])) {
        type = 0;
        for (let i=0; i<3; i++) {
          min[i] = Math.min(30,min[i]);
          max[i] = min[i]+1;
        }
      }
    }
    const rgb = (colour>>12 & 0xf00) | (colour>>8 & 0xf0) | (colour>>4 & 15);
    // A preview knows nothing of open rooms, which are windows from afar.
    return { trim, score, min, max, type, finish: Math.min(finish, 4), rgb, lo, hi };
  }).sort((a,b) => b.score-a.score);
  const structural = parts.filter(p => !p.trim);
  const selected = structural.length ? structural : parts.slice(0,6);
  const first = new Map<number, Part>();
  for (const part of selected) if (!first.has(encode(part))) first.set(encode(part), part);
  const kept = [...first.values()].slice(0,36);
  separate(kept,size);
  return bytesOf([...new Set(kept.map(encode))]);
}

/** The solids of a preview, steadied for drawing (see `settle`). */
export function unpack(bytes: Uint8Array, size: number[]): Shape[] {
  return settle(decode(bytes,size),size);
}

/**
 * The solids of a preview as its bytes say. Light comes in lines, a tube or a strip around a wall, and is drawn as one;
 * and it is drawn a little out of the plane the grid puts it in, unless `exact`.
 */
export function decode(bytes: Uint8Array, size: number[], exact = false): Shape[] {
  if (bytes.length > 216 || bytes.length%6) throw Error('Bad length');
  const shapes = [];
  // The grid knows nothing as thin as a line of light, so it is drawn as thin as this. A line stands this far out of
  // what it runs through, and other light twice as far out of what it is laid on, lines included, as they do in a
  // block. The grid cannot say that either, and so light is in front.
  const line = Math.min(.24, Math.max(...size)/31/5), proud = Math.max(.02, line/4);
  for (let i=0; i<bytes.length; i+=6) {
    let bits = 0;
    for (let j=5; j>=0; j--) bits = bits*256 + bytes[i+j];
    const next = (n: number) => { const val = bits%2**n; bits = Math.floor(bits/2**n); return val; };
    const corner = () => size.map((s,i) => (next(5) - (i===1 ? 0 : 15.5))*s/31);
    const a = corner(), b = corner();
    const type = next(3), finish = next(3), colour = next(4)*17 + next(4)*4352 + next(4)*1114112;
    if (finish > 4) throw Error('Bad solid');
    if (type === 4 || type === 7) {
      if (a.every((n,i) => b[i]===n)) throw Error('Bad endpoints');
      const wide = finish === 3 ? line : .42;
      shapes.push({kind:1,finish,colour,values:[...a,...b,type === 7 ? 2 : wide,wide]});
      continue;
    }
    if (a[1] === b[1]) {
      const half = finish === 3 ? line/2 : .18;
      a[1] = Math.max(0,a[1]-half);
      b[1] = Math.min(size[1],b[1]+half);
    }
    if (a.some((v,i) => b[i]<=v)) throw Error('Bad extent');

    // A sheet of light through the whole block, one cell thick, shows as a line around it.
    let out = 2*proud;
    for (const [across,along] of finish === 3 && !type ? [[0,2],[2,0]] : []) {
      const cell = size[across]/31;
      if (b[across]-a[across] > cell*1.5 || b[along]-a[along] < size[along]*.9 || b[1]-a[1] < size[1]*.5) continue;
      const inset = (cell - line)/2;
      a[across] += inset;
      b[across] -= inset;
      out = proud;
    }
    if (finish === 3 && !type && !exact) for (let i=0; i<3; i++) {
      // What stands on the ground goes on doing so.
      if (i !== 1 || a[i] > 0) a[i] -= out;
      b[i] += out;
    }
    const sides = a.map((v,i) => b[i]-v);
    const [x,y,z] = a.map((v,i) => (b[i]+v)/2);
    const r = Math.min(sides[0],sides[2])/2;
    if (type >= 2) shapes.push({kind:2, finish, colour, values:[x,a[1],z,x,b[1],z,type===6 ? r*.42 : r,type===3 ? 0 : type===5 ? r*.42 : r]});
    else shapes.push({kind:type ? 3 : 0, finish, colour, values:[x,y,z,...sides.map(s => type ? s/2 : s)]});
  }
  return shapes;
}

/**
 * A preview from a host of before the faces were kept apart can still have two of them in one plane.
 * The later and smaller of the two steps in by a quarter of the grid, so the picture is steady. Only what
 * comes before a solid moves it, so the first six of a preview are drawn the same alone as in all 36.
 */
function settle(shapes: Shape[], size: number[]) {
  const moved = shapes.map(shape => ({ ...shape, values: [...shape.values] }));
  // How many quarters of the grid each face of each solid stepped in. A solid steps in a quarter further
  // than the one it meets, so three in one plane end up in three.
  const steps = shapes.map(() => new Map<string, number>());
  for (let j=1; j<shapes.length; j++) {
    const met = new Map<string, { face: Face; quarters: number }>();
    for (let i=0; i<j; i++) for (const face of coplanar(shapes[i],shapes[j])) {
      const key = face.axis + '/' + face.side;
      const quarters = (steps[i].get(key) ?? 0) + 1;
      if (quarters > (met.get(key)?.quarters ?? 0)) met.set(key, { face, quarters });
    }
    for (const [key, { face, quarters }] of met) {
      steps[j].set(key, quarters);
      const { values: v, kind } = moved[j];
      const extent = face.box[face.axis][1] - face.box[face.axis][0];
      const inset = Math.min(size[face.axis]/31*.25*quarters, extent*.4) * (face.side ? -1 : 1);
      if (kind === 2) v[(v[1] < v[4]) === (face.side === 1) ? 4 : 1] += inset;
      else {
        v[face.axis] += inset/2;
        v[face.axis+3] -= Math.abs(inset);
      }
    }
  }
  return moved;
}
