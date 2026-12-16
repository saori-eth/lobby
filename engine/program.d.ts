/**
 * THE CONTRACT between a block's program and the world that runs it. This file is the only place it
 * is written. `mv-host --api` prints it, and `mv-host validate <folder>` holds a folder to it.
 *
 * It is written for whoever writes a block, which is usually an agent that has never seen the code
 * of the world. Everything a block is made of is code: there are no model files, no image files
 * and no sound files to load. Shapes are drawn by calls, textures are painted on a canvas, and
 * sound is computed as samples.
 *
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
 *     { "size": [6, 4, 6], "main": "main.js", "files": ["lantern.js", "main.js"] }
 *
 * - `size` is needed: the box the program is written for, along x, y (up) and z, in whole metres.
 *   Each side is at least 1; x and z are at most 60 and y at most 64. The host claims exactly this
 *   box, and a visitor draws and runs nothing of a program while the block's box is another.
 * - `main` is the file that is run. It is "main.js" if left out.
 * - `files` is every file of the program, the main file among them. It is the main file alone if
 *   left out. Files are named, not found by following imports, because a file read with `asset()`
 *   is not imported by anything.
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
 * - the program's own files, by a path from the importing file that starts with `./` or `../`.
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
 * - People walk with their feet at y = 0 and through everything, unless the program holds them. So
 *   what they are to walk on has its top there, or a few centimetres above. The walls of the box stop
 *   them too, but only from the street and only until the inside is ready (THE LIFE OF A PROGRAM).
 * - THE TOP OF THE BOX IS AS ITS WALLS: open while they are, so people fly and fall in and out through
 *   it, and a roof to stand on while they are not. A visitor is in, and sees the inside, once their
 *   head is under it. In a box less than 3.3 m high they are in up to that height, so that nobody jumps
 *   out of it. The host half and the other visitors go by the feet, and so have somebody in the box
 *   about a person's height sooner (Who is inside).
 *
 * The outside must stay inside the box: a mesh with a vertex outside it is refused whole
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
 * 1. The visitor comes within 8 m of the block, or is about to: at the pace they go they will be
 *    there within a second. The page fetches the program's files from the block's host and verifies
 *    every byte against the name of the program's version.
 * 2. The sandbox starts, and every file reachable from the main file is loaded, dependencies
 *    first. CODE AT THE TOP LEVEL OF A FILE RUNS NOW, once.
 * 3. If the main file exports `outside` and the visitor's browser holds no mesh for this version
 *    yet, `outside(mesh, block)` is called, once. The mesh is checked and drawn.
 * 4. If the main file exports `init` and the visitor's browser can draw an inside (it needs
 *    WebGPU), `init(block)` is called, once, and awaited. What `init` adds to `scene` of 'mv' is
 *    the inside. The page gets it ready to draw, which may take seconds; `flush()` sends what is
 *    there so far, so that this work starts before `init` returns. An `init` that has not returned
 *    after 60 seconds is given up. NOBODY IS LET IN BEFORE THE INSIDE IS READY: until then the wall
 *    of the box stops the visitor, and the page says that the block is loading. Somebody who walks
 *    up takes one to two seconds to the wall, so an inside that is ready by then is never seen
 *    closed. A program without `init` is open at once.
 * 5. The moment the visitor passes a wall of the box, `enter()` is called. From then on
 *    `frame(f)` is called once for each picture, and what changed in the scene is drawn. When
 *    they step out, `leave()` is called and the calls to `frame` stop. They may step in again.
 * 6. Half a minute after the visitor has walked away, the sandbox is closed. Nothing of it is
 *    kept. When they come back, everything starts again from step 2.
 *
 * A program does not know who visits. It is never told a name, an identity or an address, nor where a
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
 * THE OUTSIDE
 *
 * Every visitor runs `outside`, in the block's sandbox, as step 3 above says. The host runs it
 * once as well, as its check before it serves the folder, and sends no mesh: a host is somebody's
 * home computer, and what it uploads must stay small, so the few kilobytes of code travel and the
 * mesh is made where it is seen. A visitor's browser keeps the mesh it made, under the name of the
 * program's version, and draws the block from that when it sees it again. So `outside` runs once
 * for a version in a browser, and the same mesh must come out of it everywhere and every time:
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
 *   the same clock, at every visitor and at the host. Keep it to tables and definitions. Canvases,
 *   the textures drawn on them, geometries and sounds are made in `init`, not at the top level: a
 *   canvas made at the top level fails the host's check, which has none. And they are made in a
 *   visitor's copy only, after `if (world.isHost) return ...`: the host half has no canvas either.
 * - The time from the start of loading the files to the finished mesh is limited: 4,000 ms at a
 *   visitor and 500 ms at the host. On a fast desktop programs that draw 25,000 to 35,000 vertices
 *   took 35 to 55 ms of it, and one that draws 54,000 took 200. A small home computer can be several
 *   times slower, so stay below 100 ms where you write it: `mv-host validate` prints the time. A mesh
 *   that is not finished in time is the failure `clock`, and the sandbox is closed.
 * - `init` must not rely on `outside` having run: for a version whose mesh the browser already
 *   holds, `outside` is not called again.
 * - The mesh is one mesh of at most 65,535 vertices and 131,070 triangles. It has no textures: a
 *   piece has a colour and is `matte` (lit by the world's fixed light) or `glow` (unlit and
 *   bright). It is drawn with the world's one material, cut at the box, and both sides of every
 *   triangle are drawn.
 *
 * A visitor who never comes near sees the block as a plain box in its owner's colour, and so
 * does everyone while an outside is being made, when it failed, and when it was refused. A failed
 * or refused outside does not stop the inside at a visitor, but the host's check does not let such
 * a folder be served.
 *
 * DRAWING WITH THE MESH WRITER
 *
 * `mesh` has calls for solids (`box`, `beam`, `rod`, `sphere`, `loft`), flat pieces (`tri`,
 * `quad`, `ribbon`), a stack of transforms (`push`, `pushTurn`, `pushScale`, `pop`) and the two
 * calls everything is made of (`add`, `triangle`). They are written out under `MeshWriter` below.
 *
 * - A triangle's front is the side its corners go anticlockwise on. Both sides are drawn. The
 *   front only decides which way a flat piece is lit from.
 * - The front of a thing is -Z.
 * - A thing that is used in several places is a function of the program's own that draws around
 *   an origin of its own, called between `mesh.push(x, y, z, yaw)` and `mesh.pop()`.
 * - After a drawing call has failed the mesh is lost: catching the error and carrying on still
 *   fails at the end.
 * - The writer belongs to one call of `outside`. Do not keep it.
 *
 * THE INSIDE
 *
 * The inside is a three.js scene. `scene` of 'mv' is its root: what the program adds to it is
 * mirrored to the visitor's page, which makes its own three objects from it and draws them from
 * where the visitor chooses to look, or with a camera of the program's own while it holds its visitor
 * (HOLDING THE VISITOR). The visitor chooses their own eyes or a camera some metres behind them. That one
 * stays in the box, and goes through furniture and inner walls. A program written like any three.js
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
 *   `scaleNode` and `rotationNode` of sprites).
 * - A texture is a `DataTexture` (RGBA of 8 bits, of half floats or of floats, or red of 8 bits)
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
 * HOLDING THE VISITOR
 *
 * A visitor who steps in walks, jumps, flies and looks as they do on the street, sees themselves from
 * behind if they like, and goes at 3 m/s, or at 6 with Shift. A program need do nothing about it. It has
 * three choices: to leave it at that; `world.set({ fly: false })`, for the same without flight; or, if it
 * wants more (walls that stop them, a ladder, a boat, a board), to TAKE CONTROL:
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
 * crouch, F starts and stops their flight, and V and Q move their camera. Where they look needs no
 * key: `f.me.head` and `f.me.ray` are the visitor's own look, which the mouse or a finger goes on
 * turning while the program holds them, whatever `c.camera` shows.
 *
 * WHAT IS HELD TO THE BOX. The camera stays inside it. The feet reach 0.5 m past a wall and from the
 * floor to 2 m under the roof. A number outside is brought in, and one that is none stays as it was. The
 * camera's `fov` is from 20 to 100 degrees; near, far and aspect are the page's.
 *
 * WHEN IT ENDS. The program releases; the visitor leaves the box; the visitor presses Esc or the
 * "Take back" the page shows them. Then `c.held` is false for good and the visitor walks as on the
 * street again, from where the program left them, in that same moment: the program is not asked. Whoever
 * was left in the air falls. A flight ends when a program takes its visitor, and is not taken up again. After
 * Esc a new `control.take()` gives nothing until they have left and come in again. A program that
 * leaves the page without an answer for 250 ms loses its visitor until it answers again, and the third
 * time in one visit it loses them as after Esc. An `enter` or `frame` that throws releases the visitor
 * too, and the program may take them again.
 *
 * TO BE FAIR TO THE VISITOR, a program that takes control must
 *
 * - keep them out of its own solid things and on its own floor. Nothing else does: while a program holds
 *   a visitor there is no collision and no gravity but what its `frame` computes.
 * - let them walk out. While held they are outside once their feet are 0.3 m past a wall, so let
 *   them walk through the walls, or through a door if the place is closed, and never carry them back
 *   in.
 * - show which keys it uses, where they are used ("E climb"). The page shows nothing of them, and a
 *   visitor on a touch screen has the stick of `f.input.move`, a jump button that is 'Space', and no other
 *   key.
 * - turn its camera with the visitor's look, and not fast by itself: it is their eyes.
 * - look at `c.held` in every frame, and when it is false stop drawing their body and play on without
 *   them, as for a visitor who walks by themselves.
 * - be quick in `frame`. The picture waits for nobody, but the visitor's own steps wait for the program.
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
 *       pen.fillText('W A S D walk · Space jump · Esc stop', 256, 44);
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
 *       if (!c.held) return;                                         // they took themselves back: they walk and look as outside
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
 * THE OTHER END OF THE BLOCK
 *
 * A block's program is written to run as several copies of one text: one at every visitor, in the
 * visitor's sandbox, and one at the block's host, the HOST HALF. The copies share nothing but what
 * goes through `app` of 'mv'. `world` of 'mv' says which copy this is and who is inside the box, and
 * `action` offers the visitor something to do. All of it is described under `world`, `app` and
 * `action` below, and is there in every copy.
 *
 * The host half. A host that serves a version whose main file exports `init` runs the program once
 * more, in a process of its own that may read no file and reach no network, for as long as that
 * version is served:
 *
 * - The files are loaded as at a visitor (code at the top level runs), then `init(block)` is
 *   called and awaited, with `block` being
 *   `{ size, seed, limits: {}, backend: 'none', immersive: false }`. From then on `frame(f)` is
 *   called 20 times a second with `f` being `{ time, delta, me: null, others, input }`, where `others`
 *   is everyone inside the box and `input` is at rest, with no key down. `outside`, `enter` and `leave` are never called there.
 * - `world.isHost` is true and `world.me` is 0. `app.state` is this copy's to write, `app.on` hears
 *   what the visitors' copies send, and `app.send` and `app.sendTo` answer them.
 * - Nothing is drawn, and there is nothing to draw with: no `OffscreenCanvas`, no sound, no visitor
 *   in front of it. `scene` is there and nobody looks at it; `flush`, `world.set`, `audio` and
 *   `action` do nothing, and `control.take()` gives a handle that holds nobody. ONE TEXT SERVES BOTH ENDS BY BRANCHING: an `init` that begins with
 *   `if (world.isHost) return hostHalf();` and a `frame` that begins with `if (world.isHost)
 *   return;` keep everything that draws away from the host. An `init` that makes a canvas at the
 *   host throws there ("OffscreenCanvas is not defined"), and the block has no host half.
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
 *   variables and in `app.state` is gone. A host half starts again when the folder changes, on a
 *   reload, and after it was ended; nothing is kept on disk for it, and it has no disk. The
 *   visitors' copies run on: each has `world.me` 0 until the new run welcomes it, which brings the
 *   new state whole (a `state` event names the keys that differ). No event says that the host half
 *   went away. What a copy sent to a run that has ended is dropped, also when it was on its way.
 * - When the host itself goes, its block goes, and the visitors' copies are closed with it. A host
 *   that comes back is a new block to them: new copies, new numbers, an empty state.
 *
 * Who is who. A program never learns a name or a key. A visitor is a NUMBER, given by the host for
 * one visit: whole, from 1 up, and not given twice for as long as the host runs. A visit lasts while
 * the visitor stays near the block, through every restart of the host half; walking away (12 m)
 * and coming back is a new visit and a new number. The `from` of an event is the number of the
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
 * WHAT 'three/tsl' IS
 *
 * The expression part of three's shading language, and nothing else. Each function records what
 * was asked for; the page checks the record and builds the real node from it. These names exist,
 * and importing another fails by its name when the file loads:
 *
 *     float int bool vec2 vec3 vec4 color uniform uniformArray
 *     time cameraPosition screenUV positionLocal positionWorld positionView positionViewDirection
 *     positionWorldDirection normalLocal normalWorld normalView frontFacing instanceIndex vertexIndex
 *     uv attribute vertexColor varying texture triplanarTexture bumpMap normalMap
 *     add sub mul div min max and or negate abs sign floor ceil round fract sqrt inverseSqrt exp exp2
 *     log log2 sin cos tan asin acos atan length normalize oneMinus saturate dFdx dFdy fwidth not hash
 *     mod pow distance dot cross reflect refract lessThan greaterThan lessThanEqual greaterThanEqual
 *     equal clamp mix remap select step smoothstep
 *     mx_noise_float mx_worley_noise_float mx_fractal_noise_float
 *     discard mirror sceneColor bloom Fn
 *
 * - They are used as in three: `mix(a, b, texture(map, positionWorld.xz).r)`. The arithmetic and
 *   the functions of one value are also methods of every node (`a.mul(b).add(1)`), and so are
 *   swizzles (`.x`, `.xz`, `.rgb`).
 * - There are no statements: no `If`, no `Loop`, no `.toVar()`, no `.assign()`. `select(test, a,
 *   b)` chooses. A JavaScript loop of the program's own runs once and leaves the unrolled
 *   expression. `Fn(f)` is kept for code written for three, and calls `f` at once.
 * - `uniform(value)` is a number, a `Vector2`, `Vector3`, `Vector4` or `Color` that the program
 *   changes by writing `.value`; `uniformArray(values)` is up to 64 of them, read with
 *   `.element(i)`. They are how a surface moves.
 * - `attribute(name, type)` reads an attribute of the geometry by its name, which is a letter and
 *   then letters, digits or `_`, 32 at most. A geometry has at most 16 attributes.
 * - `discard(test, otherwise)` draws nothing at a pixel where `test` holds:
 *   `material.opacityNode = discard(test, 1)`.
 * - `mirror({ y, resolution, distort })` is what the block's one flat mirror at height `y` shows:
 *   a wet road, a pond. There is one mirror in a block.
 * - `sceneColor` is the picture of the scene, and `bloom(node, strength, radius, threshold)` its
 *   glow: both are for `world.set({ post: { output } })`, the last colour of the picture.
 * - One material's nodes may cost at most 2,048 together and one table hold 1,024 entries; a
 *   texture read costs most. A material over the limit is refused (`material-refused`) and the
 *   thing is drawn plain.
 *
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
 *     bytes of all the files together              16,777,216
 *     metres of the box along x and along z                60
 *     metres of the box along y                            64
 *
 * Of the outside:
 *
 *     vertices                                         65,535
 *     triangles                                       131,070
 *     bytes of the finished mesh                    2,097,120
 *     sides or rings of one rod, sphere or loft           255
 *     milliseconds at a visitor (outsideMs)             4,000
 *     milliseconds at the host                            500
 *     millimetres outside the box, at the host            0.5
 *     millimetres outside the box, at a visitor             1
 *
 * Of the inside, by the names `block.limits` has. What would pass one is dropped and reported
 * (`limit`), and the rest is drawn:
 *
 *     objects             1,000   drawn things and lights together (an instanced mesh is one)
 *     triangles       2,000,000   drawn for one view, each instance counted
 *     instances         200,000   of all instanced meshes together
 *     bytes       1,073,741,824   attributes, indices, textures and sounds held
 *     textureSide         4,096   texels along one side of a texture
 *     lights                 32
 *     shadowLights            2   lights that cast shadows
 *     shadowSide          2,048   texels along one side of a shadow map
 *     materials             256
 *     nodes               1,024   entries of one node table
 *     nodeCost            2,048   of all the tables of one material together
 *     materialTextures       12   textures one material reads
 *     frameBytes      4,194,304   of what one frame sends
 *     programBytes   16,777,216   the files together, as above
 *     soundSeconds          120   of sound held, all channels of all sounds together
 *     voices                  8   sounds playing at once
 *     actions                32   actions shown at a time; one declared beyond that waits
 *
 * `block.limits` has one more name, `outsideMs`, which is the row of the outside above.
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
 * And of a visitor a program holds (HOLDING THE VISITOR): a program may begin to hold them 2 times a
 * second, must answer within 250 ms, and may stand them at most 0.5 m past a wall.
 *
 * WHAT A FAILURE LOOKS LIKE
 *
 * `mv-host validate <folder>` prints one of three things and ends with status 0, 1 or 2 (2: the
 * folder could not be read, and each thing that is wrong is said with its file). Status 4 says that
 * the check itself could not be made on this machine, which is no word about the folder.
 *
 *     outside: ok
 *       24928 of 65535 vertices, 19984 of 131070 triangles, 35 of 500 ms
 *       reaches 17.98 x 7.6 x 23.98 m of its 18 x 8 x 24 m box
 *     program: 5 files, 20184 bytes; main.js exports outside and init
 *       this check runs the outside alone: init, enter, frame and leave were not run
 *
 *     outside: FAILED while running (not-finite)
 *       main.js:3:8: rod(): b must be [x, y, z] with three finite numbers, and is [0, NaN, 0]
 *
 *     outside: REFUSED after building (mesh-outside)
 *       vertex 2, drawn at [0.5000, 3.5000, 0.5000], is 0.5000 m beyond the high face of the block's box along y: the box runs from [-3.0000, 0.0000, -3.0000] to [3.0000, 3.0000, 3.0000] and the mesh from [-0.5000, 2.5000, -0.5000] to [0.5000, 3.5000, 0.5000], with 12 of its vertices outside
 *
 * FAILED means the program did not run to the end of `outside`: the line names the file, line and
 * column, and the kind in brackets is one of `FailureKind` below. REFUSED means the mesh was made
 * and did not pass the rule every visitor applies to it: the code in brackets is one of
 * `RefusalCode`. While the inside runs, the page says what it refused or could not do by a
 * `ReportKind`, which the author's tools show.
 *
 * A WORKED EXAMPLE
 *
 * A lantern on a floor with a few stones: seen from the street as one mesh, and lit, turning and
 * humming for whoever steps in.
 *
 * block.json:
 *
 *     { "size": [6, 4, 6], "main": "main.js", "files": ["lantern.js", "main.js"] }
 *
 * lantern.js:
 *
 *     // The lantern's measures, shared by the outside and the inside so that both put it in one place.
 *     export const POST = 2.4, GLOBE = 0.3, AMBER = 0xffbf33;
 *
 *     // Draws the lantern around its own origin, the foot of its post.
 *     export function drawLantern(mesh) {
 *       const iron = 0x2a2d34;
 *       mesh.rod([0, 0, 0], [0, 0.08, 0], 0.22, iron, { sides: 12, top: 0.14 });   // the foot
 *       mesh.rod([0, 0.08, 0], [0, POST, 0], 0.04, iron, { cap: false });          // the post
 *       mesh.sphere(0, POST + GLOBE, 0, GLOBE, GLOBE, GLOBE, { colour: AMBER, kind: 'glow' }, 16, 10);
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
 *       mesh.push(0, 0.1, 0);                                                     // the lantern stands on it, in the middle
 *       drawLantern(mesh);
 *       mesh.pop();
 *       for (let i = 0; i < 12; i++) {                                            // twelve stones, in the same places everywhere
 *         const x = (block.random() - 0.5) * (w - 1), z = (block.random() - 0.5) * (d - 1);
 *         mesh.sphere(x, 0.2, z, 0.2, 0.1, 0.2, { colour: 0x6f7782, shade: 0.7 + block.random() * 0.4 }, 8, 4);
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
 * example is `dev/blocks/plate` of the world's repository, a room with a lamp that whoever steps on
 * a plate in the floor switches for everyone. Its two ends, in short:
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
 * a comment above `outside`. Only `scene`, `flush`, `asset`, `world`, `audio`, `app`, `action`
 * and `control` exist when a program runs. The rest are types: the shapes of what a program is handed.
 */
