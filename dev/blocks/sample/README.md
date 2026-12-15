# A sample block folder

The smallest kind of block there is: a program that draws an outside and has no inside, out of
small drawing functions in files of their own. (The folder to copy for a new block is `../starter`.)

A block is one program, served from a folder. This folder holds:

- `block.json`, which says how large the block's box is (6 x 3 x 6 m), which file is the main
  file, and every file of the program. Only `block.json` and the files it names are read and
  served: this README is not named, so no visitor ever sees it.
- `main.js`, the main file. It exports `outside(mesh, block)`, which draws everything a passer-by
  sees into one mesh: a floor, four pillars, a lamp and a sign.
- `floor.js`, `pillar.js`, `parts/lamp.js` and `parts/sign.js`, one drawing function each. They are
  short and commented, and are the ones to copy: a slab with a lit edge, a prism that is told how
  many sides it has, a lamp that looks its colour up in a table, and a sign that is turned and
  scaled where it is placed.
- `parts/palette.js`, the lamp's colours as a module that exports one object.

The short of the rules:

- Lengths are metres and +Y is up. The origin is the middle of the floor of the block's box, so
  this box reaches from -3 to 3 along x and z and from 0 to 3 up. A mesh that reaches out of the
  box is refused whole.
- `outside` is handed the mesh writer and `{ size, random() }` and nothing else. It must draw the
  same mesh every time and on every machine, so it uses `block.random()` and never
  `Math.random()` or a clock.
- A thing is drawn by a plain function around an origin of its own, and placed between
  `mesh.push(x, y, z, yaw)` and `mesh.pop()`. `mesh.pushScale()` and `mesh.pushTurn()` scale and
  turn the same way.
- Data that the outside needs is a module, like `parts/palette.js`. This folder used to hold
  `parts/palette.json`, read as an asset; an outside cannot read a file that is not code, because
  `asset()` belongs to the module `mv`, which is for the inside of a block.
- A file imports another by its path from itself, starting with `./` or `../`, and every file is
  named in `block.json`. Paths use `/` and stay inside the folder. Every file named is a plain
  file: a symbolic link is not followed, wherever it points.

A block with an inside exports `init`, `enter`, `frame` and `leave` from the same main file as
well: the five home blocks beside this folder do, and `plate` is the short example of an inside
whose visitors change something for each other through the program's host half. Everything a
program may rely on (the exports, the frame, every drawing call, the inside's scene, every limit,
what a failure looks like) is the contract, `engine/program.d.ts`.

Check the folder's outside before it is served:

    node dev/blocks/check-outside.mjs dev/blocks/sample

It loads the program with Node, calls `outside`, and prints the vertices, the triangles and how
far the mesh reaches (961 vertices and 712 triangles here), or what is wrong by file and line. It
is a development check: it runs the folder's code with the rights of whoever runs it, which the
check a host makes before serving does not. `node --test dev/blocks/tests/dev-blocks.test.mjs`
holds every folder here to its counts.
