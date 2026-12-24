// The mounts that are ridden, by the code of their look: people who ride the same one share its meshes, so each is
// worked out once however many of them come by, and is with the graphics card once.
import type { MountDesign } from './MountDesign';

const held = new Map<string, { design: MountDesign; riders: number }>();

/** The one that somebody rides now of the same code as this, if it is another. */
export function ridden(design: MountDesign): MountDesign | undefined {
  const one = held.get(design.code)?.design;
  return one === design ? undefined : one;
}

/** Has the meshes of a mount stay for one rider more, and gives the design that they are of. */
export function share(design: MountDesign): MountDesign {
  let one = held.get(design.code);
  if (!one) held.set(design.code, (one = { design, riders: 0 }));
  one.riders++;
  return one.design;
}

/** Says that one of them is off it. The last one frees what the renderer made for it. */
export function letGo({ code }: MountDesign): void {
  const one = held.get(code);
  if (!one || --one.riders) return;
  held.delete(code);
  one.design.dispose();
}
