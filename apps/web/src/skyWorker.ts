import { bakeSky } from 'mv-engine/extras/world/sky';

const pixels = bakeSky();
postMessage(pixels, { transfer: [pixels.data.buffer, pixels.wet.buffer] });
