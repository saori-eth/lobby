// Only three core here, so the same models can run on either side of the sandbox.
//
// The master of this file is dev/blocks/lib/studio.js. Each scene's folder holds a copy of it, because a
// program's files are plain files of its own folder, named by its block.json. Change the master and
// copy it over the copies: dev/blocks/tests/dev-blocks.test.mjs holds them equal.
import * as T from 'three';

export const tau = Math.PI * 2;
export const vector = (p) => new T.Vector3(...p);
export const lit = (hex, power = 1) => new T.Color(hex).multiplyScalar(power);

export function paint(width, height, draw) {
  const canvas = new OffscreenCanvas(width, height);
  draw(canvas.getContext('2d'), width, height);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

export function radial(stops) {
  return paint(128, 128, (g) => {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [t, a] of stops) grad.addColorStop(t, 'rgba(255,255,255,' + a + ')');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  });
}

// Static parts go in one indexed buffer per finish. A separate batch can move as a unit.
function batch(material) {
  const xyz = [], normals = [], colors = [], uv = [], index = [];
  const v = new T.Vector3(), n = new T.Vector3(), c = new T.Color();
  const normalMatrix = new T.Matrix3();
  return {
    add(geometry, transform, tint) {
      const first = xyz.length / 3;
      const a = geometry.attributes;
      c.set(tint);
      normalMatrix.getNormalMatrix(transform);
      for (let i = 0; i < a.position.count; i++) {
        v.fromBufferAttribute(a.position, i).applyMatrix4(transform);
        n.fromBufferAttribute(a.normal, i).applyNormalMatrix(normalMatrix);
        xyz.push(v.x, v.y, v.z);
        normals.push(n.x, n.y, n.z);
        colors.push(c.r, c.g, c.b);
        uv.push(a.uv.getX(i), a.uv.getY(i));
      }
      if (geometry.index) for (const i of geometry.index.array) index.push(first + i);
      else for (let i = 0; i < a.position.count; i++) index.push(first + i);
    },
    mesh() {
      const g = new T.BufferGeometry();
      for (const [name, data] of Object.entries({ position: xyz, normal: normals, color: colors, uv })) {
        g.setAttribute(name, new T.Float32BufferAttribute(data, name === 'uv' ? 2 : 3));
      }
      g.setIndex(index);
      material.vertexColors = true;
      return new T.Mesh(g, material);
    },
  };
}

export function studio(scene, seed) {
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const range = (a, b) => a + (b - a) * rand();
  const pick = (items) => items[Math.floor(rand() * items.length)];
  const surface = (options = {}) => new T.MeshStandardMaterial(options);
  const basic = (options = {}) => new T.MeshBasicMaterial(options);
  const matte = surface(), metal = surface({ roughness: 0.28, metalness: 0.52 }), glow = basic();
  const batches = new Map(), shapes = new Map();
  const matrix = new T.Matrix4(), rotation = new T.Quaternion(), yAxis = new T.Vector3(0, 1, 0);
  let basis = new T.Matrix4();
  const orient = (angle) => angle.isQuaternion ? angle : rotation.setFromEuler(
    Array.isArray(angle) ? new T.Euler(...angle, 'YXZ') : new T.Euler(0, angle, 0));
  function group(pos, angle, draw) {
    const previous = basis;
    basis = new T.Matrix4().makeRotationFromQuaternion(orient(angle)).setPosition(...pos).premultiply(previous);
    draw();
    basis = previous;
  }
  function part(geometry, p, scale, color, material = matte, angle = 0) {
    if (!batches.has(material)) batches.set(material, batch(material));
    matrix.compose(vector(p), orient(angle), vector(scale)).premultiply(basis);
    batches.get(material).add(geometry, matrix, color);
  }
  function shape(key, make) {
    if (!shapes.has(key)) shapes.set(key, make());
    return shapes.get(key);
  }
  const cube = new T.BoxGeometry(), plane = new T.PlaneGeometry();
  const box = (p, size, c, m, a) => part(cube, p, size, c, m, a);
  const panel = (p, w, h, c, m, a) => part(plane, p, [w, h, 1], c, m, a);
  const ball = (p, size, c, m, a, sides = 16) => part(
    shape('ball' + sides, () => new T.SphereGeometry(1, sides, Math.ceil(sides * 0.65))), p, size, c, m, a);
  function rod(a, b, r, color, material, top = r, sides = 10) {
    const d = vector(b).sub(vector(a)), length = d.length();
    const ratio = top / r;
    const cylinder = shape('rod' + sides + '/' + ratio, () => new T.CylinderGeometry(ratio, 1, 1, sides));
    part(cylinder, vector(a).addScaledVector(d, 0.5).toArray(), [r, length, r], color, material,
      rotation.setFromUnitVectors(yAxis, d.normalize()));
  }
  function tube(points, r, color, material, sides = 6) {
    const curve = new T.CatmullRomCurve3(points.map(vector));
    part(new T.TubeGeometry(curve, points.length * 3, r, sides), [0, 0, 0], [1, 1, 1], color, material);
  }
  function ring(p, r, thickness, color, material, angle = 0, sides = 64) {
    part(shape('ring' + [r, thickness, sides], () => new T.TorusGeometry(r, thickness, 6, sides)),
      p, [1, 1, 1], color, material, angle);
  }
  function flush(parent = scene) {
    for (const data of batches.values()) parent.add(data.mesh());
    batches.clear();
  }
  function point(pos, color, power, reach) {
    const light = new T.PointLight(color, power, reach);
    light.position.copy(vector(pos).applyMatrix4(basis));
    scene.add(light);
    return light;
  }
  const halo = radial([[0, 1], [0.12, 0.55], [0.45, 0.11], [1, 0]]);
  function haze(pos, size, color, opacity) {
    const sprite = new T.Sprite(new T.SpriteMaterial({ map: halo, color, transparent: true,
      blending: T.AdditiveBlending, opacity, depthWrite: false, fog: false }));
    sprite.position.copy(vector(pos).applyMatrix4(basis));
    sprite.scale.set(size, size, 1);
    scene.add(sprite);
    return sprite;
  }
  const shade = basic({ map: radial([[0, 1], [0.52, 0.8], [1, 0]]), transparent: true, opacity: 0.72, depthWrite: false });
  const shadow = (x, z, w, d, y = 0.012) => panel([x, y, z], w, d, 0x080608, shade, [-Math.PI / 2, 0, 0]);
  function sky(stops, radius = 110) {
    const map = paint(16, 1024, (g, w, h) => {
      const gradient = g.createLinearGradient(0, 0, 0, h);
      for (const [t, color] of stops) gradient.addColorStop(t, color);
      g.fillStyle = gradient;
      g.fillRect(0, 0, w, h);
    });
    map.wrapT = T.ClampToEdgeWrapping;
    ball([0, 0, 0], [radius, radius, radius], 0xffffff, basic({ map, side: T.BackSide, fog: false }), 0, 64);
  }
  return { scene, rand, range, pick, surface, basic, matte, metal, glow, part, group, box, panel, ball,
    rod, tube, ring, flush, point, haze, shadow, sky };
}
