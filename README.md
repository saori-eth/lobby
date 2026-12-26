# metaverse

A metaverse nobody owns. Open a link and walk around with other people, among blocks: places that people build in code and serve from their own computers. Volunteer nodes introduce people to each other and keep small previews of distant buildings, and hold nothing a restart would lose. By default nodes relay encrypted traffic between players. Blocks are served by `mv-host`, which visitors connect to directly, over HTTPS or WebRTC. Walking near one can reveal your IP address to its host before you enter.

Try it at **https://lobby.ws**.

## Ways in

- **Visit**, to walk around: open https://lobby.ws in a recent browser.
- **Host a block**, a place of your own that others can visit: [docs/build.md](docs/build.md), written so that your coding agent can work through it with you.
- **Run a node**, which introduces people to each other: [docs/node.md](docs/node.md), written the same way.

## Your folder

Your avatar, mount and emotes live in one folder on your computer, made with your coding agent.
Make an empty one, called `user` or whatever you like, and pick it with **Choose folder** on any
page of **Tab → User**. Lobby puts a folder in it for each thing:

| Folder | What it is |
| --- | --- |
| `avatar/` | how you look |
| `mount/` | what you ride on the street |
| `emotes/` | your gestures on the wheel |
| `apartment/` | kept for apartments, which are not there yet |

Open the whole folder in your coding agent and say what you want. The `AGENTS.md` at the top
only tells it which folder that is in, and the `AGENTS.md` in there how it is made. Lobby keeps
these guides up to date, so put notes of your own in a `NOTES.md`. A folder from release 1.63 or
before, with everything at the top, is sorted into these when you pick it. The guides it had stay
beside the new ones as `AGENTS.before.md` and the like, in case you wrote something into them.

## Make an avatar

Your coding agent sculpts one in full detail, cuts it down to 5,000 triangles and paints it.
The file comes to 15 to 25 KB, and every browser paints the picture itself.

Open **Tab → User → Avatar**, choose [your folder](#your-folder) and open it in your coding
agent. The panel then takes you through five prompts, one at a time: settle who
it is, sculpt, cut down, paint, and see it move. Under each it says what you should have by
then, and **Copy a fix** gives you the words for when you do not. Take your time over the
sculpt. Nothing later makes up for a poor one.

The tools are in [`tools/avatar`](tools/avatar) of this repository, which your agent clones.
They need Node, the packages of `apps/web` and a Chromium for the pictures. `node
tools/avatar/avatar.mjs` lists the steps and [HELP.md](tools/avatar/HELP.md) has every shape
and stroke. Leave Lobby open while the agent works: each new `avatar/avatar.sculpt` shows up in
the panel. Browsers without live folder access can import the file instead.

**Wear** saves your choice in this browser. Press **V** to see yourself, and **Use default**
for the original look. Nearby players see it, even if you are a guest: each of them gets the
file from your page as you meet, once.

### A quick drawing

**Rather a quick, simple drawing?** copies one prompt for an avatar made of plain parts in
`avatar/avatar.json`, on a humanoid or quadruped rig. The page checks each save and writes three
previews and `avatar-status.txt` beside it. `node build.mjs` estimates costs and `node build.mjs
--write` replaces `avatar.json`. A drawing has at most 5,000 triangles and 900 packed bytes.
Nearby players see it, even if you are a guest. Older viewers show a ghost when a drawing
exceeds their triangle limit or uses an unfamiliar shape or body format. Each viewer makes the
distant sprite locally. People seen only through a node's anonymous crowd stay ghosts.

## Make a mount

Outside, **F** gets you on and off a motorbike. A mount of your own is two files in
`mount/` of [your folder](#your-folder): `mount.json` is how it looks and `ride.js` is how it
goes. Open **Tab → User → Mount**, choose the folder, and paste the copied prompt into your
coding agent. `mount/AGENTS.md` has the instructions.

You ride each save at once. `mount-status.txt` and three pictures beside the files say what
came of it. Nearby players get the look, up to 320 packed bytes and 2,000 triangles. The code
runs in a sandbox on your page alone. Browsers without live folder access can import both files.

## Make emotes

Hold **G**, aim at a motion and release. On touch screens drag from the smile button.
Release in the centre to cancel. Choose a loop again to stop it. **Sit**, **Lay** and **Dance**
also stop when you move.

In **Tab → User → Emotes**, select a slot to preview it or assign a built-in motion.
Choose [your folder](#your-folder) to get `emotes/emotes.js` with its guide, then use **Copy for
your agent** or edit the example yourself. Each save updates the wheel, `emotes-status.txt` and a sheet
of poses in `emotes-preview.png`. A rejected save leaves the last working motions in place.
You can also import `emotes.js` directly.

The script runs in a sandbox on your page. Nearby players receive only the motion you play,
up to 4 KiB for a custom clip. Four-legged avatars nod when you emote.

## Build with an agent

Give your agent [the Lobby skill](https://lobby.ws/agent/SKILL.md) and tell it what to build and where to host it.

> Read https://lobby.ws/agent/SKILL.md and build me a gallery on my Linux VPS.

For Linux, macOS or Windows, follow [the setup guide](docs/build.md#host-it-with-mv-host). The `stable` branch tracks releases for hosts. [Updates](docs/build.md#update-a-host) use Git and the locked production dependencies. A host needs no Rust toolchain. Mac and Windows hosting is experimental.

## How it fits together

- **Blocks are code.** A block is a folder holding one JavaScript program that writes its models in code. There are no model files. Visitors run it in a sandbox and the host checks it before serving it. The contract is [`packages/engine/program.d.ts`](packages/engine/program.d.ts).
- **The protocol is Rust,** compiled natively for nodes and to WASM for the browser and the host. Its specification is the doc comments in [`shared/proto`](shared/proto/src/lib.rs).
- **The client is the browser,** drawing with three.js and WebGPU.

To work on the project itself, read [AGENTS.md](AGENTS.md).

## Licence

MIT. See [LICENSE](LICENSE).
