import * as T from 'three';
import { paint, tau, lit } from './studio.js';
import { splat } from './arena.js';

export function effects(s, audio) {
  const { scene, range, rand } = s;
  const pool = Array.from({ length: 560 }, () => ({ p: new T.Vector3(), v: new T.Vector3(), life: 0 }));
  const chips = new T.InstancedMesh(new T.BoxGeometry(), s.basic(), pool.length);
  const transform = new T.Object3D(), color = new T.Color();
  chips.frustumCulled = false;
  chips.visible = false;
  // With its colours from the start: the page leaves a mesh white that it first drew without them.
  chips.setColorAt(0, color);
  scene.add(chips);
  let next = 0, shown = pool.length;
  const gone = new T.Matrix4().makeScale(0, 0, 0);
  function chip(x, y, z, tint, scale = range(0.032, 0.101), speed = 1) {
    const c = pool[next++ % pool.length];
    c.p.set(x, y, z);
    c.v.set(range(-4, 4), range(0.25, 6), range(-4, 4)).multiplyScalar(speed);
    c.life = range(0.52, 1.35);
    c.scale = scale;
    c.tint = tint;
  }

  const stain = paint(256, 256, g => {
    g.fillStyle = '#ffffff';
    splat(g, 128, 128, 120, rand);
  });
  const tile = new T.PlaneGeometry(1, 1);
  const splashes = Array.from({ length: 28 }, (_, i) => {
    const mesh = new T.Mesh(tile, s.basic({ map: stain, transparent: true, depthWrite: false, alphaTest: 0.5 }));
    mesh.visible = false;
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = i + 1;
    scene.add(mesh);
    return mesh;
  });
  let stains = 0;
  const burst = new T.Group();
  for (let j = 0; j < 3; j++) s.ring([0, 0, 0], 1, 0.025, lit(0xfff7bd, 2), s.glow, [j, j, 0]);
  s.flush(burst);
  burst.visible = false;
  scene.add(burst);
  const flash = s.point([0, 0, 0], 0xffebad, 0, 5);
  let elapsed = 1, size = 1;

  function clip(seconds, tone) {
    const samples = new Float32Array(Math.floor(24000 * seconds));
    let noise = 0;
    for (let i = 0; i < samples.length; i++) {
      noise = noise * 0.78 + (Math.random() - 0.5) * 0.4;
      samples[i] = tone(i / 24000, noise);
    }
    return audio.buffer([samples], 24000);
  }
  let whoosh, pop;
  const voices = [];
  function play(id) {
    if (voices.length === 6) voices.shift().stop();
    voices.push(audio.play(id, { gain: 0.55, rate: range(0.9, 1.1) }));
  }
  return {
    chip,
    fire() {
      whoosh ??= clip(0.32, (t, n) => Math.exp(-16 * t) * (n + Math.sin(tau * (325 - 770 * t) * t) * 0.55));
      play(whoosh);
    },
    splash(at, tint, radius) {
      size = radius;
      pop ??= clip(0.67, (t, n) => Math.exp(-8 * t) * (n * 1.35 + Math.sin(tau * (93 - 96 * t) * t) * 0.52));
      play(pop);
      for (let i = 0; i < 100 * size; i++) chip(at.x, at.y, at.z, tint, range(0.025, 0.134), 1.47);
      const mark = splashes[stains++ % splashes.length];
      mark.visible = true;
      mark.position.set(at.x, 0.007, at.z);
      mark.scale.setScalar(range(2.5, 4.6) * size);
      mark.rotation.z = rand() * tau;
      mark.material.color.setHex(tint);
      burst.position.copy(at);
      flash.position.copy(at);
      elapsed = 0;
    },
    update(dt) {
      elapsed += dt;
      burst.visible = elapsed < 0.26;
      burst.scale.setScalar(size * (0.2 + 1.3 * Math.sin(Math.min(1, elapsed * 4) * Math.PI / 2)));
      flash.intensity = size * Math.max(0, 45 - elapsed * 230);
      let count = 0;
      for (const c of pool) {
        if (c.life <= 0) continue;
        c.life -= dt;
        c.v.y -= 15 * dt;
        c.p.addScaledVector(c.v, dt);
        if (c.p.y < 0) { c.p.y = 0.02; c.v.y = Math.abs(c.v.y) * 0.31; }
        transform.position.copy(c.p);
        transform.rotation.set(c.life * 6, c.life * 9, c.p.z);
        transform.scale.setScalar(c.scale * T.MathUtils.clamp(c.life * 4, 0, 1));
        transform.updateMatrix();
        chips.setMatrixAt(count, transform.matrix);
        chips.setColorAt(count++, color.setHex(c.tint));
      }
      chips.visible = count > 0;
      if (count) {
        // Shrink the rest to nothing and leave chips.count alone: the page makes a mesh whose
        // count changes anew, shaders and all, and this one would change in every frame.
        for (let i = count; i < shown; i++) chips.setMatrixAt(i, gone);
        shown = count;
        chips.instanceMatrix.needsUpdate = chips.instanceColor.needsUpdate = true;
      }
    },
    reset() {
      for (const voice of voices.splice(0)) voice.stop();
      for (const c of pool) c.life = 0;
      for (const mark of splashes) mark.visible = false;
      elapsed = 1;
      flash.intensity = 0;
      burst.visible = chips.visible = false;
    },
  };
}

export function hud(scene) {
  function sprite(map) {
    const o = new T.Sprite(new T.SpriteMaterial({ map, transparent: true, depthTest: false, depthWrite: false, fog: false }));
    o.visible = false;
    o.renderOrder = 100;
    scene.add(o);
    return o;
  }
  const reticle = sprite(paint(128, 128, g => {
    g.translate(64, 64);
    for (let i = 0; i < 4; i++) {
      g.fillStyle = '#0e1a28'; g.fillRect(-6, 20, 12, 32);
      g.fillStyle = '#ffffff'; g.fillRect(-4, 22, 8, 28);
      g.rotate(tau / 4);
    }
    g.fillStyle = '#e1ff20'; g.beginPath(); g.arc(0, 0, 6, 0, tau); g.fill();
  }));
  const guide = sprite(paint(1280, 96, (g, w) => {
    g.fillStyle = '#081925eb'; g.fillRect(0, 0, w, 96);
    g.fillStyle = '#ddff35'; g.fillRect(0, 0, 10, 96);
    let x = 37;
    for (const [key, action] of [['WASD', 'Move'], ['Shift', 'Run'], ['Space', 'Jump'], ['Click / F', 'Fire'], ['Q', 'Fine'], ['R', 'Reset']]) {
      g.font = 'bold 32px sans-serif'; g.fillStyle = '#dcff39'; g.fillText(key, x, 60);
      x += g.measureText(key).width + 13;
      g.font = '32px sans-serif'; g.fillStyle = '#ffffff'; g.fillText(action, x, 60);
      x += g.measureText(action).width + 43;
    }
  }));
  function place(o, camera, y, w, h) {
    o.position.set(0, y, -1).applyQuaternion(camera.quaternion).add(camera.position);
    o.scale.set(w, h, 1);
    o.visible = true;
  }
  return {
    draw(camera, age, kick) {
      const size = 0.068 + kick * 0.047;
      place(reticle, camera, 0, size, size);
      // Over the page's own line of keys, which lies at the bottom until the mouse is captured.
      if (age < 9) place(guide, camera, -0.43, 1.18, 0.0885);
      else guide.visible = false;
    },
    hide() { guide.visible = reticle.visible = false; },
  };
}
