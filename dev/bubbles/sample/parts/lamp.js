// A lamp: an iron post with a lit globe on top. The entity's params name the globe's colour
// ({"colour": "amber"}), which is looked up in this blueprint's one asset, parts/palette.json.
//
// entity.assets are the files scene.json lists for the entity, in that order. Throwing an Error
// with a clear message is how a module says its params are wrong: `mv-bot validate` prints it.
export function build(mesh, entity) {
  const palette = entity.assets[0].json();
  const light = palette[entity.params?.colour];
  if (!light) throw new Error(`params.colour is not a colour of the palette, which has ${Object.keys(palette).join(', ')}`);

  const [w, h] = entity.size;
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
