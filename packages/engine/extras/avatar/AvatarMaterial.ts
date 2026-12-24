// The spirit has light inside it. Keep the currents in bind space so they
// travel with the skin, including when the wearer turns or bends a joint.
import {
  Fn, abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dot, exp, float, fract, fwidth, max, mix, modelViewMatrix,
  normalWorld, oneMinus, positionGeometry, positionLocal, positionWorld, pow,
  select, sin, smoothstep, step, time, userData, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { surface } from '../world/surface';
import { display } from '../world/display';
import { land, lift, raised, standing, stands } from '../world/relief';
import { blendsLight, ground, over } from './AvatarInside';
import { SPIRIT } from './AvatarWriter';

type Scalar = THREE.Node<'float'>;
type Color = THREE.Node<'vec3'>;

// Sparse points of light with a soft falloff. Each cell has its own centre
// and phase. Fade below a pixel so stars don't flicker on distant players.
function dust(p: THREE.Node<'vec3'>, t: Scalar, density = 1) {
  const cell = p.floor();
  const seed = fract(cell.mul(vec3(0.1031, 0.103, 0.0973)));
  const h = seed.add(dot(seed, seed.yzx.add(33.33)));
  const r = fract(h.xxy.add(h.yzz).mul(h.zyx));
  // Keep whole cells so thinning the aura doesn't dim or resize the remaining sparks.
  const keep = density === 1 ? 1 : step(1 - density, fract(r.x.mul(17).add(r.y.mul(31))));
  const d = fract(p).sub(0.2).sub(r.mul(0.6));
  const pulse = sin(t.mul(1.7).add(r.z.mul(30))).mul(0.4).add(0.6);
  const size = fwidth(p).length();
  return exp(dot(d, d).mul(-99)).mul(smoothstep(0.13, 0.46, r.z)).mul(pulse).mul(keep)
    .mul(oneMinus(smoothstep(0.245, 0.76, size)));
}

function spirit(tint: Color) {
  const p = positionGeometry;
  const t = time.mul(0.55).add(dot(tint, vec3(3, 5, 7)));
  const eye = cameraPosition.sub(positionWorld).normalize();
  const edge = oneMinus(abs(dot(eye, normalWorld)).clamp());
  const rim = pow(edge, 2.4);
  const crown = smoothstep(1.41, 1.77, p.y);
  const pale = mix(tint, vec3(0.78, 0.93, 1), 0.33);
  // Warp two waves of different wavelengths into thin, slowly rising folds.
  const q = p.mul(vec3(9, 5, 10)).sub(vec3(0, t.mul(0.55), 0));
  const fold = q.add(sin(q.yzx.mul(1.8).add(t)).mul(0.65)).add(sin(q.zxy.add(t.mul(0.6))));
  const cloud = sin(fold.x.add(fold.z)).add(sin(fold.y.mul(1.7).sub(fold.x))).mul(0.5);
  const veil = abs(cloud.add(sin(fold.z.mul(2.4).add(fold.y)).mul(0.28)));
  const ripple = sin(fold.y.mul(4.2).add(q.z.mul(3)).sub(fold.x.mul(3))).mul(0.1);
  const filament = exp(veil.mul(-7)).mul(0.16).add(exp(abs(veil.sub(ripple).sub(0.14)).mul(-32)).mul(0.09));
  const core = p.xy.sub(vec2(0, 1.294)).mul(vec2(1.2, 1));
  const heart = exp(dot(core, core).mul(-94)).mul(sin(t.mul(2.3)).mul(0.15).add(0.85));
  const stars = dust(p.mul(33).sub(vec3(0, t.mul(0.31), 0)), t);
  const base = vec3(0.002, 0.003, 0.017).add(tint.mul(0.008));
  const body = base.add(tint.mul(cloud.add(1).pow2().mul(0.023).add(filament).add(heart.mul(0.34))))
    .add(vec3(0.017, 0.011, 0.086).mul(oneMinus(cloud).mul(0.5)));
  const light = pale.mul(crown.mul(0.24).add(heart.pow2().mul(0.39)).add(stars.mul(2.3)));
  const shine = exp(dot(core, core).mul(-1320)).mul(heart);
  const depth = smoothstep(0.15, 1.36, p.y).mul(0.55).add(0.45);
  return body.add(light).mul(depth).add(shine).add(tint.mul(edge).mul(0.18)).add(pale.mul(rim.mul(1.15)))
    .add(vec3(0.75, 0.92, 1).mul(pow(edge, 7)));
}

// Each material is made twice: as the street draws it, in the numbers the screen shows, and
// `inside` a block, in linear light and never brighter than white (see ./AvatarInside).

function bodyMaterial(inside: boolean, custom = false): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.side = THREE.DoubleSide;
  if (!inside) standing(material);
  material.fragmentNode = Fn(() => {
    const stored = attribute('surface', 'vec2');
    const dye = attribute('dye', 'vec3');
    // Negative surface tags take the wearer's colour on an otherwise shared mesh.
    const paint = custom ? select(stored.x.lessThan(-0.5), userData('coat', 'color') as unknown as Color, dye) : dye;
    // Only the one that wears no look is never a mount.
    const lit = surface(paint, stored.x, stored.y, custom && !inside);
    const color = custom ? lit : select(stored.x.greaterThan(SPIRIT - 0.5), spirit(dye), lit);
    return vec4(inside ? color.clamp(0, 1) : display(color), 1);
  })();
  return material;
}

