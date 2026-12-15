import * as T from 'three';
import { paint, lit, tau } from './studio.js';
import { ambience } from './sound.js';

export const title = 'Mulholland Drive', seed = 405, size = [24, 14, 16], exposure = 1.03, strength = 0.31;
export const views = {
  turnout: [[0, 1.64, 5.42], [0, 0.7, -10], 60],
  valley: [[-0.8, 1.63, -5.77], [-1, -7, -39], 56],
  shoulder: [[8.87, 1.6, 1.24], [0, 1, -3.68], 65],
};

export const sound = () => ambience(0.32, t => {
  const pass = Math.exp(-((t - 6.4) ** 2) * 0.81);
  return pass * (0.079 * Math.sin(tau * (119 * t - 2.5 * t * t)) + 0.04 * (Math.random() - 0.5));
});

// Periodic value noise for the soft edges of the cirrus and the broken
// silhouette of each ridge. Use the block's seed so every visitor sees it.
function field(rand, mask = 255) {
  const grid = Float32Array.from({ length: 256 * 256 }, rand);
  return (x, y) => {
    const i = Math.floor(x), j = Math.floor(y);
    const a = i & mask, b = (i + 1) & mask, c = (j & 255) << 8, d = ((j + 1) & 255) << 8;
    const u = (x - i) ** 2 * (3 - 2 * (x - i)), v = (y - j) ** 2 * (3 - 2 * (y - j));
    return (grid[c + a] * (1 - u) + grid[c + b] * u) * (1 - v)
      + (grid[d + a] * (1 - u) + grid[d + b] * u) * v;
  };
}

const { smoothstep, lerp } = T.MathUtils;
const sunset = -0.39, altitude = 0.066;
function evening(s, ridgeField) {
  const noise = field(s.rand, 15);
  const { rand, range, basic, ball, haze } = s;
  // Equirectangular sky. Three's sphere has -Z at three quarters of a turn.
  // Only the upper hemisphere and a narrow band below the horizon are
  // visible above the mountains. Crop the rest before uploading the map.
  const width = 4096, height = 1120;
  const sky = paint(width, height, (g, w, rows) => {
    const h = w / 2;
    const ramp = g.createLinearGradient(0, 0, 0, h);
    for (const [at, tint] of [[0, '#090d27'], [0.23, '#101a40'], [0.32, '#233467'],
      [0.39, '#454883'], [0.43, '#935890'], [0.462, '#ea7185'], [0.482, '#ff8551'],
      [0.5, '#ffc973'], [0.53, '#d7706b'], [1, '#35244b']]) ramp.addColorStop(at, tint);
    g.fillStyle = ramp;
    g.fillRect(0, 0, w, h);
    const image = g.getImageData(0, 0, w, rows), data = image.data;
    for (let y = 0; y < rows; y++) {
      const el = (0.5 - y / h) * Math.PI;
      if (el > 0.88) continue;
      const fade = 1 - smoothstep(el, 0.79, 0.88);
      const layer = smoothstep(el, 0.025, 0.14) * (1 - smoothstep(el, 0.48, 0.83));
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const az = x / w * tau - Math.PI * 1.5 - sunset;
        const dx = 2 * Math.sin(az / 2), dy = el - altitude;
        const glow = Math.exp(-2.8 * dx * dx - 7 * dy * dy);
        const warm = Math.exp(-16 * dx * dx - 36 * dy * dy);
        const u = x / w * 16, v = 6 * Math.log(Math.max(0.1, 0.1 + el)) + 0.65 * noise(u, 9);
        const bend = noise(2 * u, v) + 0.27 * noise(8 * u, v * 3);
        const p = u + 0.22 * bend, q = v + 0.41 * bend;
        const f = 0.42 * noise(p, q) + 0.26 * noise(p * 4, q * 3) + 0.16 * noise(8 * p, q * 7)
          + 0.09 * noise(16 * p, q * 14) + 0.05 * noise(32 * p, q * 26);
        const cloud = smoothstep(f, 0.5, 0.69) * layer;
        const rim = smoothstep(f, 0.46, 0.56) * (1 - smoothstep(f, 0.56, 0.625)) * layer;
        const peach = (1 - smoothstep(el, 0.08, 0.57)) * (0.54 + 0.46 * glow);
        const grain = (rand() - 0.5) * 3;
        data[i] = lerp(data[i] * (1 + fade * (glow * 0.44 - 0.22)), 57 + 113 * peach, cloud) + warm * 52 + rim * peach * 118 + grain;
        data[i + 1] = lerp(data[i + 1] * (1 + fade * (glow * 0.4 - 0.26)), 42 + 24 * peach, cloud) + warm * 54 + rim * peach * 57 + grain;
        data[i + 2] = lerp(data[i + 2] + fade * (14 - glow * 26), 90 + 6 * peach, cloud) + warm * 19 + rim * peach * 19 + grain;
      }
    }
    g.putImageData(image, 0, 0);
    for (let i = 0; i < 3300; i++) {
      const y = rand() * h * 0.427;
      g.fillStyle = 'rgba(223,232,255,' + rand() * (1 - smoothstep(y / h, 0.26, 0.43)) + ')';
      g.fillRect(rand() * w, y, 1.4, 1.4);
    }
  });
  const dome = new T.SphereGeometry(660, 128, 52, 0, tau, 0, tau * height / width);
  s.scene.add(new T.Mesh(dome, basic({ map: sky, side: T.BackSide, fog: false })));
  const west = [Math.sin(sunset), Math.sin(altitude), -Math.cos(sunset)];
  const at = r => west.map(v => v * r);
  ball(at(445), [15, 15, 15], lit(0xffdf93, 6), basic({ fog: false }), 0, 64);
  haze(at(426), 310, 0xff5b0b, 0.92);
  haze(at(426), 102, 0xffad3c, 0.73);

  // Successively cooler spurs. Tint the slopes with reflected city light
  // at the base and scatter the sun through the passes in the west.
  for (const [r, level, tint, foot] of [[360, 0, 0xc44d68, 0xec7864], [272, -6, 0x893e69, 0xd46069],
    [212, -10, 0x51345e, 0x994763], [159, -10, 0x35294f, 0x733b55]]) {
    const points = [], colors = [], index = [];
    const ridge = new T.Color(tint), base = new T.Color(foot);
    const gold = new T.Color(0xff9952), c = new T.Color();
    for (let j = 0; j <= 1152; j++) {
      const a = tau * j / 1152 - Math.PI, x = r * Math.sin(a), z = -r * Math.cos(a);
      const ridgeNoise = k => ridgeField(x * k, z * k) - 0.5;
      const crest = level + r * (ridgeNoise(0.014) * 0.084 + ridgeNoise(0.047) * 0.046
        + ridgeNoise(0.12) * 0.022 + ridgeNoise(0.39) * 0.009) + range(-0.22, 0.22);
      for (const drop of [0, 0.075, 0.34]) {
        points.push(x, crest - drop * r, z);
        c.copy(ridge).lerp(base, Math.min(1, drop * 12))
          .lerp(gold, (r / 440) ** 2 * Math.exp(-5 * (a - sunset) ** 2));
        colors.push(c.r, c.g, c.b);
      }
      if (j) for (let k = 0; k < 2; k++) {
        const n = (j - 1) * 3 + k;
        index.push(n, n + 1, n + 3, n + 1, n + 4, n + 3);
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(points, 3));
    geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
    geo.setIndex(index);
    s.scene.add(new T.Mesh(geo, basic({ vertexColors: true, side: T.DoubleSide, fog: false })));
  }
}

