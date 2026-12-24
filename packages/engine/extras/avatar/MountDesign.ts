// How a mount looks, as a file: its `parts`, how it moves by itself (`moves`) and where its rider holds on (`rider`). It
// is data and never code. How it goes is code (./MountRides), and stays with the rider.
//
// WHAT THE NETWORK ALLOWS decides what is in here, and what is not:
//
//   * A look is sent once, when somebody gets on, beside their avatar: `MOUNT_BYTES`, in a statement of 2048 bytes that
//     may be changed once a second. Where the avatar leaves no room for it, the mount everybody knows is named instead.
//   * From then on there is only the pose that walking sends too, some 30 bytes: where, how fast, which way they
//     face and where their head is. It goes out 8 times a second within 32 m, 4 times within 80 m and once beyond (shared/proto/src/pace.rs),
//     and is drawn 1.5 such intervals late. Beyond the people one is joined with there is a place and a speed alone,
//     twice a second, and no mount at all.
//   * So what others are to see is either in the look, or follows from the pose. That costs nothing, and is most of it:
//     lean, wheels, springs, steering, the rider's hands, feet and weight (./Mount), tyre marks, smoke, sparks and light
//     (./MountEffects) and the sound (./MountSound). Every page works these out for itself.
//   * How far the front is up (`me.pitch`) follows from none of that but the head, which goes back over the rear wheel
//     with it: from there everybody has the angle again (`rearOf` in ./Mount), and it costs nothing either.
//   * What does neither cannot be seen by others: anything shorter than an eighth of a second, a state that only the
//     ride's code knows, a horn. That would take a few bytes in every pose, and a new version of it.
//
// Shapes are bought by the byte, so a part says as much as it can: a `wheel` is 7 bytes and comes with its tyre, rim and
// spokes, is turned by the way it goes and sprung. Every page rounds the parts off by itself (./MountShape), and knows what
// their finishes look like (./MountFinish): there is no room for a picture, and none is needed.
//
// THE FIRST BYTE is the version of the rest. 1 is a mount that names no finish, and goes on being packed as it always was. In 3 the
// upper half of the byte that says a part's colour is its finish.
import * as THREE from 'three';
import { packShape, shapes as plain3d, sizes as plainSizes } from './AvatarDesign';
import { JOINTS, type JointName } from './AvatarSkeleton';
import { FINISHES, finishOf, isFinish } from './MountFinish';
import { ridden } from './MountMesh';
import { MountModel } from './MountModel';
import { RECIPE, RECIPE_BYTES, compileRecipe, isRecipe, unpackRecipe } from './MountRecipe';
import { drawMount, flaw, plainTriangles, type Piece } from './MountShape';

/** 428 base64 characters. An avatar of up to about 740 of its 900 bytes leaves room for them beside the longest name. */
export const MOUNT_BYTES = 320;
/** Counted before the parts are rounded off (`plainTriangles`). What is drawn is never more than this either (./MountShape). */
export const MOUNT_TRIANGLES = 2000;
/** Joints besides the body, wheels, and colours that one may have. */
export const MOUNT_JOINTS = 7;
export const MOUNT_WHEELS = 4;
export const MOUNT_COLORS = 15;
/** Lengths are multiples of this many millimetres. */
const UNIT = 10;
/** Angles, and how far a `lift` goes, are kept in steps of this. */
const STEP = 2;
/** The versions: with no finish named, and with some. */
const PLAIN = 1, FINISHED = 3;

// The places in these are on the wire: append only.
export const AXES = ['pitch', 'yaw', 'roll', 'lift'] as const;
export const DRIVERS = ['time', 'distance', 'speed', 'push', 'brake', 'turn', 'slide', 'engine'] as const;
const SHAPES = [...plain3d, 'wheel', 'hull'];
const SIZES = [...plainSizes, 5, 10];

/** `joint` turns about `axis`, or rises by it, by `amount` degrees or millimetres of what `driver` says. `engine` goes on by itself (./Mount). */
export interface Move {
  joint: number;
  axis: typeof AXES[number];
  driver: typeof DRIVERS[number];
  amount: number;
}

/** A wheel on `joint`, with its hub `at` metres from it. Its own joint is number `bone`. */
export interface Wheel {
  joint: number;
  bone: number;
  at: THREE.Vector3;
  radius: number;
  width: number;
}

/** A part that shines, by its middle from its joint: a head lamp if it is in front, a tail lamp if it is behind. */
export interface Lamp {
  joint: number;
  at: THREE.Vector3;
  color: THREE.Color;
  size: number;
}

