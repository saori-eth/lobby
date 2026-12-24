// What is worked out beside the page for whoever is painted, so that no picture of the world waits for it: see ./Crew, which has workers do it (./PaintWorker).
import { Build } from '../avatar/MountBuild';
import { meshOf, sheetOf, type Drawn, type MountSheet } from '../avatar/MountPlan';
import { compileRecipe, unpackRecipe } from '../avatar/MountRecipe';
import { planFile, type SculptPlan } from '../sculpt/SculptPlan';

/** The mesh of a mount and what there is to paint of it, from its packed recipe, and both of an avatar, from its file. */
export interface Plans { mesh: Drawn; sheet: MountSheet; sculpt: SculptPlan }
export type Wanted = keyof Plans;

/** The last mounts that were worked out. Whoever wants the mesh of one wants to have it painted soon. */
const builds = new Map<string, Build>();
export const BUILDS = 4;
function buildOf(bytes: Uint8Array): Build {
  const key = bytes.join(), build = builds.get(key) ?? new Build(compileRecipe(unpackRecipe(bytes)).recipe);
  builds.delete(key);
  builds.set(key, build);
  if (builds.size > BUILDS) builds.delete(builds.keys().next().value!);
  return build;
}

const how: { [What in Wanted]: (bytes: Uint8Array) => Plans[What] } = {
  mesh: (bytes) => meshOf(buildOf(bytes)),
  sheet: (bytes) => sheetOf(buildOf(bytes)),
  sculpt: (bytes) => {
    const plan = planFile(bytes);
    if (!plan) throw new Error('This is no sculpted avatar.');
    return plan;
  },
};
/** Works it out here and now. */
export const work = <What extends Wanted>(what: What, bytes: Uint8Array): Plans[What] => how[what](bytes);
