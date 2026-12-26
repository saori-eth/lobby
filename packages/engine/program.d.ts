/**
 * THE CONTRACT between a block's program and the world that runs it. This file is the only place it
 * is written. `mv-host --api` prints it, and `mv-host validate <folder>` holds a folder to it.
 *
 * It is written for whoever writes a block, which is usually an agent that has never seen the code
 * of the world. Everything a block is made of is code: there are no model files, no image files
 * and no sound files to load. Shapes are drawn by calls, textures are painted on a canvas, and
 * sound is computed as samples.
 *
 * See the Block API index at the top of the builder's AGENTS.md for the tags in this file.
 *
 * api/start
 * WHAT A BLOCK IS
 *
 * A block is a box of ground that one person holds, and what is in it is ONE PROGRAM, served from
 * a folder on that person's computer. The program has two halves, and both are exports of its main
 * file:
 *
 * - `outside(mesh, block)` draws what everybody sees who walks past: one mesh, drawn once.
 * - `init(block)`, `enter()`, `frame(f)` and `leave()` are the inside: a whole scene of the
 *   program's own, with its own lights, sky, fog and sound, which a visitor is in once they have
 *   stepped through the wall of the box. While they are inside, the block is the world.
 *
 * A program may have either half or both. One with neither is a failure (`no-program`).
 *
 * A program with an inside runs in more than one place: once at every visitor, where it draws, and
 * once at the block's host, where it draws nothing and is what the visitors' copies talk to. THE
 * OTHER END OF THE BLOCK says how the copies speak, and what the one at the host is given.
 *
 * THE FOLDER AND block.json
 *
 * A folder holds a file named block.json and the files it names:
 *
 *     { "api": 2, "size": [6, 4, 6], "main": "main.js", "files": ["lantern.js", "main.js"] }
 *
 * - `api` is the version of this contract the program is written for, which is 2 here. The host tells
 *   the author of an older one what to read (docs/versions.md), and refuses one newer than itself.
 *   Without it nobody can tell, and the host says so.
 * - `size` is needed: the box the program is written for, along x, y (up) and z, in whole metres.
 *   Each side is at least 1; x and z are at most 232 and y at most 500. Any block may be 64 high;
 *   above that, y is at most 10 times the longer of x and z, so a block 30 wide may be 300 high. In the
 *   four districts around the start of the world, x and z are at most 60. The host claims exactly this
 *   box, and a visitor draws and runs nothing of a program while the block's box is another.
 * - `main` is the file that is run. It is "main.js" if left out.
 * - `files` is every file of the program, the main file among them. It is the main file alone if
 *   left out. Files are named, not found by following imports, because a file read with `asset()`
 *   is not imported by anything.
 * - `sleeps`, if it is `true`, has the host stop the program's copy at the host while nobody is at
 *   the block, and start it when somebody comes (THE OTHER END OF THE BLOCK). It costs the host
 *   some 40 MB of memory and a share of its processor day and night otherwise. Leave it out for a
 *   block in which something goes on by itself. A host from before `sleeps` refuses the folder.
 * - Any other member is an error, named in the message. So is a file named twice.
 * - A path uses `/`, starts in the folder and stays in it: no `\`, no `:`, no leading `/`, no
 *   empty part, no `.` and no `..`. It is at most 128 bytes of UTF-8.
 * - Every file named is a plain file inside the folder. A symbolic link is refused wherever it
 *   leads: put a copy in its place.
 * - Only block.json and the files it names are read and served. A README or a file of notes in the
 *   folder is seen by nobody.
 *
 * A file of the program is an ES module. It may import
 *
 * - `'three'`, `'three/tsl'` and `'mv'`, which are described below, and
 * - the program's own files, by a path from the importing file that starts with `./` or `../../`.
 *
 * Anything else is the failure `import-unknown`: there is no network to fetch a module from. A
 * path that leads to no file of `files` is `file-missing`. Files may not import each other in a
 * circle (`import-cycle`). `import()` with a computed name and `import.meta` do not work. The
 * static imports are found by reading the text, so write them plainly, as `import ... from '...'`
 * and `export ... from '...'`.
 *
 * THE BOX AND THE ONE FRAME
 *
 * Both halves of a program draw in one frame, the block's box:
 *
 * - Lengths are metres. +Y is up. The axes are the world's and never turn.
 * - The origin is the MIDDLE OF THE FLOOR of the box. So the box reaches from -size[0]/2 to
 *   +size[0]/2 along x, from 0 to size[1] along y, and from -size[2]/2 to +size[2]/2 along z.
 * - A thing drawn at one place by `outside` and at the same place by the inside stands in the
 *   same spot seen from the street and from within.
 * - People walk on the ground, which is the floor of the box at y = 0, and on what the inside draws:
 *   EVERYTHING DRAWN IS SOLID to them but what says `userData.passable = true` (PHYSICS). So the floor,
 *   the stairs and the furniture are drawn where they stand, and the long grass, the water and the
 *   curtain of beads say that they are passable. A program may hold them instead (HOLDING THE
 *   VISITOR). The walls of the box stop them too, but only from the street and only until the inside
 *   is ready (THE LIFE OF A PROGRAM), unless the program makes them solid (ENTRY AND EXIT).
 * - THE TOP OF THE BOX IS AS ITS WALLS: open while they are, so people fly and fall in and out through
 *   it, and a roof to stand on while they are not. A visitor is in, and sees the inside, once their
 *   head is under it. In a box less than 3.3 m high they are in up to that height, so that nobody jumps
 *   out of it. The host half and the other visitors go by the feet, and so have somebody in the box
 *   about a person's height sooner (Who is inside).
 *
 * The outside must stay inside the box: an outside with any shape that reaches out of it is refused whole
 * (`mesh-outside`). Keep what touches a wall a centimetre inside it. The inside is drawn only for
 * a visitor who is in the box, and may reach as far as it likes: a sky, a far ridge, a city.
 *
 * THE MAIN FILE AND ITS EXPORTS
 *
 *     export function outside(mesh, block) { ... }   // optional; mesh: MeshWriter, block: OutsideBlock
 *     export function init(block) { ... }            // optional, may be async; block: Block
 *     export function enter() { ... }                // optional
 *     export function frame(f) { ... }               // optional; f: Frame
 *     export function leave() { ... }                // optional
 *
 * Other exports are ignored. Without `init` the block has no inside, and `enter`, `frame` and
 * `leave` are never called. The exports may come from other files of the program, as in
 * `export { outside } from './outside.js';`.
 *
 * THE LIFE OF A PROGRAM
 *
 * At a visitor, a program runs in a sandbox of its own: a worker thread behind a wall, with no
 * network, no storage, no document and no graphics device. What it makes crosses to the visitor's
 * page as data, is checked there, and is drawn by the page. One start goes like this:
 *
 * 1. From the street the page can show the node's exterior drawing. When the visitor's feet
 *    come within 1 m of the block's box, the page asks to visit, fetches the program's files
 *    from the host and verifies them against the name of the program's version.
 * 2. When a sandbox starts, it loads every file reachable from the main file, dependencies
 *    first. CODE AT THE TOP LEVEL OF A FILE RUNS NOW, once per sandbox.
 * 3. If the main file exports `outside`, the sandbox calls `outside(mesh, block)` before
 *    `init`, even if the page already has a checked mesh for this version. The page may
 *    also run a separate sandbox just to make the outside while the inside waits.
 * 4. If the browser supports WebGPU and the main file exports `init`, the page starts the
 *    inside when the visitor is in the box or within 1 m and stopped or heading in. It calls
 *    `init(block)` once and awaits it. What `init` adds to `scene` of 'mv' is the inside.
 *    The page gets it ready to draw, which may take seconds. `flush()` sends what is there
 *    so far, so that this work starts before `init` returns. An `init` that has not returned
 *    after 60 seconds is given up. The wall stops the visitor until the inside is ready
 *    and the page says that the block is loading. Keep first entry quick. A program
 *    without `init` opens as soon as the page knows it has no inside.
 * 5. The moment the visitor passes a wall of the box, `enter()` is called. From then on
 *    `frame(f)` is called once for each picture, and what changed in the scene is drawn. While
 *    their tab is hidden it is called 20 times a second and nothing is drawn. When they step out, `leave()` is called and the calls to `frame` stop. They may step in again.
 * 6. Leaving the 1 m zone cancels unfinished startup. The page ends the visit beyond 4 m
 *    and can keep one finished inside for five more seconds. Starting another replaces it.
 *
 * The page gives a program no world identity, name or network address. A visitor can explicitly
 * share a public wallet address (WALLETS below). The program is never told where a
 * visitor is or what they press while they are outside the box.
 *
 * At the host, the folder is checked before it is served and again whenever a file of it changes:
 * the files are loaded and `outside` is called, as in steps 2 and 3, in a process with no rights,
 * and the mesh is held to the same rule a visitor holds it to. If the check fails, the host keeps
 * serving the last version that passed and says what is wrong (`mv-host status <folder>`). The
 * check calls `outside` and nothing else of the program, and so does `mv-host validate`.
 *
 * A version that passed and has an `init` is then run at the host once more, for as long as it is
 * served, as the program's HOST HALF: there `init` and `frame` ARE called, with no canvas and
 * nothing to draw with (THE OTHER END OF THE BLOCK). So nobody has looked at an inside before it is
 * served. Its author looks at it in a browser: `apps/web/scripts/look.mjs <folder>` of the world's
 * repository runs the program behind the wall, steps in and takes pictures. It runs the folder
 * with no host, so the copy it shows is one that nobody welcomes.
 *
 * A change to any file, or to `size`, is a new version of the program. A visitor who is there
 * sees the old outside until the new one is drawn, and the inside starts again. Whoever is in the
 * box stays where they are, sees the world meanwhile and may walk out. Nobody else comes in until the
 * new inside is ready.
 *
 * api/outside
 * THE OUTSIDE
 *
 * The host checks `outside` before serving the folder and publishes a compact drawing to
 * the node. A visitor's browser can also run `outside` and keep the checked mesh under the
 * name of the program's version. Every call must produce the same mesh for that version.
 *
 * - `outside` is handed the mesh writer and `{ size, random() }` and nothing else. What it draws
 *   must depend on NOTHING BUT THE PROGRAM'S FILES AND THE BOX. No `Math.random()`, no `Date`, no
 *   `performance.now()`, nothing kept from an earlier call. `block.random()` is the chance it has:
 *   a row of numbers that is the same on every machine for one version of the program, and
 *   another for another version.
 * - It runs in one go and returns nothing. Returning a promise is the failure `async`.
 * - It has no canvas, no renderer, no clock worth trusting and no network. `'three'`,
 *   `'three/tsl'` and `'mv'` are loaded before it runs, since one main file holds both halves,
 *   and what they give that is plain code may be made at the top level of a file: a `Vector3`, a
 *   `Color`, a `uniform`. But `outside` draws with the mesh writer and with nothing of these:
 *   `scene` is not looked at before `init`, and data that `outside` needs is a module it imports
 *   (a file that exports an object), not a file read with `asset()`.
 * - CODE AT THE TOP LEVEL of the main file and of everything it imports runs before `outside`, on
 *   the same clock, at every visitor and at the host. Keep it to tables and definitions, and
 *   what is shared (SHARED THINGS). Canvases, the textures drawn on them, geometries and sounds are
 *   made in `init`, not at the top level: a canvas made at the top level fails the host's check,
 *   which has none. And they are made in a visitor's copy only, after
 *   `if (world.isHost) return ...`: the host half has no canvas either.
 * - The time from the start of loading the files to the finished mesh is limited: 4,000 ms at a
 *   visitor and 500 ms at the host. A timeout ends the sandbox with the failure `clock`.
 * - `init` must not rely on `outside` having run: for a version whose mesh the browser already
 *   holds, `outside` is not called again.
 * - The full exterior fits in one mesh of at most 4,096 shapes, 131,072 vertices and 65,536 triangles.
 *   The host and visitor check every shape against the box and recompute the full costs.
 *   A refused drawing cannot be served. The visitor can still enter if its own drawing failed.
 * - The compressed exterior, with what its walls are painted with, must fit in 16,384 bytes, which is
 *   about 1,500 shapes that all differ, or 4,096 that repeat as storeys do. A larger drawing fails the host check.
 *   Nodes can share the full exterior before a visit. Check the size
 *   with mv-host validate. A failed edit leaves the last working version live.
 *
 * DRAWING WITH THE MESH WRITER
 *
 * Compose solids using `box`, `beam`, `cylinder`, `ellipsoid` and `extrusion`. Give each
 * a 24-bit colour and an optional finish. Glass reflects the sky and is opaque. Emissive
 * surfaces have bounded brightness. Windows use the colour for the lit rooms. The engine
 * chooses tessellation and may simplify the drawing at a distance. A box can be a stack of lit
 * rooms (OPEN ROOMS). Put the character of
 * a place in its largest shapes. Give the inside its own geometry and materials.
 *
 * The street lights the drawing by itself, at night, from the same solids: the moon and its
 * shadows, and the light of what shines. Emissive shapes and lit windows throw their colour on
 * the ground, on the walls beside them and on the neighbours, and are mirrored where the ground is wet.
 * A sign over the door lights the doorway. So draw the lamp or the sign, and not the light around
 * it. Large pale walls take the light best. A post or a bar that stands alone and is less than
 * half a metre wide casts no shadow. There is nothing to call or to set.
 *
 * Coordinates and dimensions round to the nearest 1/256 metre, and in a block more than 127 m
 * high its heights to the nearest 1/64. Leave a little space at
 * the edges. For a box resting exactly on the floor, use a height in steps of 1/128 metre (1/32 in
 * such a tall block) and half that for its centre. A failed drawing call spoils the drawing even if caught.
 * The writer belongs to one call of `outside`. Do not keep it.
 *
 * OPEN ROOMS
 *
 * A box with the finish `'rooms'` is a stack of rooms that are open to the street behind a pane: lit
 * places with small houses, stairs, landings, tanks and plants in them, and some closed walls in between.
 * One looks into them from wherever one stands, and into a room at a corner from both sides. The page makes
 * them up by itself, so a tower of a thousand rooms is one shape.
 *
 *     mesh.box(0, 28, 0, 24, 56, 16, 0xffffff, 'rooms').box(10, 38.5, 0, 20, 7, 8, 0xffffff, 'rooms');
 *
 * - A room is about 8 m wide, 7 m high and 8 m deep. As many whole ones as fit best go into the box, so give
 *   it sides that are multiples of that, or another size for one odd room.
 * - White (0xffffff) rooms go with the light of the city, which passes through all colours in 12 seconds, room
 *   by room, and is the same for all who look. Any other colour is the light that they keep.
 * - Only `box` can have it, and a sheet cannot. What is in a room hangs on where in the world it is, and cannot be
 *   chosen. The top of the box is a plain dark roof: put tanks, huts and rails there with shapes.
 * - Keep two such boxes out of the same plane where they overlap, as with any two shapes.
 *
 * WHAT MOVES
 *
 * Wheels, cranes, lifts, signs that turn and lights that run move by themselves on the street, all the time and for
 * all who look at the same moment, whether anybody is at home or not. Say once how something moves, with `mesh.motion(...)`,
 * and draw what moves so in `mesh.moving(...)`:
 *
 *     const turns = mesh.motion({ seconds: 60, around: [0, 30, 0], at: (t) => ({ turn: [0, 0, 360 * t] }) });
 *     mesh.moving(turns, (mesh) => mesh.cylinder([0, 30, -1], [0, 30, 1], 24, 24, 0xc9d0d4, 'metal'));
 *     // Cabins that stay upright: one motion, and each so much later than the one before.
 *     const goes = mesh.motion({ seconds: 60, at: (t) => ({ move: [24 * Math.sin(2 * Math.PI * t), 24 * Math.cos(2 * Math.PI * t), 0] }) });
 *     for (let n = 0; n < 12; n++) mesh.moving(goes, (mesh) => mesh.box(0, 28, 0, 3, 3, 3, 0xffb45a, 'rooms'), { delay: 5 * n });
 *     // Lights that run.
 *     const runs = mesh.motion({ seconds: 1.2, at: (t) => ({ glow: Math.max(0.05, 1 - 3 * t) }) });
 *     for (let n = 0; n < 6; n++) mesh.moving(runs, (mesh) => { for (let i = n; i < 36; i += 6) mesh.box(i - 18, 5, 9, 0.3, 0.3, 0.3, 0xfff0c8, 'emissive'); }, { delay: 0.2 * n });
 *
 * - `at` is asked for `keys` poses while the outside is drawn, at `t` from 0 to 1, and never again. A smooth curve goes through them,
 *   and two that are the same are a rest, in which it stands still. With `blend: 'straight'` it goes straight from key to key,
 *   and with `'step'` it stays in each until the next.
 * - A pose has any of `move` in metres, `turn` in degrees around x, then y, then z, `scale`, and `glow`, how bright it is from 0 to 1 of
 *   what was drawn. It is what happens to the shapes from where they are drawn. They turn and grow around `around`, which a
 *   group can have of its own.
 * - It goes over and over. If `at(1)` is not as `at(0)` it is back at once at its beginning. A wheel counts on to 360 degrees.
 *   From one key to the next it turns by at most 100 degrees, so three times round take 12 keys or more.
 * - Every shape must stay inside the box ON ALL OF ITS WAY, not only where it is drawn, or the outside is refused.
 * - Nothing may flash more than 3 times a second, since that can give people a seizure who only came by: a motion in which `glow`, or a
 *   `scale` that goes to nothing, comes back more often is refused. Do not get around it with many that take turns in one place.
 * - At most 512 shapes of an outside move, all groups together. Let what stands still be outside of `moving`.
 * - What moves with something else that moves is worked out in one motion: there is no `moving` inside `moving`.
 * - It is mirrored in the street, but it throws no shadow and no light on what is around it, since the light of the street
 *   stands still. A lamp that stays in its place and blinks lights the street as it does on the whole. Its thin parts are
 *   seen from as far as thin parts that stand still, so make the mast of a crane as solid as its load. The preview of
 *   a block that is not loaded yet does not have it.
 * - A motion of 16 keys takes some 60 to 200 of the 16,384 bytes, and each group 10 to 14 more. Give many groups
 *   the same motion, with a `delay` each.
 *
 * PAINTED WALLS
 *
 * Bricks, joints, frames of windows, a sign with letters: paint what is flat and leave the shapes for
 * what stands out. `mesh.sheet(...)` makes a sheet, so many metres wide and high, and what it returns
 * is given to a shape in place of a finish. It goes over the upright sides of the shape again and
 * again like wallpaper, or with `once` one time over each side. Tops and undersides stay plain.
 *
 *     const brick = mesh.sheet({ size: [2.4, 1.2], color: '#7a4436', paint: [
 *       { ribs: [30, 2, 90], color: '#c9b8a0', raise: -1 },
 *     ] });
 *     const panes = mesh.sheet({ size: [3, 3], far: 'windows', color: '#2c363b', finish: 'metal', paint: [
 *       { area: [[20, 60], [130, 60], [130, 250], [20, 250]], color: '#ffffff', finish: 'glow' },
 *     ] });
 *     mesh.box(0, 15, 0, 20, 30, 20, 0x7a4436, brick).box(0, 15, 10, 12, 27, 0.2, 0xffd9a0, panes);
 *
 * - `size` is in metres, each side from 0.1 to 25. `color` is what is under the strokes, and `finish`
 *   what that is made of (paint if left out). What has the finish `glow` is light.
 * - `paint` is a list of strokes, each over the ones before it (`SheetStroke`), in centimetres from the
 *   lower left corner of the sheet, seen from the street. What `raise` lifts or sinks catches the light.
 * - From some 170 m away the paint is not seen: there the shape has its own colour, and is made of
 *   what `far` says, a finish as any shape has (matte if left out). So give the shape the colour its
 *   sheet has on the whole. With `far: 'windows'` what glows on the sheet are windows: some are lit and others
 *   not, all in the colour of the shape.
 * - A mesh has at most 5 sheets with 160 strokes together, and packed they take at most 4,096 of the
 *   16,384 bytes. A brick wall takes some 60. What is wrong with a sheet is said by `mv-host validate`,
 *   and a host serves nothing until it is mended.
 *
 * api/scene
 * THE INSIDE
 *
 * The inside is a three.js scene. `scene` of 'mv' is its root: what the program adds to it is
 * mirrored to the visitor's page, which makes its own three objects from it and draws them from
 * where the visitor chooses to look, or with a camera of the program's own while it holds its visitor
 * (HOLDING THE VISITOR). The visitor chooses their own eyes or a camera some metres behind them. That one
 * stays in the box, and in front of what is solid behind them (PHYSICS). A program written like any three.js
 * program mostly just works. What is different:
 *
 * - There is no renderer and no document, and no camera that the program must make. The eye is the
 *   visitor's own head, which the page places every frame. `frame(f)` is told where it is, whatever the
 *   picture is drawn from, and which keys the visitor presses (`f.input`). There are no events to listen for.
 * - `'three'` is three's core (r187): the maths, `Object3D`, `Group`, `Mesh`, `InstancedMesh`,
 *   `Points`, `Line`, `LineSegments`, `Sprite`, `BufferGeometry` and the geometry classes, the
 *   lights, `Color`, `Fog` and `FogExp2`, `DataTexture`, `CanvasTexture` and the materials. The
 *   names `MeshStandardNodeMaterial`, `MeshPhysicalNodeMaterial`, `MeshBasicNodeMaterial`,
 *   `SpriteNodeMaterial`, `PointsNodeMaterial` and `LineBasicNodeMaterial` are there as other names
 *   of the core classes. Loaders are of no use: there is nothing to load from.
 * - A material is one of `MeshStandardMaterial`, `MeshPhysicalMaterial`, `MeshBasicMaterial`,
 *   `PointsMaterial`, `SpriteMaterial` and `LineBasicMaterial`, by the kind of thing it is on. Its
 *   numbers, colours, maps and switches cross under three's own names. `ShaderMaterial` is drawn
 *   plain magenta, and `onBeforeCompile` is never called: a surface computed by code is written
 *   with nodes of 'three/tsl', set on the material as `colorNode`, `opacityNode`, `roughnessNode`,
 *   `metalnessNode`, `emissiveNode`, `normalNode` or `positionNode` (and `sizeNode` of points,
 *   `scaleNode` and `rotationNode` of sprites). Once `positionNode` is set, `positionLocal` read in
 *   the other nodes (also through `varying`) is the place it moved the vertex to, not the
 *   geometry's: take a quad's own corner from `uv()`.
 * - A texture is a `DataTexture` (RGBA of 8 bits, of half floats or of floats, or red or RG of 8 bits)
 *   or DataArrayTexture of the same formats (1 to 256 layers, packed layer by layer)
 *   or a `CanvasTexture` over an `OffscreenCanvas` drawn with a '2d' context. A side is at most
 *   4,096 texels. `getContext` gives '2d' and nothing else: no WebGL and no WebGPU in the sandbox.
 * - Lights are `AmbientLight`, `HemisphereLight`, `DirectionalLight`, `PointLight` and
 *   `SpotLight`. At most two cast shadows.
 * - `scene.background` is a `Color`, or `scene.backgroundNode` a node for a sky made by code.
 *   `scene.fog` is a `Fog` or a `FogExp2`. An environment to light the scene by is a small scene of
 *   the program's own, of meshes with `MeshBasicMaterial`, handed to `world.set({ environment })`:
 *   the page photographs it and blurs it. `scene.environment` is not looked at.
 * - Not mirrored: skinning (a `SkinnedMesh` is drawn in its bind pose), morph targets, `LOD` (all
 *   levels are drawn), an array of materials (the first is used), `LineLoop` (drawn open), custom
 *   and subtractive blending. Each is said once in the log, in a line that starts `not-mirrored:`.
 * - What changed is found by looking: after `init`, after each `frame`, `enter` and `leave`, and
 *   on `flush()`, the scene is walked and what is new, changed or gone is sent. Move, turn, show
 *   and hide things freely. For a geometry or a texture that changed, set `needsUpdate = true` as
 *   in three. A material that changed is built anew by the page, so animate a surface with a
 *   `uniform` of 'three/tsl' and not by writing `opacity` in every frame.
 * - Sound is samples: `audio.buffer` takes them and `audio.play` plays them, while the visitor is
 *   inside. Start it in `enter`.
 * - A throw in `init` is the end of this start: the block has no inside until the next, and lets
 *   nobody in. A throw in `frame`, `enter`, `leave`, a timer or a promise is reported once for each
 *   distinct message, and the calls go on.
 * - `console.log`, `warn` and `error` go to the author's tools, 20 lines a second at most and 500
 *   characters a line. A visitor does not see them.
 *
 * api/controls
 * HOLDING THE VISITOR
 *
 * A visitor who steps in walks, jumps, flies and looks as they do on the street, sees themselves from
 * behind if they like, and goes at 3 m/s, or at 6 with Shift. They stand on what is drawn and are stopped
 * by it, climb steps, ride what moves under them and are carried by belts, as PHYSICS says, and the
 * program may push them (`world.push`). A program need do nothing about it. It has three choices: to
 * leave it at that; `world.set({ fly: false })`, for the same without flight; or, if it wants more (a
 * ladder, a boat, a board), to TAKE CONTROL:
 *
 *     c = control.take();                  // in enter() or later
 *     c.held                               // whether the visitor is still this program's
 *     c.player.position, c.player.yaw      // write: where they stand, and which way they face
 *     c.camera                             // write: a PerspectiveCamera the picture is drawn from
 *     c.release()                          // gives them back
 *
 * It is both or neither: while a program holds its visitor, it says where they stand AND what they see,
 * in every `frame`. The page's own walking stops, and so do its own keys. What the program does not
 * write stays where the visitor was when it took control.
 *
 * THE KEYS are in `f.input`, in every `frame` while the visitor is inside, whether or not the program
 * holds them: `f.input.move` is where they steer, from the keyboard or from the stick of a touch
 * screen; `f.input.down('KeyE')` whether a key is down; `f.input.pressed('KeyE')` whether it went down
 * since the last frame. The jump button of a touch screen is 'Space'.
 * A key goes by its `KeyboardEvent.code`, the name of its place on the keyboard:
 * 'KeyA' to 'KeyZ', 'Digit0' to 'Digit9', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space',
 * 'Enter', 'Tab', 'Backspace', 'ShiftLeft', 'ShiftRight', 'Minus', 'Equal', 'BracketLeft',
 * 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Backquote', 'Comma', 'Period', 'Slash', and for
 * the buttons of the mouse 'Mouse0' (left), 'Mouse1' (middle) and 'Mouse2' (right), which count while
 * the mouse is captured. Any other name throws. Escape is never told, nor anything the visitor types
 * into the page itself, nor a key pressed with Ctrl, Alt or Meta. While the program does not hold its
 * visitor the same press also does what it does on the street: W walks them, Space is their jump, C has them
 * crouch, F starts and stops their flight, and V and Q move their camera. Tab opens the tablet
 * even while the program holds the visitor. No key is passed to the program while the tablet is
 * open. M mutes the visitor while their microphone is open. Where they look needs no key.
 * `f.me.head` and `f.me.ray` are the visitor's own look, which the mouse or a finger goes on
 * turning while the program holds them, whatever `c.camera` shows.
 *
 * WHAT IS HELD TO THE BOX. The camera stays inside it. The feet reach 0.5 m past a wall and from the
 * floor to 2 m under the roof; behind solid walls (ENTRY AND EXIT) they stay within the walls. A number
 * outside is brought in, and one that is none stays as it was. The
 * camera's `fov` is from 20 to 100 degrees; near, far and aspect are the page's.
 *
 * WHEN IT ENDS. The program releases control with `c.release()`, or the visitor leaves the block.
 * Escape releases the pointer or closes the tablet. Neither action ends the hold. Visitors can
 * always choose Leave block on the tablet to return to the street.
 *
 * When the hold ends, `c.held` is false for good. A visitor released inside walks from where the
 * program left them. Whoever was left in the air falls. A flight ends when a program takes its
 * visitor and does not resume on release. A program that leaves the page without an answer for
 * 250 ms loses its visitor until it answers again, and the third time in one visit it loses them
 * until they leave and return. An `enter` or `frame` that throws releases the visitor too, and
 * the program may take them again.
 *
 * TO BE FAIR TO THE VISITOR, a program that takes control must
 *
 * - keep them out of its own solid things and on its own floor. Nothing else does: while a program holds
 *   a visitor there is no collision and no gravity but what its `frame` computes. What is drawn solid stops
 *   them only while the page walks them, and so does nothing in the program's own world (PHYSICS): a program
 *   may ask that world where its visitor can go, with `physics.sweep` and `physics.raycast`.
 * - let them walk out. While held they are outside once their feet are 0.3 m past a wall. With open
 *   walls let them cross the boundary and never carry them back in. With solid walls call
 *   `world.leave()` at the way out (ENTRY AND EXIT).
 * - show which keys it uses, where they are used ("E climb"). The page shows nothing of them, and a
 *   visitor on a touch screen has the stick of `f.input.move`, a jump button that is 'Space', and no other
 *   key.
 * - turn its camera with the visitor's look, and not fast by itself: it is their eyes.
 * - look at `c.held` in every frame, and when it is false stop drawing their body and play on without
 *   them, as for a visitor who walks by themselves.
 * - be quick in `frame`. The picture waits for nobody, but the visitor's own steps wait for the program.
 *
 * api/doors
 * ENTRY AND EXIT
 *
 * Visitors can enter from any side at ground level. No exterior door is required.
 * Moving toward a side within its one-metre glow commits the visitor to entry while the inside
 * loads, even with flight on at ground level. With open walls (the default), keep the approach clear
 * of solid objects. People can walk out through any side and fly through the roof.
 * For an enclosed room, set a place inside for visitors to arrive in `init`, for example
 *
 *     world.set({ walls: 'solid', spawn: [0, 6, -2], yaw: 0 });
 *
 * - Once the inside is ready, the page puts the visitor's feet at `spawn`, facing `yaw` radians
 *   left of -Z (default 0). Choose a clear spot just above a solid floor. The page keeps the
 *   arrival point inside the box, at least 2 m below the roof.
 * - The walls and roof hold visitors inside. Call `world.leave()` at a way out such as a lift.
 *   That and the tablet's Leave block return them to the street a metre outside the wall
 *   where they walked in, facing away.
 *   The tablet always works, even while the program controls the visitor.
 * - A solid block without an arrival point stays closed to new visitors.
 *
 * Compatibility with existing blocks
 *
 * The page still reads up to 8 legacy `doors`. The one nearest the visitor supplies `arrive` and
 * `yaw` for entry from any side. Its position and dimensions never restrict entry. A named exit
 * such as `world.leave('path')` still leads to its original spot on the street. Setting `spawn`
 * replaces all named exits and arrivals. Setting `doors` replaces the spawn.
 *
 * A walking player whom a pillar stops, with a camera that follows, whole, for a box of 12 x 6 x 12 m:
 *
 *     import * as THREE from 'three';
 *     import { scene, world, control } from 'mv';
 *
 *     const SPEED = 3, JUMP = 4, FALL = 12;                          // metres and seconds
 *     const PILLAR = { x: 0, z: -2, radius: 0.5 }, BODY = 0.3;       // BODY: half as wide as the visitor
 *     let c, body, hint, half, rise = 0;
 *
 *     export function init(block) {
 *       if (world.isHost) return;                                    // nobody is steered at the host
 *       half = [block.size[0] / 2 - 0.1, block.size[1] - 0.1, block.size[2] / 2 - 0.1];
 *       scene.background = new THREE.Color(0x87a7c7);
 *       const paint = (color) => new THREE.MeshStandardMaterial({ color });
 *       const floor = new THREE.Mesh(new THREE.BoxGeometry(block.size[0], 0.1, block.size[2]), paint(0x4a5a3a));
 *       floor.position.y = -0.05;
 *       const pillar = new THREE.Mesh(new THREE.CylinderGeometry(PILLAR.radius, PILLAR.radius, 3), paint(0x888888));
 *       pillar.position.set(PILLAR.x, 1.5, PILLAR.z);
 *       body = new THREE.Mesh(new THREE.CapsuleGeometry(BODY, 1), paint(0xd08040));
 *       // The keys this program uses, said where the visitor sees them.
 *       const canvas = new OffscreenCanvas(512, 64), pen = canvas.getContext('2d');
 *       pen.font = '36px sans-serif'; pen.textAlign = 'center'; pen.fillStyle = 'white';
 *       pen.fillText('W A S D walk · Space jump · Tab menu', 256, 44);
 *       hint = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true }));
 *       hint.scale.set(2.4, 0.3, 1);
 *       scene.add(floor, pillar, body, hint, new THREE.HemisphereLight(0xffffff, 0x444433, 3));
 *     }
 *
 *     export function enter() {
 *       rise = 0;
 *       c = control.take();                                          // from here the program says where the visitor stands
 *     }
 *
 *     export function frame(f) {
 *       if (world.isHost) return;
 *       body.visible = hint.visible = c.held;
 *       if (!c.held) return;                                         // the program no longer controls movement
 *       const at = c.player.position;
 *
 *       // Walk the way the visitor looks: the mouse or a finger still turns f.me.head.
 *       const [lookX, , lookZ] = f.me.ray.direction;
 *       const yaw = Math.atan2(-lookX, -lookZ);
 *       const [right, ahead] = f.input.move;
 *       at.x += (right * Math.cos(yaw) - ahead * Math.sin(yaw)) * SPEED * f.delta;
 *       at.z += (-right * Math.sin(yaw) - ahead * Math.cos(yaw)) * SPEED * f.delta;
 *
 *       // Jump and fall. The floor is at 0, and nothing but these lines keeps the visitor on it.
 *       if (at.y <= 0 && f.input.pressed('Space')) rise = JUMP;
 *       rise -= FALL * f.delta;
 *       at.y = Math.max(0, at.y + rise * f.delta);
 *       if (at.y === 0) rise = 0;
 *
 *       // The pillar stops them. The walls do not: whoever walks through one is outside.
 *       const dx = at.x - PILLAR.x, dz = at.z - PILLAR.z, gap = Math.hypot(dx, dz) || 1, least = PILLAR.radius + BODY;
 *       if (gap < least) { at.x = PILLAR.x + (dx / gap) * least; at.z = PILLAR.z + (dz / gap) * least; }
 *
 *       if (right !== 0 || ahead !== 0) c.player.yaw = Math.atan2(-(right * Math.cos(yaw) - ahead * Math.sin(yaw)), right * Math.sin(yaw) + ahead * Math.cos(yaw));
 *       body.position.set(at.x, at.y + 0.8, at.z);
 *       hint.position.set(at.x, at.y + 2.1, at.z);
 *
 *       // The camera follows three metres behind their look, kept inside the box.
 *       const hold = (value, low, high) => Math.min(high, Math.max(low, value));
 *       c.camera.position.set(
 *         hold(at.x + Math.sin(yaw) * 3, -half[0], half[0]),
 *         hold(at.y + 1.8 - f.me.ray.direction[1] * 3, 0.2, half[1]),
 *         hold(at.z + Math.cos(yaw) * 3, -half[2], half[2]),
 *       );
 *       c.camera.lookAt(at.x, at.y + 1.5, at.z);
 *     }
 *
 * api/wallets
 * WALLETS (optional, inside only)
 *
 * A visitor can choose an injected EVM wallet from a button in a block. No connection is made
 * on entry. Give connection, network switches, signatures and transactions separate presses.
 * The page requires recent input for each and shows its own dialog. A provider can refuse, be missing, be on another
 * chain, or change account. Catch rejections and let the visitor keep playing. A preview has no wallet.
 *
 * Use any EVM network the wallet supports, including testnets and custom chains. Supply a positive
 * safe integer chain ID. The wallet manages RPC endpoints. A visitor may need to add a network
 * in the extension or select it manually and reconnect. The page checks the chain before each
 * call. After switching, refresh the balance and use the contract address for that deployment.
 *
 *     import { wallet, evm, payments } from 'mv';
 *     const chainId = 8453; // Base
 *     // Call from separate buttons. Catch rejections in each button's handler.
 *     const connect = () => wallet.connect();
 *     const switchToBase = () => wallet.switchChain(chainId);
 *     const balance = () => payments.balance(chainId);
 *     const read = (to, data) => evm.read({ chainId, to, data });
 *     const buy = (to, data, value) => evm.sendTransaction({ chainId, to, data, value });
 *     const pay = (to, amount, token) => payments.pay({ chainId, to, amount, token });
 *     const status = hash => evm.receipt(hash, chainId);
 *
 * The page shares the chosen address with the visitor's copy. Never require a secret or send an
 * address to others without permission. An address alone proves no ownership to a host. The page
 * drops the connection on leave, reload, account change or an external network change. It cannot
 * erase an address a program has learned or cancel a transaction already passed to an extension.
 * Check wallet.connected again on change. The host half has no wallet.
 *
 * Prefix hex addresses and data with 0x. Supply amounts as bigint in the smallest native or
 * ERC-20 units. Check decimals for each asset. Encode contract arguments and decode results in
 * your program. Transactions are simulated before review. A simulation can miss later changes.
 * At most four requests can wait, eight can start in a second, and call data is at most 16 KiB. Keep
 * results at most 32 KiB. Compare payments.balance(chainId) with the total native cost and
 * leave room for gas. Wait for a receipt before showing success. A failed status check is
 * no reason to send a second payment. A host should verify settlement independently.
 *
 * wallet.signTypedData asks for one EIP-712 signature. Use a separate press after connecting.
 * Show the purpose, recipient and effect first. The domain's numeric chainId must match the
 * connected chain. Omit types.EIP712Domain or supply exactly the standard fields present in
 * the domain, in standard order. Use explicit integer widths like uint256. Integer values may
 * be safe integers, bigint or decimal strings. Addresses and bytes are 0x hex. Struct keys must
 * match their declarations exactly. Arrays and nested structs are supported up to 16 levels,
 * with up to 64 type declarations and 16 KiB of UTF-8 JSON (bigints become decimal strings).
 * The visitor's copy receives a 65-byte hex signature verified against the connected signer.
 * A signature can authorize spending or account access after leaving. Never log or publish it.
 * For a login, verify the signer and bind the challenge to the intended site, block, a fresh
 * single-use nonce and an expiry. A connection alone is no proof of ownership.
 *
 * Hyperliquid mainnet access covers default and Trade.xyz perps. After wallet.connect(), a
 * separate press can call hyperliquid.connect() for reads or connect({trading:true})
 * for reads and reviewed trade requests. Call at most one read per second. Each change needs
 * its own press and Lobby confirmation. Sizes are decimal strings in base units, with at
 * most szDecimals places. Prices are decimal USD. A market order uses an IOC limit within
 * 1% of the reviewed mark. Attached TP and SL use reduce-only triggers with 5% bounds.
 * Size from account(coin).active for the matching symbol and side. Shared accounts show
 * USDC once. Check the account mode before using any per-venue balance.
 * A builder fee is optional. Check for hyperliquid.approveBuilderFee before offering it.
 * A separate press can set a persistent account-wide maximum for that builder in the main
 * wallet. Only orders explicitly including builder request the extra fee on fills. Each such
 * order shows the rate and recipient again. Omitting builder keeps the order fee-free from builders.
 * Always inspect each result and refresh account state. Never retry an uncertain order.
 * Permissions end on wallet or chain changes, disconnect, replacement and leave. Existing
 * orders and exchange approvals can outlive the visit. Keep real account data private.
 *
 * api/panels
 * PANELS: boxes and text a visitor reads and presses
 *
 * A program's inside may show panels: boxes laid out as CSS's flexbox lays them out, with text in them,
 * standing in the scene or fixed on the screen. The page draws them itself, sharp at any distance, and
 * points at them with the mouse, a finger or (later) a hand, so they look and work the same on a desktop,
 * a phone and in a headset. Make one with `panel`:
 *
 *     import { scene, panel } from 'mv';
 *
 *     const board = panel('ui', { position: [0, 2, -3], width: 400, padding: 16, gap: 8,
 *       backgroundColor: 'rgba(10, 14, 20, 0.85)', borderRadius: 12 });
 *     const play = panel('uiview', { height: 48, borderRadius: 10, justifyContent: 'center', alignItems: 'center',
 *       background: 'linear-gradient(#a5d6ff, #7cc4ff)', boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
 *       transition: 'transform 100ms ease-out', hover: { transform: 'scale(1.04)' }, active: { transform: 'scale(0.97)' } });
 *     play.add(panel('uitext', { value: 'Play', fontSize: 18, fontWeight: 600, color: '#06121d' }));
 *     play.onPointerDown = () => start();
 *     board.add(panel('uitext', { value: 'High scores', fontSize: 28, color: '#fff' }), play);
 *     scene.add(board);
 *
 * - `panel('ui', props)` is a panel: an `Object3D`. It is shown while it is in `scene`, under anything in
 *   it, and moves and hides as any object does. `panel('uiview')` is a box, `panel('uitext')` text and
 *   `panel('uiimage')` a picture (in a later version; a box until then). They go into a `ui` or a `uiview`
 *   with `add` and come out with `remove`. A `uitext` and a `uiimage` hold nothing; a `ui` never goes into
 *   another.
 * - PROPS are CSS's, by their names in camelCase, with CSS's values, as a style object has them in a web
 *   page: `padding: '12px 16px'`, `width: '50%'`, `border: '1px solid rgba(255,255,255,0.2)'`. A bare
 *   number is pixels. Set them in `panel`, later as properties (`play.backgroundColor = '#fff'`), or several
 *   at once with `set({ ... })`. Each is read where it is set: what is not supported throws there and says
 *   what is. Of a `ui`, `position`, `rotation`, `scale`, `visible` and `pivot` stay three's own: give the
 *   panel's `pivot` in `panel` or `set`.
 * - LAYOUT: `display` (flex or none), `position` (relative or absolute, with `top`, `right`, `bottom`,
 *   `left`), `width`, `height`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `aspectRatio`, `padding`,
 *   `margin`, `gap`, `flexDirection`, `flexWrap`, `flex`, `flexGrow`, `flexShrink` (0 unless set),
 *   `flexBasis`, `justifyContent`, `alignItems`, `alignSelf`, `alignContent`, `overflow` (visible, hidden,
 *   or scroll, which the wheel and a finger scroll), `zIndex`. Boxes are columns unless told otherwise.
 * - PAINT: `backgroundColor`, `background` (a colour, `linear-gradient(...)` or `radial-gradient(...)` of
 *   2 to 4 stops), `border` and its sides, widths and colours, `borderRadius` and its corners, `boxShadow`
 *   (up to 2, `inset` too), `opacity`, `transform` (`translate` and `scale`), `pointerEvents`.
 * - TEXT, of a `uitext`: `value` (at most 1,000 characters), `fontSize`, `fontWeight`, `fontStyle`,
 *   `fontFamily` (sans-serif, serif or monospace), `color`, `lineHeight`, `letterSpacing`, `textAlign`,
 *   `textTransform`, `whiteSpace`, `maxLines` (or `WebkitLineClamp`) with `textOverflow: 'ellipsis'`,
 *   `textShadow`, `textStroke`. A program's text is never read: it is drawn as letters.
 * - STATES: `hover`, `active` (pressed) and, while `disabled` is true, `disabledStyle`, each an object of
 *   props laid over the box's own. The page keeps them, so they show the moment the pointer moves, and
 *   `transition` eases what they change (`'background-color 150ms ease-out, transform 100ms'`).
 * - THE PANEL, of a `ui`: `space` ('world', the default, or 'screen'); in the world `size` (metres to a
 *   pixel, 0.01 unless set), `billboard` ('none', 'y' or 'full', to turn to whoever looks) and `pivot`
 *   (the point that stands at its place: 'center' unless set, or 'top-left' ... 'bottom-right', or
 *   [x, y] from 0 to 1); on the screen `anchor` (where on the screen, the same words or [x, y] from 0 to
 *   1), `pivot` and `offset` ([x, y] in CSS pixels). A screen panel's pixel is a CSS pixel: lay it out
 *   for `f.screen`. `interaction`: 'cursor' (the default: aiming at it offers it, and a click gives the
 *   visitor a cursor over it) or 'reticle' (aiming at it presses it, for a button in a game).
 *   Keep the same visible `ui` when updating a menu. Replacing its boxes keeps the cursor active.
 *   Hiding or removing the focused panel releases the cursor.
 * - POINTER HANDLERS: `onPointerDown`, `onPointerUp`, `onPointerEnter` and `onPointerLeave` on any node,
 *   called with `{ type, stopPropagation() }`, before the next `frame`. Down and up go to the node and then
 *   to what it is in, until one calls `stopPropagation`; enter and leave to each node alone. A press a
 *   panel takes is no `Mouse0` in `f.input`. `f.pointer` says, in every frame, which node the pointer is
 *   over and where in its panel's pixels, for a slider or a map.
 * - Panels are drawn inside only, while the visitor is in the box; nothing of them shows on the street.
 *   A panel in the world is hidden behind what stands in front of it and draws nothing past its own box.
 *   A screen panel is drawn over the picture; the page's own marks are drawn over it.
 * - What changed is sent where the scene's changes are, so a text written in every frame costs one
 *   layout of its panel. Hover and press need nothing of the program.
 * - At the host, `panel` makes the same nodes and checks them alike, and nothing is drawn.
 *
 * api/multiplayer
 * THE OTHER END OF THE BLOCK
 *
 * A block's program is written to run as several copies of one text: one at every visitor, in the
 * visitor's sandbox, and one at the block's host, the HOST HALF. The copies share nothing but what
 * goes through `app` of 'mv' and what they declare as SHARED THINGS, the next part. `world` of 'mv'
 * says which copy this is and who is inside the box, and `action` offers the visitor something to do.
 * All of it is described under `world`, `app` and `action` below, and is there in every copy.
 *
 * The host half. A host that serves a version whose main file exports `init` runs the program once
 * more, in a process of its own that may read no file and reach no network itself, for as long as that
 * version is served, or with `"sleeps": true` in block.json while somebody is there:
 *
 * - The files are loaded as at a visitor (code at the top level runs), then `init(block)` is
 *   called and awaited, with `block` being
 *   `{ size, seed, limits: {}, backend: 'none', immersive: false }`. From then on `frame(f)` is
 *   called 20 times a second with `f` being `{ time, delta, me: null, others, input }`, where `others`
 *   is everyone inside the box and `input` is at rest, with no key down. `outside`, `enter` and `leave` are never called there.
 * - `world.isHost` is true and `world.me` is 0. `app.state` is this copy's to write, `app.on` hears
 *   what the visitors' copies send, and `app.send` and `app.sendTo` answer them.
 * - `store` of 'mv' is what the host keeps for the program on its own machine, for good: scores, what
 *   was built, whatever must outlast a restart. Up to 16 MiB, read at once and written at once in this
 *   copy, and on to the host's disk soon after. It is described under `store` below, and is the host
 *   half's alone. It is kept on the host's machine, as that host keeps it: one that keeps it in memory
 *   loses it whenever it restarts.
 * - `fetch` of 'mv' asks any site on the web over HTTPS, and the host makes the request for it: prices,
 *   weather, a model's answer, a webhook. It is described under `fetch` below, and is the host half's
 *   alone too: a visitor's copy asks its host half with an event, and the host half answers with
 *   `app.sendTo`.
 * - Nothing is drawn, and there is nothing to draw with: no `OffscreenCanvas`, no sound, no visitor
 *   in front of it. `scene` is there and nobody looks at it; `flush`, `world.set`, `audio` and
 *   `action` do nothing, and `control.take()` gives a handle that holds nobody. ONE TEXT SERVES BOTH ENDS BY BRANCHING: an `init` that begins with
 *   `if (world.isHost) return hostHalf();` and a `frame` that begins with `if (world.isHost)
 *   return;` after what it moves (SHARED THINGS) keep everything that draws away from the host. An
 *   `init` that makes a canvas at the host throws there ("OffscreenCanvas is not defined"), and the
 *   block has no host half.
 * - JavaScript's own objects are frozen there: a program that adds to `Object.prototype` or
 *   replaces a method of `Array` fails at the host, though it runs at a visitor. `eval` and
 *   `new Function` are refused. `WebAssembly` compiles from bytes only.
 * - A throw in `frame` or in a handler of `app.on` is a line of the log, and the calls go on. A
 *   host half is ENDED when its files do not load, when its `init` throws or has not returned after
 *   60 seconds, when it has not answered a `frame` within 2 seconds (a loop that does not end),
 *   when its heap passes 256 MiB or its whole process 512 MiB, and when it says more than a program
 *   may. It is then started again after 1 s, then after 5 s, then after 30 s, and from then on
 *   every 300 s; one that ran for a minute begins at 1 s again. A new version of the folder, or
 *   `mv-host reload <folder>`, starts it at once.
 * - A block whose block.json says `"sleeps": true` has a host half only while there are visitors. Five
 *   minutes after the last one went it is stopped, without a word to it, and it is started when the next
 *   one is at the door, whose own copy loads meanwhile and is welcomed a fraction of a second later. Each
 *   start is a new run: ONLY `store` IS KEPT, so what is to be there the next day goes in it as it
 *   changes. Nothing goes on while nobody is there: no `frame`, no timer, no `fetch`. A garden that grows
 *   overnight keeps when it was looked at last in `store` and works out the rest in `init`. Its scores in
 *   `app.state` alone would be gone after a quiet hour: such a block does without `sleeps`.
 * - `mv-host status <folder>` says how the host half stands (`program running, epoch 3, 2 welcomed,
 *   1 inside`) and why it last ended, and `mv-host logs <folder>` shows what it wrote with
 *   `console.log` as `program-log` lines.
 *
 * How a visitor's copy and the host half meet. When a visitor's copy has returned from `init` and
 * its picture is ready, which is usually before the visitor has stepped in, the page asks the
 * block's host to WELCOME it, and asks again every two seconds for as long as it takes. The welcome
 * brings the number this visitor goes by (`world.me`) and the whole shared state (`app.state`, and
 * a `state` event). Until then `world.me` is 0, `app.state` is `{}`, and what the copy sends is
 * held for the welcome (`app.send` says how much). `init` never waits for a welcome.
 *
 * THERE MAY BE NO OTHER END, and an inside has to stand without it:
 *
 * - A host may run no host half at all (`mv-host run --no-host-half`), and has none while its
 *   program's `init` fails there. Then no copy is ever welcomed: each plays alone, and nothing says
 *   so but `world.me`, which stays 0.
 * - A visitor whose browser draws no inside (WebGL 2) runs no copy, and the host half never hears
 *   of them: they are not in `others` however far into the box they walk.
 * - Every start of the host half is a new run with an EMPTY STATE: what the old run held in its
 *   variables and in `app.state` is gone, and only `store` is kept. A host half starts again when the
 *   folder changes, on a reload, after it was ended, and in a block that `sleeps` when somebody comes. The
 *   visitors' copies run on: each has `world.me` 0 until the new run welcomes it, which brings the
 *   new state whole (a `state` event names the keys that differ). No event says that the host half
 *   went away. What a copy sent to a run that has ended is dropped, also when it was on its way.
 * - When the host itself goes, its block goes, and the visitors' copies are closed with it. A host
 *   that comes back is a new block to them: new copies, new numbers, an empty state.
 *
 * Who is who. A program never learns a name or a key. A visitor is a NUMBER, given by the host for
 * one visit: whole, from 1 up, and not given twice for as long as the host runs. A visit lasts while
 * the visitor stays near the block, through every restart of the host half. Moving more than 4 m
 * away and coming back starts a new visit with a new number. The `from` of an event is the number of the
 * visit its message came in on, which the host knows from the link and no sender can choose.
 *
 * Who is inside. The host half is told, in every `frame`, of every welcomed visitor whose feet are
 * inside the box, at most 64, each where their last pose put them (a visitor at the box sends its host
 * eight poses a second while they move and one while they stand still; nothing is smoothed). Somebody
 * who was inside counts as inside until their feet are 0.3 m beyond the wall, and is told to be at the
 * wall until then. Whoever flies in through the top is so inside for the host half a moment before
 * their own copy is entered. A visitor's copy is told, in every `frame` while its own visitor is
 * inside, of the others inside whom the host has welcomed and the visitor's page draws, at most 64, as
 * smoothly as the page draws them.
 * `app.on('enter')` and `app.on('leave')` are raised from the difference between two frames, at both
 * ends.
 *
 * The host half is the one place that sees every visitor's events in one order, so what has to be
 * the same for everybody is decided there and put in `app.state`: a visitor's copy sends what its
 * visitor did, and draws what the state says. What a visitor's copy sends is a claim: a visitor can
 * change the copy on their machine, so a host half checks what matters (where the sender stands, from
 * `frame.others`) and believes nothing but `from`. The host half is handed at most 320 events a second
 * from all visitors together, the visitors taking turns; of one visitor at most 64 wait, and more
 * are dropped. An action is declared without any prompt being shown for it today.
 *
 * The host's check of a folder runs the files and `outside` as a visitor's copy that nobody has
 * welcomed: `world.isHost` is false there, `world.me` is 0 and `app.state` is `{}`.
 *
 * api/shared
 * SHARED THINGS: what moves, and what has happened, the same for everybody
 *
 * Three calls of 'mv', made AT THE TOP LEVEL of a file (later they throw) and NEVER under `if (world.isHost)`:
 * every copy, the host half too, must have the same things in the same order. Write no network code for these.
 *
 *     const me = person({ sits: false });                        // what others must know of my visitor beyond where they stand and look
 *     const ball = thing('ball', { position: [0, 1, 0] });       // something that is in one place for everybody
 *     const holes = history({ add: cut, clear: mend });          // what has happened for good, in one order
 *
 * A THING IS MOVED BY ONE COPY: the host half's, or that of the visitor who took it. THE ONE RULE: move it where
 * `mine` is true, with the same code in every copy; draw it in every visitor's.
 *
 *     export function frame(f) {
 *       if (ball.mine) roll(ball, f.delta);                      // BEFORE the line below: the host half moves it too
 *       if (world.isHost) return;
 *       if (touches(ball)) { ball.take(); ball.velocity.set(3, 2, 0); }    // whoever touches it has it
 *       mesh.position.copy(ball.position); mesh.quaternion.copy(ball.quaternion);
 *     }
 *
 * - Where it is not `mine` it is smoothed for you and 0.2 to 0.4 s late, as people are: smooth nothing again. Only
 *   place and turn are smoothed. `state` is as it was sent, so ease what you draw from it.
 * - Keep its speed in `velocity`, not in a variable: whoever has it next goes on from there.
 * - `take()` makes `mine` true at once. The host then says who was first, so `mine` can turn false a moment later:
 *   ask it in every frame.
 * - What only one may have (a seat, a flag): `if (seat.owner === 0) { seat.take(); sits = seat; }`, and
 *   `if (sits && !sits.mine) sits = null` at the start of every frame. `mine` alone does not say that your visitor sits
 *   there: in a copy that plays alone everything is `mine`. Draw whoever sits in something that moves FROM THE THING,
 *   not from their own place, which comes at another moment.
 * - Who leaves the box, or is silent for 2 seconds, loses what they had to the host half: it stands where it was last
 *   seen, and the host half's `frame` moves it from there. So the host half must be able to move everything. Somebody
 *   who stands still and changes nothing is given 6 seconds. A visitor whose tab is hidden is still there: their copy
 *   gets its frames and keeps what it has. If a seat must not wait for them, `give()` it when they have pressed
 *   nothing for a while.
 * - `leave()` IS TOO LATE to change a thing or to give it: nobody is told, and a closed page never calls it. What must
 *   hold when nobody has a thing the host half writes: `if (world.isHost && seat.mine) seat.state.used = false;`. Do set
 *   `sits = null` in `leave()`: a copy that plays alone still has the seat when its visitor comes back.
 * - There is no making and no removing: declare as many as there can be, each with `state: { used: false }`.
 * - What happened is added by the host half: `if (world.me === 0) holes.add(shot); else app.send('shot', shot);`, and the
 *   host half's `app.on('shot', (shot, from) => ...)` adds what it finds possible. What flies before it lands does so in
 *   another order on every screen: count the entries in `add`, and let the later ENTRY win, not the later landing.
 * - A copy whose `world.me` is 0 has everything to itself and plays alone by the same code. A new run of the host half
 *   starts everything as declared, with the history empty.
 *
 * NOT FOR SECRETS. What is in `person`, a thing or the history reaches the page of everybody in the block, drawn or
 * not, and a changed page can read it. A hand of cards, or where somebody hides, goes to the host half alone with
 * `app.send`, and the host half tells the others only what they may know.
 *
 * WHAT GOES WHERE. Moves: a thing. A fact about a person: `person`. Happened and is over (a purr): `app.send`. Stays
 * for good and adds up (a shot that leaves a hole): `history`, and no event beside it. Few and slow (a score): `app.state`.
 *
 * At most: 256 things with 64 bytes of state each and 64 bytes for `person` (a number is 4, true or false 1); one visitor
 * has 16 things at a time; one history of 256 KiB. What moves goes eight times a second in one packet's worth: 864 bytes
 * from the host half, and 226 from a visitor with their `person` in it, where a thing takes 11 bytes and its state. When
 * more moves at once, the things take turns: each is told of less often and drawn less smoothly, so keep the state of
 * what moves small. What lies still costs nothing. A number of a state is a 32-bit float to everybody else: 0.1 comes as
 * 0.10000000149, and whole numbers are exact up to 16,777,216. A velocity is held to 100 m/s along each axis.
 *
 * api/physics
 * PHYSICS: what stops people, and a world of the program's own
 *
 * Two things, joined by nothing but what is drawn. The PAGE walks the visitor, and stops them with what the
 * inside draws that is solid. And a program may start a PhysX world OF ITS OWN (`physics` of 'mv'), in which
 * its crates fall, its doors swing and its balls roll, and from which it draws them. Nothing of that world
 * crosses to the page: what crosses is what is drawn.
 *
 * WHAT IS SOLID. Every Mesh and InstancedMesh the inside draws is solid while it is visible, each instance of
 * an instanced one: the visitor stands on it and is stopped by it, and the camera stays in front of it. Not
 * solid are
 *
 * - what says `userData.passable = true`, itself or an ancestor: long grass, leaves, water, a shaft of light,
 *   smoke, a curtain of beads, a glass door that slides away. Mark what people walk through, and draw nothing
 *   else in their way;
 * - points, lines and sprites, and a SkinnedMesh;
 * - what a DYNAMIC body of the program's own world moves (`object` of `physics.body`, below): the program
 *   moves it, and people push it only through what the program adds to that world for them.
 *
 * `userData.solid = true` makes an object solid all the same, also one of these. Of the object and its
 * ancestors, the nearest that says either wins. Everything solid that moves, because the program moves it or a
 * dynamic body that says `solid` does, carries whoever stands on it and pushes whoever is in its way.
 * `userData.belt = [x, y, z]` on a solid object, its own and not its children's, is a speed in metres a second
 * in the block's frame, at most 20 along each axis, with which it carries whoever stands on it: a moving
 * walkway, the current of a stream over its bed.
 *
 * The block is its box: what is solid stops the visitor only while they are at or in the box, and is nothing
 * to people on the street, who see the outside there, however far past the box the inside draws it.
 *
 * The page makes its copy of what is solid while the inside gets ready, and lets nobody in before it has
 * (THE LIFE OF A PROGRAM); what becomes solid later is made as it comes. At most 4,096 solid objects, each instance
 * counted, and 300,000 of their triangles: beyond, what comes later is drawn and passable, and the page
 * says so (`limit`). Keep the solid simple where it costs: under a floor of carved stones, one flat box that
 * says `solid`, and the stones `passable`.
 *
 * THE VISITOR, while the page walks them (not while the program holds them: HOLDING THE VISITOR):
 *
 * - they are a capsule 0.6 m wide and 1.8 m tall that falls onto what is solid below it and walks on it;
 * - they climb a step of up to 0.55 m without jumping;
 * - they ride what moves under them, and a belt carries them;
 * - the program's own world is nothing to them: its dynamic bodies do not stop them, nor do its triggers see
 *   them. A program that wants its visitor to push its crates, or to walk into its triggers, adds a kinematic
 *   capsule to its world and moves it to `f.me.position` in every frame. The crates give way to it, and the
 *   visitor walks through a crate only as far as it does not;
 * - `world.push([x, y, z])` adds a speed, in metres a second in the block's frame, to the visitor the next
 *   time the page moves them: a jump pad, a gust, the kick of a cannon. At most 30 along each axis and 20
 *   pushes a second; more are dropped. It does nothing while the program holds them, while they are outside,
 *   and in the host's copy.
 *
 * THE PROGRAM'S WORLD.
 *
 *     import { physics } from 'mv';
 *     await physics.start({ gravity: [0, -9.81, 0], ground: true });   // in `init` or later: the options as they are by default
 *     const crate = physics.body('dynamic', { object: crateMesh, mass: 20 });
 *     for (const e of physics.step(f.delta)) { ... }                    // in `frame`
 *
 * - `start` loads PhysX into this copy, some megabytes the first time: await it in `init`, which nobody
 *   waits for after they are let in. Until it has resolved, everything of `physics` but `start` and `ready`
 *   throws. `outside` has no physics.
 * - Every copy that starts it has a world of its own, the host half too: each visitor's, and the host's,
 *   and they know nothing of each other. The same bodies stepped in two copies part ways within seconds. What
 *   everybody must see alike is moved by one copy and shared as a thing (WHO MOVES WHAT, below).
 * - The program steps it, when it likes, mostly with `physics.step(f.delta)` in `frame`. It does not move
 *   by itself, and stands still while the visitor is outside, as `frame` is not called.
 * - Places are in the block's frame. `ground: true` is a plane at y = 0, the floor of the box, infinite and
 *   solid from above. Bodies, shapes and joints are handles with small whole ids of this copy's own.
 * - WHAT IS DRAWN IS IN IT TOO. Every object that is solid by the rule above is, from the next step on, a
 *   static body of this world, kinematic once it moves, kept up to date at each step: crates land on the drawn
 *   floor, roll down the drawn stairs, and rays hit what is drawn. An object bound to a body, and all that is
 *   under it, is that body's. The host's copy draws nothing, and its world has the solid things its own
 *   scene holds: a host half that simulates on drawn floors adds them to its scene, as meshes of their
 *   geometry, which need no material there.
 * - Every call checks what it is given, and throws a TypeError that says what is wrong.
 *
 * BODIES. `physics.body(kind, options)`:
 *
 * - 'static' stays where it is put: a wall, a floor of the program's own. 'kinematic' goes where the program
 *   says, with `moveTo`, whatever is in its way, and pushes and carries what is dynamic: a lift, a paddle, the
 *   visitor's capsule. 'dynamic' is moved by gravity, forces, what it touches and its joints.
 * - `object` binds it to an Object3D of the scene. A dynamic body puts the object where it is after each step,
 *   in the block's frame, whatever its parent. A kinematic body follows the object at each step, as with
 *   `moveTo`, and a static one follows it by `teleport` when it moves. A bound body that has no shape when the
 *   next step or query comes takes the object's own drawn geometry: static and kinematic ones its triangles,
 *   a dynamic one a convex hull of each of its meshes and instances; what under it is hidden or passable is
 *   left out.
 * - Its shapes, `body.shape(shape, options)`: `{ box: [hx, hy, hz] }` (half its sides), `{ sphere: r }`,
 *   `{ capsule: [r, halfHeight] }` (standing along y; the half height is that of its straight part),
 *   `{ convex }` (the hull of the points of an Object3D's meshes, in its frame and at its scale, of a
 *   BufferGeometry, or of x, y, z in a Float32Array; a flat one becomes a thin box) and `{ mesh }` (the
 *   triangles of an Object3D, of a BufferGeometry, or `{ positions, indices }`; for static and kinematic
 *   bodies only). The options: `offset` and `rotation` from the body's origin, `friction` [0.5], `restitution`
 *   [0 to 1, 0: what meets something slower than 0.5 m/s does not bounce], `trigger` [false], `layer`
 *   [0 to 15, 0] and `mask` [0xffff].
 * - Mass: `mass` in kilograms, or `density` [1000 kg/m3, water] over the volume of its shapes. A crate of a
 *   metre is a tonne: give what people play with a mass. `linearDamping` [0] and `angularDamping` [0.05] slow
 *   it, `ccd` keeps what is small and fast from passing through what is thin, `lock` holds it along or about
 *   the axes named, `gravity: false` lets it float, and `asleep` starts it still.
 * - `position`, `quaternion`, `velocity` and `angularVelocity` are what the last step left: read them, and
 *   do not write them. `setVelocity` sets a dynamic body's; `addForce(force, at)` pushes it through the
 *   whole of the next step, `addImpulse(impulse, at)` kicks it once, `at` being a point in the block's frame
 *   (it turns it too); `teleport` puts any body somewhere at once; `moveTo` gives a kinematic one where it is
 *   at the end of the next step.
 * - A body that lies still sleeps, and costs almost nothing. What touches it, a force and `wake()` wake it.
 * - `remove()` takes it, its shapes and its joints away; whoever was in one of its triggers leaves it, as the
 *   next step says. A handle that was removed throws.
 *
 * WHO MEETS WHAT. A shape is on one of 16 layers and meets the layers its mask has: two shapes meet only if
 * each one's mask has the other's layer. The ground and what is drawn are on layer 0 and meet everything. A
 * TRIGGER stops nothing and tells who comes in and who goes out; it meets the shapes of bodies, not the
 * ground, not what is drawn and not another trigger, and two static ones never meet. Two bodies joined to
 * each other do not touch.
 *
 * JOINTS. `physics.joint(kind, a, b, options)` joins body `b` to body `a`, or to the world where `a` is null.
 * At least one of them is dynamic. `at` is where they are joined, in the block's frame [b's place], and `axis`
 * the way a hinge turns about and a slider slides along [1, 0, 0]:
 *
 * - 'fixed' holds them as they are.
 * - 'hinge' turns about `axis` through `at`: a door, a wheel, a lever. `min` and `max` in radians from where
 *   it starts [none; with one, the other is pi or -pi]; `motor` is `{ speed, force }`, a turn of `speed`
 *   radians a second by the right hand about the axis, with at most `force` newton-metres.
 * - 'ball' turns any way about `at`: a pendulum, a lamp on a chain. `max` is the widest it swings from its
 *   axis, which is the way from `at` to b [none].
 * - 'slider' slides along `axis` and turns not: a drawer, a piston. `min` and `max` in metres from where it
 *   starts; `motor` in metres a second and newtons.
 * - 'rope' keeps `to` on b [b's place] no further than `max` [as far as it is] from `at` on a [a's place, or
 *   b's place where a is null], and lets it come nearer.
 * - 'spring' pulls `to` on b towards a length between `min` and `max` [as long as it is] from `at`, with
 *   `stiffness` [100 newtons a metre] and `damping` [2 newton-seconds a metre].
 * - `stiffness` and `damping` make the limits of a hinge or a ball soft, and a rope elastic.
 * - `breaks` is a force in newtons at which it snaps, a twist of as many newton-metres too [never]. Then
 *   `broken` is true, a step says 'broke', and it holds nothing more. `set(change)` changes its motor, limits
 *   and spring; `remove()` takes it away.
 *
 * STEPPING. `physics.step(dt)` takes 0 to 0.1 seconds (a number outside is brought in, and NaN throws), in
 * steps of at most 1/60 s, and gives what happened, in the order it did, as events in an array. The array
 * and the events in it are used again by the next step: copy what you keep.
 *
 * - `{ type: 'contact', a, b, shapeA, shapeB, objectA, objectB, point, normal, impulse, speed }`: two shapes
 *   began to touch, one of them on a dynamic body. `a` and `b` are the bodies, null for the ground and what is
 *   drawn; `objectA` and `objectB` the drawn objects, or the objects the bodies are bound to, or null;
 *   `point` the middle of where they touch; `normal` the way from b towards a; `impulse` how hard, in
 *   newton-seconds; `speed` how fast they came together, in metres a second. Nothing is said while they stay
 *   together, nor when they part.
 * - `{ type: 'enter' | 'leave', trigger, other }`: a shape came into a trigger, or left it.
 * - `{ type: 'broke', joint }`.
 *
 * QUERIES ask the world as the last step left it: `physics.raycast(origin, direction, far, options)` and
 * `physics.sweep(shape, position, quaternion, direction, far, options)` give the nearest hit or null, and
 * `physics.overlap(shape, position, quaternion, options)` all that it touches. `shape` is `{ box }`,
 * `{ sphere }` or `{ capsule }` and `far` is 1,000 m if left out. A hit is `{ body, shape, object, point,
 * normal, distance }`: `body` and `shape` null for the ground and what is drawn, `object` as for a contact,
 * and for an overlap no point, no normal and a distance of 0. The options: `mask` [0xffff], the layers it
 * meets; `ignore`, a body or bodies to pass through (the visitor's own capsule); `triggers` [false].
 *
 * BELTS in the program's world: a dynamic body that touches a solid drawn object with a belt is brought to
 * the belt's speed along the surface it touches, most of the way in a tenth of a second, and it does not
 * slide on a belt otherwise. It is a pull on the speed, the same all over the belt, and it turns nothing.
 *
 * WHO MOVES WHAT is the program's to choose, with things (SHARED THINGS). Two ways, for crates that people kick:
 *
 * (a) The host half moves everything, and the visitors' copies say what their visitors did:
 *
 *     const crates = [0, 1, 2, 3].map((i) => thing(`crate${i}`, { position: [i - 1.5, 0.5, 0] }));
 *     let bodies = [], kicks = [];
 *     export async function init() {
 *       if (!world.isHost) return;                                   // a visitor's copy only draws them
 *       await physics.start();
 *       bodies = crates.map((c) => physics.body('dynamic', { position: c.position, mass: 20 }));
 *       for (const b of bodies) b.shape({ box: [0.5, 0.5, 0.5] });
 *       app.on('kick', (i, from) => kicks.push({ i, from }));         // checked in frame against f.others, then addImpulse
 *     }
 *     export function frame(f) {
 *       if (world.isHost) {
 *         physics.step(f.delta);                                     // 20 times a second
 *         bodies.forEach((b, i) => { crates[i].position.copy(b.position); crates[i].quaternion.copy(b.quaternion); crates[i].velocity.copy(b.velocity); });
 *         return;
 *       }
 *       // ... draw each crate from crates[i], and app.send('kick', i) when the visitor walks into one ...
 *     }
 *
 *   Everybody sees one and the same, and the kicker too sees their kick 0.2 to 0.4 s late: it goes to the host
 *   and comes back. The host steps every crate, and sends each that moves to every visitor eight times a
 *   second, 11 bytes and its state (SHARED THINGS: a packet holds about 70 at once before they take turns).
 *
 * (b) Whoever touches a thing takes it, moves it in their own world, and gives it back once it lies still:
 *
 *     const crates = [0, 1, 2, 3].map((i) => thing(`crate${i}`, { position: [i - 1.5, 0.5, 0] }));
 *     let bodies = [], me = null, skin = null;
 *     export async function init() {
 *       await physics.start();                                       // in every copy, the host half's too
 *       bodies = crates.map((c) => physics.body('dynamic', { position: c.position, mass: 20 }));
 *       for (const b of bodies) b.shape({ box: [0.5, 0.5, 0.5] });
 *       if (world.isHost) return;
 *       me = physics.body('kinematic');
 *       skin = me.shape({ capsule: [0.3, 0.6] });                    // the visitor, in this world
 *     }
 *     export function frame(f) {
 *       crates.forEach((c, i) => { if (!c.mine) { bodies[i].teleport(c.position, c.quaternion); bodies[i].setVelocity(c.velocity); } });
 *       if (me && f.me) me.moveTo([f.me.position[0], f.me.position[1] + 0.9, f.me.position[2]]);
 *       for (const e of physics.step(f.delta)) {
 *         if (e.type !== 'contact' || (e.shapeA !== skin && e.shapeB !== skin)) continue;
 *         const i = bodies.indexOf(e.shapeA === skin ? e.b : e.a);
 *         if (i >= 0 && !crates[i].mine) crates[i].take();           // whoever touches it has it
 *       }
 *       crates.forEach((c, i) => {
 *         if (!c.mine) return;
 *         c.position.copy(bodies[i].position); c.quaternion.copy(bodies[i].quaternion); c.velocity.copy(bodies[i].velocity);
 *         if (!world.isHost && bodies[i].asleep) c.give();           // at rest: back to the host half
 *       });
 *       // ... in a visitor's copy, draw each crate from crates[i] ...
 *     }
 *
 *   The kicker sees their kick at once, and the others 0.2 to 0.4 s late. A crate goes out with its holder's
 *   own packets, and costs the host nothing while a visitor has it; the host half steps only what nobody
 *   has. When two touch one crate at once, the host says who was first, and the other sees it jump. A
 *   visitor has at most 16 things at a time.
 *
 * At most, of physics: a step of 0.1 s, in steps of 1/60 s; 4,096 solid objects and instances and 300,000 of
 * their triangles, for the page and for the program's world alike; a push of 30 m/s along each axis, 20
 * pushes a second; a belt of 20 m/s along each axis. The host half's world counts in its memory. Some
 * hundred bodies that move take a millisecond or two a step.
 *
 * A WHOLE BLOCK WITH PHYSICS: crates on stairs, a door on a hinge, and a pad that throws the visitor up,
 * for a box of 12 x 6 x 12 m. Every visitor's copy plays alone: nothing is shared.
 *
 *     import * as THREE from 'three';
 *     import { scene, world, physics } from 'mv';
 *
 *     const paint = (color) => new THREE.MeshStandardMaterial({ color });
 *     const box = (w, h, d, color, x, y, z) => {
 *       const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), paint(color));
 *       mesh.position.set(x, y, z);
 *       scene.add(mesh);
 *       return mesh;
 *     };
 *     let me, skin, pad, arrived = false;
 *
 *     export async function init() {
 *       if (world.isHost) return;                                    // nothing is shared, so the host half does nothing
 *       await physics.start();
 *       scene.background = new THREE.Color(0x9fb8d0);
 *       scene.add(new THREE.HemisphereLight(0xffffff, 0x556644, 2.5));
 *       box(12, 0.1, 12, 0x6a7a5a, 0, -0.05, 0);                     // the floor: solid, as everything drawn
 *       for (let i = 0; i < 8; i++) box(2, 0.25 * (i + 1), 0.5, 0xb0a090, -4, 0.125 * (i + 1), -1 + i * 0.5);   // stairs of 25 cm
 *       box(2, 2, 2, 0xb0a090, -4, 1, 3.5);                          // the landing they lead to
 *       for (let i = 0; i < 6; i++) {                                // crates on the stairs: dynamic, pushed by the capsule below
 *         const crate = box(0.5, 0.5, 0.5, 0x8a5a2a, -4.5 + (i % 2), 0.76 + i * 0.25, -0.5 + i * 0.5);
 *         physics.body('dynamic', { object: crate, mass: 10 });       // its shape is its own box, from the next step
 *       }
 *       const leaf = box(1.2, 2.2, 0.08, 0x7a4a2a, 3.6, 1.15, -3);  // a door that swings about its left edge, clear of the floor
 *       const door = physics.body('dynamic', { object: leaf, mass: 15, angularDamping: 2 });
 *       physics.joint('hinge', null, door, { at: [3, 1.15, -3], axis: [0, 1, 0], min: -1.6, max: 1.6 });
 *       box(1.6, 0.05, 1.6, 0x30a0ff, 2, 0.025, 3).userData.passable = true;   // the pad, which people step into
 *       pad = physics.body('static', { position: [2, 0.5, 3] });
 *       pad.shape({ box: [0.8, 0.5, 0.8] }, { trigger: true });
 *       const tuft = box(1, 0.6, 1, 0x4a8a3a, 4, 0.3, 0);              // long grass: drawn, not in the way
 *       tuft.userData.passable = true;
 *       me = physics.body('kinematic');                              // the visitor, in this world: it pushes crates and the door
 *       skin = me.shape({ capsule: [0.3, 0.6] });
 *     }
 *
 *     export function enter() { arrived = false; }
 *
 *     export function frame(f) {
 *       if (world.isHost) return;
 *       const [x, y, z] = f.me.position;
 *       if (arrived) me.moveTo([x, y + 0.9, z]);
 *       else { me.teleport([x, y + 0.9, z]); arrived = true; }      // no sweep from where it was
 *       for (const e of physics.step(f.delta)) {
 *         if (e.type === 'enter' && e.other === skin && e.trigger.body === pad) world.push([0, 9, 0]);
 *       }
 *     }
 *
 * api/shaders
 * WHAT 'three/tsl' IS
 *
 * The expression part of three's shading language, its compute steps, and nothing else. Each
 * function records what was asked for; the page checks the record and builds the real node from it.
 * These names exist, and importing another fails by its name when the file loads:
 *
 *     float int bool vec2 vec3 vec4 color uniform uniformArray instancedArray attributeArray
 *     time deltaTime cameraPosition cameraProjectionMatrix cameraViewMatrix screenUV positionLocal positionWorld positionView positionViewDirection
 *     positionWorldDirection normalLocal normalWorld normalView frontFacing instanceIndex vertexIndex
 *     uv attribute vertexColor varying texture triplanarTexture bumpMap normalMap
 *     add sub mul div min max and or negate abs sign floor ceil round fract sqrt inverseSqrt exp exp2
 *     log log2 sin cos tan asin acos atan length normalize oneMinus saturate dFdx dFdy fwidth not hash
 *     mod pow distance dot cross reflect refract lessThan greaterThan lessThanEqual greaterThanEqual
 *     equal clamp mix remap select step smoothstep
 *     mx_noise_float mx_worley_noise_float mx_fractal_noise_float
 *     passDepth passColor discard mirror street sceneColor sceneDepth scenePosition bloom Fn wgslFn wgsl If Loop Break Continue
 *
 * - They are used as in three: `mix(a, b, texture(map, positionWorld.xz).r)`. The arithmetic and
 *   the functions of one value are also methods of every node (`a.mul(b).add(1)`), and so are
 *   swizzles (`.x`, `.xz`, `.rgb`).
 * - A surface is one expression. `select(test, a, b)` chooses. A JavaScript loop of the program's
 *   own runs once and leaves the unrolled expression. `Fn(f)` is kept for code written for three,
 *   and calls `f` at once. Within the call, three's statements are there: `.toVar()`, `.assign()`,
 *   `.addAssign()` and its kin, `If(test, f).ElseIf(test, f).Else(f)` and `Loop(n, ({ i }) => ...)`.
 *   They are recorded as expressions while `f` runs: a variable is the value last put into it, an
 *   assignment under an `If` is a `select`, and a `Loop` takes plain whole numbers (at most 1,024
 *   turns) and is unrolled, with `i` each number in turn; there is no `Break` (a loop on the GPU is
 *   WGSL's, below). Outside an `Fn`, `.toVar()` is the value itself.
 * - `uniform(value)` is a number, a `Vector2`, `Vector3`, `Vector4` or `Color` that the program
 *   changes by writing `.value`; `uniformArray(values)` is up to 64 of them, read with
 *   `.element(i)`. They are how a surface moves.
 * - `attribute(name, type)` reads an attribute of the geometry by its name, which is a letter and
 *   then letters, digits or `_`, 32 at most. A geometry has at most 16 attributes.
 * - `discard(test, otherwise)` draws nothing at a pixel where `test` holds:
 *   `material.opacityNode = discard(test, 1)`.
 * - `mirror({ y, resolution, distort })` is what the block's one flat mirror at height `y` shows:
 *   a wet road, a pond. There is one mirror in a block.
 * - `street({ distort })` is what of the street outside is seen through a surface (WINDOWS, below).
 * - `sceneColor` is the picture of the scene, and `bloom(node, strength, radius, threshold)` its
 *   glow: both are for `world.set({ post: { output } })`, the last colour of the picture.
 * - `sceneDepth` is how far off, in metres along the view, what the picture shows at this pixel is,
 *   and `scenePosition` where that is, in the block's frame; `.sample(uv)` reads either at another
 *   place on the screen. In a material they read what lies BEHIND the surface, and the material must
 *   be `transparent`: the transparent things are drawn last, so it reads every opaque one and none
 *   that is transparent. Water that is clear at its edge, and foam where things stand in it:
 *   `deep = positionWorld.y.sub(scenePosition.y)`, then `opacityNode = smoothstep(0, 0.5, deep)`.
 *   Smoke that is not cut off by a wall: `opacity.mul(smoothstep(0, 0.5, sceneDepth.add(positionView.z)))`
 *   (`positionView.z` is the surface's own distance, below 0). In `world.set({ post: { output } })`
 *   they read the whole picture: fog that lies low is made of both. Where nothing is drawn they give
 *   the far end of the view, so ask for what is nearer than that.
 * - passDepth(slot, options) and passColor(slot, options) make surface inputs for WGSL
 *   texture_depth_2d (textureLoad) and texture_2d<f32> respectively. Draw meshes with
 *   userData.renderPass = 1 or 2 into that slot before the main view. Invalid slots warn once and
 *   fall back to the main view. A pass may read earlier slots only: a mesh whose material reads
 *   the pass it is drawn into, or a later one, is left out of that pass (the log says so once,
 *   as `not-mirrored:`). A colour pass uses the scene lights. A depth pass uses
 *   two-sided geometry and may include the main layer with includeMain:true. Of a material it
 *   takes the positionNode alone, so what the other nodes read leaves nothing out of it.
 *   The first read fixes each slot for the visit.
 *   Options default to the view camera, size 0 (drawing buffer capped at 2048 a side).
 *   Give size (1..2048), span (square width), eye:[x,y,z], near and far for a square
 *   orthographic camera looking at the origin. Passes clear and redraw each frame.
 *   For static orthographic views set once:true. Each slot reserves 8 bytes per pixel
 *   until the visit ends. Each slot used counts as one texture on the material.
 * - `wgslFn(code, includes)` is three's: a function written in WGSL, called with nodes in the order
 *   of its parameters, or with one object of them by name. The FIRST function of `code` is the
 *   one called; `includes` are other `wgslFn`s and `wgsl(code)`, which holds functions and
 *   constants for others to call. Use it where the nodes are not enough: a loop that marches a
 *   ray, a noise of your own. Inside a block only, where it is drawn with WebGPU. What it takes:
 *   at the top only `fn` and `const`; inside a function `let`, `var`, `const`, `if`, `switch`,
 *   `loop`, `for`, `while`, `break`, `continue`, `return`, `discard`, the arithmetic, the
 *   scalar, vector and matrix types and the language's maths. No attribute (`@`), no storage texture, no derivative (pass `dFdx(...)` in), no pointer, no
 *   struct, no `var<...>`; a member is a swizzle; an array holds at most 256 numbers; plain ASCII;
 *   16,384 characters at most, 32,768 for all the texts of one table. The called function's
 *   parameters (up to 24) and result are f32, i32, u32, bool, vectors of those or square matrices of f32.
 *   On a surface, pass texture(map) for each texture_2d<f32>, texture_2d_array<f32> or sampler argument. Read
 *   with textureLoad or textureSampleLevel (16 units), textureDimensions and textureNumLevels.
 *   For nearest-only or RGBA32F data use textureLoad. A sampler needs a filtered texture.
 *   Mesh depthNode writes device depth clamped to [0,1]. Project with cameraProjectionMatrix
 *   and cameraViewMatrix and divide clip z by w to respect the current depth convention.
 *   Every name you use is one you declare. The page writes your names anew, so the text reaches
 *   nothing of the shader around it.
 *   A text cannot run long: the page counts the work of each call (about one unit for each operator
 *   or call), and once 1,024 units (8,192 with texture inputs) are spent every loop breaks and every function returns zeros, so
 *   a text that does too much draws wrong rather than slowly. It costs its whole work, up to its budget.
 *   A `for` that counts a whole number from one literal to another, such as
 *   `for (var i = 0; i < 4; i++)` (also `<=`, `>`, `>=`, `!=`, `i--`, `i += n` and `i -= n`, with `n`
 *   a literal too), and never assigns it in its body, costs its turns times the work of one turn,
 *   loops inside loops multiplied. Any other loop (`loop`, `while`, a `for` of another shape or with
 *   a named bound, a `!=` that does not land on its bound, a count that would pass the end of its
 *   type) costs its budget. A call over 1280 x 720 that spends it all took 1.6 ms on an RTX 3070. A text
 *   the page refuses is reported with its line, as `material-refused`; one the GPU's compiler refuses
 *   leaves the surface plain.
 *   `material.colorNode = wgslFn(`fn glow(p: vec3f, t: f32) -> vec3f { ... }`)(positionWorld, time)`
 * - `bumpMap(height, scale)` gives a normal for `normalNode` that rises with `height`. A height
 *   that reads a texture (or the page's `mirror`, `sceneColor`, `sceneDepth` or `scenePosition`) is
 *   bumped as three does it, reading it again a pixel along each way, and costs the height three
 *   times. A height that reads none (waves by place, rings by `time`, a buffer) is bumped by how it
 *   changes from pixel to pixel on the screen, where three's own would leave the normal plain, and
 *   costs the height once. A height that mixes the two is bumped as three does it, so only its
 *   texture's part rises: bump the computed part yourself, with `dFdx` and `dFdy` of it and of
 *   `positionView`.
 * - One material's nodes may cost at most 2,048 together and one table hold 1,024 entries; a
 *   sampled WGSL call draws on a separate allowance of 8,192 units per material. Color and depth can read different components of one shared WGSL result for a single charge. A material over the limit is refused (`material-refused`) and the
 *   thing is drawn plain.
 *
 * api/windows
 * WINDOWS. A surface inside that reads `street()` is a window: through it the visitor sees the
 * street around the block from where they stand, with the neighbours, the ground, the hills and the sky.
 *
 *       const glass = new THREE.MeshBasicMaterial({ fog: false });
 *       glass.colorNode = street();
 *       scene.add(new THREE.Mesh(new THREE.PlaneGeometry(3, 2), glass));      // at a wall, facing the room
 *
 * - It is a colour like any other, for the `colorNode` of a `MeshBasicMaterial` or the `emissiveNode`
 *   of a lit one: `mix(street(), vec3(0.05), 0.1)` is a dusty pane. `street({ distort })` moves the
 *   point that is looked through by a vec3 in metres: thick or wavy glass.
 * - Whoever is there sees out. Nobody on the street sees in, and what they see of the block is still
 *   its `outside`. The block's own outside is left out of the view.
 * - The view is drawn while the visitor or a window moves. While they stand still it stays as it is,
 *   and what moves out there stands still with it: it is a view, and no clock or stage. The program is
 *   never told what is seen, and has no way to read it: neither the colours nor who is out there.
 * - Of the people outside, only the hosts of other blocks are seen.
 * - Put windows where one stands to look out and keep them flat. All that a window's own box covers of
 *   the screen is drawn a second time, so one mesh for each wall of windows is better than one mesh
 *   around the whole room. A block without windows costs nothing of this.
 * - Where there is no street to show, as in the pictures of `look`, it is a plain night sky over dark
 *   ground.
 *
 * api/compute
 * COMPUTE STEPS. A block may keep values on the GPU and change them there before every picture, so
 * that a hundred thousand particles, a cloth or a field of grass move without crossing the wall:
 *
 * - `instancedArray(count, type)` is a storage buffer of `count` values of 'float', 'vec2', 'vec3' or
 *   'vec4' (at most 1,048,576), zeros; `instancedArray(array, type)` starts it with the numbers of
 *   `array`. `.element(i)` reads one in any node; `.toAttribute()` reads the one of the instance drawn
 *   (`attributeArray`: of the vertex). Its `value.array` holds the numbers it started with: change
 *   them and set `value.needsUpdate = true`, and the buffer holds them from the next picture on.
 * - A step is an `Fn` that puts values into `buffer.element(instanceIndex)` and returns nothing:
 *       const pos = instancedArray(N, 'vec3'), vel = instancedArray(N, 'vec3');
 *       const fall = Fn(() => {
 *         const p = pos.element(instanceIndex), v = vel.element(instanceIndex);
 *         v.y.subAssign(deltaTime.mul(9.8));
 *         p.addAssign(v.mul(deltaTime));
 *         If(p.y.lessThan(0), () => { p.y.assign(0); v.y.assign(v.y.negate().mul(0.6)); });
 *       })().compute(N);
 *       world.set({ compute: [fall] });
 *       mesh.material.positionNode = positionLocal.add(pos.toAttribute());   // an InstancedMesh of N
 *   It runs once for each `instanceIndex` from 0 to N - 1. `world.set({ compute: [...] })` runs its
 *   steps in order before every picture of the inside, while somebody is in it; `world.compute(step)`
 *   runs one once, before the next picture (to fill or reset buffers). Calls run in the order they
 *   were made, the steps of one call in one picture: as many calls in a picture as its `computeWork`
 *   and 16 steps hold, and the rest in the pictures after, a picture's worth at a time. Steps that
 *   `world.set({ compute })` sets in a frame first run after that frame's last call, in its picture;
 *   until then the steps before go on. A call reads the numbers the program had given its buffers
 *   (`needsUpdate`) when it made the call, and not ones given later, with one exception: if a later
 *   frame gives a buffer new numbers again before the page has taken the ones that wait (while the
 *   page draws no pictures, as in a hidden tab), the newer take their place, and a call made between
 *   them reads the newer. A buffer, uniform or texture a call uses is kept for 300 frames after it
 *   (about five seconds inside) and counts toward the limits all that time, though nothing else uses
 *   it: make a buffer to fill or reset others with once, and use it again. Some tens of steps to run
 *   once wait for a picture (64 from one frame of the program and 80 on the page, while nobody is
 *   inside, say); beyond that the oldest calls are let go, which is said at most once a second (in
 *   the log for those over 64 in one frame, as `material-refused` for the rest).
 * - A step writes only the element of its own `instanceIndex`, of each buffer once, and reads every
 *   buffer as it was before the step: it may read other elements of a buffer it does not write, and
 *   only its own of one it writes (neighbours: write into a second buffer, and copy back in a later
 *   step). A step is computed for an element and not for a pixel: what describes a pixel, a vertex,
 *   the camera or a texture (positions, normals, `uv`, `screenUV`, `cameraPosition`, `texture`,
 *   `dFdx`, `varying`, `discard`) is not in it; arithmetic, noises, uniforms, `time`, `deltaTime`,
 *   buffers and WGSL are.
 * - What a step costs is its count times the cost of its tables, and one more for each element; the
 *   steps of one picture may cost `computeWork` together (see LIMITS): a million elements of some
 *   64 units each, which took at most half a millisecond on an RTX 3070. A list that breaks a rule is
 *   refused whole (`material-refused`) and none of it runs, and a call of `world.compute` that breaks
 *   one is refused alone; one the GPU's compiler refuses is reported (`material-failed`) and none of it
 *   runs either.
 * - Each visitor's page runs its own steps: the buffers of two visitors are not the same, and the
 *   host's copy runs none. What everybody must see alike is the program's own (THE OTHER END OF THE
 *   BLOCK).
 *
 * api/particles
 * - EMITTERS: STARTING PARTICLES FROM THE PROGRAM. `emitter(capacity, params, spawn, options)` of 'mv'
 *   lets `frame` say "start 200 drops here, this fast", and the page starts them on the GPU before the
 *   next picture:
 *       const pos = instancedArray(N, 'vec3'), vel = instancedArray(N, 'vec3');
 *       const spout = emitter(N, { from: 'vec3', speed: 'float' }, ({ from, speed, rand }) => {
 *         pos.element(instanceIndex).assign(from);
 *         vel.element(instanceIndex).assign(vec3(rand().sub(0.5), 1, rand().sub(0.5)).mul(speed));
 *       });
 *       spout.emit(200, { from: [0, 0.5, 0], speed: 7 });          // in frame(f)
 *   `spawn` is written as the function of a step is, and the rules of a step hold. It runs once for
 *   each particle started, and `instanceIndex` in it is that particle's slot. The page gives out the
 *   slots 0 to capacity - 1 in turn, and then round again. So when the ring comes round, the oldest
 *   particles are taken again, alive or not. Make `capacity` at least the particles started in a
 *   second times the seconds one lives, and let the step that moves them leave the dead alone. The
 *   program never learns which slots it got.
 *   `spawn` is called once, when the emitter is made, outside any `Fn`. It gets a node for each name of
 *   `params` (what the emit carried), `nth` (which of its emit's particles this is, 0 to count - 1),
 *   `count` (how many its emit started) and `rand()`. Each call of `rand()` gives a new number from 0
 *   to 1, of this particle's own (they come round after 2^32 particles of one emitter). The node it
 *   gives is the same number wherever it is used. Use it and not hash(instanceIndex), since slots come
 *   round again. It writes at least one buffer and returns nothing.
 *   Make an emitter where a buffer is made: at the top of a file, in `init` or in a later frame.
 *   `emit` may be called from `init`, `enter` and `frame`. To draw the particles, read the buffers in
 *   an InstancedMesh of `capacity` as a step's are read (above); a quad that faces the camera takes
 *   its corner from `uv()` and not from `positionLocal` (THE INSIDE, `positionNode`).
 * - An emit starts its particles once, in the first picture of the inside after its frame that has
 *   run (or let go) every call of world.compute() the program made before the emit, in that frame or
 *   earlier (calls wait for pictures, above), and before that picture's steps, so a particle is moved
 *   in the picture it starts in. So `world.compute(reset)` and then `emit()` in one frame starts the
 *   particles on what `reset` left. A picture drawn again starts nothing again. Emits run in the order
 *   they were made. At most `births` particles of one emitter start in one picture, and what does not
 *   fit waits for the next. An emit that waits more than a quarter of a second for its picture (nobody
 *   inside, a hidden tab) is let go without a word: a throw is for its moment. The time the page takes
 *   to compile a new emitter, or a list of steps the emit waits for, does not count once somebody is
 *   inside.
 * - Cost: an emitter keeps `births` x (the cost of its spawn's tables + 16) of every picture's
 *   `computeWork` for itself, whether it starts anything or not. The steps and calls have that much
 *   less. The page refuses an emitter that does not fit beside the steps held, and steps that do not
 *   fit beside the emitters held (`material-refused`), and one emitter more than 8 (`limit`). Within
 *   one frame (or `init`), what was disposed is let go first, then the steps set and the calls made
 *   are checked, and then the emitters made: so when new steps and a new emitter do not fit together,
 *   it is the emitter that is refused, whichever was written first. An emitter made in the frame
 *   another is disposed in may write its buffers and have its work. An emitter refused, or whose buffer
 *   is dropped, starts nothing, and its `emit` still gives true: a report is the only sign, and it
 *   says the numbers. The reports name emitters and buffers by numbers the sandbox gives them as they
 *   are first sent: the first emitter made is 1, the next 2, and a number let go (by `dispose()`, or a
 *   buffer nothing uses any more) is given again to one made later. `node N` is the N-th entry of the
 *   table the message names, counted from 0, about in the order the nodes were made.
 * - Inside a block only (WebGPU), and only at a visitor's page. In the host's copy the emitter is made
 *   and its mistakes throw as at a visitor's, but `emit` does nothing and gives false. Each visitor's
 *   page starts its own particles.
 *
 * api/limits
 * WHAT IS THERE AND WHAT IS NOT, in the sandbox
 *
 * The language itself is there, with timers, typed arrays, `TextEncoder`, `TextDecoder`,
 * `crypto.getRandomValues`, `OffscreenCanvas` (2d) and `performance.now()`. These are not, and a
 * program that uses one fails with "... is not defined": `fetch`, `XMLHttpRequest`, `WebSocket`,
 * `EventSource`, `WebTransport`, `RTCPeerConnection`, `indexedDB`, `caches`, `BroadcastChannel`,
 * `Worker`, `SharedWorker`, `importScripts`, `postMessage`, the video, audio and image coders,
 * `navigator.gpu`, `document` and `window`. Where the host runs a program, for the check of its
 * outside and as its host half, there is less still: the language with its own objects frozen, the
 * three modules, timers, `TextEncoder`, `TextDecoder`, `crypto.getRandomValues`, `performance.now()`
 * and `structuredClone`, and no `OffscreenCanvas` and no `navigator`.
 *
 * LIMITS (all of them)
 *
 * Of the folder:
 *
 *     files of one program                              1,024
 *     bytes of one path                                   128
 *     bytes of one file                            16,777,216
 *     bytes of all the files together              67,108,864
 *     metres of the box along x and along z               232
 *     metres of the box along y                           500   (above 64: 10 times the longer of x and z)
 *
 * Of the outside:
 *
 *     vertices                                        131,072
 *     triangles                                        65,536
 *     bytes of the finished mesh                      418,126
 *     shapes                                            4,096
 *     sheets                                                5
 *     strokes on them all together                        160
 *     motions                                              32
 *     shapes that move                                     512
 *     flashes of a motion in a second                      3
 *     moving groups                                       256
 *     keys of one motion                                   64   (at least 2)
 *     seconds of one motion                               600   (at least 0.5)
 *     distinct extrusion profiles                         256
 *     milliseconds at a visitor (outsideMs)             4,000
 *     milliseconds at the host                            500
 *
 * Of the inside, by the names `block.limits` has. What would pass one is dropped and reported
 * (`limit`), and the rest is drawn:
 *
 *     bytes       1,073,741,824   attributes, indices, textures and sounds held
 *     textureSide         4,096   texels along one side of a texture
 *     lights                 32
 *     shadowLights            2   lights that cast shadows
 *     shadowSide          2,048   texels along one side of a shadow map
 *     nodes               1,024   entries of one node table
 *     nodeCost            2,048   of all the tables of one material together
 *     sampledWork         8,192   for sampled WGSL calls across all tables of one material
 *     materialTextures       12   textures one material reads
 *     frameBytes      4,194,304   of what one frame sends
 *     programBytes   67,108,864   the files together, as above
 *     voices                  8   sounds playing at once
 *     actions                32   actions shown at a time; one declared beyond that waits
 *     buffers                16   storage buffers held (their bytes count in bytes), and those world.compute() used in the last 300 frames
 *     computeWork    67,108,864   of the compute steps of one picture, each step's count x (its cost + 1)
 *     emitters                8   emitters held, each keeping births x (its spawn's cost + 16) of computeWork
 *     solids              4,096   drawn objects solid to people, each instance counted (PHYSICS)
 *     solidTriangles    300,000   triangles of those, each instance's counted
 *
 * `block.limits` has one more name, `outsideMs`, which is the row of the outside above.
 *
 * How much an inside draws has no limit: things, triangles, instances, materials and sounds are as many as
 * fit in `bytes`. What it costs is the visitor's time, before they are let in and in every picture. For
 * programs written when there were limits on them, `block.limits` still has `objects`, `triangles`,
 * `instances`, `materials` and `soundSeconds`, each `Infinity`.
 *
 * And of what a program says: 600 messages a second across the wall (a program that sends more is
 * ended), of which 20 lines of the log, each cut at 500 characters; 60 seconds for `init`.
 *
 * And of what the copies say to each other (THE OTHER END OF THE BLOCK; `app` below says what
 * happens at each): one send carries at most 4,096 bytes of JSON; one copy sends 20 times and
 * 8 KiB in about a second; a copy that is not welcomed holds 32 sends and 16 KiB; the shared state
 * is at most 12 KiB and goes out 8 times a second at the most; a frame tells of at most 64 people
 * inside; the host half is called 20 times a second, has 60 seconds for its `init`, 2 seconds to
 * answer a `frame`, 256 MiB of heap and 512 MiB in all, and is handed at most 320 events a second.
 *
 * And of what the host half keeps (`store`): a key of at most 128 characters, a value of at most 64 KiB
 * as JSON, 16 MiB in all, each key counting 64 bytes beside its own and its value's; changes go to the
 * host's disk at most 4 times and 64 KiB a second.
 *
 * And of what the host half asks of the web (`fetch`): 8 requests waiting at once and 120 in a minute; a
 * URL of at most 2,048 characters, 64 headers of at most 16 KiB together, a body of at most 64 KiB; an
 * answer of at most 1 MiB within 60 seconds, after at most 5 redirects.
 *
 * And of what the copies share (SHARED THINGS): 256 things with 64 bytes of state each and 64 bytes for
 * `person` (a number is 4, true or false 1); one visitor has 16 things at a time; one history of 256 KiB,
 * an entry at most 255 bytes of JSON. Eight times a second, 864 bytes of moving things from the host half
 * and 226 from a visitor, `person` counted; more takes turns.
 *
 * And of a visitor a program holds (HOLDING THE VISITOR): a program may begin to hold them 2 times a
 * second, must answer within 250 ms, and may stand them at most 0.5 m past a wall.
 *
 * And of physics (PHYSICS): a step of at most 0.1 s, run in steps of at most 1/60 s; a push of at most 30 m/s
 * along each axis, and 20 pushes a second; a belt of at most 20 m/s along each axis.
 * And of panels (PANELS): 64 panels, 1,024 nodes of them all together, nested 32 deep, 4,096 handles in
 * one panel over its life between two of its shape's changes, 32 KiB of text together and 1,000 characters
 * in one `value`; the pointer is told 120 times a second at most.
 *
 * api/errors
 * WHAT A FAILURE LOOKS LIKE
 *
 * `mv-host validate <folder>` prints one of three things and ends with status 0, 1 or 2 (2: the
 * folder could not be read, and each thing that is wrong is said with its file). Status 4 says that
 * the check itself could not be made on this machine, which is no word about the folder.
 *
 *     outside: ok
 *       2787 of 131072 vertices, 1616 of 65536 triangles, 35 of 500 ms
 *       reaches 17.9 x 7.83 x 23.95 m of its 18 x 8 x 24 m box
 *     program: 5 files, 19562 bytes; main.js exports outside and init
 *       this check runs the outside alone: init, enter, frame and leave were not run
 *
 *     outside: FAILED while running (not-finite)
 *       main.js:3:8: cylinder(): each coordinate and dimension must be a finite number
 *
 *     outside: REFUSED after building (mesh-outside)
 *       shape 7 (box) is 2.0000 m beyond the high face of the block's box along y
 *
 * FAILED means the program did not run to the end of `outside`: the line names the file, line and
 * column, and the kind in brackets is one of `FailureKind` below. REFUSED means the mesh was made
 * and did not pass the rule every visitor applies to it: the code in brackets is one of
 * `RefusalCode`, and a shape is named by its place in the order they were drawn, from 1. The code `sheet`
 * is the host's alone: what a wall is painted with cannot be read, or is too long. While the
 * inside runs, the page says what it refused or could not do by a `ReportKind`, which the author's
 * tools show.
 *
 * api/example
 * A WORKED EXAMPLE
 *
 * A lantern on a floor with a few stones: seen from the street as one mesh, and lit, turning and
 * humming for whoever steps in.
 *
 * block.json:
 *
 *     { "api": 2, "size": [6, 4, 6], "main": "main.js", "files": ["lantern.js", "main.js"] }
 *
 * lantern.js:
 *
 *     // The lantern's measures, shared by the outside and the inside so that both put it in one place.
 *     export const POST = 2.4, GLOBE = 0.3, AMBER = 0xffbf33;
 *
 *     // Draws the lantern around its own origin, the foot of its post.
 *     export function drawLantern(mesh) {
 *       const iron = 0x2a2d34;
 *       mesh.cylinder([0, 0.1, 0], [0, 0.18, 0], 0.22, 0.14, iron, 'metal');
 *       mesh.cylinder([0, 0.18, 0], [0, POST, 0], 0.04, 0.04, iron);
 *       mesh.ellipsoid([0, POST + GLOBE, 0], [GLOBE, GLOBE, GLOBE], AMBER, 'emissive');
 *     }
 *
 * main.js:
 *
 *     import * as THREE from 'three';
 *     import { scene, world, audio } from 'mv';
 *     import { POST, GLOBE, AMBER, drawLantern } from './lantern.js';
 *
 *     // What everybody sees from the street. Only `mesh` and `block` are used here.
 *     export function outside(mesh, block) {
 *       const [w, , d] = block.size;
 *       mesh.box(0, 0.05, 0, w - 0.02, 0.1, d - 0.02, 0x1c2733);                  // the floor, a centimetre inside the walls
 *       drawLantern(mesh);
 *       for (let i = 0; i < 12; i++) {                                            // twelve stones, in the same places everywhere
 *         const x = (block.random() - 0.5) * (w - 1), z = (block.random() - 0.5) * (d - 1);
 *         mesh.ellipsoid([x, 0.2, z], [0.2, 0.1, 0.2], 0x6f7782);
 *       }
 *     }
 *
 *     // What a visitor is in once they have stepped through the wall. Everything is made here, not at the top level.
 *     let globe, hum, voice;
 *     export function init(block) {
 *       if (world.isHost) return;                                                 // the host's copy draws nothing, and this block needs no host half
 *       const [w, , d] = block.size;
 *       scene.background = new THREE.Color(0x05070c);
 *       const floor = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, d), new THREE.MeshStandardMaterial({ color: 0x1c2733, roughness: 0.9 }));
 *       floor.position.y = 0.05;
 *       const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, POST), new THREE.MeshStandardMaterial({ color: 0x2a2d34 }));
 *       post.position.y = 0.1 + POST / 2;
 *       globe = new THREE.Mesh(new THREE.IcosahedronGeometry(GLOBE, 1), new THREE.MeshStandardMaterial({ color: 0x000000, emissive: AMBER, emissiveIntensity: 3, flatShading: true }));
 *       globe.position.y = 0.1 + POST + GLOBE;
 *       const light = new THREE.PointLight(AMBER, 40);
 *       light.position.copy(globe.position);
 *       scene.add(floor, post, globe, light, new THREE.HemisphereLight(0x8899bb, 0x10131a, 0.4));
 *       world.set({ toneMapping: 'aces', exposure: 1, post: { bloom: { strength: 0.5, radius: 0.5, threshold: 1 } } });
 *     }
 *
 *     export function enter() {
 *       if (hum === undefined) {                                                  // two seconds of a low hum, computed once
 *         const samples = new Float32Array(48000);
 *         for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin((i / 24000) * 2 * Math.PI * 110);
 *         hum = audio.buffer([samples], 24000);
 *       }
 *       voice = audio.play(hum, { loop: true, gain: 0.3 });
 *     }
 *
 *     export function frame(f) {
 *       if (world.isHost) return;                                                 // called at the host too, where there is no globe
 *       globe.rotation.y = f.time * 0.5;                                          // f.time: seconds since the program started
 *     }
 *
 *     export function leave() {
 *       voice?.stop();
 *     }
 *
 * Then: `mv-host validate <folder>` for the outside, and a look in a browser for the inside.
 *
 * The lantern is the same for everybody and needs nothing from its host. A block whose visitors
 * change something for each other has a host half that does more than return. The shortest whole
 * example is a room with a lamp that whoever steps on a plate in the floor switches for everyone. Its two ends, in short:
 *
 *     let steps = [];                                                             // the steps that were told and not seen yet
 *     function hostHalf() {                                                       // the host's copy: it decides
 *       app.state = { on: false, toggles: 0, by: 0 };
 *       app.on('toggle', (_data, from) => steps.push({ from, left: 0.5 }));       // from: the number of the visitor whose copy sent it
 *     }
 *     function hostFrame(f) {                                                     // an event is a claim: is its sender at the plate?
 *       steps = steps.filter((step) => {
 *         const who = f.others.find((other) => other.id === step.from);
 *         if (who && Math.hypot(who.position[0] - PLATE.x, who.position[2] - PLATE.z) < PLATE.radius + 1) {
 *           app.state.on = !app.state.on;
 *           app.state.toggles += 1;
 *           app.state.by = step.from;
 *           return false;
 *         }
 *         return (step.left -= f.delta) > 0;                                      // half a second for a pose to bear it out, then it is let go
 *       });
 *     }
 *
 *     export function init(block) {
 *       if (world.isHost) return hostHalf();
 *       // ... the room, the lamp and its light are made here, in a visitor's copy ...
 *       app.on('state', () => { wanted = app.state.on ? 1 : 0; });                // every copy lights the lamp from the state
 *     }
 *
 *     export function frame(f) {
 *       if (world.isHost) return hostFrame(f);
 *       const on = Math.hypot(f.me.position[0] - PLATE.x, f.me.position[2] - PLATE.z) < PLATE.radius;
 *       if (on && !standing && world.me !== 0) app.send('toggle');                // once for each step onto the plate, while the host answers
 *       standing = on;
 *       // ... the lamp fades towards `wanted` ...
 *     }
 *
 * THE TYPES
 *
 * Everything below is declared in the module 'mv', so that an editor knows it:
 * `import { scene } from 'mv'` in a program's file, and `@param {import('mv').MeshWriter} mesh` in
 * a comment above `outside`. Only `scene`, `flush`, `asset`, `world`, `emitter`, `audio`, `app`,
 * `store`, `fetch`, `wallet`, `evm`, `payments`, `hyperliquid`, `thing`, `person`, `history`, `action`, `control`, `panel` and `physics` exist when a program runs. The rest are types: the
 * shapes of what a program is handed.
 */
