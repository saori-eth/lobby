# Run a node

You are a coding agent, and the person you work for wants to help carry this world. Talk to them in plain words, do the typing yourself, and run every command from the top of this repository.

A **node** introduces people to each other: it knows who is near whom and whose block stands where, and it passes traffic on for those who cannot connect directly. It stores nothing, and it cannot read what it passes on. It does see the internet address of everybody who signs in.

**Tell the person first:** check the current list in [world.json](../world.json) and agree on a switch with the other operators before changing it. Starting a node does not add it to the public world. A new list moves some existing blocks to a different node, so the page, hosts and nodes need to switch together (step 5).

**To visit or to host a block nobody needs a node of their own.** Another node takes a part of the ground and of the work. When one is down, people can still meet through another node, and the blocks on the ground of the first are away until it is back. To join the world at https://lobby.ws it also needs a domain name and a certificate, because of the page's `https` (step 5).

## 1. Where it runs, and what it costs

Ask the person which it will be:

- **A small rented server (VPS)** is the simpler one if they have it: it has a public address of its own and no router in front, it stays on, and their home's address stays out of it. Do every step below on the server, over `ssh` if you are not on it, in a clone of this repository there. Their block can still be hosted from home.
- **A computer at home** costs nothing, and takes a router in which they can forward a port.

Either way it takes:

- A computer that stays on. A small one will do: the development world's node, with 18 peers and nothing to pass on, used 5 MB of memory, under 1 percent of one processor core and about 13 MB of traffic in an hour.
- Upload and download for the pairs of people it passes traffic on for: about 3 kB a second each way for a pair that only moves about, about 11 kB while one of them downloads a block. Ten people of whom no two can connect directly are 45 pairs, 1 to 4 Mbit/s each way. It passes on at most 16 MiB a second in all and 512 KiB a second for one device. Used all the time, the first is about 43 500 GB in a month. Where traffic is paid for by the gigabyte, make it less with `--max-relay`, in kB a second: 1000 is at most about 2600 GB a month, and 100, the least it takes, 260. At 100 a few pairs can still move about and download. Eight people of whom no two can connect directly need 150, and 1000 if they all download from each other at once (simulated). What the node itself says to people comes on top. [relay.md](relay.md) has the measurements and what they leave out.
- Memory for every connection: about 30 kB, and up to 90 kB for one that means harm. With little memory, give `--max-connections` too. For 256 MB, shared with a proxy, `--max-connections 500 --max-relay 1000` is right: the node then stayed under 130 MB with 495 people on it who all tried to fill its memory, and without the two options it went past 170 MB within seconds (tried on one computer, over loopback).
- One port open to the internet, and the server's or the home's internet address in `world.json`, which everybody in this world reads.

## 2. Build it

