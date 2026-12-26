// An unconnected cloud of light. Only the head and hand emitters follow the
// rig. The other particles drift down a wake with its own momentum.
import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cross, dot, exp, float, fract, max, min, mix, modelViewMatrix,
  oneMinus, positionGeometry, select, sin, smoothstep, userData, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import { identityHue } from '../world/tint';
import { leaving } from '../world/distance';
import { land, lift, stands } from '../world/relief';
import { blendsLight, ground, light, over, shown } from './AvatarInside';
import { AURA_HEAD, haze, nearness, veil } from './AvatarMaterial';
import { JOINT, SIDES, type Rig } from './AvatarSkeleton';

type Scalar = THREE.Node<'float'>;
type Vec3 = THREE.Node<'vec3'>;

// Scale the cloud around the tracked head without changing the rig or camera.
export const GHOST_SCALE = 0.75;

// Dark midtones leave room for the two currents to brighten where they overlap.
const wheel = [
  0xb63847, 0xc06437, 0xc2954a, 0x99a03a,
  0x65a447, 0x35994b, 0x3caa96, 0x388b79,
  0x98a7b1, 0x4173a8, 0x4758bc, 0x75699b,
  0x8c50b2, 0x97459e, 0xc3548b, 0xad385d,
].map(hex => new THREE.Color(hex));

function swatch(position: number) {
  const i = Math.floor(position);
  return wheel[i % wheel.length].clone().lerp(wheel[(i + 1) % wheel.length], position - i);
}

// Named pairs for comparing colours in an offline preview.
const samples = {
  bloom: [14, 4], nectar: [0, 2], citrus: [3, 9], opal: [8, 11],
  reef: [5, 7], aurora: [6, 10], dusk: [12, 1], orchid: [13, 15],
};
const params = new URLSearchParams(location.search);
const preview = params.get('node') === 'offline'
  ? Object.entries(samples).find(([name]) => name === params.get('ghost'))?.[1]
  : undefined;

function ghostColors(identity: string) {
  if (preview) return preview.map(swatch);
  // Keep the primary hue in step with the block. Take the accent from
  // different bytes, between an eighth and half a turn ahead. Going one
  // way avoids assigning another player the same pair in reverse.
  const primary = identityHue(identity) * wheel.length;
  const separation = (0.125 + 0.375 * identityHue(identity, 4)) * wheel.length;
  return [swatch(primary), swatch(primary + separation)];
}

const EYES = 0, LEFT = 1, RIGHT = 2, PLUME = 3, HEART = 4;
const PLUME_PARTICLES = 6900, EYE_PARTICLES = 56;
// How much of the ground a particle hides for the light it adds.
const COVER = 0.56;
// How much of the accent is in the light around them.
const ACCENT_GLOW = 0.25;

/** The kinds of particle, in `source.w`. */
export const KIND = { EYES, LEFT, RIGHT, PLUME, HEART } as const;

/** Every particle of a cloud, in the order they are drawn: `source` and `style` four numbers each, `under` one (see `particles`). */
export interface Seeds {
  source: Float32Array;
  style: Float32Array;
  under: Float32Array;
}

let seeds: Seeds | undefined;