// The veil follows the spine. Build its width perpendicular to the projected
// spine so the glow banks with the torso without shearing or turning edge-on.
export const AURA_HEAD = 0.56;
/** How strong the veil is at `p` on its quad, without its sparks. */
export const haze = (p: THREE.Node<'vec2'>): Scalar => {
  const head = p.sub(vec2(0, AURA_HEAD));
  const falloff = exp(p.x.pow2().mul(-20).sub(p.y.pow2().mul(2.7)));
  return falloff.mul(0.26).add(exp(dot(head, head).mul(-53)).mul(0.43)) as Scalar;
};
/** The veil's colour on somebody of this tint. */
export const veil = (tint: Color): Color => mix(tint, vec3(0.69, 0.83, 1), 0.2) as Color;
/** How much is left of what is `away` metres in front of the eye: what comes close fades, and fills no screen. */
export const nearness = (away: Scalar): Scalar => smoothstep(0.1, 0.55, away) as Scalar;
const auraAway = varyingProperty('float', 'auraAway');
/** Where the veil stands, how big it is and its tint: of the one quad of its mesh, or of each instance of ./AvatarCrowd's. */
interface AuraSource {
  center(): THREE.Node<'vec4'>;
  axis(): THREE.Node<'vec3'>;
  scale(): Scalar;
  tint(): Color;
  /** How high the land is that they stand on. */
  stands(): Scalar;
}
const ownAura: AuraSource = {
  center: () => modelViewMatrix.mul(vec4(0, 0, 0, 1)),
  axis: () => modelViewMatrix.mul(vec4(0, 1, 0, 0)).xyz,
  scale: () => userData('scale', 'float') as unknown as Scalar,
  tint: () => userData('tint', 'color') as unknown as Color,
  stands,
};
/** The instances of ./AvatarCrowd's veils: `crowdAura0` is the centre in the world and the scale, `crowdAura1` the axis and how high the land is, `crowdAura2` the tint. */
const crowdAura: AuraSource = {
  center: () => cameraViewMatrix.mul(vec4(attribute('crowdAura0', 'vec4').xyz, 1)),
  axis: () => cameraViewMatrix.mul(vec4(attribute('crowdAura1', 'vec4').xyz, 0)).xyz,
  scale: () => attribute('crowdAura0', 'vec4').w,
  tint: () => attribute('crowdAura2', 'vec4').xyz,
  stands: () => attribute('crowdAura1', 'vec4').w,
};
function auraMaterial(inside: boolean, from: AuraSource = ownAura): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  material.blending = THREE.AdditiveBlending;
  material.fog = false;
  material.vertexNode = Fn(() => {
    const center = from.center();
    const axis = from.axis();
    const projected = axis.xy.mul(center.z.negate()).add(center.xy.mul(axis.z));
    const up = select(projected.length().greaterThan(0.0001), projected.normalize(), vec2(0, 1));
    const right = vec2(up.y, up.x.negate());
    // Keep the halo at the tracked head as the visible body shrinks.
    const scale = from.scale();
    const y = positionGeometry.y.sub(AURA_HEAD).mul(scale).add(AURA_HEAD);
    auraAway.assign(center.z.add(axis.z.mul(y)).negate());
    const corner = cameraProjectionMatrix.mul(center.add(vec4(axis.mul(y), 0))
      .add(vec4(right.mul(positionGeometry.x.mul(scale)), 0, 0)));
    return inside ? corner : corner.add(lift(land.over(from.stands())));
  })();
  material.fragmentNode = Fn(() => {
    const tint = from.tint();
    const p = positionGeometry.xy;
    const t = time.add(dot(tint, vec3(8, 11, 4)));
    const sparks = dust(vec3(p.mul(7), 0.5).sub(vec3(sin(t.add(p.y.mul(4))).mul(0.35), t.mul(0.68), 0)), t, 0.25);
    const fade = oneMinus(smoothstep(0.68, 1.1, abs(p.y))).mul(oneMinus(smoothstep(0.38, 0.64, abs(p.x))));
    // A crowd's quad has no model matrix of its own to place it: how far in front of the eye it is stands for that.
    const distance = from === ownAura ? cameraPosition.sub(positionWorld).length() : auraAway;
    const alpha = haze(p).add(sparks.mul(0.83)).mul(fade).mul(oneMinus(smoothstep(12, 36, distance))).mul(nearness(auraAway));
    const color = veil(tint);
    return inside ? over(ground(), color.mul(alpha), float(0), distance) : vec4(color, alpha);
  })();
  if (inside) blendsLight(material);
  return material;
}

