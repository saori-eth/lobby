// How mounts are lit (../avatar/MountFinish): paint, metal, rubber and the like, in the light that all else of the
// street stands in (./surface). What makes a thing look made of something is what it mirrors, and here that is worked out and not looked up: a
// night sky, the bright line where the street meets it, dark ground, and a few soft lights. So it needs no light
// in the scene, and is a few dozen sums for each pixel that has one.
//
// What a place is made of comes from its corners, or from the pictures that were painted of a mount (../paint).
import { If, abs, array, cameraPosition, cross, dFdx, dFdy, dot, exp2, float, int, max, mix, oneMinus, positionWorld, reflect, smoothstep, vec3, vec4 } from 'three/tsl';
import type * as THREE from 'three/webgpu';
import { FINISHED, FINISHES, LOOKS, PAINTED } from '../avatar/MountFinish';
import { pictures } from '../paint/Pool';

type Scalar = THREE.Node<'float'>;
type Vec2 = THREE.Node<'vec2'>;
type Vec3 = THREE.Node<'vec3'>;

/** The ways to the soft lights: the key light, a warm one low on one side and a cool one behind on the other. And how strong they are. */
const LIGHTS = [[0.356, 0.814, -0.458], [-0.86, 0.36, 0.36], [0.62, 0.3, 0.725]] as const;
const COLORS = [vec3(1, 0.97, 0.92), vec3(1, 0.6, 0.3), vec3(0.3, 0.72, 1)];

/** What is bright goes over into white, and is not cut off there. */
const soften = (color: Vec3): Vec3 => {
  const over = max(color.sub(0.7), 0);
  return color.min(0.7).add(over.div(over.div(0.3).add(1))) as Vec3;
};

/** The street as it shows in something this rough, in a direction. */
function mirrored(way: Vec3, rough: Scalar): Vec3 {
  const blur = rough.mul(0.55).add(0.035), up = way.y;
  // Lighter towards the city around it than overhead.
  const sky = mix(vec3(0.016, 0.026, 0.045), vec3(0.17, 0.22, 0.3).mul(mix(float(1), float(0.38), smoothstep(0.1, blur.add(0.85), up))), smoothstep(blur.negate(), blur.add(0.3), up));
  // The line where they meet is as much weaker as it is wider.
  const line = exp2(up.sub(0.04).div(blur).pow2().mul(-2.4)).mul(float(0.055).div(blur.add(0.05)));
  return sky.add(vec3(0.75, 0.62, 0.55).mul(line)) as Vec3;
}

/** How a place and its spot on the pictures change from one pixel to the next. It has to be asked for outside of any branch. */
export interface Steps { right: Vec3; down: Vec3; along: Vec2; below: Vec2 }
export const steps = (dye: Vec3): Steps => ({ right: dFdx(positionWorld).toVar(), down: dFdy(positionWorld).toVar(), along: dFdx(dye.xy).toVar(), below: dFdy(dye.xy).toVar() } as unknown as Steps);

/**
 * The colour of the kind of surface `kind`, a finish or `PAINTED`, in linear light. `normal` faces the eye, and `view` is the way to it. Call it within a branch.
 */
