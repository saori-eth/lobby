// A hovering cloud with a round crown and a broad, scalloped hem. The same
// head and wrist poses drive it as the humanoid, including tracked gestures.
import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, attribute, cameraProjectionMatrix, dot, float, fract, fwidth, mix, modelViewMatrix,
  oneMinus, positionGeometry, select, sin, smoothstep, userData, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import { SIDES, type Rig } from './skeleton';

const BODY = 0, LEFT = 1, RIGHT = 2, EYE = 3;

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
    style.push(size * radius, light * power, r > 0.986 ? 0.78 : random() * 0.175, angle());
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
  // The last two instances are the face. They turn with the head.
  for (const side of SIDES) emit(EYE, side * 0.153, -0.023, -0.355);

  const field = new THREE.InstancedBufferGeometry();
  field.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  field.setIndex([0, 1, 2, 0, 2, 3]);
  field.setAttribute('source', new THREE.InstancedBufferAttribute(new Float32Array(source), 4));
  field.setAttribute('style', new THREE.InstancedBufferAttribute(new Float32Array(style), 4));
  field.instanceCount = source.length / 4;
  field.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.25, 0), 1.7);
  return field;
}

const material = new THREE.NodeMaterial();
material.transparent = true;
material.depthWrite = false;
material.fog = false;
material.blending = THREE.CustomBlending;
material.blendSrc = THREE.OneFactor;
material.blendDst = THREE.OneMinusSrcAlphaFactor;
const glow = varyingProperty('vec4', 'particleLight');
const vector = (key: string) => userData(key, 'vec3') as unknown as THREE.Node<'vec3'>;
const source = attribute('source', 'vec4');
// The instance tag is interpolated in the fragment stage. Avoid exact equality there.
const eye = source.w.greaterThan(EYE - 0.5);
material.vertexNode = Fn(() => {
  const head = userData('head', 'mat4') as unknown as THREE.Node<'mat4'>;
  const t = userData('clock', 'float') as unknown as THREE.Node<'float'>;
  const style = attribute('style', 'vec4');
  const phase = style.w;
  const p = vec3(0).toVar();
  const alpha = float(1).toVar();
  const corner = positionGeometry.xy;

  If(eye, () => {
    // Tilt each eye around the dome. Fade the far eye before it could
    // shine through the back of the cloud.
    const face = modelViewMatrix.mul(head);
    const side = source.x.sign();
    const front = face.mul(vec4(side.mul(0.31), 0, -0.95, 0)).xyz;
    const toward = face.mul(vec4(source.xyz, 1)).xyz.negate().normalize();
    alpha.assign(smoothstep(0.03, 0.38, dot(toward, front)));
    const blink = smoothstep(0, 0.025, abs(fract(t.mul(0.235)).sub(0.5)));
    const local = vec3(corner.x.mul(-0.132), corner.y.mul(0.168).mul(blink.mul(0.94).add(0.06)),
      corner.x.mul(side).mul(-0.043));
    p.assign(head.mul(vec4(source.xyz.add(local), 1)).xyz);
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
  const color = mix(tint.mul(1.21), vec3(1.35, 1.52, 1.7), style.z);
  const flicker = sin(t.mul(3.4).add(phase)).mul(0.29).add(0.87);
  glow.assign(vec4(color, select(eye, alpha, style.y.mul(flicker)).mul(fade)));
  const radius = select(eye, float(0), style.x);
  return cameraProjectionMatrix.mul(view.add(vec4(corner.mul(radius), 0, 0)));
})();
material.fragmentNode = Fn(() => {
  const d = positionGeometry.xy;
  const falloff = oneMinus(dot(d, d)).max(0);
  const light = glow.w.mul(falloff.pow2()).mul(falloff);
  const result = vec4(glow.xyz.mul(light), light.mul(0.97).min(1)).toVar();

  // A white oval, deep blue iris and one catchlight, all on the same quad.
  const edge = d.length();
  const aa = fwidth(edge).max(0.018);
  If(eye, () => {
    const opacity = oneMinus(smoothstep(float(0.91).sub(aa), 0.91, edge)).mul(glow.w);
    const gaze = d.sub(vec2(0.17, -0.04));
    const iris = gaze.length();
    const blue = mix(vec3(0.1, 0.48, 1), vec3(0.055, 0.045, 0.35), smoothstep(-0.51, 0.23, gaze.y));
    const glint = oneMinus(smoothstep(0.105, 0.16, gaze.sub(vec2(-0.14, 0.22)).length()));
    const pupil = mix(blue, vec3(1), glint);
    const face = mix(pupil, vec3(0.97, 0.99, 1), smoothstep(0.5, float(0.5).add(aa), iris));
    result.assign(vec4(face.mul(opacity), opacity));
  });
  return result;
})();

let field: THREE.InstancedBufferGeometry | undefined;
const local = new THREE.Matrix4();
const origin = new THREE.Vector3();
const look = new THREE.Euler();
const lean = new THREE.Euler();

export class Ghost {
  readonly points = new THREE.Mesh(field ??= particles(), material);
  private readonly data = {
    clock: 0, tint: new THREE.Color(), head: new THREE.Matrix4(), left: new THREE.Vector3(), right: new THREE.Vector3(),
    lag: new THREE.Vector3(),
  };
  private readonly flow = new THREE.Vector3();

  constructor(tint: number) {
    this.points.name = 'spirit particles';
    this.data.tint.setHex(tint);
    this.points.userData = this.data;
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
