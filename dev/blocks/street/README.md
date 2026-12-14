# The street: the first home block of the dev world
A rainy Tokyo street corner, modelled from scratch in code. The folder holds two things.

- The exterior, for people who have not stepped in: `scene.json` and `exterior.js`, a dark silhouette
  under today's static contract (`mv-bot validate dev/blocks/street`). The street's own box is
  24 x 22 x 19 m; the scene file turns it by three quarter turns, so the block's box is 19 m wide,
  24 m deep and 22 m high (`MV_DEV_HOMES` in `scripts/dev.sh`).
- The interior: `program.js`, with `scene.js` (the modelling) and `kernel.js` (the modelling kernel).
  It exports `create(host)` and gives the page a scene to draw while a visitor is inside.

`program.js` is stage 1 of the interior: the page imports it straight from this folder, in development
builds and for this block only. In stage 2 a program runs in a sandboxed frame instead.
