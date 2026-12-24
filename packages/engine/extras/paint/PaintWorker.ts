// Works avatars and mounts out beside the page (./Crew). What comes in is a file or a recipe, and what goes out is numbers.
import { work, type Wanted } from './Work';

/** All the arrays that are in it. What is where of a mount stays here, for its sheet may be asked for once more. */
const arrays = (of: object, what: Wanted): ArrayBuffer[] => Object.entries(of).flatMap(([name, one]) => (ArrayBuffer.isView(one) ? (what === 'sheet' && name === 'cells' ? [] : [one.buffer as ArrayBuffer]) : what === 'sculpt' && one && typeof one === 'object' ? arrays(one, what) : []));

self.onmessage = ({ data: { what, bytes } }: MessageEvent<{ what: Wanted; bytes: Uint8Array }>) => {
  try {
    const plan = work(what, bytes);
    (self as unknown as Worker).postMessage({ plan }, arrays(plan, what));
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
