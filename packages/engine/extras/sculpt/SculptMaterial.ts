// What sculpted avatars are drawn with, however many of them and however different they are: one material that looks everybody's paint up in the one
// picture that it is all in (./SculptPictures), and one for the dark line around them.
//
// They are drawn like a cartoon: in two tones, what the light falls on and what it does not, with an edge of light around the upper side.
import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, cross, dFdx, dFdy, dot, float, int, max, min, mix, normalLocal, normalWorld, oneMinus, positionLocal, positionWorld, pow, reflect, select, smoothstep, texture, userData, uv, vec3, vec4,
} from 'three/tsl';
import { display } from '../world/display';

type Scalar = THREE.Node<'float'>;
type Vec3 = THREE.Node<'vec3'>;
type Vec4 = THREE.Node<'vec4'>;

/** How the picture is looked up. It is the same for all that take each other's place: the renderer keeps to how the first was. */
export const looked = <Of extends THREE.Texture>(one: Of): Of => Object.assign(one, { colorSpace: THREE.NoColorSpace, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4 });
/** Everybody's paint. Until the first of them comes by there is next to nothing to it. */
export const pictures = texture(looked(Object.assign(new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1), { generateMipmaps: true, needsUpdate: true })));

/** Where the light comes from: the way all avatars are lit from (../world/surface), a little lower, so that a face has it too. */
const LIGHT = new THREE.Vector3(0.45, 0.72, -0.55).normalize();
/** How wide the line is by how far off it is, how wide at the most, and how dark, in metres and in linear light. */
const LINE = 0.0009, WIDEST = 0.0028, INK = vec3(0.045, 0.022, 0.035);

/** The numbers of a screen as light, near enough. */
const linear = (c: Vec3): Vec3 => c.mul(c.mul(c.mul(0.305306011).add(0.682171111)).add(0.012522878)) as Vec3;

function skin(inside: boolean): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.side = THREE.DoubleSide;
  material.fragmentNode = Fn(() => {
    const spot = userData('spot', 'vec4') as unknown as Vec4, at = uv().mul(spot.z).add(spot.xy).toVar(), layer = int(max(spot.w, 0)).mul(2), painted = spot.w.greaterThanEqual(0);
    const read = (which: number) => pictures.sample(at).depth(layer.add(which)) as unknown as Vec4;
    // Whoever was not painted yet has the colour of each point, and cloth all over.
    const ground = select(painted, read(0), attribute('dye', 'vec4')).toVar() as unknown as Vec4, look = select(painted, read(1), vec4(0.5, 0.5, 0.9, 0)).toVar() as unknown as Vec4;

    // Which way it faces: as the mesh does, and then as the paint leans off it, along the two ways of the picture.
    const plain = normalWorld.normalize().toVar(), right = dFdx(positionWorld), down = dFdy(positionWorld), along = dFdx(uv()), below = dFdy(uv()), p = cross(down, plain), q = cross(plain, right);
    const u = p.mul(along.x).add(q.mul(below.x)).toVar(), v = p.mul(along.y).add(q.mul(below.y)).toVar(), lean = look.xy.mul(2).sub(1).toVar();
    const facing = u.mul(lean.x.div(max(u.length(), 1e-10))).add(v.mul(lean.y.div(max(v.length(), 1e-10)))).add(plain.mul(max(oneMinus(dot(lean, lean)), 0.01).sqrt())).normalize().toVar() as unknown as Vec3;

    const colour = linear(ground.rgb as Vec3).toVar(), sun = vec3(LIGHT), eye = cameraPosition.sub(positionWorld).normalize().toVar(), glows = smoothstep(0.88, 0.98, ground.a);
    // In the shade it is not only darker but colder, or on whatever is red or brown warmer, as skin is.
    const shade = colour.mul(mix(vec3(0.6, 0.5, 0.62), vec3(0.8, 0.6, 0.6), colour.r.sub(colour.b).clamp(0, 1)));
    const lit = smoothstep(-0.02, 0.1, dot(facing, sun)), edge = smoothstep(0.62, 0.82, oneMinus(max(dot(plain, eye), 0))).mul(smoothstep(-0.1, 0.4, plain.y.add(dot(plain, sun)))).mul(0.35);
    // Little light comes to where things meet. Skin is not as dark there as cloth.
    const flesh = smoothstep(0.04, 0.02, abs(look.z.sub(0.6))) as Scalar, hidden = oneMinus(smoothstep(0.12, 0.72, min(ground.a.div(0.8), 1))).mul(mix(float(0.75), float(0.45), flesh));
    const gleam = pow(max(dot(reflect(eye.negate(), facing), sun), 0), float(24)).mul(look.w).mul(0.7);
    const all = mix(shade, colour, lit).mul(mix(vec3(1), vec3(0.45, 0.33, 0.42), hidden)).add(colour.mul(0.6).add(0.25).mul(edge)).add(gleam), out = mix(all, colour.mul(1.25), glows) as Vec3;
    return vec4(inside ? out.clamp(0, 1) : display(out), 1);
  })();
  return material;
}

/** The line around them is the back of the same mesh, a little larger. */
function line(inside: boolean): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.side = THREE.BackSide;
  material.positionNode = positionLocal.add(normalLocal.normalize().mul(userData('line', 'float') as unknown as Scalar));
  material.fragmentNode = vec4(inside ? INK : display(INK), 1);
  return material;
}

/** How wide the line around somebody is who is so many metres off. Beyond a few of them there is none. */
export const lineAt = (metres: number): number => Math.min(WIDEST, metres * LINE);
export const LINED = 9;

/** On the street the colours are the numbers of the screen, and inside a block they are linear light, never brighter than white (../avatar/AvatarMaterial). */
export const sculptMaterials = {
  street: { skin: skin(false), line: line(false) },
  inside: { skin: skin(true), line: line(true) },
};
