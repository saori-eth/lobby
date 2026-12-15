// A lamp: an iron post with a lit globe on top, in a box of `size`. `colour` names the globe's
// colour, which is looked up in ./palette.js.
//
// A file of a program imports another by its path from itself, starting with ./ or ../. Throwing an
// Error with a clear message is how a drawing function says it was asked for something it cannot
// draw: the check prints the message with the file and the line.
import { palette } from './palette.js';

export function lamp(mesh, size, colour) {
  const light = palette[colour];
  if (!light) throw new Error(`"${colour}" is not a colour of the palette, which has ${Object.keys(palette).join(', ')}`);

  const [w, h] = size;
  const globe = w / 3; // the globe's radius
  const neck = h - 2 * globe; // where the globe sits on the post
  const iron = 0x2a2d34;

  // A rod runs from one point to another. `top` is its radius at the far end.
  mesh.rod([0, 0, 0], [0, 0.06, 0], w / 4, iron, { sides: 12, top: w / 6 });
  mesh.rod([0, 0.06, 0], [0, neck - 0.05, 0], 0.035, iron, { cap: false });
  mesh.rod([0, neck - 0.05, 0], [0, neck + 0.03, 0], 0.035, iron, { top: globe / 2 });

  // 'glow' is unlit and bright. A sphere takes its middle, three half-sizes, a style, and how
  // many sides and rings it is made of.
  mesh.sphere(0, h - globe, 0, globe, globe, globe, { colour: light, kind: 'glow' }, 16, 10);
}