// Seed the same field once for every visitor. Each instance is a soft point,
// expanded in the eye plane because WebGPU hardware points are one pixel.
export function seedParticles(): Seeds {
  if (seeds) return seeds;
  const source: number[] = [], style: number[] = [];
  let state = 417;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const angle = () => random() * 2 * Math.PI;
  function emit(kind: number, x: number, y: number, z: number, size = 1, light = 1) {
    source.push(x, y, z, kind);
    // Broad dim motes fill the spaces between sharper flecks of light.
    const r = random();
    const radius = r < 0.18 ? 0.042 + random() * 0.049 : 0.006 + random() * 0.01;
    const power = r < 0.18 ? 0.057 : r < 0.986 ? 0.183 : 0.89;
    style.push(size * radius * GHOST_SCALE, light * power, r > 0.986 ? 0.78 : random() * 0.175, angle());
  }

  for (const side of SIDES) {
    for (let i = 0; i < 360; i++) {
      const y = random() * 2 - 1, a = angle();
      const r = Math.sqrt((1 - y * y) * random()) * 0.088;
      emit(side < 0 ? LEFT : RIGHT, Math.cos(a) * r, y * 0.129, Math.sin(a) * r, 0.93, 1.52);
    }
  }
  // The two colours share one cloud and the same particle budget. Each
  // seed carries an age and a position inside a diffuse cross section.
  for (let i = 0; i < PLUME_PARTICLES; i++) {
    const a = angle(), r = Math.sqrt(random()) * (0.62 + 0.66 * random());
    emit(PLUME, random(), r * Math.sin(a), r * Math.cos(a), 1.16, 1.02);
  }
  for (let i = 0; i < 130; i++) emit(HEART, random(), angle(), random(), 1.2, 0.08);

  // Blend the eyes last so they stay legible through the moving haze.
  for (const side of SIDES) {
    for (let i = 0; i < EYE_PARTICLES; i++) {
      const a = angle(), r = Math.sqrt(random());
      emit(EYES, side * 0.059 + r * Math.cos(a) * 0.013, r * Math.sin(a) * 0.035, -0.151, 0.48);
    }
  }

  // Inside a block a particle must know how much of the ground it lies on is hidden by those drawn before
  // it (see ./AvatarInside). The hands keep their shape: lay their particles down once in their order on a
  // coarse grid, seen from the front and from the side, and note what each of them finds. The plume
  // drifts, so note only how much of it is drawn before each of its particles. An eye is small and even:
  // each of its particles finds more of the white before it.
  const under: number[] = [];
  const cell = 0.05, side = 8;
  const laid: Record<string, Float32Array> = {};
  let plume = 0, eyes = 0;
  for (let i = 0; i < source.length / 4; i++) {
    const [x, y, z, kind] = source.slice(i * 4, i * 4 + 4);
    if (kind === EYES) under.push(((eyes++ % EYE_PARTICLES) / EYE_PARTICLES) * 0.4);
    else if (kind === PLUME) under.push(plume++ / PLUME_PARTICLES);
    else if (kind === HEART) under.push(1);
    else {
      const adds = (Math.PI / 4) * (style[i * 4] / GHOST_SCALE / cell) ** 2 * style[i * 4 + 1] * COVER;
      let depth = 0;
      [x, z].forEach((across, view) => {
        const grid = laid[`${kind} ${view}`] ??= new Float32Array(side * side);
        const u = across / cell + side / 2, v = y / cell + side / 2;
        const left = Math.floor(u), low = Math.floor(v);
        for (const [at, share] of [[low * side + left, (left + 1 - u) * (low + 1 - v)], [low * side + left + 1, (u - left) * (low + 1 - v)],
          [(low + 1) * side + left, (left + 1 - u) * (v - low)], [(low + 1) * side + left + 1, (u - left) * (v - low)]]) {
          depth += (grid[at] * share) / 2;
          grid[at] += adds * share;
        }
      });
      under.push(1 - Math.exp(-depth));
    }
  }

  seeds = { source: new Float32Array(source), style: new Float32Array(style), under: new Float32Array(under) };
  return seeds;
}

function particles() {
  const { source, style, under } = seedParticles();
  const field = new THREE.InstancedBufferGeometry();
  field.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  field.setIndex([0, 1, 2, 0, 2, 3]);
  field.setAttribute('source', new THREE.InstancedBufferAttribute(source, 4));
  field.setAttribute('style', new THREE.InstancedBufferAttribute(style, 4));
  field.setAttribute('under', new THREE.InstancedBufferAttribute(under, 1));
  field.instanceCount = source.length / 4;
  field.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.25, 0), 3.8);
  return field;
}

const glow = varyingProperty('vec4', 'particleLight');
// Inside a block only: the light of what a particle lies on, and how far off it is.
const lies = varyingProperty('vec3', 'particleGround');
const distance = varyingProperty('float', 'particleDistance');
const vector = (key: string) => userData(key, 'vec3') as unknown as THREE.Node<'vec3'>;
// The eyes stand out above the softer flecks of light in the cloud.
const EYE_LIGHT = vec3(1.04, 1.1, 1.2), FLECK = vec3(0.72, 0.76, 0.8);
const BRIGHT = 1.48;

/** How deep the particles of a hand lie where the eye sees `p`: a soft oval, as wide and as deep as they come to together. */
function hand(key: string, p: THREE.Node<'vec3'>): THREE.Node<'float'> {
  const at = modelViewMatrix.mul(vec4(p, 1)).xyz, palm = modelViewMatrix.mul(vec4(vector(key), 1)).xyz;
  const off = palm.xy.mul(at.z.div(palm.z.min(-0.01))).sub(at.xy).div(GHOST_SCALE);
  return exp(off.mul(off).dot(vec2(250, 132)).negate()).mul(1.24 * COVER) as THREE.Node<'float'>;
}

