// Other people inside a block. The street's materials write the numbers the screen shows and blend in
// them (see ../systems/Graphics). An interior is drawn in linear light, and what brings that to the
// screen comes after everything is drawn (../sandbox/scene). So inside, a person's materials lay their
// colours on the picture as the street does, but in light: `over` finds what the street would have
// made of the pixel and writes the light that the screen shows as that.
//
// Blending cannot do this by itself, since what a colour adds depends on how bright the ground under it
// is. The ground is read from a copy of the picture as it was before the first person in it was drawn:
// one copy for each picture that has people in it, and none for one that has nobody.

import * as THREE from 'three/webgpu';
import {
  Fn, float, max, min, oneMinus, positionView, reference, sRGBTransferEOTF, sRGBTransferOETF, screenUV, smoothstep, vec4,
} from 'three/tsl';

type Scalar = THREE.Node<'float'>;
type Color = THREE.Node<'vec3'>;

/** The copies of the pictures, one for each target that people are drawn into. three would keep a copy for as long as the page lives: here it goes with its target. */
class Ground extends THREE.ViewportTextureNode {
  override getTextureForReference(target: THREE.RenderTarget | THREE.CanvasTarget | null = null): THREE.Texture {
    const copy = super.getTextureForReference(target);
    if (target && !copy.userData.followed) {
      copy.userData = { followed: true };
      (target as THREE.RenderTarget).addEventListener('dispose', () => copy.dispose());
    }
    return copy;
  }
}

const copies = new Ground();

/** The light of the picture at a place on the screen, before anybody was drawn in it. */
export const ground = (at: THREE.Node<'vec2'> = screenUV): Color => (copies.sample(at) as THREE.TextureNode).level(float(0)).rgb.max(0) as Color;

/** Linear light as the screen shows it, and back. */
export const shown = (light: Color): Color => sRGBTransferOETF(light) as Color;
export const light = (shown: Color): Color => sRGBTransferEOTF(shown) as Color;

/**
 * How much of a person the fog of the interior leaves at `away` metres in front of the eye. The fog's
 * own way, which mixes its colour into what is drawn, is for what hides the ground: somebody seen
 * through is faded instead, and the ground behind them has its fog already.
 */
const clearness = (away: Scalar): Scalar => Fn((builder: THREE.NodeBuilder) => {
  const { fog } = (builder as unknown as { scene: THREE.Scene }).scene;
  if (!fog) return float(1);
  const number = (name: string) => reference(name, 'float', fog) as unknown as Scalar;
  if (fog instanceof THREE.Fog) return oneMinus(smoothstep(number('near'), number('far'), away));
  return number('density').mul(away).pow2().negate().exp();
})() as Scalar;

/**
 * How much of the ground a part of a person may replace, as a multiple of what it shows on the street.
 * Before a ground that is nearly white it would otherwise take all of it to show a trace of colour, and
 * with it whoever is drawn there already. This is the bound that came closest to the street on grounds
 * from black to white and of several colours.
 */
const MOST = 1.5;

/**
 * What to blend onto `from`, the light of the ground, for the screen to show it as the street would
 * with `color` added to it and `cover` of it hidden, both in the numbers of the screen. It is for
 * `blendsLight`: its colour is multiplied by its alpha already.
 *
 * Nobody is brighter than white, so that no glow comes of a person alone: the result is white at the
 * most, or as bright as the ground was. That holds also where the ground is not `from`, as under two
 * people one behind the other: the alpha is what it takes for that, and where that is more than `MOST`
 * allows the colour is cut instead.
 */
export function over(from: Color, color: Color, cover: Scalar, away: Scalar = positionView.z.negate() as Scalar): THREE.Node<'vec4'> {
  const was = shown(from).toVar();
  const to = light(min(was.mul(oneMinus(cover)).add(color), max(was, 1)) as Color).toVar();
  const least = max(to.sub(from).div(max(oneMinus(from), 1e-4)), from.sub(to).div(max(from, 1e-4))).clamp(0, 1);
  const most = max(max(cover, color.x), max(color.y, color.z)).mul(MOST).min(1);
  const alpha = max(cover, min(most, max(least.x, max(least.y, least.z)))).toVar();
  const added = min(to.sub(from.mul(oneMinus(alpha))), max(from, 1).mul(alpha)).max(0);
  return vec4(added, alpha).mul(clearness(away)) as THREE.Node<'vec4'>;
}

/** Has a material blend what `over` gives. */
export function blendsLight(material: THREE.NodeMaterial): void {
  material.fog = false;
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.OneFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
}
