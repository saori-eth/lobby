import { PerspectiveCamera } from 'three';
import { World } from 'mv-engine/World';
import { ClientAudio } from 'mv-engine/systems/ClientAudio';
import { ClientVoice } from 'mv-engine/systems/ClientVoice';
import { DECODER, ENCODER, FRAME_US } from 'mv-engine/extras/voice/VoiceFrames';
import { VoicePanel } from 'mv-engine/ui/VoicePanel';
import markup from '../index.html?raw';

const self = Number(location.search.slice(1));
const world = new World();
const audio = world.register('audio', ClientAudio);
const voice = world.register('voice', ClientVoice);
// Exercise the real tablet controls over a test network whose voice channel is a data channel of its own.
const shell = new DOMParser().parseFromString(markup, 'text/html');
const take = selector => document.body.append(shell.querySelector(selector));
for (const selector of ['#quick-mic', '#speaking', '#speakers', '[aria-controls=voices]', '#voices', '#volume']) take(selector);
document.getElementById('voices').hidden = false;
world.hud = { volume(set) {
  document.getElementById('volume').disabled = false;
  document.getElementById('volume').oninput = event => set(event.target.valueAsNumber / 100);
} };
const person = { drawn: () => ({ position: { x: 1, y: 0, z: 0 }, head: { position: { x: 1, y: 0, z: 0 } } }) };
world.entities = { people: { get: () => person }, player: { drive: { head: { position: { x: 0, y: 0, z: 0 } } } } };
world.interiors = { drawn: undefined };
world.graphics = { view: new PerspectiveCamera(70, 1, .05, 100) };
world.graphics.view.position.z = 6;
world.graphics.view.updateMatrixWorld();
const links = new Map(), selected = new Set();
let callbacks, status, requests = 0, mic;
voice.on('status', next => { status = next; });
const panel = new VoicePanel(world, () => {});
await world.init({
  voiceNetwork: {
    peers: () => selected,
    start: handlers => { callbacks = handlers; },
    send(id, bytes) {
      const link = links.get(id);
      if (!selected.has(id) || link?.voice.readyState !== 'open') return false;
      link.voice.send(bytes);
      link.wire.messages++;
      link.wire.bytes += bytes.length;
      return true;
    },
    dispose() { callbacks = undefined; },
  },
});
const context = audio.context;
const source = context.createOscillator(), volume = context.createGain();
source.frequency.value = 300 + self * 100;
source.connect(volume);
source.start();
const analyser = context.createAnalyser();
audio.master.connect(analyser);
const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = async () => {
  requests++;
  const input = context.createMediaStreamDestination();
  volume.connect(input);
  mic = input.stream.getAudioTracks()[0];
  return input.stream;
};
const timer = setInterval(() => {
  voice.lateUpdate();
  panel.draw();
}, 25);

/** The time of the page's sound `at` (seconds by its clock), as a time of every page here, in milliseconds. */
function absolute(at) {
  const { contextTime, performanceTime } = context.getOutputTimestamp();
  return performance.timeOrigin + performanceTime + (at - contextTime) * 1000;
}

function make(id) {
  const pc = new RTCPeerConnection({ iceServers: [] });
  const voiceChannel = pc.createDataChannel('voice', { negotiated: true, id: 3 });
  const link = { pc, voice: voiceChannel, errors: 0, received: 0, wire: { messages: 0, bytes: 0 } };
  links.set(id, link);
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') link.errors++; };
  voiceChannel.binaryType = 'arraybuffer';
  voiceChannel.onmessage = event => {
    if (event.data.byteLength > 1) link.received++;
    callbacks?.message(id, new Uint8Array(event.data));
  };
}