declare module 'mv' {
  import type { PerspectiveCamera, Scene, Vector3 } from 'three';

  // ------------------------------------------------------------------------------------------
  // The outside: the mesh writer
  // ------------------------------------------------------------------------------------------

  /** A point or a direction. */
  export type Vec3 = readonly [x: number, y: number, z: number];

  /** A colour in sRGB: 0xRRGGBB, '#rrggbb' or '#rgb', or [r, g, b] from 0 to 1 (what a JSON palette holds). */
  export type Colour = number | string | readonly [r: number, g: number, b: number];

  /**
   * A kind of surface. 'matte' is lit by the world's fixed light. 'glow' is unlit and bright: a
   * lamp, a sign's letters, a screen. There are no others: 'spirit', the look of a person, is
   * refused.
   */
  export type Kind = 'matte' | 'glow';

  /**
   * How a piece is painted. A key that is not one of these is an error, not ignored. There are no
   * textures: colour is by piece (or by point, in a loft).
   */
  export interface Style {
    /** White if left out. `color` is taken as another spelling of it. */
    colour?: Colour;
    /** 'matte' if left out. */
    kind?: Kind;
    /** Darkens (below 1) or brightens (up to 2) the colour: bake folds and shadow here. 1 if left out. Kept in steps of 1/128. */
    shade?: number;
  }

