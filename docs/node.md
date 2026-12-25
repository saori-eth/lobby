# Run a node

You are a coding agent, and the person you work for wants to help carry this world. Talk to them in plain words, do the typing yourself, and run every command from the top of this repository.

A **node** introduces people to each other. It knows who is near whom, whose block stands where and the internet address of everyone who signs in. By default it relays encrypted traffic between players. It relays for no block: those are served by `mv-host`.

For `mv-host`, nodes handle claims, previews, nearby exteriors, visit requests and introductions. Files, program messages and poses between the host and its visitors travel directly: over HTTPS where the host has a public address, else over WebRTC on UDP. Both sides can learn each other's IP address, even when someone just walks past. Nodes never carry this traffic, also when a connection fails.

**Tell the person first:** starting a node does not add it to the public world. It joins when it is put on the world's list, [world.json](../world.json), and whoever runs the page https://lobby.ws decides that, since the new node then decides over a part of the ground. Everybody takes the new list by themselves (step 5).

**To visit or to host a block nobody needs a node of their own.** Every piece of ground is decided by two nodes of the list, and a block is held by both. So when one node is down or is started again, people still meet through the others and the blocks stay where they are. One more node takes a part of the ground from the others; it does not take connections off them, since everybody signs in to every node of the list. To join the world at https://lobby.ws it also needs a domain name and a certificate, because of the page's `https` (step 5).

## 1. Where it runs, and what it costs

Ask the person which it will be:

- **A small rented server (VPS)** is the simpler one if they have it: it has a public address of its own and no router in front, it stays on, and their home's address stays out of it. Do every step below on the server, over `ssh` if you are not on it, in a clone of this repository there. Their block can still be hosted from home.
- **A computer at home** costs nothing, and takes a router in which they can forward a port.

Either way it takes:

- A computer that stays on. A small one will do: the development world's node, with 18 peers and nothing to pass on, used 5 MB of memory, under 1 percent of one processor core and about 13 MB of traffic in an hour. Following the published list (step 5) takes about 4 MB of memory more.
- Upload and download for relayed pairs only. Pairs spread over their shared nodes. Allow about 0.75 kB a second each way for a pair that only moves about, 2.5 kB more for each who hears somebody talk, up to ten times that in a block whose program moves things with them. Twenty people near each other are 190 pairs, about 1.1 Mbit/s each way, and one core relays for some 300 in one crowd. It passes on at most 16 MiB a second in all and 512 KiB a second for one device. Used all the time, the first is about 43 500 GB in a month. Where traffic is paid for by the gigabyte, make it less with `--max-relay`, in kB a second: 1000 is at most about 2600 GB a month, and 100, the least it takes, 260. At 100 a few pairs can still move about and download. Eight people near each other need 150, up to 500 in a block where each of them moves things, and 1000 if they all download from each other at once (simulated). What the node itself says to people comes on top.
- A separate upload budget for skyline previews, up to 64 KiB/s total and 8 KiB/s per viewer. A viewer who arrives among 1,000 buildings takes 54 kB, once. The node caches up to 4,096 active claims, each with at most 216 bytes of geometry. Up to 2,048 viewers can subscribe. Each needs additional memory for up to 1,024 corners, versions and pending updates. The connection measurements below predate previews.
- The exteriors of blocks, for whoever comes near them. A host sends up to 16 KiB of compressed shapes per publication to each of the two nodes that hold its claim. They stay in memory only, up to 32 MB in all, blocks that look the same once; past that a block keeps its preview. A host may change its exterior 20 times at once and once a minute from then on; what comes sooner waits, and only the newest of it is sent on. The node never decompresses them. Browsers fetch each once over HTTP and keep it. The node sends at most 50 GB of them that way in 30 days, spread evenly like the avatar files below; `--exterior-traffic <GB a month>` changes that. Past it, and to pages of before node version 5, it sends them slowly over people's connections: 16 KiB/s in all and 4 KiB/s for one, which is about 42.5 GB in 30 days if it never pauses. A CDN can send most of them in the node's place (step 3). Hosts and pages of before node version 5 take part up to 2 KiB; what is longer they see as the preview.
- Lists of the blocks the node holds, for pages that show those kilometres away: one for each square of 1,024 m, with 42 bytes for a block that has an exterior, so 170 kB for 4,000 of them. The node makes the list of a square anew when something changed in it, every ten seconds at the most. A page fetches each list once and again when it has changed, and asks about once a minute which there are, which takes some 36 bytes for each square with blocks in it. What the node sends of this counts with the exteriors, under `--exterior-traffic`, and a CDN can send most of it.
- People's avatar files, each of up to 256 KiB. Two nodes hold each file for everybody else, in memory only, and send it once to every browser that has not seen it. An avatar that people sculpt today takes some 18 kB, and pages send none above 64 KiB. The node takes up to 64 MB of them, about 3,400 of 18 kB, and drops what was asked for longest ago; full, with larger files, it used 76 MB of memory in place of 5 (tried on one computer, over loopback). It sends at most 100 GB of them in 30 days, spread evenly: 139 MB an hour, some 7,700 of 18 kB, with a day's share saved up at most. Past that it says so and people fetch from the file's other node, and where that gives nothing either, from the page of whoever wears it, over the link they have with them anyway. `--avatar-traffic <GB a month>` changes that, and `--avatar-traffic 0` holds none and takes neither the memory nor the traffic. A CDN can send most of them in the node's place (step 3).
- Little for a crowd: with 160 people near each other, 96 of them inside four blocks, each of two nodes used 1.6 percent of one core and 12 MB (bots on one computer, over loopback, nothing passed on).
- Memory for every connection: about 30 kB, and up to 90 kB for one that means harm. With little memory, give `--max-connections` too. For 256 MB, shared with a proxy, `--max-connections 500 --max-relay 1000 --avatar-traffic 0` is right: with the first two, and before nodes held avatar files and exteriors of more than 2 KiB (500 blocks of the largest are 8 MB), the node then stayed under 130 MB with 495 people on it who all tried to fill its memory, and without the two options it went past 170 MB within seconds (tried on one computer, over loopback).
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

