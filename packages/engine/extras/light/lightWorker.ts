// A worker that bakes the light of the street (./LightBake) for ../../systems/ClientLight, one tile at a time as it is asked.

import { glowsOf } from './glowsOf';
import { LightBaker } from './LightBake';
import { Building } from './LightSolids';
import { readSolids } from './lightWire';
import type { FromBaker, ToBaker } from './lightWire';

const scope = globalThis as unknown as { onmessage: (event: { data: ToBaker }) => void; postMessage(message: FromBaker, transfer: ArrayBuffer[]): void };
const baker = new LightBaker();

scope.onmessage = ({ data }) => {
  if (data.say === 'building') baker.set(data.id, data.solids && readSolids(data.solids), data.x, data.z);
  else if (data.say === 'shine') {
    const { bright, box } = new Building(readSolids(data.solids), data.x, data.z), glows = glowsOf(bright, box);
    scope.postMessage({ say: 'glows', id: data.id, glows }, [glows.buffer]);
  }
  else if (data.say === 'haze') {
    const bytes = baker.haze(data.x, data.y, data.z);
    scope.postMessage({ say: 'haze', bytes }, [bytes.buffer]);
  }
  else if (data.say === 'posts') baker.posts(data.places);
  else {
    const { ring, tx, tz } = data;
    const bytes = baker.bake(ring, tx, tz);
    scope.postMessage({ say: 'tile', ring, tx, tz, bytes }, [bytes.buffer]);
  }
};
