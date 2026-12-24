// Start the bake alongside the world download. The two renderers upload the same pixels.
import { bakeSky, bakeView, type Horizon, type SkyPixels } from 'mv-engine/extras/world/sky';
import { parseStart } from 'mv-engine/extras/world/parseStart';
import SkyWorker from './skyWorker?worker&inline';

/** Where the page has one start. */
export const start = parseStart(new URLSearchParams(location.search).get('at')) ?? { x: 0, z: 0, yaw: 0 };

const workers: Worker[] = [];

export const sky = new Promise<SkyPixels>((resolve, reject) => {
  const { port1, port2 } = new MessageChannel();
  for (const port of [port1, port2]) {
    const worker = new SkyWorker();
    workers.push(worker);
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = reject;
    worker.postMessage({ start: port === port2 ? { x: start.x, z: start.z } : undefined, port }, [port]);
  }
}).then((sky) => {
  workers[0].terminate();
  // The one that has the country stays, and paints what is seen of it from elsewhere.
  const painter = workers[1];
  return { ...sky, look: (from) => new Promise<Horizon>((resolve, reject) => {
    painter.onmessage = ({ data }) => resolve(data);
    painter.onerror = reject;
    painter.postMessage(from);
  }) } satisfies SkyPixels;
}).catch(() => {
  for (const worker of workers) worker.terminate();
  return bakeSky(bakeView(start.x, start.z)); // The street still works where workers are disabled, or one of them fails.
});