It needs Rust ([rustup.rs](https://rustup.rs), which then fetches the right version by itself) and a C compiler (`build-essential` on Debian and Ubuntu). Right after Rust was installed `cargo` is found only in a new shell, or after `. ~/.cargo/env`.

```bash
cargo build --release -p mv-node          # makes target/release/mv-node
```

A server with one core and 1 GB of memory is enough for that (tried with `-j1` and 900 MB).

## 3. Start it

It needs two things that stay the same: a **name**, which is 64 random hex digits and no secret, and this computer's **own address**: at home the one in the home network, on a server often the public one. The second command finds it.

```bash
openssl rand -hex 32                                    # the name: make it once and keep it
ip -4 route get 1.1.1.1 | grep -oP 'src \K\S+'          # the address, such as 192.168.1.20 at home
target/release/mv-node --bind 192.168.1.20:7700 --id <the name> --world-file world.json
```

It says `mv-node listening on ws://192.168.1.20:7700 id ...`, and a line of counters every 10 seconds. It also warns that `world.json` does not list it, which step 5 mends. `curl http://192.168.1.20:7700/` answers with a small page that names the node and its protocol version.

Give it that one address and never `0.0.0.0`, which is every network the computer is in. A host name that leads to the address does as well; it is looked up once, at the start. At home, reserve the address for this computer in the router, so that it stays the same.

## 4. Let the world in

1. Open port **7700** for **TCP and UDP**: people sign in over TCP and find their way to each other over UDP.
   - **On a rented server** there is nothing to forward. Open the port in the provider's firewall, if it has one: it is on the provider's website, often as "firewall" or "security group", and only the person can log in there.
   - **At home,** forward the port to this computer in the router.
   - **In both cases,** open it in this computer's own firewall too, if one is on (`sudo ufw status`, then `sudo ufw allow 7700`, which is both TCP and UDP).
2. Find the public address: `curl -4 https://api.ipify.org`. On a server it is the one they log in to, also where step 3 found another: some providers put one in front of the other, and the node still binds the one of step 3. At home: if the router shows another address for its internet side, the provider shares one among several homes, and no forwarding will help. A small rented server does it then.
3. Check TCP from outside: on a phone with Wi-Fi off, open `http://<public address>:7700/`. It shows the page of step 3.
4. Check UDP from outside: run this on a computer in another network: for a server, the one at home; for a home, one on that phone's hotspot. It prints `UDP answers`.

```bash
node -e '
const [host, port] = process.argv.slice(1), udp = require("node:dgram").createSocket("udp4");
udp.on("message", () => { console.log("UDP answers"); process.exit(0); });
udp.send(Buffer.from("000100002112a442" + "00".repeat(12), "hex"), port, host);
setTimeout(() => { console.log("no answer over UDP"); process.exit(1); }, 3000);' <public address> 7700
```

If the provider changes the address now and then, use a name that follows it (dynamic DNS) in place of the address.

## 5. Put it in the world's list

Add it to `nodes` in `world.json`:

```json
{ "nodes": [{ "id": "<the name>", "url": "ws://<public address>:7700" }] }
```

**Every node, every host and every page must have the same list,** because the list decides which node answers for which ground. So the change goes into the repository everybody clones, and then everybody pulls it and starts their node, host or page again. Tell them: a host that was not started again can lose its block to the new list and does not get it back by itself (its `status` says why), and a page that was not started again does not show every block.

Many routers do not lead their own public address back inside. A host or a page in the same home can then use the home address with the same name: `--node <the name>@ws://192.168.1.20:7700` for the host, `?node=<the name>@ws://192.168.1.20:7700` in the page's address. With more nodes in the list, give all of them that way.

**A page that is served over https can only use a node with `wss://`.** A plain `ws://` node serves pages that are opened from `http://localhost`, and everybody at https://lobby.ws would be without it. `wss://` takes a domain name and a proxy with a certificate in front of the node. UDP must also reach the node on the same public port number ([relay.md](relay.md)). On Fly.io see [deploy/fly.toml](../deploy/fly.toml). At `node.drama.haus`, Traefik handles TCP 443 and forwards WebSockets to the node on its private port 7700. Docker forwards UDP 443 directly to UDP 7700 on that same container. Leave UDP 443 free of HTTP/3 on that address. Allow UDP through the provider firewall too, then repeat the test in step 4 from another network using the **public** port. A working HTTPS page alone tells you nothing about UDP.

## 6. Keep it up

On a server, log in as the account the node is to run under, and better not as `root`. After a `su` to it, `systemctl --user` finds nothing to talk to.

```bash
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/my-node.service <<END
[Unit]
Description=My node
[Service]
WorkingDirectory=$PWD
ExecStart=$PWD/target/release/mv-node --bind 192.168.1.20:7700 --id <the name> --world-file world.json --stats 60
Restart=always
RestartSec=10
[Install]
WantedBy=default.target
END
systemctl --user daemon-reload
systemctl --user enable --now my-node
loginctl enable-linger                        # it also runs while nobody is logged in
```

`journalctl --user -u my-node -f` shows the counters. It is well when `sessions` (people and hosts signed in), `placed` and `blocks` are what you expect, the `in` and `out` totals grow, and the check of step 4.3 still answers.

A node that is started again with the same list has forgotten everything, and everybody signs in and claims their ground again within seconds. After a `git pull`, build and restart it. A change of the protocol's version needs every node, host and page to change together: tell the others. To stop it for good: `systemctl --user disable --now my-node`, and take it out of `world.json`.

## 7. When something is wrong

| What you see | What it means |
|---|---|
| `Cannot assign requested address` | This computer has another address now. Do step 3 again, and reserve the address in the router. |
| `Address already in use` | A node already runs here, or something else has the port. |
| `warning: ... does not list this node` | The name in `world.json` is not the one after `--id`. |
| It answers at home and not from outside | The forwarding, a firewall, or a provider that shares addresses (step 4). |
| TCP answers and UDP does not | Only TCP is forwarded. People still meet, and the node has to pass more of their traffic on. |