export function finish(dye: Vec3, kind: Scalar, shade: Scalar, normal: Vec3, view: Vec3, { right, down, along, below }: Steps): Vec3 {
  const color = dye.toVar(), look = vec3(0).toVar(), lie = normal.toVar(), open = shade.toVar(), glow = float(0).toVar();
  If(kind.greaterThan(PAINTED - 0.5), () => {
    const [ground, lies] = [0, 1].map((which) => pictures.sample(dye.xy).depth(int(dye.z.add(0.5)).mul(2).add(which)).grad(along, below).toVar()) as unknown as THREE.Node<'vec4'>[], { rgb } = ground, lean = lies.xy.mul(2).sub(1).toVar();
    // From the numbers of a screen to linear light.
    color.assign(rgb.mul(rgb.mul(rgb.mul(0.305306011).add(0.682171111)).add(0.012522878)));
    look.assign(vec3(lies.z, lies.w, oneMinus(smoothstep(0.02, 0.16, abs(lies.w.sub(0.3))))));
    open.assign(ground.a.div(0.8).min(1));
    glow.assign(smoothstep(0.88, 0.98, ground.a));
    // The two ways of the pictures on this surface, told by how the place and the spot on them change together.
    const [p, q] = [cross(down, normal).toVar(), cross(normal, right).toVar()], over = p.mul(along.x).add(q.mul(below.x)).toVar(), up = p.mul(along.y).add(q.mul(below.y)).toVar();
    lean.mulAssign(shade);
    lie.assign(over.mul(lean.x.div(over.length().max(1e-10))).add(up.mul(lean.y.div(up.length().max(1e-10)))).add(normal.mul(oneMinus(dot(lean, lean)).max(0.01).sqrt())).normalize());
  }).Else(() => {
    look.assign((array(FINISHES.map((name) => vec4(LOOKS[name].rough, LOOKS[name].metal, LOOKS[name].coat, 0))).element(int(kind.sub(FINISHED - 0.5))) as unknown as THREE.Node<'vec4'>).xyz);
  });
  return lit(color, look, open, glow, lie, view, max(dot(lie, view), dot(normal, view).mul(0.7)));
}

/**
 * `look` is how rough it is, how much metal, and how much of a coat it has. `glow` is how much of it shines by itself. `faces` is how much it
 * faces the eye: what is bumped away from it is still seen no more from the side than the surface that the bump is on.
 */
function lit(dye: Vec3, look: Vec3, shade: Scalar, glow: Scalar, normal: Vec3, view: Vec3, faces: Scalar): Vec3 {
  const metal = look.y, coat = look.z;
  // From afar an edge that shines would sparkle, so it is rougher there.
  const rough = look.x.add(cameraPosition.sub(positionWorld).length().mul(0.006)).min(1).toVar() as unknown as Scalar;
  const away = oneMinus(max(faces, 0)).toVar(), grazing = away.pow2().pow2().mul(away).toVar();
  const mirror = reflect(view.negate(), normal).toVar() as unknown as Vec3;
  const key = max(dot(normal, vec3(...LIGHTS[0])), 0), open = shade.mul(shade).toVar();

  // The light of the street, darker underneath and in between. A coat keeps some of it for itself, and what is under that is deeper.
  const light = mix(float(0.14), float(0.5), normal.y.mul(0.5).add(0.5)).mul(shade).add(key.mul(0.66).mul(shade.mul(0.6).add(0.4)));
  const body = dye.mul(light).mul(oneMinus(metal.mul(0.86))).mul(oneMinus(coat.mul(0.12)));

  // A soft light shows as large and as weak as the surface is rough, and once more, small and bright, in a coat.
  const towards = vec3(...(LIGHTS.map((way) => dot(mirror, vec3(...way))) as [Scalar, Scalar, Scalar])).sub(1).toVar();
  const sharp = float(1.6).div(rough.pow2().mul(rough).add(0.004)).toVar();
  const lights = (strength: Vec3): Vec3 => COLORS[0].mul(strength.x).add(COLORS[1].mul(strength.y.mul(0.7))).add(COLORS[2].mul(strength.z.mul(0.7))) as Vec3;
  const broad = lights(exp2(towards.mul(sharp)).mul(sharp.mul(0.05).add(0.16).min(2.4)) as Vec3);
  const shine = mix(vec3(0.04), dye.mul(0.92).add(0.05), metal), glancing = grazing.mul(oneMinus(rough));
  const seen = mirrored(mirror, rough).mul(1.5).add(broad).mul(shine.add(oneMinus(shine).mul(glancing)));
  const film = grazing.mul(0.8).add(0.07).mul(coat);
  const lacquer = mirrored(mirror, float(0.03) as unknown as Scalar).mul(1.6).add(lights(exp2(towards.mul(260)).mul(5) as Vec3)).mul(film);

  const all = body.mul(oneMinus(film)).add(seen.add(lacquer).mul(open)).add(vec3(0, 0.5, 0.7).mul(away.pow2().mul(away)).mul(0.07).mul(shade));
  return soften(mix(all, dye.mul(1.4), glow) as Vec3);
}
