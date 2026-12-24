// A made-up crowd to measure drawing people by: a page opened with `?crowd=N` has N people walk and fly around
// where it starts, as if a node had introduced them, and shows how long its frames take. Without `?crowd=` it
// does nothing at all.
//
//   ?crowd=200             how many people
//   &crowdspread=150       the radius they are spread over, in metres (default 150)
//   &crowdavatars=near     custom avatars in rows (near, mixed, far) or on the usual paths (roam)
//   &crowdavatars=arrival  replay one peer's appearance arriving in stages
//   &crowdcast=bodies      humanoids and quadrupeds sharing one animation table
//   &crowdcast=anime       shared wardrobe and humanoid rig
//   &crowdquality=high     close meshes for the nearest eight (all in a near lineup of up to 32)
//   &crowdtris=5000        32 distinct animated meshes with a live triangle budget control
//   &crowdset=2            start at quartet 2 of the 32 designs (zero based)
//   &crowdrigs=live        use live rigs instead of baked poses for all visible avatar meshes
//   &crowddesigns=unique   vary the 32 designs so every wearer needs a distinct upload
//   &crowdmounts=same      has them ride round before the eye, all on the same mount (same) or each on another (each):
//                          with crowdavatars=near all of them within some 15 m, with far all beyond 26 m, with mixed half and half
//   &crowdahead=22         the middle of the nearer riders is that many metres off (default 8.4)
//   &crowdsimpler=5        has mounts go over to their simpler mesh so many metres off, and not at 22 (needs the riders above)
//   &crowdcast=ghosts      riders without a drawing of their own
//   &crowddraw=each        draws each ghost by its own meshes, as before ./ClientCrowd, to compare
//   &crowdfar=1            has them come as a node tells of the people out to the view distance, twice a second
//                          (../entities/PlayerFar), and not as peers
//
// The people are made up in the page: nothing of them goes over the network, and they never leave.

import * as THREE from 'three/webgpu';
import { compileAvatar, type Design } from '../extras/avatar/AvatarDesign';
import type { AvatarArrival } from '../extras/avatar/AvatarArrival';
import { System } from './System';
import type { WorldOptions } from '../World';
import { rearedEye } from '../extras/avatar/Mount';
import { compileMount, unpackMount, type MountDesign } from '../extras/avatar/MountDesign';

const params = new URLSearchParams(location.search);
const ARRIVAL = params.get('crowdavatars') === 'arrival';
const SWEEP = !ARRIVAL && params.has('crowdtris');
/** How many made-up people, or 0. */
export const BENCH_PEOPLE = ARRIVAL ? 1 : SWEEP ? 32 : Math.max(0, Math.min(5000, Math.floor(Number(params.get('crowd')) || 0)));
const SPREAD = Math.max(5, Number(params.get('crowdspread')) || 150);
/** Whether they come as people out to the view distance, and not as peers. */
const FAR = !ARRIVAL && !SWEEP && params.has('crowdfar');
/** Whether they ride: all on the same mount, or no two on the same. */
const MOUNTS = ARRIVAL || SWEEP || FAR ? undefined : (['same', 'each'] as const).find((which) => which === params.get('crowdmounts'));
const AVATARS = ARRIVAL || SWEEP ? 'near' : FAR ? null : params.get('crowdavatars') ?? (MOUNTS ? 'near' : null);
const AHEAD = Math.max(1, Number(params.get('crowdahead')) || 8.4);
const SIMPLER = Number(params.get('crowdsimpler')) || 0;
const GHOSTS = !!MOUNTS && params.get('crowdcast') === 'ghosts';
const BODIES = !SWEEP && params.get('crowdcast') === 'bodies';
const ANIME = !SWEEP && params.get('crowdcast') === 'anime';
const SET = Math.max(0, Math.min(7, Math.floor(Number(params.get('crowdset')) || 0)));
const SHOWCASE = !MOUNTS && (ANIME || BODIES) && AVATARS === 'near' && BENCH_PEOPLE <= 32;
const CLOSE = !MOUNTS && AVATARS === 'near' && BENCH_PEOPLE <= 4;
const UNIQUE = params.get('crowddesigns') === 'unique';
const FORMATION = !MOUNTS && (AVATARS === 'near' || AVATARS === 'mixed' || AVATARS === 'far');
/** How often a node tells of those, in milliseconds (`Crowd::EVERY_MS` in shared/proto). */
const FAR_INTERVAL = 500;
/** How often each of them sends a pose, in milliseconds, as a peer does. */
const INTERVAL = 100;
/** How often the numbers on the screen are new, in seconds. */
const REFRESH = 0.5;

