// What mounts leave behind and throw ahead: tyre marks, smoke, sparks, the light of their lamps and their shadows. All of
// it follows from how each one moves (./Mount), so every page sees much the same and nobody sends any of it.
//
// It is three draws however many ride: strips that lie on the ground, those that hang in the air, and sprites, which face the eye.
// A mark, a puff or a spark is written once, with when it began, and the graphics card has it move, grow and fade; the
// oldest make room for the newest. So that they are not gone too soon where many ride together, each then writes fewer and longer
// ones. Only lamps and shadows, at the front of the two, are written anew in every picture.
import {
  Fn, If, attribute, cameraPosition, cameraProjectionMatrix, cameraWorldMatrix, clamp, cross, dot, exp, float, max, mix, normalize, oneMinus,
  positionGeometry, positionWorld, pow, select, sin, smoothstep, uniform, varying, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { leaving } from '../world/distance';
import { land, raised, seenAt } from '../world/relief';
import type { Mount } from './Mount';

const STRIDE = 16;
/** Riders whose lamps and shadows are drawn, the first of those handed over. */
const LIT = 48;
const LAMPS = 3;
const STRIPS = 2048;
const STREAKS = 512;
const SPRITES = 1024;
/** Up to so many who slide, tail lamps that are fast and riders who make smoke, each writes as much as if it were alone. */
const FEW = { slide: 2, fast: 8, smoke: 5 };
/** Beyond this from the eye, in metres, nobody sees a mark being made, and beyond the second no lamp shines. */
const NEAR = 80;
const FAR = 220;
/** What flies this high, in metres, throws no shadow any more. */
const SHADOWLESS = 14;

const SKID = 0, SHADOW = 1, BEAM = 2, STREAK = 3;
const PUFF = 0, SPARK = 1, LIGHT = 2;
const SKID_SECONDS = 9;
/** What lies on the street is this far over it, in metres. */
const OVER = 0.02;
/** What lies on the street is drawn in so many pieces across and along, each corner of which lies on the land. */
const ACROSS = 4, ALONG = 8;
/**
 * The land bends within a piece, and would cover it there. So the depth of a piece is that of one so much higher, in metres, and it hides behind nothing that is lower than that over the street. The flatter one looks at the
 * land, the farther before it that is, but it is never taken for more than at such a sine. What hangs in the air has no more than `HIGHER`.
 */
const HIGHER = 0.09, FLATTEST = 0.03;

const { clamp: limit, smoothstep: rise } = THREE.MathUtils;
type Rgb = readonly [number, number, number];
const WARM: Rgb = [1, 0.5, 0.16], CHARGED: Rgb = [0.35, 0.8, 1], SMOKE: Rgb = [0.42, 0.47, 0.56];

/** So many ranges that wait to be uploaded are one of everything. */
const RANGES = 32;

/** A strip in pieces: `x` goes across it from -1 to 1 and `z` along it from 0 to 1. */
function pieces(across: number, along: number): [corners: number[], index: number[]] {
  const corners: number[] = [], index: number[] = [], row = across + 1;
  for (let j = 0; j <= along; j++) for (let i = 0; i <= across; i++) corners.push((i / across) * 2 - 1, 0, j / along);
  for (let j = 0; j < along; j++) for (let i = 0; i < across; i++) {
    const a = j * row + i;
    index.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
  }
  return [corners, index];
}

/** Records on the graphics card, some of them written in every picture and the others round and round. */
class Ring {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  readonly #records: Float32Array;
  readonly #buffer: THREE.InstancedInterleavedBuffer;
  readonly #fixed: number;
  readonly #size: number;
  #next = 0;
  /** How many of those that go round have been written since all of them had faded. */
  #used = 0;
  #written: [number, number][] = [];
  /** When the last of those that go round has faded. */
  #until = -Infinity;
  #lit = 0;

  constructor([corners, index]: [corners: number[], index: number[]], material: THREE.Material, fixed: number, size: number, name: string) {
    this.#fixed = fixed;
    this.#size = size;
    const count = fixed + size;
    this.#records = new Float32Array(count * STRIDE);
    this.#buffer = new THREE.InstancedInterleavedBuffer(this.#records, STRIDE).setUsage(THREE.DynamicDrawUsage);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
    geometry.setIndex(index);
    for (let i = 0; i < 4; i++) geometry.setAttribute(`${name}${i}`, new THREE.InterleavedBufferAttribute(this.#buffer, 4, i * 4));
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = `mount ${name}`;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** Writes one that is there until `until`. */
  add(until: number, ...record: number[]): void {
    const at = this.#fixed + this.#next;
    this.#records.set(record, at * STRIDE);
    const last = this.#written.at(-1);
    if (last && last[0] + last[1] === at) last[1]++;
    else this.#written.push([at, 1]);
    this.#next = (this.#next + 1) % this.#size;
    this.#used = Math.max(this.#used, this.#next || this.#size);
    this.#until = Math.max(this.#until, until);
  }

  /** Writes one that is there in this picture. */
  light(...record: number[]): void {
    if (this.#lit < this.#fixed) this.#records.set(record, this.#lit++ * STRIDE);
  }

  /** Hands over what was written since the last picture. */
  show(now: number, was: number): number {
    const lit = this.#lit;
    this.#records.fill(0, lit * STRIDE, Math.max(lit, was) * STRIDE);
    if (Math.max(lit, was)) this.#written.push([0, Math.max(lit, was)]);
    // The renderer takes the ranges off as it uploads them. Of a page that draws nothing for a while they wait here.
    for (const [at, count] of this.#written) this.#buffer.addUpdateRange(at * STRIDE, count * STRIDE);
    if (this.#buffer.updateRanges.length > RANGES) {
      this.#buffer.clearUpdateRanges();
      this.#buffer.addUpdateRange(0, this.#records.length);
    }
    if (this.#written.length) this.#buffer.needsUpdate = true;
    this.#written = [];
    this.#lit = 0;
    // Once all have faded they begin again at the front, so that no more is drawn than has to be.
    if (now >= this.#until) this.#next = this.#used = 0;
    this.mesh.geometry.instanceCount = this.#used ? this.#fixed + this.#used : lit;
    this.mesh.visible = lit > 0 || this.#used > 0;
    return lit;
  }
}

function seeThrough(): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  material.transparent = true;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  // Its own light, over what its alpha leaves of the picture: with none it only adds.
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.OneFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
  return material;
}

/** Each from one place and moment to another: `strip0` and `strip1`; `strip2` colour and half its width; `strip3` kind, strength and seconds. */
function stripMaterial(now: THREE.Node<'float'>): THREE.NodeMaterial {
  const material = seeThrough();
  const [from, to, look, how] = [0, 1, 2, 3].map((i) => attribute(`strip${i}`, 'vec4') as THREE.Node<'vec4'>);
  const t = positionGeometry.z;
  const age = varying(now.sub(mix(from.w, to.w, t))) as THREE.Node<'float'>;
  material.positionNode = Fn(() => {
    const middle = mix(from.xyz, to.xyz, t);
    const along = to.xyz.sub(from.xyz).add(vec3(0, 0, 0.0001));
    const facing = select(how.x.greaterThan(STREAK - 0.5), cameraPosition.sub(middle), vec3(0, 1, 0));
    const edge = middle.add(normalize(cross(facing, along).add(vec3(0.0001, 0, 0))).mul(positionGeometry.x.mul(look.w)));
    // Where it has faded all of it is in one point, and costs no pixel.
    return select(now.sub(to.w).lessThan(how.z), edge, vec3(0, -9, 0));
  })();
  // What is nearer along the same look is at the same place of the screen, and only its depth is another.
  const up = land.up(positionWorld.xz as THREE.Node<'vec2'>).toVar(), on = raised(material, up).vertexNode as THREE.Node<'vec4'>;
  const lies = land.lie(positionWorld.xz as THREE.Node<'vec2'>), steep = dot(normalize(vec3(lies.x.negate(), 1, lies.y.negate())), normalize(seenAt(up)).negate());
  // The far side of a hill is behind it.
  const nearer = select(how.x.greaterThan(STREAK - 0.5).or(steep.lessThan(0)), HIGHER, float(HIGHER).div(max(steep, FLATTEST)));
  material.vertexNode = on.add(vec4(0, 0, cameraProjectionMatrix.mul(vec4(0, 0, 0, 1)).z.mul(nearer.div(max(on.w, HIGHER * 2))), 0));
  const across = varying(positionGeometry.x) as THREE.Node<'float'>, far = varying(t) as THREE.Node<'float'>;
  const left = varying(clamp(oneMinus(age.div(max(how.z, 0.001))), 0, 1)) as THREE.Node<'float'>;
  const clear = varying(oneMinus(leaving(mix(from.xyz, to.xyz, t).xz.sub(cameraPosition.xz).length()))) as THREE.Node<'float'>;
  material.fragmentNode = Fn(() => {
    const kind = how.x, strength = how.y.mul(clear).toVar();
    const x2 = across.mul(across).toVar();
    const color = vec4(0).toVar();
    // One kind for all of a strip, so a pixel works out that alone.
    If(kind.lessThan(SKID + 0.5), () => {
      // Rubber on dark glass is paler than the glass. It glows while it is hot.
      const edge = oneMinus(smoothstep(0.55, 1, across.abs())).mul(strength);
      const cover = edge.mul(left).mul(0.6);
      color.assign(vec4(vec3(0.085, 0.095, 0.115).mul(cover).add(look.xyz.mul(edge).mul(exp(age.mul(-3.6))).mul(0.6)), cover));
    }).ElseIf(kind.lessThan(SHADOW + 0.5), () => {
      const y = far.mul(2).sub(1);
      color.assign(vec4(0, 0, 0, oneMinus(smoothstep(0.1, 1, x2.add(y.mul(y)))).mul(strength)));
    }).ElseIf(kind.lessThan(BEAM + 0.5), () => {
      const ends = oneMinus(far), sides = oneMinus(x2);
      const wide = mix(float(9), float(2.4), far);
      color.assign(vec4(look.xyz.mul(strength).mul(exp(x2.mul(wide).negate())).mul(sides).mul(smoothstep(0, 0.16, far)).mul(ends.mul(ends)), 0));
    }).Else(() => {
      const thin = oneMinus(x2);
      color.assign(vec4(look.xyz.mul(strength).mul(left).mul(left).mul(thin.mul(thin)), 0));
    });
    return color;
  })();
  return material;
}

/** Each a place and when it began, `sprite0`; where it goes and for how long, `sprite1`; its colour and size, `sprite2`; its kind, strength, growth and seed, `sprite3`. */
function spriteMaterial(now: THREE.Node<'float'>): THREE.NodeMaterial {
  const material = seeThrough();
  const [start, going, look, how] = [0, 1, 2, 3].map((i) => attribute(`sprite${i}`, 'vec4') as THREE.Node<'vec4'>);
  const age = max(now.sub(start.w), 0), life = max(going.w, 0.001);
  const left = varying(clamp(oneMinus(age.div(life)), 0, 1)) as THREE.Node<'float'>;
  const lasts = varying(age) as THREE.Node<'float'>;
  const corner = positionGeometry.xy, corners = varyingProperty('vec3', 'spriteCorners');
  material.positionNode = Fn(() => {
    const spark = how.x.greaterThan(SPARK - 0.5).and(how.x.lessThan(SPARK + 0.5));
    // Smoke is held by the air, and a spark falls.
    const drifted = going.xyz.mul(oneMinus(exp(age.mul(-2.2))).div(2.2));
    const thrown = going.xyz.mul(age).sub(vec3(0, age.mul(age).mul(6), 0));
    const at = start.xyz.add(select(spark, thrown, drifted)).toVar();
    at.y.assign(max(at.y, 0.02));
    const right = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz, up = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz;
    const size = look.w.add(how.z.mul(pow(age, 0.6)));
    const view = normalize(cameraPosition.sub(at));
    // A spark is drawn as long as the way it goes in a moment.
    const way = going.xyz.sub(vec3(0, age.mul(12), 0)).toVar();
    const long = at.add(way.mul(corner.y.mul(0.014))).add(normalize(cross(way, view).add(vec3(0.0001, 0, 0))).mul(corner.x.mul(size)));
    const shines = how.x.greaterThan(LIGHT - 0.5);
    const round = at.add(right.mul(corner.x).add(up.mul(corner.y)).mul(size)).add(view.mul(select(shines, 0.12, 0))).toVar();
    // The street would cut a light off that reaches under it, in a straight line. So what would be under it lies on it instead: each
    // corner comes nearer along the line of sight, and from the eye the light is as round as it was.
    If(shines.and(round.y.lessThan(OVER)), () => {
      round.assign(mix(cameraPosition, round, max(cameraPosition.y.sub(OVER), 0.01).div(max(cameraPosition.y, OVER + 0.01).sub(round.y))));
    });
    const place = select(oneMinus(age.div(life)).greaterThan(0), select(spark, long, round), vec3(0, -9, 0)).toVar();
    // Its corners are then not equally far off. What is between them goes by the picture all the same, and not by how far off it is.
    const far = max(dot(place.sub(cameraPosition), cameraWorldMatrix.mul(vec4(0, 0, -1, 0)).xyz), 0.01);
    corners.assign(vec3(corner.mul(far), far));
    return place;
  })();
  raised(material, land.up(start.xz as THREE.Node<'vec2'>));
  const p = corners.xy.div(corners.z);
  const clear = varying(oneMinus(leaving(start.xz.sub(cameraPosition.xz).length()))) as THREE.Node<'float'>;
  material.fragmentNode = Fn(() => {
    const kind = how.x, strength = how.y.mul(clear).toVar();
    const d2 = dot(p, p).toVar();
    // The corners of its square, where there is nothing of it.
    d2.greaterThan(1).discard();
    const soft = oneMinus(d2).toVar();
    const color = vec4(0).toVar();
    If(kind.lessThan(PUFF + 0.5), () => {
      const wisp = p.mul(2.6).add(vec2(how.w.mul(17), how.w.mul(29).add(lasts)));
      const cloud = sin(wisp.x.add(wisp.y.mul(1.7))).mul(sin(wisp.y.sub(wisp.x.mul(0.8)))).mul(0.28).add(0.76);
      // It thins out towards the ground, or its flat picture would show where it cuts through.
      const smoke = soft.mul(soft).mul(cloud).mul(left.mul(left)).mul(strength).mul(positionWorld.y.mul(2.5).clamp(0, 1)).mul(lasts.mul(12).min(1));
      color.assign(vec4(look.xyz.mul(smoke), smoke.mul(0.8)));
    }).ElseIf(kind.lessThan(SPARK + 0.5), () => {
      color.assign(vec4(look.xyz.mul(1.4).mul(strength).mul(left).mul(soft), 0));
    }).Else(() => {
      const near = soft.mul(soft).mul(soft), core = near.mul(near).mul(near);
      color.assign(vec4(look.xyz.mul(strength).mul(left).mul(near.mul(near).mul(0.7).add(core.mul(core).mul(0.9)).add(near.mul(0.12))), 0));
    });
    return color;
  })();
  return material;
}

/** What is kept of a mount between two pictures. */
interface Trail {
  /** Where each wheel last left a mark, and when, if it goes on. */
  marks: ({ at: THREE.Vector3; time: number } | undefined)[];
  /** Where the streak of each lamp has got to, and when. */
  streaks: ({ at: THREE.Vector3; time: number } | undefined)[];
  smoke: number;
  sparks: number;
  flames: number;
}

const at = new THREE.Vector3();
const way = new THREE.Vector3();
const side = new THREE.Vector3();
const color = new THREE.Color();
const around = () => Math.random() * 2 - 1;

export class MountEffects {
  /** Put this in the street's scene. */
  readonly object = new THREE.Group();
  readonly #now = uniform(0);
  readonly #strips = new Ring(pieces(ACROSS, ALONG), stripMaterial(this.#now as unknown as THREE.Node<'float'>), LIT * (LAMPS + 1), STRIPS, 'strip');
  /** A streak is gone in half a second, and a mark stays for many. Of their own they do not take the places of marks. */
  readonly #streaks: Ring;
  readonly #sprites = new Ring([[-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], [0, 1, 2, 0, 2, 3]], spriteMaterial(this.#now as unknown as THREE.Node<'float'>), LIT * LAMPS, SPRITES, 'sprite');
  readonly #trails = new WeakMap<Mount, Trail>();
  #lit: [number, number] = [0, 0];
  /** How many slid and how many tail lamps were fast in the last picture, and in this one so far. */
  #sliding = 0;
  #fast = 0;
  #slides = 0;
  #streaked = 0;

  constructor() {
    this.object.name = 'mount effects';
    this.#streaks = new Ring(pieces(1, 1), this.#strips.mesh.material, 0, STREAKS, 'strip');
    // On the ground first, under all that is seen through.
    this.#strips.mesh.renderOrder = -5;
    this.object.add(this.#strips.mesh, this.#sprites.mesh, this.#streaks.mesh);
  }

  /** What `ClientStage.keep` has built before anybody rides by. */
  spares(): THREE.Object3D[] {
    return [this.#strips, this.#sprites].map(({ mesh }) => new THREE.Mesh(mesh.geometry, mesh.material));
  }

  /** Goes on by `delta` seconds with all the mounts that are to be seen from `eye`. */
  update(mounts: Iterable<Mount>, eye: THREE.Vector3, delta: number): void {
    this.#now.value += delta;
    this.#slides = this.#streaked = 0;
    for (const mount of mounts) this.#follow(mount, eye, delta);
    this.#sliding = this.#slides;
    this.#fast = this.#streaked;
    this.#streaks.show(this.#now.value, 0);
    this.#lit = [this.#strips.show(this.#now.value, this.#lit[0]), this.#sprites.show(this.#now.value, this.#lit[1])];
  }

  #follow(mount: Mount, eye: THREE.Vector3, delta: number): void {
    const { object, design } = mount;
    const distance = object.position.distanceTo(eye);
    if (distance > FAR) return;
    object.updateMatrixWorld();
    const sin = Math.sin(object.rotation.y), cos = Math.cos(object.rotation.y), whole = object.scale.x;
    const { y } = object.position, low = y < 0.6, flies = !design.wheels.length;
    /** How much what flies is out of reach of the street, from 0 to 1. */
    const high = flies ? limit(y / SHADOWLESS, 0, 1) : 0;
    const shine = (strength: number, size: number, rgb: Rgb) =>
      this.#sprites.light(at.x, at.y, at.z, this.#now.value, 0, 0, 0, 1e9, ...rgb, size, LIGHT, strength, 0, 0);

    let tail: THREE.Vector3 | undefined;
    for (const [i, lamp] of design.lamps.slice(0, LAMPS).entries()) {
      mount.shines(lamp, at);
      // The mount is raised as one, and its light by the land right under that.
      at.y += mount.stands - land.at(at.x, at.z);
      const ahead = lamp.at.z + design.joints[lamp.joint].z < 0;
      // One sees a lamp from the side it shines to.
      way.subVectors(eye, at).normalize();
      const seen = rise((ahead ? -1 : 1) * (way.x * sin + way.z * cos), -0.25, 0.55);
      const rgb = color.copy(lamp.color).convertLinearToSRGB().toArray() as [number, number, number];
      const braking = limit(-mount.load * 1.6, 0, 1);
      const strength = whole * seen * (ahead ? 0.85 : 0.45 + 0.75 * braking);
      if (strength > 0.01) shine(strength, lamp.size * (ahead ? 4.2 : 3 + 2 * braking), rgb);
      if (!ahead) (tail ??= new THREE.Vector3()).copy(at);
      else if ((low || (flies && high < 1)) && distance < NEAR) {
        // From up in the air it falls farther ahead, wide and faint.
        const from = 0.3 + 6 * high, reach = 11 + 8 * high;
        this.#strips.light(at.x - sin * from, 0.013, at.z - cos * from, 0, at.x - sin * reach, 0.013, at.z - cos * reach, 0, ...rgb, 2.6 + 3 * high, BEAM, 0.34 * whole * (1 - high) * limit(1 - 2.2 * mount.rear, 0, 1), 1e9, 0);
      }
      if (!ahead && distance < NEAR) this.#streak(mount, i, at, rgb, braking, lamp.size);
    }
    // Wide and faint from high up, by which one sees how high it is and where it comes down.
    if (low || (flies && high < 1)) {
      const long = (flies ? 1.35 + 1.6 * high : 1.15) * whole, { x, z } = object.position;
      this.#strips.light(x + sin * long, 0.011, z + cos * long, 0, x - sin * long, 0.011, z - cos * long, 0, 0, 0, 0, flies ? long * 0.92 : 0.42 * whole, SHADOW, 0.85 * whole * (1 - high) ** 1.5, 1e9, 0);
    }
    if (distance < NEAR && whole > 0.9) this.#wear(mount, delta, tail, sin, cos);
  }

  #trail(mount: Mount): Trail {
    let trail = this.#trails.get(mount);
    if (!trail) this.#trails.set(mount, (trail = { marks: [], streaks: [], smoke: 0, sparks: 0, flames: 0 }));
    return trail;
  }

  /** The light that a tail lamp, the mount's `i`th, leaves hanging in the air for a moment: each its own. */
  #streak(mount: Mount, i: number, from: THREE.Vector3, rgb: Rgb, braking: number, size: number): void {
    const trail = this.#trail(mount), now = this.#now.value;
    const strength = Math.max(rise(Math.abs(mount.forward), 9, 19) * 0.55, braking * rise(Math.abs(mount.forward), 4, 9) * 0.8, mount.kick);
    if (strength < 0.03) return void (trail.streaks[i] = undefined);
    this.#streaked++;
    const last = trail.streaks[i];
    if (last && last.at.distanceToSquared(from) < (0.2 * Math.max(1, this.#fast / FEW.fast)) ** 2) return;
    if (last && last.at.distanceToSquared(from) < 9) {
      this.#streaks.add(now + 0.5, ...last.at.toArray(), last.time, ...from.toArray(), now, ...rgb, size * 0.26, STREAK, strength, 0.45, 0);
    }
    trail.streaks[i] = { at: from.clone(), time: now };
  }

  /** What its tyres do to the street. */
  #wear(mount: Mount, delta: number, tail: THREE.Vector3 | undefined, sin: number, cos: number): void {
    const trail = this.#trail(mount), now = this.#now.value;
    const { wheels, joints } = mount.design;
    const charged = mount.charge > 0.6;
    let back = -1, backmost = -Infinity;
    wheels.forEach((wheel, i) => {
      const z = joints[wheel.joint].z + wheel.at.z;
      if (z > backmost) [back, backmost] = [i, z];
    });
    if (mount.slip >= 0.12) this.#slides++;
    // From 26 centimetres each to a metre.
    const long = 0.07 * limit(this.#sliding / FEW.slide, 1, 4) ** 2, share = Math.min(1, FEW.smoke / Math.max(1, this.#sliding));
    wheels.forEach((wheel, i) => {
      const last = trail.marks[i];
      const slip = i === back ? mount.slip : rise(mount.slip, 0.75, 1) * 0.6 * Math.min(1, Math.abs(mount.slide) * 3);
      if (!mount.touches(i, at) || mount.object.position.y > 0.05 || slip < 0.12) return void (trail.marks[i] = undefined);
      at.y = 0.015;
      if (!last) trail.marks[i] = { at: at.clone(), time: now };
      else if (last.at.distanceToSquared(at) > long) {
        if (last.at.distanceToSquared(at) < 9) {
          this.#strips.add(now + SKID_SECONDS, ...last.at.toArray(), last.time, ...at.toArray(), now, ...(charged ? CHARGED : WARM), wheel.width * (0.24 + 0.16 * slip), SKID, slip, SKID_SECONDS, 0);
        }
        last.at.copy(at);
        last.time = now;
      }
    });

    if (back < 0) return;
    const slipping = mount.touches(back, at) && mount.object.position.y < 0.05 ? mount.slip : 0;
    // Back along the way it points, and out to the side it slides to.
    way.set(sin, 0, cos);
    side.set(cos, 0, -sin).multiplyScalar(mount.slide * Math.abs(mount.forward) * 0.25);
    trail.smoke = slipping > 0.25 ? Math.min(3, trail.smoke + slipping * 22 * share * delta) : 0;
    for (; trail.smoke >= 1; trail.smoke--) {
      const life = 1 + Math.random() * 0.7;
      this.#sprites.add(now + life, at.x + around() * 0.1, 0.12, at.z + around() * 0.1, now,
        way.x * 0.8 + side.x + around() * 0.5, 0.5 + Math.random() * 0.7, way.z * 0.8 + side.z + around() * 0.5, life, ...SMOKE, 0.2, PUFF, 0.75 * slipping, 0.9, Math.random());
    }
    const sparking = slipping > 0.3 && mount.charge > 0.25 ? (charged ? 90 : 36) : 0;
    trail.sparks = sparking ? Math.min(6, trail.sparks + sparking * share * delta) : 0;
    for (; trail.sparks >= 1; trail.sparks--) {
      const life = 0.2 + Math.random() * 0.3, fast = 2 + Math.random() * 4;
      this.#sprites.add(now + life, at.x, 0.05, at.z, now, way.x * fast + side.x + around() * 1.8, 1 + Math.random() * 2.4, way.z * fast + side.z + around() * 1.8, life,
        ...(charged ? CHARGED : WARM), 0.018, SPARK, 1, 0, 0);
    }
    trail.flames = mount.kick > 0.2 && tail ? Math.min(6, trail.flames + 110 * delta) : 0;
    for (; trail.flames >= 1; trail.flames--) {
      // They go along with it, a little slower.
      const life = 0.1 + Math.random() * 0.14, fast = 4 - mount.forward * 0.95;
      this.#sprites.add(now + life, tail!.x + way.x * 0.1 + around() * 0.05, tail!.y - 0.34, tail!.z + way.z * 0.1 + around() * 0.05, now,
        way.x * fast + around() * 0.6, around() * 0.4, way.z * fast + around() * 0.6, life, ...CHARGED, 0.2, LIGHT, 0.5 * mount.kick, 0.5, 0);
    }
  }
}
