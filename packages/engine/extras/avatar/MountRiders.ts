// What the others are seen on. Whoever says no file is on what their statement says at once. Whoever says one, which has the recipe of their own mount
// (../../systems/ClientPersonFiles), is seen on that very mount and never on another in its place, so they are waited for until it can be drawn as itself:
// its file is here, its mesh is made and it is painted.
//
// - Nobody saw them before: they are not in the picture meanwhile. Then they are there, in the saddle.
// - They were on their feet: they stay so, and then get on.
// - They rode something else: they stay on that, and then are on the new one.
//
// NOBODY IS WAITED FOR LONGER THAN `HELD_MS`. By then a mount that has its mesh is there in plain colours. Whoever has none floats along without it, as does
// at once whoever does not have the file they say, or whose file is no good or longer than one may be. If it can be drawn after all, they are on it from then on.
//
// WHAT COMES IS A STRANGER'S. It is read like any other mount as it is first needed, and one that cannot be read or has no mesh is no good from then on.
//
// Whom to ask for a file, and when, is not said here: everybody is, as soon as they are linked and say it. The nearest come first to have it read and built.
import type { MountDesign } from './MountDesign';
import { unpackMount } from './MountDesign';
import { ridden } from './MountMesh';
import type { MountModel } from './MountModel';
import { calledBy, mountOf } from './MountStock';

const HELD_MS = 3000;
/** So many files that are no good are remembered as that. */
const BAD = 256;
/** So many meshes are worked out at a time. */
const ABREAST = 4;

/** What somebody is seen on. */
export type Seen = MountDesign | 'floating' | undefined;

/** The others, by their peer, for ../../systems/ClientMounts to say and to do. */
export interface Others {
  /** How far away they are in metres, or nothing while they would be in no picture. */
  far(peer: string): number | undefined;
  /** The code of what they are seen on. */
  rides(peer: string): string | undefined;
  /** Keeps them out of the picture until `see`, if they have not been in one yet. */
  hold(peer: string): void;
  see(peer: string, on: Seen): void;
  /** The file that somebody says so, if it is here. */
  file(said: string): Uint8Array | undefined;
  /** Whether they could not be had to bring the file that they say. */
  missed(peer: string): boolean;
  /** Whether this mount is painted, or never will be. */
  painted(model: MountModel): boolean;
}

/** Somebody who is waited for. */
interface Waiting {
  /** What they say of the file it is in. */
  file: string;
  design?: MountDesign;
  /** Until when. The time begins as they would first be seen. */
  until?: number;
  /** They were waited for long enough. */
  floats?: boolean;
}

/** A recipe as `MountDesign.code` has it. */
const codeOf = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

/** What is drawn for a design: that of somebody who rides the same, if there is one. */
const shown = (design: MountDesign): MountDesign => ridden(design) ?? design;

export class MountRiders {
  readonly #others: Others;
  readonly #waiting = new Map<string, Waiting>();
  /** The files whose meshes are being worked out. */
  readonly #building = new Set<string>();
  /** Those that are no good. */
  readonly #bad = new Set<string>();

  constructor(others: Others) {
    this.#others = others;
  }

  /** The statement of the person at `peer` says this mount, and this of the file it is in: '' is one that no mount can have. */
  told(peer: string, mount: unknown, said?: string): void {
    const { rides, see, hold, file } = this.#others, before = this.#waiting.get(peer);
    this.#waiting.delete(peer);
    if (said === undefined) return void (rides(peer) !== undefined && calledBy(mount) === rides(peer) || see(peer, mountOf(mount)));
    if (!said || this.#bad.has(said)) return see(peer, 'floating');
    const bytes = file(said);
    if (bytes && codeOf(bytes) === rides(peer)) return;
    // Whoever says one thing after the other is not waited for any longer.
    this.#waiting.set(peer, { file: said, until: before?.until, floats: before?.floats });
    if (!before?.floats) hold(peer);
  }

  left(peer: string): void {
    this.#waiting.delete(peer);
  }

  /** Goes on with whoever is waited for. Call it before the others are moved, so that whoever is seen now is in their place. */
  update(now: number): void {
    if (!this.#waiting.size) return;
    const { far, see, painted, file, missed } = this.#others;
    const order = [...this.#waiting].map(([peer, one]) => ({ peer, one, away: far(peer) })).sort((a, b) => (a.away ?? 1e9) - (b.away ?? 1e9));
    let read = false;
    for (const { peer, one, away } of order) {
      if (away !== undefined) one.until ??= now + HELD_MS;
      // It takes some milliseconds to read one, so there is one to a picture.
      const bytes = one.design || read ? undefined : file(one.file);
      if (bytes) {
        read = true;
        one.design = unpackMount(codeOf(bytes));
        if (!one.design) this.#spoil(one.file);
        // It came too late, and has its time to be painted as well.
        else if (one.floats) one.until = now + HELD_MS;
      }
      const over = one.until !== undefined && now >= one.until, model = one.design && shown(one.design).model, there = !!one.design && (!model || model.ready);
      if (model && !there) this.#build(one.file, model);
      if (this.#bad.has(one.file)) this.#done(peer, 'floating');
      else if (there && (!model || painted(model) || over)) this.#done(peer, one.design);
      else if ((over || missed(peer)) && !one.floats) {
        one.floats = true;
        see(peer, 'floating');
      }
    }
  }

  /** Says of each mount that has its mesh and is waited for how far away it will be. */
  *made(): Iterable<[MountModel, number]> {
    for (const [peer, { design }] of this.#waiting) {
      const model = design && shown(design).model, away = this.#others.far(peer);
      if (model?.ready && away !== undefined) yield [model, away];
    }
  }

  #done(peer: string, on: Seen): void {
    this.#waiting.delete(peer);
    this.#others.see(peer, on);
  }

  #build(file: string, model: MountModel): void {
    if (this.#building.size >= ABREAST || this.#building.has(file)) return;
    this.#building.add(file);
    void model.bring().then((there) => {
      this.#building.delete(file);
      if (!there) this.#spoil(file);
    });
  }

  #spoil(file: string): void {
    this.#bad.add(file);
    if (this.#bad.size > BAD) this.#bad.delete(this.#bad.values().next().value!);
  }
}
