// The control socket: how `mv-host reload`, `mv-host logs` and `mv-host status` reach the host that
// runs for a folder.
//
// It is a Unix socket in the file system, not a network listener: only a process on this machine that
// may open the file can speak to it, and the file is the owner's alone.
//
//   * Its usual place is `$XDG_RUNTIME_DIR/mv-host/<name>.sock`, where `<name>` is the first 16 hex
//     digits of the SHA-256 of the folder's real path. So the folder names its host, and one folder has
//     at most one host. The real path is the one the folder has when the host starts and when a command
//     asks: a folder that is moved, or reached through a link that is pointed elsewhere, while its host
//     runs is not found under its new path, though the host serves on. The folder `mv-host` is made at
//     mode 0700 and held at it, and the socket is at mode 0600.
//   * Without `XDG_RUNTIME_DIR` there is no usual place, and nothing is put somewhere others could
//     reach instead: the caller is told to set it or to give `--control <path>`.
//   * A socket that is already there is tried. If something answers, a host already runs for the folder
//     and this one does not start. If nothing does, it was left by a host that died, and is replaced.
//     Two hosts that are started for one folder in the same instant, over such a socket, are not told
//     apart by this: both may start, and the one that stops first then removes the other's socket. The
//     other runs on, and is not found by `status`, `reload` and `logs` any more.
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
import { unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { chmod, lstat, mkdir, realpath, stat, unlink } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';

import { Refusal, codeOf, messageOf } from './errors.ts';
import type { HostStatus } from './host.ts';
import type { LogsAnswer, LogsQuery } from './journal.ts';
import type { Outcome } from './types.ts';

/** One request on the control socket. */
export type ControlRequest = { cmd: 'status' } | { cmd: 'reload' } | { cmd: 'logs'; after?: number; n?: number };

/** What a running host does for each request. */
export interface ControlHandlers {
  /** What the host is doing now. */
  status(): Promise<HostStatus>;
  /** Reads the folder now and says what came of it. */
  reload(): Promise<Outcome>;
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

/** The longest path a Unix socket can have on Linux, in bytes. */
const MAX_SOCKET_PATH_LEN = 107;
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

/**
 * The usual place of the control socket of the host that serves `folder`, as the head of this file
 * says. It throws a `Refusal` with status 2 if `folder` is no folder, or if `XDG_RUNTIME_DIR` is not
 * set to an absolute path.
 */
export async function controlPlace(folder: string, env: Record<string, string | undefined>): Promise<ControlPlace> {
  const real = await realFolder(folder);
  const runtime = env.XDG_RUNTIME_DIR;
  if (runtime === undefined || !isAbsolute(runtime)) {
    throw new Refusal(
      'XDG_RUNTIME_DIR is not set, and the control socket is not put where others could reach it: ' +
        'set it, or give --control <path>',
    );
  }
  const name = createHash('sha256').update(real).digest('hex').slice(0, 16);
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
  if ((found.mode & 0o777) !== 0o700) await chmod(folder, 0o700);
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

/** Refuses a path no socket can have, with status 2: it is longer than `MAX_SOCKET_PATH_LEN` bytes. */
function fitsSocket(path: string): void {
  if (Buffer.byteLength(path) <= MAX_SOCKET_PATH_LEN) return;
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
  await clear(path);

  const sockets = new Set<Socket>();
  const server: Server = createServer((socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    serve(socket, handlers);
  });
  await new Promise<void>((settle, refuse) => {
    server.once('error', (error: Error) => {
      const taken = codeOf(error) === 'EADDRINUSE';
      refuse(
        new Refusal(
          taken
            ? `a host already runs for this folder: its control socket ${path} is there`
            : `the control socket ${path} cannot be made (${codeOf(error)})`,
        ),
      );
    });
    // The socket is made by this call, before it returns, with the mode the umask leaves: its owner's alone.
    const umask = process.umask(0o177);
    try {
      server.listen(path, () => settle());
    } finally {
      process.umask(umask);
    }
  });
  await chmod(path, 0o600);
  // An error of the listening socket after this ends nothing: the host goes on without it.
  server.on('error', () => {});

  let closed = false;
  const closeNow = (): void => {
    if (closed) return;
    closed = true;
    for (const socket of sockets) socket.destroy();
    server.close();
    try {
      unlinkSync(path);
    } catch {
      // Closing the server removed it already.
    }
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
    const socket = createConnection({ path });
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
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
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