  /** Every drawing call takes a style or a colour alone, as its last drawing argument. Left out: white and matte. */
  export type Paint = Colour | Style;

  /**
   * One horizontal cross-section of a loft: its height, half-width (x) and half-depth (z), then how
   * far its centre is moved along z and x, and a shade for the row.
   */
  export type Row = readonly [y: number, halfWidth: number, halfDepth?: number, z?: number, x?: number, shade?: number];

  /** A point of a loft, handed to `shape` to be moved before it is written. */
  export interface LoftPoint {
    x: number;
    y: number;
    z: number;
    shade: number;
    /** Set to give this point a colour other than the loft's. */
    colour?: Colour;
  }

  export interface LoftOptions {
    /** How square the cross-section is: 2 (left out) is an ellipse, larger is a box with rounder corners. */
    round?: number;
    /** false leaves the top end open. */
    top?: boolean;
    /** false leaves the bottom end open. */
    bottom?: boolean;
    /** Called for every point: `sin` and `cos` say where on the ring it is (cos -1 is the front, -Z). */
    shape?: (p: LoftPoint, row: number, sin: number, cos: number) => void;
  }

  export interface RodOptions {
    /** How many sides: 8 if left out, from 3 to 255. */
    sides?: number;
    /** The radius at the far end `b`, if it tapers. 0 makes a cone. */
    top?: number;
    /** false leaves the ends open. */
    cap?: boolean;
    /** true gives every side its own flat face: a prism. Otherwise the sides are shaded as one round surface. */
    flat?: boolean;
  }