interface Walker {
  peer: string;
  center: THREE.Vector2;
  radius: number;
  speed: number;
  angle: number;
  height: number;
  climb: number;
  sent: number;
  facing: number;
  /** Where they ride, if they do. */
  ride?: Ride;
}

/** Round and round about a point: how far from it, how fast, where from, and how far their front turns in from their way and comes up at most. */
interface Ride { x: number; z: number; radius: number; speed: number; angle: number; slide: number; rear: number; design: MountDesign }

const pose = new Float32Array(29);
const turn = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

/** A random hex string of `length` characters, from `random`. */
const hex = (random: () => number, length: number) =>
  Array.from({ length }, () => Math.floor(random() * 16).toString(16)).join('');

// Space the rows in the picture, then put each person along that ray. This keeps even
// the corners in view and on the requested side of the real 22 m detail threshold.
function formation(camera: THREE.PerspectiveCamera, count: number) {
  const halfHeight = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const halfWidth = halfHeight * camera.aspect;
  if (ARRIVAL) {
    const portrait = camera.aspect < 1;
    const depth = Math.max((portrait ? 1.85 : 1.39) / halfHeight, 0.8 / halfWidth);
    return {
      pitch: 0,
      position: () => new THREE.Vector3(0, camera.position.y - (portrait ? 1.16 : 1), -depth),
    };
  }
  if (CLOSE && BODIES) {
    const depth = Math.max(1.45 / halfHeight, count * 0.9 / halfWidth);
    return {
      pitch: -Math.atan(0.2 / depth),
      position: (i: number) => new THREE.Vector3((i - (count - 1) / 2) * 1.57, 0, -depth),
    };
  }
  if (CLOSE) {
    const depth = Math.max(1.28 / halfHeight, count * 0.78 / halfWidth);
    return {
      pitch: 0,
      position(i: number) {
        const x = (i - (count - 1) / 2) * 1.16 + (camera.aspect > 1.3 ? 0.60 : 0);
        return new THREE.Vector3(x, camera.position.y - 1, -depth);
      },
    };
  }
  const pitch = Math.atan(halfHeight * 0.64);
  const rows = Math.max(1, Math.round(Math.sqrt(count / (1.8 * camera.aspect))));
  const near = Math.min(20.5, Math.max(10, rows * 3.3));
  const far = Math.max(26, rows * 4.2);
  return {
    pitch,
    position(i: number) {
      const row = Math.floor(i * rows / count);
      const first = Math.ceil(row * count / rows);
      const columns = Math.ceil((row + 1) * count / rows) - first;
      // Leave the space occupied by the comparison controls clear in the top row.
      const inset = (SHOWCASE || (SWEEP && window.innerHeight < 800)) && row === rows - 1 && camera.aspect > 1 ? Math.min(0.65, 560 / window.innerWidth) : 0;
      const x = ((i - first + 0.5) / columns * (1.72 - inset) - 0.86 + inset) * halfWidth;
      const y = ((row + 0.5) / rows * 1.12 - 0.64) * halfHeight;
      const sprite = AVATARS === 'far' || (AVATARS === 'mixed' && i >= count / 2);
      // Aim at mid-body, one metre above the feet.
      const pos = new THREE.Vector3(x, y, -1).applyAxisAngle(new THREE.Vector3(1, 0, 0), pitch);
      pos.setLength(sprite ? far : near);
      pos.y += camera.position.y - 1;
      return pos;
    },
  };
}

