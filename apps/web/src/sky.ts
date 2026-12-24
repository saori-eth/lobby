// Start the bake alongside the world download. The two renderers upload the same pixels.
import { bakeHeaven, bakeStretch, bakeView, type Heaven, type Horizon, type SkyPixels, type Stretch } from 'mv-engine/extras/world/sky';
import { parseStart } from 'mv-engine/extras/world/parseStart';
import SkyWorker from './skyWorker?worker&inline';
import type { Outlook } from './skyWorker';

/** Where the page has one start. */
export const start = parseStart(new URLSearchParams(location.search).get('at')) ?? { x: 0, z: 0, yaw: 0 };

/** What the lens has in view, up and down, as the tangent of half of it: more on a screen that is upright. */
export const lens = () => Math.tan((innerWidth < innerHeight ? 44 : 35) * Math.PI / 180);

// Enough for the screen however it is held, and a little more on both sides.
const longest = Math.max(innerWidth / innerHeight, innerHeight / innerWidth) || 1;
const outlook: Outlook = { x: start.x, z: start.z, middle: Math.atan2(-Math.cos(start.yaw), -Math.sin(start.yaw)), wide: 2 * Math.atan(0.7 * longest) + 0.2 };

type Land = Pick<SkyPixels, 'country' | 'horizon' | 'look'>;

/** What a worker says next. */
const answer = <T>(worker: Worker) => new Promise<T>((resolve, reject) => {
  worker.onmessage = ({ data }) => resolve(data);
  worker.onerror = reject;
});

/** Has a worker of its own bake the sky. */
async function bakeAside(): Promise<Heaven> {
  const worker = new SkyWorker();
  worker.postMessage({});
  return answer<Heaven>(worker).finally(() => worker.terminate());
}

/** Has another one make the country, and paint what the loading screen shows of it. */
async function raiseAside(): Promise<{ land: Land; stretch: Promise<Stretch> }> {
  const worker = new SkyWorker();
  worker.postMessage({ outlook });
  const land = await answer<Land>(worker), stretch = answer<Stretch>(worker);
  // It stays, and paints what is seen of the country from elsewhere, once it is done with that.
  return { stretch, land: { ...land, look: (from) => stretch.then(() => {
    worker.postMessage(from);
    return answer<Horizon>(worker);
  }) } };
}

// The street still works where workers are disabled, or one of them fails: then the page bakes it.
let own: ReturnType<typeof bakeView> | undefined;
const view = () => (own ??= bakeView(start.x, start.z));
const aside = raiseAside();

/** The sky, and what stands before it. Each comes as soon as it is there. The world has no need of the last, which is for the loading screen. */
export const heaven = bakeAside().catch(() => bakeHeaven());
export const land = aside.then(({ land }) => land).catch((): Land => ({ country: view().country, horizon: view().horizon }));
export const stretch = aside.then(({ stretch }) => stretch).catch(() => bakeStretch(view().painter, view().from, outlook.middle, outlook.wide));

/** All that the world needs. */
export const sky: Promise<SkyPixels> = Promise.all([heaven, land]).then(([heaven, land]) => ({ ...heaven, ...land }));
