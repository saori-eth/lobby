# Host a block

You are a coding agent, and the person you work for wants a place of their own in this world. This page is all you need to begin. Talk to them in plain words, do the typing yourself, and run every command from the top of this repository.

A **block** is a box of ground. What is in it is a small program that you write and that this computer serves. People see it from the street and walk in. One person has one block, and it is there while this computer runs its host.

## 1. Get ready

1. **Linux.** The host watches the block's program through `/proc`, which macOS and Windows do not have. On Windows, WSL2 should do, but nobody has tried it yet: say so.
2. **Node 26.** `node --version` says `v26` or more. A distribution's own package is often older: get it from [nodejs.org](https://nodejs.org/en/download), or with [nvm](https://github.com/nvm-sh/nvm) and `nvm install 26`.
3. **The packages:** `npm install -g pnpm` if there is no `pnpm`, then `(cd apps/web && pnpm install)`. No Rust and no build is needed.
4. **A world to join.** Look at `world.json`. If its `nodes` list is empty there is no public world yet. Have the person ask whoever told them of this world for their node's entry, `{ "id": "<64 hex digits>", "url": "ws://..." }`, and put it in the list. Everybody in one world has the same list. (If a later `git pull` stops at `world.json`, run `git checkout world.json` and pull again: the new one has the list.)

## 2. Ask the person three things

- **What do you want to build?** A room, a garden, a shop, a stage. From that you pick the size yourself, in whole metres: about 8 x 8 for a room, 16 x 16 for a house, 40 x 40 for a plaza. The most is 60 x 60, and 64 high.
- **Where?** Near the start of the world, where everybody arrives, is what they get if they have no wish. If they have walked to a place they like, the page shows it at its top left, as `X 12.0 · Z -30.5`.
- **May visitors learn this computer's internet address?** Direct links are quicker and show it to them. If not, everything goes through a node, which is slower.

## 3. Take the ground first

```bash
mkdir -p blocks && cp -r dev/blocks/starter blocks/garden     # any name; git ignores blocks/, so a pull never touches it
```

Set `size` in `blocks/garden/block.json`. The order is x, **height**, z. The starter fits itself to every size from 6 x 4 x 6 to 60 x 20 x 60. Then check it and start the host at once, in the background:

```bash
node apps/host/bin/mv-host.mjs validate blocks/garden      # says "outside: ok"
node apps/host/bin/mv-host.mjs run blocks/garden --rtc-bind auto > blocks/garden.log 2>&1 &
echo $! > blocks/garden.pid                                # to stop it: kill $(cat blocks/garden.pid)
```

- **If visitors may not learn the address, write `--hide-ip` in place of `--rtc-bind auto`,** here and in step 5.
- For a place they have walked to, add `--near 12.0,-30.5`: it takes the free ground nearest to it.

A few seconds later, ask it how it stands:

```bash
node apps/host/bin/mv-host.mjs status blocks/garden
```

`block` ends with `live`, and `place` says where the block stands, **which side faces the start of the world**, and a link that starts somebody in front of it. A block is never turned, so the door goes in that side: set `FRONT` in `blocks/garden/main.js` to it (`'+z'`, `'-z'`, `'+x'` or `'-x'`).

The ground is theirs now. Start the page for the person ([visit.md](visit.md), from its step 3) and have them open the link. From farther away than some 8 m a block is an empty box of light.

## 4. Build while it runs

Edit the files in `blocks/garden` and leave the host alone. A second or two after each save it checks the folder and serves the new version, and the person sees it change. If the check fails, the last good version stays, and `status` says what is wrong under `folder errors`.

