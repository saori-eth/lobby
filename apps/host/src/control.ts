// The control socket: how `mv-host reload`, `mv-host logs` and `mv-host status` reach the host that
// runs for a folder. A host of several blocks (./serve.ts) has one for each, and one more by the path of
// its list, with the same requests.
//
// Linux and macOS use a Unix socket. Windows uses a named pipe authenticated with an
// owner-only control file (./pipe.ts). No platform opens a TCP port.
//
//   * Its usual place is `$XDG_RUNTIME_DIR/mv-host/<name>.sock`, where `<name>` is the first 16 hex
//     digits of the SHA-256 of the folder's real path. So the folder names its host, and one folder has
//     at most one host. The real path is the one the folder has when the host starts and when a command
//     asks: a folder that is moved, or reached through a link that is pointed elsewhere, while its host
//     runs is not found under its new path, though the host serves on. The folder `mv-host` is made at
//     mode 0700 and held at it, and the socket is at mode 0600.
//   * On Linux without `XDG_RUNTIME_DIR` there is no usual place, and nothing is put somewhere others could
//     reach instead: the caller is told to set it or to give `--control <path>`.
//   * A socket that is already there is tried. If something answers, a host already runs for the folder
//     and this one does not start. If nothing does, it was left by a host that died, and is replaced.
//   * Looking at the socket that is there, removing it and making the new one is done by one host at a
//     time, so that of hosts started for one folder in the same instant exactly one runs: see `inTurn`.
//
// The protocol is one line of JSON in and one line of JSON out, as often as the caller likes on one
// connection:
//
//     {"cmd":"status"}                 the `HostStatus`, member for member
//     {"cmd":"reload"}                 the `Outcome` of reading the folder now, once it is known
//     {"cmd":"logs","after":7,"n":50}  {"events":[...],"next":N}; `after` and `n` may be left out
//
// A request that cannot be answered gets `{"error":"..."}`. No other answer has a member `error`.

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import { chmod, lstat, mkdir, open, realpath, stat, unlink } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { Refusal, codeOf, messageOf } from './errors.ts';
import type { LogsAnswer, LogsQuery } from './journal.ts';
import { pipeClient, pipeName, pipeServer } from './pipe.ts';

/** One request on the control socket. */
export type ControlRequest = { cmd: 'status' } | { cmd: 'reload' } | { cmd: 'logs'; after?: number; n?: number };

/** What a running host does for each request. What it gives is the answer. */
export interface ControlHandlers {
  /** What the host is doing now: a `HostStatus` (./host.ts), or for a list a `ListStatus` (./serve.ts). */
  status(): Promise<object>;
  /** Reads the folder or the list now and says what came of it: an `Outcome` of the engine, or a `ListReload`. */
  reload(): Promise<object>;
  /** The events a query asks for. */
  logs(query: LogsQuery): LogsAnswer;
}

/**
 * Where a control socket is. `folder` is the folder this program keeps for its sockets, which it makes
 * and holds at mode 0700, or `undefined` for a socket at a path the caller chose with `--control`,
 * whose folder is the caller's own business.
 */
export interface ControlPlace {
  path: string;
  folder: string | undefined;
}

/** A control socket that is being served. */
export interface ControlServer {
  /** The socket's path. */
  readonly path: string;
  /** Stops serving, ends every connection and removes the socket. */
  close(): Promise<void>;
  /** Removes the socket at once, for a process that is about to exit without waiting. */
  closeNow(): void;
}

/** The longest path a Unix socket can have, in bytes. */
const MAX_SOCKET_PATH_LEN = process.platform === 'darwin' ? 103 : 107;
const windows = process.platform === 'win32';
/**
 * How long a host waits for its turn at a control socket, and how often it asks for it, in milliseconds.
 * A turn is a few calls of the file system and takes no more than some milliseconds.
 */
const TURN_WAIT_MS = 5_000;
const TURN_ASK_MS = 10;
/** The longest request that is read, in bytes. */
const MAX_REQUEST_LEN = 64 * 1024;

/** The real path of the folder a host serves or a caller names. It throws a `Refusal` if it is no folder. */
export async function realFolder(folder: string): Promise<string> {
  try {
    const real = await realpath(folder);
    if ((await stat(real)).isDirectory()) return real;
  } catch {
    // It is said below.
  }
  throw new Refusal(`${folder} is not a folder`);
}

