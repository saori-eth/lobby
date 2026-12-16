# Visit the world

You are a coding agent, and the person you work for wants to walk around in this world. There is no public page yet, so this computer serves the page to its own browser. Run every command from the top of this repository.

## Start

1. **Node 26** (`node --version` says `v26` or more; from [nodejs.org](https://nodejs.org/en/download), or with [nvm](https://github.com/nvm-sh/nvm) and `nvm install 26`) and the packages: `npm install -g pnpm` if there is no `pnpm`, then `(cd apps/web && pnpm install)`. No Rust is needed. Only Linux has been tried.
2. **A world.** If the `nodes` list in `world.json` is empty there is no public world yet. Have the person ask whoever told them of this world for their node's entry and put it in the list.
3. **The page.** Start it in the background and leave it running:

   ```bash
   (cd apps/web && pnpm exec vite)        # says: Local: http://127.0.0.1:7701/
   ```

4. Have the person open **http://localhost:7701/** in a recent Chrome or Edge. It has to be this very address: a browser gives a page over plain `http` what it needs to draw only if the page comes from its own computer, and it remembers who they are under that name.

They are in when the top right says how many people are nearby, with a green dot. The top left says where they stand: `X 12.0 · Z -30.5`. Everybody starts at 0, 0.

## Walk

| Key | |
|---|---|
| click, then the mouse | look around |
| `W` `A` `S` `D` or the arrows | walk; with `Shift` faster |
| `E` / `C` | wave / crouch |
| `V` / `Q` | through their own eyes or from behind / look back |
| `I` | what the page knows: the node, the people, the blocks |
| `Esc` | gives the mouse back, and takes the controls back from a block that steers them |

With a finger: the stick at the lower left walks, a drag anywhere else looks.

Blocks are the boxes with lit edges. One is empty until the person comes near, and then shows what its owner built. They walk in through any side, once the inside has loaded: until then the wall stops them and a line at the top says so, and it opens by itself. A block that is full or broken stays closed, and the line says which. Inside, the block is the whole world, and nothing in it is solid unless it steers them. A block's program is somebody else's code and runs shut in, without the person's files or network.

## In the page's address

Put `?` before the first and `&` between them, as in `http://localhost:7701/?at=40,-30&hideip`.

| | |
|---|---|
| `at=<x>,<z>` or `at=<x>,<z>,<degrees>` | Start there, turned that far to the left. |
| `hideip` | Keep this computer's internet address from other people. Everything then goes through a node, which is slower. The node always sees it. |
| `safemode` | Run nobody's program: every block is its plain box. This is the way back in if a block takes the page down. |
| `forget` | Forget the blocks this browser remembers. |

## When something is wrong

- **The top right stays at "Connecting" or "Offline":** the node is off, cannot be reached, or is not the one `world.json` names. `I` shows more at `node`.
- **The world is empty, or a block is missing that others see:** a node has joined, and this `world.json` is older than the others'. `git pull`, run the install of step 1, and start the page again.
- **A block stays closed although it is not full:** the line at its wall says why, and `I` says more at `interior` and `content`. Walk away for half a minute and come back, and it is tried again. Until its owner has repaired a broken one, nobody gets in.
- **Blocks look right from the street, and stepping in changes nothing:** the inside needs WebGPU. `I` then says `webgl2` at `gpu`. Try a recent Chrome. On Linux, switch on "Unsafe WebGPU Support" and "Vulkan" in `chrome://flags`.
- **`Port 7701 is already in use`:** the page already runs, or name another port: `(cd apps/web && MV_DEV_WEB_PORT=7702 pnpm exec vite)`.