/** How much nearer to the eye than it lies a shadow counts, in metres, so that the ground, which is laid of flat pieces, never covers it where the land bends. */
const NEARER = 0.04;

/** What a shadow is drawn on: in pieces, each corner of which lies on the land. */
export const contactGeometry = (): THREE.PlaneGeometry => new THREE.PlaneGeometry(1.4, 1.4, 4, 4).rotateX(-Math.PI / 2) as THREE.PlaneGeometry;

// One translucent patch per avatar. The dark centre anchors the feet, and the
// wider pool picks up the avatar's colour even on the unlit parts of the grid.
function contactMaterial(inside: boolean, crowd = false): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  // In ./AvatarCrowd each instance is a shadow: `crowdContact0` is where it lies and its scale, `crowdContact1` its tint and strength.
  if (crowd) {
    const at = attribute('crowdContact0', 'vec4');
    material.positionNode = positionGeometry.mul(at.w).add(at.xyz);
  }
  if (!inside) {
    // What is nearer along the same look is at the same place of the screen, and only its depth is another.
    const on = raised(material).vertexNode as THREE.Node<'vec4'>;
    material.vertexNode = on.add(vec4(0, 0, cameraProjectionMatrix.mul(vec4(0, 0, 0, 1)).z.mul(float(NEARER).div(max(on.w, NEARER * 2))), 0));
  }
  material.fragmentNode = Fn(() => {
    const color = crowd ? attribute('crowdContact1', 'vec4').xyz : userData('tint', 'color') as unknown as Color;
    const p = crowd ? positionGeometry.xz : positionLocal.xz;
    const d2 = p.dot(p);
    const strength = crowd ? attribute('crowdContact1', 'vec4').w : userData('strength', 'float') as unknown as Scalar;
    const shadow = exp(d2.mul(-14)).mul(0.95).mul(strength);
    const pool = oneMinus(smoothstep(0.015, 0.45, d2)).mul(0.21).mul(strength);
    const seen = mix(color, vec3(0.002, 0.003, 0.014), shadow), cover = shadow.add(pool.mul(oneMinus(shadow)));
    return inside ? over(ground(), seen.mul(cover), cover) : vec4(seen, cover);
  })();
  if (inside) blendsLight(material);
  return material;
}

/** The veils and the shadows of ./AvatarCrowd, which draws many people on the street at once. */
export const crowdMaterials = () => ({ aura: auraMaterial(false, crowdAura), contact: contactMaterial(false, true) });

/** What a person is drawn with besides the ghost's particles, on the street and inside a block. */
export const materials = {
  street: { custom: bodyMaterial(false, true), body: bodyMaterial(false), aura: auraMaterial(false), contact: contactMaterial(false) },
  inside: { custom: bodyMaterial(true, true), body: bodyMaterial(true), aura: auraMaterial(true), contact: contactMaterial(true) },
};