- **Read the contract first:** `engine/program.d.ts`, which is long, so read it in parts. It says what a program may do, with every call and every limit. Two of its sections can wait: HOLDING THE VISITOR, until the block is to steer its visitor, and THE OTHER END OF THE BLOCK, until visitors are to change something for each other.
- **Start from the starter.** `CHANGE` marks each place to change. Every new file has to be named in `files` in `block.json`.
- **Everything is modelled in code.** There are no model, picture or sound files: shapes are drawn by calls, textures are painted on a canvas, sound is computed.
- **There are two views of one place:** `outside`, from the street, and `init` with `frame`, the inside. Keep them alike. People come in through any wall, also from the back. They do so once the inside is ready: until `init` has returned and everything is drawn the walls are closed, so keep `init` to a second or so, and look at the inside before you serve it, since one that fails lets nobody in.
- **The middle is taken:** from the street, the host itself is seen as a figure that stands in the middle of the block. Put something there that can have one in it. In the starter it is the tree.
- **Examples:** `dev/blocks/plate` for something visitors change for each other, `dev/blocks/penthouse` for light, sky, textures and sound (`scene.js`), `dev/blocks/mulholland` for a body the visitor steers (`capybara.js`).

The host checks the outside alone, so look at the inside yourself:

```bash
node apps/web/scripts/look.mjs blocks/garden --serve --eye 0,1.6,5,0,0      # x, y, z in the box, degrees to the left, degrees up
```

It prints where the picture is and what the program logged. It needs the package `playwright` with its Chromium and says so if it is missing. Ask the person before you install it, put it outside this folder, and name its `node_modules` in `NODE_PATH`. Without it, the person is your eyes.

It runs the program with no host, so it shows nothing that people do together. For that, open the page in two tabs: they are two people.

## 5. Keep it running

While the host is off the block is gone, and somebody else may take the ground. A host that is started again goes back to its old place if that is free. To have it start with the computer, stop the one you started and make it a service, with the same options:

```bash
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/my-block.service <<END
[Unit]
Description=My block
[Service]
WorkingDirectory=$PWD
# If visitors may not learn this computer's address: --hide-ip in place of --rtc-bind auto.
ExecStart=$(command -v node) apps/host/bin/mv-host.mjs run blocks/garden --rtc-bind auto
Restart=always
RestartSec=10
# 3: another host with the same key has taken over.
RestartPreventExitStatus=3
# The host's certificate lasts 30 days and is made anew at every start.
RuntimeMaxSec=14d
[Install]
WantedBy=default.target
END
systemctl --user daemon-reload
systemctl --user enable --now my-block
loginctl enable-linger                        # it also runs while nobody is logged in
```

`journalctl --user -u my-block -f` shows what it says. `systemctl --user disable --now my-block` stops it for good. After a `git pull`, run the install of step 1 again and then `systemctl --user restart my-block`. The service names Node by its full path, so write it again when Node was updated. `--rtc-bind auto` finds the computer's address as the host starts: restart it when the computer has moved to another network.

**Another size:** change `block.json`, stop the host and start it again. It stays as near as it can, but read `place` again: the block may have moved, also when it gets its old size back, and the door may belong in another side. **Another place:** start it once with `--near <x,z>`.

## 6. The key

`~/.config/metaverse/host.key` is who they are in this world: whoever has the file can take their block. Have the person keep a copy somewhere safe, and share it with nobody. Never print it, paste it or commit it.

## 7. When something is wrong

| What you see | What it means |
|---|---|
| `the world file ... lists no node` | Step 1.4. |
| `status` says `not ready: no connection` | The node is off or cannot be reached. The host goes on trying. |
| `not live: the node says this ground is another node's` | A node has joined or left, and this `world.json` is older than the node's. `git pull`, then start the host again. |
| `rejected: UnsupportedVersion` | This copy and the node are of different versions. `git pull`, then start the host again. |
| `node-lost ... protocol error` | The `id` in `world.json` is not that node's. |
| `folder-failed ... FAILED while running` | The program threw. The line names the file and the line in it. |
| `REFUSED after building (mesh-outside)` | Something is drawn outside the box. It says what and how far. |
| `its size is now ...` | The size was changed under a running host. Stop it and start it again. |
| `OffscreenCanvas is not defined` | The program also runs at the host, which draws nothing. Begin `init` and `frame` with `if (world.isHost) return;`. |
| `The block has moved ...` | Somebody took the ground while the host was off. Tell the person the new place, and look at which side the door is in. |
| `a host already runs for this folder` | Stop the first one, or the service. |
| `stopping reason=retired` | A second host with the same key was started, for another folder or on another computer. One key has one block. |