/** Where a rider's right hand or foot goes, in metres from a joint. The left one goes to the other side. */
export interface Hold {
  joint: number;
  at: THREE.Vector3;
}

export interface MountDesign {
  code: string;
  bytes: number;
  /** As `MOUNT_TRIANGLES` counts them. */
  triangles: number;
  pieces: Piece[];
  /** What it is drawn from if it was told as a recipe (./MountRecipe). */
  model?: MountModel;
  /** What it is drawn from. It is made when it is first asked for, or is that of somebody who rides the same one. */
  readonly geometry: THREE.BufferGeometry;
  /** Frees what the renderer made for it. It can be drawn again. */
  dispose(): void;
  /** Where each joint rests, in metres. The first is the body, which carries the others and the rider. */
  joints: THREE.Vector3[];
  moves: Move[];
  wheels: Wheel[];
  lamps: Lamp[];
  seat: THREE.Vector3;
  hands?: Hold;
  feet?: Hold;
  /** The rider's joints that the file sets, in radians, over how one sits astride. */
  held: [JointName, number, number, number][];
}

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function known(value: Record<string, unknown>, keys: string[], where: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`Unknown field ${key} in ${where}. Use ${keys.join(', ')}.`);
}

function choice(value: unknown, of: readonly string[], what: string): number {
  const index = of.indexOf(value as string);
  if (index < 0) throw new Error(`Choose ${what} from ${of.join(', ')}.`);
  return index;
}

function ranged(value: unknown, from: number, to: number, what: string): number {
  if (typeof value !== 'number' || !(value >= from && value <= to)) throw new Error(`${what} is a number from ${from} to ${to}.`);
  return value;
}

