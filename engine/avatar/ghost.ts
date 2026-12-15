// A hovering cloud with a round crown and a broad, scalloped hem. The same
// head and wrist poses drive it as the humanoid, including tracked gestures.
import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, cameraProjectionMatrix, dot, float, mix, modelViewMatrix,
  oneMinus, positionGeometry, select, sin, smoothstep, userData, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import { blendsLight, ground, light, over, shown } from './inside';
import { SIDES, type Rig } from './skeleton';

// About 46 cm from crown to hem. Shrink the visuals around the head,
// leaving the shared humanoid rig and the player's view at their real size.
export const GHOST_SCALE = 0.45;

const BODY = 0, LEFT = 1, RIGHT = 2, EYE = 3;
const EYE_PARTICLES = 80;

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
    const radius = r < 0.18 ? 0.045 + random() * 0.044 : 0.006 + random() * 0.01;
    const power = r < 0.18 ? 0.086 : r < 0.986 ? 0.228 : 0.89;
    style.push(size * radius * GHOST_SCALE, light * power, r > 0.986 ? 0.78 : random() * 0.175, angle());
  }

  // Cut arches all the way through the cloud in both directions. The
  // hem has four lobes from the front and three in profile.
  function scallop(n: number, count: number) {
    const u = (n + 1) * count / 2;
    const end = (u - Math.floor(u)) * 2 - 1;
    return Math.sqrt(Math.max(0, 1 - (end / 0.82) ** 2));
  }
  const rounded = (n: number) => Math.sign(n) * Math.abs(n) ** 0.78;
  for (let i = 0; i < 7500; i++) {
    const a = angle(), r = random() ** 0.335;
    const x = rounded(Math.sin(a)) * r;
    const z = rounded(Math.cos(a)) * r;
    const top = -0.035 + 0.456 * Math.sqrt(1 - r ** 2);
    const lobe = Math.min(scallop(x, 4), scallop(z, 3));
    const bottom = -0.415 - 0.187 * lobe;
    const h = random();
    const y = THREE.MathUtils.lerp(bottom, top, h + 0.029 * Math.sin(2 * Math.PI * h));
    const flare = THREE.MathUtils.smoothstep(-y, 0, 0.52);
    emit(BODY, x * (0.452 + 0.037 * flare), y, z * 0.363, 1.1, 1.11 + 0.24 * flare);
  }
  for (const side of SIDES) {
    for (let i = 0; i < 300; i++) {
      const y = random() * 2 - 1, a = angle();
      const r = Math.sqrt((1 - y * y) * random()) * 0.086;
      emit(side < 0 ? LEFT : RIGHT, Math.cos(a) * r, y * 0.101, Math.sin(a) * r, 0.93, 1.52);
    }
  }
  // Draw the eyes last, as two small clusters of white light in the mist.
  for (const side of SIDES) {
    for (let i = 0; i < EYE_PARTICLES; i++) {
      const a = angle(), r = Math.sqrt(random());
      emit(EYE, side * 0.132 + r * Math.cos(a) * 0.029, r * Math.sin(a) * 0.078, -0.35, 1.05);
    }
  }

  // Inside a block a particle must know how much of the ground it lies on is hidden by those drawn before
  // it (see ./inside). So lay them down once in their order on a coarse grid, seen from the front and
  // from the side, and note what each of them finds. An eye is small and even: each of its particles
  // finds more of the white before it.
  const under: number[] = [];
  const cell = 0.05, side = 40;
  const laid: Record<string, Float32Array> = {};
  for (let i = 0; i < source.length / 4; i++) {
    const [x, y, z, kind] = source.slice(i * 4, i * 4 + 4);
    if (kind === EYE) {
      under.push(((i % EYE_PARTICLES) / EYE_PARTICLES) * 0.65);
      continue;
    }
    const adds = (Math.PI / 4) * (style[i * 4] / GHOST_SCALE / cell) ** 2 * style[i * 4 + 1];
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

  const field = new THREE.InstancedBufferGeometry();
  field.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  field.setIndex([0, 1, 2, 0, 2, 3]);
  field.setAttribute('source', new THREE.InstancedBufferAttribute(new Float32Array(source), 4));
  field.setAttribute('style', new THREE.InstancedBufferAttribute(new Float32Array(style), 4));
  field.setAttribute('under', new THREE.InstancedBufferAttribute(new Float32Array(under), 1));
  field.instanceCount = source.length / 4;
  field.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.25, 0), 1.7);
  return field;
}

const glow = varyingProperty('vec4', 'particleLight');
// Inside a block only: the light of what a particle lies on, and how far off it is.
const lies = varyingProperty('vec3', 'particleGround');
const distance = varyingProperty('float', 'particleDistance');
const vector = (key: string) => userData(key, 'vec3') as unknown as THREE.Node<'vec3'>;
const WHITE = vec3(1.35, 1.52, 1.7);

