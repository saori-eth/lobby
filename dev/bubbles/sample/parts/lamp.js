// A lamp: a thin post with a lit globe on top. The entity's params name its colour
// ({"colour": "amber"}), which is looked up in this blueprint's one asset, parts/palette.json.
//
// PLACEHOLDER. How a module is called is not settled yet, and neither is how it reads an asset.
// It will be handed a mesh writer and will write its vertices through it, as an avatar's code
// does; nothing here pretends to know the rest. Until that is decided no client runs this file:
// a visitor fetches it and its asset, checks both against their names, and shows the entity's
// box in its place.
export {};
