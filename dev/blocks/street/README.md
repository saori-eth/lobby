# The street: the first home block of the dev world
A rainy Tokyo street corner, modelled from scratch in code. The folder holds two things.

- The outside, for people who have not stepped in: `scene.json` and `exterior.js`, a dark silhouette
  under today's static contract (`mv-bot validate dev/blocks/street`). The street's own box is
  24 x 22 x 19 m; the scene file turns it by three quarter turns, so the block's box is 19 m wide,
  24 m deep and 22 m high (`MV_DEV_HOMES` in `scripts/dev.sh`).
- The program, which draws the inside while a visitor is in the block: `main.js`, with `scene.js`
  (the modelling) and `kernel.js` (the modelling kernel). It exports `init`, `enter`, `frame` and
  `leave`.

The program runs behind the wall like every other program: in the worker of a sandboxed frame, with
no renderer. The visitor's page mirrors its scene and draws it. The page turns nothing: the block's
box is the program's frame, and the street turns itself inside it by three quarter turns (`main.js`),
the same number `scene.json` gives the outside as `params.turns`.
