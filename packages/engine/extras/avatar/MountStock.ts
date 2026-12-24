// The mounts that everybody has (./MountKit), as they are ridden. Whoever rides one is told of by its name alone, however long its recipe is.
import { KIT, isKind, type KindName } from './MountKit';
import { compileModel, compileMount, unpackMount, type MountDesign } from './MountDesign';

const made: Partial<Record<KindName, MountDesign>> = {};
const own = (kind: KindName) => compileModel(KIT[kind].look);

/** One of them. */
export const stock = (kind: KindName): MountDesign => (made[kind] ??= Object.assign(own(kind), { code: kind }));

/** What their looks pack to, and what the motorbike did before it was a recipe: pages of an older release may tell of it so. */
const packed = new Map<string, KindName>([[
  'AQBWGBkFAAEeDRcAEyseAFrCsBhgBYD9yfGpBAn/iiuMlqbVJzro9P8kOE8cHyf07+Q7QU7/IDgpAADG9CANKAAAIT4hE1kBCcb0CQYGAwMGMQIA6+IMAwDtAhAGMQIAA+wSDwAJBiAXoQMAA+sQCQYIBDEEAA/zDgMAGgMYBlkFBwoIIwkRAgIGMAIAUdIeFABRBRYRcAIORcwGGg00/AYW2AASRM4RNPwBAQQwBgBa0QgEAFkEBgMwBwA21hQeADUYGigYAe80CxE0Cw0NCjAFACXUDgoAHhoaDlgBDioQDiFABQMGMAUAUgQYCQBWLBYHMAIAUBQWCgBeVAoGgAgAXlUSBAJYAREoChQ4TAQGCA==',
  'motorbike',
]]);
for (const kind of Object.keys(KIT) as KindName[]) packed.set(own(kind).code, kind);

/** What somebody's mount goes by, of what they said: the name of one that everybody has, however they told of it. */
export const calledBy = (code: unknown): unknown => packed.get(code as string) ?? code;
/** The mount in what somebody said, or none if it is not one. */
export const mountOf = (code: unknown): MountDesign | undefined => (isKind(calledBy(code)) ? stock(calledBy(code) as KindName) : unpackMount(code));
/** The mount of a look that a person wrote. One that they left as it was is the one everybody has. */
export function compileOwn(look: unknown): MountDesign {
  const design = compileMount(look), kind = packed.get(design.code);
  return kind ? stock(kind) : design;
}
