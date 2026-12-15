// An honest program's host half: everything the host's copy is given, used once.
import * as THREE from 'three';
import { color } from 'three/tsl';
import mv, { scene, world, app, action, asset } from 'mv';
import { twice } from './lib/twice.js';

const seen = [];

export function init(block) {
  console.log(`init host=${world.isHost} me=${world.me} size=${block.size.join()} seed=${Array.from(block.seed).join()} limits=${JSON.stringify(block.limits)} backend=${block.backend} immersive=${block.immersive} frozen=${Object.isFrozen(block)}`);
  console.log(`three=${typeof THREE.Scene} scene=${scene.isScene} tsl=${typeof color} twice=${twice(21)} asset=${new TextDecoder().decode(asset('data/words.txt'))} default=${mv.app === app}`);
  // What draws does nothing at a host, and throws nothing.
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardNodeMaterial()));
  mv.flush();
  world.set({ exposure: 2 });
  action({ label: 'Open', at: [0, 1, 0], onTrigger() {} }).remove();
  app.state.open = false;
  app.state.count = 0;
  app.on('toggle', (data, from) => {
    app.state.open = !app.state.open;
    app.state.by = from;
    app.send('toggled', { open: app.state.open, data });
    app.sendTo(from, 'thanks', from);
  });
  app.on('enter', (id) => seen.push(`enter ${id}`));
  app.on('leave', (id) => console.log(`left ${id}`));
  app.send('hello', { from: 'init' });
}

let frames = 0;
export function frame(f) {
  frames += 1;
  if (frames === 1) console.log(`frame me=${f.me} others=${f.others.length} time=${f.time} delta=${f.delta} players=${world.players().length}`);
  if (frames === 3) {
    app.state.count = f.others.length;
    app.state.who = f.others.map((p) => [p.id, ...p.position, ...p.head.position, ...p.head.rotation, p.hands[0] ? p.hands[0].position.join() : null, p.hands[1]]);
    app.send('counted', f.others.length);
    console.warn(`seen ${seen.join('; ')}`);
  }
  if (frames === 5) { delete app.state.by; app.state.time = f.time; }
}
