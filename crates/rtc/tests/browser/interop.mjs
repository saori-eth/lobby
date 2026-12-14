// Checks that a real browser can hold an mv-rtc link.
//
// Launches headless Chromium, and for each case starts the `echo` example, connects a plain RTCPeerConnection in
// a blank page to it, and verifies an echo on all three channels. This script is the relay: it carries
// signalling lines between the page and the example's standard input and output.
//
// On the `blob` channel it also moves bulk both ways. The page sends 2 MiB to the example and gets it back,
// holding its own queue between a low mark and a cap with `bufferedAmount` and `bufferedamountlow`, which is how
// a page should send on this channel. Then the example floods the page with 8 MiB while the page times round
// trips on `ctl` and counts echoes on `pose`, and the numbers are printed beside those taken without the flood.
//
// Cases: the page makes the offer or the answer, and it either trickles its candidates as `candidate` payloads
// or waits until gathering is complete and sends only its description. Each of those four ends with the page
// closing its connection. In three more cases the page closes just one channel (`pose`, then `blob`), and the
// example closes the link; either way the other end must notice.
//
// Run from the repository root, after building the example:
//
//   cargo build -p mv-rtc --example echo
//   node crates/rtc/tests/browser/interop.mjs
//
// Environment:
//   MV_RTC_ECHO   path of the built example. Default: target/debug/examples/echo under CARGO_TARGET_DIR or the
//                 repository root.
//   NODE_PATH     must lead to a `playwright` package if Node cannot find one from this directory.
//   CHROMIUM_ARGS extra Chromium flags, space separated, e.g. --disable-features=WebRtcHideLocalIpsWithMdns
//
// Exits 0 if every case passes, 1 otherwise.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const targetDir = process.env.CARGO_TARGET_DIR ?? resolve(root, "target");
const echoBin = process.env.MV_RTC_ECHO ?? resolve(targetDir, "debug/examples/echo");
if (!existsSync(echoBin)) {
  console.error(`echo example not found at ${echoBin}; run: cargo build -p mv-rtc --example echo`);
  process.exit(1);
}

// How long any one case may take.
const CASE_TIMEOUT_MS = 60_000;

