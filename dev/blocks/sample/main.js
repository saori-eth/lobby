// The sample block: a floor, four pillars, a lamp and a sign. It is the example of a block with an
// outside and no inside: this file exports `outside` and nothing else, so a visitor who steps in
// sees what they saw from the street.
//
// `outside(mesh, block)` draws the whole block into one mesh. `mesh` is the mesh writer and
// `block.size` the block's box, here 6 x 3 x 6 m as block.json says. Lengths are metres, +Y is up,
// and the origin is the middle of the box's floor: the box reaches from -3 to 3 along x and z, and
// from 0 to 3 up. What reaches out of the box is refused.
//
// Each thing is drawn by a function of a file beside this one, around an origin of its own.
// mesh.push(x, y, z, yaw) moves that origin to where the thing stands and turns it, until the
// mesh.pop() that ends it.
import { floor } from './floor.js';
import { pillar } from './pillar.js';
import { lamp } from './parts/lamp.js';
import { sign } from './parts/sign.js';

export function outside(mesh, block) {
  // The floor lies in the middle of the box: 5 m square and 0.1 m thick.
  floor(mesh, [5, 0.1, 5]);

  // A pillar 2 m from the middle towards each corner. The two at the back (-z) have 8 sides, the
  // two at the front have 4.
  for (const [x, z, sides] of [[-2, -2, 8], [2, -2, 8], [-2, 2, 4], [2, 2, 4]]) {
    mesh.push(x, 0, z);
    pillar(mesh, [0.4, 2.5, 0.4], sides);
    mesh.pop();
  }

  // The lamp stands on the floor, which is 0.1 m high, in the middle.
  mesh.push(0, 0.1, 0);
  lamp(mesh, [0.6, 2, 0.6], 'amber');
  mesh.pop();

  // The sign stands near the back edge of the floor, turned an eighth of a turn to the left and
  // drawn at half size: it is modelled 2.4 m wide and 2 m high, and stands 1.2 m wide and 1 m high.
  mesh.push(0, 0.1, -1.8, Math.PI / 4);
  mesh.pushScale(0.5);
  sign(mesh, [2.4, 2, 2.4], 'sample');
  mesh.pop();
  mesh.pop();
}