/** Packs three numbers in steps of `unit`, and gives them as they are after that. */
function three(bytes: number[], value: unknown, unit: number, what: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${what} is three numbers.`);
  return value.map(n => {
    const step = Math.round(ranged(n, -127 * unit, 127 * unit, what) / unit);
    bytes.push(step & 255);
    return step * unit;
  }) as [number, number, number];
}

const metres = (of: readonly number[]) => new THREE.Vector3().fromArray(of).multiplyScalar(0.001);

/** What the last ones of recipes are drawn from, by their code: people who ride the same one share it, and whoever comes back finds it again. */
const models = new Map<string, MountModel>();
const KEPT = 48;
function modelOf(code: string, make: () => MountModel): MountModel {
  const model = models.get(code) ?? make();
  models.delete(code);
  models.set(code, model);
  if (models.size > KEPT) models.delete(models.keys().next().value!);
  return model;
}

/** One that is a recipe. Its mesh is worked out when it is first asked for, or beside the page if that is asked for before (`MountModel.bring`). */
export function compileModel(source: Record<string, unknown>): MountDesign {
  const { recipe, bytes } = compileRecipe(source), { joints, wheels, moves, lamps, seat, hands, feet, held } = recipe;
  const code = btoa(String.fromCharCode(...bytes)), model = modelOf(code, () => new MountModel(recipe, bytes));
  return {
    code, bytes: bytes.length, pieces: [], model,
    get triangles() { return model.mesh.index.length / 3; },
    get geometry() { return ridden(this)?.geometry ?? model.geometry; },
    dispose: () => model.dispose(), joints, moves, wheels, lamps, seat, hands, feet, held,
  };
}

/** Checks a mount and makes what it is drawn from. What a peer sends goes through here too, or through `compileModel`. */
export function compileMount(source: unknown): MountDesign {
  if (!plain(source)) throw new Error('Expected an object with parts.');
  if (isRecipe(source as unknown)) {
    const design = compileModel(source);
    // Whoever wrote it is told at once if it is more than a mesh can be.
    void design.triangles;
    return design;
  }
  known(source, ['parts', 'joints', 'moves', 'rider'], 'the mount');
  const { parts, joints = {}, moves = [], rider = {} } = source;
  if (!Array.isArray(parts) || !parts.length) throw new Error('Expected a nonempty array of parts.');
  if (!plain(joints) || !Array.isArray(moves) || !plain(rider)) throw new Error('joints and rider are objects, and moves is an array.');
  known(rider, ['seat', 'hands', 'feet', 'joints'], 'rider');
  const { seat = [0, 0, 0], joints: posed = {} } = rider;
  if (!plain(posed)) throw new Error('The joints of rider are an object.');
  const names = ['body', ...Object.keys(joints)];
  if (names.length > MOUNT_JOINTS + 1 || 'body' in joints) throw new Error(`Name at most ${MOUNT_JOINTS} joints besides body.`);

  const bytes = [PLAIN];
  const saddle = three(bytes, seat, UNIT, 'The seat');
  bytes.push((names.length - 1) | (rider.hands ? 8 : 0) | (rider.feet ? 16 : 0), moves.length, Object.keys(posed).length);
  const hold = (value: unknown, what: string): Hold | undefined => {
    if (!value) return;
    if (!Array.isArray(value) || value.length !== 4) throw new Error(`${what} of rider are at [joint, x, y, z].`);
    const joint = choice(value[0], names, `the joint of ${what}`);
    bytes.push(joint);
    return { joint, at: metres(three(bytes, value.slice(1), UNIT, what)) };
  };
  const hands = hold(rider.hands, 'hands'), feet = hold(rider.feet, 'feet');
  const rests = [new THREE.Vector3(), ...Object.entries(joints).map(([name, at]) => metres(three(bytes, at, UNIT, `The joint ${name}`)))];

  const compiled = moves.map((move, index): Move => {
    if (!Array.isArray(move) || move.length !== 4) throw new Error(`Move ${index + 1} is [joint, axis, driver, amount].`);
    const joint = choice(move[0], names, `the joint of move ${index + 1}`);
    const a = choice(move[1], AXES, `the axis of move ${index + 1}`), d = choice(move[2], DRIVERS, `the driver of move ${index + 1}`);
    const step = Math.round(ranged(move[3], -127 * STEP, 127 * STEP, `Move ${index + 1}'s amount`) / STEP);
    bytes.push(joint | (a << 3) | (d << 5), step & 255);
    return { joint, axis: AXES[a], driver: DRIVERS[d], amount: step * STEP };
  });

  const held = Object.entries(posed).map(([name, turn]): MountDesign['held'][number] => {
    bytes.push(choice(name, JOINTS, 'the joints of rider'));
    const [x, y, z] = three(bytes, turn, STEP, `The rider's ${name}`).map(THREE.MathUtils.degToRad);
    return [name as JointName, x, y, z];
  });

  const colors = [...new Set(parts.map((part, index) => {
    const color = Array.isArray(part) ? part[1] : undefined;
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`Part ${index + 1}: use a #rrggbb color.`);
    return color.toLowerCase();
  }))];
  if (colors.length > MOUNT_COLORS) throw new Error(`Use at most ${MOUNT_COLORS} colors.`);
  bytes.push(colors.length);
  for (const color of colors) for (let at = 1; at < 7; at += 2) bytes.push(parseInt(color.slice(at, at + 2), 16));

  const pieces: Piece[] = [], wheels: Wheel[] = [], lamps: Lamp[] = [];
  let triangles = 0;
  for (const [index, part] of (parts as unknown[][]).entries()) {
    const fail = (why: string): never => { throw new Error(`Part ${index + 1}: ${why}`); };
    const flags = part.filter((value, at) => at > 2 && typeof value === 'string');
    const [name, color, shape, ...args] = part.filter((value, at) => at < 3 || typeof value !== 'string') as [string, string, string, ...number[]];
    const joint = names.indexOf(name), kind = SHAPES.indexOf(shape);
    if (joint < 0) fail(`choose a joint from ${names.join(', ')}.`);
    if (kind < 0) fail(`choose a shape from ${SHAPES.join(', ')}.`);
    if (args.length !== SIZES[kind]) fail(`the ${shape} shape takes ${SIZES[kind]} numbers.`);
    const [finish, second] = flags.filter(isFinish);
    if (second || flags.some(flag => flag !== 'mirror' && flag !== 'glow' && flag !== finish)) fail(`a part ends in mirror, glow, one finish of ${FINISHES.join(', ')}, or none of them.`);
    const mirror = flags.includes('mirror'), glow = flags.includes('glow');
    const paint = colors.indexOf(color.toLowerCase()), dye = parseInt(color.slice(1), 16);
    if (finish) bytes[0] = FINISHED;
    bytes.push(joint | (kind << 3) | (Number(mirror) << 6) | (Number(glow) << 7), paint | (finish ? (FINISHES.indexOf(finish) + 1) << 4 : 0));
    packShape(bytes, shape, args, fail, UNIT);
    if (bytes.length > MOUNT_BYTES) fail(`over ${MOUNT_BYTES} packed bytes. Use fewer parts, moves or joints.`);
    const wrong = flaw(shape, args);
    if (wrong) fail(wrong);
    for (const side of mirror ? [1, -1] : [1]) {
      // The other side of the same joint. A triangle's corners change order with it, so that it faces the same way out.
      const flips = (at: number) => at === 0 || (shape === 'tube' && at === 3) || (shape === 'hull' && at === 5) || (shape === 'triangle' && at % 3 === 0);
      let numbers = side > 0 ? args : args.map((value, at) => (flips(at) ? -value : value));
      if (side < 0 && shape === 'triangle') numbers = [...numbers.slice(0, 3), ...numbers.slice(6), ...numbers.slice(3, 6)];
      const middle = metres(numbers);
      let bone = joint;
      if (shape === 'wheel') {
        const [radius, width] = args.slice(3).map(size => size * 0.001);
        if (wheels.length === MOUNT_WHEELS) fail(`use at most ${MOUNT_WHEELS} wheels.`);
        bone = names.length + wheels.length;
        wheels.push({ joint, bone, at: middle, radius, width });
      }
      pieces.push({ shape, joint: bone, origin: rests[joint].toArray(), args: numbers, dye, finish: finish ?? finishOf(dye), glow });
      triangles += plainTriangles(shape, args);
      if (glow && (shape === 'oval' || shape === 'box' || shape === 'gem')) {
        lamps.push({ joint, at: middle, color: new THREE.Color(dye), size: Math.max(args[3], args[4]) * 0.001 });
      }
    }
    if (triangles > MOUNT_TRIANGLES) fail(`${triangles} / ${MOUNT_TRIANGLES} triangles. Use fewer sides or bands.`);
  }

  let made: THREE.BufferGeometry | undefined;
  return {
    code: btoa(String.fromCharCode(...bytes)), bytes: bytes.length, triangles, pieces,
    get geometry() { return ridden(this)?.geometry ?? (made ??= drawMount(pieces)); },
    dispose: () => made?.dispose(),
    joints: rests, moves: compiled, wheels, lamps, seat: metres(saddle), hands, feet, held,
  };
}

