// The one script of the sandboxed frame a visitor builds a host's blueprints in (decision 42).
//
// The page (../sandbox.ts) puts this text in the frame's document behind one line that names the
// worker's script, `const MV_WORKER = "...";`, and allows it by its hash. The frame has no origin
// and its policy allows no connection of any kind, and the worker it starts takes that policy
// over. That policy is the wall: nothing in here is.
//
// The script starts the worker and passes messages both ways, moving buffers and copying nothing.
// It reads no message: the page's side believes nothing that comes up, and the worker's side is
// where the module runs. The module never runs in this document, so it has no DOM, cannot
// navigate the frame and cannot hold the frame's thread, which is the page's own in most browsers.
(() => {
  'use strict';
  const page = parent;
  // A classic worker: a module worker from a blob: URL does not start inside a sandboxed frame in
  // Chromium. The URL is never revoked, since WebKit takes the worker's origin away if it is
  // revoked early, and the frame does not live long.
  const worker = new Worker(URL.createObjectURL(new Blob([MV_WORKER], { type: 'text/javascript' })));

  /** The buffers of a message's byte arrays and of its one bare buffer, to move in place of copying. */
  const buffers = (message) => {
    const found = [];
    if (message === null || typeof message !== 'object') return found;
    if (message.buffer instanceof ArrayBuffer) found.push(message.buffer);
    for (const pair of Array.isArray(message.blobs) ? message.blobs : []) {
      const bytes = Array.isArray(pair) ? pair[1] : undefined;
      if (bytes instanceof Uint8Array && !found.includes(bytes.buffer)) found.push(bytes.buffer);
    }
    return found;
  };

  worker.onmessage = (event) => page.postMessage(event.data, '*', buffers(event.data));
  addEventListener('message', (event) => {
    if (event.source === page) worker.postMessage(event.data, buffers(event.data));
  });
})();
