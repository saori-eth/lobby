// The colour that stands for a person: taken from their identity, so the same person has the same
// colour for everyone, and what belongs to them (their avatar, their bubble) can be told by it.

import * as THREE from 'three';

/** The colour of the identity written in hex, as 0xRRGGBB. */
export function identityTint(identity: string): number {
  const hue = (parseInt(identity.slice(0, 4), 16) || 0) / 65536;
  return new THREE.Color().setHSL(hue, 1, 0.6).getHex();
}