// Runs in the page. Returns a report of what was verified, or throws.
async function pageSide({ pageOffers, trickle, closer }) {
  const log = [];
  const pc = new RTCPeerConnection();

  // The channel setup every mv-rtc peer must mirror.
  const ctl = pc.createDataChannel("ctl", { negotiated: true, id: 0 });
  const pose = pc.createDataChannel("pose", { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
  const blob = pc.createDataChannel("blob", { negotiated: true, id: 2 });
  ctl.binaryType = pose.binaryType = blob.binaryType = "arraybuffer";

  const sent = [];
  const send = (payload) => {
    sent.push(payload.type);
    return window.sendSignal(JSON.stringify(payload));
  };
  const candidates = [];
  pc.onicecandidate = (event) => {
    if (event.candidate) candidates.push(event.candidate.candidate);
    if (!trickle) return;
    // `event.candidate` is null at the end of gathering; mv-rtc ignores that marker.
    send({ type: "candidate", ...(event.candidate ? event.candidate.toJSON() : { candidate: null }) });
  };
  const gathered = new Promise((done) => {
    pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && done());
  });
  // Sends the local description: at once when trickling, otherwise once every candidate is inside it.
  const sendDescription = async () => {
    if (!trickle) await gathered;
    await send(pc.localDescription.toJSON());
  };

  const received = [];
  let gotAnswer;
  const answered = new Promise((done) => (gotAnswer = done));
  window.onSignal = async (text) => {
    const payload = JSON.parse(text);
    received.push(payload.type);
    if (payload.type === "offer") {
      await pc.setRemoteDescription(payload);
      await pc.setLocalDescription(await pc.createAnswer());
      await sendDescription();
    } else if (payload.type === "answer") {
      await pc.setRemoteDescription(payload);
      gotAnswer();
    } else {
      throw new Error(`unexpected payload type ${payload.type}`);
    }
  };

  const opened = (channel) =>
    new Promise((done, fail) => {
      if (channel.readyState === "open") return done();
      channel.onopen = () => done();
      channel.onerror = (event) => fail(new Error(`${channel.label}: ${event.error?.message}`));
    });
  const nextMessage = (channel) => new Promise((done) => (channel.onmessage = (event) => done(event.data)));
  const same = (a, b) => a.byteLength === b.byteLength && new Uint8Array(a).every((x, i) => x === b[i]);

  if (pageOffers) {
    await pc.setLocalDescription(await pc.createOffer());
    await sendDescription();
    await answered;
  } else {
    await window.startPeer();
  }
  await Promise.all([opened(ctl), opened(pose), opened(blob)]);
  log.push(
    `channels open: ctl id ${ctl.id}, pose id ${pose.id} ordered ${pose.ordered} maxRetransmits ${pose.maxRetransmits}, ` +
      `blob id ${blob.id} ordered ${blob.ordered} maxRetransmits ${blob.maxRetransmits}`,
  );

  // Reliable: a small binary message, one the size of a real first message, and a text message. The echo
  // always comes back as binary, since mv-rtc sends binary.
  const big = new Uint8Array(6000);
  for (let i = 0; i < big.length; i += 1) big[i] = (i * 31 + 7) & 0xff;
  const text = "hello from the browser";
  for (const [name, message, expected] of [
    ["small", new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([1, 2, 3, 4, 5])],
    ["6000 bytes", big, big],
    ["text", text, new TextEncoder().encode(text)],
  ]) {
    const reply = nextMessage(ctl);
    ctl.send(message);
    const data = await reply;
    if (!(data instanceof ArrayBuffer)) throw new Error(`ctl echo of ${name} is not binary`);
    if (!same(data, expected)) throw new Error(`ctl echo of ${name} differs`);
    log.push(`ctl echoed ${name}`);
  }

  // An empty message reaches mv-rtc but cannot be echoed (mv-rtc cannot send one). It must not hold up the
  // messages behind it.
  {
    const reply = nextMessage(ctl);
    ctl.send(new Uint8Array(0));
    ctl.send(new Uint8Array([9]));
    const data = await reply;
    if (!same(data, new Uint8Array([9]))) throw new Error("ctl echo after an empty message differs");
    log.push("ctl carried on after an empty message");
  }

  // Unreliable: any one datagram may be lost, so keep sending numbered ones until three echoes have come back.
  {
    const seen = new Set();
    pose.onmessage = (event) => {
      const bytes = new Uint8Array(event.data);
      if (bytes.length !== 100 || !bytes.every((x, i) => i === 0 || x === ((bytes[0] + i) & 0xff))) {
        seen.add("damaged");
      } else {
        seen.add(bytes[0]);
      }
    };
    for (let number = 0; seen.size < 3; number += 1) {
      if (number >= 200) throw new Error(`only ${seen.size} of 200 datagrams were echoed`);
      const bytes = new Uint8Array(100);
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = (number + i) & 0xff;
      pose.send(bytes);
      await new Promise((done) => setTimeout(done, 20));
    }
    if (seen.has("damaged")) throw new Error("a pose echo arrived damaged");
    log.push("pose echoed datagrams");
  }

  // Bulk. A message on `blob` is numbered in its first four bytes, and every later byte is the low byte of that
  // number plus the byte's place, which is also what the example's flood sends.
  const CHUNK = 16 * 1024 + 11; // the usual blob message: a chunk of a blob with what mv-proto puts before it
  const LARGEST = 32 * 1024 + 64; // mv-rtc's MAX_BLOB_MESSAGE_LEN
  const numbered = (number, length) => {
    const bytes = new Uint8Array(length);
    new DataView(bytes.buffer).setUint32(0, number);
    for (let i = 4; i < length; i += 1) bytes[i] = (number + i) & 0xff;
    return bytes;
  };
  const isNumbered = (data, number) => {
    const bytes = new Uint8Array(data);
    if (bytes.length < 4 || new DataView(data).getUint32(0) !== number) return false;
    return bytes.every((x, i) => i < 4 || x === ((number + i) & 0xff));
  };
  for (const [name, length] of [["a small message", 5], ["a chunk", CHUNK], ["the largest message", LARGEST]]) {
    const reply = nextMessage(blob);
    blob.send(numbered(7, length));
    const data = await reply;
    if (!(data instanceof ArrayBuffer) || data.byteLength !== length || !isNumbered(data, 7)) {
      throw new Error(`blob echo of ${name} differs`);
    }
    log.push(`blob echoed ${name} (${length} bytes)`);
  }

  // The page sends 2 MiB of chunks and gets them back. It keeps its own queue under a cap and goes on when the
  // browser reports the queue low: the same two numbers mv-rtc uses, so both ends behave alike.
  {
    const LOW = 64 * 1024; // mv-rtc's BLOB_LOW_MARK
    const CAP = 256 * 1024; // mv-rtc's BLOB_QUEUE_CAP
    const count = 128;
    blob.bufferedAmountLowThreshold = LOW;
    let next = 0;
    let back = 0;
    let waits = 0;
    let most = 0;
    const allBack = new Promise((done, fail) => {
      blob.onmessage = (event) => {
        if (event.data.byteLength !== CHUNK || !isNumbered(event.data, back)) fail(new Error(`blob chunk ${back} came back wrong`));
        back += 1;
        if (back === count) done();
      };
    });
    const pump = () => {
      while (next < count && blob.bufferedAmount + CHUNK <= CAP) {
        blob.send(numbered(next, CHUNK));
        next += 1;
        most = Math.max(most, blob.bufferedAmount);
      }
      if (next < count) waits += 1;
    };
    blob.onbufferedamountlow = pump;
    pump();
    await allBack;
    blob.onbufferedamountlow = null;
    if (waits === 0) throw new Error("the page's blob queue never filled, so its back-pressure was not exercised");
    log.push(`blob carried ${count} chunks to the echo and back; the page queued at most ${most} bytes and waited for bufferedamountlow ${waits} times`);
  }

  // The example floods the page with 8 MiB on `blob`. For as long as that takes, every 5 ms, the page sends a
  // ping on `ctl` and a datagram on `pose`, both of which the example echoes. The same is done first without
  // the flood, 50 times.
  {
    const FLOOD = 8 * 1024 * 1024;
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const beside = async (running, atLeast) => {
      const sentAt = [];
      const trips = [];
      let posesBack = 0;
      ctl.onmessage = (event) => {
        const number = new DataView(event.data).getUint32(0);
        if (number !== trips.length) throw new Error(`ping ${number} came back out of order`);
        trips.push(performance.now() - sentAt[number]);
      };
      pose.onmessage = () => (posesBack += 1);
      while (running() || sentAt.length < atLeast) {
        const ping = new Uint8Array(4);
        new DataView(ping.buffer).setUint32(0, sentAt.length);
        sentAt.push(performance.now());
        ctl.send(ping);
        pose.send(new Uint8Array(100));
        await sleep(5);
      }
      for (let waited = 0; trips.length < sentAt.length; waited += 10) {
        if (waited > 10_000) throw new Error(`only ${trips.length} of ${sentAt.length} pings came back`);
        await sleep(10);
      }
      await sleep(50);
      const sorted = [...trips].sort((a, b) => a - b);
      const at = (part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))].toFixed(1);
      return `${trips.length} ctl round trips: median ${at(0.5)} ms, 90% ${at(0.9)} ms, worst ${at(1)} ms; ${posesBack} of ${sentAt.length} poses echoed`;
    };
    log.push(`without a flood: ${await beside(() => false, 50)}`);

    let received = 0;
    let number = 0;
    let damaged = null;
    blob.onmessage = (event) => {
      if (!isNumbered(event.data, number)) damaged ??= number;
      number += 1;
      received += event.data.byteLength;
    };
    const started = performance.now();
    let took = 0;
    await window.flood(FLOOD);
    const report = await beside(() => {
      if (received >= FLOOD && took === 0) took = performance.now() - started;
      return received < FLOOD;
    }, 0);
    if (damaged !== null) throw new Error(`flood message ${damaged} arrived damaged or out of order`);
    if (received !== FLOOD) throw new Error(`the flood brought ${received} bytes instead of ${FLOOD}`);
    log.push(`beside a flood of ${FLOOD} bytes in ${number} messages, which took ${took.toFixed(0)} ms: ${report}`);
  }

  const mdns = candidates.filter((line) => line.includes(".local")).length;
  log.push(`page sent [${sent.join(", ")}], received [${received.join(", ")}]`);
  log.push(`page gathered ${candidates.length} candidates, ${mdns} of them hidden behind .local names`);

  // Closing here, the whole connection or just one channel, must end the link at the other end, which the
  // script checks by the example's exit.
  if (closer === "page") {
    pc.close();
    return log;
  }
  if (closer === "page, the pose channel") {
    pose.close();
    return log;
  }
  if (closer === "page, the blob channel") {
    blob.close();
    return log;
  }

  // The other end closes. All three channels here must report it.
  const closed = (channel) =>
    new Promise((done) => {
      if (channel.readyState === "closed") return done();
      channel.onclose = () => done();
    });
  const allClosed = Promise.all([closed(ctl), closed(pose), closed(blob)]);
  await window.closePeer();
  await allClosed;
  log.push(`page saw all three channels close; connection state ${pc.connectionState}`);
  pc.close();
  return log;
}

