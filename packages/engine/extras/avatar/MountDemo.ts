// `?mountdemo` in the address: made-up people around the start, to see mounts by as others ride them. Nothing of them goes
// over the network. They are told of as peers are: a pose eight times a second, and what they ride. With a number, `?mountdemo=32`,
// there are as many who ride about right ahead, close enough together that a phone held upright has nearly all of them in its picture. Each of them has a
// mount that nobody else has, every other one an aircraft, unless a word after it says `recipe` (all on the same motorbike) or `none` (on foot). With
// `sculpted` beside it (`?mountdemo=32sculpted`) each of them wears the sculpted avatar that whoever looks has on, in colours of their own. With
// `?mountdemo=0` nobody is there. A line in the corner says how fast pictures come. What each has of their own they say as peers do (./MountRiders), and the
// files are there at once. The line says then how many mounts there were to build and paint, and how many avatars, and how long it was from when all
// said so until the last one was there.
import * as THREE from 'three';
import type { World } from '../../World';
import { packSculpt, unpackSculpt } from '../sculpt/SculptCode';
import { compileAvatar } from './AvatarDesign';
import { EYE_HEIGHT } from './AvatarSkeleton';
import { rearedEye } from './Mount';
import { compileModel, unpackMount, type MountDesign } from './MountDesign';
import { KIT, isKind } from './MountKit';
import type { MountRiders } from './MountRiders';
import { stock } from './MountStock';

const EVERY_MS = 125;
/** Where the middle of it all is, in metres ahead of the start. */
const AHEAD = 20;
/** Where somebody is `t` seconds on, from the middle of it all: x, z, the way they face, and how far the front of their mount is up. */
type Way = (t: number) => [number, number, number, number?];
/** What is asked of somebody made up: how they go, how high if what they ride flies, how they look, and whether they ride. */
interface One { way: Way; high?: (t: number) => number; look?: object; rides: boolean }
const { smoothstep } = THREE.MathUtils;
/** Around in a circle, so many radians a second. */
const round = (radius: number, speed: number, turned = 0): Way => (t) => {
  const angle = speed * t;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius, Math.PI - angle + turned];
};
// Off and up on the back wheel, hard on the brakes and up on the front one, a while with a foot down, and back.
const stunts = (x: number): Way => (t) => {
  const cycle = t % 14, back = cycle >= 7, s = cycle % 7;
  const gone = s < 2 ? 3.5 * s * s : s < 3 ? 14 + 14 * (s - 2) : Math.min(40.25, 28 + 14 * Math.min(s - 3, 1.75) - 4 * Math.min(s - 3, 1.75) ** 2);
  const rear = 0.75 * smoothstep(s, 0.9, 1.4) * (1 - smoothstep(s, 2.7, 3)) - 0.5 * smoothstep(s, 3.3, 3.7) * (1 - smoothstep(s, 4.3, 4.7));
  return [back ? x + 3 : x, back ? gone - 26 : 14 - gone, back ? Math.PI : 0, rear];
};
const [long, crop, bob, twins] = [
  { hair: '#ffd27a', cloth: '#5a2f63', cut: 'long', coat: 'tunic' }, { hair: '#e8ecf5', cloth: '#273a34', cut: 'crop', eyes: 'calm' },
  { hair: '#2b2a3a', cloth: '#a33b3b', cut: 'bob', coat: 'mantle' }, { hair: '#5fc7b5', cloth: '#30343f', cut: 'twins' },
];
const everybody: One[] = [
  // Standing in front of whoever comes in, turned a little to the side.
  { way: () => [1.7, 13, 2.5], look: crop, rides: true },
  { way: round(16, 0.8), look: long, rides: true },
  // One long slide, its front to the inside.
  { way: round(8, 1.05, -0.7), look: bob, rides: true },
  { way: stunts(22.5), look: crop, rides: true },
  { way: round(3, 0.28), look: twins, rides: false },
  // A bare ghost, wide round everybody.
  { way: round(30, 0.63), rides: true },
];

