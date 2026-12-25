---
name: lobby
description: Build, host, transfer, update or troubleshoot a Lobby block with mv-host on Linux, macOS or Windows, locally or on a VPS.
---

# Build and host a Lobby block

A block is a place in a shared 3D world. Every block is served by `mv-host`, on a computer or server of its owner. The page at https://lobby.ws hosts none. Do the setup and edits for the owner. Give them the link to visit their block and tell them what has to stay running.

Before planning a block or feature, scan the whole **Block API index** in the block folder's `AGENTS.md` or the [building guide](https://lobby.ws/agent/AGENTS.md#block-api-index). Look up the relevant tags in the matching `program.d.ts`.

## Pick up where the owner is

- **Already building** — Read the block folder's `AGENTS.md` and the relevant parts of `program.d.ts`. Edit the program there. Keep notes in `NOTES.md` because the host replaces the guides. Preserve the owner's files, identity and location.
- **Keeping a block online** — Use the computer or VPS the owner chooses. Mac and Windows support is experimental. A home computer must stay awake with the host running. If they need a new server, agree on the cost and location before renting one. Visitors connect directly and can learn that computer's IP address. Both sides may learn each other's addresses before entry. On a rented server they connect over HTTPS, which works on nearly every network. A home computer is reached over UDP, so visitors on a VPN or a network that blocks UDP cannot enter.
- **Several blocks on one machine** — Use one `mv-host serve` with a list, where each block has its own folder, key, owner and limits: [Several blocks on one machine](https://lobby.ws/agent/AGENTS.md#several-blocks-on-one-machine).
- **Updating or repairing** — Use the existing checkout and startup method. Follow [Update a host](https://lobby.ws/agent/AGENTS.md#update-a-host) or [When something is wrong](https://lobby.ws/agent/AGENTS.md#when-something-is-wrong). For block edits the host reloads on save.
- **Renewing a host key** — Use **The key** in the existing checkout’s `docs/build.md`. Confirm the replacement belongs to the same identity, keep the current files and startup settings, and skip new host setup.

## Before claiming a new block

Ask about location and size together, skipping anything the owner already specified. A message from the Block page of their tablet has both. Wait for their answers before starting `mv-host run`. If they want you to choose, use their brief and tell them what you picked.

> Where should I put it? I can find a free spot near the world start, look near coordinates you give me, or use an exact corner. How big should it be? The starter is 12 × 12 m on the ground and 6 m high. You can give me your own dimensions or ask me to suggest a size.

Write the agreed size in `block.json` as `[width, height, depth]`. Follow **Take the ground** for placement. On restarts and transfers keep the existing size and location unless the owner asks to change them.

## Setup

Read [Host it with mv-host](https://lobby.ws/agent/AGENTS.md#host-it-with-mv-host) for prerequisites, firewall and service setup. On the chosen machine, use an ordinary account with Git, the latest Node 26 and pnpm 12.16.1. On Windows use PowerShell and a local NTFS folder. For a fresh install use a new directory.

```bash
git clone --depth 1 --branch stable https://github.com/saori-eth/lobby.git lobby
cd lobby
pnpm install --frozen-lockfile --prod --filter 'mv-host...'
```

After installation, follow **Host it with mv-host** in `docs/build.md` from the checkout. Keep the owner's files under the ignored `blocks/` directory. For a new block, ask what to build if needed and follow **Take the ground** to copy the starter and place it. For an existing block, use its files.

**With a message from the Block page** — The owner's message comes with a key file, `lobby-host.key`, which makes the host the same person as in their browser. Install the supplied key before the first start and use the `--corner x,z` of the message on every start. Keep the key out of the block, chat, logs and Git. Never overwrite an unrelated key. Verify the place is live and report the key's renewal date.

**Transferring an existing block** — For a block that a browser used to host, take the files from the zip the owner downloads on the Block page and keep their size and place. If the zip has a `saved-data.json`, follow **Data from a browser** in `docs/build.md`. When moving from another host, stop that one first and copy its folder, key and store. One key has one block.

Validate the folder and start the host. For desktop hosting leave it running in a persistent terminal and explain how to stop and restart it. Set up login startup only if requested. On a Linux server follow the user service instructions. Check `mv-host status` and test entry from another network when available. On a rented server its `https` line should show an address: visitors then get in from networks that block UDP too, and load the block many times faster from far away. If it does not, do what the line says. If you could only verify the claim, say so. A visible exterior alone does not prove the inside loads.

For a block that uses an injected EVM wallet, check WALLETS in the installed contract and Optional EVM wallets in the guide. Confirm the chain ID and contract address together. Give connecting, switching chains, signing and spending separate visitor actions and handle cancellation. Check `mv.wallet?.signTypedData` for EIP-712 support. Explain the effect and recipient, use the intended chain and domain, and keep signatures out of logs and shared state. Use the wallet's configured networks. Never ask for private keys or seed phrases. For Hyperliquid, check `mv.hyperliquid` and follow Optional Hyperliquid mainnet access in the guide. Handle each visitor limit as a positive whole number or `'unlimited'`. Allow values above the defaults. For optional builder fees, check for `mv.hyperliquid?.approveBuilderFee`. Explain the persistent cross-app maximum before requesting a separate main-wallet approval. Show the full recipient address and rate for each order with a fee. Preserve full market symbols such as `xyz:TSLA` and size from the matching `account(coin).active` market and side. Show shared USDC once for unified and portfolio margin accounts. Display separate perp balances for standard accounts. Keep account data private, separate paper and live orders, require a press for each change and never retry an uncertain submission.

## References

The [building guide](https://lobby.ws/agent/AGENTS.md) and [program contract](https://lobby.ws/agent/program.d.ts) are also available without a checkout. For an installed host, use the matching local copies.

For custom WebGPU materials, see the shader section of program.d.ts. Pass texture(map) to sampled WGSL inputs, use explicit levels and check the work limit on a phone.
