// Two of these bake side by side: one the country, which it hands to the other through `port`, and that one the sky, which
// it puts behind what is seen of it. The first stays, and paints the horizon anew as one goes on. What goes wrong has to be thrown right here: a promise that fails in a worker never reaches the page.
import { bakeHorizon, bakeOpenSky, bakeSky, bakeView } from 'mv-engine/extras/world/sky';
import type { From } from 'mv-engine/extras/world/land';

onmessage = ({ data: { start, port } }: MessageEvent<{ start?: { x: number; z: number }; port: MessagePort }>) => {
  if (start) {
    // The heights are copied: the painter goes on with them.
    const { painter, ...view } = bakeView(start.x, start.z);
    port.postMessage(view, [view.country.broad.buffer, view.country.ranges.buffer, view.country.shown.buffer, view.land.pixels.buffer, view.horizon.data.buffer]);
    onmessage = ({ data }: MessageEvent<From>) => {
      const horizon = bakeHorizon(painter, data);
      postMessage(horizon, { transfer: [horizon.data.buffer] });
    };
    return;
  }
  const open = bakeOpenSky();
  // It keeps what comes before this.
  port.onmessage = ({ data }: MessageEvent<Parameters<typeof bakeSky>[0]>) => {
    const { country, horizon, ...sky } = bakeSky(data, open);
    postMessage({ ...sky, country, horizon }, { transfer: [sky.data.buffer, sky.opening.buffer, sky.wet.buffer, horizon.data.buffer, country.high.buffer, country.broad.buffer, country.ranges.buffer, country.shown.buffer] });
  };
};