/** The rings that a crowd rides in, one behind the other: how far ahead the middle is, how large, how fast and for how many. */
const RINGS = [[7, 3.4, 5.5, 6], [17, 5.4, 7.5, 10], [17, 2.4, 4.5, 4], [29, 6, 8, 10], [29, 2.8, 4.5, 2]];
const PLACES = RINGS.flatMap(([ahead, radius, speed, many], ring) => Array.from({ length: many }, (_, i) => ({ ahead, radius, turning: ((ring % 2 ? -1 : 1) * speed) / radius, at: (i / many) * Math.PI * 2 })));
/** So many who ride about ahead, each of them somebody else. More than there are places for go between the others. On a screen that is `wide` times as wide as an upright phone's they spread. */
const crowd = (many: number, wide: number): One[] => Array.from({ length: many }, (_, i): One => {
  const { ahead, radius, turning, at } = PLACES[i % PLACES.length], across = radius * THREE.MathUtils.clamp(wide, 1, 1.9), colour = (at: number) => `#${new THREE.Color().setHSL((at * 0.381966) % 1, 0.45, 0.5).getHexString()}`;
  return {
    way: (t) => {
      const angle = turning * t + at + (i < PLACES.length ? 0 : 0.35), sin = Math.sin(angle), cos = Math.cos(angle);
      return [cos * across, AHEAD - ahead + sin * radius, Math.atan2(sin * across * turning, -cos * radius * turning)];
    },
    high: (t) => 2.8 + (i % 3) * 0.12 * ahead + 0.4 * Math.sin(t * 0.7 + i),
    rides: true, look: { ...[long, crop, bob, twins][i % 4], hair: colour(i), cloth: colour(i + many) },
  };
});

/** Whether what the one at `i` has of their own is an aircraft. */
const flies = (i: number): boolean => i % 2 === 1;
/** The motorbike or the aircraft with other colours, other proportions and other paint for each `i`, as a peer would have sent it. */
function another(i: number): MountDesign {
  const chance = (k: number) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); }, color = new THREE.Color(), hue = i * 0.381966, wide = 0.85 + chance(1) * 0.3, high = 0.9 + chance(2) * 0.2;
  const turned = (dye: unknown) => { const { h, s, l } = color.set(dye as string).getHSL({ h: 0, s: 0, l: 0 }); return s < 0.3 ? dye : `#${color.setHSL((h + hue) % 1, s, Math.min(0.75, l * (0.8 + chance(3) * 0.5))).getHexString()}`; };
  const look = structuredClone(KIT[flies(i) ? 'aircraft' : 'motorbike'].look) as Record<'parts' | 'paint', Record<string, unknown>[]>;
  for (const one of [...look.parts, ...look.paint]) if (one.color) one.color = turned(one.color);
  for (const part of look.parts) if (part.name === 'skin' || part.name === 'wing' || part.name === 'can') for (const key of ['loft', 'tube']) if (part[key]) part[key] = (part[key] as number[][]).map(([x, y, z, w, h = w]) => [x, y, z, Math.round(w * wide), Math.round(h * high)]);
  look.paint = look.paint.filter((_, k) => chance(k + 10) > 0.12).map((stroke, k) => (stroke.width && chance(k + 90) > 0.5 ? { ...stroke, width: Math.max(1, Math.round((stroke.width as number) * (0.7 + chance(k + 200)))) } : stroke));
  return unpackMount(compileModel(look).code)!;
}

