// The one script of the frame that connects to blocks' hosts over HTTPS for the page (./FilesFrame.ts): it fetches
// their files and holds the WebSockets of the links to them. It also fetches files from the caches in front of the
// world's nodes (./AvatarCache.ts).
//
// The page may connect to the world's own servers and to nothing else (deploy/page-policy.mjs), and a block's
// host or a cache is anywhere. So it is done here: in a file of its own, /files.html, which the page's
// build makes of this text and allows it by its hash (apps/web/vite.config.ts), with a policy that lets it connect
// over HTTPS and do nothing else. The frame has no origin, so no storage, no cookies and nothing of the page's.
// It is handed an address and gives back bytes. The page checks a file against its name, and who is at the other end
// of a link by the key it proves.
//
// A page that was loaded before a deploy loads the file that is served after it, so what goes between this script
// and ./FilesFrame.ts is never changed, only added to:
//
//   up    'ready', once
//   down  { t: 'get', id, url, length }   fetch this; a file longer than `length` is not the file
//   down  { t: 'get', id, url, length, upTo: true }   the same, where nobody knows how long it is, but for `length` at most
//   down  { t: 'leave', id }              nobody waits for it any more, and nothing more is said of it
//   up    { t: 'some', id, bytes }        so many bytes have come, now and then
//   up    { t: 'whole', id, buffer }      all `length` bytes, or as many as there are with `upTo`, moved and not copied
//   up    { t: 'none', id }               it could not be had
//   up    { t: 'status', id, status }     the answer has begun, and this is its status: whatever it is, one of the two follows
//
//   down  { t: 'link', id, url, protocols }   open a WebSocket there
//   up    { t: 'open', id }               it is open
//   down  { t: 'send', id, buffer }       send this on it, as one binary message
//   up    { t: 'came', id, buffer }       one binary message came on it
//   down  { t: 'shut', id }               close it, and say nothing more of it
//   up    { t: 'shut', id }               it closed, or could not be opened
(() => {
  'use strict';
  if (self.origin !== 'null' || parent === self) return;
  const page = parent;
  /** How often the page is told how much of a file has come, in milliseconds. */
  const EVERY_MS = 100;
  const open = new Map();

  async function get({ id, url, length, upTo }) {
    const controller = new AbortController();
    open.set(id, controller);
    try {
      const answer = await fetch(url, {
        // No Referer, no cookies, no other address than the one that was named, and no second copy: the page keeps files itself.
        mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal: controller.signal,
      });
      if (open.has(id)) page.postMessage({ t: 'status', id, status: answer.status }, '*');
      if (answer.status !== 200 || !answer.body) throw new Error();
      const bytes = new Uint8Array(length);
      let held = 0;
      let saidAt = -Infinity;
      const reader = answer.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // Throws for more than fits.
        bytes.set(value, held);
        held += value.length;
        const now = performance.now();
        if (now - saidAt >= EVERY_MS && held < length) {
          saidAt = now;
          page.postMessage({ t: 'some', id, bytes: held }, '*');
        }
      }
      if (held !== length && upTo !== true) throw new Error();
      const { buffer } = held === length ? bytes : bytes.slice(0, held);
      if (open.delete(id)) page.postMessage({ t: 'whole', id, buffer }, '*', [buffer]);
    } catch {
      controller.abort();
      if (open.delete(id)) page.postMessage({ t: 'none', id }, '*');
    }
  }

  const sockets = new Map();

  function link({ id, url, protocols }) {
    const shut = () => {
      if (sockets.delete(id)) page.postMessage({ t: 'shut', id }, '*');
    };
    sockets.set(id, undefined);
    try {
      const socket = new WebSocket(url, protocols);
      sockets.set(id, socket);
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => sockets.has(id) && page.postMessage({ t: 'open', id }, '*');
      socket.onmessage = ({ data }) => {
        if (sockets.has(id) && typeof data !== 'string') page.postMessage({ t: 'came', id, buffer: data }, '*', [data]);
      };
      socket.onclose = shut;
    } catch {
      shut();
    }
  }

  addEventListener('message', ({ source, data }) => {
    if (source !== page) return;
    if (data.t === 'get') void get(data);
    if (data.t === 'link') link(data);
    if (data.t === 'send' && sockets.get(data.id)?.readyState === 1) sockets.get(data.id).send(data.buffer);
    if (data.t === 'shut') {
      const socket = sockets.get(data.id);
      sockets.delete(data.id);
      socket?.close();
    }
    if (data.t === 'leave') {
      const controller = open.get(data.id);
      open.delete(data.id);
      controller?.abort();
    }
  });
  page.postMessage('ready', '*');
})();
