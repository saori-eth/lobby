// A floor: a dark slab with a lit edge, which together fill a box of `size`.
//
// A drawing function is plain code: it takes the mesh writer and whatever it needs to know, and
// draws. Lengths are metres and +Y is up. This one draws around its own origin, the middle of the
// bottom of its box: main.js moves that origin to where the floor lies with mesh.push(). Nothing
// here is a fixed length but the width of the edge.
export function floor(mesh, size) {
  const [w, h, d] = size;
  const edge = 0.05;
  const lit = { colour: 0x2ec4b6, kind: 'glow' };

  // A box is given by its middle: this one stands on the ground, so its middle is h / 2 up.
  mesh.box(0, h / 2, 0, w - 2 * edge, h, d - 2 * edge, 0x1c2733);

  // The edge: two strips along x, and two along z between them.
  for (const side of [-1, 1]) {
    mesh.box(0, h / 2, (side * (d - edge)) / 2, w, h, edge, lit);
    mesh.box((side * (w - edge)) / 2, h / 2, 0, edge, h, d - 2 * edge, lit);
  }
}
