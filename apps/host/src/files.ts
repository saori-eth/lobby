// The host's address over HTTPS: the block's files at `<address>/<name of the file>`, and visitors' links as WebSockets
// at `<address>/link` (./sockets.ts).
//
// A browser takes files over HTTPS many times as fast as over a WebRTC link when it is far away, and a link over HTTPS
// gets through networks and VPNs that let no UDP through. So a host serves both there whenever it can. A visitor
// who cannot reach it, or whom it fails, takes the link over WebRTC and the files over the link. Nothing depends on
// it, and nothing has to be asked for:
//
// * On a machine with a public address of its own, the host listens at TCP port 443 of it and gets itself a
//   certificate for the address (./acme.ts), which lasts under a week and is renewed when half of it is over. It is
//   kept in a folder that the hosts of one machine share. One of them has port 443 and renews; the others
//   serve at the port of their links under the same certificate. Whichever had the port last has it again after a
//   restart of the machine, since the ports that are open to the others may not be open to it.
// * With `--files <port>@<https url>` the owner's web server has the certificate and the port, and passes on what it
//   is asked for at that URL to this port on the loopback.
// * Anywhere else, as at home behind a router, there is WebRTC alone, and `mv-host status` says why.
//
// Several hosts of one process (./serve.ts) share one address: `shareFiles` has the certificate and the port once, and
// each host has its files and links under a name of its own, `<address>/<name>/`. What one visitor may take is counted
// for each host apart.
//
// A file is asked for by its digest, which only the manifest of the scene in force gives. They are the block's own
// files, which every visitor gets, so nobody is asked who they are; what one address may take is bounded.