const street = -18;
function basin(s, noise) {
  const { range, rand, pick, box, panel, glow, basic } = s;
  const lamps = ['#f6994d', '#ffad55', '#ffdc93', '#ffebb1', '#a8bcee'];
  // Several street bearings meet at the boulevard. Light the intersections
  // and patches of housing, with dark space between neighbourhoods.
  const map = paint(3072, 2048, (g, w, h) => {
    g.fillStyle = '#18132a'; g.fillRect(0, 0, w, h);
    function district(x, y, angle, extent, depth) {
      g.save();
      g.translate(x, y); g.rotate(angle);
      g.fillStyle = '#18132a'; g.fillRect(0, 0, extent, depth);
      for (let u = 0; u < extent; u += 19) {
        const big = rand() < 0.09;
        for (let v = 0; v < depth; v += 32) {
          const density = noise((u + x) / 175, (v + y) / 125);
          if (!big && (density < 0.21 || rand() < 0.1)) continue;
          g.globalAlpha = big ? 0.67 : range(0.12, 0.37);
          g.fillStyle = big ? '#f47732' : '#b45d3e';
          g.fillRect(u, v, big ? 1.8 : 0.85, 32);
          if (rand() < 0.61) g.fillRect(u, v, 19, 0.95);
          const hue = pick(lamps);
          for (let j = 0; j < density * 21; j++) {
            const lx = u + (j % 3 ? range(1, 17) : 0), ly = v + 30 * rand();
            g.globalAlpha = range(0.22, 1);
            g.fillStyle = rand() < 0.66 ? hue : pick(lamps);
            g.fillRect(lx, ly, range(1, 2.6), range(1, 2.4));
          }
        }
      }
      g.restore();
    }
    district(-80, -440, 0.145, 3640, 2800);
    district(w * 0.38, -320, -0.33, 880, 2450);
    district(730, h * 0.69, -0.12, 1230, 840);
    district(2020, 970, 0.35, 1500, 1400);
    for (let i = 0; i < 28; i++) {
      g.save(); g.translate(rand() * w, rand() * h); g.rotate(pick([-0.12, 1.24, 0.145, 1.92]));
      const length = range(210, 1160);
      for (const width of [19, 8, 2]) {
        g.globalAlpha = 1.1 / width;
        g.fillStyle = '#ff782a'; g.fillRect(0, -width / 2, length, width);
      }
      for (let j = 0; j < length; j += 5) {
        g.globalAlpha = rand(); g.fillStyle = pick(lamps); g.fillRect(j, 0, 3, 1.7);
      }
      g.restore();
    }
    const smog = g.createLinearGradient(0, 0, 0, h);
    smog.addColorStop(0, '#61304f'); smog.addColorStop(0.45, '#582d5166'); smog.addColorStop(0.93, '#291f3800');
    g.fillStyle = smog; g.fillRect(0, 0, w, h);
  });
  panel([0, street, -85], 348, 190, lit(0xfffcff, 1.75), basic({ map }), [-Math.PI / 2, 0, 0]);
  const amber = 0xff893a, ice = 0xaccdff;
  for (let j = 0; j < 4400; j++) {
    const x = range(-130, 130), z = range(-155, -15);
    const h = range(0.1, 1.4) * noise(x * 0.13, z * 0.11), w = range(0.24, 0.82);
    box([x, street + h / 2, z], [w, h, w * 0.84], pick([0x40263e, 0x251e35, 0x211c32]), glow);
    if (rand() < 0.64) box([x, street + h, z], [w * 0.41, 0.099, 0.12], lit(pick([ice, amber, 0xffc46b]), range(1, 5)), glow);
  }
}