/** The real path of a list of blocks, which is a file. It throws a `Refusal` if there is none. */
async function realList(path: string): Promise<string> {
  if (await isList(path)) return realpath(path);
  throw new Refusal(`${path} is not a file`);
}

/** Whether what a command names is a list of blocks, and not a folder: whether it is a file. */
export async function isList(path: string): Promise<boolean> {
  return stat(path).then((found) => found.isFile(), () => false);
}

/**
 * The usual place of the control socket of the host that serves `folder`, or with `list` of the one that serves
 * the list of blocks at that path, as the head of this file says. It throws a `Refusal` with status 2 if `folder` is no folder, or on Linux if `XDG_RUNTIME_DIR` is not
 * set to an absolute path.
 */
export async function controlPlace(folder: string, env: Record<string, string | undefined>, list = false): Promise<ControlPlace> {
  const real = await (list ? realList : realFolder)(folder);
  const id = windows ? real.toLowerCase() : real;
  const name = createHash('sha256').update(id).digest('hex').slice(0, 16);
  if (windows) {
    const own = join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'mv-host');
    return { path: join(own, name + '.control'), folder: own };
  }
  const runtime = env.XDG_RUNTIME_DIR;
  if (process.platform === 'darwin' && !runtime) {
    // macOS's per-user temporary path can exceed the socket name limit.
    const own = join('/tmp', 'mv-host-' + process.getuid!());
    return { path: join(own, name + '.sock'), folder: own };
  }
  if (runtime === undefined || !isAbsolute(runtime)) {
    throw new Refusal(
      'XDG_RUNTIME_DIR is not set, and the control socket is not put where others could reach it: ' +
        'set it, or give --control <path>',
    );
  }
  const own = join(runtime, 'mv-host');
  return { path: join(own, `${name}.sock`), folder: own };
}

/** Makes the folder this program keeps its sockets in, and holds it to its owner alone. */
async function keepFolder(folder: string): Promise<void> {
  let found: Stats;
  try {
    await mkdir(folder, { mode: 0o700 }).catch((error: unknown) => {
      if (codeOf(error) !== 'EEXIST') throw error;
    });
    found = await lstat(folder);
  } catch (error) {
    throw new Refusal(`the folder ${folder} for the control socket cannot be made (${codeOf(error)})`);
  }
  if (!found.isDirectory() || (process.getuid !== undefined && found.uid !== process.getuid())) {
    throw new Refusal(`${folder} is not a folder of this user's, so the control socket is not put there`);
  }
  if (!windows && (found.mode & 0o777) !== 0o700) await chmod(folder, 0o700);
}

/** Whether something accepts connections on the socket at `path`. */
function answers(path: string): Promise<boolean> {
  return new Promise<boolean>((settle, refuse) => {
    const socket = createConnection({ path });
    socket.on('connect', () => {
      socket.destroy();
      settle(true);
    });
    socket.on('error', (error: Error) => {
      if (codeOf(error) === 'ECONNREFUSED' || codeOf(error) === 'ENOENT') settle(false);
      else refuse(error);
    });
  });
}

/** Clears `path` for a new socket: a socket nobody answers on is removed, anything else is refused. */
async function clear(path: string): Promise<void> {
  let found: Stats;
  try {
    found = await lstat(path);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return;
    throw new Refusal(`the control socket ${path} cannot be looked at (${codeOf(error)})`);
  }
  if (!found.isSocket()) throw new Refusal(`${path} is in the way of the control socket and is not a socket`);
  let live: boolean;
  try {
    live = await answers(path);
  } catch (error) {
    throw new Refusal(`the control socket ${path} cannot be tried (${codeOf(error)})`);
  }
  if (live) throw new Refusal(`a host already runs for this folder: its control socket ${path} answers`);
  await unlink(path).catch(() => {});
}

/**
 * Takes the turn at the control socket `path`, if nobody has it, and gives what ends it; or gives
 * `undefined` if another process has it.
 *
 * A turn is a Unix socket with a name in Linux's abstract namespace, which is no file: of any number of
 * processes the system gives a name to one, and it frees the name when that process closes the socket or
 * dies, however it dies, so a turn cannot be left behind. Nobody speaks on it.
 */