/** The light of the aura where the eye sees a particle at `at`. The aura reaches up the spine and is brightest at the `brow`. */
function aura(at: THREE.Node<'vec3'>, tint: THREE.Node<'vec3'>): THREE.Node<'vec3'> {
  const spine = modelViewMatrix.mul(vec4(vector('spine'), 1)).xyz, brow = modelViewMatrix.mul(vec4(vector('brow'), 1)).xyz;
  const up = brow.sub(spine).xy, length = up.length().max(0.05), off = at.xy.sub(brow.xy).div(GHOST_SCALE);
  const along = off.dot(up).div(length), across = off.x.mul(up.y).sub(off.y.mul(up.x)).div(length);
  return veil(tint).mul(haze(vec2(across, along.mul(AURA_HEAD).div(length).add(AURA_HEAD)))) as THREE.Node<'vec3'>;
}

/**
 * What the motion of the particles is worked out from: one person's cloud, in the cloud's own axes (those of the
 * mesh that carries it), and how those axes are seen. ./AvatarCrowd reads these from its instances, the
 * per-person mesh from its `userData`.
 */
export interface CloudInputs {
  clock: Scalar;
  tint: Vec3;
  accent: Vec3;
  /** Turns a direction in the head's own axes into the cloud's. */
  turnHead(direction: Vec3): Vec3;
  /** Where each palm is, from the head. */
  left: Vec3;
  right: Vec3;
  /** The three control points of the wake. */
  nearWake: Vec3;
  midWake: Vec3;
  farWake: Vec3;
  /** Where the head is as the eye sees it. */
  headView: Vec3;
  /** How far off across the ground they are, if they fade out for that. One's own does not, nor does anybody inside a block. */
  away?: Scalar;
  /** Turns an offset in the cloud's axes into one as the eye sees it. */
  toView(offset: Vec3): Vec3;
}

/**
 * Moves one particle of a cloud: where it is from the head (`offset`, in the cloud's axes), how strong
 * and how white it is, and on which of the two currents. `thick` is how deep the plume is where it lies, for
 * the inside of a block alone. Called inside a vertex `Fn`.
 */
