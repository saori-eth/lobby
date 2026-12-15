// One logical link per peer. The Rust client owns introductions, signed signals,
// Noise, deadlines and upload pacing. This adapter races the physical channels.
import type { WebClient } from '../wasm/mv_client_web';
import type { Transport, TransportEvents } from './types';

const FALLBACK_MS = 2000;
const PROBE_MS = 15000;
const SWITCH_MS = 10000;
const MAX_PENDING = 256 * 1024;
const CONTROL = 0, POSE = 1, BLOB = 2;
type Lane = typeof CONTROL | typeof POSE | typeof BLOB;

// A single 0xff is not an encoded application message. It marks the end of
// each reliable relay stream. The same byte on direct control acknowledges
// BOTH streams. An ACK cannot overtake a blob on the slower route.
const END = Uint8Array.of(255);
const marker = (bytes: Uint8Array) => bytes.length === 1 && bytes[0] === END[0];

interface Path {
  peer: string;
  initiator: boolean;
  active?: 'direct' | 'relay';
  attempting?: number;
  probing?: boolean;
  directReady?: boolean;
  pendingBlobBytes: number;
  bufferedTimer?: ReturnType<typeof setTimeout>;
  fallback?: ReturnType<typeof setTimeout>;
  probe?: ReturnType<typeof setTimeout>;
  timeout?: ReturnType<typeof setTimeout>;
  switching?: boolean;
  ended: Set<Lane>;
  sentAck?: boolean;
  acknowledged?: boolean;
  pending: [Lane, Uint8Array][];
  bytes: number;
}

export interface Routes extends Transport {
  peerRoute(peer: string): 'direct' | 'relay' | undefined;
  relayEvent(peer: string, kind: string, bytes: Uint8Array): void;
}