window.test = {
  async describe([id, offer]) {
    make(id);
    const { pc } = links.get(id);
    if (offer) await pc.setRemoteDescription(offer);
    await pc.setLocalDescription();
    // Loopback or an address of this machine's own: not every browser offers the first.
    const candidates = () => pc.localDescription.sdp.match(/^a=candidate:.* udp .*typ host/gm);
    for (let i = 0; !candidates(); i++) {
      if (i === 100) throw Error('no UDP candidate in 5 s: ' + pc.localDescription.sdp);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const { type, sdp } = pc.localDescription;
    return { type, sdp: sdp.split('\r\n').filter(line => !line.startsWith('a=candidate:') ||
      line.includes(' udp ')).join('\r\n') };
  },
  answer: ([id, answer]) => links.get(id).pc.setRemoteDescription(answer),
  select(ids) {
    selected.clear();
    for (const id of ids) selected.add(id);
    callbacks.changed();
  },
  tone(on) {
    volume.gain.cancelScheduledValues(0);
    volume.gain.setValueAtTime(on ? 1 : 0, context.currentTime);
  },
  native() { navigator.mediaDevices.getUserMedia = async options => {
    const stream = await original(options);
    mic = stream.getAudioTracks()[0];
    return stream;
  }; },
  hide() { window.dispatchEvent(new Event('pagehide')); },
  leave() { callbacks.left(); },
  async read() {
    const values = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(values);
    const peers = {};
    const traffic = await voice.traffic();
    for (const [id, link] of links) {
      peers[id] = { ...traffic.people[id], received: link.received, wire: { ...link.wire }, errors: link.errors, open: link.voice.readyState === 'open',
        audio: link.pc.getTransceivers().length };
    }
    return { peers, status, requests, encoded: traffic.encoded, context: context.state, mic: mic?.readyState,
      peak: Math.max(...values) };
  },
  /** A burst of tone after a silence, from `ms` milliseconds on: when it starts, as `absolute` has it. */
  burst(ms) {
    const at = context.currentTime + ms / 1000;
    volume.gain.cancelScheduledValues(0);
    volume.gain.setValueAtTime(0, context.currentTime);
    volume.gain.setValueAtTime(1, at);
    volume.gain.setValueAtTime(0, at + 0.5);
    return absolute(at);
  },
  /** When the next sound is heard, as `absolute` has it. */
  async heard() {
    if (!window.tap) {
      const module = `registerProcessor('tap', class extends AudioWorkletProcessor {
        armed = false;
        constructor() { super(); this.port.onmessage = () => { this.armed = true; }; }
        process([input]) {
          const samples = input[0];
          if (this.armed && samples) for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > 0.02) {
            this.armed = false;
            this.port.postMessage(currentTime + i / sampleRate);
            break;
          }
          return true;
        }
      });`;
      await context.audioWorklet.addModule(URL.createObjectURL(new Blob([module], { type: 'text/javascript' })));
      window.tap = new AudioWorkletNode(context, 'tap', { numberOfOutputs: 0 });
      audio.master.connect(window.tap);
    }
    return new Promise(resolve => {
      window.tap.port.onmessage = ({ data }) => resolve(absolute(data));
      window.tap.port.postMessage('arm');
    });
  },
  /** How long it takes this browser to encode and decode `seconds` of speech-like sound, in milliseconds. */
  async bench(seconds) {
    const chunks = [];
    const encoder = new AudioEncoder({ output: chunk => chunks.push(chunk), error: e => { throw e; } });
    encoder.configure(ENCODER);
    const frames = seconds * 1e6 / FRAME_US, length = 48000 * FRAME_US / 1e6;
    const input = [];
    for (let t = 0; t < frames; t++) {
      const samples = new Float32Array(length);
      for (let i = 0; i < length; i++) {
        const s = (t * length + i) / 48000;
        samples[i] = 0.3 * Math.sin(2 * Math.PI * (180 + 40 * Math.sin(s * 3)) * s) * (0.6 + 0.4 * Math.sin(s * 9)) + 0.02 * (Math.random() - 0.5);
      }
      input.push(new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfChannels: 1, numberOfFrames: length, timestamp: t * FRAME_US, data: samples }));
    }
    let from = performance.now();
    for (const data of input) {
      encoder.encode(data);
      data.close();
    }
    await encoder.flush();
    const encoding = performance.now() - from;
    encoder.close();
    let decoded = 0;
    const decoder = new AudioDecoder({ output: data => { decoded += data.numberOfFrames; data.close(); }, error: e => { throw e; } });
    decoder.configure(DECODER);
    from = performance.now();
    for (const chunk of chunks) decoder.decode(chunk);
    await decoder.flush();
    const decoding = performance.now() - from;
    decoder.close();
    const bytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const times = chunks.map(chunk => Math.round(chunk.timestamp / FRAME_US));
    return { encoding, decoding, frames: chunks.length, bytes, decoded, inOrder: times.every((time, i) => time === i) };
  },
  async sandbox() {
    const { createRuntimeHost } = await import('mv-engine/sandbox/runtime');
    const { LIMITS } = await import('mv-engine/sandbox/wire');
    const host = createRuntimeHost(LIMITS, 'webgpu');
    const files = [['main.js', new TextEncoder().encode('export function init() {}')]];
    host.open('test', 'owner', { main: 'main.js', files }, [1, 1, 1], { outside: false, init: true, name: new Uint8Array(32) });
  },
  stop() {
    clearInterval(timer);
    panel.destroy();
    world.destroy();
    for (const link of links.values()) link.pc.close();
  },
};
