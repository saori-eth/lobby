// Files from the cache in front of a node, avatars first of all, for a page: what `Transport.fetchCached` is there. A node names the
// address of its cache, and the page may connect to nothing but the world's own servers, so the fetching is done in the
// frame that may connect to any host over HTTPS (./FilesFrame). Whether what comes is the file is for the state machine to
// say, which asks the node itself next if it is not. A cache has the exteriors of blocks and the lists of them too, which
// come the same way.

import { hostAddress } from './FilesFrame';
import type { FilesFrame } from './FilesFrame';
import type { AvatarAnswer, AvatarRequest } from './TransportAvatars';

/** Fetches an avatar file from the cache at an address, as `fetchAvatar` does from a node (./TransportAvatars). */
export type FetchCached = (address: string, request: AvatarRequest) => Promise<AvatarAnswer>;

/** Fetches from caches in this frame. It fails for an address no page connects to, and where the frame does not work. */
export const avatarCache = (frame: FilesFrame): FetchCached => (text, { path, length, most, signal, came }) =>
  new Promise((resolve, reject) => {
    const address = hostAddress(text);
    if (!address || frame.broken || signal.aborted) return reject(new Error('the cache cannot be asked'));
    /** What the answer began with, once it has. */
    let status = 0;
    const over = (): void => {
      frame.forget(id);
      signal.removeEventListener('abort', leave);
    };
    const leave = (): void => {
      over();
      frame.post({ t: 'leave', id });
      reject(new Error('the cache took too long'));
    };
    const id = frame.hear((said) => {
      if (said?.t === 'status' && typeof said.status === 'number') {
        status = said.status;
        came();
      } else if (said?.t === 'some') {
        came();
      } else if (said?.t === 'whole' && said.buffer instanceof ArrayBuffer) {
        over();
        resolve({ status: 200, body: new Uint8Array(said.buffer) });
      } else if (!said || said.t === 'none') {
        over();
        // One that began well is of another length than was said, or broke off: that is an answer, with nothing in it.
        if (status === 0) reject(new Error('the cache gave no file'));
        else resolve({ status, body: new Uint8Array() });
      }
    });
    signal.addEventListener('abort', leave);
    // A frame that knows nothing of `upTo` yet gives nothing of another length, and the node itself is asked.
    frame.post({ t: 'get', id, url: address + path, ...(length === undefined ? { length: most, upTo: true } : { length }) });
  });
