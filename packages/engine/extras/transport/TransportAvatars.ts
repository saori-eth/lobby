// Avatar files over plain HTTP: how a transport does what the state machine asks with `fetch-avatar`, for a file that
// is to come from a node itself (`Transport.fetchAvatar`; ./AvatarCache is for the cache in front of one). The state
// machine decides which file to ask for where, and when, and whether what came is the file; this only makes the request
// with the global `fetch`, which the browser and Node both have. The endpoint is described in shared/proto
// (`blob.rs`). The exteriors of blocks come the same way (`fetch-exterior`), and the lists of blocks (`fetch-list`).

import type { NodeAddress } from './Transport';
import { bodyOf, nodeUrl } from './TransportSkyline';

/** What a node, or the cache in front of one, answered for an avatar file. */
export interface AvatarAnswer {
  /** The HTTP status: 200 with the file, anything else for none. */
  status: number;
  /** The body of a 200, and else empty. */
  body: Uint8Array;
}

/** What is asked for. */
export interface AvatarRequest {
  /** The file's path, on a node and below the address of a cache. */
  path: string;
  /** How many bytes the file has, as whoever named it says, if anybody did, and the most that any has. */
  length: number | undefined;
  most: number;
  /** Ends the fetch. */
  signal: AbortSignal;
  /** Called each time something has come: the head of the answer, and more of its body. */
  came(): void;
}

/**
 * Asks the node at `address` for an avatar file, at the HTTP address of its WebSocket address: `Transport.fetchAvatar` for
 * the browser and for Node. An answer with any status is an answer. It fails for a node whose address is neither `ws://`
 * nor `wss://`, and for a request that got no answer, was aborted, or whose body is longer than any file. One of another
 * length than was said is handed over as it is: the state machine tells who was wrong, the node or whoever said it.
 *
 * The page keeps files itself, and altered bytes must not stay in the browser's cache as the file: so that is not used.
 */
export async function fetchAvatar(address: NodeAddress, { path, most, signal, came }: AvatarRequest): Promise<AvatarAnswer> {
  const url = nodeUrl(address.url, path);
  if (!url) throw new Error(`no HTTP address for the node at '${address.url}'`);
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal });
  came();
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    return { status: response.status, body: new Uint8Array() };
  }
  return { status: 200, body: await bodyOf(response, most, came) };
}
