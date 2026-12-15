// The one script of the sandboxed frame a block's program runs in.
//
// The page (../sandboxes.ts) puts this text in the frame's document behind one line that holds the
// worker's script, `const MV_WORKER = "...";`, and allows it by its hash. The frame has no origin,
// and its policy (default-src 'none') allows no connection of any kind; the worker it starts from a
// blob: URL takes that policy over. That policy is the wall: nothing in here is.
//
// No content code ever runs in this document. That matters more than it did for blueprints: from a
// frame's DOCUMENT a navigation and WebRTC do reach the network whatever the policy says, and the
// document shares the page's thread. From its worker nothing reaches out.
//
// The script starts the worker and passes on the few messages of the start and the end:
//
//   up    the worker's first message (its 'ready'), as it is
//   down  whatever the page posts, with its ports moved: { t: 'port' } and its MessagePort, later 'stop'
//   up    the worker's next message once the page has said 'stop' (its 'stopped'), as it is
//
// It reads nothing a worker posts. Everything else the worker says goes over the port, which ends in
// the page's gate and never on the page's thread. A worker that posts here when nothing is owed has
// broken the protocol: the page is told so with a word of this script's own ('early'), the message
// itself is never touched, and nothing more is heard, so a flood of them costs the page one message.
(() => {
  'use strict';
  const page = parent;
  // A classic worker: a module worker from a blob: URL does not start inside a sandboxed frame in
  // Chromium. The URL is never revoked, since WebKit takes the worker's origin away if it is.
  const worker = new Worker(URL.createObjectURL(new Blob([MV_WORKER], { type: 'text/javascript' })));
  /** How many messages the worker may still post here: its 'ready' now, its 'stopped' once the page said 'stop'. */
  let owed = 1;
  let said = 0;
  const heard = (event) => {
    if (owed === 0) {
      worker.removeEventListener('message', heard);
      page.postMessage('early', '*');
      return;
    }
    owed -= 1;
    said += 1;
    if (said === 2) worker.removeEventListener('message', heard);
    page.postMessage(event.data, '*');
  };
  worker.addEventListener('message', heard);
  addEventListener('message', (event) => {
    if (event.source !== page) return;
    if (event.data === 'stop' && said === 1) owed = 1;
    worker.postMessage(event.data, [...event.ports]);
  });
})();
