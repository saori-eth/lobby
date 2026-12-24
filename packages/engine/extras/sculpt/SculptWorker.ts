// Works sculpted avatars out beside the page: see ./SculptPlans.
import { planFile } from './SculptPlan';

self.onmessage = ({ data: { id, bytes } }: MessageEvent<{ id: number; bytes: Uint8Array }>) => {
  let plan: ReturnType<typeof planFile>;
  try { plan = planFile(bytes); } catch (error) { console.warn('An avatar could not be worked out.', error); }
  const { mesh, sheet } = plan ?? {}, buffers = [mesh, sheet].flatMap((of) => (of ? Object.values(of) : [])).filter((one): one is Uint8Array<ArrayBuffer> => ArrayBuffer.isView(one)).map(({ buffer }) => buffer);
  (self as unknown as Worker).postMessage({ id, plan }, buffers);
};
