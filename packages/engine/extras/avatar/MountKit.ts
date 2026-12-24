// The mounts everybody has, a small aircraft and a motorbike: how each looks (./MountDesign) and how it goes (./MountRides), as
// anybody would write their own, which begins with the one of these that they ride. Every page has them, so one can be told of by its
// name in `KIT` where a statement has no room.
import aircraftLook from './AircraftLook';
import motorbikeLook from './MotorbikeLook';
import * as rides from './MountRides';

type Source = Record<string, unknown>;

export interface Kind { name: string; look: Source; ride: string; help: string }

export const aircraft: Kind = {
  name: 'Aircraft', look: aircraftLook, ride: rides.aircraft,
  help: 'Space climbs and C comes down; let go and it holds its height. W tips the nose and goes, S brakes and backs up, A and D or the look turn it. Look well down or up with W and it goes down or up, as with the stick on a phone, where A climbs. Shift is faster. It lands softly on its skids, and any key lifts it off again.',
};

export const motorbike: Kind = {
  name: 'Motorbike', look: motorbikeLook, ride: rides.motorbike,
  help: 'Shift is full throttle. Space does the tricks: hold it in a turn to drift, and let go for a kick; hold it straight on to pull the front wheel up; hold it on the brake to stand on the front wheel. Pulling back (S) with W down lifts the front too, also into a turn.',
};

/** Every one of them by the name that a statement says in place of a look. Those names are on the wire. */
export const KIT = { aircraft, motorbike };
export type KindName = keyof typeof KIT;
/** What somebody rides who has chosen nothing. */
export const USUAL: KindName = 'aircraft';
export const isKind = (name: unknown): name is KindName => typeof name === 'string' && Object.hasOwn(KIT, name);

/** How a mount looks, as its owner reads it: a part, a move or a joint on each line. */
export function mountText(source: Source): string {
  const line = (value: unknown) => JSON.stringify(value).replace(/,/g, ', ').replace(/":/g, '": ');
  const field = (value: unknown): string => {
    if (typeof value !== 'object') return line(value);
    if (Array.isArray(value)) return value.length ? `[\n${value.map(one => '    ' + line(one)).join(',\n')}\n  ]` : '[]';
    const entries = Object.entries(value as object);
    return entries.length ? `{\n${entries.map(([key, one]) => `    ${JSON.stringify(key)}: ${line(one)}`).join(',\n')}\n  }` : '{}';
  };
  return `{\n${Object.entries(source).map(([key, value]) => `  ${JSON.stringify(key)}: ${field(value)}`).join(',\n')}\n}\n`;
}