  /**
   * The writer `outside` draws with. It is empty when `outside` is called. Every call checks its
   * arguments and the caps before it writes anything, and throws an error that names the call, as
   * in "box(): w is undefined, which is not a number that can be drawn".
   *
   * Vertices and triangles each call writes, to plan against the caps: box and beam 24 and 12;
   * quad 4 and 2; tri 3 and 1; a rod of n sides about 4n and 4n; a sphere of n sides and m rings
   * (n+1)(m+1) and 2n(m-1); a loft of n sides and m rows about (n+1)m + 2n and 2nm.
   */
  export interface MeshWriter {
    /** How many vertices are written so far. */
    readonly vertices: number;
    /** How many triangles are written so far. */
    readonly triangles: number;

    // Solids.

    /** A box with its MIDDLE at (x, y, z), w wide (x), h high (y), d deep (z), turned by `yaw` radians about the upright axis. A box standing on the ground has y = h / 2. */
    box(x: number, y: number, z: number, w: number, h: number, d: number, style?: Paint, yaw?: number): this;
    /** A box that runs from a to b, w and d across: a strut, a rail, a plank at any angle. `up` says which way its d side faces. */
    beam(a: Vec3, b: Vec3, w: number, d: number, style?: Paint, up?: Vec3): this;
    /** A round bar from a to b: a post, a pipe, a cone, and with `flat` a prism. */
    rod(a: Vec3, b: Vec3, radius: number, style?: Paint, options?: RodOptions): this;
    /** A ball with its middle at (x, y, z) and the half-sizes rx, ry, rz (ry and rz are rx if left out). `sides` is 10 and `rings` 6 if left out; sides from 3 and rings from 2, to 255. */
    sphere(x: number, y: number, z: number, rx: number, ry?: number, rz?: number, style?: Paint, sides?: number, rings?: number): this;
    /** A tube through horizontal cross-sections, from the lowest row up: a vase, a trunk, a body. `sides` from 3 to 255, 2 to 255 rows. Returns the points, row by row. */
    loft(sides: number, rows: readonly Row[], style?: Paint, options?: LoftOptions): LoftPoint[][];

