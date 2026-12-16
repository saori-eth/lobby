// An unconnected cloud of light. Only the head and hand emitters follow the
// rig. The other particles drift down a wake with its own momentum.
import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, cameraProjectionMatrix, cross, dot, exp, float, fract, max, min, mix, modelViewMatrix,
  oneMinus, positionGeometry, select, sin, smoothstep, userData, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import { blendsLight, ground, light, over, shown } from './inside';
import { AURA_HEAD, haze, nearness, veil } from './material';
import { JOINT, SIDES, type Rig } from './skeleton';

// Scale the cloud around the tracked head without changing the rig or camera.
export const GHOST_SCALE = 0.75;

const EYES = 0, LEFT = 1, RIGHT = 2, PLUME = 3, HEART = 4;
const PLUME_PARTICLES = 6900, EYE_PARTICLES = 56;
// How much of the ground a particle hides for the light it adds.
const COVER = 0.83;

// Seed the same field once for every visitor. Each instance is a soft point,
// expanded in the eye plane because WebGPU hardware points are one pixel.
function particles() {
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
  // One continuous volume from above the eyes to the trailing tip. Each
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
  // it (see ./inside). The hands keep their shape: lay their particles down once in their order on a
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

  const field = new THREE.InstancedBufferGeometry();
  field.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  field.setIndex([0, 1, 2, 0, 2, 3]);
  field.setAttribute('source', new THREE.InstancedBufferAttribute(new Float32Array(source), 4));
  field.setAttribute('style', new THREE.InstancedBufferAttribute(new Float32Array(style), 4));
  field.setAttribute('under', new THREE.InstancedBufferAttribute(new Float32Array(under), 1));
  field.instanceCount = source.length / 4;
  field.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.25, 0), 3.8);
  return field;
}

const glow = varyingProperty('vec4', 'particleLight');
// Inside a block only: the light of what a particle lies on, and how far off it is.
const lies = varyingProperty('vec3', 'particleGround');
const distance = varyingProperty('float', 'particleDistance');
const vector = (key: string) => userData(key, 'vec3') as unknown as THREE.Node<'vec3'>;
const WHITE = vec3(1.35, 1.52, 1.7);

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

