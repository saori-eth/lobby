// Paint while the world module is in flight. Keep three.js out of this entry.
import './trusted'; // first: the page's Trusted Types policy
import { DISTRICT_SIZE, GROUND_SIZE } from 'mv-engine/extras/world/grid';
import type { Start } from 'mv-engine/extras/world/parseStart';
import { CITY } from 'mv-engine/extras/world/land';
import { HORIZON, HORIZON_TOP, SKY_DISC } from 'mv-engine/extras/world/sky';
import { HAZE_BEGINS, HAZE_HIDES, HAZE_THICK, LAMP, LAMP_HAZE, LAMP_HAZE_THIN, LAMP_HEIGHT, OPEN } from 'mv-engine/extras/light/lightGrid';
import { BLUR, BLURS, MIST_FLAT, MIST_HIGH, MIST_LIGHT, MIST_LINES, MIST_SKY, MIST_THICK, MIST_WIDE, MOONLIT, POOL, SHEEN, STONE, WET, WET_SIDE, WIND } from 'mv-engine/extras/world/wet';
import { came, countFiles, onProgress, progress, silence, waitsFor } from './progress';
import { heaven, land, lens as lensOf, start, stretch } from './sky';
import { FOG_BEGINS, FOG_WHOLE, savedViewDistance } from 'mv-engine/extras/world/viewDistance';

/** The view distance the world will start with, so the ground fades into the fog where it will (mv-engine/extras/world/fog). */
const DISTANCE = (() => {
  const read = (key: string) => { try { return localStorage.getItem('lobby.' + key); } catch { return null; } };
  return savedViewDistance(read('distance'), read('quality'));
})();

const vec3 = (of: readonly number[]) => `vec3(${of.join(', ')})`;

const vertex = `#version 300 es
precision highp float;
uniform float front;
uniform mat4 camera;
uniform vec2 lens, ground;
out vec3 direction;
out vec2 point;
flat out float light;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(.1031,.11369,.13787));
  q += dot(q,q.yzx+19.19);
  return fract((q.x+q.y)*q.z);
}

void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  // Sky first, then one continuous plane all the way to the horizon.
  if (gl_InstanceID == 0) {
    light = -1.;
    direction = mat3(camera) * vec3(corner / lens, -1.);
    gl_Position = vec4(corner, 1., 1.);
    return;
  }
  float y = 0.;
  light = 0.;
  point = ground + corner * ${(GROUND_SIZE / 2).toFixed(1)};
  // Only the moving ring needs individual slabs. As they land, the
  // plane takes over so there are no cracks or clipped joints.
  if (gl_InstanceID >= 2) {
    int i = gl_InstanceID - 2;
    vec2 cell = vec2(i % 48 - 24, i / 48 - 24);
    float seed = hash(cell);
    float order = length(cell * 4.) + seed * 8.;
    float fall = 1. - smoothstep(0., 18., front - order);
    if (fall == 0. || fall == 1.) {
      gl_Position = vec4(2., 2., 2., 1.);
      return;
    }
    y = (.35 + .65 * seed) * fall * fall;
    light = smoothstep(0., .32, 1. - fall) * (1. - .4 * fall);
    point = (floor(ground / 4. + .5) + cell) * 4. + corner * 2. * (1. - .17 * fall);
  }
  direction = vec3(point.x, y, point.y) - camera[3].xyz;
  vec3 view = direction * mat3(camera);
  gl_Position = vec4(view.xy * lens, -view.z - .1, -view.z);
}
`;