/** A sculpted avatar so many times, each in colours of its own but for the skin. */
async function dyed(bytes: Uint8Array, count: number): Promise<Uint8Array[]> {
  const { parts, paint, ...rest } = unpackSculpt(bytes)!, made: Uint8Array[] = [], color = new THREE.Color(), hsl = { h: 0, s: 0, l: 0 };
  for (let i = 0; i < count; i++) {
    const turned = (dye: number) => { color.setHex(dye).getHSL(hsl); return color.setHSL((hsl.h + i * 0.381966) % 1, hsl.s, hsl.l).getHex(); };
    made.push(packSculpt({
      ...rest, parts: parts.map((part) => (part.made === 'skin' ? part : { ...part, dye: turned(part.dye) })),
      paint: paint.map((stroke) => (stroke.dye === undefined || stroke.made === 'skin' ? stroke : { ...stroke, dye: turned(stroke.dye) })),
    }));
    await new Promise((done) => setTimeout(done));
  }
  return made;
}

/** A small line in the corner: how many pictures a second, how long the slowest one in twenty of them takes, what draws them, and `more`. It is told once a picture. */
function line(backend: string, more: () => string): () => void {
  const label = document.createElement('div'), apart: number[] = [];
  Object.assign(label.style, { position: 'fixed', top: 'calc(var(--top) + 56px)', left: 'var(--left)', padding: '3px 8px', borderRadius: '8px', background: '#10141cb0', color: '#fff', font: '12px/1.4 system-ui', pointerEvents: 'none', zIndex: '4' });
  document.body.append(label);
  let last = 0, said = 0;
  return () => {
    const now = performance.now();
    if (last) apart.push(now - last);
    last = now;
    if (now - said < 1000 || apart.length < 5) return;
    said = now;
    const sorted = [...apart].sort((a, b) => a - b), mean = sorted.reduce((sum, ms) => sum + ms, 0) / sorted.length;
    label.textContent = `${Math.round(1000 / mean)} pictures/s, 1 in 20 over ${sorted[Math.floor(sorted.length * 0.95)].toFixed(0)} ms, ${backend === 'webgpu' ? 'WebGPU' : 'WebGL'}${more()}`;
    // Of the last three seconds or so.
    apart.splice(0, apart.length - Math.round(2000 / mean));
  };
}

const WORDS = ['recipe', 'none'] as const;

