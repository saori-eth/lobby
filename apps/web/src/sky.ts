// Start the bake alongside the world download. The two renderers upload the same pixels.
import { bakeSky, type SkyPixels } from 'mv-engine/extras/world/sky';
import SkyWorker from './skyWorker?worker&inline';

export const sky = new Promise<SkyPixels>((resolve, reject) => {
  const { port1, port2 } = new MessageChannel(), workers = [port1, port2].map((port, i) => {
    const worker = new SkyWorker();
    worker.onmessage = ({ data }) => {
      stop();
      resolve(data);
    };
    worker.onerror = () => {
      stop();
      reject();
    };
    worker.postMessage({ mountains: i > 0, port }, [port]);
    return worker;
  });
  const stop = () => workers.forEach((worker) => worker.terminate());
}).catch(() => bakeSky()); // The street still works where workers are disabled.
