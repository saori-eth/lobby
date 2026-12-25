// The WebSockets of visitors' links at a host's HTTPS address: `<address>/link`, on the server of `./files.ts`.
//
// A visitor comes with a secret whose proof it sent the host through a node, signed (*Links over a WebSocket* at `Signal` in
// shared/proto). `packages/engine/extras/transport/TransportSockets.ts` knows whom it waits for and does all the rest; here is
// only the WebSocket itself, by the `ws` package. Nobody else gets one.

import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

import { engineImports } from './engine.ts';
import type { LinkSocketHears } from '../../../packages/engine/extras/transport/TransportSockets.ts';
import { allBound, bound } from './whose.ts';

/** The longest message, in bytes: the longest that two peers send each other, and the byte before it that says what it is. */
const MAX_MESSAGE = 64 * 1024 + 1;
/** How long a WebSocket has to close after this side closed it, in milliseconds. */
const CLOSE_MS = 1000;

/** Who hears of the WebSocket of a visitor with this secret, or `undefined` for a stranger. */
export type Admits = (secret: string) => LinkSocketHears | undefined;

/** Hands one WebSocket that has opened to who hears of it. */
function carry(socket: WebSocket, hears: LinkSocketHears): void {
  socket.on('error', () => {});
  socket.on('message', (data: Buffer) => hears.message(data));
  socket.on('close', () => hears.closed());
  hears.opened({
    send(bytes, gone) {
      if (socket.readyState === socket.OPEN) socket.send(bytes, (error) => error || gone?.());
    },
    queued: () => socket.bufferedAmount,
    close() {
      socket.close();
      setTimeout(() => socket.terminate(), CLOSE_MS).unref();
    },
  });
}

/** What answers a request for a WebSocket. It returns whether the one who asked is a visitor who was waited for. */
export type Upgrades = (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean;

/** Refuses a request for a WebSocket. */
export function noSocket(socket: Duplex): false {
  socket.on('error', () => {});
  socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  return false;
}

/** What answers requests for the WebSockets of one block's visitors. What comes in on them is heard in that block's name (./whose.ts). */
export async function linkSockets(admits: Admits): Promise<Upgrades> {
  const hearing = bound((secret: string) => {
    const hears = admits(secret);
    return hears && allBound(hears);
  });
  engineImports();
  const { LINK_PATH, LINK_PROTOCOL } = await import('../../../packages/engine/extras/transport/TransportSockets.ts');
  const server = new WebSocketServer({ noServer: true, clientTracking: false, perMessageDeflate: false, maxPayload: MAX_MESSAGE, handleProtocols: () => LINK_PROTOCOL });
  return (request, socket, head) => {
    // Whatever comes before the last part is the owner's web server's.
    const asks = request.url?.split('/').at(-1) === LINK_PATH;
    const [protocol, secret] = (request.headers['sec-websocket-protocol'] ?? '').split(',').map((one) => one.trim());
    const hears = asks && protocol === LINK_PROTOCOL && secret ? hearing(secret) : undefined;
    if (hears === undefined) return noSocket(socket);
    server.handleUpgrade(request, socket, head, (open) => carry(open, hears));
    return true;
  };
}
