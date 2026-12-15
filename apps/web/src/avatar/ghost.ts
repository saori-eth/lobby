// An unconnected cloud of light. Only the head and hand emitters follow the
// rig. The other particles drift down a wake with its own momentum.
import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, cameraProjectionMatrix, cos, cross, dot, float, fract, mix, modelViewMatrix,
  oneMinus, positionGeometry, select, sin, smoothstep, userData, varyingProperty, vec3, vec4,
} from 'three/tsl';
import { SIDES, type Rig } from './skeleton';

const HEAD = 0, EYES = 1, LEFT = 2, RIGHT = 3, PLUME = 4, HEART = 5;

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
    style.push(size * radius, light * power, r > 0.986 ? 0.78 : random() * 0.175, angle());
  }

  for (let i = 0; i < 2300; i++) {
    const y = random() * 2 - 1;
    const r = (0.193 + 0.054 * (1 - random() ** 3)) * Math.sqrt(1 - y * y);
    const a = angle();
    emit(HEAD, r * Math.sin(a), y * 0.252, r * Math.cos(a), 1, 1.04 + y * 0.34);
  }
  for (const side of SIDES) {
    for (let i = 0; i < 56; i++) {
      const a = angle(), r = Math.sqrt(random());
      emit(EYES, side * 0.081 + r * Math.cos(a) * 0.016, r * Math.sin(a) * 0.043, -0.234, 0.59);
    }
    for (let i = 0; i < 360; i++) {
      const y = random() * 2 - 1, a = angle();
      const r = Math.sqrt((1 - y * y) * random()) * 0.088;
      emit(side < 0 ? LEFT : RIGHT, Math.cos(a) * r, y * 0.129, Math.sin(a) * r, 0.93, 1.52);
    }
  }
  // A plume seed stores age, spiral arm and distance from its centre.
  for (let i = 0; i < 4600; i++) {
    const arm = Math.floor(random() * 6) * Math.PI * 2 / 6;
    emit(PLUME, random(), arm + (random() - 0.5) * 0.26, 0.64 + (random() - 0.5) * (i % 3 === 0 ? 1.35 : 0.28), 1.22, 1.17);
  }
  for (let i = 0; i < 130; i++) emit(HEART, random(), angle(), random(), 1.2);

  const field = new THREE.InstancedBufferGeometry();
  field.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  field.setIndex([0, 1, 2, 0, 2, 3]);
  field.setAttribute('source', new THREE.InstancedBufferAttribute(new Float32Array(source), 4));
  field.setAttribute('style', new THREE.InstancedBufferAttribute(new Float32Array(style), 4));
  field.instanceCount = source.length / 4;
  field.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.25, 0), 3.8);
  return field;
}

