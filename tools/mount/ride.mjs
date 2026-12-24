// Tries how a mount goes, without a page of the world:
//
//   node tools/mount/ride.mjs <ride.js> [mount.json]
//
// It holds keys for some seconds in turn and prints what came of each. The ride runs as the page has it: in the text of the page's own
// sandbox, with the page's body among its physics, 50 steps a second. How it leans is up to the "moves" in mount.json, which is found by itself
// beside ride.js. What the page would cut off, and what it takes no notice of, is said below the table. It ends with OK, or with what is wrong and the line.
//
//   --keys "W:3 W+Shift:2 W+D:2 KeyE:0.5 -:2"   other keys, each with its seconds. - is nothing held, F gets off and on again, and
//                       look90 looks 90 degrees to the left at once, or look-90 to the right, as a mouse does: W+look90:2
//   --high 20           begins so many metres up
//   --every 0.2         a line each so many seconds, and not one for each of the keys
//   --help              this
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createContext, runInContext, Script } from 'node:vm';
import './node.mjs';

process.stdout.on('error', () => process.exit(0));
const args = process.argv.slice(2), option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? undefined : args.splice(at, 2)[1]; };
const stop = (why, code = 2) => { console.error(why); process.exit(code); };
const usage = readFileSync(import.meta.filename, 'utf8').split('\nimport ')[0].split('\n').map((line) => line.slice(3)).join('\n');
if (args.includes('--help')) { console.log(usage); process.exit(0); }
const asked = option('keys'), high = Number(option('high') ?? 0), every = Number(option('every') ?? 0), [file, look, more] = args;
if (!file || more || file.startsWith('-') || look?.startsWith('-')) stop(usage);
for (const one of [file, look]) if (one && !(existsSync(one) && statSync(one).isFile())) stop(`There is no file ${one}.`);
if (/\.json$/.test(file)) stop('Give ride.js first, and mount.json after it.');
if (!(high >= 0 && high <= 79)) stop('--high is from 0 to 79 metres.');
if (!(every >= 0)) stop('--every is how many seconds.');

