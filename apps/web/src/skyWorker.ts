// Two of these bake side by side: one the mountains, which it hands to the other through `port`, and that one the sky, which
// it puts behind them. What goes wrong has to be thrown right here: a promise that fails in a worker never reaches the page.
import { bakeMountains, bakeOpenSky, bakeSky } from 'mv-engine/extras/world/sky';
import type { Land } from 'mv-engine/extras/world/land';

onmessage = ({ data: { mountains, port } }: MessageEvent<{ mountains: boolean; port: MessagePort }>) => {
  if (mountains) {
    const land = bakeMountains();
    port.postMessage(land, [land.pixels.buffer]);
    return;
  }
  const open = bakeOpenSky();
  // It keeps what comes before this.
  port.onmessage = ({ data }: MessageEvent<Land>) => {
    const pixels = bakeSky(data, open);
    postMessage(pixels, { transfer: [pixels.data.buffer, pixels.wet.buffer] });
  };
};