const fragment = `#version 300 es
precision highp float;
uniform highp sampler2D sky, wet, land;
uniform float t, front, detail;
uniform vec2 ground, around;
in vec3 direction;
in vec2 point;
flat in float light;
out vec4 color;
const vec3 horizon = ${vec3(HORIZON)};

vec2 skyUV(vec3 ray) {
  return ray.xz / (1. + abs(ray.y)) * ${SKY_DISC / 2} + .5;
}

// What the lamps of the avenues light up of the haze (mv-engine/extras/light/Haze).
vec3 glow(float up) {
  return ${vec3(LAMP_HAZE.map((n) => Number(n.toFixed(5))))} * exp(-${LAMP_HAZE_THIN}. * up);
}

// The same atmosphere without the stars while their texture is being baked.
vec3 haze(float up) {
  float air = (up - .092) * 14.;
  return (vec3(4,7,16) + vec3(18,30,40) * exp(-up * 6.) + vec3(3,6,3) * exp(-air * air)) / 255.;
}

// The mountains before it (bakeStretch in mv-engine/extras/world/sky), of which there is as much as is in view.
vec3 behind(vec3 heaven, vec3 ray, float level) {
  vec2 at = vec2(max(ray.y, 0.) / max(length(ray.xz), .001) / ${HORIZON_TOP.toFixed(3)}, mod(atan(ray.z, ray.x) - around.x, ${(2 * Math.PI).toFixed(6)}) / around.y);
  if (max(at.x, at.y) >= 1.) return heaven;
  vec4 seen = textureLod(land, at, level);
  return heaven * (1. - seen.a) + seen.rgb;
}

vec3 starlight(vec3 ray) {
  vec4 stars = texture(sky, skyUV(ray));
  float pulse = .17 * sin(dot(ray, vec3(91,147,61)) + t * 3.6)
              + .11 * sin(dot(ray, vec3(-167,83,42)) - t * 5.2);
  return mix(haze(max(0., ray.y)), behind(stars.rgb + stars.a * (t < 0. ? 0. : pulse), ray, 0.), detail) + glow(max(0., ray.y));
}

// createGround in packages/engine/extras/world/ground.ts, in display colours and metres.
vec2 repeatAt(vec2 p, float pitch) {
  return (fract(p / pitch + .5) - .5) * pitch;
}

float repeatAt(float p, float pitch) {
  return (fract(p / pitch + .5) - .5) * pitch;
}

float stroke(float d, float pixel, float radius, float pitch) {
  float halfPixel = max(.5 * pixel, .0001);
  float width = max(halfPixel, radius);
  float coverage = 1. - smoothstep(width - halfPixel, width + halfPixel, abs(d));
  return coverage * (radius / width) * (1. - smoothstep(pitch * .24, pitch * .6, pixel));
}

float grid(vec2 d, vec2 pixel, float radius) {
  return max(stroke(d.x, pixel.x, radius, 4.), stroke(d.y, pixel.y, radius, 4.));
}

// The light of a lamp that is so many metres off along and across, as mv-engine/extras/light/LightBake counts it in the open.
float lamp(float along, float across) {
  float square = along * along + across * across + ${(LAMP_HEIGHT ** 2).toFixed(2)}, left = max(0., 1. - square / 4900.);
  return (${(LAMP_HEIGHT * 0.85).toFixed(3)} / sqrt(square) + .15) * left * left / (12.566 * (square + .185));
}

vec3 pavement(vec3 ray) {
  float dist = length(direction);
  float close = 1. - smoothstep(14., 68., dist);
  vec3 back = ray * vec3(1,-1,1);
  float dull = mix(${BLUR[0].toFixed(1)}, ${BLUR[1].toFixed(1)}, smoothstep(${BLURS[0]}, ${BLURS[1]}, back.y));
  vec3 mirror = behind(textureLod(sky, skyUV(back), dull).rgb, back, dull);
  // Evenly wet until the water has been baked, which is with the stars.
  float water = mix(.5, texture(wet, point / ${WET.toFixed(1)}).r, detail);
  float steep = clamp(-ray.y, 0., 1.);
  float slick = .8 + .5 * water;
  float through = min(.96, .2 * slick + (.46 + .3 * slick) * pow(1. - steep, 5.));
  vec3 above = through * (mix(haze(max(0., -ray.y)), mirror, detail) + glow(max(0., -ray.y)));

  vec2 pixel = fwidth(point);
  vec2 corner = abs(repeatAt(point + 2., 4.));
  float joint = grid(corner, pixel, .017);
  float rim = grid(repeatAt(point + 2.033, 4.), pixel, .007);
  float pins = grid(corner, pixel, .012) * (1. - smoothstep(.085, .2, max(corner.x, corner.y))) * close;

  // The avenues between the districts, with their curb 9 m from the middle.
  vec2 road = abs(repeatAt(point, ${DISTRICT_SIZE.toFixed(1)}));
  float street = min(road.x, road.y), along = max(road.x, road.y);
  // Their lamps, every 32 m on both sides but none in the crossing, and what the stone under the glass gives back of
  // them, of the sky and of the moon. The two nearest along the avenue are enough.
  float beside = repeatAt(along, 32.), next = beside - sign(beside) * 32., far = step(16., along);
  float shine = (lamp(beside, street - 9.) + lamp(beside, street + 9.)) * far
    + (lamp(next, street - 9.) + lamp(next, street + 9.)) * (1. - far * step(along, 32.));
  // Seen from the city they go up and down behind its edge with the hills, or not at all.
  vec2 whole = abs(point), here = abs(ground);
  float level = max(1. - smoothstep(${CITY + 12}., ${CITY + 60}., max(whole.x, whole.y)), step(${CITY}., max(here.x, here.y)));
  shine *= level;
  vec3 spill = max(sqrt(${vec3(OPEN)} + ${vec3(LAMP)} * shine) - .2, 0.);
  float most = max(max(spill.r, spill.g), spill.b);
  vec3 pool = spill * (spill + most) * (most * ${POOL[0] / 2} / (most * most + ${(POOL[1] ** 2).toFixed(4)}));
  vec3 stone = (pool * (.75 * steep + .55) + ${vec3(MOONLIT)}) * (1. - .6 * through) * (.9 - .18 * water) + ${vec3(STONE)}
    + pool * (pow(1. - steep, 4.) * (.45 * water + .48) * ${SHEEN});
  vec3 glass = stone + above;
  vec3 slab = glass * (1. - .85 * joint) + vec3(.15,.28,.38) * (.72 * rim);

  float curb = min(street - 9., (road.x + road.y - 20.7) * .70710678);
  float width = max(fwidth(curb), .0001);
  float neon = .41 * exp(-abs(curb) / .14) + .13 * exp(-abs(curb) / .58);
  float strip = stroke(curb, width, .019, 12.);
  float second = stroke(curb - .12, width, .006, 12.);
  float inlay = stroke(curb + .16, width, .036, 12.)
    * (1. - smoothstep(.23, .25, abs(fract(along / 4. + .5) - .5) * 4.)) * close;
  float middle = stroke(street, max(pixel.x, pixel.y), .09, 12.) * step(abs(repeatAt(along, 12.)), 3.) * step(12., along);
  vec3 lines = vec3(.17,.69,.95) * (neon + .68 * second)
    + vec3(.82,.97,1) * (strip + .66 * pins) + vec3(1,.74,.4) * (inlay + .8 * middle);
  lines *= level;

  float settled = smoothstep(0., 18., front - min(145., length(point - ground)));
  float power = light > 0. ? light : mix(.24, 1., settled);
  // The street's fog, and the haze before it.
  float away = length(direction.xz);
  float fog = max(smoothstep(${(FOG_BEGINS * DISTANCE).toFixed(1)}, ${(FOG_WHOLE * DISTANCE).toFixed(1)}, away),
    clamp((away - ${HAZE_BEGINS}.) / ${HAZE_THICK}., 0., ${HAZE_HIDES}));
  // The mist on the ground, evenly thick until there is the map that has its drifts.
  float drift = mix(.5, texture(wet, point / ${MIST_WIDE.toFixed(1)} + vec2(${WIND.join(', ')}) * max(t, 0.)).r, detail);
  float mist = 1. - exp(-${MIST_THICK} * min(${MIST_HIGH} / max(steep, .004), 60.) * smoothstep(${MIST_FLAT.join(', ')}, steep) * (drift * drift * .6 + .24));
  vec3 seen = mix(mix(glass, slab, power), pool * ${MIST_LIGHT} + (horizon + glow(0.)) * ${MIST_SKY}, mist) + lines * power * (1. - ${MIST_LINES} * mist);
  return mix(seen, horizon + glow(0.), fog);
}

void main() {
  vec3 ray = normalize(direction);
  color = vec4(light < 0. ? starlight(ray) : pavement(ray), 1.);
}
`;

