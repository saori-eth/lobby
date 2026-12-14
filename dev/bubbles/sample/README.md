# A sample bubble folder

What the hosting bots of the dev world serve in their bubbles (`scripts/dev.sh`, setting
`MV_DEV_BUBBLE_DIR`). It is also the example to copy when writing a bubble by hand.

- `scene.json` lists the things in the bubble. Each names the file whose code draws it.
- The other files it names are served to visitors as they are. Nothing else is: this README is
  not named by the scene file, so no visitor ever sees it.

The format and every rule are in the module docs of `apps/bot/src/folder.rs`. The short of it:

- `position` is `[x, y, z]` in metres from the corner of the bubble's box with the lowest x and
  z, on the ground. The thing's own box stands on that point: half of `size` x and z to either
  side, `size` y up.
- `id` is the thing's name. Keep it when you edit the thing.
- `rotation` (a unit quaternion `[x, y, z, w]`), `scale`, `assets` and `params` may be left out.
- Paths use `/` and stay inside the folder. Every file named is a plain file: a symbolic link is
  not followed, wherever it points.
- A number in `params` keeps the form it is written in: `8` and `8.0` are different params.

A running host looks at the folder once a second and reads it again when the scene file or a
file it names has changed. If the folder does not load, the host keeps serving what it last
loaded and writes one line for each thing that is wrong, naming the file.

The dev world's bubbles are as small as 6 by 6 m and 3 m high, so everything here stays inside
that. A thing that reaches out of the bubble it is served in is cut off there by visitors.

Each module is one file that exports `build(mesh, entity)` and draws its thing through the mesh
writer it is handed. The four here are short and commented, and are the ones to copy: a slab
with a lit edge (`floor.js`), a prism that reads its params (`pillar.js`), a lamp that reads an
asset (`parts/lamp.js`) and a sign that is turned and scaled by the scene file (`parts/sign.js`).

What a module may rely on (the entry point, the frame, every drawing call, every limit, what a
failure looks like) is the contract, and it is printed by

    cargo run -p mv-bot -- validate --api

Check a folder before it is served, as every visitor will:

    cargo run -p mv-bot -- validate dev/bubbles/sample

It builds every entity with no browser and says what is wrong by file, line and entity. A running
host makes the same check on every load and keeps serving the last good scene when it fails.