function downtown(s) {
  const { rand, range, pick, box, rod, ball, group, glow, basic, haze } = s;
  // A single sheet for the office floors. Vary the crop and rotation so
  // adjacent faces have individual patterns and catch different light.
  const windows = paint(512, 1024, (g, w, h) => {
    const glass = g.createLinearGradient(0, 0, 0, h);
    glass.addColorStop(0, '#574067'); glass.addColorStop(0.33, '#271e3b'); glass.addColorStop(1, '#14162a');
    g.fillStyle = glass; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 12) {
      const chance = range(0, 0.63), color = pick(['#fff5c1', '#ffb75e', '#d0e2ff', '#ffddab']);
      g.fillStyle = '#170e2488'; g.fillRect(0, y, w, 2);
      for (let x = 1; x < w; x += 9) {
        g.fillStyle = rand() < chance ? color : '#18172e';
        g.globalAlpha = range(0.21, 1);
        g.fillRect(x, y + 2, 7.5, 6);
      }
    }
  });
  const facade = basic({ map: windows });
  function tower(x, z, w, h, type) {
    group([x, street, z], -0.33, () => {
      const wall = new T.BoxGeometry(w, h, w);
      const uv = wall.attributes.uv;
      for (let face = 0; face < 6; face++) {
        const left = rand() * 0.38;
        for (let j = face * 4; j < face * 4 + 4; j++) {
          uv.setXY(j, left + uv.getX(j) * w * 0.136, 1 - (1 - uv.getY(j)) * h / 34);
        }
      }
      s.part(wall, [0, h / 2, 0], [1, 1, 1], lit(pick([0xf0c8bc, 0xcbddff, 0xffe2d5]), range(1.2, 2.55)), facade);
      const trim = 0x302740, warm = lit(0xffca75, 3.5), cool = lit(0x85daff, 3);
      const band = (y, scale, thick, color) => box([0, y, 0], [w * scale, thick, w * scale], color, glow);
      band(h, 1.01, 0.21, trim);
      band(h + 0.25, 0.58, 0.49, trim);
      if (h < 8) return;
      const color = rand() < 0.48 ? warm : cool;
      if (type === 'crown') {
        for (let k = 0; k < 4; k++) {
          const r = w * (0.63 - k * 0.073);
          rod([0, h + 1.2 * k, 0], [0, h + 1.2 * k + 1.2, 0], r, trim, glow, r, 16);
          rod([0, h + 1.2 * k + 1, 0], [0, h + 1.2 * k + 1.2, 0], r + 0.04, warm, glow, r + 0.04, 16);
        }
        for (const d of [-1, 1]) box([d * w * 0.42, h / 2, w * 0.505], [0.09, h, 0.09], warm, glow);
        haze([x, street + h + 4.3, z], 8, 0xff9936, 0.31);
        h += 4.8;
      } else if (type === 'spire') {
        for (let k = 0; k < 5; k++) {
          const left = (0.5 - k * 0.105) * w;
          box([-w / 2 + left, h + k * 0.68, 0], [left * 2, 0.7, w], trim, glow);
          box([-w / 2 + left, h + k * 0.68 + 0.22, 0], [left * 2, 0.093, w + 0.08], cool, glow);
        }
        rod([-w / 2, h, 0], [-w / 2, h + 7, 0], 0.078, cool, glow, 0.026);
        ball([-w / 2, h + 7, 0], [0.12, 0.14, 0.12], lit(0xff251a, 9), glow, 0, 6);
        return;
      } else if (rand() < 0.58) band(h - 0.24, 1.026, 0.13, color);
      if (h > 11) {
        rod([0, h, 0], [0, h + 1, 0], 0.044, trim, glow);
        ball([0, h + 1, 0], [0.11, 0.12, 0.11], lit(0xff251a, 6), glow, 0, 6);
      }
    });
  }
  const lots = [[18, -98, 3.9, 22.9, 'crown'], [30, -107, 4.1, 21.5, 'spire'],
    [10, -103, 3.6, 19.5], [40, -113, 3.6, 18.6], [13, -103, 2.1, 15.3], [23.7, -106, 3.2, 17.9], [35, -99, 3.1, 15.4], [4, -96, 2.8, 12.6]];
  for (let j = 0; j < 430; j++) {
    const x = range(-32, 73), z = range(-129, -75), w = range(1, 3.3);
    const distance = Math.hypot(x - 22, z + 104);
    const h = 0.65 + range(3, 18) * Math.exp(-distance * 0.047);
    if (lots.every(([u, v, width]) => Math.hypot(x - u, z - v) > 0.72 * (w + width))) lots.push([x, z, w, h]);
  }
  for (const lot of lots) tower(...lot);
}

function freeway(s) {
  const { scene, box, range, glow } = s;
  const lane = (x, side) => [x, street + 1.51, -52 + Math.cos(x * 0.09) * 6 - x * 0.26 + side * 0.27];
  const route = side => Array.from({ length: 160 }, (_, i) => lane(i * 1.5 - 120, side));
  s.tube(route(0), 0.66, 0x362136, glow);
  for (const side of [-1, 1]) {
    s.tube(route(side).map(([x, y, z]) => [x, y + 0.626, z]), 0.049, lit(side < 0 ? 0xff3a1e : 0xffac53, 1.6), glow);
  }
  for (const [x, y, z] of route(0)) box([x, y + 0.72, z], [0.12, 0.083, 0.11], lit(0xffba68, 4), glow);
  s.flush();
  const cars = [];
  for (const d of [-1, 1]) {
    const stream = new T.Group();
    scene.add(stream);
    for (let i = 0; i < 122; i++) box([0, 0, 0], [0.4, 0.12, 0.13], lit(d < 0 ? 0xff3211 : 0xffeda5, 5), glow);
    s.flush(stream);
    const p = stream.children[0].geometry.attributes.position;
    const local = p.array.slice();
    stream.children[0].frustumCulled = false;
    const offsets = Array.from({ length: 122 }, () => range(0, 220));
    cars.push(t => {
      for (let i = 0; i < offsets.length; i++) {
        const [x, y, z] = lane((offsets[i] + 220 + (d * t * 3.4) % 220) % 220 - 110, d);
        for (let j = 0; j < 24; j++) {
          const k = i * 24 + j;
          p.setXYZ(k, x + local[3 * k], y + 0.72 + local[3 * k + 1], z + local[3 * k + 2]);
        }
      }
      p.needsUpdate = true;
    });
  }
  cars.forEach(update => update(0));
  return t => cars.forEach(update => update(t));
}

