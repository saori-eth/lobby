// Animate the right wrist in the same coordinates as a tracked hand. This way a
// greeting goes through the normal pose stream and reaches the other participants.
import * as THREE from 'three';
import type { Tracked } from './avatar';
import { ControlPriorities } from '../lib/control-priorities';
import type { Controls } from '../systems/Controls';

const DURATION = 1.85;

/** The wave button and the E key begin a greeting. What this gives says where the right wrist is at a time in seconds meanwhile. */
export function createGreeting(controls: Controls) {
  const button = document.getElementById('wave')!;
  const hand: Tracked = { position: new THREE.Vector3(), rotation: new THREE.Quaternion() };
  const angles = new THREE.Euler();
  let start = -Infinity;
  function wave() {
    if (document.body.classList.contains('inside') || performance.now() / 1000 - start < DURATION) return;
    start = performance.now() / 1000;
    button.classList.add('active');
  }
  button.addEventListener('click', wave);
  controls.bind({
    priority: ControlPriorities.PLAYER,
    onKeyDown(code, held) {
      if (code === 'KeyE' && !held) wave();
      return false;
    },
  });
  return (now: number, rig: THREE.Group, height: number): Tracked | null => {
    const t = now - start;
    if (start === -Infinity || t < 0) return null;
    if (t >= DURATION) {
      button.classList.remove('active');
      start = -Infinity;
      return null;
    }
    const lift = THREE.MathUtils.smoothstep(Math.min(t, DURATION - t), 0, 0.39);
    const sway = Math.sin((t - 0.39) * 13) * lift;
    const arc = 0.22 + 2.35 * lift + 0.21 * sway;
    hand.position.set(0.178 + 0.458 * Math.sin(arc), height - 0.2 - 0.458 * Math.cos(arc), -0.085 - 0.047 * lift);
    hand.position.applyMatrix4(rig.matrixWorld);
    angles.set(-Math.PI / 2, 0, lift * 3.02 + sway * 0.56, 'ZXY');
    hand.rotation.setFromEuler(angles).premultiply(rig.quaternion);
    return hand;
  };
}
