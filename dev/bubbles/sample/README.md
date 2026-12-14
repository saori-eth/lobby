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

The modules are placeholders: what a module's code is handed, and how it draws, is not settled
yet. Each says so in a comment.
