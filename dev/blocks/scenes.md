# Walking the four scenes

From the root of the checkout, run `pnpm --dir apps/web install --frozen-lockfile` once.
Then run `python3 -m http.server 8858 --bind 127.0.0.1` and open
[the preview](http://127.0.0.1:8858/dev/blocks/preview.html).
Drag to look, use WASD to walk and press H to hide the controls. Each scene has three views
and optional sound. The preview uses the local Three.js installation and needs no running world.

| Folder | Size in metres (x, y, z) | First view |
| --- | --- | --- |
| rainforest | 20, 22, 20 | Boardwalk facing the falls |
| penthouse | 16, 6, 12 | Lounge facing Midtown |
| rave | 18, 8, 24 | Dance floor facing the booth |
| mulholland | 24, 14, 16 | Turnout at sunset |

Each folder has a static blueprint (`scene.json` and `exterior.js`) and two entry points into the
same interior model (`scene.js`). Run `cargo run -p mv-bot -- validate dev/blocks/rave`, for example,
to check a blueprint. The static host only needs the two regular files named above.

The preview uses `program.js`, which draws the model with the preview's own renderer
(`lib/interior.js`). The world's page never loads either file. In the world a scene's program is
`main.js` and the JS modules beside it, and it runs behind the wall: in the worker of a sandboxed
frame, with the page mirroring its scene. The links to shared code in `lib/` keep those imports
inside the scene's folder, which is where the web dev server reads a program from. Keep the
links when moving the scenes together, or dereference them when packaging a scene's folder alone.
To look at one program behind the wall without the world, open
`runtime-check.html?program=rave&size=18,8,24` on the web dev server, substituting the name and
dimensions from the table. All entries face −Z from the middle of the +Z edge. Assigning a hosted
identity to a scene is separate from previewing it.