    // Flat pieces. Corners go anticlockwise as seen from the front.

    /** A flat triangle through three points. */
    tri(a: Vec3, b: Vec3, c: Vec3, style?: Paint): this;
    /** A flat sheet through four points, given in order around it. */
    quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, style?: Paint): this;
    /** A strip along `points`, reaching `reach` to either side: a stripe, a strap, a path. */
    ribbon(points: readonly Vec3[], reach: Vec3, style?: Paint): this;

    // The transform stack. Each push needs its pop: one left open is an error at the end.

    /** Everything written until the matching pop() is moved to (x, y, z) and turned by `yaw` radians about the upright axis. */
    push(x?: number, y?: number, z?: number, yaw?: number): this;
    /** Everything written until the matching pop() is turned by `angle` radians about the axis (ax, ay, az). */
    pushTurn(ax: number, ay: number, az: number, angle: number): this;
    /** Everything written until the matching pop() is scaled. A negative scale mirrors. sy and sz are sx if left out. */
    pushScale(sx: number, sy?: number, sz?: number): this;
    /** Ends the last push that is still open. */
    pop(): this;

    // The two calls everything else is made of, for a shape nothing above makes.

    /** Writes one vertex at (x, y, z) facing (nx, ny, nz), and returns its number, counted from 0. */
    add(x: number, y: number, z: number, nx: number, ny: number, nz: number, style?: Paint): number;
    /** Joins three vertices, named by their numbers, anticlockwise as seen from the front. */
    triangle(a: number, b: number, c: number): void;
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
    | 'objects' | 'triangles' | 'instances' | 'bytes' | 'textureSide' | 'lights' | 'shadowLights' | 'shadowSide'
    | 'materials' | 'nodes' | 'nodeCost' | 'materialTextures' | 'frameBytes' | 'programBytes' | 'soundSeconds' | 'voices'
    | 'actions' | 'outsideMs';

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
   * inside, and in the host's copy 20 times a second for as long as it runs. Everything is in the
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

