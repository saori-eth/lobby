// An unconnected cloud of light. Only the head and hand emitters follow the
// rig. The other particles drift down a wake with its own momentum.
import * as THREE from 'three/webgpu';
import {
  Fn, If, attribute, cameraProjectionMatrix, cross, dot, float, fract, mix, modelViewMatrix,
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

  // An open hood. The crown leans back and the sides continue down into
  // the shoulders, with no closed underside to pick out a separate ball.
  for (let i = 0; i < 1650; i++) {
    const y = 0.21 - random() * 0.44;
    const cap = Math.max(0, y / 0.21);
    const skirt = Math.max(0, -y / 0.23);
    const r = (0.66 + 0.34 * (1 - random() ** 2)) * Math.sqrt(1 - cap ** 1.7);
    const a = angle();
    const width = 0.166 - 0.018 * Math.sin(skirt * Math.PI) + 0.014 * skirt ** 2;
    const back = 0.058 * cap ** 2 + 0.035 * skirt;
    emit(HEAD, width * r * Math.sin(a), y, back + 0.16 * r * Math.cos(a), 0.91, 1.02 * (1 - skirt ** 2));
  }
  for (const side of SIDES) {
    for (let i = 0; i < 56; i++) {
      const a = angle(), r = Math.sqrt(random());
      emit(EYES, side * 0.059 + r * Math.cos(a) * 0.013, r * Math.sin(a) * 0.035, -0.151, 0.51);
    }
    for (let i = 0; i < 360; i++) {
      const y = random() * 2 - 1, a = angle();
      const r = Math.sqrt((1 - y * y) * random()) * 0.088;
      emit(side < 0 ? LEFT : RIGHT, Math.cos(a) * r, y * 0.129, Math.sin(a) * r, 0.93, 1.52);
    }
  }
  // Store age, position across the cape and depth within its folds. Motes
  // keep their place across the width as they drift from shoulder to hem.
  for (let i = 0; i < 5250; i++) {
    // Gather a little more light along the ridges of the fabric.
    const x = random() * 2 - 1;
    const across = x - 0.053 * Math.sin(x * Math.PI * 4);
    const depth = (random() * 2 - 1) * Math.sqrt(1 - across * across);
    emit(PLUME, random(), across, depth, 1.18, 0.98);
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
    // Let the lower edge follow the pull of the cape when banking.
    const join = smoothstep(0, 0.23, source.y.negate());
    const collar = head.mul(vec4(0, 0, 0, 1)).xyz.add(local)
      .add(vector('nearWake').mul(vec3(0.37, 0, 0.37)));
    p.assign(mix(head.mul(vec4(local, 1)).xyz, collar, join));
    If(kind.equal(EYES), () => {
      alpha.assign(smoothstep(0.15, 0.72, dot(toward, front)).mul(3.2));
      white.assign(1);
    });
  }).ElseIf(kind.lessThan(PLUME), () => {
    const hand = select(kind.equal(LEFT), vector('left'), vector('right'));
    p.assign(hand.add(source.xyz).add(sin(source.zxy.mul(23).add(phase).add(t.mul(3))).mul(0.019)));
  }).Else(() => {
    const heart = kind.equal(HEART);
    const age = fract(source.x.add(t.mul(phase.mul(0.011).add(0.29))));
    const u = select(heart, float(0.17), age);
    const v = oneMinus(u);
    const direction = vector('nearWake').mul(v.pow2().mul(3)).add(vector('midWake').mul(u.mul(v).mul(3)))
      .add(vector('farWake').mul(u.pow2()));
    const path = direction.mul(u);

    // A travelling wave lifts a whole row together. Give the two edges
    // different delays and let the free end move more than the shoulders.
    const x = source.y;
    const edge = x.pow2();
    const loose = u.mul(0.55).add(u.pow2().mul(0.45));
    const wave = u.mul(8.4).sub(t.mul(1.85)).add(x.mul(0.72)).add(edge.mul(0.48));
    const billow = sin(wave).mul(loose).mul(0.25);
    const sway = sin(u.mul(7.4).sub(t.mul(1.56))).mul(loose).mul(0.17);
    const folds = sin(x.mul(12.57).add(wave.mul(0.42))).mul(u.mul(0.052).add(0.024));
    const width = smoothstep(0.06, 0.33, u).mul(0.075).add(0.137).add(loose.mul(0.107));
    const depth = source.z.mul(oneMinus(u.mul(0.6))).mul(0.15);
    const fringe = sin(phase.add(t.mul(1.6))).mul(u.pow2().mul(0.053).add(0.009));
    const hem = sin(x.mul(8).add(wave)).mul(0.12).add(edge.mul(0.14)).mul(loose);
    const cape = vec3(x.mul(width).add(sway).add(fringe),
      hem.add(fringe),
      depth.add(edge.mul(0.11).mul(smoothstep(0, 0.17, u))).add(billow).add(folds).add(fringe));

    // Turn the cross section with the wake so a dash can lift the cape
    // all the way to horizontal without losing its depth.
    const axis = direction.normalize();
    const turn = cross(vec3(0, -1, 0), axis);
    const bend = cross(turn, cape);
    const wake = cape.add(bend).add(cross(turn, bend).div(oneMinus(axis.y)));
    const spark = sin(vec3(phase, source.y, source.z.mul(6)).add(t)).mul(0.029);
    p.assign(head.mul(vec4(0, 0, 0, 1)).xyz.add(path).add(select(heart, spark, wake)));
    alpha.assign(select(heart, float(1), smoothstep(0, 0.11, u).mul(oneMinus(smoothstep(0.39, 1, u)))));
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