export function startMountDemo(world: World, riders: MountRiders): (delta: number) => void {
  const { entities, avatars, graphics, mounts, personFiles, sculpts } = world, asked = new URLSearchParams(location.search).get('mountdemo') ?? '', many = Math.min(64, parseInt(asked) || 0);
  const { x, z } = graphics.rig.position, middle = z - AHEAD, word = WORDS.find((word) => asked.includes(word)), dressed = many > 0 && asked.includes('sculpted');
  if (!avatars.worn && !avatars.coming) {
    avatars.wear(compileAvatar({ body: 'humanoid', look: {}, parts: [] }));
    // For this visit alone.
    try { localStorage.removeItem('lobby.avatar'); } catch { /* Nothing was kept. */ }
  }
  const turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), others: MountDesign[] = [];
  // Whether each of a crowd says what they ride, which nobody else has.
  const says = many > 0 && !word;
  // The files of what they wear, once those are made, and how many of them can be seen.
  let files: Uint8Array[] | undefined, dyeing = false, begun = 0, dressing = 0, built = '', worn = dressed ? ', wear a sculpted avatar for them to have it too' : '';
  const people = (many ? crowd(many, Math.tan(THREE.MathUtils.degToRad(graphics.camera.fov / 2)) * graphics.camera.aspect / 0.45) : asked === '0' ? [] : everybody).map(({ way, high, look, rides }, i) => {
    const peer = `de${i.toString(16).padStart(2, '0')}`.padEnd(32, '0');
    entities.peerJoined(peer, `${i.toString(16).padStart(2, '0')}c4`.repeat(16));
    const person = entities.people.get(peer)!, { avatar } = person;
    if (look) avatar.wear(compileAvatar({ body: 'humanoid', look, parts: [] }));
    // As whoever arrives riding: nobody sees them before it is known on what.
    if (says) person.hold();
    return { peer, person, avatar, way, high, rides, sent: 0, floated: false };
  });
  const design = (rides: boolean, i: number): MountDesign | undefined => {
    if (!rides || (many && word === 'none')) return;
    return says ? (others[i] ??= another(i)) : stock('motorbike');
  };
  /** They all put on what they wear. */
  const dress = () => {
    dressing = performance.now();
    performance.mark('mountdemo');
    for (const [i, { avatar }] of people.entries()) void sculpts.load(files![i]).then((design) => design && avatar.wear(design));
  };
  /** Looks how many can be seen in what they wear: painted, if they are near enough to be drawn from their mesh. */
  const looks = () => {
    const there = people.filter(({ avatar: { design, figure } }) => design?.sculpt && (!figure || design.sculpt.spot.w >= 0)).length, done = there === people.length;
    worn = `, ${done ? '' : `${there} of `}${people.length} dressed${done ? ` in ${((performance.now() - dressing) / 1000).toFixed(1)} s` : ''}`;
    if (done) dressing = -1;
  };
  /** They all say it, once it is known what they ride. */
  const say = () => {
    const all = people.map(({ rides }, i) => design(rides, i));
    if (all.some((one) => !one)) return;
    begun = performance.now();
    performance.mark('mountdemo');
    for (const [i, { peer }] of people.entries()) {
      const { code, model } = all[i]!, known = isKind(code), name = (1 + all.findIndex((one) => one === all[i])).toString(16).padStart(64, '0');
      riders.told(peer, known ? code : 'motorbike', known ? undefined : personFiles.take(name, model!.bytes));
    }
  };
  /** Looks how many of the different mounts are there, painted. */
  const count = () => {
    const all = new Set<string>(), there = new Set<string>();
    for (const [i, one] of people.entries()) {
      const { code } = design(one.rides, i)!, { mount } = one.avatar;
      all.add(code);
      if (mount?.design.code === code && mount.design.model?.painted) there.add(code);
      one.floated ||= one.person.seen && one.avatar.floats;
    }
    const floated = people.filter((one) => one.floated).length, done = there.size === all.size;
    built = `, ${done ? '' : `${there.size} of `}${all.size} built${done ? ` in ${((performance.now() - begun) / 1000).toFixed(1)} s` : ''}${floated ? `, ${floated} floated` : ''}`;
    if (done) begun = -1;
  };
  const tick = line(graphics.backend, () => built + worn);
  return () => {
    tick();
    const mine = avatars.worn?.sculpt;
    if (dressed && mine && !dyeing) {
      dyeing = true;
      worn = '';
      void dyed(mine.bytes, many).then((made) => { files = made; });
    }
    // All at once, as in a crowd that somebody comes into.
    if (says && !begun && (!dressed || files)) say();
    else if (begun > 0) count();
    if (files && !dressing && (begun || !says)) dress();
    else if (dressing > 0) looks();
    const now = performance.now();
    for (const [i, one] of people.entries()) {
      const is = design(one.rides, i);
      if (!says && one.avatar.mount?.design !== is) mounts.put(one.avatar, is);
      if (now - one.sent < EVERY_MS) continue;
      one.sent = now;
      const t = now / 1000, [px, pz, yaw, rear = 0] = one.way(t), [ax, az] = one.way(t - 0.02), [bx, bz] = one.way(t + 0.02);
      const high = (t: number) => (says && flies(i) ? one.high!(t) : 0);
      const [height, behind] = is ? rearedEye(is, rear) : [EYE_HEIGHT, 0];
      const pose = new Float32Array(29);
      pose.set([x + px, high(t), middle + pz, (bx - ax) / 0.04, (high(t + 0.02) - high(t - 0.02)) / 0.04, (bz - az) / 0.04, x + px + Math.sin(yaw) * behind, high(t) + height, middle + pz + Math.cos(yaw) * behind]);
      turn.setFromAxisAngle(up, yaw).toArray(pose, 9);
      entities.peerPose(one.peer, pose, now, EVERY_MS);
    }
  };
}