  /**
   * The bytes of one of the program's files, by its path from the folder, as a copy of the
   * caller's own. Throws if block.json names no such file. For the inside: `outside` reads its
   * data from modules it imports.
   */
  export function asset(path: string): ArrayBuffer;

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
    /** The last steps of the picture. null puts all of it back. */
    post?: {
      /** The glow of what is bright: strength [0 to 3, 0], radius [0 to 1, 0.5], threshold [0 to 100, 1]. */
      bloom?: { strength?: number; radius?: number; threshold?: number };
      /** Darkens the corners [0 to 1, 0]. */
      vignette?: number;
      /** Film grain [0 to 0.1, 0]. */
      grain?: number;
      /** The picture's last colour as a node of 'three/tsl', made of `sceneColor`, `bloom` and `screenUV`. It replaces the bloom, vignette and grain above. */
      output?: object;
    } | null;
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
    /** Their head: where it is, and how it is turned as a quaternion [x, y, z, w]. */
    readonly head: { readonly position: Vec3; readonly rotation: readonly [x: number, y: number, z: number, w: number] };
    /** Their hands, left and right, each null while it is not tracked. */
    readonly hands: readonly [Hand | null, Hand | null];
  }

  export const world: {
    /** Changes the settings named and leaves the others. In the host's copy, which draws nothing, it does nothing. */
    set(settings: WorldSettings): void;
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

  /**
   * How the copies of a block's program speak with each other: a visitor's copy with the host's, and
   * the host's with every visitor's. Nothing else crosses between them.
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
     * and the welcome of the next, a visitor's copy keeps the last state it was sent.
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
     * True from the take until the program releases or throws, the visitor leaves, or they are taken back (Esc, or
     * this program was silent too often). Once false it stays false. It is true at once, one or two
     * frames before the page has the visitor where `player` says, and stays true through a short silence.
     */
    readonly held: boolean;
    /** Where the visitor stands, in the block's frame, and which way they face: `yaw` in radians about +Y, 0 facing -Z, a positive yaw to the left, as `Object3D.rotation.y`. The others inside see them there. */
    readonly player: { readonly position: Vector3; yaw: number };
    /** The camera the picture is drawn from: its place and turn in the world, so it may be the child of a thing in the scene, and its `fov` [20 to 100, 50]. Near, far, aspect and zoom are the page's. */
    readonly camera: PerspectiveCamera;
    /** Gives the visitor back. The handle is of no more use then. */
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
     * they took themselves back during this visit, which the log says once, and in the host's copy.
     */
    take(): Control;
  };

  /** The eight as one object, for `import mv from 'mv'`. */
  const mv: { scene: typeof scene; flush: typeof flush; asset: typeof asset; world: typeof world; audio: typeof audio; app: typeof app; action: typeof action; control: typeof control };
  export default mv;

  // ------------------------------------------------------------------------------------------
  // Failures
  // ------------------------------------------------------------------------------------------

  /**
   * Every kind of failure of a program, as the host's check prints it in brackets and as the
   * author's tools show it.
   *
   * - file-missing: the main file, or a file another imports by its path, is not among the program's files.
   * - import-unknown: a file imports something that is neither 'three', 'three/tsl', 'mv' nor a path that starts with ./ or ../.
   * - import-cycle: files import each other in a circle.
   * - syntax: a file is not JavaScript that can be read.
   * - threw: the program's own code threw, at the top level of a file, in `outside` or in the inside. The message is the error's.
   * - no-program: the main file exports neither a function `outside` nor a function `init`.
   * - no-init: the inside was asked of a program whose main file exports no function `init`. Such a block has no inside, which is no mistake.
   * - async: `outside` returned a promise.
   * - vertices, triangles: a drawing call needed more than a mesh may have.
   * - not-finite: a drawing call was given NaN, an infinity or something that is not a number.
   * - index: `mesh.triangle` named a vertex that is not written.
   * - argument: a drawing call was given something it does not take (an unknown style key, a kind that does not exist, too few sides).
   * - unbalanced: a push() without its pop(), or a pop() too many.
   * - output: what `outside` left behind is not a mesh. The program reached past the writer.
   * - clock: the mesh was not finished in the time an outside has.
   * - memory: at the host's check, the program took more memory than a check may.
   * - ended: at the host's check, the program was ended for anything else: it ended by itself, or said what is no answer, or too much.
   */
  export type FailureKind =
    | 'file-missing' | 'import-unknown' | 'import-cycle' | 'syntax' | 'threw' | 'no-program' | 'no-init' | 'async'
    | 'vertices' | 'triangles' | 'not-finite' | 'index' | 'argument' | 'unbalanced' | 'output' | 'clock' | 'memory' | 'ended';

  /**
   * Why a finished mesh is refused, by the rule every visitor and the host apply to it. A program
   * that draws with the writer alone can only meet the last one.
   *
   * - mesh-vertices, mesh-triangles: more than a mesh may have.
   * - mesh-length: the mesh is not as long as its counts say.
   * - mesh-not-finite: a vertex is at NaN or an infinity.
   * - mesh-kind: a vertex has a kind of surface that does not exist.
   * - mesh-index: a triangle names a vertex that is not there.
   * - mesh-outside: a vertex lies outside the block's box. The message names the vertex, where it is, and by how much.
   */
  export type RefusalCode = 'mesh-vertices' | 'mesh-triangles' | 'mesh-length' | 'mesh-not-finite' | 'mesh-kind' | 'mesh-index' | 'mesh-outside';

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
