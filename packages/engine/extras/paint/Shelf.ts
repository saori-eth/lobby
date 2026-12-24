// Puts the pieces of a surface side by side on a square, for all of them to be painted there as large as they fit.
import type { Pair } from './Strokes';

/** Where a piece goes, and whether it lies on its side there. */
export interface Laid { x: number; y: number; turned: boolean }

/** Each in turn goes to the lowest place there is for it, on a square `wide` places wide. */
function put(wide: number, sizes: readonly Pair[], order: readonly number[]): Laid[] | undefined {
  // How high what lies there already reaches: the places where that changes, from the left, and how high it is from there on.
  let starts = [0], heights = [0];
  const all: Laid[] = [];
  for (const i of order) {
    let best: (Laid & { w: number; h: number; waste: number }) | undefined;
    for (const turned of sizes[i][0] === sizes[i][1] ? [false] : [false, true]) {
      const [w, h] = turned ? [sizes[i][1], sizes[i][0]] : sizes[i];
      for (let k = 0; k < starts.length; k++) {
        const x = starts[k], end = x + w;
        if (end > wide) break;
        let y = 0, under = 0;
        for (let m = k; m < starts.length && starts[m] < end; m++) if (heights[m] > y) y = heights[m];
        if (y + h > wide || (best && y + h >= best.waste)) continue;
        for (let m = k; m < starts.length && starts[m] < end; m++) under += (y - heights[m]) * (Math.min(end, starts[m + 1] ?? wide) - starts[m]);
        const waste = y + h + (under / w) * 1.6;
        if (!best || waste < best.waste) best = { x, y, turned, w, h, waste };
      }
    }
    if (!best) return;
    const { x, y, w, h } = best, end = x + w, first = starts.findIndex((at) => at >= x);
    let last = first;
    while (last < starts.length && starts[last] < end) last++;
    const after = heights[last - 1], ends = end < wide && (last === starts.length || starts[last] !== end);
    starts = [...starts.slice(0, first), x, ...(ends ? [end] : []), ...starts.slice(last)];
    heights = [...heights.slice(0, first), y + h, ...(ends ? [after] : []), ...heights.slice(last)];
    all[i] = best;
  }
  return all;
}

/** Where each goes that is so large, the ones with the longest side first, and by how much their sizes are taken for all to fit. `sizes` are whole numbers of places at that scale. */
export function shelved(wide: number, large: readonly Pair[], sizes: (scale: number) => Pair[]): { at: Laid[]; scale: number } {
  const longest = large.map(([w, h]) => Math.max(w, h)), order = [...large.keys()].sort((a, b) => longest[b] - longest[a] || a - b);
  let high = Math.sqrt(wide ** 2 / large.reduce((sum, [w, h]) => sum + w * h, 1)) * 1.1, scale = high * 0.6, at = put(wide, sizes(scale), order);
  while (!at && scale > high * 1e-3) [high, at] = [scale, put(wide, sizes((scale *= 0.7)), order)];
  if (!at) throw new Error('This comes in too many pieces to be laid out.');
  for (let i = 0; i < 9; i++) {
    const middle = (scale + high) / 2, found = put(wide, sizes(middle), order);
    if (found) [scale, at] = [middle, found];
    else high = middle;
  }
  return { at, scale };
}
