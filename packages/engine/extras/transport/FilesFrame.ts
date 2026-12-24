// The page's way to the addresses of blocks' hosts: a hidden frame with no origin, which may connect to any of them over
// HTTPS where the page may not (./filesFrame.js says why, and what goes between the two). It is made when it is first
// needed and kept. Blocks' files go through it (./FileDownloads), a visitor's link to a host (./TransportSockets), and
// avatar files and exteriors that a cache in front of a node has (./AvatarCache): that address the node names, to
// everybody signed in.
//
// Only the host of a block the person stands at names an address, and only to whoever visits it, so an address learns
// nothing of the person that its host does not know.

import { LINK_PATH, LINK_PROTOCOL } from './TransportSockets';
import type { ReachHost } from './TransportSockets';

/** Where the frame's document is: a file beside the page, made of ./filesFrame.js by the page's build and its dev server. */
export const FILES_FRAME_PATH = '/files.html';
/** How long the frame has to load, in milliseconds. It is less than the state machine waits for the first byte of a file. */
const FRAME_MS = 3_000;

/** What the frame says of one thing it does: what it is, and what comes with it. */
export type FrameSaid = { t: string; bytes?: unknown; buffer?: unknown; status?: unknown };

export interface FilesFrame {
  /** The frame could not be loaded, and nothing is done in it for as long as the page is open. */
  readonly broken: boolean;
  /**
   * Has `hears` told what the frame says under the number this returns, until `forget`. It is told `undefined` once if the frame
   * could not be loaded, and never before this has returned.
   */
  hear(hears: (said: FrameSaid | undefined) => void): number;
  forget(id: number): void;
  /** Tells the frame something, once it has loaded. */
  post(message: object, moved?: Transferable[]): void;
}

/** Whether a host of a URL is this computer or one of its own network, as far as its number or its name says. */
function isNear(host: string): boolean {
  // A URL has every address of IPv4 as four plain numbers, however it was written.
  const [, a, b] = (/^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host) ?? []).map(Number);
  if (a !== undefined) {
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
  }
  if (host.startsWith('[')) return !/^\[[23][0-9a-f]{3}:/.test(host);
  const name = host.replace(/\.$/, '');
  return !name.includes('.') || /\.(localhost|local|lan|internal|home\.arpa)$/.test(name);
}

/**
 * A host's address as it is connected to, or `undefined` for one that is none. A block's host is a stranger, and may not
 * have the page of a visitor knock at that visitor's own network, unless `near`: the page itself is served from there.
 */
export function hostAddress(text: string, near = isNear(location.hostname)): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const { protocol, username, password, search, hash, origin, hostname, pathname } = new URL(text);
  if (protocol !== 'https:' || username || password || search || hash || (!near && isNear(hostname))) return undefined;
  return origin + pathname.replace(/\/+$/, '');
}

export function createFilesFrame(): FilesFrame {
  const heard = new Map<number, (said: FrameSaid | undefined) => void>();
  let lastId = 0;
  let frame: HTMLIFrameElement | undefined;
  let state: 'none' | 'loading' | 'ready' | 'broken' = 'none';
  /** What is to be said to the frame once it is there. */
  let waiting: [message: object, moved?: Transferable[]][] = [];

  function hear({ source, data }: MessageEvent): void {
    if (!frame || source !== frame.contentWindow) return;
    if (data !== 'ready') return heard.get(data?.id)?.(data);
    state = 'ready';
    for (const [message, moved] of waiting.splice(0)) post(message, moved);
  }

  function start(): void {
    state = 'loading';
    addEventListener('message', hear);
    frame = document.createElement('iframe');
    // Never allow-same-origin: without it the frame has an origin of its own that nothing else has.
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.hidden = true;
    frame.src = FILES_FRAME_PATH;
    document.body.append(frame);
    setTimeout(() => {
      if (state !== 'loading') return;
      state = 'broken';
      frame?.remove();
      removeEventListener('message', hear);
      waiting = [];
      for (const [id, hears] of [...heard]) if (heard.delete(id)) hears(undefined);
    }, FRAME_MS);
  }

  function post(message: object, moved: Transferable[] = []): void {
    if (state === 'ready') frame?.contentWindow?.postMessage(message, '*', moved);
    else if (state === 'loading') waiting.push([message, moved]);
  }

  return {
    get broken() {
      return state === 'broken';
    },
    hear(hears) {
      const id = ++lastId;
      if (state === 'none') start();
      heard.set(id, hears);
      if (state === 'broken') queueMicrotask(() => heard.delete(id) && hears(undefined));
      return id;
    },
    forget: (id) => void heard.delete(id),
    post,
  };
}

/** Opens a page's WebSockets to blocks' hosts in the frame (`Transport.reachHost`). */
export const hostReach = (frame: FilesFrame): ReachHost => (text, secret, hears) => {
  const address = hostAddress(text);
  if (!address) {
    let left = false;
    queueMicrotask(() => left || hears.closed());
    return () => void (left = true);
  }
  const id = frame.hear((said) => {
    if (said?.t === 'open') hears.opened(socket);
    else if (said?.t === 'came' && said.buffer instanceof ArrayBuffer) hears.message(new Uint8Array(said.buffer));
    else if (!said || said.t === 'shut') {
      frame.forget(id);
      hears.closed();
    }
  });
  const close = (): void => {
    frame.forget(id);
    frame.post({ t: 'shut', id });
  };
  const socket = {
    // A visitor sends little, so what the browser holds of it is not counted.
    send: ({ buffer }: Uint8Array) => frame.post({ t: 'send', id, buffer }, [buffer as ArrayBuffer]),
    queued: () => 0,
    close,
  };
  frame.post({ t: 'link', id, url: `${address.replace(/^https/, 'wss')}/${LINK_PATH}`, protocols: [LINK_PROTOCOL, secret] });
  return close;
};
