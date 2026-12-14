// The stand-alone preview's renderer (../preview.html): it draws a scene's model as the preview
// page's own code, through the scene's program.js. The world's page never loads this file: in the
// world a program runs behind the wall, from main.js. The preview page owns its renderer, so tone
// mapping and the conversion to sRGB are the last node of the pipeline here and change no setting
// of the renderer.
import * as T from 'three/webgpu';
import { pass, float, vec4, length, screenUV, smoothstep, toneMapping, workingToColorSpace } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { studio } from './studio.js';

export function program(model) {
  const { size: [w, h, d], views, seed, build, sound, exposure, strength } = model;
  const extent = { halfX: w / 2, height: h, halfZ: d / 2 };
  const entry = { position: [0, 0, d / 2], yaw: 0 };
  async function create({ camera, renderer, report }) {
    const scene = new T.Scene(), s = studio(scene, seed);
    report?.('Building ' + model.title);
    const animate = build(s);
    s.flush();
    const pipeline = new T.RenderPipeline(renderer), view = pass(scene, camera);
    const color = view.getTextureNode('output'), soft = bloom(color, strength, 0.53, 1);
    const edge = smoothstep(0.25, 0.75, length(screenUV.sub(0.5)));
    const image = color.add(soft).mul(float(1).sub(edge.mul(0.32)));
    pipeline.outputColorTransform = false;
    pipeline.outputNode = workingToColorSpace(
      toneMapping(T.ACESFilmicToneMapping, float(exposure), vec4(image.rgb, 1)), T.SRGBColorSpace);
    await renderer.compileAsync(scene, camera);
    report?.(model.title + ' ready');

    let audio, gain, start, inside = false;
    function enter() {
      inside = true;
      start = undefined;
      if (!globalThis.AudioContext) return;
      if (!audio) {
        audio = new AudioContext();
        const samples = sound();
        const clip = audio.createBuffer(1, samples.length, 24000);
        clip.copyToChannel(samples, 0);
        const player = audio.createBufferSource();
        player.buffer = clip;
        player.loop = true;
        gain = audio.createGain();
        gain.gain.value = 0;
        player.connect(gain).connect(audio.destination);
        player.start();
      }
      audio.resume().catch(() => {});
      gain.gain.setTargetAtTime(0.42, audio.currentTime, 0.27);
    }
    function leave() {
      inside = false;
      if (audio) gain.gain.setTargetAtTime(0, audio.currentTime, 0.08);
    }
    return {
      scene, extent, entry, views, enter, leave,
      update(time) {
        start ??= time;
        animate(inside && audio?.state === 'running' ? audio.currentTime : time - start);
      },
      render() { pipeline.render(); },
      resize() {}, // Pass and bloom track the renderer's drawing buffer.
      dispose() {
        audio?.close().catch(() => {});
        const resources = new Set();
        scene.traverse((o) => {
          if (o.geometry) resources.add(o.geometry);
          if (o.material) {
            resources.add(o.material);
            if (o.material.map) resources.add(o.material.map);
          }
        });
        for (const item of resources) item.dispose();
        soft.dispose();
        view.dispose();
        pipeline.dispose();
      },
    };
  }
  return { create, extent, entry };
}
