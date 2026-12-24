// Two of these bake side by side: one the sky, and the other the country before it, of which it stays to paint the
// horizon anew as one goes on. What goes wrong has to be thrown right here: a promise that fails in a worker never reaches the page.
import { bakeHeaven, bakeHorizon, bakeStretch, bakeView } from 'mv-engine/extras/world/sky';
import type { From } from 'mv-engine/extras/world/land';

/** What the worker of the country is told: where one starts, and what the loading screen has in view (`bakeStretch`). */
export interface Outlook { x: number; z: number; middle: number; wide: number }

onmessage = ({ data }: MessageEvent<{ outlook?: Outlook }>) => {
  if (!('outlook' in data)) {
    const heaven = bakeHeaven();
    return postMessage(heaven, { transfer: [heaven.data.buffer, heaven.wet.buffer] });
  }
  const { x, z, middle, wide } = data.outlook!;
  // The heights are copied: the painter goes on with them.
  const { painter, from, country, horizon } = bakeView(x, z);
  postMessage({ country, horizon }, { transfer: [country.broad.buffer, country.ranges.buffer, country.shown.buffer, horizon.data.buffer] });
  // The world waits for that alone, so this comes after it.
  const stretch = bakeStretch(painter, from, middle, wide);
  postMessage(stretch, { transfer: [stretch.data.buffer] });
  onmessage = ({ data }: MessageEvent<From>) => {
    const horizon = bakeHorizon(painter, data);
    postMessage(horizon, { transfer: [horizon.data.buffer] });
  };
};
