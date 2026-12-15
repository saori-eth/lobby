// Stands in for engine/sandbox/materials.ts in tests/runtime/scene.mjs, which answers the page's request
// for that file with this one: the scene is tested alone, without the builder of node tables. A "table"
// here is one entry whose `s` names a function the test page registered, and that function builds the
// node with three's own TSL from what the scene provides.
export function buildNode(table, alive, use) {
  const make = globalThis.__tables?.[table[0]?.s];
  if (!make) throw new Error(`no stand-in table named ${table[0]?.s}`);
  return make(alive, use);
}
