// A tower of the test program's outside: round pieces, a tube through cross-sections, a strut at
// an angle, and a lamp that glows.
import { COLOURS } from '../fence.js';

/** A tower `height` high around its own origin. `random` is the block's, for what differs from one tower to the next. */
export function tower(mesh, height, random) {
  const lean = (random() - 0.5) * 0.2;
  mesh.pushTurn(1, 0, 0, lean);
  mesh.loft(7, [[0, 0.6], [height * 0.5, 0.45, 0.5], [height, 0.3]], { colour: COLOURS.wood, shade: 0.9 });
  mesh.rod([0, height, 0], [0, height + 0.6, 0], 0.08, COLOURS.iron, { sides: 6 });
  mesh.beam([0, height * 0.6, 0], [0.9, height * 0.8, 0], 0.1, 0.1, COLOURS.iron);
  mesh.pushScale(1, 1 + random() * 0.5, 1);
  mesh.sphere(0.9, height * 0.8, 0, 0.18, 0.18, 0.18, { colour: COLOURS.lamp, kind: 'glow' }, 8, 5);
  mesh.pop();
  mesh.pop();
}
