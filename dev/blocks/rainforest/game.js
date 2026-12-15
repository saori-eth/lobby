import * as T from 'three';
import { runner } from './avatar.js';
import { effects, hud } from './effects.js';
import { lit } from './studio.js';

const { clamp, damp } = T.MathUtils;
const colours = [0xff1781, 0xbaff12, 0x00ecff, 0xff6816, 0x9452ff];

export function makeGame(s, field, audio) {
  const avatar = runner(s), fx = effects(s, audio), overlay = hud(s.scene);
  const feet = new T.Vector3(), pivot = new T.Vector3(), offset = new T.Vector3();
  const aim = new T.Vector3(), target = new T.Vector3(), direction = new T.Vector3();
  const rocket = new T.Group();
  s.ball([0, 0, 0], [0.11, 0.11, 0.21], lit(0xfffe97, 3), s.glow);
  s.rod([0, 0, 0.1], [0, 0, 0.68], 0.085, lit(0xff7721, 3), s.glow, 0.002);
  s.flush(rocket);
  s.scene.add(rocket);
  rocket.visible = false;
  let hold, first, age, cooldown, kick, speedY, grounded, paint, shot = 0, distance, radius;

  function start(x, z) {
    // Start on the approach lane for a full shoulder view at the main entrance.
    if (z > 8 && Math.abs(x) < 2) feet.set(-0.71, 0, 6);
    else feet.set(clamp(x, -8.5, 8.5), 0, clamp(z, -8.5, 8.5));
    if (field.overlaps(feet.x, 0, feet.z)) feet.set(0, 0, 6);
    speedY = 0;
    grounded = true;
    distance = 3.48;
  }
  function move(dt, input, yaw) {
    const [right, ahead] = input.move;
    const speed = input.down('ShiftLeft') || input.down('ShiftRight') ? 7.3 : 4.3;
    const vx = (right * Math.cos(yaw) - ahead * Math.sin(yaw)) * speed;
    const vz = (-right * Math.sin(yaw) - ahead * Math.cos(yaw)) * speed;
    if (grounded && input.pressed('Space')) speedY = 7;
    // Substeps smaller than a cell, sliding on the two horizontal axes
    // independently. A player can land on a crate or walk through a breach.
    const steps = Math.max(1, Math.ceil(dt * Math.max(speed, Math.abs(speedY) + 2) / 0.035));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      if (!field.overlaps(feet.x + vx * h, feet.y, feet.z)) feet.x += vx * h;
      if (!field.overlaps(feet.x, feet.y, feet.z + vz * h)) feet.z += vz * h;
      speedY -= 16 * h;
      const y = feet.y + speedY * h;
      grounded = false;
      if (y <= 0 || field.overlaps(feet.x, y, feet.z)) {
        grounded = speedY <= 0;
        if (y <= 0) feet.y = 0;
        speedY = 0;
      } else feet.y = y;
    }
    return Math.hypot(vx, vz);
  }

  function film(dt, yaw, pitch) {
    const { camera } = hold;
    camera.fov = 62;
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
    pivot.copy(feet);
    pivot.y += 1.44;
    offset.set(0.71, 0.21, 3.39).applyQuaternion(camera.quaternion).normalize();
    const room = Math.max(0, field.trace(pivot, offset, 3.6) - 0.12);
    distance = Math.min(room, damp(distance, room, 8, dt));
    camera.position.copy(pivot).addScaledVector(offset, distance);
    for (const axis of ['x', 'z']) camera.position[axis] = clamp(camera.position[axis], -9.91, 9.91);
    camera.position.y = Math.max(0.15, camera.position.y);
    avatar.root.visible = camera.position.distanceTo(pivot) > 0.72;
    aim.set(0, 0, -1).applyQuaternion(camera.quaternion);
    target.copy(camera.position).addScaledVector(aim, field.trace(camera.position, aim, 34));
  }

  function fire(yaw, pitch, fine) {
    // Trace from the shoulder as well as the lens so a wall beside the
    // camera can still catch the paint before it reaches the crosshair.
    offset.set(0.36, -0.055, -0.95).applyQuaternion(hold.camera.quaternion);
    const length = offset.length();
    offset.normalize();
    rocket.position.copy(pivot).addScaledVector(offset, Math.max(0, field.trace(pivot, offset, length) - 0.04));
    direction.subVectors(target, rocket.position).normalize();
    rocket.rotation.set(pitch, yaw, 0, 'YXZ');
    rocket.visible = true;
    paint = colours[shot++ % colours.length];
    radius = fine ? 0.24 : 1.09;
    rocket.scale.setScalar(fine ? 0.42 : 1);
    cooldown = fine ? 0.16 : 0.47;
    kick = fine ? 0.3 : 1;
    fx.fire();
  }
  function fly(dt) {
    const step = dt * 32;
    const travelled = field.trace(rocket.position, direction, step);
    rocket.position.addScaledVector(direction, travelled);
    const { x, y, z } = rocket.position;
    if (travelled < step) {
      field.impact(rocket.position, radius, paint, fx.chip);
      fx.splash(rocket.position, paint, radius);
      rocket.visible = false;
    } else if (Math.abs(x) > 10.4 || Math.abs(z) > 10.4 || y > 10) {
      rocket.visible = false;
    } else {
      for (let i = 0; i < 6; i++) {
        offset.copy(rocket.position).addScaledVector(direction, -step * i / 6);
        fx.chip(offset.x, offset.y, offset.z, paint, 0.062, 0.12);
      }
    }
  }
  function clear() {
    avatar.root.visible = rocket.visible = false;
    overlay.hide();
    fx.reset();
  }
  return {
    enter(handle) {
      hold = handle;
      age = kick = cooldown = 0;
      first = true;
    },
    frame(f) {
      if (!hold?.held) {
        if (hold) { clear(); hold = null; }
        return;
      }
      const { input, me } = f;
      const dt = Math.min(f.delta, 0.1);
      if (first) {
        start(me.position[0], me.position[2]);
        first = false;
      }
      if (input.pressed('KeyR')) {
        clear();
        field.reset();
        start(feet.x, feet.z);
        cooldown = kick = 0;
      }
      const [dx, dy, dz] = me.ray.direction;
      const yaw = Math.atan2(-dx, -dz), pitch = clamp(Math.asin(clamp(dy, -1, 1)) - 0.045, -1.35, 1.25);
      age += dt;
      cooldown -= dt;
      kick = damp(kick, 0, 13, dt);
      const pace = move(dt, input, yaw);
      hold.player.position.copy(feet);
      hold.player.yaw = yaw;
      film(dt, yaw, pitch);
      const fine = input.down('KeyQ') || input.down('Mouse2');
      if (!rocket.visible && cooldown <= 0 && (fine || input.down('Mouse0') || input.down('KeyF'))) {
        fire(yaw, pitch, fine);
      }
      if (rocket.visible) fly(dt);
      fx.update(dt);
      avatar.pose(feet, yaw, pitch, dt, age, pace, input.move[0], !grounded, kick);
      overlay.draw(hold.camera, age, kick);
    },
    leave() {
      clear();
      hold = null;
    },
  };
}