/**
 * The rides of the bench, on rings before the eye: four lanes from 3 to 14 m off and four from 26 to 62 m. In each lane
 * they are evenly apart and equally fast, and go in and out a little. One in eight slides now and then, one in eight has the front wheel up now and then,
 * and one in sixteen stands.
 */
function rides(count: number, designs: readonly MountDesign[]): Ride[] {
  const RINGS = { near: { ahead: AHEAD, wide: 5.4 }, far: { ahead: 44, wide: 18 } };
  const group = (i: number) => (AVATARS === 'far' || (AVATARS === 'mixed' && i % 2) ? 'far' : 'near');
  const placed = { near: 0, far: 0 }, all = { near: 0, far: 0 };
  for (let i = 0; i < count; i++) all[group(i)]++;
  return Array.from({ length: count }, (_, i) => {
    const which = group(i), { ahead, wide } = RINGS[which], n = placed[which]++;
    const lanes = [1, 0.78, 0.56, 0.34], whole = lanes.reduce((sum, lane) => sum + lane, 0);
    let lane = 0, first = 0, size = Math.round((all[which] * lanes[0]) / whole);
    while (n >= first + size && lane < lanes.length - 1) {
      first += size;
      lane++;
      size = lane === lanes.length - 1 ? all[which] - first : Math.round((all[which] * lanes[lane]) / whole);
    }
    const radius = wide * lanes[lane];
    return {
      x: 0, z: -ahead, radius, speed: i % 16 === 7 ? 0 : Math.min(17, Math.sqrt(13 * radius)), angle: ((n - first) / Math.max(1, size)) * Math.PI * 2 + lane,
      slide: i % 8 === 3 ? 0.6 : 0, rear: i % 8 === 5 ? 0.6 : 0, design: designs[i % designs.length],
    };
  });
}

function choices(key: string, options: string[], current: string): HTMLElement {
  const nav = document.createElement('nav');
  const labels: Record<string, string> = {
    crowd: 'Crowd size', crowdavatars: 'Avatar layout', crowdrigs: 'Animation', crowddesigns: 'Designs',
    crowdtris: 'Triangles per avatar', crowdquality: 'Mesh detail', crowdcast: 'Cast', outfit: 'Outfit', crowdmounts: 'Mounts',
  };
  nav.setAttribute('aria-label', labels[key]);
  for (const option of options) {
    const url = new URL(location.href);
    url.searchParams.set(key, option);
    if (key === 'crowd' || key === 'crowdavatars') url.searchParams.delete('crowdset');
    if (option === 'anime') url.searchParams.set('crowdquality', 'high');
    if (option === 'roam' && !params.has('crowdspread')) url.searchParams.set('crowdspread', '28');
    const link = document.createElement('a');
    link.href = url.href;
    link.textContent = option;
    if (option === current) link.setAttribute('aria-current', 'true');
    nav.append(link);
  }
  return nav;
}

export class ClientCrowdBench extends System {
  readonly #walkers: Walker[] = [];
  #arrival?: AvatarArrival;
  #panel: HTMLElement | null = null;
  #stats?: HTMLElement;
  #drawings?: Design[];
  #rides?: Ride[];
  #angle = 0;
  #outfit = 'varied';
  #triangles = 0;
  #last = 0;
  #warm = 0;
  readonly #times: number[] = [];
  #frames = 0;
  #since = 0;
  #busy = 0;
  #gpu = 0;
  #gpuFrames = 0;

