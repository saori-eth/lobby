// A floor: a dark slab with a lit edge, which together fill the entity's box.
//
// build() is called with a mesh writer and what scene.json says of the entity. Lengths are
// metres, +Y is up, and the origin is the middle of the bottom of the entity's box. entity.size
// is that box, so nothing here is a fixed length but the width of the edge.
export function build(mesh, entity) {
  const [w, h, d] = entity.size;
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