function moveParticle(io: CloudInputs, withThick: boolean) {
  const t = io.clock;
  const source = attribute('source', 'vec4');
  const style = attribute('style', 'vec4');
  const phase = style.w;
  const kind = source.w;
  const offset = vec3(0).toVar();
  const alpha = float(1).toVar();
  const white = style.z.toVar();
  const thick = withThick ? float(0).toVar() : null;
  // Keep each mote in the same current for its full lifetime.
  const side = select(fract(phase.mul(12.7)).lessThan(0.5), float(-1), float(1));

  // Keep the crown bright from behind, but leave room for the eyes in front.
  const front = io.toView(io.turnHead(vec3(0, 0, -1))).normalize();
  const toward = io.headView.negate().normalize();
  const facing = smoothstep(0.15, 0.72, dot(toward, front));

  If(kind.equal(EYES), () => {
    // The eyes are two hot knots in the mist. Extinguish them as the
    // viewer turns behind the head so they don't shine through the back.
    offset.assign(io.turnHead(source.xyz.add(vec3(0, 0.04, 0))));
    alpha.assign(facing.mul(3.2));
    white.assign(1);
  }).ElseIf(kind.lessThan(PLUME), () => {
    const palm = select(kind.equal(LEFT), io.left, io.right);
    const tuft = vec3(side.mul(0.028), side.mul(0.038), 0);
    offset.assign(palm.add(tuft).add(source.xyz).add(sin(source.zxy.mul(23).add(phase).add(t.mul(3))).mul(0.019)));
  }).Else(() => {
    const heart = kind.equal(HEART);
    // Start each particle in the haze above the face, then let it drift
    // past the eyes and into the wake. Only the eyes turn with the head.
    const age = fract(source.x.add(t.mul(phase.mul(0.017).add(0.19))));
    const height = select(heart, float(0.17), age.mul(1.19).sub(0.19));
    const u = height.max(0);
    const v = oneMinus(u);
    const direction = io.nearWake.mul(v.pow2().mul(3)).add(io.midWake.mul(u.mul(v).mul(3)))
      .add(io.farWake.mul(u.pow2()));
    const path = direction.mul(u).add(vec3(0, height.min(0).mul(-1.65), 0));

    // The colours meet in a pearl of light at the crown, cross in the
    // chest and separate into two wisps near the end of the wake.
    const shoulder = smoothstep(-0.15, 0.25, height);
    const taper = oneMinus(smoothstep(0.25, 1, u).mul(0.91));
    const fork = smoothstep(0.42, 0.76, u);
    const split = sin(u.mul(7.6).add(t.mul(1.2))).mul(0.084).mul(shoulder);
    const across = mix(split, float(0.12), fork).mul(side);
    const width = shoulder.mul(0.088).add(0.142).mul(taper);
    const depth = shoulder.mul(0.06).add(0.16).mul(taper);

    // A broad travelling wave carries the cloud. Independent drift lets
    // particles cross each other without forming long parallel strands.
    const wave = u.mul(8.4).sub(t.mul(1.85)).add(source.y.mul(0.64));
    const billow = sin(wave).mul(u).mul(0.21);
    const sway = sin(u.mul(7.4).sub(t.mul(1.56))).mul(u).mul(0.15);
    const drift = sin(vec3(phase, phase.mul(3), phase.mul(5).add(source.y)).add(t.mul(1.4)).add(height.mul(12)))
      .mul(taper.mul(0.027).add(0.018));
    const cloud = vec3(source.y.mul(width).add(sway).add(across), 0, source.z.mul(depth).add(billow)).add(drift);

    // Tilt the cross section with the wake, easing into the bank below the eyes.
    const axis = mix(vec3(0, -1, 0), direction.normalize(), smoothstep(0, 0.25, u)).normalize();
    const turn = cross(vec3(0, -1, 0), axis);
    const bend = cross(turn, cloud);
    const wake = cloud.add(bend).add(cross(turn, bend).div(oneMinus(axis.y)));
    const spark = sin(vec3(phase, source.y, source.z.mul(6)).add(t)).mul(0.029);
    offset.assign(path.add(select(heart, spark, wake)));
    const crown = oneMinus(smoothstep(-0.04, 0.18, height));
    const shade = oneMinus(crown.mul(facing).mul(0.62));
    const density = smoothstep(-0.19, 0.04, height).mul(taper.sqrt()).mul(oneMinus(smoothstep(0.69, 1, u))).mul(shade);
    alpha.assign(select(heart, float(1), density));
    white.assign(select(heart, float(0.65), mix(white, float(0.42), crown.mul(shade))));
    // The plume is as deep as this in its middle, and thins out to its sides.
    thick?.assign(density.div(taper).mul(exp(source.yz.dot(source.yz).mul(-1.07))).mul(0.9 * COVER));
  });
  const view = io.headView.add(io.toView(offset));
  const flicker = sin(t.mul(3.4).add(phase)).mul(0.29).add(0.87);
  // Fade the emission itself before blending. A fade on a premultiplied
  // point would otherwise light up even its fully transparent corners.
  const near = nearness(view.z.negate() as Scalar), fade = io.away ? oneMinus(leaving(io.away)).mul(near) : near;
  const color = mix(select(side.lessThan(0), io.tint, io.accent).mul(BRIGHT), select(kind.equal(EYES), EYE_LIGHT, FLECK), white);
  glow.assign(vec4(color, style.y.mul(alpha).mul(flicker).mul(fade)));
  const corner = cameraProjectionMatrix.mul(vec4(view, 1).add(vec4(positionGeometry.xy.mul(style.x), 0, 0)));
  return { offset, view, kind, alpha, fade, thick, corner };
}

/** The light of a particle, which `moveParticle` worked out, on its soft round quad. */
const particleLight = () => {
  const d = positionGeometry.xy;
  const falloff = oneMinus(dot(d, d)).max(0);
  const power = glow.w.mul(falloff.pow2()).mul(falloff);
  return { color: glow.xyz.mul(power), cover: power.mul(COVER).min(1) };
};

