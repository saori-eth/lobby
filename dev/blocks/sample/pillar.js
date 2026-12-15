// A pillar: an upright prism on a plinth and under a capital, which fills a box of `size`. `sides`
// says how many sides the shaft has.
//
// main.js calls this four times, at four places: twice with 8 sides and twice with 4. Each call
// writes its own vertices into the one mesh of the block.
export function pillar(mesh, size, sides = 8) {
  const [w, h, d] = size;
  const stone = 0x8a8f98;
  const slab = { colour: stone, shade: 0.8 };
  const foot = Math.min(0.12, h / 10);

  mesh.box(0, foot / 2, 0, w, foot, d, slab);
  mesh.box(0, h - foot / 2, 0, w, foot, d, slab);

  // The shaft is a rod with flat sides. Its corners are `radius` from the middle, chosen so that
  // its sides are `reach` from it. push() turns it half a side, so that a side, not a corner,
  // faces each wall of the box. Every push() needs its pop().
  const reach = 0.4 * Math.min(w, d);
  const radius = reach / Math.cos(Math.PI / sides);
  mesh.push(0, 0, 0, Math.PI / sides);
  mesh.rod([0, foot, 0], [0, h - foot, 0], radius, stone, { sides, flat: true, cap: false });
  mesh.pop();
}