async function takeTurn(path: string): Promise<(() => Promise<void>) | undefined> {
  if (process.platform === 'darwin') {
    // Darwin's O_EXLOCK acquires a BSD lock as part of open. Keep the inode across
    // starts. Closing the handle (including on a crash) releases the lock.
    const flags = constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | 0x20;
    try {
      const file = await open(path + '.lock', flags, 0o600);
      return () => file.close();
    } catch (error) {
      if (codeOf(error) === 'EAGAIN') return undefined;
      throw error;
    }
  }
  const real = join(await realpath(dirname(path)).catch(() => dirname(path)), basename(path));
  const name = `\0mv-host-turn-${createHash('sha256').update(real).digest('hex')}`;
  const server = createServer((socket: Socket) => socket.destroy());
  const taken = await new Promise<boolean>((settle, refuse) => {
    server.once('error', (error: Error) => (codeOf(error) === 'EADDRINUSE' ? settle(false) : refuse(error)));
    server.listen(name, () => settle(true));
  });
  return taken ? () => new Promise<void>((settle) => void server.close(() => settle())) : undefined;
}

/**
 * Runs `work`, which looks at the control socket `path` and replaces it, while no other host does that
 * for the same path. Without turns, two hosts that both found the socket of a host that died could both
 * start: the slower one would remove the socket the faster one had just made.
 *
 * A name of the abstract namespace can be taken by any user of the machine. So a turn that does not come
 * within `TURN_WAIT_MS` is not waited for any longer, and `work` is run without it: a stranger can make a
 * host start late and cannot keep it from starting. The same goes for a system that has no such names.
 */
async function inTurn<T>(path: string, work: () => Promise<T>): Promise<T> {
  const until = Date.now() + TURN_WAIT_MS;
  let end: (() => Promise<void>) | undefined;
  try {
    while ((end = await takeTurn(path)) === undefined && Date.now() < until) {
      await new Promise<void>((settle) => void setTimeout(settle, TURN_ASK_MS));
    }
  } catch (error) {
    if (process.platform === 'darwin') throw new Refusal(`cannot lock ${path} (${codeOf(error)})`);
  }
  if (process.platform === 'darwin' && !end) throw new Refusal(`another host is starting at ${path}`);
  try {
    return await work();
  } finally {
    await end?.();
  }
}

/** Refuses a path no socket can have, with status 2: it is longer than `MAX_SOCKET_PATH_LEN` bytes. */
function fitsSocket(path: string): void {
  if (windows || Buffer.byteLength(path) <= MAX_SOCKET_PATH_LEN) return;
  throw new Refusal(
    `the control socket's path ${path} is longer than the ${MAX_SOCKET_PATH_LEN} bytes a socket's path may have: ` +
      'give a shorter one with --control <path>',
  );
}

/** A whole number that is 0 or more, or `undefined` if the member was left out. Anything else throws. */
function count(request: Record<string, unknown>, member: string): number | undefined {
  const given = request[member];
  if (given === undefined) return undefined;
  if (typeof given !== 'number' || !Number.isSafeInteger(given) || given < 0) {
    throw new Error(`"${member}" must be a whole number, 0 or more`);
  }
  return given;
}

/** The answer to one line of a request. It never throws: what goes wrong is the answer. */
async function answer(line: string, handlers: ControlHandlers): Promise<unknown> {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    request = undefined;
  }
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    return { error: 'a request is one JSON object on one line' };
  }
  const members: Record<string, unknown> = { ...request };
  try {
    switch (members.cmd) {
      case 'status':
        return await handlers.status();
      case 'reload':
        return await handlers.reload();
      case 'logs':
        return handlers.logs({ after: count(members, 'after'), n: count(members, 'n') });
      default:
        return { error: 'unknown command: "cmd" is "status", "reload" or "logs"' };
    }
  } catch (error) {
    return { error: messageOf(error) };
  }
}

/**
 * Serves one connection: a line in, a line out, in the order the lines came. A line longer than
 * `MAX_REQUEST_LEN` is answered with an error, and a caller that sends that much without ending the
 * line is answered so and hung up on.
 */
function serve(socket: Socket, handlers: ControlHandlers): void {
  const tooLong = { error: 'a request is at most 64 KiB long' };
  let unread = '';
  let turn: Promise<void> = Promise.resolve();
  const say = (answered: Promise<unknown>): void => {
    turn = turn.then(async () => {
      const said = JSON.stringify(await answered);
      if (!socket.destroyed) socket.write(`${said}\n`);
    });
  };
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  socket.on('data', (chunk: string) => {
    unread += chunk;
    for (let end = unread.indexOf('\n'); end >= 0; end = unread.indexOf('\n')) {
      const line = unread.slice(0, end);
      unread = unread.slice(end + 1);
      say(line.length > MAX_REQUEST_LEN ? Promise.resolve(tooLong) : answer(line, handlers));
    }
    if (unread.length > MAX_REQUEST_LEN) {
      unread = '';
      say(Promise.resolve(tooLong));
      turn = turn.then(() => void socket.end());
    }
  });
}

