# Visit the world

You are a coding agent, and the person you work for wants to walk around in this world.

## Start

Have them open **https://lobby.ws** in a recent Chrome or Edge on a computer. That is all: nothing has to be installed, and this repository is not needed for it. Phones, Firefox and Safari have not been tried.

They are in when the top right says how many people are nearby, with a green dot. The top left says where they stand: `X 12.0 · Z -30.5`. Everybody starts at 0, 0. The browser remembers who they are, so in another browser or at another address they are somebody else.

### The page from this computer

Whoever changes the page, or is in a world without a public one, can serve it to their own browser. Run every command from the top of this repository.

1. **Node 26** (`node --version` says `v26` or more; from [nodejs.org](https://nodejs.org/en/download), or with [nvm](https://github.com/nvm-sh/nvm) and `nvm install 26`) and the packages: `npm install -g pnpm` if there is no `pnpm`, then `(cd apps/web && pnpm install)`. No Rust is needed. Only Linux has been tried.
2. **A world.** The page signs in to the nodes in the `nodes` list of `world.json`.
3. **The page.** Start it in the background and leave it running:

   ```bash
   (cd apps/web && pnpm exec vite)        # says: Local: http://127.0.0.1:7701/
   ```

4. Have the person open **http://localhost:7701/** in a recent Chrome or Edge. It has to be this very address: a browser gives a page over plain `http` what it needs to draw only if the page comes from its own computer, and it remembers who they are under that name.

## Walk

| Key | |
|---|---|
| click, then the mouse | look around |
| `W` `A` `S` `D` or the arrows | walk; with `Shift` faster |
| `Space` | jump |
| `F` | start and stop flying, also in the middle of a jump: then `W` goes where they look, `Space` up and `C` down |
| `E` / `C` | wave / crouch |
| `V` / `Q` | through their own eyes or from behind / look back |
| the wheel | the camera nearer or farther |
| `I` | what the page knows: the node, the people, the blocks |
| `Esc` | gives the mouse back, and takes the controls back from a block that steers them |

With a finger: the stick at the lower left walks, a drag anywhere else looks, and two fingers pinch the camera nearer or farther. The button at the lower right jumps; tapped twice it starts and stops flying, and held it then rises.

All of this goes on inside a block, at a walker's pace, unless the block forbids flying or steers them itself.

Blocks are the boxes with lit edges. One is empty until the person comes near, and then shows what its owner built. They walk in through any side, or fly in through the top, once the inside has loaded: until then the wall stops them and a line at the top says so, and it opens by itself. A block that is full or broken stays closed, and the line says which. Inside, the block is the whole world, and nothing in it is solid unless it steers them. A block's program is somebody else's code and runs shut in, without the person's files or network.

## In the page's address

Put `?` before the first and `&` between them, as in `https://lobby.ws/?at=40,-30&hideip`.

| | |
|---|---|
| `at=<x>,<z>` or `at=<x>,<z>,<degrees>` | Start there, turned that far to the left. |
| `hideip` | Keep this computer's internet address from other people. Everything then goes through a node, which is slower. The node always sees it. |
| `safemode` | Run nobody's program: every block is its plain box. This is the way back in if a block takes the page down. |
| `forget` | Forget the blocks this browser remembers, and their files. |

## When something is wrong

- **The top right stays at "Connecting" or "Offline":** the node is off, cannot be reached, or is not the one `world.json` names. `I` shows more at `node`. After the world was brought up to date an open page may have to be loaded again.
- **The world is empty, or a block is missing that others see:** a node has joined, and this page is older than the others'. Load it again. A page from this computer needs a `git pull`, the install of its step 1 and a new start.
- **A block stays closed although it is not full:** the line at its wall says why, and `I` says more at `interior` and `content`. Walk away for half a minute and come back, and it is tried again. Until its owner has repaired a broken one, nobody gets in.
- **Blocks look right from the street, and stepping in changes nothing:** the inside needs WebGPU. `I` then says `webgl2` at `gpu`. Try a recent Chrome. On Linux, switch on "Unsafe WebGPU Support" and "Vulkan" in `chrome://flags`.
- **`Port 7701 is already in use`:** the page already runs, or name another port: `(cd apps/web && MV_DEV_WEB_PORT=7702 pnpm exec vite)`.