/** The cloud of the person whose mesh this is, from its `userData` (see `Ghost`). */
function ownCloud(): CloudInputs & { head: THREE.Node<'mat4'>; headLocal: Vec3 } {
  const head = userData('head', 'mat4') as unknown as THREE.Node<'mat4'>;
  const headLocal = head.mul(vec4(0, 0, 0, 1)).xyz;
  return {
    head,
    headLocal,
    clock: userData('clock', 'float') as unknown as Scalar,
    tint: userData('tint', 'color') as unknown as Vec3,
    accent: userData('accent', 'color') as unknown as Vec3,
    turnHead: (direction) => head.mul(vec4(direction, 0)).xyz,
    left: vector('left').sub(headLocal),
    right: vector('right').sub(headLocal),
    nearWake: vector('nearWake'),
    midWake: vector('midWake'),
    farWake: vector('farWake'),
    headView: modelViewMatrix.mul(vec4(headLocal, 1)).xyz,
    toView: (offset) => modelViewMatrix.mul(vec4(offset, 0)).xyz,
  };
}

/** The particles' material for one person's mesh: as the street draws them, or as they are drawn inside a block (see ./AvatarInside). */
function particleMaterial(inside: boolean): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  // The denser parts of the cloud also obscure the background a little.
  blendsLight(material);
  material.vertexNode = Fn(() => {
    const io = ownCloud();
    const moved = moveParticle(io, inside);
    if (inside) {
      const { offset, view, kind, alpha, fade, thick } = moved;
      const under = attribute('under', 'float').toVar();
      const p = io.headLocal.add(offset);
      // The hands are drawn before all of the plume, so a particle that the eye sees on one lies on that too.
      If(kind.greaterThanEqual(PLUME), () => {
        under.assign(oneMinus(exp(under.mul(thick!).add(hand('left', p)).add(hand('right', p)).negate())));
      });
      const clip = cameraProjectionMatrix.mul(vec4(view, 1));
      const empty = shown(ground(clip.xy.div(clip.w).mul(vec2(0.5, -0.5)).add(0.5)));
      // The aura lies there too. It is drawn just before the particles or just after: either way its light and theirs add up.
      const behind = min(empty.add(aura(view, mix(io.tint, io.accent, ACCENT_GLOW))), max(empty, 1));
      const eye = kind.equal(EYES);
      // Under an eye the plume hides four tenths of the ground. The mean of its colours stands for all of it:
      // where many particles lie over each other they come to this, since each hides only COVER of what it adds.
      const mist = mix(behind, mix(mix(io.tint, io.accent, 0.5).mul(BRIGHT), FLECK, 0.1).div(COVER).min(1), select(eye, 0.4, under).mul(fade));
      lies.assign(light(mix(mist, vec3(1), select(eye, under.mul(alpha.div(3.2)), 0)) as Vec3));
      distance.assign(view.z.negate());
    }
    return inside ? moved.corner : moved.corner.add(lift(land.over(stands())));
  })();
  material.fragmentNode = Fn(() => {
    const { color, cover } = particleLight();
    return inside ? over(lies, color, cover, distance) : vec4(color, cover);
  })();
  return material;
}

/**
 * The particles' material for ./AvatarCrowd, which draws many people on the street with one mesh: each instance
 * is a person, whose cloud it reads from `crowd0` to `crowd10` (see `CROWD_STRIDE`).
 */
export function crowdParticleMaterial(): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  blendsLight(material);
  material.vertexNode = Fn(() => {
    const a = (i: number) => attribute(`crowd${i}`, 'vec4');
    // The cloud's axes in the world, with the cloud's scale, and where its head is in the world.
    const axes = [a(0), a(1), a(2)];
    const headWorld = vec3(axes[0].w, axes[1].w, axes[2].w);
    const toWorld = (v: Vec3) => axes[0].xyz.mul(v.x).add(axes[1].xyz.mul(v.y)).add(axes[2].xyz.mul(v.z));
    const head = [a(3), a(4), a(5)];
    const wakes = [a(6), a(7), a(8)];
    const tint = a(9), accent = a(10);
    const io: CloudInputs = {
      clock: tint.w,
      tint: tint.xyz,
      accent: accent.xyz,
      turnHead: (v) => head[0].xyz.mul(v.x).add(head[1].xyz.mul(v.y)).add(head[2].xyz.mul(v.z)),
      left: vec3(head[0].w, head[1].w, head[2].w),
      right: vec3(wakes[0].w, wakes[1].w, wakes[2].w),
      nearWake: wakes[0].xyz,
      midWake: wakes[1].xyz,
      farWake: wakes[2].xyz,
      headView: cameraViewMatrix.mul(vec4(headWorld, 1)).xyz,
      away: headWorld.xz.sub(cameraPosition.xz).length() as Scalar,
      toView: (offset) => cameraViewMatrix.mul(vec4(toWorld(offset), 0)).xyz,
    };
    return moveParticle(io, false).corner.add(lift(land.over(accent.w)));
  })();
  material.fragmentNode = Fn(() => {
    const { color, cover } = particleLight();
    return vec4(color, cover);
  })();
  return material;
}
const materials = { street: particleMaterial(false), inside: particleMaterial(true) };