// PlayerLocal's initial third-person view, before the world can supply the actual camera.
function startingCamera({ x, z, yaw }: Start) {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  return new Float32Array([
    cos, 0, -sin, 0,
    0, 1, 0, 0,
    sin, 0, cos, 0,
    x + .75 * cos + 6 * sin, 1.44, z - .75 * sin + 6 * cos, 1,
  ]);
}

function draw(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) return;
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? 'Loading shader');
  gl.useProgram(program);
  const uniform = (key: string) => gl.getUniformLocation(program, key);
  const t = uniform('t'), detail = uniform('detail'), front = uniform('front');
  const camera = uniform('camera'), lens = uniform('lens'), ground = uniform('ground');
  const initial = startingCamera(start);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const water = gl.createTexture(), ranges = gl.createTexture();
  gl.uniform1i(uniform('wet'), 1);
  gl.uniform1i(uniform('land'), 2);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  let radius = 16, last = performance.now(), starsAt = Infinity;
  // Without a graphics card the processor draws, and a moving picture would keep the world waiting for it.
  const card = gl.getExtension('WEBGL_debug_renderer_info');
  const software = /swiftshader|llvmpipe|software|basic render/i.test(gl.getParameter(card ? card.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const still = software || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const frame = () => {
    // Match the street on high-DPI phones while bounding the cost of the second canvas.
    const scale = Math.min(devicePixelRatio, 2, Math.sqrt(1920 * 1080 / (innerWidth * innerHeight)));
    const w = Math.floor(innerWidth * scale), h = Math.floor(innerHeight * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    // Keep the last street view steady through the fade, even if the block
    // takes the camera and moves it on its first frame.
    if (!world?.interiors.drawn) {
      const view = world?.frame && world.graphics.view;
      const { x, z } = world?.graphics.rig.position ?? start;
      const focal = view ? view.projectionMatrix.elements[5] : 1 / lensOf();
      gl.uniform2f(lens, focal * innerHeight / innerWidth, focal);
      gl.uniformMatrix4fv(camera, false, view ? view.matrixWorld.elements : initial);
      gl.uniform2f(ground, x, z);
    }

    const now = performance.now();
    const dt = Math.min(.05, (now - last) / 1000);
    last = now;
    gl.uniform1f(t, still ? -1 : now / 1000);
    gl.uniform1f(detail, Math.min(1, Math.max(0, (now - starsAt) / 260)));
    // Progress moves the front outwards. Once the neighbourhood is ready the far edge settles too.
    const target = 32 + 80 * progress() ** 1.5;
    if (still || finished) radius = 170;
    else if (now >= readyAt) radius = Math.min(170, radius + dt * 320);
    else radius += (target - radius) * Math.min(1, dt * 4);
    gl.uniform1f(front, radius);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, radius === 170 ? 2 : 2 + 48 * 48);
    if (now >= readyAt && radius === 170) finish(false);
    if (!still) animation = requestAnimationFrame(frame);
  };
  frame();
  if (still) window.addEventListener('resize', frame);
  void Promise.all([heaven, stretch]).then(([{ data, width, height, wet }, { data: seen, width: high, height: columns, begins, wide }]) => {
    if (finished) return;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, water);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, WET_SIDE, WET_SIDE, 0, gl.RED, gl.UNSIGNED_BYTE, wet);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, ranges);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, high, columns, 0, gl.RGBA, gl.UNSIGNED_BYTE, seen);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform2f(uniform('around'), begins, wide);
    gl.activeTexture(gl.TEXTURE0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.generateMipmap(gl.TEXTURE_2D);
    starsAt = still ? -Infinity : performance.now();
    if (still) frame();
  }).catch(error => console.warn(error));
  return {
    animated: !still,
    // An obstruction can bring the camera closer to the player on the first tick.
    align() {
      if (still) frame();
    },
    release() {
      window.removeEventListener('resize', frame);
      gl.deleteTexture(texture);
      gl.deleteTexture(water);
      gl.deleteTexture(ranges);
      gl.deleteProgram(program);
      canvas.width = canvas.height = 1;
    },
  };
}