// House lights on the near slopes and smaller foothills between the
// valley floor and the mountains. A ribbon of flat roofs follows each spur.
function hills(s, noise) {
  const { range, pick, rand, box, rod, ball, glow } = s;
  const rock = new T.DodecahedronGeometry(1);
  const light = () => lit(pick([0xffca78, 0xffb351, 0xffd39b, 0x97c7ff]), range(1.5, 4));
  for (const d of [-1, 1]) {
    for (let i = 0; i < 106; i++) {
      const x = range(7, 60) * d, z = range(-42, -16);
      const edge = Math.abs(x) + z * 0.53;
      if (edge < 0) continue;
      const y = Math.min(-0.1, -15.7 + edge * 0.54 + noise(x / 13, z / 8) * 5);
      const stone = pick([0x241d32, 0x29213a, 0x201b32]);
      s.part(rock, [x, y - 7.4, z], [6.4, 8.6, 5], stone, glow);
      if (rand() < 0.52) {
        const roof = y + 1.21;
        const w = range(1.3, 3.6);
        box([x, roof - 0.42, z], [w, 1.52, 1.6], 0x20192a, glow);
        box([x, roof + 0.4, z], [w + 0.32, 0.09, 2.02], 0x483040, glow);
        for (let u = -w / 2 + 0.24; u < w / 2 - 0.1; u += 0.32) {
          if (rand() < 0.64) box([x + u, roof, z + 0.81], [0.24, 0.24, 0.04], light(), glow);
        }
        box([x - d * (w / 2 + 0.01), roof, z], [0.04, 0.24, 0.69], light(), glow);
      }
      for (let j = 0; j < 5; j++) {
        const h = range(0.6, 3.4), u = x + range(-3.3, 3.3);
        ball([u, y + 0.3, z + 1.37], [0.53, h, 0.64], 0x191628, glow, 0, 5);
      }
    }
    for (let i = 0; i < 90; i++) {
      const x = d * range(0, 150), z = -range(129, 156) + Math.abs(x) * 0.31;
      const h = range(1, 5.2);
      s.part(rock, [x, street - 4, z], [range(5, 14), 4 + h, 10], pick([0x643251, 0x522f50, 0x572f50]), glow);
      for (let j = 0; j < 11; j++) {
        box([x + range(-8, 8), street + h * rand(), z + range(5, 10)], [0.21, 0.12, 0.14], light(), glow);
      }
    }
  }
  for (let i = 0; i < 185; i++) {
    const x = range(-65, 65), z = range(16, 46);
    s.part(rock, [x, -3, z], [range(5, 11), (z - 8) * range(0.36, 0.74), 5], pick([0x372438, 0x322033, 0x4c3641]));
    const h = (z - 9) * 0.38;
    ball([x, h - 1, z], [2.8, range(2, 8), 2.1], 0x18162c, glow, 0, 7);
  }
  // Silhouetted utility poles along the far shoulder.
  for (let x = -50; x <= 50; x += 20) {
    rod([x, 0, 11.1], [x, 7.4, 11.1], 0.145, 0x302331, s.matte, 0.096);
    box([x, 6.7, 11.1], [0.15, 0.14, 2.36], 0x281f28);
    for (const z of [10.2, 11.4, 12]) {
      rod([x, 6.7, z], [x, 6.99, z], 0.072, 0x161726);
      s.tube([[x, 6.98, z], [x + 10, 5.94, z], [x + 20, 6.98, z]], 0.019, 0x151324, glow, 4);
    }
  }
}