/**
 * Makes the control socket at `place` and serves `handlers` on it.
 *
 * It throws a `Refusal` with status 2 if a host already answers there, if something that is not a
 * socket is in the way, if the path is longer than a socket's path may be, or if the socket cannot be
 * made. A socket that nothing answers on is replaced.
 */
export async function serveControl(place: ControlPlace, handlers: ControlHandlers): Promise<ControlServer> {
  const { path } = place;
  fitsSocket(path);
  if (place.folder !== undefined) await keepFolder(place.folder);

  const sockets = new Set<Socket>();
  const handle = (socket: Socket) => serve(socket, handlers);
  const server: Server = windows ? pipeServer(path, handle) : createServer(handle);
  // Include connections still waiting for a TLS handshake in shutdown.
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const listen = (): Promise<void> => new Promise<void>((settle, refuse) => {
    server.once('error', (error: Error) => {
      const taken = codeOf(error) === 'EADDRINUSE' || (windows && codeOf(error) === 'EACCES');
      refuse(
        new Refusal(
          taken
            ? `a host already runs for this folder: its control socket ${path} is there`
            : `the control socket ${path} cannot be made (${codeOf(error)})`,
        ),
      );
    });
    if (windows) {
      server.listen(pipeName(path), () => settle());
      return;
    }
    // The socket is made by this call, before it returns, with the mode the umask leaves: its owner's alone.
    const umask = process.umask(0o177);
    try {
      server.listen(path, () => settle());
    } finally {
      process.umask(umask);
    }
  });
  // Windows binds the first pipe instance exclusively and removes it on exit.
  if (windows) await listen();
  else await inTurn(path, async () => {
    await clear(path);
    await listen();
    await chmod(path, 0o600);
  });
  // An error of the listening socket after this ends nothing: the host goes on without it.
  server.on('error', () => {});

  let closed = false;
  const closeNow = (): void => {
    if (closed) return;
    closed = true;
    for (const socket of sockets) socket.destroy();
    // This removes the socket before it returns, and before anybody could find it dead. It is not removed
    // a second time here, since what is at the path from now on may be the next host's.
    server.close();
  };
  return {
    path,
    closeNow,
    async close(): Promise<void> {
      if (closed) return;
      const ended = new Promise<void>((settle) => server.once('close', () => settle()));
      closeNow();
      await ended;
    },
  };
}

/**
 * Sends one request to the host whose control socket is at `path` and gives its answer: the JSON value
 * of the one line it sent back. It waits `timeoutMs` for the answer, 10 seconds unless told otherwise.
 *
 * It throws a `Refusal` with status 3 if no host answers there, or if the host goes away before it has
 * answered, a `Refusal` with status 2 if the path is longer than a socket's path may be, and an `Error`
 * if the answer does not come in time or is not JSON.
 */
export function ask(path: string, request: ControlRequest, timeoutMs: number = 10_000): Promise<unknown> {
  return new Promise<unknown>((settle, refuse) => {
    fitsSocket(path);
    const socket = windows ? pipeClient(path) : createConnection({ path });
    let unread = '';
    let done = false;
    const finish = (then: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      then();
    };
    const timer = setTimeout(() => {
      finish(() => refuse(new Error(`the host did not answer within ${timeoutMs / 1000} s`)));
    }, timeoutMs);
    socket.setEncoding('utf8');
    socket.on(windows ? 'secureConnect' : 'connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', (chunk: string) => {
      unread += chunk;
      const end = unread.indexOf('\n');
      if (end < 0) return;
      finish(() => {
        try {
          settle(JSON.parse(unread.slice(0, end)));
        } catch {
          refuse(new Error('the host answered with something that is not JSON'));
        }
      });
    });
    socket.on('error', (error: Error) => {
      const code = codeOf(error);
      finish(() => {
        if (code === 'ENOENT' || code === 'ECONNREFUSED') {
          refuse(new Refusal(`no host runs for this folder (nothing answers at ${path})`, 3));
        } else {
          refuse(new Error(`the control socket ${path} cannot be used (${code})`));
        }
      });
    });
    socket.on('close', () => finish(() => refuse(new Refusal('the host went away before it answered', 3))));
  });
}
