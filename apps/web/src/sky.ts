// The exterior sky is made once, in display colours. Longitude wraps, so looking around
// doesn't move the stars or the distant ridges. Only the upper hemisphere needs painting.
import * as THREE from 'three';

export function makeSky(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  const w = canvas.width = 4096;
  const h = canvas.height = w / 4;
  const g = canvas.getContext('2d')!;
  let seed = 117;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const tau = 2 * Math.PI;
  const sky = g.createLinearGradient(0, 0, 0, h);
  for (const [t, color] of [
    [0, '#050617'], [0.48, '#0a0e2a'], [0.75, '#162058'], [0.9, '#523d89'],
    [0.958, '#d479a0'], [1, '#ffb993'],
  ] as const) sky.addColorStop(t, color);
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);

  function glow(x: number, y: number, r: number, color: string) {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, color);
    grad.addColorStop(1, color.slice(0, 7) + '00');
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }

  // Thin curtains of light. Use periodic offsets to keep the two ends of the panorama joined.
  g.globalCompositeOperation = 'lighter';
  for (let x = 0; x < w; x++) {
    const a = tau * x / w;
    const fold = Math.sin(a * 7 + Math.sin(a * 12)) * 31 + Math.cos(a * 24) * 8;
    const y = 792 + Math.sin(4 * a) * 131 + fold;
    const ribbon = g.createLinearGradient(0, y - 320, 0, y + 30);
    ribbon.addColorStop(0, '#3744fb00');
    ribbon.addColorStop(0.72, '#396bfa42');
    ribbon.addColorStop(0.89, '#16efd26c');
    ribbon.addColorStop(1, '#27fafa00');
    g.globalAlpha = (0.48 + 0.38 * Math.sin(3 * a + 1)) * (0.75 + random() * 0.25);
    g.fillStyle = ribbon;
    g.fillRect(x, y - 320, 1, 350);
  }
  g.globalAlpha = 1;
  for (let i = 0; i < 7800; i++) {
    const x = random() * w, y = h * Math.acos(random()) / (Math.PI / 2);
    const r = 0.26 + random() ** 6 * 0.99;
    g.globalAlpha = Math.min(1, (h - y) / 250) * (0.32 + random() * 0.65);
    g.fillStyle = i % 3 ? '#accfff' : '#ffe7da';
    g.beginPath();
    g.arc(x, y, r, 0, tau);
    g.fill();
    if (r > 1.17) {
      glow(x, y, 6, '#85adff5a');
      g.fillRect(x - 0.34, y - 3.7, 0.68, 7.4);
      g.fillRect(x - 2.8, y - 0.34, 5.6, 0.68);
    }
  }
  g.globalAlpha = 1;

  // The near half of each ring passes in front of the planet, the far half behind.
  function planet(x: number, y: number, r: number, rings: boolean) {
    g.save();
    g.translate(x, y);
    g.scale(1 / Math.cos((h - y) * tau / w), 1);
    g.rotate(-0.31);
    glow(0, 0, r * 2.5, '#776aff66');
    glow(0, -r * 0.3, r * 1.47, '#67dfff88');
    const arc = (start: number) => {
      if (!rings) return;
      for (const [radius, width, alpha] of [[1.56, 0.03, 0.49], [1.7, 0.115, 0.31], [1.85, 0.08, 0.64], [2.09, 0.012, 0.45]]) {
        g.lineWidth = width * r;
        g.strokeStyle = '#c5cdff';
        g.globalAlpha = alpha;
        g.beginPath();
        g.ellipse(0, 0, radius * r, 0.16 * radius * r, 0, start, start + Math.PI);
        g.stroke();
      }
      g.globalAlpha = 1;
    };
    arc(Math.PI);
    g.globalCompositeOperation = 'source-over';
    const sphere = g.createRadialGradient(0.34 * r, 0.37 * r, r * 0.29, 0.1 * r, 0.15 * r, 1.18 * r);
    sphere.addColorStop(0, '#19163d');
    sphere.addColorStop(0.58, '#393a85');
    sphere.addColorStop(0.86, '#638bef');
    sphere.addColorStop(1, '#c6faff');
    g.beginPath();
    g.arc(0, 0, r, 0, tau);
    g.fillStyle = sphere;
    g.fill();
    g.save();
    g.clip();
    for (let j = 0; j < 150; j++) {
      const offset = (random() * 2 - 1) * r;
      g.strokeStyle = j % 2 ? '#bcfaff11' : '#15123517';
      g.lineWidth = random() * 2;
      g.beginPath();
      g.moveTo(-r, offset);
      g.quadraticCurveTo(0, offset + 0.41 * r, r, offset);
      g.stroke();
    }
    g.restore();
    g.globalCompositeOperation = 'lighter';
    arc(0);
    g.restore();
  }
  planet(779, 797, 90, true);
  planet(3059, 836, 52, false);
  planet(3182, 783, 13, false);

  g.globalCompositeOperation = 'source-over';
  for (let layer = 0; layer < 3; layer++) {
    const base = h - 46 + layer * 17;
    const gradient = g.createLinearGradient(0, base - 58, 0, h);
    gradient.addColorStop(0, ['#71467c', '#392e65', '#151a3c'][layer]);
    gradient.addColorStop(1, ['#d57796', '#725988', '#364476'][layer]);
    g.fillStyle = gradient;
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x <= w; x += 2) {
      const a = x * tau / w;
      let y = base;
      for (let j = 0; j < 7; j++) {
        y += Math.sin(a * ((13 + layer) * 2 ** j + 3) + 7 * layer + j) * (20 - layer * 6) / 1.61 ** j;
      }
      g.lineTo(x, y);
    }
    g.lineTo(w, h);
    g.fill();
  }
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  return map;
}
