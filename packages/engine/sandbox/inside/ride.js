// What runs somebody's ride: the text of the worker that their own `ride.js` lives in, in a sandboxed frame like a
// block's program (./frame.js, whose policy is the wall: no network, no storage, nothing of the page). It is the
// rider's own page that runs it and nobody else's: the others see where it took them.
//
// The page sends one message for each of its fixed steps, and each is answered with what the ride changed. Neither
// says how things are, but what it did to them since: the page what walls, gravity and the mouse did (../rides.ts,
// ../../extras/world/Riding), and this what the ride did. So both come to the same, though an answer is a step late.
//
//   down  { t: 'start', code }       up  { t: 'ready' } or { t: 'fail', text }
//   down  { t: 'step', state, keys } up  Float64Array: step, velocity x y z, heading, look yaw, look pitch, pitch, fly
//
// `state`: step, seconds, 1 if they have just got on (then all of it is as it is and not a change), position x y z,
// velocity x y z, look yaw, look pitch, 1 if on the ground, the wall's way out x y z, stick x, stick y, boost, up, down,
// how far it is over what is under it (12 if that is farther).
(function (scope) {
  'use strict';
  const post = scope.postMessage.bind(scope);
  const FunctionOf = Function, NumbersOf = Float64Array, finite = Number.isFinite;

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const lerp = (from, to, part) => from + (to - from) * part;
  /** Goes from `from` towards `to`, quicker with `rate`, the same however long a step is. */
  const damp = (from, to, rate, dt) => lerp(from, to, 1 - Math.exp(-rate * dt));
  const smooth = (value, low, high) => { const x = clamp((value - low) / (high - low), 0, 1); return x * x * (3 - 2 * x); };
  const rad = (degrees) => (degrees * Math.PI) / 180;
  const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

  const down = new Set(), fresh = new Set();
  const keys = {
    x: 0, y: 0, boost: 0, up: false, down: false,
    held: (code) => down.has(code),
    pressed: (code) => fresh.has(code),
  };
  const me = {
    position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, look: { yaw: 0, pitch: 0 },
    heading: 0, pitch: 0, grounded: true, over: 0, fly: false, wall: null, time: 0,
    /** The way it is pushed, 1 long: where its front points as it flies, and along the ground else, however far its front is up (`pitch`). */
    get front() { const up = me.fly ? me.pitch : 0, flat = Math.cos(up); return { x: -Math.sin(me.heading) * flat, y: Math.sin(up), z: -Math.cos(me.heading) * flat }; },
    get speed() { return Math.hypot(me.velocity.x, me.velocity.z); },
    /** How fast it goes along its front, and to its right. */
    get ahead() { const { front, velocity } = me; return front.x * velocity.x + front.y * velocity.y + front.z * velocity.z; },
    set ahead(to) { const { front, velocity } = me, by = to - me.ahead; velocity.x += front.x * by; velocity.y += front.y * by; velocity.z += front.z * by; },
    get side() { return Math.cos(me.heading) * me.velocity.x - Math.sin(me.heading) * me.velocity.z; },
    set side(to) { const by = to - me.side; me.velocity.x += Math.cos(me.heading) * by; me.velocity.z -= Math.sin(me.heading) * by; },
  };

  let dt = 0.02, steered = 0, followed = 0;

  /** Turns it by the keys, with the look, and after the look: at most `most` radians a second. */
  function steer(most) {
    const off = wrap(me.look.yaw - me.heading);
    steered = damp(steered, -keys.x * most, 7, dt);
    followed = damp(followed, clamp(off * 3.2, -most, most), 7, dt);
    me.heading += (steered + followed) * dt;
    me.look.yaw += steered * dt;
  }

  /** Turns its front away from the way it goes: by `angle` to the right for a `side` of 1, to the left for -1. The look stays between. */
  function drift(angle, side = keys.x) {
    if (me.speed < 0.5) return;
    const way = Math.atan2(-me.velocity.x, -me.velocity.z);
    const turned = damp(wrap(me.heading - way), -side * angle, 5, dt);
    const swung = wrap(way + turned - me.heading);
    me.heading += swung;
    me.look.yaw += wrap(way + turned / 2 - me.look.yaw) * (1 - Math.exp(-4 * dt));
    followed = 0;
    steered = clamp(swung / dt, -2, 2);
  }

  /** Pushes it along its front, or has it coast, brake and back up. `gas` is from -1, the brakes, to 1. Speeds in metres a second, the rest in metres a second a second. */
  function drive({ speed = 9, boost = speed, push = 8, coast = 4, brake = 14, back = 2.5, gas = keys.y }) {
    const top = gas > 0 ? gas * lerp(speed, boost, keys.boost) : 0;
    const { velocity } = me, before = Math.hypot(velocity.x, velocity.z);
    let ahead = me.ahead;
    if (gas < 0) ahead = ahead > 0 ? Math.max(0, ahead - brake * dt) : Math.min(0, Math.max(back * gas, ahead - push * 0.5 * dt));
    else if (ahead < top) ahead += Math.min(ahead < 0 ? brake : push, 3 * (top - ahead)) * dt;
    else ahead = Math.max(top, ahead - coast * dt);
    me.ahead = ahead;
    // The push turns a slide, and does not add to its speed.
    const now = Math.hypot(velocity.x, velocity.z), most = Math.max(top, before);
    if (now > most && now > back) { velocity.x *= most / now; velocity.z *= most / now; }
    if (!gas && now < 0.05) velocity.x = velocity.z = 0;
  }

  /** Has what it does sideways fade, `hold` times a second. Most of it goes on ahead. */
  function grip(hold) {
    const side = me.side, kept = side * Math.exp(-hold * dt), ahead = me.ahead;
    me.side = kept;
    if (ahead > 0) me.ahead = Math.hypot(ahead, Math.sqrt(side * side - kept * kept) * 0.85);
  }

  const kit = { clamp, lerp, damp, smooth, rad, wrap, steer, drift, drive, grip };
  /** On which line of a function made of text the text begins. */
  const line = (error) => Number(/<anonymous>:(\d+):\d+\)?\s*(?:\n|$)/.exec(`${error && error.stack}`)?.[1]);
  let first = 0;
  try { new FunctionOf(...Object.keys(kit), 'return (() => { throw new Error(); })()')(); } catch (error) { first = line(error) - 1; }

  const said = (error) => {
    try {
      const at = line(error) - first;
      return `${error instanceof Error ? `${error.name}: ${error.message}` : error}${at > 0 ? ` (line ${at})` : ''}`.slice(0, 300);
    } catch (_) { return 'It threw something that cannot be read.'; }
  };

  let port, ride, mount, over = false;
  const send = (message) => port.postMessage(message);
  const fail = (text) => { over = true; send({ t: 'fail', text }); };

  function start(code) {
    try {
      // Strict, on the line the code begins on. A function inside another, so that it may name things as the kit does.
      const made = new FunctionOf(...Object.keys(kit), `'use strict'; return (() => { ${code}\n; return { ride: typeof ride === 'function' && ride, mount: typeof mount === 'function' && mount }; })()`)(...Object.values(kit));
      ride = made.ride;
      mount = made.mount;
      if (!ride) return fail('Write a function ride(me, keys, dt).');
      send({ t: 'ready' });
    } catch (error) { fail(said(error)); }
  }

  function step([n, seconds, on, px, py, pz, vx, vy, vz, yaw, pitch, grounded, wx, wy, wz, x, y, boost, up, crouch, over], codes) {
    const { position, velocity, look } = me;
    dt = seconds;
    Object.assign(position, { x: px, y: py, z: pz });
    if (on) {
      Object.assign(velocity, { x: 0, y: 0, z: 0 });
      Object.assign(look, { yaw: 0, pitch: 0 });
      me.heading = yaw;
      me.pitch = steered = followed = 0;
      me.fly = false;
    }
    velocity.x += vx; velocity.y += vy; velocity.z += vz;
    look.yaw += yaw; look.pitch += pitch;
    me.grounded = !!grounded;
    me.over = over;
    me.wall = wx || wy || wz ? { x: wx, y: wy, z: wz } : null;
    me.time += dt;
    Object.assign(keys, { x, y, boost, up: !!up, down: !!crouch });
    fresh.clear();
    for (const code of codes) if (!down.has(code)) fresh.add(code);
    down.clear();
    for (const code of codes) down.add(code);
    const was = [velocity.x, velocity.y, velocity.z, me.heading, look.yaw, look.pitch, me.pitch];
    if (on && mount) mount(me);
    ride(me, keys, dt);
    const is = [velocity.x, velocity.y, velocity.z, me.heading, look.yaw, look.pitch, me.pitch];
    if (!is.every(finite)) return fail(`${['velocity.x', 'velocity.y', 'velocity.z', 'heading', 'look.yaw', 'look.pitch', 'pitch'][is.findIndex((value) => !finite(value))]} is no longer a number.`);
    send(NumbersOf.from([n, ...is.map((value, at) => value - was[at]), me.fly ? 1 : 0]));
  }

  // What the frame's policy keeps from it anyway, and the graphics card, which that says nothing of.
  const remove = (holder, name) => {
    for (let at = holder; at && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
      try { delete at[name]; } catch (_) { /* kept */ }
      try { if (Object.prototype.hasOwnProperty.call(at, name)) Object.defineProperty(at, name, { value: undefined, writable: false, configurable: false }); } catch (_) { /* kept */ }
    }
  };
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport', 'RTCPeerConnection', 'indexedDB', 'caches', 'BroadcastChannel',
    'Worker', 'SharedWorker', 'importScripts', 'OffscreenCanvas', 'VideoDecoder', 'VideoEncoder', 'ImageDecoder', 'AudioDecoder', 'AudioEncoder', 'postMessage', 'close']) remove(scope, name);
  if (scope.navigator) for (const name of ['gpu', 'ml', 'storage', 'locks', 'serviceWorker', 'storageBuckets', 'usb', 'hid', 'serial', 'connection', 'permissions']) remove(scope.navigator, name);

  scope.addEventListener('message', (event) => {
    if (port || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = ({ data }) => {
      if (over) return;
      if (data.t === 'bake') {
        over = true;
        try { send(bakeEmotes(data.code, data.joints)); } catch (error) { fail(said(error)); }
        return;
      }
      if (data.t === 'start') return start(data.code);
      try { step(data.state, data.keys); } catch (error) { fail(said(error)); }
    };
  });
  post('ready');
})(self);
