// The colours a lamp's globe may have, each as [red, green, blue] from 0 to 1.
//
// Data that the outside of a block needs is a module like this one, imported by the code that
// reads it. `outside` is handed the mesh writer and the box and nothing else, so it cannot read a
// file of the folder that is not code: asset() belongs to 'mv', which is the inside's.
export const palette = {
  amber: [1.0, 0.75, 0.2],
  ice: [0.6, 0.85, 1.0],
};