It says `mv-node listening on ws://192.168.1.20:7700 id ...`, and a line of counters every 10 seconds. It also warns that `world.json` does not list it, and says that it follows the list at the world's page. Step 5 is about that. `curl http://192.168.1.20:7700/` answers with a small page that names the node, the release of the world's software it is of, and the versions of the protocol it speaks, the newest and the oldest. `curl http://192.168.1.20:7700/version` answers with the release and the newest versions as JSON, such as `{"release":1,"node":1,"peer":1}`.

Give it that one address and never `0.0.0.0`, which is every network the computer is in. A host name that leads to the address does as well; it is looked up once, at the start. At home, reserve the address for this computer in the router, so that it stays the same.

### Optional CDN for avatar files, exteriors and lists of blocks

Without one, people fetch each other's avatar files and the exteriors of blocks from the node itself, and nothing has to be set up. With one, they ask the CDN first, and it asks the node once for each file and sends it to everybody else. That is worth it where the node's traffic is paid for or its line is slow.

1. In the CDN's settings, make an address for it, such as `https://cdn.example.com`, that fetches from the node's own `https://` address when it is first asked for something (often called a "pull zone" or an "origin"). It must pass the path on as it is, and go by the `Cache-Control` the node sends. There are two kinds: files at `/blobs/<64 hex digits>.bin`, which may be kept for a year, since a file's name is its hash, and at `/blocks/<number>/<number>.bin` which lists of blocks there are now, which may be kept for 30 seconds. A miss may not be kept at all. It needs no key, and nothing is uploaded to it.
2. Fetch a file twice through it, and one that nobody has, `/blobs/` with 64 zeros and `.bin`: the second answer for the file should come from the CDN's cache, and the miss is a 404 each time and never from it. Then `/blocks/0/0.bin`: a minute later it should come from the node again.
3. Start the node with `--cdn-url https://cdn.example.com`: `https://` only, with no login, query or fragment. The node tells everybody who signs in.

**With Cloudflare's proxy** the node's own name must stay out of it: UDP does not pass the proxy. Give the same server a second name that is proxied, and have the web server in front of the node pass on `/blobs/*` and `/blocks/*` alone at that name. `.bin` files are cached without a rule. Each data centre asks the node once by itself; "Tiered Cache", also in the free plan, has them ask each other first.

**Tell the person:** the CDN sees the internet address of everybody who looks at an avatar or a block through it, as the node does. It cannot change a file unnoticed, since every page checks the hash. Which lists there are now has no name to check it by, so there a CDN is believed, as the node is that names it. If it keeps that for more than five minutes, pages ask the node instead. When it is down, or gives anything but the file, pages fetch from the node, and in the end an avatar from the page of whoever wears it and an exterior over their connection to the node.