const canvas = document.querySelector<HTMLCanvasElement>('#arrival')!;
const loader = document.getElementById('loader')!, bar = loader.querySelector<HTMLElement>('[role=progressbar]')!;
const message = document.getElementById('startup')!;
let world: typeof import('./main').world | undefined;
let animation = 0;
let readyAt = Infinity;
let finished = false;
let skies = 0;
let shader: ReturnType<typeof draw>;

// The world ticks and announces its position behind the overlay. Don't
// carry keyboard, mouse or touch input from loading into play.
canvas.style.pointerEvents = 'auto';
const guard = (event: KeyboardEvent) => {
  if (event.key !== 'Escape') event.stopImmediatePropagation();
};
window.addEventListener('keydown', guard, true);

/** After so long without a sign of anything one is offered a way out. */
const STUCK_MS = 12000;

function finish(failed: boolean) {
  if (finished) return;
  finished = true;
  clearInterval(watch);
  if (failed) {
    bar.remove();
    message.textContent = 'Lobby could not start. Check your connection and graphics support, then reload.';
  } else {
    document.body.classList.remove('loading');
    canvas.style.pointerEvents = 'none';
    window.removeEventListener('keydown', guard, true);
  }
  setTimeout(() => {
    if (!failed) loader.remove();
    cancelAnimationFrame(animation);
    canvas.remove();
    shader?.release();
  }, 460);
}