/** The particles' material: as the street draws them, or as they are drawn inside a block (see ./inside). */
function particleMaterial(inside: boolean): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  blendsLight(material);
  material.vertexNode = Fn(() => {
    const head = userData('head', 'mat4') as unknown as THREE.Node<'mat4'>;
    const t = userData('clock', 'float') as unknown as THREE.Node<'float'>;
    const source = attribute('source', 'vec4');
    const style = attribute('style', 'vec4');
    const phase = style.w;
    const p = vec3(0).toVar();
    const alpha = float(1).toVar();
    const white = style.z.toVar();

    If(source.w.equal(EYE), () => {
      // Fade the far eye as it turns away so it can't shine through the back.
      const face = modelViewMatrix.mul(head);
      const front = face.mul(vec4(source.x.sign().mul(0.28), 0, -0.96, 0)).xyz.normalize();
      const toward = face.mul(vec4(source.xyz, 1)).xyz.negate().normalize();
      p.assign(head.mul(vec4(source.xyz, 1)).xyz);
      alpha.assign(smoothstep(0.12, 0.7, dot(toward, front)).mul(3.2));
      white.assign(1);
    }).ElseIf(source.w.equal(BODY), () => {
      // The dome stays put while a small wave travels across the lower edge.
      const hem = smoothstep(0.14, 0.54, source.y.negate());
      const wave = sin(source.x.mul(8).add(t.mul(2.4))).mul(hem).mul(0.032);
      const jitter = sin(source.zxy.mul(17).add(phase).add(t.mul(1.9))).mul(0.012);
      const local = source.xyz.add(vec3(0, wave, 0)).add(jitter);
      p.assign(head.mul(vec4(local, 1)).xyz.add(vector('lag').mul(hem)));
    }).Else(() => {
      const hand = select(source.w.equal(LEFT), vector('left'), vector('right'));
      p.assign(hand.add(source.xyz).add(sin(source.zxy.mul(23).add(phase).add(t.mul(3))).mul(0.019)));
    });

    const view = modelViewMatrix.mul(vec4(p, 1));
    const tint = userData('tint', 'color') as unknown as THREE.Node<'vec3'>;
    const fade = oneMinus(smoothstep(42, 420, view.z.negate())).mul(smoothstep(0.1, 0.55, view.z.negate()));
    const color = mix(tint.mul(1.21), WHITE, white);
    const flicker = sin(t.mul(3.4).add(phase)).mul(0.29).add(0.87);
    glow.assign(vec4(color, style.y.mul(alpha).mul(flicker).mul(fade)));
    if (inside) {
      const clip = cameraProjectionMatrix.mul(view);
      const behind = shown(ground(clip.xy.div(clip.w).mul(vec2(0.5, -0.5)).add(0.5)));
      const under = attribute('under', 'float');
      const eye = source.w.equal(EYE);
      // Under an eye the body hides six tenths of the ground. The mean of its colours stands for all of it.
      const mist = mix(behind, mix(tint.mul(1.21), WHITE, 0.1).min(1), select(eye, 0.6, under).mul(fade));
      lies.assign(light(mix(mist, vec3(1), select(eye, under.mul(alpha.div(3.2)), 0)) as THREE.Node<'vec3'>));
      distance.assign(view.z.negate());
    }
    return cameraProjectionMatrix.mul(view.add(vec4(positionGeometry.xy.mul(style.x), 0, 0)));
  })();
  material.fragmentNode = Fn(() => {
    const d = positionGeometry.xy;
    const falloff = oneMinus(dot(d, d)).max(0);
    const power = glow.w.mul(falloff.pow2()).mul(falloff);
    const color = glow.xyz.mul(power), cover = power.mul(0.97).min(1);
    return inside ? over(lies, color, cover, distance) : vec4(color, cover);
  })();
  return material;
}
const materials = { street: particleMaterial(false), inside: particleMaterial(true) };

let field: THREE.InstancedBufferGeometry | undefined;
const local = new THREE.Matrix4();
const origin = new THREE.Vector3();
const look = new THREE.Euler();
const lean = new THREE.Euler();

export class Ghost {
  readonly points = new THREE.Mesh(field ??= particles(), materials.street);
  private readonly data = {
    clock: 0, tint: new THREE.Color(), head: new THREE.Matrix4(), left: new THREE.Vector3(), right: new THREE.Vector3(),
    lag: new THREE.Vector3(),
  };
  private readonly flow = new THREE.Vector3();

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
    this.flow.setScalar(0);
  }

  update(rig: Rig, time: number, delta: number, velocity: THREE.Vector3) {
    const { root, bones } = rig;
    const data = this.data;
    data.clock = time;
    root.updateWorldMatrix(true, true);
    local.copy(root.matrixWorld).invert();
    data.head.multiplyMatrices(local, bones.head.matrixWorld);
    data.left.setFromMatrixPosition(bones.leftHand.matrixWorld).applyMatrix4(local);
    data.right.setFromMatrixPosition(bones.rightHand.matrixWorld).applyMatrix4(local);

    // Keep the short body together through reversals. The hem drifts a
    // little farther than the crown, but never stretches into a tail.
    this.flow.lerp(velocity, 1 - Math.exp(-delta * 7)).clampLength(0, 23);
    const cos = Math.cos(root.rotation.y), sin = Math.sin(root.rotation.y);
    const { x, z } = this.flow;
    data.lag.set(-cos * x + sin * z, 0, -sin * x - cos * z).multiplyScalar(0.005);
    look.setFromRotationMatrix(data.head, 'YXZ');
    lean.set(look.x * 0.55 - data.lag.z * 1.8, look.y, data.lag.x * 1.8, 'YXZ');
    origin.setFromMatrixPosition(data.head);
    this.points.position.copy(origin).multiplyScalar(1 - GHOST_SCALE);
    origin.y += 0.023 * Math.sin(time * 2.1);
    data.head.makeRotationFromEuler(lean).setPosition(origin);

    // Bring the wrists in proportion to the short body. Keep their vertical
    // range for waves, but damp the long swings of the floating arms.
    for (const side of SIDES) {
      const hand = side < 0 ? data.left : data.right;
      hand.sub(origin);
      hand.set(side * 0.37 + hand.x * 0.43, 0.09 + hand.y * 0.68, hand.z * 0.53);
      hand.add(origin);
    }
  }
}