function turnout(s, noise) {
  const { box, range, rand, pick, panel, shadow, surface, glow, rod } = s;
  const map = paint(2048, 1024, (g, w, h) => {
    const pixels = g.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = 4 * (x + y * w);
      const dust = 13 * noise(x / 58, y / 58) + 9 * noise(x / 11, y / 11);
      const grain = (rand() - 0.51) * 45 + rand() ** 18 * 42;
      const a = 57 + dust + grain;
      pixels.data[i] = a * 0.86;
      pixels.data[i + 1] = a * 0.86;
      pixels.data[i + 2] = a;
      pixels.data[i + 3] = 255;
    }
    g.putImageData(pixels, 0, 0);
    // Weathered bay lines along the turnout, clear of the through lanes.
    for (let i = -4; i <= 4; i++) {
      const x = w / 2 + (i + 0.5) * 196;
      g.fillStyle = '#e2cca666';
      g.fillRect(x, 115, 6, 258);
      g.fillRect(x, 115, 85, 5);
      g.fillRect(x - 76, 115, 76, 5);
      for (let j = 0; j < 370; j++) {
        g.fillStyle = '#373546aa';
        g.fillRect(x + range(-1, 6), range(115, 376), rand() * 3, rand() * 6);
      }
    }
    for (let i = 0; i < 280; i++) {
      let x = rand() * w, y = rand() * h, a = rand() * tau;
      g.beginPath(); g.moveTo(x, y);
      for (let j = 0; j < 21; j++) {
        a += range(-0.88, 0.88);
        x += 6 * Math.cos(a); y += 6 * Math.sin(a);
        g.lineTo(x, y);
      }
      g.strokeStyle = '#11112088'; g.lineWidth = range(0.5, 2.2); g.stroke();
    }
    for (let i = 0; i < 3400; i++) {
      const x = rand() * w, y = (rand() < 0.76 ? 0 : h) + range(-1, 1) * rand() ** 2 * 670;
      g.fillStyle = pick(['#93725c', '#37303b', '#615157', '#a8957c']);
      g.fillRect(x, y, range(0.8, 5.6), range(0.9, 2.5));
    }
    for (let y = 160; y <= 480; y += 320) {
      g.strokeStyle = '#12101e22';
      for (let j = 0; j < 8; j++) {
        g.lineWidth = range(0.5, 3);
        g.beginPath(); g.arc(w / 2, y, 380 + j * 1.4, 0.4, 2.2); g.stroke();
      }
    }
  });
  map.repeat.set(5, 1);
  const asphalt = surface({ map, roughness: 0.79 });
  box([0, -0.18, 1.67], [180, 0.36, 18], 0xffffff, asphalt);
  for (const z of [3.46, 6.3, 6.48, 9.32]) {
    box([0, 0.004, z], [180, 0.008, 0.1], z < 4 || z > 9 ? 0xc6bda9 : 0xffab12);
  }
  // Rise over a low crest at each end. Continue the same lane markings
  // up the slope so there is no hard stop where the turnout ends.
  const rise = 0.085;
  for (const d of [-1, 1]) {
    const angle = [0, 0, d * rise];
    box([d * 42, 20 * Math.tan(rise) - 0.15, 5.7], [41, 0.3, 10.4], 0x403952, s.matte, angle);
    for (const z of [3.46, 6.3, 6.48, 9.32]) {
      box([d * 42, 20 * Math.tan(rise) + 0.01, z], [41, 0.01, 0.1], z < 4 || z > 9 ? 0xd6c6ae : 0xffb125, s.matte, angle);
    }
    for (const z of [2.75, 10.1]) {
      box([d * 42, 20 * Math.tan(rise) + 0.54, z], [41, 0.24, 0.1], 0x655768, s.matte, angle);
      for (let x = 22; x < 62; x += 2.5) {
        const base = (x - 22) * Math.tan(rise);
        box([d * x, base + 0.24, z], [0.12, 0.63, 0.14], 0x4e3940);
        box([d * x, base + 0.54, z], [0.128, 0.095, 0.13], lit(0xff8f38, 2), glow);
      }
    }
  }
  const silver = surface({ roughness: 0.42, metalness: 0.35 });
  for (let x = -45; x < 45; x += 3) {
    box([x, 0.018, 6.39], [0.12, 0.033, 0.1], 0x937353);
    box([x, 0.025, 6.39], [0.126, 0.022, 0.074], lit(0xffb442, 1.5), glow);
  }
  // Rolled safety barrier, with overlapped panels, studs and amber markers.
  for (let x = -36; x < 36; x += 1.5) {
    shadow(x, -6.4, 1.75, 1.08);
    box([x, 0.4, -6.57], [0.14, 0.81, 0.17], 0x554237);
    box([x, 0.65, -6.51], [0.14, 0.3, 0.19], 0x433338);
    if (x % 3 === 0) {
      box([x, 0.71, -6.386], [0.156, 0.135, 0.04], 0x312833);
      box([x, 0.71, -6.359], [0.115, 0.083, 0.022], lit(0xff8d20, 2.8), glow);
    }
    const steel = pick([0xa9a1a2, 0xa7a1a3, 0x918c93]);
    for (const y of [0.525, 0.735]) {
      box([x + 0.75, y, -6.464], [1.499, 0.068, 0.054], steel, silver);
      for (const d of [-1, 1]) box([x + 0.75, y + d * 0.065, -6.505], [1.499, 0.036, 0.111], steel, silver, [d * -0.69, 0, 0]);
      rod([x + 0.095, y, -6.456], [x + 0.095, y, -6.412], 0.024, 0x453943, silver, 0.024, 6);
    }
  }
  // Long soft shadows broken up by the slits in the rail.
  const shade = s.basic({ transparent: true, depthWrite: false, map: paint(1024, 128, (g, w, h) => {
    for (let x = 0; x < w; x++) {
      const a = Math.max(0, Math.cos(x / w * tau * 6)) ** 22;
      g.fillStyle = 'rgba(10,8,24,' + (0.26 * a + 0.09) + ')'; g.fillRect(x, 0, 1, h);
    }
    g.fillStyle = '#1b103247'; g.fillRect(0, 12, w, 44);
    g.fillStyle = '#24143c40'; g.fillRect(0, 68, w, 31);
  }) });
  for (let i = -2; i <= 2; i++) panel([i * 9, 0.003, -5.45], 9, 2.08, 0xffffff, shade, [-Math.PI / 2, 0, 0]);
}

