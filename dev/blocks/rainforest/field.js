import * as T from 'three';

// All distances in the park are metres. Keep a solid volume behind each face:
// the same small cells answer movement, camera and paint impacts.
export const CELL = 0.04;
const navy = 0x173346, white = 0xffefcd, aqua = 0x03c6c0, blue = 0x056784;
const orange = 0xff5a26, red = 0xc32a33, lime = 0xd5fd34;
function prop({ scene, cube, finish, matrix, color }, x, z, w, h, d, sample) {
  const layer = w * d, length = h * layer;
  const x0 = x - w * CELL / 2, z0 = z - d * CELL / 2;
  const bounds = new T.Box3(new T.Vector3(x0, 0, z0), new T.Vector3(x0 + w * CELL, h * CELL, z0 + d * CELL));
  const cells = new Uint32Array(length);
  for (let y = 0; y < h; y++) for (let k = 0; k < d; k++) for (let i = 0; i < w; i++) {
    cells[y * layer + k * w + i] = sample(i, y, k);
  }
  const original = cells.slice();
  let mesh, left;
  // Greedily pack adjacent cells of one colour into boxes. A pristine wall
  // needs just a handful of instances. Only damaged props are repacked.
  function draw() {
    const work = cells.slice(), boxes = [];
    left = 0;
    for (let n = 0; n < length; n++) {
      const tint = work[n];
      if (!tint) continue;
      const i = n % w, k = Math.floor(n / w) % d, j = Math.floor(n / layer);
      let sx = 1, sz = 1, sy = 1;
      while (i + sx < w && work[n + sx] === tint) sx++;
      depth: while (k + sz < d) {
        for (let u = 0; u < sx; u++) if (work[n + sz * w + u] !== tint) break depth;
        sz++;
      }
      height: while (j + sy < h) {
        for (let v = 0; v < sz; v++) for (let u = 0; u < sx; u++) {
          if (work[n + sy * layer + v * w + u] !== tint) break height;
        }
        sy++;
      }
      for (let a = 0; a < sy; a++) for (let b = 0; b < sz; b++) {
        const start = n + a * layer + b * w;
        work.fill(0, start, start + sx);
      }
      left += sx * sy * sz;
      boxes.push(i + sx / 2, j + sy / 2, k + sz / 2, sx, sy, sz, tint);
    }
    const count = boxes.length / 7;
    if (!mesh || count > mesh.instanceMatrix.count) {
      if (mesh) { scene.remove(mesh); mesh.dispose(); }
      mesh = new T.InstancedMesh(cube, finish, Math.max(64, Math.ceil(count * 1.25)));
      mesh.position.set(x0, 0, z0);
      mesh.scale.setScalar(CELL);
      mesh.name = 'paintable cover';
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      scene.add(mesh);
    }
    mesh.count = count;
    mesh.visible = count > 0;
    for (let i = 0; i < count; i++) {
      const b = i * 7;
      matrix.makeScale(boxes[b + 3], boxes[b + 4], boxes[b + 5]);
      mesh.setMatrixAt(i, matrix.setPosition(boxes[b], boxes[b + 1], boxes[b + 2]));
      mesh.setColorAt(i, color.setHex(boxes[b + 6]));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
  draw();

  // A grid traversal tests every cell touched, even a thin corner of a
  // broken plank. Only enter this loop for rays that hit the outer box.
  function trace(point, dir, limit) {
    const x = (point.x - x0) / CELL, y = point.y / CELL, z = (point.z - z0) / CELL;
    let i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const sx = Math.sign(dir.x), sy = Math.sign(dir.y), sz = Math.sign(dir.z);
    const tx = CELL / Math.abs(dir.x), ty = CELL / Math.abs(dir.y), tz = CELL / Math.abs(dir.z);
    let dx = sx ? tx * (sx > 0 ? i + 1 - x : x - i) : Infinity;
    let dy = sy ? ty * (sy > 0 ? j + 1 - y : y - j) : Infinity;
    let dz = sz ? tz * (sz > 0 ? k + 1 - z : z - k) : Infinity;
    let t = 0;
    while (t < limit && i >= 0 && j >= 0 && k >= 0 && i < w && j < h && k < d) {
      if (cells[j * layer + k * w + i]) return t;
      t = Math.min(dx, dy, dz);
      if (dx === t) { i += sx; dx += tx; }
      if (dy === t) { j += sy; dy += ty; }
      if (dz === t) { k += sz; dz += tz; }
    }
    return limit;
  }

  function cut(at, radius, paint, chip) {
    if (!left || bounds.distanceToPoint(at) > radius + 0.25) return 0;
    const cx = (at.x - x0) / CELL - 0.5, cy = at.y / CELL - 0.5, cz = (at.z - z0) / CELL - 0.5;
    const r = radius / CELL, reach = r + 7;
    // Keep the small brush round. Noisy edges on many tiny overlapping
    // holes would also defeat the packing of runs into boxes.
    const rough = r > 10;
    let removed = 0, stained = false;
    function remove(n) {
      // Sample fragments across the entire cavity, including a falling roof.
      if (Math.random() < 0.012) {
        chip(x0 + (n % w + 0.5) * CELL, (Math.floor(n / layer) + 0.5) * CELL,
          z0 + (Math.floor(n / w) % d + 0.5) * CELL, cells[n]);
      }
      cells[n] = 0;
      removed++;
    }
    for (let j = Math.max(0, Math.floor(cy - reach)); j < h && j <= cy + reach; j++) {
      for (let k = Math.max(0, Math.floor(cz - reach)); k < d && k <= cz + reach; k++) {
        for (let i = Math.max(0, Math.floor(cx - reach)); i < w && i <= cx + reach; i++) {
          const n = j * layer + k * w + i;
          if (!cells[n]) continue;
          const dist = (i - cx) ** 2 + (j - cy) ** 2 + (k - cz) ** 2;
          const edge = rough ? r + 0.85 * Math.sin(i * 1.5 + j * 0.61) + 0.7 * Math.cos(k * 1.2 - j) : r;
          if (dist <= edge * edge) remove(n);
          else if (dist < (rough ? edge + 3 + 2 * Math.sin(i + j + k) : edge + 1.5) ** 2) {
            cells[n] = paint;
            stained = true;
          }
        }
      }
    }
    if (removed) {
      // Flood from the floor. Anything no longer joined face to face with
      // a support breaks loose, even if it was well outside the blast.
      const queue = new Int32Array(length), seen = new Uint8Array(length);
      let tail = 0;
      function visit(n) {
        if (cells[n] && !seen[n]) { seen[n] = 1; queue[tail++] = n; }
      }
      for (let n = 0; n < layer; n++) visit(n);
      for (let read = 0; read < tail; read++) {
        const n = queue[read], row = n % layer;
        if (n % w) visit(n - 1);
        if (n % w < w - 1) visit(n + 1);
        if (row >= w) visit(n - w);
        if (row < layer - w) visit(n + w);
        if (n >= layer) visit(n - layer);
        if (n + layer < length) visit(n + layer);
      }
      for (let n = 0; n < length; n++) if (cells[n] && !seen[n]) remove(n);
    }
    if (removed || stained) draw();
    return removed;
  }
  return {
    bounds, trace, cut,
    overlaps(x, y, z) {
      if (!left || x + 0.23 <= x0 || z + 0.23 <= z0 || x - 0.23 >= bounds.max.x ||
          z - 0.23 >= bounds.max.z || y >= bounds.max.y) return false;
      const lo = a => Math.max(0, Math.floor((a - 0.23) / CELL));
      const hi = a => Math.ceil((a + 0.23) / CELL);
      const start = lo(x - x0), end = Math.min(w, hi(x - x0));
      for (let j = Math.floor(y / CELL); j < h && j * CELL < y + 1.7; j++) {
        for (let k = lo(z - z0); k < d && k < hi(z - z0); k++) {
          const row = j * layer + k * w;
          for (let i = start; i < end; i++) if (cells[row + i]) return true;
        }
      }
      return false;
    },
    get count() { return left; },
    reset() { cells.set(original); draw(); },
  };
}

export function buildField(scene) {
  const cube = new T.BoxGeometry(1, 1, 1);
  const finish = new T.MeshStandardMaterial({ roughness: 0.78 });
  const matrix = new T.Matrix4(), color = new T.Color();
  const cover = [];
  const add = (...args) => cover.push(prop({ scene, cube, finish, matrix, color }, ...args));
  function wall(x, z, w, h, warm, rotate = false) {
    const base = warm ? orange : aqua, shade = warm ? red : blue;
    add(x, z, rotate ? 9 : w, h, rotate ? w : 9, (i, y, k) => {
      const u = rotate ? k : i, v = rotate ? i : k;
      const edge = Math.min(u, w - 1 - u);
      if (edge < 4 && y > h - 6 + edge) return 0;
      if (y < 4 || edge < 3) return navy;
      if (y >= h - 3) return white;
      if (v === 0 || v === 8) {
        if (Math.abs(Math.hypot(u - w / 2, y - h * 0.55) - h * 0.25) < 1.8) return white;
        if (Math.hypot(u - w / 2, y - h * 0.55) < h * 0.11) return lime;
        if ((u + y) % 22 < 8 && y < 10) return navy;
        if (y % 8 === 0) return shade;
      }
      return y < 10 ? shade : base;
    });
  }
  function drum(x, z, warm, height) {
    add(x, z, 28, height, 28, (i, y, k) => {
      const r = (i - 13.5) ** 2 + (k - 13.5) ** 2, band = y % 23;
      if (r > (band < 3 || band > 20 ? 14 : 13) ** 2) return 0;
      if (band < 3 || band > 20) return navy;
      if (band === 6 || band === 18) return white;
      return warm ? orange : aqua;
    });
  }
  function crate(x, z, height) {
    add(x, z, 32, height, 32, (i, y, k) => {
      const v = y % 32;
      const edge = n => n < 3 || n >= 29;
      if (edge(i) + edge(k) + edge(v) >= 2) return (v < 2 || v > 29) && (edge(i) && edge(k)) ? navy : 0xe1a65b;
      if (edge(i) || edge(k)) {
        const u = edge(i) ? k : i;
        if (Math.abs(u - v) < 2 || Math.abs(u + v - 31) < 2) return 0xf7c67a;
        return u % 6 < 1 ? 0x73402e : 0xaa6636;
      }
      return 0x945632;
    });
  }

  // Open approach on all four sides. Each structure has its own load paths.
  wall(0, -2.6, 87, 63, false);
  for (const side of [-1, 1]) {
    const warm = side > 0;
    wall(side * 4.85, 2.8, 71, 38, warm);
    wall(side * 6.6, -1, 74, 51, !warm, true);
    wall(side * 4.1, -6.65, 77, 42, !warm);
    drum(side * 2.76, 1.3, !warm, 46);
    drum(side * 7.14, 4.18, warm, 23);
    drum(side * 6.47, -6.32, !warm, 46);
    crate(side * 5.03, -2.32, 64);
    crate(side * 3.73, -2.32, 32);
    crate(side * 2.85, 5.03, 32);
    crate(side * 1.21, -6.95, 32);
  }
  const total = cover.reduce((n, p) => n + p.count, 0);
  const ray = new T.Ray(), hit = new T.Vector3();
  function trace(from, direction, limit) {
    ray.set(from, direction);
    if (direction.y < 0) limit = Math.min(limit, -from.y / direction.y);
    for (const part of cover) {
      if (!part.count || !ray.intersectBox(part.bounds, hit)) continue;
      const start = part.bounds.containsPoint(from) ? 0 : from.distanceTo(hit) + 1e-7;
      if (start >= limit) continue;
      const t = part.trace(ray.at(start, hit), direction, limit - start);
      if (t < limit - start) limit = start + t;
    }
    return limit;
  }
  return {
    cover, total, trace,
    overlaps(x, y, z) { return cover.some(p => p.overlaps(x, y, z)); },
    impact(at, radius, paint, chip) {
      return cover.reduce((sum, p) => sum + p.cut(at, radius, paint, chip), 0);
    },
    reset() { for (const part of cover) part.reset(); },
  };
}