import { X509Certificate, createPrivateKey } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createSecureServer } from 'node:http2';
import type { Http2ServerRequest, Http2ServerResponse } from 'node:http2';
import type { Server, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { createSecureContext } from 'node:tls';

import { AcmeError, LETS_ENCRYPT, PROOF_PROTOCOL, askCertificate, newAccount, proofName } from './acme.ts';
import type { Certificate, Proof } from './acme.ts';
import type { FilesCall } from './args.ts';
import { printable } from './check.ts';
import { Refusal, codeOf, messageOf } from './errors.ts';
import { isPublicAddress } from './fetcher.ts';
import { userFolder } from './home.ts';
import { cut } from './journal.ts';
import { linkSockets, noSocket } from './sockets.ts';
import type { Admits, Upgrades } from './sockets.ts';
import { bound } from './whose.ts';

/** The port a certificate is proven on, and browsers go to by themselves. */
const HTTPS_PORT = 443;
/** How often the host looks at its certificate, its port and what waits to be tried again, in milliseconds. */
const LOOK_EVERY_MS = 60_000;
/** How long after port 443 could not be had it is tried again, in milliseconds. */
const PORT_AGAIN_MS = 10 * 60_000;
/** How long the port is left to the host of this machine that had it last, in milliseconds, while that one is away or starts beside this one. */
const HOLDER_AWAY_MS = 3 * 60_000;
/** How long after a certificate was not given it is asked for again, in milliseconds: twice as long each time, up to the last. */
const ASK_AGAIN_MS = 15 * 60_000;
const ASK_AGAIN_MOST_MS = 6 * 60 * 60_000;
/** The least time between two askings, in milliseconds, also of a host that is started over and over. */
const ASK_APART_MS = 2 * 60_000;
/** What one address may take at once, and in a second in the long run, in bytes: the largest block four times over, and more than a link gives. */
const TAKES_AT_ONCE = 256 * 1024 * 1024;
const TAKES_A_SECOND = 1024 * 1024;
/** How many connections there may be, and how many of them from one address: a browser has one, and an office one address. */
const MAX_CONNECTIONS = 512;
/** How many there may be to an address that several hosts share. */
const MAX_SHARED_CONNECTIONS = 4096;
const MAX_FROM_ONE = 32;
/** How long a connection may stand still, in milliseconds. */
const STILL_MS = 30_000;
const HANDSHAKE_MS = 10_000;
/** How many files one connection may ask for at once. */
const MAX_STREAMS = 100;
/** How much of a file is handed to a connection in one go, in bytes: small enough that a piece of each of `MAX_STREAMS` fits what a session may hold. */
const PIECE = 64 * 1024;

/** How a host's address over HTTPS stands, for `mv-host status` and the journal. */
export interface FilesSaid {
  /** Where visitors are told to open their links and take the files from, or `null` while there is WebRTC alone. */
  address: string | null;
  /** When the certificate runs out, in Unix milliseconds, or `null` without one of the host's own. */
  until: number | null;
  /** Why there is no address, or why the files go over the links although there is one, or `null`. */
  reason: string | null;
}

/** What `mv-host run` decides about the files: how they are served, and where certificates are kept. */
export interface FilesOptions {
  how: FilesCall;
  /** The folder of the certificates, one folder in it for each address: `defaultCertificates`. */
  folder: string | undefined;
  /** For a test: the authority's directory, the port the proof is looked for on, and which addresses are public. */
  directory?: string;
  port?: number;
  isPublic?(address: string): boolean;
}

/** What the running host gives and hears. */
export interface FilesHost {
  /** Where the links are bound, the port they have if the owner chose it, and the address from outside if named. */
  rtc: { bind: string; port: number | undefined; announce?: string };
  /** Whether the owner limits what the host sends of its content. The files then go over the links, which keep to it. */
  limited: boolean;
  /** Whether nobody may have anything now, since the host has sent as much as it may today. */
  closed?(): boolean;
  /** The bytes of a file of the scene in force, by its name. */
  blob(name: string): Uint8Array | undefined;
  /** Who hears of the WebSocket of a visitor, by the secret it comes with. */
  admits: Admits;
  /** Hears each time how the files stand is another. */
  said(now: FilesSaid): void;
}

/** The files of a host, served or not. */
export interface HostFiles {
  status(): FilesSaid & { files: number; bytes: number };
  stop(): Promise<void>;
}

/**
 * Where certificates are kept: `metaverse/https` in `$XDG_DATA_HOME`, or in `~/.local/share` if that is not set or is not
 * an absolute path. `undefined` for a user without a home, which only a host that gets a certificate itself minds.
 */
export function defaultCertificates(env: Record<string, string | undefined>, home?: () => string | undefined): string | undefined {
  const base = userFolder(env, 'XDG_DATA_HOME', join('.local', 'share'), home);
  return base === undefined ? undefined : join(base, 'metaverse', 'https');
}

type Asks = IncomingMessage | Http2ServerRequest;
type Answers = ServerResponse | Http2ServerResponse;

/** What answers at an address: the files and links of one host, or of each host that shares it. */
interface Site {
  answer(request: Asks, response: Answers): void;
  links: Upgrades;
  /** Lets go of what is no longer needed. It is called now and then. */
  tidy(): void;
}

/** What is said with every answer about a file, whoever asks. */
const ALWAYS = { 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' };

/** Answers that there is no such file. */
function noFile(response: Answers): void {
  (response as ServerResponse).writeHead(404, { ...ALWAYS, 'cache-control': 'no-store' });
  response.end();
}

/** Answers requests for files, and counts them. `from` says whom a request is from, whom it holds to what one address may take, or `undefined` for nobody it can tell. While `closed` says so nobody gets any. */
function answers(blob: FilesHost['blob'], from: (request: Asks) => string | undefined, closed: () => boolean) {
  const count = { files: 0, bytes: 0 };
  /** The bytes of the files that are being sent, so that a file many take at once is held once. */
  const held = new Map<string, WeakRef<Uint8Array>>();
  /** How long the files are that were asked for of late, so that none is read for an address that may not take it. */
  const lengths = new Map<string, number>();
  /** What each address may still take, and as of when. */
  const left = new Map<string, { bytes: number; at: number }>();

  function bytesOf(name: string): Uint8Array | undefined {
    const known = held.get(name)?.deref();
    if (known !== undefined) return known;
    const bytes = blob(name);
    if (bytes !== undefined) held.set(name, new WeakRef(bytes));
    return bytes;
  }

  /** Whether `address` may take `bytes` more now, which it then has taken. */
  function takes(address: string, bytes: number): boolean {
    const now = Date.now();
    const has = left.get(address) ?? { bytes: TAKES_AT_ONCE, at: now };
    has.bytes = Math.min(TAKES_AT_ONCE, has.bytes + (Math.max(0, now - has.at) * TAKES_A_SECOND) / 1000);
    has.at = now;
    left.set(address, has);
    if (has.bytes < bytes) return false;
    has.bytes -= bytes;
    return true;
  }

  async function send(response: Answers, bytes: Uint8Array): Promise<void> {
    let gone = false;
    let go: () => void = () => {};
    response.on('close', () => {
      gone = true;
      go();
    });
    response.on('drain', () => go());
    for (let at = 0; at < bytes.length && !gone; at += PIECE) {
      if (closed()) return void response.destroy();
      const piece = bytes.subarray(at, at + PIECE);
      // The two kinds of response take a piece the same way, and their types say so differently.
      const more = (response as ServerResponse).write(piece);
      count.bytes += piece.length;
      if (!more && !gone) await new Promise<void>((settle) => void (go = settle));
    }
    if (!gone) response.end();
  }

  function answer(request: Asks, response: Answers): void {
    // A visitor who leaves in the middle of a file is no fault.
    request.on('error', () => {});
    response.on('error', () => {});
    const say = (status: number, headers: Record<string, string | number> = {}): void => {
      (response as ServerResponse).writeHead(status, { ...ALWAYS, ...headers });
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      say(405, { allow: 'GET, HEAD' });
      return void response.end();
    }
    if (closed()) {
      say(503, { 'cache-control': 'no-store', 'retry-after': 3600 });
      return void response.end();
    }
    // Whatever comes before the name is the owner's web server's.
    const name = /(?:^|\/)([0-9a-f]{64})$/.exec(request.url ?? '')?.[1];
    const length = name === undefined ? undefined : (lengths.get(name) ?? bytesOf(name)?.length);
    if (name === undefined || length === undefined) return noFile(response);
    lengths.set(name, length);
    const taker = from(request);
    if (taker !== undefined && !takes(taker, length)) {
      say(429, { 'cache-control': 'no-store', 'retry-after': 60 });
      return void response.end();
    }
    const bytes = bytesOf(name);
    if (bytes === undefined) return noFile(response);
    // A name is the digest of the bytes, so what it names is never another.
    say(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length, 'cache-control': 'public, max-age=31536000, immutable' });
    if (request.method === 'HEAD') return void response.end();
    count.files += 1;
    send(response, bytes).catch(() => response.destroy());
  }

  /** A request of a stranger that throws ends itself and not the host. */
  const guarded = (request: Asks, response: Answers): void => {
    try {
      answer(request, response);
    } catch {
      response.destroy();
    }
  };

  /** Forgets files nobody is being sent and addresses that may take all again. */
  function tidy(): void {
    lengths.clear();
    for (const [name, bytes] of held) if (bytes.deref() === undefined) held.delete(name);
    const full = Date.now() - (TAKES_AT_ONCE / TAKES_A_SECOND) * 1000;
    for (const [address, { at }] of left) if (at < full) left.delete(address);
  }

  return { count, answer: guarded, tidy };
}

/** A server that listens, and what ends it with every connection it has. */
interface Listening {
  server: Server;
  port: number;
  close(): Promise<void>;
}

/**
 * Has `server` listen at one address, and take at most `each` connections from one, of which those that `links` takes for a
 * visitor's link no longer count. It rejects with the system's error if it cannot.
 */
async function listen(server: Server, bind: string, port: number, each: number, most: number, links: Upgrades): Promise<Listening> {
  const sockets = new Set<Socket>();
  const from = new Map<string, number>();
  /** Takes a connection off the count of its address, by the port it comes from. */
  const counted = new Map<string, () => void>();
  const named = ({ remoteAddress, remotePort }: Socket): string => `${remoteAddress} ${remotePort}`;
  server.maxConnections = most;
  server.on('connection', (socket: Socket) => {
    // What breaks a connection is its visitor's to notice.
    socket.on('error', () => {});
    const address = socket.remoteAddress ?? '';
    const open = from.get(address) ?? 0;
    // Nobody alone keeps the others out, nor the authority that comes to look at the proof.
    if (open >= each) return void socket.destroy();
    from.set(address, open + 1);
    sockets.add(socket);
    const name = named(socket);
    const uncount = (): void => {
      if (counted.get(name) !== uncount) return;
      counted.delete(name);
      const left = from.get(address)! - 1;
      if (left > 0) from.set(address, left);
      else from.delete(address);
    };
    counted.set(name, uncount);
    socket.on('close', () => {
      sockets.delete(socket);
      uncount();
    });
  });
  server.on('upgrade', (request: IncomingMessage, socket: Socket, head: Buffer) => {
    const name = named(socket);
    if (links(request, socket, head)) counted.get(name)?.();
  });
  await new Promise<void>((settle, failed) => {
    server.once('error', failed);
    server.listen({ host: bind, port, exclusive: true }, () => {
      server.off('error', failed);
      settle();
    });
  });
  server.on('error', () => {});
  const at = server.address();
  return {
    server,
    port: typeof at === 'object' && at !== null ? at.port : port,
    close: () =>
      new Promise<void>((settle) => {
        server.close(() => settle());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

/** A certificate that is kept, and what it says of itself. */
interface Kept extends Certificate {
  from: number;
  until: number;
}

/** Reads a kept certificate: the key and the chain in one file, so that they are never of two kinds. `undefined` for one that is not for `address`. */
function readKept(pem: string, address: string): Kept | undefined {
  const at = pem.indexOf('-----BEGIN CERTIFICATE-----');
  if (at < 0) return undefined;
  try {
    const [key, chain] = [pem.slice(0, at), pem.slice(at)];
    const certificate = new X509Certificate(chain);
    if (certificate.checkIP(address) === undefined || !certificate.checkPrivateKey(createPrivateKey(key))) return undefined;
    return { key, chain, from: Date.parse(certificate.validFrom), until: Date.parse(certificate.validTo) };
  } catch {
    return undefined;
  }
}

/** Writes a file whole or not at all, for its owner alone. */
async function keep(path: string, text: string): Promise<void> {
  const beside = `${path}.${process.pid}.new`;
  await writeFile(beside, text, { mode: 0o600 });
  await rename(beside, path);
}

/** A server for a site, or none, for as long as the host runs. */
interface Served {
  /** How it stands: `reason` is why there is no address, and `null` where there is one. */
  status(): FilesSaid;
  stop(): Promise<void>;
}

/** Whom a request is from: for a server of the host's own whoever is at the other end, and behind a web server whoever that one says. */
function fromWhom(how: FilesCall): (request: Asks) => string | undefined {
  if (how === 'auto' || how === 'off') return (request) => request.socket.remoteAddress ?? '';
  return (request) => {
    // The web server's own word is the last one: what comes before it is whatever the visitor wrote there.
    const told = [request.headers['x-forwarded-for'] ?? []].flat().at(-1)?.split(',').at(-1)?.trim();
    return told === undefined || isIP(told) === 0 ? undefined : told;
  };
}

/** What answers for one host, and what it has sent. */
async function siteOf(host: FilesHost, how: FilesCall): Promise<Site & { count: { files: number; bytes: number } }> {
  const { count, answer, tidy } = answers(host.limited ? () => undefined : host.blob, fromWhom(how), () => host.closed?.() ?? false);
  return { count, answer, tidy, links: await linkSockets(host.admits) };
}

/** What a host is told of how its server stands. What the owner limits is the links' alone, so its files go over them although there is an address. */
const toldTo = (host: FilesHost, now: FilesSaid): FilesSaid =>
  now.address !== null && host.limited ? { ...now, reason: 'files go over the links, which keep to --upload' } : now;

/**
 * Serves the files of a host as `options` say, for as long as the host runs. It resolves at once, before a certificate was
 * asked for, and throws a `Refusal` only for a port the owner named that cannot be had.
 */
export async function serveFiles(options: FilesOptions, host: FilesHost): Promise<HostFiles> {
  const site = await siteOf(host, options.how);
  const served = await serveSite(options, host.rtc, site, MAX_CONNECTIONS, (now) => host.said(toldTo(host, now)));
  return {
    status: () => ({ ...toldTo(host, served.status()), ...site.count }),
    stop: served.stop,
  };
}

/** An address that several hosts of this process share. */
export interface SharedFiles {
  /** How the address stands that all of them are under. */
  status(): FilesSaid;
  /** What serves the files and links of one host at `<address>/<name>`. */
  serves(name: string): (host: FilesHost) => Promise<HostFiles>;
  stop(): Promise<void>;
}

/** One of the hosts that share an address. */
interface Sharing {
  site: Site;
  /** Hears how the address stands. */
  hears(now: FilesSaid): void;
}

/** Serves the files of several hosts at one address, as `serveFiles` does for one. `rtc` is where a server of its own is bound. */
export async function shareFiles(options: FilesOptions, rtc: FilesHost['rtc']): Promise<SharedFiles> {
  const sharing = new Map<string, Sharing>();
  /** The site of whoever a request is for: the last part but one of its path. Whatever comes before is the owner's web server's. */
  const asked = (request: Asks): Site | undefined => sharing.get(/([^/]+)\/[^/]*$/.exec(request.url ?? '')?.[1] ?? '')?.site;
  const all: Site = {
    answer(request, response) {
      const site = asked(request);
      if (site !== undefined) return site.answer(request, response);
      request.on('error', () => {});
      response.on('error', () => {});
      noFile(response);
    },
    links: (request, socket, head) => asked(request)?.links(request, socket, head) ?? noSocket(socket),
    tidy() {
      for (const { site } of sharing.values()) site.tidy();
    },
  };
  const served = await serveSite(options, rtc, all, MAX_SHARED_CONNECTIONS, (now) => {
    for (const { hears } of [...sharing.values()]) hears(now);
  });
  return {
    status: served.status,
    serves: (name) => async (host) => {
      const under = (now: FilesSaid): FilesSaid => toldTo(host, now.address === null ? now : { ...now, address: `${now.address}/${name}` });
      const site = await siteOf(host, options.how);
      /** The WebSockets of its visitors, which end with it. */
      const open = new Set<Duplex>();
      const links: Upgrades = (request, socket, head) => {
        if (!site.links(request, socket, head)) return false;
        open.add(socket);
        socket.on('close', () => open.delete(socket));
        return true;
      };
      const here: Sharing = { site: { ...site, links }, hears: bound((now: FilesSaid) => host.said(under(now))) };
      sharing.set(name, here);
      host.said(under(served.status()));
      return {
        status: () => ({ ...under(served.status()), ...site.count }),
        async stop() {
          if (sharing.get(name) === here) sharing.delete(name);
          for (const socket of open) socket.destroy();
        },
      };
    },
    stop: served.stop,
  };
}

/** Serves a site where `options` say, and has `said` hear each time it stands otherwise than before. `most` is how many connections there may be. */
async function serveSite(options: FilesOptions, rtc: FilesHost['rtc'], site: Site, most: number, said: (now: FilesSaid) => void): Promise<Served> {
  const { how } = options;
  const none = (reason: string): Served => {
    const now: FilesSaid = { address: null, until: null, reason };
    said(now);
    return { status: () => now, stop: async () => {} };
  };
  if (how === 'off') return none('--files off');
  if (how !== 'auto') return behind(how, site, most, said);
  const address = rtc.announce ?? rtc.bind;
  if (isIP(address) !== 4 || !(options.isPublic ?? isPublicAddress)(address)) {
    return none(`this machine's address, ${address}, is not a public one of IPv4, as at home behind a router. On a rented server whose provider leads a public address to it, name that one with --rtc-public`);
  }
  if (options.folder === undefined) return none('this user has no home folder to keep a certificate in. Set XDG_DATA_HOME to a folder the host may write in, and start it again');
  return bySelf({ ...options, folder: options.folder }, rtc, site, most, said, address);
}

/** A site for a web server of the owner's on this machine, which passes requests for `how.url` on to `how.port`. */
async function behind(how: { port: number; url: string }, site: Site, most: number, said: (now: FilesSaid) => void): Promise<Served> {
  let listening: Listening;
  try {
    listening = await listen(createServer({ keepAliveTimeout: STILL_MS }, site.answer), '127.0.0.1', how.port, most, most, site.links);
  } catch (error) {
    throw new Refusal(`--files: port ${how.port} of 127.0.0.1 cannot be had (${codeOf(error)})`);
  }
  const now: FilesSaid = { address: how.url, until: null, reason: null };
  said(now);
  const tidying = setInterval(site.tidy, LOOK_EVERY_MS);
  tidying.unref();
  return {
    status: () => now,
    stop: () => {
      clearInterval(tidying);
      return listening.close();
    },
  };
}

/** A site at this machine's own public `address`, with a certificate the host gets itself. */
function bySelf(options: FilesOptions & { folder: string }, rtc: FilesHost['rtc'], site: Site, most: number, said: (now: FilesSaid) => void, address: string): Served {
  const mainPort = options.port ?? HTTPS_PORT;
  const directory = options.directory ?? LETS_ENCRYPT;
  const authority = directory === LETS_ENCRYPT ? "Let's Encrypt" : new URL(directory).host;
  const folder = join(options.folder, address);
  const file = join(folder, 'certificate.pem');
  /** Which host of this machine has the main port, by the port of its links, written anew while it has it. */
  const holder = join(folder, 'holder');
  const me = String(rtc.port ?? '');
  const began = Date.now();
  const ending = new AbortController();

  let now: FilesSaid = { address: null, until: null, reason: `a certificate for ${address} is being asked for` };
  let proof: Proof | undefined;
  let kept: Kept | undefined;
  /** When the file was written that `kept` was read from. */
  let keptAt: number | undefined;
  /** The server on the main port, and the one on the links' port of a host that found the main one taken. */
  let main: Listening | undefined;
  let beside: Listening | undefined;
  /** Why the main port could not be had, when it is tried again, and the same of the certificate. */
  let noPort: string | undefined;
  let portAt = 0;
  let noCertificate: string | undefined;
  let askAt = 0;
  let failures = 0;

  function make(): Server {
    const server = createSecureServer(
      {
        allowHTTP1: true,
        handshakeTimeout: HANDSHAKE_MS,
        settings: { maxConcurrentStreams: MAX_STREAMS },
        ...(kept === undefined ? {} : { key: kept.key, cert: kept.chain }),
        ALPNCallback: ({ protocols }) => {
          if (proof !== undefined && protocols.includes(PROOF_PROTOCOL)) return PROOF_PROTOCOL;
          return ['h2', 'http/1.1'].find((one) => protocols.includes(one));
        },
        // A browser that goes to an address names none. The authority names the address backwards.
        SNICallback: (name, done) =>
          done(null, proof !== undefined && name === proofName(address) ? createSecureContext(proof) : undefined),
      },
      site.answer,
    );
    server.setTimeout(STILL_MS);
    // The authority has seen what it came for once the handshake is over.
    server.on('unknownProtocol', (socket: Socket) => socket.destroy());
    for (const event of ['tlsClientError', 'sessionError', 'clientError']) server.on(event, (_, socket?: Socket) => void socket?.destroy?.());
    return server as unknown as Server;
  }

  /** Reads the certificate that is kept, if it is another than the last time: this host's, or one another host of this machine got. */
  async function read(): Promise<void> {
    try {
      const { mtimeMs } = await stat(file);
      if (mtimeMs === keptAt) return;
      const found = readKept(await readFile(file, 'utf8'), address);
      keptAt = mtimeMs;
      if (found === undefined || found.until <= (kept?.until ?? 0)) return;
      kept = found;
      for (const each of [main, beside]) (each?.server as unknown as { setSecureContext(context: object): void } | undefined)?.setSecureContext({ key: found.key, cert: found.chain });
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') noCertificate = `the certificate in ${folder} cannot be read (${codeOf(error)})`;
    }
  }

  /** Whether the main port is for another host of this machine, which had it last and is there or may come back. */
  async function another(): Promise<boolean> {
    try {
      const { mtimeMs } = await stat(holder);
      return Date.now() - Math.max(mtimeMs, began) < HOLDER_AWAY_MS && (await readFile(holder, 'utf8')) !== me;
    } catch {
      return false;
    }
  }

  /** Listens on the main port, or says why not. */
  async function takePort(): Promise<void> {
    if (await another()) {
      noPort = `port ${mainPort} is for another mv-host of this machine. Give this one a port of its own: --rtc-bind <address>:<port>`;
      return;
    }
    portAt = Date.now() + PORT_AGAIN_MS;
    try {
      main = await listen(make(), rtc.bind, mainPort, MAX_FROM_ONE, most, site.links);
      noPort = undefined;
    } catch (error) {
      const code = codeOf(error);
      noPort =
        code === 'EACCES'
          ? `this user may not open port ${mainPort}. Once, as root: sysctl -w net.ipv4.ip_unprivileged_port_start=${mainPort} (docs/build.md, On a rented server)`
          : code === 'EADDRINUSE'
            ? `port ${mainPort} is another program's. If it is a web server, have it pass the files on: --files <port>@<https url>. If it is another mv-host, give this one a port of its own: --rtc-bind <address>:<port>`
            : `port ${mainPort} of ${rtc.bind} cannot be opened (${code})`;
    }
  }

  /** Asks for a certificate and keeps it. Only the host that has the main port does. */
  async function ask(): Promise<void> {
    const asked = join(folder, 'asked');
    const last = await stat(asked).then(({ mtimeMs }) => mtimeMs, () => 0);
    if (Date.now() - last < ASK_APART_MS && failures === 0) {
      askAt = last + ASK_APART_MS;
      noCertificate = `${authority} was asked for a certificate a moment ago, and is asked again in two minutes`;
      return;
    }
    await keep(asked, '');
    const accountFile = join(folder, 'account.pem');
    let account = await readFile(accountFile, 'utf8').catch(() => undefined);
    if (account === undefined) await keep(accountFile, (account = newAccount()));
    const show = (shown: Proof | undefined): void => void (proof = shown);
    const { key, chain } = await askCertificate({ directory, account, address, show, signal: ending.signal });
    if (readKept(key + chain, address) === undefined) throw new AcmeError('the certificate that came is not the one that was asked for');
    await keep(file, key + chain);
  }

  function failed(error: unknown): void {
    const { kind, retryMs } = error instanceof AcmeError ? error : { kind: '', retryMs: 0 };
    const wait = Math.max(retryMs ?? 0, Math.min(ASK_AGAIN_MOST_MS, ASK_AGAIN_MS * 2 ** failures));
    failures += 1;
    askAt = Date.now() + wait;
    // What the authority says may quote what it found at the address.
    const why = cut(printable(messageOf(error)));
    noCertificate =
      kind === 'connection' || kind === 'tls' || kind === 'unauthorized'
        ? `${authority} does not reach this host at TCP port ${mainPort} of ${address}: open that port in the server's firewall and its provider's, and start the host again (${why})`
        : `${authority} gave no certificate for ${address}: ${why}`;
  }

  /** Says how the files stand, if it is another than was said before. */
  function say(): void {
    const at = kept !== undefined && kept.until > Date.now() ? (main ?? beside) : undefined;
    const next: FilesSaid =
      at === undefined
        ? { address: null, until: null, reason: (main === undefined ? noPort : undefined) ?? noCertificate ?? now.reason }
        : { address: `https://${address}${at.port === HTTPS_PORT ? '' : `:${at.port}`}`, until: kept!.until, reason: null };
    if (next.address === now.address && next.until === now.until && next.reason === now.reason) return;
    now = next;
    said(now);
  }

  async function look(): Promise<void> {
    site.tidy();
    await read();
    if (main === undefined && Date.now() >= portAt) await takePort();
    if (main !== undefined) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await keep(holder, me);
    }
    // The certificate of another host of this machine is good for this one too, at any port.
    if (main === undefined && beside === undefined && kept !== undefined && rtc.port !== undefined) {
      beside = await listen(make(), rtc.bind, rtc.port, MAX_FROM_ONE, most, site.links).catch(() => undefined);
    }
    // What is there already is served while more is asked for.
    if (kept !== undefined) say();
    const half = kept === undefined ? 0 : (kept.from + kept.until) / 2;
    if (main !== undefined && Date.now() >= Math.max(half, askAt)) {
      try {
        await ask();
        await read();
        if (kept !== undefined && kept.until > Date.now()) [failures, noCertificate] = [0, undefined];
      } catch (error) {
        if (ending.signal.aborted) return;
        failed(error);
      }
    }
    say();
  }

  let looking: Promise<void> | undefined;
  const again = (): void => {
    if (ending.signal.aborted) return;
    looking ??= look()
      // What the disk refuses is tried again like anything else.
      .catch((error: unknown) => {
        failed(error);
        say();
      })
      .finally(() => void (looking = undefined));
  };
  const timer = setInterval(again, LOOK_EVERY_MS);
  // The look alone is no reason for the process to go on.
  timer.unref();
  again();

  return {
    status: () => now,
    async stop() {
      clearInterval(timer);
      ending.abort();
      await looking;
      await Promise.all([main?.close(), beside?.close()]);
    },
  };
}