/** The mount in what a peer said of themselves, or none if it is not one. */
export function unpackMount(code: unknown): MountDesign | undefined {
  if (typeof code !== 'string' || !code.length || code.length > Math.ceil(RECIPE_BYTES / 3) * 4) return;
  try {
    const bytes = Uint8Array.from(atob(code), c => c.charCodeAt(0));
    if (bytes[0] === RECIPE) {
      const design = compileModel(unpackRecipe(bytes));
      // Only as it is packed here, so that there is one file to a mount.
      return design.code === code ? design : undefined;
    }
    if (code.length > Math.ceil(MOUNT_BYTES / 3) * 4) return;
    let at = 0;
    const next = () => {
      if (at >= bytes.length) throw new Error('cut short');
      return bytes[at++];
    };
    const signed = (unit: number) => ((next() << 24) >> 24) * unit;
    const triple = (unit: number) => [signed(unit), signed(unit), signed(unit)];
    const version = next();
    if (version !== PLAIN && version !== FINISHED) return;
    const seat = triple(UNIT), has = next(), counts = [next(), next()];
    const names = ['body', ...Array.from({ length: has & 7 }, (_, i) => `j${i}`)];
    const hold = () => [names[next()], ...triple(UNIT)];
    const hands = has & 8 ? hold() : undefined, feet = has & 16 ? hold() : undefined;
    const joints = Object.fromEntries(names.slice(1).map(name => [name, triple(UNIT)]));
    const moves = Array.from({ length: counts[0] }, () => {
      const which = next();
      return [names[which & 7], AXES[(which >> 3) & 3], DRIVERS[which >> 5], signed(STEP)];
    });
    const posed = Object.fromEntries(Array.from({ length: counts[1] }, () => [JOINTS[next()], triple(STEP)]));
    const colors = Array.from({ length: next() }, () => '#' + [next(), next(), next()].map(b => b.toString(16).padStart(2, '0')).join(''));
    const parts = [];
    while (at < bytes.length) {
      const which = next(), kind = (which >> 3) & 7, shape = SHAPES[kind], worn = next();
      const finish = version === FINISHED ? worn >> 4 : 0, color = colors[version === FINISHED ? worn & 15 : worn];
      if (!shape || finish > FINISHES.length) return;
      // The last numbers of these two say how many sides and bands, and are as they are.
      const counted = shape === 'tube' ? 1 : shape === 'oval' ? 2 : 0;
      const args = Array.from({ length: SIZES[kind] }, (_, i) => (i >= SIZES[kind] - counted ? next() : signed(UNIT)));
      parts.push([names[which & 7], color, shape, ...args, ...(which & 64 ? ['mirror'] : []), ...(which & 128 ? ['glow'] : []), ...(finish ? [FINISHES[finish - 1]] : [])]);
    }
    return compileMount({ parts, joints, moves, rider: { seat, ...(hands && { hands }), ...(feet && { feet }), joints: posed } });
  } catch {
    return;
  }
}
