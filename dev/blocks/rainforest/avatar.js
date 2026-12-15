import * as T from 'three';
import { lit, paint } from './studio.js';

// A visitor-local kit. The hips, knees, helmet and shoulder rig each have
// their own pivot, with the individual pads batched in that pivot's space.
export function runner(s) {
  const { scene, ball, box, rod, ring, panel, metal, glow, surface } = s;
  const ink = 0x15192d, dark = 0x292f4b, white = 0xfff4da, acid = 0xdfff28;
  const team = [0x00ddd3, 0xff5317, 0xf42488, 0x8265ff][Math.floor(Math.random() * 4)];
  const number = String(1 + Math.floor(Math.random() * 98)).padStart(2, '0');
  const root = new T.Group();
  scene.add(root);
  s.flush();
  function joint(parent, x, y, z, draw) {
    const node = new T.Group();
    node.position.set(x, y, z);
    parent.add(node);
    draw();
    s.flush(node);
    for (const mesh of node.children) mesh.castShadow = !mesh.material.transparent;
    return node;
  }
  const shadow = joint(root, 0, 0, 0, () => s.shadow(0, 0, 1, 0.75));
  const torso = joint(root, 0, 0.83, 0, () => {
    ball([0, 0, 0], [0.205, 0.154, 0.145], ink);
    rod([0, 0, 0], [0, 0.47, 0], 0.163, team, undefined, 0.218, 16);
    ball([0, 0.45, 0], [0.255, 0.103, 0.195], team);
    rod([0, 0.005, 0], [0, 0.089, 0], 0.182, ink);
    rod([0, 0.09, 0], [0, 0.12, 0], 0.182, white);
    rod([0, 0.51, 0], [0, 0.63, 0], 0.14, ink);
    panel([0, 0.315, 0.206], 0.3, 0.245, white, surface({ transparent: true,
      map: paint(256, 192, g => {
        g.textAlign = 'center'; g.font = 'italic 1000 162px sans-serif'; g.lineWidth = 16;
        g.strokeStyle = '#121b32'; g.strokeText(number, 126, 153, 225);
        g.fillStyle = '#ffffff'; g.fillText(number, 126, 153, 225);
      }) }), [-0.11, 0, 0]);
    for (const side of [-1, 1]) {
      box([side * 0.163, 0.04, 0.084], [0.08, 0.14, 0.13], dark);
      box([side * 0.163, 0.065, 0.15], [0.081, 0.04, 0.01], acid);
      ball([side * 0.225, 0.414, 0], [0.108, 0.129, 0.127], team);
    }
  });
  const head = joint(torso, 0, 0.684, -0.023, () => {
    ball([0, 0, 0], [0.182, 0.19, 0.203], ink, metal);
    ball([0, 0.051, 0], [0.197, 0.176, 0.216], white);
    ball([0, 0.071, 0], [0.059, 0.161, 0.224], team);
    ball([0, 0.006, -0.107], [0.203, 0.109, 0.145], 0x124476, metal);
    ball([0, 0.046, -0.122], [0.194, 0.034, 0.136], 0x17fff2, glow);
    rod([0, -0.027, 0], [0, 0.038, 0], 0.21, ink, undefined, 0.21, 20);
    box([0, 0.006, 0.21], [0.104, 0.041, 0.009], acid, glow);
    for (const side of [-1, 1]) {
      ball([side * 0.177, -0.024, 0.005], [0.046, 0.094, 0.092], team);
      ball([side * 0.203, -0.024, 0.005], [0.03, 0.062, 0.064], dark);
    }
  });
  const legs = [-1, 1].map(side => {
    const thigh = joint(root, side * 0.115, 0.81, 0, () => {
      rod([0, 0, 0], [0, -0.355, 0], 0.113, dark, undefined, 0.085);
      rod([0, -0.18, 0], [0, -0.25, 0], 0.106, team);
      ball([0, -0.352, 0], [0.092, 0.105, 0.091], ink);
    });
    const shin = joint(thigh, 0, -0.35, 0, () => {
      rod([0, 0, 0], [0, -0.362, 0], 0.081, ink, undefined, 0.062);
      ball([0, -0.043, -0.056], [0.087, 0.12, 0.06], team);
      rod([0, -0.23, 0], [0, -0.266, 0], 0.076, white);
      ball([0, -0.348, -0.04], [0.093, 0.101, 0.139], dark);
      ball([0, -0.402, -0.046], [0.102, 0.059, 0.167], white);
      box([0, -0.39, 0.097], [0.112, 0.044, 0.038], acid);
    });
    return { side, thigh, shin };
  });
  const arms = joint(torso, 0, 0.43, 0, () => {
    for (const side of [-1, 1]) {
      const elbow = [side * 0.29, -0.217, -0.15], hand = side < 0 ? [0.03, -0.081, -0.49] : [0.31, -0.061, -0.31];
      rod([side * 0.23, 0, 0], elbow, 0.095, team, undefined, 0.074);
      ball(elbow, [0.09, 0.09, 0.093], ink);
      rod(elbow, hand, 0.075, white, undefined, 0.055);
      ball(hand, [0.082, 0.09, 0.098], ink);
    }
  });
  const launcher = joint(arms, 0.36, 0.124, 0, () => {
    // Candy-striped paint cartridge and a luminous bubble at the back.
    const band = (a, b, r, c, m) => rod([0, 0, a], [0, 0, b], r, c, m, r, 16);
    band(-0.83, 0.44, 0.138, white);
    band(-0.96, -0.68, 0.175, team);
    band(-0.87, -0.8, 0.178, ink);
    band(-0.38, 0.16, 0.147, ink);
    for (let j = 0; j < 5; j++) band(-0.31 + j * 0.09, -0.26 + j * 0.09, 0.15, acid);
    band(0.28, 0.5, 0.17, team);
    band(0.49, 0.55, 0.18, ink);
    ring([0, 0, 0.558], 0.127, 0.016, white);
    ball([0, 0, 0.552], [0.108, 0.108, 0.066], lit(acid, 1.6), glow);
    box([-0.165, -0.16, -0.48], [0.316, 0.061, 0.085], dark);
  });
  root.visible = false;
  let phase = 0;
  return {
    root,
    pose(at, yaw, pitch, dt, time, pace, strafing, jumping, kick) {
      phase += dt * pace * 2.55;
      const amount = Math.min(1, pace / 3);
      root.position.copy(at);
      root.rotation.y = yaw;
      shadow.position.y = -at.y;
      torso.position.y = 0.83 + Math.sin(time * 3) * 0.007 + amount * Math.abs(Math.sin(phase)) * 0.035;
      torso.rotation.set(-0.05 - amount * 0.11 + kick * 0.1, -0.24, -strafing * 0.12);
      head.rotation.set(pitch * 0.45, 0.24, 0);
      arms.rotation.set(pitch - torso.rotation.x, 0.24, 0);
      launcher.position.z = kick * 0.125;
      for (const { side, thigh, shin } of legs) {
        const step = side * Math.sin(phase) * amount;
        thigh.rotation.z = side * (0.155 - 0.09 * amount);
        thigh.rotation.x = jumping ? side * 0.38 + 0.34 : 0.15 + step * 0.67 + side * (1 - amount) * 0.18;
        shin.rotation.x = jumping ? -0.91 : -0.27 - Math.max(0, side * Math.cos(phase)) * amount * 0.85;
      }
    },
  };
}