declare module 'mv' {
  import type { BufferGeometry, Object3D, PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three';

  // ------------------------------------------------------------------------------------------
  // The outside: the mesh writer
  // ------------------------------------------------------------------------------------------

  /** A point or a direction. */
  export type Vec3 = readonly [x: number, y: number, z: number];

  /** `'rooms'` is for a box alone (OPEN ROOMS). */
  export type Finish = 'matte' | 'metal' | 'glass' | 'emissive' | 'windows' | 'rooms';

  /** What an upright side is painted with (PAINTED WALLS). */
  export interface SheetLook {
    /** How wide and how high it is in metres, each from 0.1 to 25. */
    size: readonly [wide: number, high: number];
    /** Once over each side, and not again and again. */
    once?: boolean;
    /** What a shape with this sheet is made of from far off. Matte if left out. */
    far?: Exclude<Finish, 'rooms'>;
    /** Under the strokes, such as '#7a4436'. */
    color: string;
    finish?: SheetFinish;
    paint?: readonly SheetStroke[];
  }

  type SheetFinish = 'paint' | 'satin' | 'leather' | 'metal' | 'chrome' | 'rubber' | 'carbon' | 'glass' | 'glow';

  /**
   * One stroke on a sheet. All lengths are centimetres, x to the right and y up from the lower left corner. It is one of
   * `line`, `area`, `ring`, `disc` and `text`, or none of them for the whole sheet, and has a `color`, a `finish` or a `raise`.
   */
  export interface SheetStroke {
    /** 2 to 24 places. Say its `width`. */
    line?: readonly (readonly [x: number, y: number])[];
    /** 3 to 24 corners. With a `width` only its border. */
    area?: readonly (readonly [x: number, y: number])[];
    ring?: readonly [x: number, y: number, radius: number];
    disc?: readonly [x: number, y: number, radius: number];
    /** 1 to 8 capital letters, digits or -+./!?:# from where it begins, so high, turned by so many degrees. */
    text?: readonly [text: string, x: number, y: number, height: number, degrees?: number];
    width?: number;
    /** Such as '#7a4436'. */
    color?: string;
    finish?: SheetFinish;
    /** How far it stands out, or in if below zero, from -100 to 100. */
    raise?: number;
    /** How wide its edge is. */
    soft?: number;
    /** 0 to 100: how much of it there is, and how much of it is missing here and there. */
    strength?: number;
    patchy?: number;
    /** Only marks along the line, the ring or the border, so long and so wide: one `every` so far, or so many `times`. */
    marks?: readonly [long: number, wide: number];
    every?: number;
    times?: number;
    /** Only bars: how far apart, how wide each is, and turned by so many degrees (0 upright, 90 level). */
    ribs?: readonly [apart: number, wide: number, degrees?: number];
    /** What it goes over into, a colour or 'none', and which way in degrees: 0 along x or the line, 90 along y. */
    fade?: string | readonly [into: string, degrees?: number];
    /** A line without corners, and marks that are round. */
    smooth?: boolean;
    round?: boolean;
  }

  /** A sheet of one mesh, to be given to its shapes in place of a finish. */
  export interface Sheet { readonly sheet: number }

  /** Where something that moves is at some time, and how (WHAT MOVES). What is left out is as it was drawn. */
  export interface Pose {
    /** In metres, each up to 500 either way. */
    move?: Vec3;
    /** In degrees: around x first, then around y and then around z. */
    turn?: Vec3;
    /** How many times as large, from 0 to 7.9: all of it, or along x, y and z. */
    scale?: number | Vec3;
    /** How bright, from 0 to 1. */
    glow?: number;
  }

  export interface MotionLook {
    /** How long it takes once, from 0.5 to 600. */
    seconds: number;
    /** The pose at a time from 0 to 1. */
    at: (t: number) => Pose;
    /** How many poses are asked for, from 2 to 64. 16 if left out. */
    keys?: number;
    /** What it turns and grows around. The middle of the floor if left out. */
    around?: Vec3;
    /** How it gets from one pose to the next. `'smooth'` if left out. */
    blend?: 'smooth' | 'straight' | 'step';
  }

  /** A motion of one mesh, to be given to `moving`. */
  export interface Motion { readonly motion: number }

  /** Colours are integers from 0 to 0xffffff in RGB order. Defaults to white matte. */
  export interface MeshWriter {
    readonly shapes: number;
    readonly vertices: number;
    readonly triangles: number;
    /** A sheet for the shapes of this mesh (PAINTED WALLS). At most 5. */
    sheet(look: SheetLook): Sheet;
    /** A way of moving for shapes of this mesh (WHAT MOVES). At most 32. */
    motion(look: MotionLook): Motion;
    /** All that `draw` draws moves as one, `delay` seconds later than the motion and around a place of its own if it says one. At most 256 groups and 512 shapes in them. */
    moving(motion: Motion, draw: (mesh: this) => unknown, look?: { delay?: number; around?: Vec3 }): this;
    /** Axis-aligned, specified by centre and full dimensions. */
    box(x: number, y: number, z: number, width: number, height: number, depth: number, colour?: number, finish?: Finish | Sheet): this;
    /** Rectangular beam between two end centres. */
    beam(a: Vec3, b: Vec3, width: number, depth: number, colour?: number, finish?: Exclude<Finish, 'rooms'> | Sheet): this;
    /** Radii at the two ends. Give one end radius zero for a cone. */
    cylinder(a: Vec3, b: Vec3, baseRadius: number, topRadius: number, colour?: number, finish?: Exclude<Finish, 'rooms'> | Sheet): this;
    ellipsoid(center: Vec3, radii: Vec3, colour?: number, finish?: Exclude<Finish, 'rooms'> | Sheet): this;
    /** A strictly convex footprint of 3 to 16 corners in either winding. Omit the repeated closing point. */
    extrusion(profile: readonly (readonly [x: number, z: number])[], bottom: number, top: number, colour?: number, finish?: Exclude<Finish, 'rooms'> | Sheet): this;
  }

  /** What `outside` is told of the block. It is frozen. */
  export interface OutsideBlock {
    /** The sides of the block's box along x, y and z, in metres, as block.json has them. */
    readonly size: Vec3;
    /**
     * The next of a row of numbers from 0 up to 1, in place of Math.random(). The row is the same
     * on every machine and in every run for one version of the program, and another for another
     * version: it starts from the name of the version, which is made of every byte of the
     * program's files and of the box. It needs no `this`, so `({ size, random })` may take it apart.
     */
    random(): number;
  }

  /** What a main file exports under the name `outside`. It returns nothing, and not a promise. */
  export type Outside = (mesh: MeshWriter, block: OutsideBlock) => void;

  // ------------------------------------------------------------------------------------------
  // The inside: what the program is handed
  // ------------------------------------------------------------------------------------------

  /** The names of the limits the page keeps on one block's program. The LIMITS table above says what each counts. */
  export type LimitName =
    | 'bytes' | 'textureSide' | 'lights' | 'shadowLights' | 'shadowSide'
    | 'nodes' | 'nodeCost' | 'sampledWork' | 'materialTextures' | 'frameBytes' | 'programBytes' | 'voices'
    | 'actions' | 'outsideMs' | 'buffers' | 'computeWork' | 'emitters' | 'solids' | 'solidTriangles';

  /** What `init` is told of the block and of the machine this copy runs on. It is frozen. */
  export interface Block {
    /** The sides of the block's box along x, y and z, in metres. */
    readonly size: Vec3;
    /** What the visitor's page will hold and draw for this block. A weaker machine may be given smaller numbers than the table's. In the host's copy, which draws nothing, it is `{}`. */
    readonly limits: Readonly<Record<LimitName, number>>;
    /** What the visitor's page draws with. An inside is only started on 'webgpu' today. 'none' in the host's copy. */
    readonly backend: 'webgpu' | 'webgl2' | 'none';
    /** Whether the visitor is in a headset. Always false today. */
    readonly immersive: boolean;
    /** 32 bytes of chance that are new for every start of this copy, for an inside that should differ from visit to visit. The copies do not share them. The inside may also use Math.random(). */
    readonly seed: Uint8Array;
  }

  /**
   * What the visitor steers and presses while they are inside the box (HOLDING THE VISITOR lists the
   * keys). In the host's copy, which has no visitor, everything is at rest.
   */
  export interface Input {
    /** Where the visitor steers, with W A S D, the arrows or the stick of a touch screen: x to their right, y forwards, each from -1 to 1 and together never longer than 1. */
    readonly move: readonly [x: number, y: number];
    /** Whether a key is down now. `code` is a `KeyboardEvent.code`, as in 'KeyE'. A name that is no key a program can read throws a TypeError. */
    down(code: string): boolean;
    /** Whether a key went down since the last frame: true in the first frame it is down, and not while it is held. */
    pressed(code: string): boolean;
  }

  /**
   * What `frame` is called with: in a visitor's copy once for each picture while the visitor is
   * inside, or 20 times a second while their tab is hidden and draws none, and in the host's copy
   * 20 times a second for as long as it runs. Everything is in the
   * block's frame. The object and the arrays in it are used again for the next call: copy what you
   * keep.
   */
  export interface Frame {
    /** The moment this picture will be shown, in seconds since the program started. */
    readonly time: number;
    /** Seconds since the picture before, at most 0.1. */
    readonly delta: number;
    /** The visitor, who is inside the box. Null in the host's copy, which has no visitor. */
    readonly me: null | {
      /** Where their feet are. While this program holds them, where the page last put them. */
      readonly position: Vec3;
      /** How fast they move, in metres a second. */
      readonly velocity: Vec3;
      /** Their own head: where it is, and how it is turned as a quaternion [x, y, z, w]. The turn is where they look, also while this program draws the picture from a camera of its own. */
      readonly head: { readonly position: Vec3; readonly rotation: readonly [x: number, y: number, z: number, w: number] };
      /** Their hands, left and right. Both are null today: no page tracks hands yet. */
      readonly hands: readonly [null, null];
      /** Where they look from and which way: the head's place and its forward direction. */
      readonly ray: { readonly origin: Vec3; readonly direction: Vec3 };
      /** Whether they stand on the ground: false in a jump, in a fall and in flight. While this program holds them, whether their feet are at 0. */
      readonly grounded: boolean;
    };
    /**
     * The other people inside the box. In a visitor's copy: those the block's host has welcomed and
     * this visitor's page draws, the very objects `world.players()` gives after the local visitor;
     * nobody in a copy that was never welcomed. In the host's copy: every welcomed visitor inside
     * the box, the very objects `world.players()` gives. At most 64.
     */
    readonly others: readonly Player[];
    /** What the visitor steers and presses. */
    readonly input: Input;
    /** The size of the visitor's screen in CSS pixels, for panels on it (PANELS). 0 by 0 until the program has a panel. */
    readonly screen: { readonly width: number; readonly height: number };
    /** The node of a panel the pointer is over, and where in its panel's pixels from the top left; null over none (PANELS). */
    readonly pointer: null | { readonly panel: Panel; readonly node: PanelBox | Panel; readonly x: number; readonly y: number };
  }

  /** What a main file exports under the names `init`, `enter`, `frame` and `leave`. */
  export type Init = (block: Block) => void | Promise<void>;
  export type Enter = () => void;
  export type OnFrame = (frame: Frame) => void;
  export type Leave = () => void;

  // ------------------------------------------------------------------------------------------
  // The inside: what 'mv' gives
  // ------------------------------------------------------------------------------------------

  /** The root of everything the inside draws. What is added to it is mirrored to the visitor's page. */
  export const scene: Scene;

  /**
   * Sends what the scene holds now, without waiting for `init` or `frame` to return. Call it after
   * each stage of a long `init`, so that the page gets ready piece by piece. At most 60 a second
   * are carried out.
   */
  export function flush(): void;

  /** A CSS value as a style object in a web page takes it: a string, or a number of pixels (or of what the prop counts). */
  export type PanelValue = string | number | boolean | null | readonly [number, number] | PanelProps;
  /** CSS props by their camelCase names, and the panel's own (PANELS). What is not supported throws where it is set. */
  export interface PanelProps {
    [name: string]: PanelValue | undefined;
  }
  /** What a pointer handler is called with. */
  export interface PanelPointerEvent {
    readonly type: 'pointerdown' | 'pointerup' | 'pointerenter' | 'pointerleave';
    /** Down and up go no further up the panel. */
    stopPropagation(): void;
  }
  interface PanelNodeBase {
    onPointerDown: ((e: PanelPointerEvent) => void) | null;
    onPointerUp: ((e: PanelPointerEvent) => void) | null;
    onPointerEnter: ((e: PanelPointerEvent) => void) | null;
    onPointerLeave: ((e: PanelPointerEvent) => void) | null;
    /** Every prop, as it was set; read back what is not set as undefined. */
    [name: string]: unknown;
  }
  /** A box, a text or a picture of a panel. */
  export interface PanelBox extends PanelNodeBase {
    readonly kind: 'uiview' | 'uitext' | 'uiimage';
    /** Boxes in it, in order (of a `uiview` alone). */
    readonly boxes: readonly PanelBox[];
    /** Sets several props at once, as `panel` does. */
    set(props: PanelProps): this;
    add(...boxes: PanelBox[]): this;
    remove(...boxes: PanelBox[]): this;
  }
  /** A panel: an Object3D that holds boxes and stands in the scene or on the screen. */
  export interface Panel extends Object3D {
    readonly isPanel: true;
    readonly kind: 'ui';
    readonly boxes: readonly PanelBox[];
    /** Sets several props at once, as `panel` does: the way to change the panel's `pivot`, whose name is three's. */
    set(props: PanelProps): this;
    /** Takes boxes, and Object3Ds as any Object3D does. */
    add(...items: (PanelBox | Object3D)[]): this;
    remove(...items: (PanelBox | Object3D)[]): this;
    onPointerDown: ((e: PanelPointerEvent) => void) | null;
    onPointerUp: ((e: PanelPointerEvent) => void) | null;
    onPointerEnter: ((e: PanelPointerEvent) => void) | null;
    onPointerLeave: ((e: PanelPointerEvent) => void) | null;
    [name: string]: unknown;
  }
  /** Makes a panel or one of its boxes (PANELS). */
  export function panel(kind: 'ui', props?: PanelProps): Panel;
  export function panel(kind: 'uiview' | 'uitext' | 'uiimage', props?: PanelProps): PanelBox;

  // api/files
  /**
   * The bytes of one of the program's files, by its path from the folder, as a copy of the
   * caller's own. Throws if block.json names no such file. For the inside: `outside` reads its
   * data from modules it imports.
   */
  export function asset(path: string): ArrayBuffer;

  // api/world
  /** How the inside is drawn. The numbers in brackets are the range a setting is kept in and what it is if never set. */
  export interface WorldSettings {
    /** A scene of meshes with MeshBasicMaterial (64 at most) that the page photographs and lights the inside by, or null for none. Its `background` is a Color. */
    environment?: Scene | null;
    /** How strongly the environment lights [0 to 10, 1]. */
    environmentIntensity?: number;
    /** How much the environment is blurred when photographed [0 to 1, 0.04]. */
    environmentBlur?: number;
    /** How the picture's light is brought to the screen ['none']. The page does it after `post.output`, with the screen's colour space. */
    toneMapping?: 'none' | 'aces' | 'agx' | 'neutral' | 'reinhard';
    /** [0 to 16, 1]. */
    exposure?: number;
    /** Whether lights with `castShadow` cast shadows [true]. */
    shadows?: boolean;
    /**
     * Whether the page draws the people who are inside the box [true]: each with their ordinary
     * avatar, where the page knows them to be. Light does not fall on them and they cast no shadow; the
     * fog, the tone mapping and `post` apply to them as to the rest of the picture, and a `mirror` shows
     * them. They cost the program nothing: they are not in `scene` and count toward none of
     * `block.limits`. A program that draws people itself, from `frame.others`, sets this to false, or everybody is there twice. False hides those alone whom
     * `frame.others` gives, from the picture of the first `frame` that gives them to that of the last: draw
     * each of them in all of those. Somebody inside whom this copy does not know is drawn by the page
     * all the same: whoever the host has not welcomed, which is everybody while `world.me` is 0. It may
     * change at any time.
     *
     * It says nothing of the visitor themselves. While they see themselves from behind the page draws
     * them, whatever this is, and while the program holds them it does not. So draw the first of
     * `world.players()`, who is the visitor, only while you hold them.
     */
    people?: boolean;
    /** Whether the visitor may fly inside the box [true]. Set to false, whoever flies in falls to the floor and the key does nothing. They still jump, and nothing changes outside. It may change at any time. */
    fly?: boolean;
    /** Open by default. Solid walls and roof hold the visitor inside (ENTRY AND EXIT). */
    walls?: 'open' | 'solid';
    /** Arrival in a solid block. Replaces doors. Null clears all arrivals. */
    spawn?: Vec3 | null;
    /** Facing in radians left of -Z, given with spawn [0]. */
    yaw?: number;
    /** Legacy settings for existing blocks. Up to 8 named exits and arrivals. Null or [] clears all arrivals. */
    doors?: readonly Door[] | null;
    /** The last steps of the picture. null puts all of it back. */
    post?: {
      /** The glow of what is bright: strength [0 to 3, 0], radius [0 to 1, 0.5], threshold [0 to 100, 1]. */
      bloom?: { strength?: number; radius?: number; threshold?: number };
      /**
       * Contact shadows: corners, and where things stand on or near each other, are darker. `intensity`
       * [0 to 4, 1] is how dark; `radius` [0.02 to 4, 0.5] is how far off, in metres, a thing still darkens
       * another: 0.2 to 0.5 for a room, 1 and more for a street. Without it things seem to float. It
       * costs a weak graphics card a few milliseconds a frame.
       */
      ao?: { intensity?: number; radius?: number };
      /**
       * Smooths the picture over several frames [false]: thin bars, the edges of shadows, fine patterns and
       * glints no longer break up into dots or shimmer. Outlines are smoothed without it. The picture is a little
       * softer for it, above all in motion, and what is thin and fast is lost: rain, sparks, the glitter of
       * a moving sea. Leave it off where those matter. Cheap. `sceneColor` in `output` is the picture after both.
       */
      antialias?: boolean;
      /** Darkens the corners [0 to 1, 0]. */
      vignette?: number;
      /** Film grain [0 to 0.1, 0]. */
      grain?: number;
      /** The picture's last colour as a node of 'three/tsl', made of `sceneColor`, `sceneDepth`, `scenePosition`, `bloom` and `screenUV`. It replaces the bloom, vignette and grain above, and not `ao` and `antialias`. */
      output?: object;
    } | null;
    /** Compute steps (COMPUTE STEPS, under WHAT 'three/tsl' IS), run in this order before every picture of the inside. Null or [] for none. */
    compute?: readonly object[] | null;
  }

  /** Legacy named exit and arrival in the block's frame. For new enclosed rooms use spawn (ENTRY AND EXIT). */
  export interface Door {
    /** What `world.leave()` calls it: 1 to 64 characters, no two doors alike. */
    readonly name: string;
    /** The wall it is in: the one at +x, -x, +z or -z of the box's middle. */
    readonly wall: '+x' | '-x' | '+z' | '-z';
    /** Where its middle is along its wall, from the wall's middle, in metres [0]: along z in the walls at +x and -x, along x in the others. */
    readonly at?: number;
    /** Legacy dimensions in metres, width [1.6, at least 0.8], height [2.4, at least 1.8]. Entry is possible anywhere along a wall. */
    readonly width?: number;
    readonly height?: number;
    /** Where the visitor arrives if this door is closest to their entry point. */
    readonly arrive: Vec3;
    /** Which way they face then, as `control`'s `yaw` [away from the door, into the box]. */
    readonly yaw?: number;
  }

  /** A hand of somebody inside the box: where it is and how it is turned, in the block's frame. */
  export interface Hand {
    readonly position: Vec3;
    readonly rotation: readonly [x: number, y: number, z: number, w: number];
  }

  /**
   * Somebody inside the box, in the block's frame. The object is written over at every frame: copy
   * what you keep.
   */
  export interface Player {
    /** The number this visitor goes by in this block: whole, from 1 up, given out by the block's host for one visit and never again. It says nothing of who they are. */
    readonly id: number;
    /** Where their feet are. */
    readonly position: Vec3;
    /**
     * Their head: where it is, and how it is turned as a quaternion [x, y, z, w]. While their program holds them
     * (HOLDING THE VISITOR) it is turned as `player.yaw` says, and looks up and down as they do.
     */
    readonly head: { readonly position: Vec3; readonly rotation: readonly [x: number, y: number, z: number, w: number] };
    /** Their hands, left and right, each null while it is not tracked. */
    readonly hands: readonly [Hand | null, Hand | null];
    /** What their copy says of them with `person`, at the moment they are shown at: the start values until it has. A claim, as an event is. */
    readonly state: any;
  }

  export const world: {
    /** Changes the settings named and leaves the others. In the host's copy, which draws nothing, it does nothing. */
    set(settings: WorldSettings): void;
    /**
     * Returns the visitor to their entry point or, with a name, to the named exit (ENTRY AND EXIT).
     * Someone who walked into an open block leaves at the nearest wall. Only works inside, at the
     * visitor. Throws for a name no door has.
     */
    leave(door?: string): void;
    /**
     * Adds a speed, [x, y, z] in metres a second in the block's frame, to the visitor the next time the page moves
     * them (PHYSICS): each number held to 30, at most 20 pushes a second, more dropped and said once in the log.
     * Nothing while the program holds them, while they are outside the box, and in the host's copy. Throws for
     * what is not three finite numbers.
     */
    push(velocity: Vec3): void;
    /** Runs compute steps once, before the next picture and before the steps of `set({ compute })`, also those set in the same frame: to fill or reset buffers. The steps of one call run in one picture; calls that together cost more than one picture's `computeWork` or 16 steps run in the pictures after, in order. What a call uses is held for 300 frames after it (COMPUTE STEPS). Some tens of steps wait, and the oldest calls beyond are let go and reported. Nothing in the host's copy. */
    compute(...steps: object[]): void;
    /** True in the host's copy of the program, its host half, and false in a visitor's. It never changes. False too while the host checks the program's outside. */
    readonly isHost: boolean;
    /**
     * The number this copy's visitor goes by. 0 in the host's copy, and in a visitor's until its
     * host has welcomed it and again when the host half is gone, until the next welcome. A copy
     * whose host runs no host half stays at 0.
     */
    readonly me: number;
    /**
     * Everyone inside the box that this copy knows of, as a new list. In a visitor's copy the local
     * visitor is the first, with `world.me` as `id`, and the others are the objects of
     * `frame.others`. A visitor's copy knows of nobody while its own visitor is outside the box. In
     * the host's copy it is everyone of `frame.others`.
     */
    players(): Player[];
  };

  /** The type of a number an emit carries to its spawn. */
  export type EmitType = 'float' | 'vec2' | 'vec3' | 'vec4';

  /** A value an emit carries: a number for 'float'; for the others an array of their size, or a three Vector2, Vector3, Vector4, Quaternion or Color of their size. */
  export type EmitValue = number | ArrayLike<number>
    | { readonly x: number; readonly y: number; readonly z?: number; readonly w?: number }
    | { readonly r: number; readonly g: number; readonly b: number };

  /** What a spawn is given: a node for each param, and these. */
  export type Spawned<P extends Record<string, EmitType>> = { readonly [K in keyof P]: any } & {
    /** Which of its emit's particles this one is, from 0 to count - 1 (a float node). */
    readonly nth: any;
    /** How many particles its emit started (a float node). */
    readonly count: any;
    /** A float node from 0 to 1, new at each call (at most 32 calls in a spawn), of this particle's own. */
    rand(): any;
  };

  export interface EmitterOptions {
    /** The most particles it starts in one picture: whole, from 1 to `capacity`; by default the smaller of `capacity` and 4,096. Each one keeps (its spawn's cost + 16) of every picture's `computeWork`. */
    births?: number;
  }

  /** Particles the program starts on the GPU (COMPUTE STEPS, EMITTERS). */
  export interface Emitter<P extends Record<string, EmitType> = {}> {
    /** The slots it gives out in turn. */
    readonly capacity: number;
    /** The most particles it starts in one picture. */
    readonly births: number;
    /**
     * Starts `count` particles (rounded down, cut to `births`) carrying `values` (a name left out is 0),
     * before the next picture of the inside, once, after the calls of world.compute() made before it.
     * A `count` that is no number, a name not in its params, a number that is not finite or an array of
     * the wrong length throws. A number past +-1e30 is held to it. Gives false, and starts nothing, when
     * `count` is under 1, in the host's copy, after `dispose()`, or when this frame has emitted 64 times
     * already. True otherwise, which does not promise a picture: an emit that waits a quarter of a
     * second is let go, and the page may have refused the emitter (`material-refused`, `limit`).
     */
    emit(count: number, values?: { readonly [K in keyof P]?: EmitValue }): boolean;
    /** Lets it go: it starts nothing more, and another emitter may write its buffers. The buffers are kept as any buffer is. */
    dispose(): void;
  }

  /**
   * Makes an emitter of `capacity` slots (whole, at most the count of every buffer `spawn` writes) whose
   * emits carry `params`: names of a letter and then up to 31 letters, digits or `_`, not `nth`, `count`
   * or `rand`, of at most 16 numbers together. `options` holds `births` alone. A buffer is written by
   * one emitter at most, until it is disposed. Make it outside any `Fn`, as a buffer is made. Throws
   * for each of these, also in the host's copy.
   */
  export function emitter<P extends Record<string, EmitType>>(capacity: number, params: P, spawn: (made: Spawned<P>) => void, options?: EmitterOptions): Emitter<P>;

  /**
   * How the copies of a block's program speak with each other: a visitor's copy with the host's, and
   * the host's with every visitor's. What else they share are the things declared below.
   */
  export const app: {
    /**
     * The block's shared state: plain JSON data (null, true and false, finite numbers, strings,
     * arrays, plain objects), at most 12 KiB as JSON, under top-level keys of at most 64 characters.
     *
     * In the host's copy it is a plain object: write to it, or assign a new one. After `init`,
     * after each `frame` and after each batch of events the keys that changed are sent to the
     * visitors' copies, at most 8 times a second: a value that changes faster may never be seen in
     * between. A state that is too large or cannot be written as JSON is not sent, and the log says
     * why.
     *
     * In a visitor's copy it is a frozen copy of what the host last sent, `{}` until the host has
     * welcomed this copy. Writing to it throws. Every change gives `app.state` a NEW object, so
     * read it again when the `state` event comes. `init` never waits for it.
     *
     * The state belongs to ONE RUN of the host's copy and is kept nowhere else. A host half that is
     * started again (a new version of the folder, a reload, after it was ended) starts from what its
     * `init` writes, and welcomes every visitor's copy again with that. Between the end of one run
     * and the welcome of the next, a visitor's copy keeps the last state it was sent. What must
     * outlast a run goes in `store`, and the host half writes it into the state again in `init`.
     */
    state: Record<string, unknown>;
    /**
     * Sends an event: from a visitor's copy to the host's, from the host's copy to every visitor's.
     * `name` is a letter and then up to 31 letters, digits and `_ . : -`. `data` is anything JSON
     * can write, at most 4,096 bytes as JSON, or nothing. Gives true if the message was sent or is
     * held to be sent, and false if it was not: more than 20 sends or 8 KiB in about a second. A
     * name that is none, the name of an event the runtime raises, data that JSON cannot write and
     * data that is too large throw.
     *
     * A visitor's copy that its host has not welcomed yet holds up to 32 messages and 16 KiB, and
     * sends them in order once it is welcomed; one more gives false. What is held when the host half
     * goes away is dropped. The host's copy sends to the visitors it has welcomed at that moment,
     * and to nobody if there are none. Nothing says whether a message arrived: whoever needs an
     * answer asks again.
     */
    send(name: string, data?: unknown): boolean;
    /** The host's copy only: sends an event to the copy of the one visitor who goes by `id`, if it is welcomed now, and to nobody otherwise. In a visitor's copy it throws. */
    sendTo(id: number, name: string, data?: unknown): boolean;
    /**
     * Calls `fn(data, from)` for every event of that name. `from` is the number of the visitor
     * whose copy sent it, in the host's copy, and 0 in a visitor's. `from` is true whatever the
     * sender wrote; `data` is whatever the other copy, or someone who changed it, chose to send.
     *
     * Three names are raised by the runtime itself and can never be sent: 'enter' `fn(id)` when
     * someone else is inside the box who was not at the frame before, 'leave' `fn(id)` when someone
     * who was is not any more, and 'state' `fn(keys)` in a visitor's copy with the top-level keys of
     * `app.state` that changed, and once for every welcome with the keys that differ from what the
     * copy had (perhaps none). The local visitor's own coming and going are the program's exported
     * `enter` and `leave`.
     */
    on(name: string, fn: (data: any, from: number) => void): void;
    /** Takes back what `on` was given. */
    off(name: string, fn: (data: any, from: number) => void): void;
  };

  // api/storage
  /**
   * What the block's host keeps for the program on the host's own machine: it outlasts every restart of
   * the host half and every new version of the program, and every restart of the host where the host
   * keeps it on disk, as `mv-host` does unless told otherwise. A HOST THAT KEEPS IT IN MEMORY LOSES
   * IT WHENEVER THAT HOST RESTARTS: write a program that comes up whole with an empty store, and treat
   * what is kept as a gain, not a promise. The host's copy only:
   * in a visitor's copy every member throws, and there is no way for a visitor's copy to read it but to
   * ask the host half with an event.
   *
   * A key is text of 1 to 128 characters. A value is plain JSON data, at most 64 KiB as JSON. The
   * store holds at most 16 MiB, each key counting its own bytes, its value's and 64 more. A key that
   * is none, a value JSON cannot write, one that is too large and one that would make the store too
   * large throw, and nothing of it is kept.
   *
   * It is read whole before the program's files load, so every read is at once and in this copy, as is
   * every write. The changes go on to the host's disk after the call, the latest of a key winning, at
   * most 4 times and 64 KiB a second; what had not gone yet when the host half ends or the host stops
   * may be lost. Keep what you write small and seldom: a score when it changes, not a position every
   * frame. The block's owner can read all of it: it is no place for anyone's secrets. It knows nobody:
   * a visitor's number is for one visit, so key nothing by it that should outlast the visit.
   *
   * To keep the shared state across restarts, take it back in the host half's `init` and keep it
   * wherever it may have changed; setting a key to the value it holds writes nothing:
   *
   *     if (world.isHost) Object.assign(app.state, store.get('state') ?? {});   // in init
   *     if (world.isHost) store.set('state', app.state);                         // in frame
   */
  export const store: {
    /** A new copy of the value of `key`, or undefined if it holds none. */
    get(key: string): any;
    /** Whether `key` holds a value. */
    has(key: string): boolean;
    /** Keeps `value` under `key`; the value it holds already writes nothing. `undefined` is no value: take a key away with `delete`. */
    set(key: string, value: unknown): void;
    /** Takes `key` away. Gives whether it held a value. */
    delete(key: string): boolean;
    /** The keys that start with `prefix` (every key without one), in the order of their characters, as a new list. */
    keys(prefix?: string): string[];
    /** What the store counts now, of the 16 MiB it may: every key's bytes, its value's and 64 more. */
    readonly bytes: number;
  };

  // api/http
  /**
   * Asks a site on the web, from the block's host: the host makes the request and hands the answer back.
   * The host's copy only: in a visitor's copy it rejects, and a visitor's copy asks the host half with an
   * event instead. Any site may be asked, over `https:` alone, and only at a public address: never the
   * host's own computer or home network. Nothing of the host's own, cookies or files, is ever sent.
   *
   * `method` is GET (the default), HEAD, POST, PUT, PATCH or DELETE. `headers` is an object of names and
   * values, or a list of [name, value]; the host sets `host`, `cookie`, `origin`, `referer`,
   * `user-agent`, the length and the encoding, and any `sec-` or `proxy-` header, and a request that
   * names one of those rejects. `body` is text (sent as UTF-8, `text/plain` unless a `content-type`
   * says otherwise), an ArrayBuffer or a typed array, none for GET and HEAD. Send JSON as
   * `{ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }`.
   *
   * The promise is kept with the answer for every status, 404 and 500 among them (`ok` says whether it
   * was 2xx), and rejects when no answer came: a site out of reach, a refused URL, a redirect to a
   * private address or a sixth one, an answer over 1 MiB or none within 60 seconds, or a host that
   * makes no requests. A request that does not fit the limits (below) rejects at once.
   *
   * `mv-host` makes the requests. Catch a rejection and do without the answer: a site can be down, and a
   * host may be one that makes none.
   *
   * SECRETS. A key of a paid API is not the program's to know: the program is code everybody who visits
   * runs. `mv-host` keeps such keys in a file of its own (`mv-host run --secrets <file>`), each
   * tied to one site, and the program writes `{{NAME}}` where one goes, in the URL, a header or the
   * body: `headers: { authorization: 'Bearer {{OPENAI_KEY}}' }`. The host puts the key in only for the
   * site it is tied to, refuses the request for any other, and takes the key out of the answer. A
   * `{{NAME}}` the host has no secret of is sent as it stands.
   *
   * Everyone who visits can make the host half ask: a request a visitor's event leads to is the host's
   * to pay for, and the host's address the site sees. Ask on behalf of visitors with care, and keep
   * what the answers bring in `store` rather than asking again.
   *
   *     const answer = await fetch('https://api.example.com/v1/price?coin=btc');
   *     if (answer.ok) app.state.price = (await answer.json()).usd;
   */
  export function fetch(url: string, options?: FetchOptions): Promise<FetchResponse>;

  /** What a request is: its method, its headers and its body. */
  export interface FetchOptions {
    method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    headers?: Record<string, string> | [name: string, value: string][];
    body?: string | ArrayBuffer | ArrayBufferView | null;
  }

  /** An answer, whole: its body was read before the promise was kept. */
  export interface FetchResponse {
    /** Whether the status is from 200 to 299. */
    readonly ok: boolean;
    readonly status: number;
    /** The URL the answer came from at last, after redirects. */
    readonly url: string;
    /** The answer's headers, names in lower case; a name that came twice has its values joined by ', '. Set-Cookie is never among them. */
    readonly headers: { get(name: string): string | null; has(name: string): boolean; entries(): [name: string, value: string][] };
    /** The body as UTF-8 text. */
    text(): Promise<string>;
    /** The body as JSON. Rejects if it is none. */
    json(): Promise<any>;
    /** The body's bytes, a new copy at each call. */
    arrayBuffer(): Promise<ArrayBuffer>;
  }

  /** Numbers and booleans by name. The names and kinds are those of the start values, for good. */
  export type State = Record<string, number | boolean>;
  export type Values<S extends State> = { [K in keyof S]: S[K] extends boolean ? boolean : number };

  export interface Thing<S extends State = {}> {
    readonly name: string;
    /** Whether this copy moves it now. Where it is false, what is written to the thing is undone by the next frame, and the log says so once. */
    readonly mine: boolean;
    /** The number of the visitor who has it, as `Player.id`. 0: the host half. */
    readonly owner: number;
    /** In the block's frame, held to the box. Change it in place. */
    readonly position: Vector3;
    readonly quaternion: Quaternion;
    /** In metres a second. Write it where `mine` is true. Elsewhere it is how fast the thing is seen to move. */
    readonly velocity: Vector3;
    /** Write to its members where `mine` is true. */
    readonly state: Values<S>;
    /** Takes it from whoever has it. Call it before you change the thing. */
    take(): void;
    /** Hands it to the host half as it is, speed and all. Does nothing where it is not `mine`. */
    give(): void;
  }

  /** Declares a thing, by a name of its own. */
  export function thing<S extends State = {}>(name: string, start?: { position?: Vec3; yaw?: number; state?: S }): Thing<S>;

  /** What this copy says of its own visitor: write to it whenever it changes. The others read it as `state` of that `Player`. Once in a program. */
  export function person<S extends State>(start: S): Values<S>;

  /**
   * What has happened for good, in the order the host half added it. `add(entry, late)` is called once for each entry in
   * every copy, the host half's too, which draws nothing. `late` is true for what is older than a second, as everything is
   * to somebody who has just come: no flight, no sound and no sparks for those. `clear()` is called when it is emptied.
   * In a visitor's copy both are called after `init`, between two frames, and also while the visitor is outside. Once in
   * a program.
   */
  export function history<E>(does: { add(entry: E, late: boolean): void; clear(): void }): {
    /** For the host half, or a copy whose `world.me` is 0; elsewhere it throws: send the host half an event. At most 255 bytes of JSON. False if it is full: `clear()` it and begin a new round. */
    add(entry: E): boolean;
    clear(): void;
  };

  // api/actions
  /** What an action is: what the prompt says, where it is, how near the visitor must be, and what happens. */
  export interface ActionOptions {
    /** What the prompt says: up to 40 characters of one line. */
    label?: string;
    /** Where it is: an Object3D of the scene, whose place is read again as it moves, or [x, y, z] in the block's frame. */
    at: object | Vec3;
    /** How near the visitor must be, in metres. */
    distance?: number;
    /** Called in this copy when the visitor uses the action. */
    onTrigger: () => void;
  }

  /**
   * Offers the visitor something to do at a place: while they are inside the box and within
   * `distance` metres of `at` (0.5 to 8, 2 if none is given), the page may show `label` as a prompt,
   * and calls `onTrigger()` in this copy when the visitor uses it. It happens at that visitor alone:
   * the host and the others learn of it only if the program sends. A label is up to 40 characters of
   * one line. At most 32 actions are shown at a time; one declared beyond that waits until another is
   * removed. In the host's copy `action` does nothing. Today no page shows a prompt.
   */
  export function action(options: ActionOptions): {
    /** Changes what is named and leaves the rest. */
    set(change: { label?: string; at?: object | Vec3; distance?: number }): void;
    /** Takes the action away. */
    remove(): void;
  };

  // api/audio
  /** A sound that is playing. */
  export interface Voice {
    /** Changes how loud it is (0 to 1) and how fast it plays (0.25 to 4). */
    set(change: { gain?: number; rate?: number }): void;
    /** Ends it. */
    stop(): void;
  }

  export const audio: {
    /**
     * Hands over samples: one Float32Array for each channel (1 or 2), all of one length, and how
     * many of them make a second (8,000 to 96,000). The arrays are MOVED away: the page plays them
     * and the program cannot read them again. Returns the buffer's number.
     */
    buffer(channels: Float32Array[], sampleRate: number): number;
    /**
     * Plays a buffer: `loop` [false], `gain` [0 to 1, 1], `rate` [0.25 to 4, 1]. It is heard while
     * the visitor is inside and is stopped when they step out, so start it in `enter`. At most 8
     * play at once.
     */
    play(buffer: number, options?: { loop?: boolean; gain?: number; rate?: number }): Voice;
  };

  /**
   * A program's hold on its visitor, from `control.take`. Write to `player` and `camera`: they are read
   * after each `frame` has returned.
   */
  export interface Control {
    /**
     * True from the take until the program releases or throws, the visitor leaves, or the program
     * stops responding too often. Once false it stays false. It is true at once, one or two
     * frames before the page has the visitor where `player` says, and stays true through a short silence.
     */
    readonly held: boolean;
    /** Where the visitor stands, in the block's frame, and which way they face: `yaw` in radians about +Y, 0 facing -Z, a positive yaw to the left, as `Object3D.rotation.y`. The others inside see them there. */
    readonly player: { readonly position: Vector3; yaw: number };
    /** The camera the picture is drawn from: its place and turn in the world, so it may be the child of a thing in the scene, and its `fov` [20 to 100, 50]. Near, far, aspect and zoom are the page's. */
    readonly camera: PerspectiveCamera;
    /** Gives the visitor back where the last frame before this one put them. The handle is of no more use then. */
    release(): void;
  }

  export const control: {
    /**
     * Takes the visitor: from now on the program says where they stand and what they see (HOLDING THE
     * VISITOR). Call it in `enter` or later. What of `player` and `camera` is not written by the first
     * `frame` is the visitor's own place and look. While the program holds its visitor another call gives
     * the same handle; after a release it gives a new one.
     *
     * The handle holds nobody from the start (`held` is false) if the visitor is not inside the box, if
     * the page refused control after repeated silences this visit, or in the host's copy.
     */
    take(): Control;
  };

  // ------------------------------------------------------------------------------------------
  // Physics: the program's own world (PHYSICS)
  // ------------------------------------------------------------------------------------------

  /** A turn: [x, y, z, w]. */
  export type Quat = readonly [x: number, y: number, z: number, w: number];
  /** A point or a direction as an array, or as a three Vector3. */
  export type Point = Vec3 | Vector3;
  /** A turn as an array, or as a three Quaternion. It need not be of length 1, and must not be 0. */
  export type Turn = Quat | Quaternion;

  export type BodyKind = 'static' | 'kinematic' | 'dynamic';

  export interface BodyOptions {
    /** Where it is, and how it is turned: the bound object's, if it has one, else the origin, unturned. */
    position?: Point;
    quaternion?: Turn;
    /**
     * An object of the scene the body is bound to: a dynamic body puts it where it is after each step, a kinematic one
     * follows it as by `moveTo` at each step, a static one follows it by `teleport` when it moves. One body to an object.
     * A bound body with no shape when the next step or query comes takes the object's drawn geometry.
     */
    object?: Object3D;
    /** Dynamic: its mass in kilograms, which wins over `density`. */
    mass?: number;
    /** Dynamic: kilograms a cubic metre of its shapes [1000]. */
    density?: number;
    /** Dynamic: how it is slowed [0], and its turning [0.05]. */
    linearDamping?: number;
    angularDamping?: number;
    /** Dynamic: whether what is small and fast is kept from passing through what is thin [false]. */
    ccd?: boolean;
    /** Dynamic: the axes along which it does not move, and those about which it does not turn. */
    lock?: { position?: readonly [x: boolean, y: boolean, z: boolean]; rotation?: readonly [x: boolean, y: boolean, z: boolean] };
    /** Dynamic: false, and it does not fall [true]. */
    gravity?: boolean;
    /** Dynamic and kinematic: it starts asleep [false]. */
    asleep?: boolean;
  }

  /** What a shape is: half the sides of a box, a sphere's radius, a capsule standing along y, a hull of points, or triangles (not for a dynamic body). */
  export type ShapeSpec =
    | { box: Vec3 }
    | { sphere: number }
    | { capsule: readonly [radius: number, halfHeight: number] }
    | { convex: Object3D | BufferGeometry | Float32Array }
    | { mesh: Object3D | BufferGeometry | { positions: ArrayLike<number>; indices: ArrayLike<number> } };

  export interface ShapeOptions {
    /** Where it is from the body's origin, and how it is turned there. */
    offset?: Point;
    rotation?: Turn;
    /** [0.5] */
    friction?: number;
    /** How much it bounces [0 to 1, 0]. */
    restitution?: number;
    /** It stops nothing and tells who comes in and goes out [false]. */
    trigger?: boolean;
    /** The layer it is on [0 to 15, 0], and a bit for each layer it meets [0xffff]. */
    layer?: number;
    mask?: number;
  }

  /** A shape of a body. */
  export interface Shape {
    readonly id: number;
    readonly body: Body;
    readonly trigger: boolean;
    /** Takes it off its body. A dynamic body's mass is made again from the shapes left. */
    remove(): void;
  }

  /** A body of the program's world. Its calls throw once it is removed. */
  export interface Body {
    readonly id: number;
    readonly kind: BodyKind;
    /** The object it is bound to, or null. */
    readonly object: Object3D | null;
    /** Where it is, how it is turned and how fast it goes, as the last step left it, in the block's frame. Read them; do not write them. */
    readonly position: Vector3;
    readonly quaternion: Quaternion;
    readonly velocity: Vector3;
    /** In radians a second, about each axis. */
    readonly angularVelocity: Vector3;
    /** Whether it lies still and is not stepped. A static body always does. */
    readonly asleep: boolean;
    readonly removed: boolean;
    shape(shape: ShapeSpec, options?: ShapeOptions): Shape;
    /** Dynamic: sets how fast it goes, and turns if `angular` is given. */
    setVelocity(linear: Point, angular?: Point): void;
    /** Dynamic: pushes it with a force in newtons through the whole of the next step, at a point of the block's frame if given (which turns it too). */
    addForce(force: Point, at?: Point): void;
    /** Dynamic: kicks it once, in newton-seconds, at a point if given. */
    addImpulse(impulse: Point, at?: Point): void;
    /** Dynamic: turns it with a torque in newton-metres through the whole of the next step. */
    addTorque(torque: Point): void;
    /** Kinematic: where it is at the end of the next step. It pushes and carries what is dynamic on its way. */
    moveTo(position: Point, quaternion?: Turn): void;
    /** Puts it there at once, with its speed as it was; a dynamic body's object follows. */
    teleport(position: Point, quaternion?: Turn): void;
    wake(): void;
    sleep(): void;
    /** Takes it, its shapes and its joints away. Whoever was in one of its triggers leaves it, as the next step says. */
    remove(): void;
  }

  export type JointKind = 'fixed' | 'hinge' | 'ball' | 'slider' | 'rope' | 'spring';

  /** What a joint is (PHYSICS, JOINTS): each is for the kinds named there, and one for another kind throws. */
  export interface JointOptions {
    /** Where they are joined, in the block's frame [b's place]; for a rope or a spring, its end on `a` [a's place, or b's where a is null]. */
    at?: Point;
    /** A rope's or a spring's end on `b` [b's place]. */
    to?: Point;
    /** Hinge and slider: the way it turns about or slides along [1, 0, 0]; ball: the middle of its swing [from `at` to b]. */
    axis?: Point;
    /** Hinge: radians from where it starts; slider: metres; ball: `max`, the widest swing; rope: `max`, its length; spring: the lengths it rests between. */
    min?: number;
    max?: number;
    /** Hinge: radians a second by the right hand about the axis, and newton-metres at most; slider: metres a second and newtons. Null for none. */
    motor?: { speed: number; force?: number } | null;
    /** Spring: newtons a metre [100] and newton-seconds a metre [2]. Hinge and ball: soft limits. Rope: elastic. */
    stiffness?: number;
    damping?: number;
    /** The force in newtons at which it snaps, and the twist in newton-metres [never]. */
    breaks?: number;
  }

  export interface Joint {
    readonly id: number;
    readonly kind: JointKind;
    /** Whether it snapped (`breaks`). A broken joint holds nothing. */
    readonly broken: boolean;
    /** Changes its motor, limits and spring, and leaves what is not named. */
    set(change: { motor?: { speed: number; force?: number } | null; min?: number; max?: number; stiffness?: number; damping?: number }): void;
    remove(): void;
  }

  /** What happened in a step. The array and these objects are used again by the next step: copy what you keep. */
  export type PhysicsEvent =
    | {
      readonly type: 'contact';
      /** The two bodies that began to touch, null for the ground and what is drawn; one of them is dynamic. */
      readonly a: Body | null;
      readonly b: Body | null;
      readonly shapeA: Shape | null;
      readonly shapeB: Shape | null;
      /** The drawn objects, or the objects the bodies are bound to, or null. */
      readonly objectA: Object3D | null;
      readonly objectB: Object3D | null;
      /** The middle of where they touch. */
      readonly point: Vec3;
      /** The way from b towards a. */
      readonly normal: Vec3;
      /** How hard, in newton-seconds. */
      readonly impulse: number;
      /** How fast they came together, in metres a second. */
      readonly speed: number;
    }
    | { readonly type: 'enter' | 'leave'; readonly trigger: Shape; readonly other: Shape }
    | { readonly type: 'broke'; readonly joint: Joint };

  /** What a query found. */
  export interface Hit {
    /** Null for the ground and what is drawn. */
    readonly body: Body | null;
    readonly shape: Shape | null;
    /** The drawn object, or the object the body is bound to, or null. */
    readonly object: Object3D | null;
    /** Where, and the way the surface faces there; null for an overlap. */
    readonly point: Vec3 | null;
    readonly normal: Vec3 | null;
    /** How far along the ray or the sweep; 0 for an overlap. */
    readonly distance: number;
  }

  export interface QueryOptions {
    /** The layers it meets [0xffff]. */
    mask?: number;
    /** A body or bodies it passes through. */
    ignore?: Body | readonly Body[];
    /** Whether it meets triggers [false]. */
    triggers?: boolean;
  }

  /** The shape of a sweep or an overlap. */
  export type QueryShape = { box: Vec3 } | { sphere: number } | { capsule: readonly [radius: number, halfHeight: number] };

  /**
   * The program's own PhysX world (PHYSICS). There in every copy; everything of it but `start` and `ready` throws
   * until `start()` has resolved, and `start()` rejects where there is no physics (the check of `outside`).
   */
  export const physics: {
    /** Loads PhysX into this copy and makes its world, once: a second call gives the first promise. `gravity` [0, -9.81, 0]; `ground` [true], a plane at y = 0. */
    start(options?: { gravity?: Point; ground?: boolean }): Promise<void>;
    /** Whether `start()` has resolved. */
    readonly ready: boolean;
    /** In metres a second squared: read as a new array, and set. Setting it wakes every dynamic body. */
    gravity: Vec3;
    body(kind: BodyKind, options?: BodyOptions): Body;
    /** Joins `b` to `a`, or to the world where `a` is null. One of the two is dynamic. */
    joint(kind: JointKind, a: Body | null, b: Body, options?: JointOptions): Joint;
    /** Steps the world by `dt` seconds, brought into 0 to 0.1, in steps of at most 1/60 s, and gives what happened. */
    step(dt: number): readonly PhysicsEvent[];
    /** The nearest hit along a ray, or null. `direction` need not be of length 1. `far` [1000]. */
    raycast(origin: Point, direction: Point, far?: number, options?: QueryOptions): Hit | null;
    /** The nearest hit of a shape moved along a direction, or null. */
    sweep(shape: QueryShape, position: Point, quaternion: Turn | null, direction: Point, far?: number, options?: QueryOptions): Hit | null;
    /** Everything a shape there touches. */
    overlap(shape: QueryShape, position: Point, quaternion: Turn | null, options?: QueryOptions): Hit[];
  };

  /** An EIP-712 message for the connected chain. See WALLETS. */
  export interface WalletTypedData {
    domain: { chainId: number; name?: string; version?: string; verifyingContract?: string; salt?: string };
    types: Record<string, readonly { name: string; type: string }[]>;
    primaryType: string;
    message: Record<string, unknown>;
  }

  /** The visitor's selected account for this visit. See WALLETS. */
  export const wallet: {
    readonly connected: boolean;
    readonly address: string | null;
    readonly chainId: number | null;
    connect(): Promise<string>;
    /** Stops this block's access. The extension may still remember this site. */
    disconnect(): Promise<string>;
    /** Separate press. Requests a network configured in the wallet. Recheck chainId after it resolves. */
    switchChain(chainId: number): Promise<string>;
    /** Separate press. Review an EIP-712 message and return its verified hex signature. */
    signTypedData(typed: WalletTypedData): Promise<string>;
    /** Recheck connected, address and chainId. Returns a function to stop listening. */
    on(name: 'change', callback: () => void): () => void;
  };

  export interface EvmCall {
    chainId: number;
    to: string;
    data?: string;
    value?: bigint;
  }

  export const evm: {
    /** eth_call at latest, with the connected address as sender. Returns hex bytes. */
    read(call: EvmCall): Promise<string>;
    /** Ask the visitor to review a transaction. Resolves to the submitted hash. */
    sendTransaction(call: EvmCall): Promise<string>;
    receipt(hash: string, chainId: number): Promise<'pending' | 'success' | 'reverted'>;
  };

  export const payments: {
    /** Connected account's native balance on its current chain, in base units. Gas is paid out of this balance. */
    balance(chainId: number): Promise<bigint>;
    /** Native currency, or the ERC-20 contract at token. Amount is in base units. Returns a transaction hash. */
    pay(payment: { chainId: number; to: string; amount: bigint; token?: string }): Promise<string>;
  };

  export interface PerpPosition {
    coin: string; size: string; entry: string | null; pnl: string; margin: string;
    leverage: number; mode: 'cross' | 'isolated'; liquidation: string | null;
  }
  export interface PerpAccount {
    /** Unified and portfolio margin accounts share USDC. Null indicates unavailable data. */
    abstraction: 'unifiedAccount' | 'portfolioMargin' | 'default' | 'disabled' | 'dexAbstraction' | null;
    /** Spot USDC, including shared funds. Optional available is the amount after maintenance. */
    usdc: { total: string; hold: string; available?: string } | null;
    /** Selected market, or null when omitted or unavailable. Both arrays are ordered [buy, sell]. */
    active: { coin: string; mode: 'cross' | 'isolated'; leverage: number;
      availableToTrade: [string, string]; maxTradeSzs: [string, string] } | null;
    /** Separate perp balances. Ignore these fields for shared accounts. Never sum the venues. */
    equity: string; withdrawable: string;
    xyz: { equity: string; withdrawable: string };
    /** Both venues use full symbols, e.g. BTC and xyz:TSLA. */
    positions: PerpPosition[];
    orders: { coin: string; id: number; size: string; price: string; side: 'buy' | 'sell'; reduceOnly: boolean }[];
  }
  export interface PerpBuilder {
    address: string;
    /** Whole number from 1 to 100. 10 means 0.01% of fill value. */
    feeTenthsBps: number;
  }
  export interface PerpOrder {
    builder?: PerpBuilder;
    /** Use the exact market symbol returned by markets(), including any xyz: prefix. */
    coin: string; side: 'buy' | 'sell'; type: 'market' | 'limit'; size: string;
    /** Required for limit orders. Omit both price and tif for market orders. */
    price?: string; tif?: 'Gtc' | 'Alo' | 'Ioc';
    /** Optional assertions about the current market settings. */
    mode?: 'cross' | 'isolated'; leverage?: number;
    /** Attach fixed-size take profit and stop loss to an entry only. */
    tp?: string; sl?: string; reduceOnly?: boolean;
  }
  export interface PerpResult {
    status: 'accepted' | 'filled' | 'resting' | 'rejected' | 'cancelled' | 'waitingForFill' | 'waitingForTrigger';
    /** Per leg, in entry, TP, SL order, skipping absent legs. A fill may be partial. */
    results?: { status: PerpResult['status']; id?: number; size?: string; price?: string }[];
  }
  /** Optional, visitor only. See WALLETS. */
  export const hyperliquid: {
    /** Each visitor-selected cap is a positive whole number or 'unlimited'. Exchange rules still apply. */
    connect(options?: { trading?: boolean }): Promise<{ trading: boolean; limits?: {
      order: number | 'unlimited'; exposure: number | 'unlimited'; leverage: number | 'unlimited';
    } }>;
    markets(): Promise<{ coin: string; mark: string; szDecimals: number; maxLeverage: number }[]>;
    /** Pass the exact symbol for side-specific margin and maximum size in base units. */
    account(coin?: string): Promise<PerpAccount>;
    positions(): Promise<PerpPosition[]>;
    approveBuilderFee(builder: PerpBuilder): Promise<PerpResult>;
    order(order: PerpOrder): Promise<PerpResult>;
    cancel(order: { coin: string; id: number }): Promise<PerpResult>;
    /** Only on flat markets without working orders. */
    leverage(settings: { coin: string; mode: 'cross' | 'isolated'; leverage: number }): Promise<PerpResult>;
    /** Add a positive USDC amount to an isolated position. */
    margin(change: { coin: string; amount: string }): Promise<PerpResult>;
  };

  /** All exports as one object, for `import mv from 'mv'`. */
  const mv: { scene: typeof scene; flush: typeof flush; asset: typeof asset; world: typeof world; emitter: typeof emitter; audio: typeof audio; app: typeof app; store: typeof store; fetch: typeof fetch; wallet: typeof wallet; evm: typeof evm; payments: typeof payments; hyperliquid: typeof hyperliquid; thing: typeof thing; person: typeof person; history: typeof history; action: typeof action; control: typeof control; panel: typeof panel; physics: typeof physics };
  export default mv;

  // ------------------------------------------------------------------------------------------
  // Failures
  // ------------------------------------------------------------------------------------------

  /**
   * Every kind of failure of a program, as the host's check prints it in brackets and as the
   * author's tools show it.
   *
   * - file-missing: the main file, or a file another imports by its path, is not among the program's files.
   * - import-unknown: a file imports something that is neither 'three', 'three/tsl', 'mv' nor a path that starts with ./ or ../../.
   * - import-cycle: files import each other in a circle.
   * - syntax: a file is not JavaScript that can be read.
   * - threw: the program's own code threw, at the top level of a file, in `outside` or in the inside. The message is the error's.
   * - no-program: the main file exports neither a function `outside` nor a function `init`.
   * - no-init: the inside was asked of a program whose main file exports no function `init`. Such a block has no inside, which is no mistake.
   * - async: `outside` returned a promise.
   * - vertices, triangles: a drawing call needed more than a mesh may have.
   * - not-finite: a drawing call was given NaN, an infinity or something that is not a number.
   * - shapes: too many drawing calls.
   * - argument: invalid point, dimension, colour, finish or sheet.
   * - output: what `outside` left behind is not a mesh. The program reached past the writer.
   * - clock: the mesh was not finished in the time an outside has.
   * - memory: at the host's check, the program took more memory than a check may.
   * - ended: at the host's check, the program was ended for anything else: it ended by itself, or said what is no answer, or too much.
   */
  export type FailureKind =
    | 'file-missing' | 'import-unknown' | 'import-cycle' | 'syntax' | 'threw' | 'no-program' | 'no-init' | 'async'
    | 'vertices' | 'triangles' | 'not-finite' | 'shapes' | 'argument' | 'output' | 'clock' | 'memory' | 'ended';

  /**
   * Why the shared rule refused a drawing.
   * - mesh-vertices, mesh-triangles: invalid cost.
   * - mesh-length: incomplete or malformed records.
   * - mesh-budget: too many shapes or distinct profiles.
   * - mesh-kind: unknown shape, finish or sheet, or a motion that nobody can read.
   * - mesh-shape: degenerate solid or invalid footprint.
   * - mesh-outside: dimensions or placement outside the allowed box, for what moves at any time.
   */
  export type RefusalCode = 'mesh-vertices' | 'mesh-triangles' | 'mesh-length' | 'mesh-budget' | 'mesh-kind' | 'mesh-shape' | 'mesh-outside';

  /**
   * What the page says of one thing while the program goes on. None of these ends a program.
   *
   * - limit: something would pass a limit of the LIMITS table and was dropped.
   * - material-refused: a material's nodes are not what the page takes (an unknown operation, too dear). The thing is drawn plain.
   * - material-failed: the page could not build a material that passed.
   * - not-mirrored: the program sent something the page does not take, such as a thing that names a geometry that is gone.
   * - threw: kept for the page's own work failing on something the program sent. Nothing says it today.
   * - clamped: a number was outside its range and was brought into it.
   * - undelivered: a message of `app` was not passed on although nothing in it is over a limit, such as a `send` from a copy its host has not welcomed.
   * - outside-refused: the mesh `outside` made was refused, with the RefusalCode and its sentence.
   */
  export type ReportKind = 'limit' | 'material-refused' | 'material-failed' | 'not-mirrored' | 'threw' | 'clamped' | 'undelivered' | 'outside-refused';
}
