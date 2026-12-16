# Walking the four scenes

From the root of the checkout, run `pnpm --dir apps/web install --frozen-lockfile` once.
Then run `python3 -m http.server 8858 --bind 127.0.0.1` and open
[the preview](http://127.0.0.1:8858/dev/blocks/preview.html).
Drag to look, use WASD to walk and press H to hide the controls. Each scene has three views
and optional sound. The preview uses the local Three.js installation and needs no running world.

| Folder | Size in metres (x, y, z) | First view | Outside: vertices, triangles |
| --- | --- | --- | --- |
| rainforest | 20, 22, 20 | Paintball field facing the falls | 33,808 and 25,036 |
| penthouse | 16, 6, 12 | Lounge facing Midtown | 11,978 and 7,352 |
| rave | 18, 8, 24 | Dance floor facing the booth | 24,928 and 19,984 |
| mulholland | 24, 14, 16 | Turnout at sunset | 27,631 and 19,836 |

Each folder is one program. Its `block.json` says how large its box is and names its files, and its
`main.js` exports both halves of the block:

- `outside(mesh, block)`, from `outside.js`: what a passer-by sees, one mesh drawn with the mesh
  writer. Run `node dev/blocks/check-outside.mjs dev/blocks/rave`, for example, to draw it with Node
  and see what it measures. The check is for development: it runs the folder's code with your rights.
- `init`, `enter`, `frame` and `leave`: the inside, made by `sandbox.js` around the scene's model
  (`scene.js`). In the world it runs behind the wall, in the worker of a sandboxed frame, with the
  page mirroring its scene. To look at one inside without the world, open
  `runtime-check.html?program=rave` on the web dev server, or let `apps/web/scripts/look.mjs rave`
  take a picture of it. The box comes from `block.json`.
  In mulholland `main.js` puts `capybara.js` beside that: whoever steps in is a capybara, which the
  program walks for them until they take themselves back. The others inside see a capybara where they are
  in either case, in the air too if they fly. That takes the block's host half, which keeps who sits: at a host
  that runs none (`--no-host-half`) the others are the page's ghosts. The preview shows the scene without
  the animals.

The contract both halves are written against is `engine/program.d.ts`.

One file of each folder is not part of its program and is not named in its `block.json`:
`program.js`, with which the preview draws the same model, using the preview's own renderer
(`lib/interior.js`). The world's page never loads either file.

`sandbox.js`, `studio.js` and `sound.js` are shared by the scenes. Their masters are in `lib/`, and
each folder holds a plain copy, because a program's files are plain files of its own folder and a
link is refused. Change a master and copy it over the copies:
`node --test dev/blocks/tests/dev-blocks.test.mjs` fails while a copy differs from its master, and
also holds each outside to the counts of the table above. All entries face −Z from the middle of the
+Z edge. Assigning a hosted identity to a scene is separate from previewing it.

## Playing Cascade Paint Club

On the web dev server, open `runtime-check.html?program=rainforest&play&eye=-0.71,1.6,6,0,0,62`.
The optional `play` flag follows the block's camera and passes input to the program. Click once to capture
the mouse. Use WASD to move, Shift to run and Space to jump. Click or press F for a paint rocket.
Right-click or press Q for a smaller shot. R restores the field. Damage is local to each visitor.
The perimeter and forest are scenery. The 21 walls, drums and crates can all be broken apart.

Run `node --test dev/blocks/tests/rainforest.test.mjs` after installing the workspace dependencies
to check sight lines, movement through damaged cover, collapse and reset.

`node --test dev/blocks/tests/mulholland.test.mjs` holds the shapes that stop the capybara and its camera to
what Mulholland's scene draws, and the animals of the others to what they do. Run it after moving anything
solid there. `node apps/web/tests/page.mjs capybaras` has two browsers see each other there.