/** What is held, by what one would call it: the codes that the page has for the same. */
const NAMED = { Shift: 'ShiftLeft', Space: 'Space', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' };
const codeOf = (name) => NAMED[name] ?? (/^[A-Z]$/.test(name) ? `Key${name}` : /^\d$/.test(name) ? `Digit${name}` : /^[A-Z][A-Za-z]+\d*$/.test(name) ? name : stop(`There is no key ${name}. Write them as W, Shift, Space or KeyE, joined by +.`));
const TURNS = '-:1 W:3 W+Shift:3 W+D:2 W:1 W+look90:2 S:3 Space:2 -:1 W+Space:4 W+C:3 F:2 F:1';
const phases = (asked ?? TURNS).trim().split(/\s+/).map((text) => {
  const [names, seconds = '1', ...none] = text.split(':'), held = names === '-' ? [] : names.split('+');
  if (none.length || !(Number(seconds) > 0 && Number(seconds) <= 60)) stop(`"${text}" is not keys and seconds, such as W+D:2.`);
  const turned = held.find((name) => /^look-?\d+$/.test(name)), swaps = held.includes('F'), codes = held.filter((name) => name !== turned && name !== 'F').map(codeOf);
  return { names: held.join(' ') || 'nothing', seconds: Number(seconds), looks: Number(turned?.slice(4) ?? 0), swaps, codes };
});

const code = readFileSync(file, 'utf8'), beside = look ?? [join(dirname(file), 'mount.json')].find((one) => existsSync(one));
const THREE = await import('three');
const { physicsWorld, IDLE, STREET } = await import('../../packages/engine/tests/physics-world.mjs');
const { FASTEST, HIGHEST, LOWEST, Riding } = await import('../../packages/engine/extras/world/Riding.ts');
const { CEILING } = await import('../../packages/engine/extras/world/PlayerBody.ts');
const { MOUNT_FILE_LIMIT } = await import('../../packages/engine/extras/avatar/MountGuide.ts');
const { Avatar } = await import('../../packages/engine/extras/avatar/Avatar.ts');
const { Mount, rearedEye } = await import('../../packages/engine/extras/avatar/Mount.ts');
const { compileMount } = await import('../../packages/engine/extras/avatar/MountDesign.ts');
const DEG = 180 / Math.PI, name = basename(file);
if (Buffer.byteLength(code) > MOUNT_FILE_LIMIT) stop(`WRONG: ${name} is longer than ${MOUNT_FILE_LIMIT / 1024} KiB.`, 1);

let design;
if (beside) try { design = compileMount(JSON.parse(readFileSync(beside, 'utf8'))); } catch (error) { stop(`WRONG: ${beside}: ${error.message}`, 1); }

/** What is said below the table, once each. */
const cut = new Map(), idle = new Set();
let time = 0, now = phases[0], prints = 0;
const cuts = (what, value, text) => { if (!cut.has(what) || value > cut.get(what).value) cut.set(what, { value, text: `with ${now.names} held, ${time.toFixed(1)} s in: ${text}` }); };

/** The page's sandbox without a browser around it: its own text, in a world that has nothing but JavaScript. */
function openRide(text, { ready, answer, fail }) {
  let open = true;
  const show = (...said) => { if ((prints += 1) <= 40) console.log(`  ${time.toFixed(2)} s:`, ...said); };
  const inside = createContext({ console: Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map((kind) => [kind, show])), performance: { now: () => time * 1000 } });
  const port = {
    onmessage: null,
    postMessage(data) {
      if (!open) return;
      if (ArrayBuffer.isView(data)) return answer(Float64Array.from(data));
      if (data.t === 'ready') return ready();
      open = false;
      fail(data.text);
    },
  };
  const KNOWN = ['position', 'velocity', 'look', 'heading', 'pitch', 'grounded', 'over', 'fly', 'wall', 'time', 'front', 'speed', 'ahead', 'side'], READ = ['grounded', 'over', 'time'];
  /** What the ride does in a step, looked at from beside it: what the page would cut off, and what it takes no notice of. */
  inside.watched = (ride, mount) => ({
    mount,
    ride: ride && ((me, keys, dt) => {
      const { x, y, z } = me.position, was = READ.map((key) => me[key]);
      ride(me, keys, dt);
      for (const key of Object.keys(me)) if (!KNOWN.includes(key)) idle.add(`me.${key} is nothing that the page knows: it keeps what is written there, and nothing comes of it.`);
      if (me.position.x !== x || me.position.y !== y || me.position.z !== z) idle.add('me.position is there to be read. What is written to it moves nothing: write me.velocity.');
      READ.forEach((key, i) => { if (me[key] !== was[i]) idle.add(`me.${key} is there to be read. Nothing comes of what is written to it.`); });
      const { velocity, pitch } = me, fast = Math.hypot(velocity.x, velocity.z);
      if (fast > FASTEST + 0.05) cuts('speed', fast, `it wants to go ${fast.toFixed(1)} m/s, and nothing goes faster along the ground than ${FASTEST}`);
      if (velocity.y > FASTEST + 0.05) cuts('rise', velocity.y, `it wants to rise at ${velocity.y.toFixed(1)} m/s, and nothing rises faster than ${FASTEST}`);
      if (pitch > HIGHEST + 0.01) cuts('up', pitch, `me.pitch is ${pitch.toFixed(2)}, and no front is seen farther up than ${HIGHEST} (${Math.round(HIGHEST * DEG)} degrees)`);
      if (pitch < LOWEST - 0.01) cuts('down', -pitch, `me.pitch is ${pitch.toFixed(2)}, and no front is seen farther down than ${LOWEST} (${Math.round(LOWEST * DEG)} degrees)`);
      if (me.position.y > CEILING - 0.05 && velocity.y > 0.05) cuts('ceiling', 0, `it wants to go on up, and nobody gets higher than ${CEILING} m`);
    }),
  });
  /** Calls it as a message would, and gives up what never ends. */
  const call = (data) => {
    if (!open) return;
    inside.sent = { port, data };
    try { runInContext('sent.port.onmessage({ data: sent.data })', inside, { timeout: 700 }); } catch (error) {
      if (!open) return;
      open = false;
      fail(error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'It took too long to answer.' : error.message);
    }
  };
  runInContext('self = globalThis; postMessage = close = () => {}; addEventListener = (_, heard) => { listens = heard; };', inside);
  runInContext(readFileSync(new URL('../../packages/engine/sandbox/inside/ride.js', import.meta.url), 'utf8'), inside, { filename: 'sandbox' });
  inside.listens({ ports: [port] });
  queueMicrotask(() => call({ t: 'start', code: `${text}\n;return watched(typeof ride === 'function' && ride, typeof mount === 'function' && mount);` }));
  return { step: (state, keys) => call({ t: 'step', state, keys }), close: () => { open = false; } };
}