  async init(_options: WorldOptions): Promise<void> {
    if (!BENCH_PEOPLE) return;
    if (ARRIVAL) {
      const { AvatarArrival } = await import('../extras/avatar/AvatarArrival');
      this.#arrival = new AvatarArrival(this.world.crowd);
      return;
    }
    this.#panel = document.createElement('pre');
    Object.assign(this.#panel.style, {
      position: 'fixed', left: '8px', top: '8px', zIndex: '1000', margin: '0', padding: '8px 10px',
      font: '12px/1.4 ui-monospace, monospace', color: '#cfe', background: AVATARS ? '' : 'rgba(0, 4, 16, 0.72)',
      borderRadius: '6px', pointerEvents: 'none', whiteSpace: 'pre',
    });
    this.#stats = document.createElement('span');
    this.#stats.textContent = `crowd of ${BENCH_PEOPLE}: starting`;
    this.#panel.append(this.#stats);
    if (SWEEP) {
      const { budgets, stressDesign } = await import('../extras/avatar/AvatarStress');
      const { crowd } = this.world;
      this.#panel.id = 'avatar-bench';
      this.#stats.style.display = 'block';
      this.#stats.style.minHeight = '5lh';
      const initial = Number(params.get('crowdtris'));
      this.#triangles = budgets.includes(initial) ? initial : 5000;
      const levels = choices('crowdtris', budgets.map(String), String(this.#triangles));
      const rigs = choices('crowdrigs', ['hybrid', 'live'], crowd.liveOnly ? 'live' : 'hybrid');
      rigs.style.gridTemplateColumns = 'repeat(2, 1fr)';
      const draw = (budget: number) => {
        crowd.resizeBatches(budget);
        this.#triangles = budget;
        this.#drawings = Array.from({ length: BENCH_PEOPLE }, (_, i) => {
          const design = stressDesign(i, budget);
          const walker = this.#walkers[i];
          if (walker) this.world.entities.people.get(walker.peer)!.avatar.wear(design);
          return design;
        });
        this.#times.length = this.#last = this.#warm = 0;
        this.#stats!.textContent = `32 unique · ${budget.toLocaleString()} tri each\nWarming up…`;
      };
      draw(this.#triangles);
      levels.querySelectorAll('a').forEach((link, i) => {
        const n = budgets[i];
        link.textContent = n >= 1000 ? n / 1000 + 'k' : String(n);
        link.onclick = event => {
          event.preventDefault();
          if (n === this.#triangles) return;
          levels.querySelector('[aria-current]')?.removeAttribute('aria-current');
          link.setAttribute('aria-current', 'true');
          history.replaceState(history.state, '', link.href);
          for (const rig of rigs.querySelectorAll('a')) {
            const url = new URL(rig.href);
            url.searchParams.set('crowdtris', String(n));
            rig.href = url.href;
          }
          draw(n);
        };
      });
      this.#panel.append(levels, rigs);
    } else if (AVATARS) {
      const { crowd } = this.world;
      if (MOUNTS) {
        const { mountSample } = await import('../extras/avatar/MountSamples');
        // Every one is unpacked for itself, as those that peers tell of are.
        const codes = Array.from({ length: MOUNTS === 'each' ? BENCH_PEOPLE : 1 }, (_, i) => compileMount(mountSample(i)).code);
        this.#rides = rides(BENCH_PEOPLE, Array.from({ length: BENCH_PEOPLE }, (_, i) => unpackMount(codes[i % codes.length])!));
        if (SIMPLER) crowd.mounts.far = SIMPLER;
      }
      const anime = ANIME ? await import('../extras/avatar/AvatarAnime') : null;
      if (anime) {
        const { look, small, detailed, outfits } = anime;
        crowd.high = params.get('crowdquality') !== 'standard';
        crowd.showcase = SHOWCASE;
        const outfit = outfits.find(name => name === params.get('outfit'));
        if (outfit) this.#outfit = outfit;
        const templates = Array.from({ length: 32 }, (_, i) => () => detailed(look(i, outfit)));
        this.#drawings = Array.from({ length: UNIQUE ? BENCH_PEOPLE : 32 }, (_, i) => {
          const recipe = look(i, outfit);
          const design = small(recipe);
          const template = i % templates.length;
          crowd.detail.recipes.set(design, { template, coat: recipe.coat, build: templates[template] });
          return design;
        });
      } else if (GHOSTS) {
        this.#drawings = undefined;
      } else if (BODIES) {
        const { bodySample } = await import('../extras/avatar/AvatarBodies');
        this.#drawings = Array.from({ length: UNIQUE ? BENCH_PEOPLE : 32 }, (_, i) => compileAvatar(bodySample(i)));
      } else {
        const { samples, variant } = await import('../extras/avatar/AvatarSamples');
        this.#drawings = UNIQUE
          ? Array.from({ length: BENCH_PEOPLE }, (_, i) => compileAvatar(variant(i)))
          : samples.map(compileAvatar);
      }
      this.#panel.id = 'avatar-bench';
      const compare = document.createElement('div');
      compare.append(
        choices('crowdrigs', ['hybrid', 'live'], this.world.crowd.liveOnly ? 'live' : 'hybrid'),
        choices('crowddesigns', ['shared', 'unique'], UNIQUE ? 'unique' : 'shared'),
      );
      const cast = choices('crowdcast', ['classic', 'bodies', 'anime'], BODIES ? 'bodies' : ANIME ? 'anime' : 'classic');
      const sets = document.createElement('nav');
      sets.setAttribute('aria-label', 'Avatar groups');
      sets.style.gridTemplateColumns = '1fr 1fr';
      if (BODIES && FORMATION) {
        const turn = document.createElement('a');
        turn.href = location.href;
        turn.textContent = 'Turn';
        turn.onclick = event => {
          event.preventDefault();
          this.#angle = (this.#angle + 1) % 3;
          turn.textContent = ['Turn', 'Front', 'Angle'][this.#angle];
        };
        cast.append(turn);
      } else cast.style.gridTemplateColumns = 'repeat(3, 1fr)';
      for (const step of [-1, 1]) {
        const link = document.createElement('a');
        const set = CLOSE ? (SET + step + 8) % 8 : step === 1 ? 0 : 7;
        const url = new URL(location.href);
        url.searchParams.set('crowd', '4');
        url.searchParams.set('crowdset', String(set));
        url.searchParams.set('crowdavatars', 'near');
        url.searchParams.set('crowddesigns', 'shared');
        link.href = url.href;
        link.textContent = step < 0 ? '‹ ' + (4 * set + 1) + '–' + (4 * set + 4) : (4 * set + 1) + '–' + (4 * set + 4) + ' ›';
        sets.append(link);
      }
      this.#panel.append(
        choices('crowd', ['32', '50', '100', '250', '500', '1000', '2500', '5000'], String(BENCH_PEOPLE)),
        choices('crowdavatars', MOUNTS ? ['near', 'mixed', 'far'] : ['near', 'mixed', 'far', 'roam'], AVATARS),
        choices('crowdmounts', ['none', 'same', 'each'], MOUNTS ?? 'none'),
        compare, cast, sets,
      );
      if (anime) {
        const quality = choices('crowdquality', ['standard', 'high'], crowd.high ? 'high' : 'standard');
        for (const link of quality.querySelectorAll('a')) {
          link.onclick = event => {
            event.preventDefault();
            crowd.high = link.textContent === 'high';
            quality.querySelector('[aria-current]')?.removeAttribute('aria-current');
            link.setAttribute('aria-current', 'true');
            const url = new URL(location.href);
            url.searchParams.set('crowdquality', link.textContent!);
            history.replaceState(history.state, '', url);
            for (const a of this.#panel!.querySelectorAll('a')) {
              if (a.parentElement === quality) continue;
              const next = new URL(a.href);
              next.searchParams.set('crowdquality', link.textContent!);
              a.href = next.href;
            }
          };
        }
        const wardrobe = choices('outfit', [...anime.outfits], this.#outfit);
        const reset = document.createElement('a');
        const url = new URL(location.href);
        url.searchParams.delete('outfit');
        reset.href = url.href;
        reset.textContent = 'varied';
        if (this.#outfit === 'varied') reset.setAttribute('aria-current', 'true');
        reset.style.gridColumn = 'span 2';
        quality.append(reset);
        this.#panel.append(quality, wardrobe);
      }
    }
    document.body.append(this.#panel);
  }

  start(): void {
    if (!BENCH_PEOPLE) return;
    const { world } = this;
    // For whoever measures from the browser's console or a script.
    Object.assign(globalThis, { crowdBenchWorld: world });
    // How long the page's own work in a frame takes, drawing included: everything but waiting for the screen.
    const tick = world.tick.bind(world);
    (world as { tick: (time: number) => void }).tick = (time: number) => {
      const begun = performance.now();
      tick(time);
      this.#busy += performance.now() - begun;
    };
    let state = 9001;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    const { x, z } = world.graphics.rig.position;
    const grid = FORMATION ? formation(world.graphics.camera, BENCH_PEOPLE) : null;
    if (grid || MOUNTS) {
      world.entities.player.distance = 0;
      world.entities.player.face(0, grid ? grid.pitch : AVATARS === 'far' ? 0 : -0.06);
    }
    for (let i = 0; i < BENCH_PEOPLE; i++) {
      // Evenly over the disc, so most are far off, as in a city.
      const r = Math.sqrt(random()) * SPREAD, a = random() * Math.PI * 2;
      const walker: Walker = {
        peer: `b${i.toString(16).padStart(7, '0')}${hex(random, 24)}`,
        center: new THREE.Vector2(x + Math.cos(a) * r, z + Math.sin(a) * r),
        radius: 2 + random() * 10,
        speed: (0.6 + random() * 3.5) * (random() < 0.5 ? -1 : 1),
        angle: random() * Math.PI * 2,
        height: random() < 0.25 ? 1 + random() * 12 : 0,
        climb: random() * Math.PI * 2,
        sent: -Infinity,
        facing: BODIES && i % 4 === 1 ? 0.92 : 0,
      };
      if (grid) {
        const pos = grid.position(i);
        walker.center.set(x + pos.x, z + pos.z);
        walker.height = pos.y;
        if (CLOSE || SHOWCASE) walker.angle = Math.atan2(-pos.x, -pos.z);
        walker.radius = CLOSE || SHOWCASE ? 0 : 0.09;
        walker.speed = CLOSE || SHOWCASE ? 0 : 0.11;
      }
      this.#walkers.push(walker);
      if (!FAR) world.entities.peerJoined(walker.peer, hex(random, 64));
      if (this.#arrival) this.#arrival.start(world.entities.people.get(walker.peer)!.avatar);
      if (this.#drawings) {
        const drawing = this.#drawings[(i + (CLOSE && !UNIQUE ? SET * 4 : 0)) % this.#drawings.length];
        world.entities.people.get(walker.peer)!.avatar.wear(drawing);
      }
      const ride = this.#rides?.[i];
      if (ride) {
        ride.x += x;
        ride.z += z;
        walker.ride = ride;
        world.mounts.put(world.entities.people.get(walker.peer)!.avatar, ride.design);
      }
    }
  }

  #told = -Infinity;

  update(delta: number): void {
    if (!BENCH_PEOPLE) return;
    if (this.#arrival && this.world.arrival.ready) this.#arrival.update(delta);
    const now = performance.now();
    if (FAR) {
      for (const walker of this.#walkers) walker.angle += (walker.speed / walker.radius) * delta;
      if (now - this.#told < FAR_INTERVAL) return;
      this.#told = now;
      const people = this.#walkers.map(({ center, radius, angle, speed, height, climb }, id) => {
        const y = height ? height + Math.sin(now / 1500 + climb) * 0.8 : 0;
        return {
          id,
          position: [center.x + Math.cos(angle) * radius, y, center.y + Math.sin(angle) * radius] as const,
          velocity: [-Math.sin(angle) * speed, 0, Math.cos(angle) * speed] as const,
          hue: [(id * 47) % 256, (id * 101 + 60) % 256] as const,
        };
      });
      this.world.entities.crowd(true, people);
      return;
    }
    for (const walker of this.#walkers) {
      if (walker.ride) {
        if (now - walker.sent < INTERVAL) continue;
        walker.sent = now;
        this.#rode(walker.ride, now / 1000);
        this.world.entities.peerPose(walker.peer, pose.slice(), now, INTERVAL);
        continue;
      }
      if (walker.radius) walker.angle += (walker.speed / walker.radius) * delta;
      if (now - walker.sent < INTERVAL) continue;
      walker.sent = now;
      const { center, radius, angle, speed } = walker;
      const y = walker.height ? walker.height + Math.sin(now / 1500 + walker.climb) * (CLOSE ? 0 : FORMATION ? 0.07 : 0.8) : 0;
      pose[0] = center.x + Math.cos(angle) * radius;
      pose[1] = y;
      pose[2] = center.y + Math.sin(angle) * radius;
      // Along the circle, the way it goes round.
      const vx = -Math.sin(angle) * speed, vz = Math.cos(angle) * speed;
      pose[3] = vx;
      pose[4] = 0;
      pose[5] = vz;
      pose[6] = pose[0];
      pose[7] = y + 1.6;
      pose[8] = pose[2];
      const yaw = FORMATION ? Math.PI + (radius ? 0.3 * Math.sin(angle) : angle) : Math.atan2(-vx, -vz);
      const offset = this.#angle === 1 ? Math.PI / 2 : this.#angle === 2 ? 0 : walker.facing;
      turn.setFromAxisAngle(UP, FORMATION ? yaw + offset : yaw);
      turn.toArray(pose, 9);
      pose[13] = 0;
      pose[21] = 0;
      this.world.entities.peerPose(walker.peer, pose.slice(), now, INTERVAL);
    }
  }

  /** Has `pose` be that of somebody `t` seconds into `ride`. */
  #rode({ x, z, radius, speed, angle, slide, rear, design }: Ride, t: number): void {
    const at = angle + (speed / radius) * t, sin = Math.sin(at), cos = Math.cos(at), moves = speed ? 0.09 : 0;
    // Nobody rides as evenly as on rails. Their lean, and with it how they sit, changes all the time.
    const beat = 2.3, phase = t * beat + angle * 5, r = radius * (1 + moves * Math.sin(phase)), out = radius * moves * beat * Math.cos(phase);
    const now = Math.max(0, Math.min(1, 2 * Math.sin(t * 0.9 + angle * 3)));
    pose.fill(0);
    pose[0] = x + cos * r;
    pose[2] = z + sin * r;
    const vx = (pose[3] = cos * out - sin * speed), vz = (pose[5] = sin * out + cos * speed);
    // Their front along their way, or turned in from it by `slide`.
    const yaw = (speed ? Math.atan2(-vx, -vz) : Math.PI - at) - slide * now, [height, behind] = rearedEye(design, rear * now);
    pose[6] = pose[0] + Math.sin(yaw) * behind;
    pose[7] = height;
    pose[8] = pose[2] + Math.cos(yaw) * behind;
    turn.setFromAxisAngle(UP, yaw).toArray(pose, 9);
  }

  postTick(): void {
    if (!this.#stats) return;
    if (SWEEP || MOUNTS) {
      if (SWEEP && !this.world.arrival.ready) return;
      // Leave mesh construction, upload and shader compilation out of steady-state timing.
      const now = performance.now();
      if (!this.#warm) this.#warm = now + 1500;
      if (now < this.#warm || !this.#last) {
        this.#last = now;
        this.#since = this.world.time;
        this.#frames = this.#busy = this.#gpu = this.#gpuFrames = 0;
        return;
      }
      this.#times.push(now - this.#last);
      this.#last = now;
    }
    this.#frames += 1;
    const elapsed = this.world.time - this.#since;
    if (elapsed < REFRESH) return;
    const { graphics, crowd } = this.world;
    const renderer = graphics.renderer;
    void renderer.resolveTimestampsAsync?.('render').then((ms) => {
      if (typeof ms === 'number' && ms > 0) {
        this.#gpu += ms;
        this.#gpuFrames += 1;
      }
    }).catch(() => {});
    const fps = (this.#frames / elapsed).toFixed(0);
    const cpu = (this.#busy / this.#frames).toFixed(2) + ' ms';
    const gpu = this.#gpuFrames ? (this.#gpu / this.#gpuFrames).toFixed(2) + ' ms' : 'not measured';
    const { drawCalls, triangles } = renderer.info.render;
    const lines = [];
    // Of the last three seconds: how long a frame takes, and how long the longest one in twenty takes at least.
    const samples = this.#times;
    let ms = 0, first = samples.length;
    while (first > 0 && ms < 3000) ms += samples[--first];
    samples.splice(0, first);
    const p95 = samples.slice().sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1] ?? 0;
    if (MOUNTS) {
      const { live, baked } = crowd.counts, { mounts } = crowd as { mounts?: typeof crowd.mounts };
      lines.push(
        `frame ${(ms / samples.length).toFixed(1)} ms · p95 ${p95.toFixed(1)} ms · ${fps} FPS`,
        `CPU ${cpu} · GPU ${gpu} · ${graphics.backend}`,
        `${drawCalls} draws · ${triangles.toLocaleString()} triangles`,
        `${live} live · ${baked} together · of ${BENCH_PEOPLE} riders`,
        mounts ? `${BENCH_PEOPLE - mounts.counts.mounts} mounts live or unseen · ${mounts.counts.mounts} together, ${mounts.counts.far} simpler` : 'mounts each by their own mesh',
      );
    } else if (SWEEP) {
      const { live, baked, sprites } = crowd.counts;
      lines.push(
        `${(1000 * samples.length / ms).toFixed(1)} FPS · p95 ${p95.toFixed(1)} ms · ${graphics.backend}`,
        `CPU ${cpu} · GPU ${gpu}`,
        `32 unique · ${this.#triangles.toLocaleString()} tri each`,
        `${live} live · ${baked} baked · ${sprites} sprites`,
        `${drawCalls} draws · ${triangles.toLocaleString()} scene tri`,
      );
    } else if (AVATARS) {
      const { live, baked, sprites } = crowd.counts;
      lines.push(
        `${fps} FPS · ${BENCH_PEOPLE} avatars · ${graphics.backend}`,
        `CPU ${cpu} · GPU ${gpu}`,
        `${drawCalls} draws · ${triangles} triangles`,
        `${live} live · ${baked} baked · ${sprites} sprites`,
      );
      if (ANIME) lines.push(`${crowd.detail.count} high detail · ${this.#outfit}`);
    } else {
      lines.push(
        `crowd of ${BENCH_PEOPLE} over ${SPREAD} m${FAR ? ' told of by a node' : ''}, drawn ${crowd.crowd ? 'together' : 'each by its own meshes'}`,
        `fps        ${fps}`,
        `cpu/frame  ${cpu}`,
        `gpu/frame  ${gpu}`,
        `draws      ${drawCalls}`,
        `triangles  ${triangles}`,
      );
      if (crowd.crowd) lines.push(`levels     ${crowd.crowd.drawn.join(' / ')} (near to far)`);
    }
    this.#stats.textContent = lines.join('\n');
    this.#frames = 0;
    this.#since = this.world.time;
    this.#busy = 0;
    this.#gpu = 0;
    this.#gpuFrames = 0;
  }

  destroy(): void {
    this.#arrival?.destroy();
    this.#panel?.remove();
  }
}

declare module '../World' {
  interface Systems {
    crowdBench: ClientCrowdBench;
  }
}