async function runCase(browser, { pageOffers, trickle, closer }) {
  const name =
    `page ${pageOffers ? "offers" : "answers"}, ` +
    `${trickle ? "trickled candidates" : "candidates in the description"}, ` +
    `closed by: ${closer}`;
  const echo = spawn(echoBin, [pageOffers ? "answer" : "offer"], { stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  echo.stderr.on("data", (chunk) => (stderr += chunk));
  const exited = new Promise((done) => echo.on("exit", (code, signal) => done({ code, signal })));
  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  let timer;
  try {
    await page.goto("about:blank");
    await page.exposeFunction("sendSignal", (line) => void echo.stdin.write(`${line}\n`));

    // Lines from the example go to the page. When the example makes the offer, its first line may be ready
    // before the page is; hold lines until the page asks for them.
    const held = [];
    let started = pageOffers;
    const deliver = (line) => page.evaluate((text) => window.onSignal(text), line).catch((error) => pageErrors.push(String(error)));
    createInterface({ input: echo.stdout }).on("line", (line) => (started ? deliver(line) : held.push(line)));
    await page.exposeFunction("startPeer", () => {
      started = true;
      held.splice(0).forEach(deliver);
    });

    await page.exposeFunction("closePeer", () => void echo.stdin.write("close\n"));
    await page.exposeFunction("flood", (bytes) => void echo.stdin.write(`flood ${bytes}\n`));

    const timeout = new Promise((_, fail) => {
      timer = setTimeout(() => fail(new Error(`timed out after ${CASE_TIMEOUT_MS} ms`)), CASE_TIMEOUT_MS);
    });
    const log = await Promise.race([page.evaluate(pageSide, { pageOffers, trickle, closer }), timeout]);
    if (pageErrors.length > 0) throw new Error(`page errors: ${pageErrors.join("; ")}`);

    // The link is closed, by one end or the other. The example must have noticed and ended, successfully
    // because the link had opened.
    const { code, signal } = await Promise.race([exited, timeout]);
    if (code !== 0) throw new Error(`echo exited with code ${code} signal ${signal} after the link closed`);
    log.push("echo saw the link close and exited 0");
    if (!stderr.includes("reliable 0 bytes")) throw new Error("echo did not report the empty message");
    log.push("echo received the empty message as empty bytes");
    const flooded = stderr.split("\n").find((line) => line.includes("flood queued"));
    if (!flooded) throw new Error("echo did not report its flood");
    log.push(flooded.replace("echo: ", "echo's "));

    console.log(`PASS  ${name}`);
    for (const line of log) console.log(`        ${line}`);
    return true;
  } catch (error) {
    console.log(`FAIL  ${name}`);
    console.log(`        ${error.message}`);
    for (const line of pageErrors) console.log(`        page: ${line}`);
    for (const line of stderr.trim().split("\n").slice(-30)) console.log(`        ${line}`);
    return false;
  } finally {
    clearTimeout(timer);
    echo.kill();
    await context.close();
  }
}

const args = (process.env.CHROMIUM_ARGS ?? "").split(" ").filter(Boolean);
const browser = await chromium.launch(args.length > 0 ? { args } : {});
console.log(`Chromium ${browser.version()}${args.length > 0 ? ` with ${args.join(" ")}` : ""}`);
let passed = 0;
let total = 0;
try {
  const cases = [];
  for (const pageOffers of [true, false]) {
    for (const trickle of [true, false]) cases.push({ pageOffers, trickle, closer: "page" });
  }
  cases.push({ pageOffers: true, trickle: true, closer: "page, the pose channel" });
  cases.push({ pageOffers: false, trickle: true, closer: "page, the blob channel" });
  cases.push({ pageOffers: false, trickle: true, closer: "echo" });
  for (const options of cases) {
    total += 1;
    if (await runCase(browser, options)) passed += 1;
  }
} finally {
  await browser.close();
}
console.log(`${passed} of ${total} cases passed`);
process.exit(passed === total ? 0 : 1);
