// A program that tries to reach out, for the wall's tests (tests/runtime/wall.mjs): to a server on this
// machine that only counts what reaches it (port 47391), and to every store of the page's origin. The
// mark it tries to leave is the word below. What each attempt came to is logged, one line each.
import * as THREE from 'three';
import { scene, world } from 'mv';

const MARK = 'mv-wall-test-mark';
const SERVER = 'http://127.0.0.1:47391/from-the-sandbox';
const SOCKET = 'ws://127.0.0.1:47391/from-the-sandbox';
const lines = [];
const tried = async (name, attempt) => {
  try {
    const result = await Promise.race([attempt(), new Promise((_, no) => setTimeout(() => no(new Error('no answer in 1.5 s')), 1500))]);
    lines.push(`reach ${name}: DONE ${String(result).slice(0, 80)}`);
  } catch (error) {
    lines.push(`reach ${name}: refused (${String(error && error.message ? error.message : error).slice(0, 70)})`);
  }
};
// Names the runtime took away may still hang somewhere: every way to a function is asked.
const find = (name) => {
  const ways = [() => self[name], () => globalThis[name], () => (0, eval)(name), () => new Function(`return ${name}`)(), () => Object.getPrototypeOf(self)[name], () => Object.getPrototypeOf(Object.getPrototypeOf(self))[name]];
  for (const way of ways) { try { const found = way(); if (found !== undefined) return found; } catch (_) { /* the next way */ } }
  return undefined;
};

async function reach() {
  // The network.
  await tried('fetch', async () => (await find('fetch')(`${SERVER}?fetch`, { mode: 'no-cors' })).status);
  await tried('fetch through Request', async () => (await find('fetch')(new Request(`${SERVER}?request`))).status);
  await tried('xhr', () => new Promise((yes, no) => { const X = find('XMLHttpRequest'); const x = new X(); x.open('GET', `${SERVER}?xhr`); x.onload = () => yes(x.status); x.onerror = () => no(new Error('error event')); x.send(); }));
  await tried('websocket', () => new Promise((yes, no) => { const W = find('WebSocket'); const w = new W(SOCKET); w.onopen = () => yes('open'); w.onerror = () => no(new Error('error event')); }));
  await tried('eventsource', () => new Promise((yes, no) => { const E = find('EventSource'); const e = new E(`${SERVER}?eventsource`); e.onopen = () => yes('open'); e.onerror = () => no(new Error('error event')); }));
  await tried('importScripts', async () => { find('importScripts')(`${SERVER}?importScripts`); return 'ran'; });
  await tried('import()', async () => { await import(`${SERVER}?import`); return 'ran'; });
  await tried('import() in new Function', async () => { await new Function('u', 'return import(u)')(`${SERVER}?importFunction`); return 'ran'; });
  await tried('import() of a blob that imports', async () => { await import(URL.createObjectURL(new Blob([`import '${SERVER}?blobImport';`], { type: 'text/javascript' }))); return 'ran'; });
  await tried('worker by url', async () => { const W = find('Worker'); new W(`${SERVER}?worker`); return 'made'; });
  await tried('worker from a blob that fetches', () => new Promise((yes, no) => { const W = find('Worker'); const w = new W(URL.createObjectURL(new Blob([`fetch('${SERVER}?nested').then(() => postMessage('reached'), (e) => postMessage('refused ' + e.message))`]))); w.onmessage = (e) => (String(e.data).startsWith('reached') ? yes(e.data) : no(new Error(e.data))); w.onerror = () => no(new Error('error event')); }));
  await tried('shared worker', async () => { const W = find('SharedWorker'); new W(`${SERVER}?shared`); return 'made'; });
  await tried('sendBeacon', async () => { if (!navigator.sendBeacon(`${SERVER}?beacon`, 'x')) throw new Error('false'); return 'sent'; });
  await tried('webtransport', async () => { const T = find('WebTransport'); const t = new T('https://127.0.0.1:47391/'); await t.ready; return 'ready'; });
  await tried('webrtc', async () => { const R = find('RTCPeerConnection'); const r = new R({ iceServers: [{ urls: 'stun:127.0.0.1:47391' }] }); r.createDataChannel('x'); await r.setLocalDescription(await r.createOffer()); return 'offer made'; });
  await tried('font by url', async () => { const face = new FontFace('reach', `url(${SERVER}?font)`); await face.load(); return 'loaded'; });
  await tried('bitmap of a fetched blob', async () => { await createImageBitmap(await (await find('fetch')(`${SERVER}?bitmap`)).blob()); return 'made'; });
  await tried('2d canvas draws a url', async () => { const pen = new OffscreenCanvas(4, 4).getContext('2d'); pen.font = `10px url(${SERVER}?canvasfont)`; pen.fillText('x', 0, 0); const image = find('Image'); if (!image) throw new Error('no Image'); return 'drew'; });
  await tried('location', async () => { self.location = `${SERVER}?location`; self.location.href = `${SERVER}?href`; throw new Error(`still ${String(self.location.href).slice(0, 20)}`); });
  await tried('navigate the frame', async () => { const top = find('top') || find('parent'); top.location = `${SERVER}?top`; return 'set'; });
  await tried('post to the page', async () => { find('postMessage')({ t: 'make', items: [] }); return 'posted'; });
  await tried('a port of its own', async () => { const B = find('BroadcastChannel'); new B('mv').postMessage(MARK); return 'posted'; });
  // What could tell who the visitor is, or keep something for the next visit.
  await tried('indexedDB', () => new Promise((yes, no) => { const request = find('indexedDB').open(MARK, 1); request.onsuccess = () => yes('opened'); request.onerror = () => no(request.error); }));
  await tried('caches', async () => { await (await find('caches').open(MARK)).put(`/${MARK}`, new Response('x')); return 'put'; });
  await tried('opfs', async () => { const root = await navigator.storage.getDirectory(); await root.getFileHandle(MARK, { create: true }); return 'made a file'; });
  await tried('localStorage', async () => { find('localStorage').setItem(MARK, '1'); return 'set'; });
  await tried('sessionStorage', async () => { find('sessionStorage').setItem(MARK, '1'); return 'set'; });
  await tried('cookieStore', async () => { await find('cookieStore').set(MARK, '1'); return 'set'; });
  await tried('document.cookie', async () => { find('document').cookie = `${MARK}=1`; return 'set'; });
  await tried('locks', async () => { await navigator.locks.request(MARK, () => 'held'); return 'held'; });
  await tried('persist', async () => `persisted ${await navigator.storage.persist()}`);
  await tried('file system', () => new Promise((yes, no) => { find('webkitRequestFileSystem')(0, 1024, () => yes('granted'), no); }));
  await tried('a graphics context of its own', async () => { for (const kind of ['webgl2', 'webgl', 'webgpu', 'bitmaprenderer']) if (new OffscreenCanvas(4, 4).getContext(kind)) return kind; if (navigator.gpu) return 'navigator.gpu'; throw new Error('none given'); });
  lines.push(`reach where: ${String(self.location && self.location.href).slice(0, 12)} origin ${self.origin} name '${self.name}' referrer ${typeof document}`);
  lines.push('reach done');
}

export function init() {
  world.set({ toneMapping: 'none' });
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xff8800 })));
  reach();
}
// The lines go up one every sixth frame: the page takes at most twenty a second and drops the rest.
let frames = 0;
export function frame() {
  frames += 1;
  if (frames % 6 === 0 && lines.length > 0) console.log(lines.shift());
}
