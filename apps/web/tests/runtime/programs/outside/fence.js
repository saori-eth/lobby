// The colours of the test program's outside, and the fence around it: flat pieces, a strip, and a
// shape made of single vertices.
export const COLOURS = { ground: 0x2c3540, wood: '#8a6a45', iron: [0.2, 0.22, 0.25], lamp: 0xffcc66 };

/** A fence around a ground that reaches `x` and `z` from the middle: a strip along each side, a gable over the gate and a marker in each corner. */
export function fence(mesh, x, z) {
  mesh.ribbon([[-x, 0.6, -z], [x, 0.6, -z], [x, 0.6, z], [-x, 0.6, z]], [0, 0.4, 0], COLOURS.wood);
  mesh.quad([-1, 0.2, z], [1, 0.2, z], [1, 2.2, z], [-1, 2.2, z], { colour: COLOURS.wood, shade: 0.8 });
  mesh.tri([-1, 2.2, z], [1, 2.2, z], [0, 3, z], COLOURS.wood);
  // A marker in each corner, written vertex by vertex: a pyramid of four sides.
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    mesh.push(sx * x, 0.2, sz * z);
    const top = mesh.add(0, 0.5, 0, 0, 1, 0, COLOURS.lamp);
    const foot = [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]].map(([px, pz]) => mesh.add(px, 0, pz, px, 0.3, pz, COLOURS.iron));
    for (let n = 0; n < 4; n += 1) mesh.triangle(top, foot[(n + 1) % 4], foot[n]);
    mesh.pop();
  }
}
