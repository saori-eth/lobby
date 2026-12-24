// Two of these bake side by side: one the mountains, which it hands to the other through `port`, and that one the sky, which
// it puts behind them.
import { bakeMountains, bakeOpenSky, bakeSky } from 'mv-engine/extras/world/sky';
import type { Land } from 'mv-engine/extras/world/land';

onmessage = async ({ data: { mountains, port } }: MessageEvent<{ mountains: boolean; port: MessagePort }>) => {
  if (mountains) {
    const land = bakeMountains();
    port.postMessage(land, [land.pixels.buffer]);
    return;
  }
  const land = new Promise<Land>((resolve) => { port.onmessage = ({ data }) => resolve(data); });
  const open = bakeOpenSky(), pixels = bakeSky(await land, open);
  postMessage(pixels, { transfer: [pixels.data.buffer, pixels.wet.buffer] });
};
