// Has avatars worked out by a worker, one after the other, so that no picture of the world waits for it. Where there are no workers it is done at once.
import { planFile, type SculptPlan } from './SculptPlan';

interface Wait { bytes: Uint8Array; take(plan?: SculptPlan): void }

export class SculptPlans {
  #worker?: Worker;
  #none = typeof Worker === 'undefined';
  #asked = 0;
  readonly #waits = new Map<number, Wait>();

  /** What there is to draw and to paint of a file, or nothing if it is none. */
  of(bytes: Uint8Array): Promise<SculptPlan | undefined> {
    return new Promise((take) => {
      const id = ++this.#asked;
      this.#waits.set(id, { bytes, take });
      if (this.#none) return void setTimeout(() => this.#here());
      try { (this.#worker ??= this.#begin()).postMessage({ id, bytes }); } catch { this.#fail(); }
    });
  }

  #begin(): Worker {
    const worker = new Worker(new URL('./SculptWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, plan } }: MessageEvent<{ id: number; plan?: SculptPlan }>) => {
      const wait = this.#waits.get(id);
      this.#waits.delete(id);
      wait?.take(plan);
    };
    worker.onerror = () => this.#fail();
    return worker;
  }

  /** The worker cannot be had: what it has not done is done here. */
  #fail(): void {
    this.#none = true;
    this.#worker?.terminate();
    this.#worker = undefined;
    setTimeout(() => this.#here());
  }

  #here(): void {
    for (const [id, { bytes, take }] of this.#waits) {
      this.#waits.delete(id);
      let plan: SculptPlan | undefined;
      try { plan = planFile(bytes); } catch (error) { console.warn('An avatar could not be worked out.', error); }
      take(plan);
    }
  }

  dispose(): void {
    this.#worker?.terminate();
    this.#worker = undefined;
    for (const { take } of this.#waits.values()) take();
    this.#waits.clear();
  }
}