onProgress(() => {
  const share = progress();
  bar.ariaValueNow = String(Math.round(share * 100));
  bar.style.setProperty('--share', String(share));
  // Not in the place of the links below, which somebody may be about to press.
  if (!finished && !message.childElementCount) message.textContent = waitsFor();
});

// No response is different from a confirmed empty neighbourhood. Keep
// trying, with a way back to the existing plain-box mode if service is down.
// Somebody whose connection is slow is told nothing of the kind as long as anything arrives.
const watch = setInterval(() => {
  if (silence() < STUCK_MS) return;
  clearInterval(watch);
  message.textContent = world && !world.network.nodes().some(node => node.ready)
    ? 'Offline. Trying to reconnect… ' : 'This takes longer than usual. ';
  const retry = document.createElement('a');
  retry.href = location.href;
  retry.textContent = 'Retry';
  message.append(retry);
  const safe = new URL(location.href);
  if (!safe.searchParams.has('safemode')) {
    safe.searchParams.set('safemode', '');
    const link = document.createElement('a');
    link.href = safe.href;
    link.textContent = 'Open in safe mode';
    message.append(' · ', link);
  }
}, 500);

function ready() {
  readyAt = performance.now();
  came('node', 1);
  came('around', 1);
  // No extra clock or dependency on the loading canvas for reduced
  // motion, software graphics, or a failed or lost WebGL context.
  if (!shader?.animated) {
    finish(false);
    shader?.align();
  } else setTimeout(() => finish(false), 650);
}

window.addEventListener('lobby-failed', () => finish(true), { once: true });
try { shader = draw(canvas); } catch (error) { console.warn(error); }
countFiles();
void heaven.then(() => { skies++; came('land', skies / 2); });
void land.then(() => { skies++; came('land', skies / 2); });
void import('./main').then(module => {
  world = module.world;
  came('files', 1);
  const { arrival, network } = world;
  if (arrival.ready) return ready();
  const around = (percent: number) => {
    if (network.nodes().some(node => node.ready)) came('node', 1);
    came('around', percent / 100);
  };
  around(arrival.progress);
  network.on('ready', () => around(arrival.progress));
  arrival.on('progress', around);
  arrival.on('block', () => {
    // Avoid flashing the label for a quick load or replacing the retry links.
    setTimeout(() => {
      if (!finished && readyAt === Infinity && !message.querySelector('a')) message.textContent = 'Entering block…';
    }, 800);
  });
  arrival.on('ready', ready);
}).catch(error => {
  finish(true);
  console.error(error);
});
export {};