// Low 1970s fastback. Keep the wheelbase and outer corners inside the
// footprint that the capybara and its camera walk around.
function coupe(s) {
  const { box, ball, basic, surface, rod, ring, point, haze, glow, group, shadow, panel } = s;
  const red = 0xad1329, dark = 0x120f1a, chrome = 0xbbb0ab;
  const lacquer = surface({ metalness: 0.18, roughness: 0.32, side: T.DoubleSide });
  const alloy = surface({ metalness: 0.36, roughness: 0.3 });
  const glass = basic({ side: T.DoubleSide, map: paint(32, 256, (g, w, h) => {
    const a = g.createLinearGradient(0, 0, 0, h);
    for (const [y, hex] of [[0, '#222342'], [0.52, '#4a365f'], [0.81, '#a94f69'], [0.85, '#2d2138'], [1, '#141021']]) a.addColorStop(y, hex);
    g.fillStyle = a; g.fillRect(0, 0, w, h);
  }) });
  const plate = basic({ map: paint(384, 178, (g, w, h) => {
    g.fillStyle = '#ffefce'; g.fillRect(0, 0, w, h);
    g.textAlign = 'center'; g.fillStyle = '#d12a33'; g.font = 'italic bold 42px serif';
    g.fillText('California', w / 2, 45);
    g.fillStyle = '#102144'; g.font = 'bold 102px monospace'; g.fillText('7CPY405', w / 2, 143, 350);
    for (const x of [20, w - 20]) g.fillRect(x - 6, 14, 12, 12);
  }) });
  function quad(a, b, c, d, material, tint) {
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute([...a, ...b, ...c, ...d], 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.computeVertexNormals();
    s.part(geo, [0, 0, 0], [1, 1, 1], tint, material);
  }
  group([-4.45, 0, -2.36], 0.88, () => {
    shadow(0, 0, 3.94, 7.8); shadow(0, 0, 2.85, 6.4);
    box([0, 0.23, 0], [1.64, 0.17, 3.92], dark);
    // Rings run from the passenger-side front corner around the coachwork.
    let last;
    for (const [y, w, l, cut, color] of [[0.21, 0.82, 2.08, 0.15, red], [0.33, 0.936, 2.19, 0.116, 0x680b1c],
      [0.53, 0.961, 2.22, 0.095, red], [0.697, 0.968, 2.206, 0.09, 0xc62131],
      [0.748, 0.953, 2.193, 0.1, 0xef4947], [0.814, 0.846, 2.091, 0.13, red]]) {
      const row = [[w, y, -l + cut], [w, y, l - cut], [w - cut, y, l], [-w + cut, y, l],
        [-w, y, l - cut], [-w, y, -l + cut], [-w + cut, y, -l], [w - cut, y, -l]];
      if (last) for (let j = 0; j < 8; j++) {
        const k = (j + 1) % 8;
        quad(last[j], last[k], row[k], row[j], lacquer, color);
      }
      last = row;
    }
    box([0, 0.806, 0], [1.67, 0.032, 4.01], red, lacquer);
    box([0, 0.806, 0], [1.45, 0.032, 4.18], red, lacquer);
    box([0, 1.296, 0.08], [1.43, 0.055, 1.16], red, lacquer);
    for (const d of [-1, 1]) {
      const sill = z => [d * 0.838, 0.821, z], roof = z => [d * 0.71, 1.29, z];
      quad(sill(-1.116), sill(1.56), roof(0.64), roof(-0.49), glass, 0xad98c7);
      for (const [a, b, r] of [[-1.13, -0.49, 0.036], [0.37, 0.32, 0.032], [1.46, 0.57, 0.11]]) {
        rod(sill(a), roof(b), r, red, lacquer);
      }
      rod(sill(-1.14), sill(1.55), 0.022, chrome, alloy);
      rod(roof(-0.5), roof(0.65), 0.039, red, lacquer);
      box([d * 0.968, 0.6, 0], [0.012, 0.016, 4.19], 0x512335);
      box([d * 0.967, 0.7, 0.256], [0.035, 0.033, 0.21], chrome, alloy);
      box([d * 0.944, 0.31, 0], [0.038, 0.043, 2.11], dark);
      rod(sill(-0.72), [d * 0.986, 0.931, -0.76], 0.02, chrome, alloy);
      ball([d * 0.98, 0.946, -0.765], [0.108, 0.067, 0.086], red, lacquer);
      // Recessed lights and thin silver bumpers.
      box([0, 0.569, d * 2.22], [1.74, 0.251, 0.04], dark);
      box([0, 0.391, d * 2.216], [1.82, 0.081, 0.12], chrome, alloy);
      box([0, 0.364, d * 2.264], [1.72, 0.045, 0.033], dark);
      for (let j = 0; j < 3; j++) {
        const x = d * (0.384 + j * 0.173);
        box([x, 0.574, 2.245], [0.157, 0.199, 0.018], 0xb31d19, glow);
        box([x, 0.574, 2.26], [0.113, 0.151, 0.021], lit(0xff1006, 6), glow);
        for (const y of [0.546, 0.598]) box([x, y, 2.272], [0.118, 0.006, 0.004], 0x641322, glow);
      }
      for (const x of [0.49, 0.708]) {
        ring([d * x, 0.571, -2.242], 0.101, 0.014, chrome, alloy);
        ball([d * x, 0.571, -2.246], [0.093, 0.095, 0.032], lit(0xffda9a, 2.8), glow);
      }
      rod([d * 0.651, 0.228, 2.01], [d * 0.651, 0.228, 2.259], 0.065, chrome, alloy);
      rod([d * 0.651, 0.228, 2.25], [d * 0.651, 0.228, 2.262], 0.05, dark);
      point([d * 0.59, 0.41, 2.64], 0xff1606, 1.26, 2.65);
      haze([d * 0.59, 0.59, 2.32], 1.19, 0xff0903, 0.42);
      for (const z of [-1.42, 1.41]) {
        const hub = x => [d * x, 0.345, z];
        rod(hub(0.762), hub(1), 0.346, dark, s.matte, 0.346, 32);
        ring(hub(0.986), 0.287, 0.057, dark, s.matte, Math.PI / 2, 36);
        ring(hub(1.012), 0.218, 0.022, chrome, alloy, Math.PI / 2, 36);
        rod(hub(0.99), hub(1.045), 0.073, chrome, alloy);
        for (let j = 0; j < 5; j++) {
          const a = j * tau / 5;
          rod(hub(1.022), [d * 1.014, 0.345 + 0.204 * Math.cos(a), z + 0.204 * Math.sin(a)], 0.044, chrome, alloy, 0.016);
        }
      }
    }
    for (const [a, b] of [[-1.13, -0.49], [1.55, 0.64]]) {
      quad([-0.84, 0.817, a], [0.84, 0.817, a], [0.71, 1.299, b], [-0.71, 1.299, b], glass, 0xd9c9ff);
    }
    for (let j = 0; j < 7; j++) {
      const t = 0.11 + j * 0.132;
      box([0, lerp(0.83, 1.3, t), lerp(1.55, 0.64, t)], [1.52 - t * 0.16, 0.019, 0.089], 0x1e1724, alloy, [0.15, 0, 0]);
    }
    box([0, 0.836, 2.02], [1.73, 0.062, 0.163], red, lacquer, [-0.18, 0, 0]);
    panel([0, 0.558, 2.25], 0.438, 0.201, 0xffeadd, plate);
  });
}

// Let the tarmac disappear behind bends beyond the walkable part of the
// road. The warm pools between the trees are lights from the next turnout.
function shoulder(s) {
  const { box, ball, group, range, pick, glow, rod, haze, point } = s;
  for (const side of [-1, 1]) {
    // Narrow foothill cypresses follow the crest, with scrub between them.
    for (let i = 0; i < 32; i++) {
      const x = side * range(22, 54), y = (Math.abs(x) - 22) * 0.085;
      const z = range(-6.5, 1.7), h = range(2.3, 7.4);
      const green = pick([0x202334, 0x17162a, 0x332234]);
      rod([x, 0, z], [x, y + 1.8, z], 0.09, 0x32242d);
      ball([x, y + h * 0.56, z], [h * 0.105, h * 0.49, h * 0.12], green, s.matte, 0, 9);
      for (let k = 0; k < 9; k++) {
        const a = k * 2.4, up = range(0.25, 0.88);
        ball([x + Math.sin(a) * 0.38, y + h * up, z + Math.cos(a) * 0.34],
          [0.32, h * 0.17, 0.39], green, s.matte, 0, 6);
      }
      ball([x, y - 0.16, z], [2.44, 1.14, 1.8], 0x2c2230, s.matte, 0, 8);
      box([x, (y - 0.48) / 2, z], [3.8, y + 0.5, 1.99], 0x26202e);
    }
    for (let j = 0; j < 3; j++) {
      const x = side * (14 + 10 * j);
      rod([x, 0, 9.94], [x, 5.2, 9.94], 0.067, 0x38303c);
      rod([x, 5.2, 9.94], [x, 5.42, 8.64], 0.052, 0x38303c);
      ball([x, 5.33, 8.64], [0.18, 0.089, 0.33], lit(0xffc171, 6), glow);
      haze([x, 5.27, 8.64], 3.4, 0xff952f, 0.72);
      if (!j) point([x, 5, 8.64], 0xff913b, 64, 12);
    }
    // Cantilevered houses tucked into the bank, dark timber and long
    // clerestory windows. Light only a few rooms in each.
    for (let i = 0; i < 4; i++) {
      group([side * (4.75 + i * 8), range(1.8, 4.2), 14], side * 0.13, () => {
        box([0, -0.47, 0], [6.6, 0.22, 4.3], 0x2c222e);
        box([0, 0.85, 0], [6.2, 2.6, 3.2], 0x412b3a);
        box([0, 2.17, 0], [7.6, 0.18, 4.75], 0x201924);
        box([0, 2.05, -2.22], [7.14, 0.046, 0.07], 0xb96137, glow);
        for (const d of [-1, 1]) rod([d * 2.67, -5, -1.92], [d * 2.67, 2.1, -1.92], 0.099, 0x302531);
        for (let j = 0; j < 7; j++) {
          const x = (j - 3) * 0.78;
          const tint = pick([0xffac58, 0xe98635, 0x382b48, 0x291d3e]);
          box([x, 0.96, -1.62], [0.709, 1.32, 0.04], tint, glow);
          box([x, 1.38, -1.65], [0.74, 0.043, 0.041], 0x251727);
        }
      });
    }
  }
  for (let j = 0; j < 29; j++) {
    const x = range(-38, 38), z = range(11, 12.5), h = range(2, 8);
    const tint = pick([0x191625, 0x242238, 0x201e2e]);
    rod([x, 0, z], [x, h, z], 0.17, tint, s.matte, 0.045);
    for (let k = 0; k < 13; k++) {
      const dx = range(-1.6, 1.6), y = h + range(-0.7, 1.4);
      rod([x, h * 0.62, z], [x + dx, y, z], 0.065, tint, s.matte, 0.015, 5);
      ball([x + dx, y, z + range(-0.5, 0.5)], [0.88, range(0.42, 1.32), 0.93], tint, s.matte, 0, 6);
    }
  }
}

// A small flock crosses the gap in the hills. Each wing hinges at the
// shoulder with a short delay at the tip. Most of the flight is a glide.
function flock(s) {
  const birds = [];
  const n = 9;
  const positions = new T.BufferAttribute(new Float32Array(n * 2 * 6 * 3), 3);
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', positions);
  const mesh = new T.Mesh(geo, s.basic({ color: 0x241a31, side: T.DoubleSide }));
  mesh.frustumCulled = false;
  s.scene.add(mesh);
  for (let i = 0; i < n; i++) {
    birds.push({ x: s.range(-11, 10), y: s.range(-1.8, 1.8), z: s.range(-79, -68), phase: s.rand() * tau });
  }
  return t => {
    const center = ((t * 3.7 + 118) % 300) - 150;
    mesh.position.x = center;
    mesh.visible = Math.abs(center) < 132;
    if (!mesh.visible) return;
    let v = 0;
    for (const { x, y, z, phase } of birds) {
      const beat = phase + t * 10;
      const flap = smoothstep(Math.cos(phase + t * 1.7), -0.5, 0.25);
      const h = 10.6 + y + Math.sin(phase + t * 0.8) * 0.5;
      const elbow = h + 0.23 + flap * Math.sin(beat) * 0.18;
      const tip = h + 0.15 + flap * Math.sin(beat - 0.48) * 0.51;
      for (const d of [-1, 1]) {
        positions.setXYZ(v++, x + 0.28, h - 0.07, z);
        positions.setXYZ(v++, x - 0.29, h, z);
        positions.setXYZ(v++, x, elbow, z + d * 0.39);
        positions.setXYZ(v++, x, elbow, z + d * 0.39);
        positions.setXYZ(v++, x - 0.29, h, z);
        positions.setXYZ(v++, x - 0.64, tip, z + d * 0.85);
      }
    }
    positions.needsUpdate = true;
  };
}

export function build(s) {
  const { scene, rand } = s;
  scene.fog = new T.FogExp2(0x784666, 0.002);
  scene.add(new T.HemisphereLight(0xadbaff, 0x9e7191, 1.33));
  const noise = field(rand);
  evening(s, noise);
  basin(s, noise);
  downtown(s);
  const drive = freeway(s);
  const sun = new T.DirectionalLight(0xff8741, 2.6);
  sun.position.set(-4, 2, -9); scene.add(sun);
  hills(s, noise);
  turnout(s, noise);
  planting(s);
  streetlight(s);
  coupe(s);
  shoulder(s);
  const glide = flock(s);
  return t => { drive(t); glide(t); };
}

function planting(s) {
  const { ball, rod, rand, range, pick, group, shadow } = s;
  const rock = new T.DodecahedronGeometry(1);
  function palm(x, z, h, lean) {
    shadow(x, z, 2.24, 2.03);
    const at = t => [x + lean * t ** 1.5, t * h, z + t * 0.4];
    for (let i = 0; i < 32; i++) rod(at(i / 32), at((i + 1) / 32), 0.26 - 0.003 * i, 0x322132, s.matte, 0.234 - 0.003 * i);
    group(at(1), 0, () => {
      ball([0, -0.46, 0], [0.47, 0.86, 0.5], 0x211323);
      for (let i = 0; i < 18; i++) group([0, 0, 0], i * 2.4, () => {
        const length = range(2.55, 3.8), slope = range(x > 9 ? 0.06 : -0.26, 0.87);
        const stem = t => [t * length, length * t * (slope - 0.9 * t), 0];
        s.tube([stem(0), stem(0.5), stem(1)], 0.034, 0x231b21);
        for (let k = 1; k <= 24; k++) {
          const t = k / 25, [x, y] = stem(t);
          for (const d of [-1, 1]) {
            const w = Math.sin(Math.PI * t) ** 0.53 * range(0.39, 0.74);
            rod([x, y, 0], [x + 0.31, y - w, w * d * 0.63], 0.077, pick([0x241829, 0x262425, 0x382838]), s.matte, 0, 4);
          }
        }
      });
    });
  }
  palm(-9.1, -5.7, 8.1, 0.96); palm(8.05, -6, 9.7, -1.28); palm(10.21, -4, 6.7, -1.3);
  for (let i = 0; i < 380; i++) {
    const x = range(-24, 24), z = i < 210 ? range(-7.6, -6.89) : range(10.12, 15);
    const h = range(0.08, 0.29) * (Math.abs(x) > 6 ? 2.6 : 1);
    s.part(rock, [x, 0, z], [h * 0.77, h, h * 0.73], pick([0x302425, 0x47353c, 0x3f3941]));
    for (let k = 0; k < 9; k++) rod([x, 0, z], [x + range(-0.59, 0.59), h * range(0.9, 1.94), z + rand() * 0.5], 0.034, 0x64523a, s.matte, 0, 4);
  }
}

// Street blade with reflective type and an amber cobra-head streetlight.
function streetlight(s) {
  const { box, ball, rod, panel, shadow, haze, point, glow, basic, metal } = s;
  const sign = basic({ map: paint(1024, 192, (g, w, h) => {
    const ink = g.createLinearGradient(0, 0, w, h);
    ink.addColorStop(0, '#126255'); ink.addColorStop(1, '#054032');
    g.fillStyle = ink; g.fillRect(0, 0, w, h);
    g.lineWidth = 7; g.strokeStyle = '#e0eedb'; g.beginPath();
    g.roundRect(8, 8, w - 16, h - 16, 19); g.stroke();
    g.fillStyle = '#ffffea'; g.font = 'bold 122px sans-serif'; g.fillText('Mulholland', 44, 139, 748);
    g.font = 'bold 78px sans-serif'; g.fillText('Dr', 853, 100);
    g.fillRect(855, 132, 90, 6);
  }) });
  rod([5.65, 0, -4.67], [5.65, 4.69, -4.67], 0.072, 0x776c66, metal);
  box([5.65, 3.21, -4.57], [2.72, 0.51, 0.086], 0x575455);
  panel([5.65, 3.21, -4.518], 2.72, 0.51, 0xffffff, sign);
  panel([5.65, 3.21, -4.62], 2.72, 0.51, 0xffffff, sign, Math.PI);
  shadow(5.65, -4.67, 1.16, 1.27);
  rod([5.65, 0, -4.67], [5.65, 0.38, -4.67], 0.15, 0x453b43, metal, 0.093);
  s.tube([[5.65, 4.62, -4.67], [5.46, 5.12, -4.57], [4.08, 5.26, -4.16]], 0.057, 0x776c66, metal);
  ball([4.02, 5.22, -4.16], [0.48, 0.13, 0.22], 0x675956);
  ball([4.02, 5.14, -4.16], [0.32, 0.072, 0.16], lit(0xffb250, 8), glow);
  point([4.02, 4.87, -4.16], 0xffac4f, 98, 9); haze([4, 5.1, -4], 3.7, 0xff8c2d, 0.72);
}
