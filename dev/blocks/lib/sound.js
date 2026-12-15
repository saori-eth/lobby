// Seamless mono loops at 24 kHz. Blend the first and last few milliseconds of ambience.
//
// The master of this file is dev/blocks/lib/sound.js. Each scene's folder holds a copy of it, because a
// program's files are plain files of its own folder, named by its block.json. Change the master and
// copy it over the copies: dev/blocks/tests/dev-blocks.test.mjs holds them equal.
export function ambience(wind, detail) {
  const seconds = 12, n = 24000 * seconds, data = new Float32Array(n);
  let low = 0, high = 0;
  for (let i = 0; i < n; i++) {
    const t = i / 24000, white = 2 * Math.random() - 1;
    low += (white - low) * 0.012;
    high += (white - high) * 0.38;
    const swell = 0.72 + 0.18 * Math.sin(t * 2.1) + 0.1 * Math.sin(t * 0.52);
    data[i] = (wind * (low * 2 + high * 0.24) * swell + detail(t)) * Math.min(1, t * 18, (seconds - t) * 18);
  }
  return data;
}
