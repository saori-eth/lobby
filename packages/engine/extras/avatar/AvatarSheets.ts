import type * as THREE from 'three';
import type { Avatar } from './Avatar';
import { isWorn, type Design } from './AvatarDesign';

// A slot holds a drawing. Any number of people can use it in one draw.
export const SLOTS = 64;
/** What is told of an instance in whole numbers has with it how much of the person is gone (`Avatar.gone`), as a part of one that never makes a whole one. */
export const PART = 0.999;

export interface Sheet {
  readonly capacity?: number;
  paint(slot: number, design: Design): void;
  draw(people: Avatar[], slots: Map<string, number>, eye: THREE.Vector3): void;
  dispose(): void;
}

class Page {
  readonly slots = new Map<string, number>();
  readonly people: Avatar[] = [];
  readonly active = new Set<string>();
  readonly sheet: Sheet;

  constructor(sheet: Sheet) { this.sheet = sheet; }

  // A drawing can temporarily leave the view or cross a distance boundary.
  // Repainting a tile also uploads its whole texture. Fill unused slots
  // together on the same page and reuse the other pages unchanged.
  space(): boolean {
    const capacity = this.sheet.capacity ?? SLOTS;
    if (this.slots.size < capacity) return true;
    for (const code of this.slots.keys()) {
      if (!this.active.has(code) && !isWorn(code)) this.slots.delete(code);
    }
    return this.slots.size < capacity;
  }

  add(person: Avatar): void {
    const design = person.design!;
    if (!this.slots.has(design.code)) {
      const used = new Set(this.slots.values());
      let slot = 0;
      while (used.has(slot)) slot++;
      this.sheet.paint(slot, design);
      this.slots.set(design.code, slot);
    }
    this.active.add(design.code);
    this.people.push(person);
  }
}

class Pages {
  readonly pages = new Set<Page>();
  readonly assigned = new Map<string, Page>();
  readonly pending: Avatar[] = [];
}

/** Each scene parent has its own batches. Inside a block this preserves both
 * the block's origin and the visibility of people the program draws itself. */
export class AvatarSheets {
  readonly #parents = new Map<THREE.Object3D, Pages>();
  readonly #create: (parent: THREE.Object3D, inside: boolean) => Sheet;
  constructor(create: (parent: THREE.Object3D, inside: boolean) => Sheet) { this.#create = create; }

  draw(people: Avatar[], eye: THREE.Vector3, street: THREE.Group): void {
    for (const group of this.#parents.values()) {
      for (const page of group.pages) {
        page.people.length = 0;
        page.active.clear();
      }
    }
    // Reserve returning designs first. A person leaving the frame must not
    // move everybody after them into a different texture.
    for (const person of people) {
      const parent = person.where === 'inside' ? person.object.parent! : street;
      let group = this.#parents.get(parent);
      if (!group) this.#parents.set(parent, group = new Pages());
      const page = group.assigned.get(person.design!.code);
      if (page) page.add(person);
      else group.pending.push(person);
    }
    for (const [parent, group] of this.#parents) {
      const { assigned, pages, pending } = group;
      const available = pages.values();
      let next = available.next().value;
      for (const person of pending) {
        const code = person.design!.code;
        let page = assigned.get(code);
        if (!page) {
          while (next && !next.space()) next = available.next().value;
          if (!next) {
            next = new Page(this.#create(parent, parent !== street));
            pages.add(next);
          }
          page = next;
          assigned.set(code, page);
        }
        page.add(person);
      }
      pending.length = 0;
      for (const [code, page] of assigned) if (!page.slots.has(code)) assigned.delete(code);
      for (const page of pages) {
        if (page.people.length) page.sheet.draw(page.people, page.slots, eye);
        else {
          for (const key of page.slots.keys()) assigned.delete(key);
          page.sheet.dispose();
          pages.delete(page);
        }
      }
      if (!pages.size) this.#parents.delete(parent);
    }
  }

  dispose(): void {
    for (const group of this.#parents.values()) for (const page of group.pages) page.sheet.dispose();
    this.#parents.clear();
  }
}
