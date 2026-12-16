// One connection to a node: a WebSocket, as a browser has it and as Node has it too (see ./types for
// what a transport is and promises). A transport makes one for each node connection it holds. Who the
// node is, and whether and when to connect again after a close, is the transport's own business: this
// file only opens the one connection, moves whole binary messages over it and says how it ended.

/**
 * How long a node may take to open the connection, in milliseconds. Where nothing answers at all a browser
 * goes on trying for minutes. After this the connection is given up and reported as closed, so that the
 * person reads that they are offline and the node is tried again.
 */
const OPEN_WAIT_MS = 15_000;

/**
 * How long a connection that `close` closed may take to say that it has closed, in milliseconds. A
 * WebSocket waits for the other end to answer the close, and a browser waits over half a minute for a node
 * that answers nothing. After this the connection is reported as closed all the same, so that whoever
 * wants to connect again is not held up by a node that has gone silent.
 */
const CLOSE_WAIT_MS = 3_000;

/** What a node connection reports. Each report is made as the thing happens, and none after `drop`. */
export interface SocketEvents {
  /** The connection is open: what `send` is given goes out from now on. */
  opened(): void;

  /** One binary message from the node, whole. A message that is not binary is dropped and not reported. */
  frame(bytes: Uint8Array): void;

  /**
   * The connection has closed, or could not be opened: it comes with or without `opened` before it, and
   * also when `close` closed the connection. It comes once, and nothing follows it.
   */
  closed(): void;
}

/** One connection to a node. */
export interface NodeSocket {
  /** Sends one binary message. While the connection is not open the message is dropped. */
  send(bytes: Uint8Array): void;

  /**
   * Closes the connection. What it was given to send before goes out first, and `closed` follows: when the
   * node has answered the close, or after `CLOSE_WAIT_MS` if it does not, and nothing is reported after it.
   */
  close(): void;

  /** Closes the connection without a report: nothing is reported for it from now on. */
  drop(): void;

  /** How many bytes `send` was given that have not gone out yet. None while the connection is not open. */
  queued(): number;
}

/**
 * Connects to the node at the WebSocket address `url` and reports to `events`. Nothing is reported
 * before this has returned. An address that no WebSocket can be made for at all (one that is not a ws:
 * or wss: address) throws out of here, and then nothing is reported either.
 */
export function nodeSocket(url: string, events: SocketEvents): NodeSocket {
  const ws = new WebSocket(url);
  /** Reports the connection as closed if the node does not answer a close in time. */
  let waiting: ReturnType<typeof setTimeout> | undefined;
  /** Gives the connection up if it is not open in time: one that is not open yet closes at once. */
  const opening = setTimeout(() => ws.close(), OPEN_WAIT_MS);
  /** Takes the listeners off, so that nothing is reported from now on. */
  const silence = (): void => {
    clearTimeout(opening);
    clearTimeout(waiting);
    ws.onopen = ws.onmessage = ws.onclose = null;
  };
  const closed = (): void => {
    silence();
    events.closed();
  };
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    clearTimeout(opening);
    events.opened();
  };
  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) events.frame(new Uint8Array(event.data));
  };
  ws.onclose = closed;
  return {
    send(bytes) {
      if (ws.readyState === ws.OPEN) ws.send(bytes as Uint8Array<ArrayBuffer>);
    },

    close() {
      ws.close();
      // Once it has been reported as closed there is nobody to tell any more.
      if (ws.onclose) waiting ??= setTimeout(closed, CLOSE_WAIT_MS);
    },

    drop() {
      // Taken off first, so that the close this causes is not reported.
      silence();
      ws.close();
    },

    queued() {
      return ws.readyState === ws.OPEN ? ws.bufferedAmount : 0;
    },
  };
}
