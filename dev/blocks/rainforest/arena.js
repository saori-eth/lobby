import * as T from 'three';
import { paint, tau, lit } from './studio.js';

export function splat(g, x, y, r, rand) {
  for (let i = 0; i < 52; i++) {
    const a = rand() * tau, d = r * rand() ** 2;
    g.beginPath();
    g.arc(x + d * Math.cos(a), y + d * Math.sin(a), r * (0.02 + 0.33 * rand() * (1 - d / r)), 0, tau);
    g.fill();
  }
}

export function arena(s) {
  const { scene, rand, range, pick, panel, box, rod, group, glow, surface } = s;
  const navy = 0x102633, lime = 0xd8ff33, aqua = 0x05d1cb, orange = 0xff5625;
  const grass = paint(2048, 2048, (g, w, h) => {
    g.fillStyle = '#52783a';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 1300; i++) {
      const x = rand() * w, y = rand() * h, r = range(20, 230);
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, pick(['#e6be6450', '#003d3060', '#a9b84360', '#28281977']));
      grad.addColorStop(1, '#28491f00');
      g.fillStyle = grad;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    g.save();
    g.translate(w / 2, h / 2);
    g.scale(w / 24, h / 24);
    g.strokeStyle = '#f9f5d4e0';
    g.lineWidth = 0.08;
    g.strokeRect(-9, -9, 18, 18);
    g.beginPath();
    g.arc(0, 0, 2.08, 0, tau);
    g.stroke();
    for (const side of [-1, 1]) {
      g.fillStyle = '#f9f5d4d0';
      g.fillRect(side * 2.08, -0.04, side * 6.92, 0.08);
      for (let i = -8; i <= 8; i++) g.fillRect(side * 9, i - 0.04, -side * (i % 2 ? 0.22 : 0.58), 0.08);
      g.fillStyle = side < 0 ? '#00dedfcc' : '#ff5724cc';
      g.fillRect(9.14 * side, -9, 0.22 * side, 18);
      for (let j = 0; j < 3; j++) {
        g.beginPath();
        const z = side * (7.3 + j * 0.4);
        g.moveTo(-0.8, z); g.lineTo(0, z - side * 0.3); g.lineTo(0.8, z);
        g.stroke();
      }
    }
    for (let i = 0; i < 68; i++) {
      g.fillStyle = pick(['#ff591bdd', '#e6ff20cd', '#00dbedbd', '#ff2586cd']);
      splat(g, range(-9, 9), range(-9, 9), range(0.18, 1), rand);
    }
    g.restore();
    const pixels = g.getImageData(0, 0, w, h);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const light = 0.77 + rand() * 0.44;
      for (let c = i; c < i + 3; c++) pixels.data[c] *= light;
    }
    g.putImageData(pixels, 0, 0);
  });
  const turf = new T.Mesh(new T.PlaneGeometry(24, 24), surface({ map: grass }));
  turf.rotation.x = -Math.PI / 2;
  turf.receiveShadow = true;
  scene.add(turf);

  const sign = s.basic({ map: paint(1024, 256, (g, w, h) => {
    g.fillStyle = '#102334'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 10; i++) {
      g.fillStyle = i % 2 ? '#00dfdd' : '#ff5326';
      splat(g, i % 2 ? 60 : w - 60, rand() * h, 145, rand);
    }
    g.textAlign = 'center';
    g.fillStyle = '#fff8dd'; g.font = 'italic 1000 170px sans-serif';
    g.fillText('CASCADE', 506, 155, 730);
    g.fillStyle = '#dfff24'; g.font = 'bold 59px sans-serif';
    g.fillText('P A I N T   C L U B', 512, 226);
    for (const x of [188, 814]) g.fillRect(x - 44, 199, 108, 9);
  }) });
  const net = surface({ side: T.DoubleSide, alphaTest: 0.45, map: paint(256, 256, (g, w, h) => {
    g.strokeStyle = '#15222e'; g.lineWidth = 2;
    g.beginPath();
    for (let i = -w; i <= w; i += 32) {
      g.moveTo(i, 0); g.lineTo(i + h, h);
      g.moveTo(i, h); g.lineTo(i + h, 0);
    }
    g.stroke();
  }) });
  net.map.repeat.set(9, 2);
  for (let i = 0; i < 4; i++) group([0, 0, 0], i * tau / 4, () => {
    const team = i === 1 ? aqua : orange;
    panel([0, 1.94, -10.4], 20.8, 3.88, 0xffffff, net);
    box([0, 0.4, -10.4], [20.8, 0.8, 0.15], navy);
    box([0, 0.8, -10.4], [20.8, 0.075, 0.16], team);
    for (let j = -2; j < 2; j++) {
      const x = 5.2 * j;
      rod([x, 0, -10.4], [x, 4, -10.4], 0.075, navy);
      box([x + 2.6, 3.93, -10.4], [5.2, 0.1, 0.1], navy);
      for (let k = 0; k < 5; k++) box([x + 0.4 + k * 0.44, 0.41, -10.31], [0.24, 0.56, 0.03],
        j < 0 ? aqua : orange, s.matte, [0, 0, -0.48]);
    }
    if (i % 2 === 0) {
      for (const x of [-3, 3]) rod([x, 0, -9.95], [x, 5.6, -9.95], 0.095, navy);
      panel([0, 4.62, -9.72], 6.9, 1.72, 0xffffff, sign);
    }
    const height = x => 5.95 + 0.016 * x * x;
    for (let j = -10; j < 10; j++) {
      rod([j, height(j), -9.5], [j + 1, height(j + 1), -9.5], 0.018, navy);
      rod([j + 0.5, height(j + 0.5), -9.5], [j + 0.5, height(j + 0.5) - 0.65, -9.5],
        0.34, [aqua, lime, orange, 0xfffcea][(j + 12) % 4], s.matte, 0.003, 3);
    }
    const x = -9.5;
    rod([x, 0, x], [x, 7.9, x], 0.1, navy);
    box([x, 1, x], [0.5, 2, 0.5], team);
    group([x, 7.5, x], Math.PI / 4, () => {
      box([0, 0, 0], [2.45, 1.08, 0.25], navy);
      for (let a = -2; a <= 2; a++) for (const b of [-1, 1]) {
        box([a * 0.47, b * 0.25, 0.14], [0.39, 0.39, 0.08], lit(0xfff9cb, 4), glow);
      }
      s.haze([0, 0, 0.32], 5.8, 0xfff8c6, 0.45);
    });
  });
}