/** What is wrong, with the line and what is on it. The page is not told where a mistake in the grammar is, and here one is. */
function wrong(text) {
  let [, line] = /\(line (\d+)\)$/.exec(text) ?? [];
  if (!line && text.startsWith('SyntaxError')) try { new Script(`(() => {${code}\n})`, { filename: 'ride' }); } catch (error) { line = /^ride:(\d+)/.exec(error.stack)?.[1]; }
  const shown = line && code.split('\n')[line - 1];
  return `WRONG: ${name}${line ? `, line ${line}` : ''}: ${text.replace(/ \(line \d+\)$/, '')}${shown?.trim() ? `\n    ${shown.trim().slice(0, 160)}` : ''}`;
}

const { body, step, fixedDelta } = await physicsWorld({ stage: false });
body.reset(new THREE.Vector3(0, high, 0));
const riding = new Riding();
let failed;
riding.onfail = (text) => { failed = text; };
riding.use(code, openRide);
await Promise.resolve();
if (failed) stop(wrong(failed), 1);
riding.mount(0);
body.riding = riding;

// Who rides is drawn as the page draws them, which is where its lean comes from.
const avatar = new Avatar('ab'.repeat(16), 0.5), plain = design ?? compileMount({ parts: [['body', '#000000', 'box', 0, 500, 0, 100, 100, 100]] });
const drive = { position: body.position, head: { position: new THREE.Vector3(), rotation: new THREE.Quaternion() }, left: null, right: null }, UP = new THREE.Vector3(0, 1, 0);
avatar.ride(new Mount(plain), true);
const lean = () => avatar.mount.object.children[0].skeleton.bones[0].rotation.z * DEG;
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const speed = () => Math.hypot(body.velocity.x, body.velocity.z);