let field: THREE.InstancedBufferGeometry | undefined;
const local = new THREE.Matrix4();
const head = new THREE.Vector3();
const turned = new THREE.Quaternion();

export class Ghost {
  readonly glowTint: THREE.Color;
  readonly points = new THREE.Mesh(field ??= particles(), materials.street);
  /** What its particles are drawn by, which ./AvatarCrowd reads too. Positions are in the axes of the rig's root. */
  readonly data = {
    clock: 0, stands: 0, tint: new THREE.Color(), accent: new THREE.Color(), head: new THREE.Matrix4(), left: new THREE.Vector3(), right: new THREE.Vector3(),
    spine: new THREE.Vector3(), brow: new THREE.Vector3(), nearWake: new THREE.Vector3(), midWake: new THREE.Vector3(), farWake: new THREE.Vector3(),
  };

  private readonly flow = [
    { offset: this.data.nearWake, rate: 18, drag: 0.022, lift: 0.017 },
    { offset: this.data.midWake, rate: 7, drag: 0.067, lift: 0.023 },
    { offset: this.data.farWake, rate: 3, drag: 0.13, lift: 0.029 },
  ].map(control => ({ ...control, v: new THREE.Vector3() }));

  constructor(identity: string) {
    this.points.name = 'spirit particles';
    this.points.scale.setScalar(GHOST_SCALE);
    const [primary, accent] = ghostColors(identity);
    this.data.tint = primary;
    this.data.accent = accent;
    this.glowTint = primary.clone().lerp(accent, ACCENT_GLOW);
    this.points.userData = this.data;
  }

  /** Has the particles drawn as on the street, or as inside a block. */
  stand(where: 'street' | 'inside') {
    this.points.material = materials[where];
  }

  reset() {
    for (const { v } of this.flow) v.setScalar(0);
  }

  update(rig: Rig, time: number, delta: number, velocity: THREE.Vector3) {
    const { root, bones } = rig;
    const data = this.data;
    data.clock = time;
    root.updateWorldMatrix(true, true);
    local.copy(root.matrixWorld).invert();
    data.head.multiplyMatrices(local, bones.head.matrixWorld);
    this.points.position.setFromMatrixPosition(data.head).multiplyScalar(1 - GHOST_SCALE);
    // The aura keeps the rig's size, so undo the scale of the particles for the two ends of it.
    const { measure } = rig, joint = head.setFromMatrixPosition(data.head);
    data.brow.set(0, measure.eye - measure.joints[JOINT.head].y, 0).applyMatrix4(data.head);
    data.spine.setFromMatrixPosition(bones.spine.matrixWorld).applyMatrix4(local);
    for (const end of [data.brow, data.spine]) end.sub(joint).divideScalar(GHOST_SCALE).add(joint);
    data.left.setFromMatrixPosition(bones.leftHand.matrixWorld).applyMatrix4(local);
    data.right.setFromMatrixPosition(bones.rightHand.matrixWorld).applyMatrix4(local);

    // Filter drag in world space so turning the head can't snap the wake
    // around. Each successive control point remembers more of the old path.
    // On a mount the body leans and rears, and the drag is along the street all the same.
    turned.copy(root.quaternion).invert();
    const drop = THREE.MathUtils.clamp(data.head.elements[13] - 0.08, 0.1, 1.65);
    for (let i = 0; i < this.flow.length; i++) {
      const { v, offset, rate, drag, lift } = this.flow[i];
      v.lerp(velocity, 1 - Math.exp(-delta * rate)).clampLength(0, 23);
      offset.set(-v.x, 0, -v.z).multiplyScalar(drag).applyQuaternion(turned);
      const hang = -drop * (i + 1) / 3 * (1 - Math.hypot(v.x, v.z) * lift);
      // A climb draws the wake out and a fall gathers it. It must never turn over the head.
      const pull = v.y * drag;
      offset.y += hang * (1 + 0.6 * pull / (1 + Math.abs(pull)));
      if (i > 0) offset.z += i * 0.14;
    }
  }
}