/** The particles' material: as the street draws them, or as they are drawn inside a block (see ./inside). */
function particleMaterial(inside: boolean): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  // The denser parts of the cloud also obscure the background a little.
  blendsLight(material);
  material.vertexNode = Fn(() => {
    const head = userData('head', 'mat4') as unknown as THREE.Node<'mat4'>;
    const t = userData('clock', 'float') as unknown as THREE.Node<'float'>;
    const source = attribute('source', 'vec4');
    const style = attribute('style', 'vec4');
    const phase = style.w;
    const kind = source.w;
    const p = vec3(0).toVar();
    const alpha = float(1).toVar();
    const white = style.z.toVar();
    const under = inside ? attribute('under', 'float').toVar() : null;
    const flicker = sin(t.mul(3.4).add(phase)).mul(0.29).add(0.87);

    If(kind.equal(EYES), () => {
      // The eyes are two hot knots in the mist. Extinguish them as the
      // viewer turns behind the head so they don't shine through the back.
      const face = modelViewMatrix.mul(head);
      const front = face.mul(vec4(0, 0, -1, 0)).xyz.normalize();
      const toward = face.mul(vec4(0, 0, 0, 1)).xyz.negate().normalize();
      const local = source.xyz.add(vec3(0, 0.04, 0));
      p.assign(head.mul(vec4(local, 1)).xyz);
      alpha.assign(smoothstep(0.15, 0.72, dot(toward, front)).mul(3.2));
      white.assign(1);
    }).ElseIf(kind.lessThan(PLUME), () => {
      const palm = select(kind.equal(LEFT), vector('left'), vector('right'));
      p.assign(palm.add(source.xyz).add(sin(source.zxy.mul(23).add(phase).add(t.mul(3))).mul(0.019)));
    }).Else(() => {
      const heart = kind.equal(HEART);
      // Start each particle in the haze above the face, then let it drift
      // past the eyes and into the wake. Only the eyes turn with the head.
      const age = fract(source.x.add(t.mul(phase.mul(0.017).add(0.19))));
      const height = select(heart, float(0.17), age.mul(1.19).sub(0.19));
      const u = height.max(0);
      const v = oneMinus(u);
      const direction = vector('nearWake').mul(v.pow2().mul(3)).add(vector('midWake').mul(u.mul(v).mul(3)))
        .add(vector('farWake').mul(u.pow2()));
      const path = direction.mul(u).add(vec3(0, height.min(0).mul(-1.65), 0));

      // Let the shoulders carry the volume. Narrow both axes farther down,
      // and dim the gathering particles so the tip stays translucent.
      const shoulder = smoothstep(-0.15, 0.25, height);
      const taper = oneMinus(smoothstep(0.25, 1, u).mul(0.91));
      const width = shoulder.mul(0.13).add(0.155).mul(taper);
      const depth = shoulder.mul(0.06).add(0.16).mul(taper);

      // A broad travelling wave carries the cloud. Independent drift lets
      // particles cross each other without forming long parallel strands.
      const wave = u.mul(8.4).sub(t.mul(1.85)).add(source.y.mul(0.64));
      const billow = sin(wave).mul(u).mul(0.21);
      const sway = sin(u.mul(7.4).sub(t.mul(1.56))).mul(u).mul(0.15);
      const drift = sin(vec3(phase, phase.mul(3), phase.mul(5).add(source.y)).add(t.mul(1.4)).add(height.mul(12)))
        .mul(taper.mul(0.027).add(0.018));
      const cloud = vec3(source.y.mul(width).add(sway), 0, source.z.mul(depth).add(billow)).add(drift);

      // Tilt the cross section with the wake, easing into the bank below the eyes.
      const axis = mix(vec3(0, -1, 0), direction.normalize(), smoothstep(0, 0.25, u)).normalize();
      const turn = cross(vec3(0, -1, 0), axis);
      const bend = cross(turn, cloud);
      const wake = cloud.add(bend).add(cross(turn, bend).div(oneMinus(axis.y)));
      const spark = sin(vec3(phase, source.y, source.z.mul(6)).add(t)).mul(0.029);
      p.assign(head.mul(vec4(0, 0, 0, 1)).xyz.add(path).add(select(heart, spark, wake)));
      const density = smoothstep(-0.19, 0.095, height).mul(taper).mul(oneMinus(smoothstep(0.61, 1, u)));
      alpha.assign(select(heart, float(1), density));
      white.assign(select(heart, float(0.65), white));
      // The plume is as deep as this in its middle, and thins out to its sides. The hands are drawn before
      // all of it, so a particle that the eye sees on one lies on that too.
      const thick = density.div(taper).mul(exp(source.yz.dot(source.yz).mul(-1.07))).mul(0.9 * COVER);
      under?.assign(oneMinus(exp(under.mul(thick).add(hand('left', p)).add(hand('right', p)).negate())));
    });
    const view = modelViewMatrix.mul(vec4(p, 1));
    const tint = userData('tint', 'color') as unknown as THREE.Node<'vec3'>;
    // Fade the emission itself before blending. Fog on a premultiplied
    // point would otherwise light up even its fully transparent corners.
    const fade = oneMinus(smoothstep(42, 420, view.z.negate())).mul(nearness(view.z.negate() as THREE.Node<'float'>));
    const color = mix(tint.mul(1.21), WHITE, white);
    glow.assign(vec4(color, style.y.mul(alpha).mul(flicker).mul(fade)));
    if (under) {
      const clip = cameraProjectionMatrix.mul(view);
      const empty = shown(ground(clip.xy.div(clip.w).mul(vec2(0.5, -0.5)).add(0.5)));
      // The aura lies there too. It is drawn just before the particles or just after: either way its light and theirs add up.
      const behind = min(empty.add(aura(view.xyz, tint)), max(empty, 1));
      const eye = kind.equal(EYES);
      // Under an eye the plume hides four tenths of the ground. The mean of its colours stands for all of it:
      // where many particles lie over each other they come to this, since each hides only COVER of what it adds.
      const mist = mix(behind, mix(tint.mul(1.21), WHITE, 0.1).div(COVER).min(1), select(eye, 0.4, under).mul(fade));
      lies.assign(light(mix(mist, vec3(1), select(eye, under.mul(alpha.div(3.2)), 0)) as THREE.Node<'vec3'>));
      distance.assign(view.z.negate());
    }
    return cameraProjectionMatrix.mul(view.add(vec4(positionGeometry.xy.mul(style.x), 0, 0)));
  })();
  material.fragmentNode = Fn(() => {
    const d = positionGeometry.xy;
    const falloff = oneMinus(dot(d, d)).max(0);
    const power = glow.w.mul(falloff.pow2()).mul(falloff);
    const color = glow.xyz.mul(power), cover = power.mul(COVER).min(1);
    return inside ? over(lies, color, cover, distance) : vec4(color, cover);
  })();
  return material;
}
const materials = { street: particleMaterial(false), inside: particleMaterial(true) };

let field: THREE.InstancedBufferGeometry | undefined;
const local = new THREE.Matrix4();
const head = new THREE.Vector3();

export class Ghost {
  readonly points = new THREE.Mesh(field ??= particles(), materials.street);
  private readonly data = {
    clock: 0, tint: new THREE.Color(), head: new THREE.Matrix4(), left: new THREE.Vector3(), right: new THREE.Vector3(),
    spine: new THREE.Vector3(), brow: new THREE.Vector3(), nearWake: new THREE.Vector3(), midWake: new THREE.Vector3(), farWake: new THREE.Vector3(),
  };

  private readonly flow = [
    { offset: this.data.nearWake, rate: 18, drag: 0.022, lift: 0.017 },
    { offset: this.data.midWake, rate: 7, drag: 0.067, lift: 0.023 },
    { offset: this.data.farWake, rate: 3, drag: 0.13, lift: 0.029 },
  ].map(control => ({ ...control, v: new THREE.Vector3() }));

  constructor(tint: number) {
    this.points.name = 'spirit particles';
    this.points.scale.setScalar(GHOST_SCALE);
    this.data.tint.setHex(tint);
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
    const cos = Math.cos(root.rotation.y), sin = Math.sin(root.rotation.y);
    const drop = THREE.MathUtils.clamp(data.head.elements[13] - 0.08, 0.1, 1.65);
    for (let i = 0; i < this.flow.length; i++) {
      const { v, offset, rate, drag, lift } = this.flow[i];
      v.lerp(velocity, 1 - Math.exp(-delta * rate)).clampLength(0, 23);
      offset.set(-cos * v.x + sin * v.z, 0, -sin * v.x - cos * v.z).multiplyScalar(drag);
      offset.y = -drop * (i + 1) / 3 * (1 - Math.hypot(v.x, v.z) * lift);
      // A climb draws the wake out and a fall gathers it. It must never turn over the head.
      const pull = v.y * drag;
      offset.y *= 1 + 0.6 * pull / (1 + Math.abs(pull));
      if (i > 0) offset.z += i * 0.14;
    }
  }
}
