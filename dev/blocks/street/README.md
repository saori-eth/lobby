# The street: the first home block of the dev world
A rainy Tokyo street corner, modelled from scratch in code. The folder is one program: `block.json`
names its four files and its box, which is 19 m wide, 24 m deep and 22 m high, and `main.js` is its
main file.

- The outside, for people who have not stepped in: `outside(mesh, block)`, which `main.js` exports
  from `outside.js`. It draws a dark silhouette of the corner into one mesh of 7,160 vertices, from
  the same numbers the inside is modelled with.
  `node dev/blocks/check-outside.mjs dev/blocks/street` draws it with Node and says what it measures.
- The inside, which a visitor is in once they have stepped through the wall: `init`, `enter`, `frame`
  and `leave` of `main.js`, with `scene.js` (the modelling) and `kernel.js` (the modelling kernel).
  `apps/web/scripts/look.mjs street` takes pictures of it.

The program runs behind the wall like every other program: in the worker of a sandboxed frame, with
no renderer. The visitor's page mirrors its scene and draws it. The page turns nothing: the block's
box is the program's frame, for the outside and the inside alike, with its origin in the middle of
the floor. The street's own box is 24 x 22 x 19 m, so the street turns itself inside the block's box
by three quarter turns: `TURN` in `main.js` for the inside, and the same number as `TURNS` in
`outside.js` for the outside.

Nothing at the top level of these files needs a canvas. `outside` is called before `init`, and at the
host there is no canvas at all, so every canvas and texture of the street is made in `init`. The host
also runs the program once as its host half, and there `init` and `frame` return at once
(`world.isHost`): the street shares nothing between its visitors.
