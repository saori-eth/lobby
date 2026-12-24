// How far the page has come on its way into the world, in parts of one, and what it waits for: what the loading screen shows.

/** What there is to do before the first picture, in the order in which it is spoken of, and how much each counts: about as long as it takes on a phone. */
const PARTS = {
  files: [45, 'Loading the world'],
  land: [25, 'Raising the mountains'],
  node: [8, 'Connecting'],
  around: [22, 'Loading the neighbourhood'],
} as const;
type Part = keyof typeof PARTS;

const all = Object.entries(PARTS) as [Part, (typeof PARTS)[Part]][];
const total = all.reduce((sum, [, [counts]]) => sum + counts, 0);
const done: Record<Part, number> = { files: 0, land: 0, node: 0, around: 0 };

/** When something was last heard of any of it. */
let heard = performance.now();
let tell = () => {};

/** Has `told` be called whenever something of it has come on. */
export function onProgress(told: () => void): void {
  tell = told;
  told();
}

/** So much of a part is done by now, of 1. It never goes back. */
export function came(part: Part, much: number): void {
  if (much <= done[part]) return;
  done[part] = Math.min(1, much);
  heard = performance.now();
  tell();
}

export const progress = () => all.reduce((sum, [part, [counts]]) => sum + counts * done[part], 0) / total;
export const waitsFor = () => (all.find(([part]) => done[part] < 1) ?? all[all.length - 1])[1][1];
/** For how many milliseconds nothing has been heard of it. */
export const silence = () => performance.now() - heard;

/** Counts the files of the world as they arrive. A built page names them, with how large each is (`later` in ../vite.config.ts); without that each brings it a little nearer. */
export function countFiles(): void {
  const sizes = new Map([...document.querySelectorAll<HTMLLinkElement>('link[data-bytes]')].map(({ href, dataset }) => [href, Number(dataset.bytes)]));
  const whole = [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0);
  let bytes = 0, files = 0;
  new PerformanceObserver((list) => {
    for (const { name } of list.getEntries()) {
      files++;
      bytes += sizes.get(name) ?? 0;
      sizes.delete(name);
    }
    // The world has begun when it says so itself, a moment after the last of them.
    came('files', 0.98 * (whole ? bytes / whole : files / (files + 60)));
  }).observe({ type: 'resource', buffered: true });
}