### Optional Discord activity alerts

Create an incoming webhook in a private Discord channel. Set `DISCORD_WEBHOOK_URL` in the service environment of **one** node and restart it. Use the complete `https://discord.com/api/webhooks/…` URL. Keep it out of the repository, the page and `world.json`. Remove it and restart to turn alerts off.

Deploy the updated node and page together. The page reports when it enters the world on node protocol 4. Earlier pages, standalone hosts, hosting tabs' extra connections and the supplied bots do not report arrivals. Earlier nodes still accept the page without alerts. With the current lobby.ws list each page connects to both nodes, so enabling both would duplicate alerts. A node can only report pages connected to it. If it restarts, reconnecting pages appear as new arrivals.

Alerts show a short guest ID by default. Players can choose **Settings → More → Share my name in activity alerts** in the tablet to share their signed name with nodes and hosts of blocks they enter. The node checks the signature and the identity it names. Discord receives the label, an online count and, on departure, the visit length. Multiple connections with the same world identity count once. Leaving starts a 30-second wait for reconnection, excluded from the duration. Delivery is best effort, with a bounded queue and no history on disk.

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

**The list decides which two nodes answer for which ground,** so every node, every host and every page has to have the same one. They see to that themselves: `world.json` names the world's `page`, and the list in force lies beside that page, at https://lobby.ws/world.json. Nodes, hosts and open pages read it as they start and then about every two minutes, and take a changed one as they run. **Nobody has to be started again for it.** One exception: the page may connect only to the nodes and relays of the list it was loaded with, so a page that was open before a node was added reaches that node once it is loaded again.

So whoever controls the page's address decides the list, for the nodes and the hosts too. It is not signed. If the page is down, or has something there that is no list, everybody keeps the list they have.

This is how it is changed:

1. **One node at a time.** The old list and the new one then name at least one node in common for every piece of ground. With two changes at once there can be ground for which they name none, and blocks there go missing for a while.
2. **To add a node:** start it and do step 4. It follows the published list already and grants nothing until it is on it. Then put it in `world.json` and bring the page up to date with that. If the page's server also runs a node, the new list is out only once that node is back after starting again, about a minute later.
3. **To take a node away:** take it out of `world.json` and bring the page up to date. Switch the node off ten minutes later. Until then it still holds blocks for those who have not read the new list.
4. **Bring the files up to date too.** A node begins with the list in its own `world.json` each time it starts. One that was added while its file did not name it grants nothing after a restart until it has read the published list, so if the page is down just then, it is of no use for as long. Once the new list is out, put it in the node's file: `git pull` if it is this repository's. It need not be started again for that. Hosts do well to pull now and then for the same reason.
5. **Wait ten minutes before the next change.** By then everybody who runs has read this one, and has let go of what they held by the old one.

**Areas.** `world.json` may also hand a rectangle of districts to a few of its nodes, with rules of its own for the blocks there. Such an area is arbitrated by its nodes alone, and the rest of the ground by the nodes in no area:

```json
"areas": [{ "name": "harbour", "districts": [2, 0, 5, 3], "nodes": ["<the name>"],
            "rules": { "margin": 20, "gap": 30, "maxSide": 216 } }]
```

`districts` are the x and z of the first district and of the last, both in the area; a district is 256 m on a side, and the four around the start stay open ground. `nodes` are 1 to 8 names from `nodes`, and a node is in one area at most. At least one node of `nodes` stays in no area, for the open ground: otherwise everybody near open ground would connect to nodes of areas far away. `margin` is how far a block keeps from the avenue, `gap` how far from the next block in the same district, and `maxSide` its longest side, in whole metres; each may be left out (12, 10, and what the margin leaves room for). Whoever runs the page hands areas out, as they do the list, and nodes take them with it. A file whose areas break a rule, or have another shape, is refused whole: a node will not start with it, and keeps the world it has if it is published. **Before a world file with areas is published, every node, host and page has to run this software**: one that reads no areas goes by a world of its own, and grants claims that the area's nodes do not.

