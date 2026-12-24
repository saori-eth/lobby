// The workers that work out what is painted (./Work), for avatars and mounts alike. The page keeps one list of what is to be done, and whoever of them is free
// gets the most urgent of it: mounts come first, for their riders are not seen before. Where there are no workers it is done at once.
import type { Plans, Wanted } from './Work';

/** At most so many workers, and no more than half of what there is to work with. Another one begins when all are at work. */
const CREW = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 2) >> 1));
/** An avatar takes a worker several times as long as a mount does, so one of them is left for mounts, and all but one while mounts come by, which is until none was asked for in so many milliseconds. */
const AVATARS = Math.max(1, CREW - 1), BUSY = 500;
/** Whoever waits for too long floats if their mount has no mesh, and is on it in plain colours if it has (../avatar/MountRiders), so all meshes come before the first sheet. */
const URGENT: readonly Wanted[] = ['mesh', 'sheet', 'sculpt'];
/** How many mounts each still knows (`BUILDS` in ./Work). */
const KNOWN = 4;

interface Wait { what: Wanted; bytes: Uint8Array; take(plan: never): void; fail(error: Error): void }
interface Hand { worker: Worker; at?: Wait; /** The mounts that it knows, the last one first. Of those it has the half of what is asked. */ knows: Uint8Array[] }

const waits: Wait[] = [], crew: Hand[] = [];
let later: ReturnType<typeof setTimeout> | undefined;
let none = typeof Worker === 'undefined', busy = -BUSY;

/** Has one of these worked out of a file or a recipe. It fails if there is nothing of the kind in it. */
export function planned<What extends Wanted>(what: What, bytes: Uint8Array): Promise<Plans[What]> {
  return new Promise((take, fail) => {
    waits.push({ what, bytes, take, fail });
    // Whoever comes by mostly brings both, and the avatar may be asked for first.
    if (what !== 'sculpt' || crew.every(({ at }) => !at)) busy = performance.now();
    if (none) void here();
    else share();
  });
}

/** Gives whoever is free something to do. */
function share(): void {
  const avatars = performance.now() - busy < BUSY ? 1 : AVATARS;
  for (const wait of [...waits].sort((a, b) => URGENT.indexOf(a.what) - URGENT.indexOf(b.what))) {
    const { what } = wait;
    if (what === 'sculpt' && crew.filter(({ at }) => at?.what === what).length >= avatars) {
      // The others have them as soon as no more mounts come by.
      if (avatars < AVATARS) later ??= setTimeout(() => { later = undefined; share(); }, BUSY);
      return;
    }
    const knows = crew.find((hand) => hand.knows.includes(wait.bytes));
    // It is with a mount and free in a moment, before anybody else would have it from the beginning.
    if (knows?.at && knows.at.what !== 'sculpt') continue;
    const hand = knows && !knows.at ? knows : crew.find(({ at }) => !at) ?? hire();
    if (!hand) return;
    waits.splice(waits.indexOf(wait), 1);
    hand.at = wait;
    if (what !== 'sculpt') hand.knows = [wait.bytes, ...hand.knows.filter((one) => one !== wait.bytes)].slice(0, KNOWN);
    hand.worker.postMessage({ what, bytes: wait.bytes });
  }
}

function hire(): Hand | undefined {
  if (crew.length >= CREW || none) return;
  let worker: Worker;
  try { worker = new Worker(new URL('./PaintWorker.ts', import.meta.url), { type: 'module' }); } catch { return void here(); }
  const hand: Hand = { worker, knows: [] };
  worker.onmessage = ({ data: { plan, error } }: MessageEvent<{ plan?: Plans[Wanted]; error?: string }>) => {
    const { at } = hand;
    hand.at = undefined;
    share();
    if (plan) at?.take(plan as never);
    else at?.fail(new Error(error));
  };
  worker.onerror = () => void here();
  crew.push(hand);
  return hand;
}

/** There are no workers, or none any more: what they have not done is done here. */
async function here(): Promise<void> {
  none = true;
  for (const { worker, at } of crew.splice(0)) {
    worker.terminate();
    if (at) waits.unshift(at);
  }
  const { work } = await import('./Work');
  for (let wait = waits.shift(); wait; wait = waits.shift()) {
    try { wait.take(work(wait.what, wait.bytes) as never); } catch (error) { wait.fail(error as Error); }
    // One picture of the world between each and the next.
    await new Promise((done) => setTimeout(done));
  }
}
