// Start the bake alongside the world download. The two renderers upload the same pixels.
import { bakeSky, type SkyPixels } from 'mv-engine/extras/world/sky';
import SkyWorker from './skyWorker?worker&inline';

const workers: Worker[] = [];

export const sky = new Promise<SkyPixels>((resolve, reject) => {
  const { port1, port2 } = new MessageChannel();
  for (const port of [port1, port2]) {
    const worker = new SkyWorker();
    workers.push(worker);
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = reject;
    worker.postMessage({ mountains: port === port2, port }, [port]);
  }
}).finally(() => { for (const worker of workers) worker.terminate(); })
  .catch(() => bakeSky()); // The street still works where workers are disabled, or one of them fails.