**To go by a list of your own,** for a world of your own or because you do not want the published one: take `page` out of your copy of `world.json` (and name the copy with `--world` at a host), or name the nodes by hand (`--world` at a node in place of a file that has a `page`, `--node` at a host, `?node=` in the page's address). Nothing is fetched then, and the list is read once, at the start. Each change of it takes a restart of everybody who uses it: the nodes that stay go last when a node is added, and first when one is taken away, since by the shorter list a node decides over more ground.

Many routers do not lead their own public address back inside. A host in the same home can then be told where the node is, and follows the list all the same: `--reach <the name>=ws://192.168.1.20:7700`. For a page in the same home, put `?node=<the name>@ws://192.168.1.20:7700` in its address, and every other node of the list the same way.

**A page that is served over https can only use a node with `wss://`.** A plain `ws://` node serves pages that are opened from `http://localhost`, and everybody at https://lobby.ws would be without it. `wss://` takes a domain name and a proxy with a certificate in front of the node. The proxy has to pass on the node's plain HTTP answers too, `/skyline/…`, `/blobs/…` and `/blocks/…`, not the WebSockets alone. UDP must also reach the node on the same public port number, for STUN. At `node.drama.haus`, Traefik handles TCP 443 and forwards WebSockets to the node on its private port 7700. Docker forwards UDP 443 directly to UDP 7700 on that same container. Leave UDP 443 free of HTTP/3 on that address. Allow UDP through the provider firewall too, then repeat the test in step 4 from another network using the **public** port. A working HTTPS page alone tells you nothing about UDP.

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

`journalctl --user -u my-node -f` shows the counters. It is well when `sessions` (people and hosts signed in), `placed` and `blocks` are what you expect, the `in` and `out` totals grow, and the check of step 4.3 still answers. `tiles` counts the previews of buildings the node served over plain HTTP to pages too far away to connect to it (`GET /skyline/<x>/<z>` on its own port, answered from memory): requests, those answered "unchanged", and bytes. `blobs` counts the requests for people's avatar files, the exteriors of blocks and lists of blocks (`GET /blobs/<hash>.bin`), and those for something the node did not have, and `indexes` those for which lists there are now (`GET /blocks/<x>/<z>.bin`). `avatars` and `exteriors` say of each kind how many the node holds now and their bytes, and since it started the requests it refused because the traffic for now was used up, and the bytes it sent. With a CDN in front `asked` grows far more slowly than people look around. If `refused` keeps growing, give `--avatar-traffic` or `--exterior-traffic` more, or put a CDN in front.

A node that is started again has forgotten everything, and everybody signs in and claims their ground again within seconds. The pages of those who are there give it their avatar files again. Meanwhile the other node of each piece of ground holds the blocks, so nobody has to be told. Only do not restart two nodes at the same time: wait until `blocks` of the first is back to what it was. In a world of one node the blocks are away for those seconds.

After a `git pull`, build and restart it, whenever it suits you. Nodes, hosts and pages may be of different releases for a while and are updated in any order: a release that raises a version of the protocol speaks the one before too for a while, and the page of step 3 says which versions the node speaks and of which release it is ([versions.md](versions.md) lists them all). Do not stay behind for longer than that, since a later release can drop the oldest version.

To stop it for good, have it taken off the list (step 5), and ten minutes after that: `systemctl --user disable --now my-node`.

## 7. When something is wrong

| What you see | What it means |
|---|---|
| `Cannot assign requested address` | This computer has another address now. Do step 3 again, and reserve the address in the router. |
| `Address already in use` | A node already runs here, or something else has the port. |
| `warning: ... does not list this node` | The name in `world.json` is not the one after `--id`, the node is not on the list yet, or its file is older than the list (step 5). |
| `took the list of nodes at ...: ... and not this one` | The node is off the published list. It grants no new claims until it is on it, and needs no restart then. |
| `warning: the list of nodes at ... cannot be read` | The page is down or has no list in order. The node goes on with the one it has, and tries again. |
| `... its areas break a rule: ...` or `... area 2: ...` | The areas of `world.json` are not as step 5 has them. The message names what is wrong; the node goes on with the world it has. |
| `error: --cdn-url: ...` | The address of the CDN is not one a page can use. The message says why, and the node does not start with it. |
| It answers at home and not from outside | The forwarding, a firewall, or a provider that shares addresses (step 4). |
| TCP answers and UDP does not | Only TCP is forwarded. Player relays still work. Standalone hosts without an HTTPS address may be unreachable if STUN fails. |