/** Keep direct-channel details out of the application and the content driver. */
export function routes(raw: Transport, client: WebClient, pump: () => void): Routes {
  const paths = new Map<string, Path>();
  const hide = raw.relay?.hideIp;
  const backlogs = new Map<string, number>();
  const retry = new Map<string, { after: number; until: number }>();
  let events: TransportEvents;

  function closeLink(peer: string): void {
    const path = paths.get(peer);
    if (!path) return;
    paths.delete(peer);
    backlogs.delete(peer);
    clearTimeout(path.probe);
    clearTimeout(path.fallback);
    clearTimeout(path.timeout);
    clearTimeout(path.bufferedTimer);
    if (path.probing) raw.closeLink(peer);
    if (path.attempting !== undefined) client.relay_close(peer, Date.now());
  }

  function fail(path: Path): void {
    if (paths.get(path.peer) !== path) return;
    closeLink(path.peer);
    events.linkClosed(path.peer);
  }

  function relayFailed(path: Path): void {
    if (path.attempting !== undefined) {
      retry.set(path.peer, { after: path.attempting, until: Date.now() + 60000 });
      path.attempting = undefined;
    }
    if (path.active || !path.probing) return fail(path);
    if (path.directReady) return directOpened(path.peer);
    // The physical connection still has the rest of its original ICE
    // deadline. Try the next introducing node without replacing it.
    clearTimeout(path.fallback);
    path.fallback = setTimeout(() => fallback(path), FALLBACK_MS);
  }

  function fallback(path: Path): void {
    if (path.active || path.attempting !== undefined || paths.get(path.peer) !== path) return;
    const now = Date.now();
    const available = client.relay_routes(path.peer);
    if (!available.length) return relayFailed(path);
    const last = retry.get(path.peer);
    const next = last && last.until > now && path.initiator ? available.indexOf(last.after) + 1 : 0;
    const node = available[next % available.length];
    path.attempting = node;
    if (!client.relay_start(path.peer, node, now)) return relayFailed(path);
    pump();
  }

  function probe(path: Path): void {
    clearTimeout(path.probe);
    path.probing = true;
    raw.openLink(path.peer, path.initiator);
    if (!path.initiator || paths.get(path.peer) !== path || path.active === 'direct' || path.switching) return;
    path.probe = setTimeout(() => probe(path), PROBE_MS);
  }

  function openLink(peer: string, initiator: boolean): void {
    closeLink(peer);
    for (const [key, value] of retry) if (value.until <= Date.now()) retry.delete(key);
    const path: Path = { peer, initiator, pendingBlobBytes: 0, ended: new Set(), pending: [], bytes: 0 };
    paths.set(peer, path);
    if (hide) return fallback(path);
    path.fallback = setTimeout(() => fallback(path), FALLBACK_MS);
    probe(path);
  }

  function sendDirect(peer: string, lane: Lane, bytes: Uint8Array): void {
    if (lane === CONTROL) raw.sendReliable(peer, bytes);
    if (lane === BLOB) raw.sendBlob(peer, bytes);
    if (lane === POSE) raw.sendDatagram(peer, bytes);
  }

  function send(peer: string, lane: Lane, bytes: Uint8Array): void {
    const path = paths.get(peer);
    if (!path?.active) return;
    if (path.active === 'direct') return sendDirect(peer, lane, bytes);
    if (path.switching) {
      if (lane === POSE) return sendDirect(peer, lane, bytes);
      path.bytes += bytes.length;
      if (path.bytes > MAX_PENDING) return fail(path);
      path.pending.push([lane, bytes.slice()]);
    } else if (!client.relay_send(peer, lane, bytes, Date.now())) {
      return fail(path);
    }
    if (lane === BLOB) {
      if (path.switching) path.pendingBlobBytes += bytes.length;
      backlogs.set(peer, -1);
    }
  }

  function advance(path: Path): void {
    if (!path.switching || path.ended.size !== 2) return;
    const { peer } = path;
    if (!path.sentAck) {
      path.sentAck = true;
      // Tell the other side it may now write directly to us.
      raw.sendReliable(peer, END);
    }
    if (!path.acknowledged || paths.get(peer) !== path) return;
    path.active = 'direct';
    path.pendingBlobBytes = 0;
    clearTimeout(path.bufferedTimer);
    clearTimeout(path.timeout);
    path.switching = false;
    path.attempting = undefined;
    client.relay_close(peer, Date.now());
    for (const [lane, bytes] of path.pending) {
      if (paths.get(peer) !== path) break;
      sendDirect(peer, lane, bytes);
    }
    path.pending = [];
    path.bytes = 0;
    pump();
  }

  function directOpened(peer: string): void {
    const path = paths.get(peer);
    if (!path) return;
    clearTimeout(path.fallback);
    clearTimeout(path.probe);
    path.directReady = true;
    if (path.active !== 'relay') {
      // If the other side may already have committed to relay, finish the
      // handshake and use the same ordered switch as an established link.
      if (path.attempting !== undefined && client.relay_committing(peer)) return;
      path.active = 'direct';
      if (path.attempting !== undefined) client.relay_close(peer, Date.now());
      path.attempting = undefined;
      events.linkOpened(peer);
      return;
    }
    path.switching = true;
    // The upload clock may still hold seconds of unsealed data. Move that
    // suffix to direct. END now follows just the packets already in flight.
    for (const bytes of client.take_relay_upload(peer)) {
      path.pending.push([BLOB, bytes]);
      path.pendingBlobBytes += bytes.length;
      path.bytes += bytes.length;
    }
    path.timeout ??= setTimeout(() => fail(path), SWITCH_MS);
    if (!client.relay_send(peer, CONTROL, END, Date.now()) || !client.relay_send(peer, BLOB, END, Date.now())) {
      return fail(path);
    }
    advance(path);
    pump();
  }

  function directClosed(peer: string): void {
    const path = paths.get(peer);
    if (!path) return;
    path.probing = false;
    path.directReady = false;
    if (path.active === 'direct' || path.switching || path.ended.size) return fail(path);
    fallback(path);
  }

  function receive(peer: string, lane: Lane, bytes: Uint8Array, direct: boolean): void {
    const path = paths.get(peer);
    if (!path) return;
    if (path.active === 'relay' && marker(bytes) && lane !== POSE) {
      if (direct && lane === CONTROL) path.acknowledged = true;
      else if (!direct) {
        path.ended.add(lane);
        clearTimeout(path.probe);
        path.timeout ??= setTimeout(() => fail(path), SWITCH_MS);
      }
      advance(path);
      return;
    }
    if (direct && path.active === 'relay' && lane !== POSE && path.ended.size !== 2) return;
    if (!direct && (path.active !== 'relay' || path.ended.has(lane))) return;
    if (lane === CONTROL) events.linkReliable(peer, bytes);
    if (lane === BLOB) events.linkBlob(peer, bytes);
    if (lane === POSE) events.linkDatagram(peer, bytes);
  }

  return {
    ...raw,
    peerRoute: (peer) => paths.get(peer)?.active,
    start(listener, settings) {
      events = listener;
      raw.start({
        ...listener,
        linkOpened: directOpened,
        linkClosed: directClosed,
        linkReliable: (peer, bytes) => receive(peer, CONTROL, bytes, true),
        linkDatagram: (peer, bytes) => receive(peer, POSE, bytes, true),
        linkBlob: (peer, bytes) => receive(peer, BLOB, bytes, true),
        linkSignal(peer, bytes) {
          if (!hide && paths.get(peer)?.probing) events.linkSignal(peer, bytes);
        },
      }, settings);
    },
    openLink,
    closeLink,
    signal(peer, bytes) {
      const path = paths.get(peer);
      if (hide || !path) return;
      if (!path.probing && !path.initiator) probe(path);
      if (path.probing) raw.signal(peer, bytes);
    },
    relayEvent(peer, kind, bytes) {
      const path = paths.get(peer);
      if (path?.attempting === undefined) return;
      switch (kind) {
        case 'relay-open':
          path.active = 'relay';
          path.attempting = client.relay_node(peer) ?? path.attempting;
          events.linkOpened(peer);
          if (path.directReady && paths.get(peer) === path) directOpened(peer);
          break;
        case 'relay-closed':
          // A signed close can arrive before the ACK on the other socket.
          if (path.switching && path.ended.size === 2) return;
          relayFailed(path);
          break;
        case 'relay-control': receive(peer, CONTROL, bytes, false); break;
        case 'relay-pose': receive(peer, POSE, bytes, false); break;
        case 'relay-blob': receive(peer, BLOB, bytes, false); break;
      }
    },
    sendReliable: (peer, bytes) => send(peer, CONTROL, bytes),
    sendDatagram: (peer, bytes) => send(peer, POSE, bytes),
    sendBlob: (peer, bytes) => send(peer, BLOB, bytes),
    takeBlobQueues() {
      const queues = raw.takeBlobQueues() ?? [];
      for (const [peer, last] of backlogs) {
        const path = paths.get(peer);
        if (!path) continue;
        const buffered = path.attempting === undefined ? 0 : raw.nodeBuffered?.(path.attempting) ?? 0;
        // Rust counts the unsealed queue and bytes in flight. During a
        // switch we also hold an unsent tail. WebSockets have no low-water event.
        const queued = client.relay_queued(peer) + path.pendingBlobBytes + buffered;
        if (buffered && !path.bufferedTimer) {
          path.bufferedTimer = setTimeout(() => {
            path.bufferedTimer = undefined;
            pump();
          }, 25);
        }
        if (last !== queued && !queues.some(([key]) => key === peer)) queues.push([peer, queued]);
        if (queued === 0) backlogs.delete(peer);
        else backlogs.set(peer, queued);
      }
      return queues.length ? queues : undefined;
    },
    links() {
      let open = 0;
      for (const path of paths.values()) if (path.active) open++;
      return { open, opening: paths.size - open };
    },
    stop() {
      for (const peer of paths.keys()) closeLink(peer);
      raw.stop();
    },
  };
}