const rows = [];
let heading = 0, leansOut = 0, lands;
/** Holds the keys for so long, and has what came of it. */
function hold(phase, seconds, first) {
  now = phase;
  const { codes } = phase, down = (...any) => Number(any.some((one) => codes.includes(one)));
  const input = { ...IDLE, x: down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft'), z: down('KeyS', 'ArrowDown') - down('KeyW', 'ArrowUp'), lift: down('Space') - down('KeyC'), boost: down('ShiftLeft', 'ShiftRight'), crouch: down('KeyC') > 0 };
  if (first) {
    if (phase.swaps && body.riding) { body.riding = undefined; body.toggleFlying(false); }
    else if (phase.swaps) { riding.mount(body.yaw); body.riding = riding; heading = riding.heading; }
    body.yaw += phase.looks / DEG;
  }
  const row = { names: phase.swaps ? `F: ${body.riding ? 'on again' : 'off'}${phase.names.replace(/ ?F/, '')}` : phase.names, seconds, speed: [speed()], height: [body.at.y], pitch: [], lean: 0, slides: 0, turned: 0 };
  for (let k = 0; k < Math.max(1, Math.round(seconds / fixedDelta)) && !failed; k += 1) {
    riding.press(codes);
    step((delta) => body.step(delta, input, STREET));
    body.interpolate(1);
    time += fixedDelta;
    const on = !!body.riding, by = on ? wrap(riding.heading - heading) : 0;
    if (on) heading = riding.heading;
    row.turned += by * DEG;
    const yaw = on ? riding.heading : body.yaw, [eye, behind] = on ? rearedEye(plain, riding.rear) : [1.6, 0];
    drive.head.position.copy(body.position).add(new THREE.Vector3(Math.sin(yaw) * behind, eye, Math.cos(yaw) * behind));
    drive.head.rotation.setFromAxisAngle(UP, yaw);
    avatar.drive(drive, fixedDelta, false);
    row.speed.push(speed());
    row.height.push(body.at.y);
    if (!on) continue;
    row.pitch.push(riding.rear * DEG);
    // What is left of the keys before is not of these.
    if (k * fixedDelta < 0.4 && seconds >= 1) continue;
    if (Math.abs(lean()) > Math.abs(row.lean)) row.lean = lean();
    const goes = Math.atan2(-body.velocity.x, -body.velocity.z), slides = wrap(riding.heading - goes) * DEG;
    if (speed() > 3 && Math.abs(slides) < 90 && Math.abs(slides) > Math.abs(row.slides)) row.slides = slides;
  }
  row.ends = body.grounded ? (speed() > 0.3 ? 'on the ground' : 'stands') : body.flying ? 'flies' : 'falls or jumps';
  // On the ground a ride that flies is not \`grounded\`: whoever waits for that never lands.
  if (body.riding && body.flying && body.at.y < 0.02 && row.height.some((y) => y > 0.5)) lands = phase.names;
  // With one side held the turn is long and even: that says which way it leans.
  if (Math.abs(row.turned) > 30 && input.x && Math.abs(row.lean) > 1.5) leansOut = Math.sign(row.lean) === Math.sign(row.turned) ? 0 : row.lean;
  rows.push(row);
  return row;
}
const done = [];
for (const phase of phases) {
  if (failed) break;
  if (!every) done.push([phase, hold(phase, phase.seconds, true)]);
  else for (let left = phase.seconds; left > 1e-6 && !failed; left -= every) hold(phase, Math.min(left, every), left === phase.seconds);
}

const one = (value) => { const text = value.toFixed(1); return text === '-0.0' ? '0.0' : text; }, whole = (value) => `${Math.round(value) || 0}`;
/** From where to where, and the most or the least between if that is neither. */
const way = (values) => {
  const [from, to] = [values[0], values.at(-1)], most = Math.max(...values), least = Math.min(...values), far = most > Math.max(from, to) + 0.15 ? `, up to ${one(most)}` : least < Math.min(from, to) - 0.15 ? `, down to ${one(least)}` : '';
  return Math.abs(from - to) < 0.05 && !far ? one(to) : `${one(from)} to ${one(to)}${far}`;
};
const sided = (value, least = 1) => (Math.abs(value) < least ? '-' : `${whole(Math.abs(value))} ${value > 0 ? 'left' : 'right'}`);
const range = (values) => { if (!values.length) return ''; const [least, most] = [Math.min(...values), Math.max(...values)].map((value) => Math.round(value) || 0); return least === most ? `${most}` : `${least} to ${most}`; };
// One that fails at once has nothing to show.
if (failed && time < 0.5) stop(`${wrong(failed)}\n    ${time < 0.03 ? 'As they get on' : `${time.toFixed(1)} s in, with ${now.names} held`}. The page would stop it there.`, 1);
const table = [['held', 's', 'speed, m/s', 'height, m', 'turns', 'slides', 'pitch', ...(design ? ['leans'] : []), 'in the end'],
  ...rows.map((row) => [row.names, `${+row.seconds.toFixed(2)}`, way(row.speed), way(row.height), sided(row.turned), sided(row.slides), range(row.pitch), ...(design ? [sided(row.lean)] : []), row.ends])];
const widths = table[0].map((_, k) => Math.max(...table.map((row) => row[k].length)));
for (const row of table) console.log(`  ${row.map((cell, k) => cell.padEnd(widths[k])).join('  ')}`.trimEnd());
console.log(`Degrees, each the most there was. pitch: its front up, or down below 0. slides: how far its front is off the way it goes.${design ? '' : ' Give its mount.json too to see how it leans.'}`);
for (const { text } of cut.values()) console.log(`CUT OFF ${text}.`);
for (const text of idle) console.log(`IDLE: ${text}`);
if (prints > 40) console.log(`${prints - 40} more lines of its own are left out.`);
if (lands) console.log(`LOOK: with ${lands} held it has come down, and still flies. me.grounded is false for as long as me.fly is true: see by me.over or by me.velocity.y that it is down, and set me.fly to false.`);
// What everybody tries first.
if (!asked && !failed) {
  const said = (names) => done.find(([phase]) => phase.names === names)[1];
  if (Math.max(...said('W').speed) < 0.5) console.log('LOOK: W does not move it.');
  if (Math.abs(said('W D').turned) < 5) console.log('LOOK: D does not turn it.');
  const comes = said('W look90').turned;
  if (comes < 60) console.log(`LOOK: they look 90 degrees to the left, and in 2 s it has turned by ${Math.round(comes)}. Many steer by the look alone, and keys.x is 0 then.`);
  if (leansOut) console.log('LOOK: it leans out of its turn. In "moves" more than 0 is into it, for ["body","roll","turn",...].');
}
if (failed) stop(`${wrong(failed)}\n    ${time.toFixed(1)} s in, with ${now.names} held. The page would stop it there.`, 1);
console.log('OK: it runs.');
process.exit(0);