const material = new THREE.NodeMaterial();
material.transparent = true;
material.depthWrite = false;
material.fog = false;
// The denser parts of the cloud also obscure the background a little.
material.blending = THREE.CustomBlending;
material.blendSrc = THREE.OneFactor;
material.blendDst = THREE.OneMinusSrcAlphaFactor;
const glow = varyingProperty('vec4', 'particleLight');
const vector = (key: string) => userData(key, 'vec3') as unknown as THREE.Node<'vec3'>;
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
  const flicker = sin(t.mul(3.4).add(phase)).mul(0.29).add(0.87);

  If(kind.lessThan(LEFT), () => {
    // The eyes are two hot knots in the mist. Extinguish them as the
    // viewer turns behind the head so they don't shine through the back.
    const face = modelViewMatrix.mul(head);
    const front = face.mul(vec4(0, 0, -1, 0)).xyz;
    const toward = face.mul(vec4(0, 0, 0, 1)).xyz.negate().normalize();
    const drift = sin(source.yzx.mul(18).add(t.mul(2)).add(phase.mul(0.17))).mul(0.012)
      .add(sin(source.xyz.mul(6).add(phase).add(t)).mul(0.007));
    const local = source.xyz.add(vec3(0, 0.04, 0)).add(select(kind.equal(EYES), drift.mul(0.11), drift));
    p.assign(head.mul(vec4(local, 1)).xyz);
    If(kind.equal(EYES), () => {
      alpha.assign(smoothstep(0.15, 0.72, dot(toward, front)).mul(3.2));
      white.assign(1);
    });
  }).ElseIf(kind.lessThan(PLUME), () => {
    const hand = select(kind.equal(LEFT), vector('left'), vector('right'));
    p.assign(hand.add(source.xyz).add(sin(source.zxy.mul(23).add(phase).add(t.mul(3))).mul(0.019)));
  }).Else(() => {
    // Each mote travels along the curve, fades to nothing, then respawns
    // under the face. Offset the spiral arms to split the wake into eddies.
    const heart = kind.equal(HEART);
    const age = fract(source.x.add(t.mul(phase.mul(0.016).add(0.48))));
    const u = select(heart, float(0.166), age);
    const v = oneMinus(u);
    const direction = vector('nearWake').mul(v.pow2().mul(3)).add(vector('midWake').mul(u.mul(v).mul(3)))
      .add(vector('farWake').mul(u.pow2()));
    const path = direction.mul(u);
    const a = source.y.add(u.mul(6.9)).sub(t.mul(1.6)).add(sin(u.mul(13).sub(t.mul(3)).add(source.y)).mul(0.65));
    const swirl = vec3(cos(a), sin(a.mul(2)).mul(0.49), sin(a));
    const wave = u.mul(10).sub(t.mul(2.7));
    const curl = vec3(sin(wave), cos(wave.mul(1.5)).mul(0.46), cos(wave)).mul(u.mul(0.21));
    const width = source.z.mul(0.21).add(u.mul(0.025)).add(sin(wave.add(source.y)).mul(0.053));
    const scatter = sin(vec3(phase, source.y, phase.mul(3)).add(t.mul(2.3))).mul(u.pow2().mul(0.082).add(0.014));
    // Rotate the stream's cross section from down toward the wake.
    // Otherwise a sideways dash would flatten all the curls together.
    const axis = direction.normalize();
    const turn = cross(vec3(0, -1, 0), axis);
    const eddy = curl.add(swirl.mul(width)).add(scatter);
    const bend = cross(turn, eddy);
    const wake = eddy.add(bend).add(cross(turn, bend).div(oneMinus(axis.y)));
    p.assign(head.mul(vec4(0, 0, 0, 1)).xyz.add(path).add(select(heart, swirl.mul(source.z.mul(0.05)), wake)));
    alpha.assign(select(heart, float(1), smoothstep(0.04, 0.17, u).mul(oneMinus(smoothstep(0.35, 1, u)))));
    white.assign(select(heart, float(0.65), white));
  });
  const view = modelViewMatrix.mul(vec4(p, 1));
  const tint = userData('tint', 'color') as unknown as THREE.Node<'vec3'>;
  // Fade the emission itself before blending. Fog on a premultiplied
  // point would otherwise light up even its fully transparent corners.
  const fade = oneMinus(smoothstep(42, 420, view.z.negate())).mul(smoothstep(0.1, 0.55, view.z.negate()));
  const color = mix(tint.mul(1.21), vec3(1.35, 1.52, 1.7), white);
  glow.assign(vec4(color, style.y.mul(alpha).mul(flicker).mul(fade)));
  return cameraProjectionMatrix.mul(view.add(vec4(positionGeometry.xy.mul(style.x), 0, 0)));
})();
material.fragmentNode = Fn(() => {
  const d = positionGeometry.xy;
  const falloff = oneMinus(dot(d, d)).max(0);
  const light = glow.w.mul(falloff.pow2()).mul(falloff);
  return vec4(glow.xyz.mul(light), light.mul(0.83).min(1));
})();

let field: THREE.InstancedBufferGeometry | undefined;
const local = new THREE.Matrix4();

export class Ghost {
  readonly points = new THREE.Mesh(field ??= particles(), material);
  private readonly data = {
    clock: 0, tint: new THREE.Color(), head: new THREE.Matrix4(), left: new THREE.Vector3(), right: new THREE.Vector3(),
    nearWake: new THREE.Vector3(), midWake: new THREE.Vector3(), farWake: new THREE.Vector3(),
  };

  private readonly flow = [
    { offset: this.data.nearWake, rate: 18, drag: 0.022, lift: 0.017 },
    { offset: this.data.midWake, rate: 7, drag: 0.067, lift: 0.023 },
    { offset: this.data.farWake, rate: 3, drag: 0.13, lift: 0.029 },
  ].map(control => ({ ...control, v: new THREE.Vector3() }));

  constructor(tint: number) {
    this.points.name = 'spirit particles';
    this.data.tint.setHex(tint);
    this.points.userData = this.data;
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
      offset.y = -drop * (i + 1) / 3 * (1 - v.length() * lift);
      if (i > 0) offset.z += i * 0.14;
    }
  }
}
