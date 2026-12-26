// A worker that gets the drawings of the blocks around, checks and unpacks them, and makes of them what is drawn (./buildingParts), for ../../systems/ClientBuildings.
//
// It keeps a drawing as it came, which is small, and unpacks it again when somebody comes near. So a page holds the solids of the blocks around the eye alone, and of all others those that are
// seen from far off.

import initMesh from '../../wasm/mv_mesh_web.js';
import { expandExterior } from './ExteriorDetail';
import { cutPaint, motionsOf, readShapes, type Motion, type Shape } from './ExteriorShapes';
import { unpack } from './FacadePreview';
import { BULK, LARGE, MIDDLE, NEAR, SMALL, STOREY, buffersOf, bulkOf, packed, partsOf, type Part, type Parts } from './buildingParts';
import { SHEETS, sheetsOf, type WallSheet } from './WallSheets';

/** What is known of how a block looks: the file its host publishes, the bytes its own program drew, or the preview alone. */
export type Drawing = { file: Uint8Array } | { raw: Uint8Array } | { preview: Uint8Array };
export type ToBuildings =
  /** The block looks like this. `version` comes back with what is said of it. */
  | { say: 'block'; id: string; version: number; x: number; z: number; size: [number, number, number]; stands: number; drawing: Drawing }
  /** The land under it has changed. */
  | { say: 'stands'; id: string; stands: number }
  | { say: 'gone'; id: string }
  /** Somebody is near it: all of it is to be there. */
  | { say: 'near'; id: string };
export type FromBuildings =
  /** What there is of a block, by the squares (`square`) that have something of it, or that its drawing cannot be read. */
  | { say: 'block'; id: string; version: number; squares: string[]; sheets: number } | { say: 'bad'; id: string; version: number }
  /** All that is seen from far off on a square of the ground, as far as it is there, and of which blocks. Without parts there is nothing any more. */
  | { say: 'square'; key: string; large: boolean; parts?: Parts; holds: [id: string, version: number][] }
  /** What a block has besides, by its storeys; the solids its light goes by, the sheets of its walls and the number of the first. */
  | { say: 'near'; id: string; version: number; storeys: Parts[]; bulk: Shape[]; sheets: WallSheet[]; first: number; shapes: number };

interface Held extends Extract<ToBuildings, { say: 'block' }> {
  /** What is seen of it from far off, by its square. */
  far: Map<string, Part[]>;
  first: number;
  /** What it was drawn as before, which is there until it is known what it is now. */
  before?: Held;
  /** Whether what is known of it is there, or somebody waits for that. */
  there: boolean; wanted: boolean;
}

/** How often the squares that have changed are handed over, in milliseconds, and how wide a piece of a storey is. */
const HANDS = 300, WIDE = 90;

/** What there is to say goes through `say`, so that a test can do without a worker. */
export function buildings(say: (message: FromBuildings, transfer?: Transferable[]) => void, ready: Promise<unknown>) {
  const known = new Map<string, Held>(), squares = new Map<string, Set<Held>>(), changed = new Set<string>(), free: number[] = [];
  let given = 0;

  const squareOf = (x: number, z: number, size: number) => `${size}:${Math.floor(x / size)},${Math.floor(z / size)}`;

  async function opened({ drawing, size }: Held): Promise<{ shapes: Shape[]; sheets: WallSheet[]; motions: Motion[] }> {
    await ready;
    if ('preview' in drawing) return { shapes: unpack(drawing.preview, size), sheets: [], motions: [] };
    if ('file' in drawing) { const { shapes, sheets } = await expandExterior(drawing.file); return { shapes: readShapes(shapes, size).shapes, sheets, motions: motionsOf(shapes, size[1]) }; }
    const { shapes } = readShapes(drawing.raw, size), { text } = cutPaint(drawing.raw);
    let sheets: WallSheet[] = [];
    // Its host has been told what is wrong with them.
    try { if (text !== undefined) sheets = sheetsOf(text); } catch { /* Then its walls are plain. */ }
    return { shapes, sheets, motions: motionsOf(drawing.raw, size[1]) };
  }

  function leaves(block: Held): void {
    for (const key of block.far.keys()) { squares.get(key)?.delete(block); changed.add(key); }
    if (block.first) free.push(block.first);
    block.first = 0;
    block.far.clear();
  }

  function passes(block: Held): void {
    if (block.before) leaves(block.before);
    block.before = undefined;
  }

  /** Sorts out what is seen of a block from far off. */
  async function look(block: Held): Promise<void> {
    let shapes: Shape[] = [], sheets: WallSheet[] = [], motions: Motion[] = [];
    try { ({ shapes, sheets, motions } = await opened(block)); } catch {
      if (known.get(block.id) !== block) return;
      passes(block);
      return say({ say: 'bad', id: block.id, version: block.version });
    }
    if (known.get(block.id) !== block) return;
    passes(block);
    leaves(block);
    if (sheets.length) block.first = free.pop() ?? 1 + SHEETS * given++;
    for (const part of partsOf(shapes, block.x, block.z, block.stands, block.first, motions)) {
      if (part.far <= NEAR) continue;
      const key = squareOf(block.x, block.z, part.far > MIDDLE ? LARGE : SMALL);
      (block.far.get(key) ?? block.far.set(key, []).get(key)!).push(part);
    }
    for (const key of block.far.keys()) { (squares.get(key) ?? squares.set(key, new Set()).get(key)!).add(block); changed.add(key); }
    block.there = true;
    say({ say: 'block', id: block.id, version: block.version, squares: [...block.far.keys()], sheets: sheets.length });
    if (block.wanted) await near(block);
  }

  async function near(block: Held): Promise<void> {
    block.wanted = !block.there;
    if (block.wanted) return;
    const { version, stands } = block, { shapes, sheets, motions } = await opened(block);
    if (known.get(block.id) !== block || block.stands !== stands) return;
    const storeys = new Map<string, Part[]>();
    for (const part of partsOf(shapes, block.x, block.z, stands, block.first, motions)) {
      if (part.far > NEAR) continue;
      const { numbers: n } = part;
      // A block that is wide has several of them side by side.
      const key = [Math.floor((n[1] + n[5]) / 2 / STOREY), Math.round(((n[0] + n[4]) / 2 - block.x) / WIDE), Math.round(((n[2] + n[6]) / 2 - block.z) / WIDE)].join();
      (storeys.get(key) ?? storeys.set(key, []).get(key)!).push(part);
    }
    const all = [...storeys.values()].map(packed);
    say({ say: 'near', id: block.id, version, storeys: all, bulk: bulkOf(shapes, BULK, motions), sheets, first: block.first, shapes: shapes.length }, all.flatMap(buffersOf));
  }

  return {
    hear(data: ToBuildings): Promise<void> | undefined {
      const { id } = data, block = known.get(id);
      if (data.say === 'block') {
        const now: Held = { ...data, far: new Map(), first: 0, before: block?.there ? block : block?.before, there: false, wanted: block?.wanted ?? false };
        known.set(id, now);
        return look(now);
      }
      if (!block) return undefined;
      if (data.say === 'gone') { passes(block); leaves(block); known.delete(id); return undefined; }
      if (data.say === 'near') return near(block).catch(() => {});
      block.stands = data.stands;
      return block.there ? look(block) : undefined;
    },
    /** Hands over the squares that have changed. */
    hand(): void {
      for (const key of changed) {
        const blocks = [...squares.get(key) ?? []], large = key.startsWith(LARGE + ':'), rows = blocks.flatMap(({ far }) => far.get(key) ?? []), parts = rows.length ? packed(rows) : undefined;
        if (!blocks.length) squares.delete(key);
        say({ say: 'square', key, large, parts, holds: blocks.map(({ id, version }) => [id, version]) }, parts && buffersOf(parts));
      }
      changed.clear();
    },
  };
}

if ('DedicatedWorkerGlobalScope' in globalThis) {
  const scope = globalThis as unknown as { onmessage: (event: { data: ToBuildings }) => void; postMessage(message: FromBuildings, transfer?: Transferable[]): void };
  const all = buildings((message, transfer = []) => scope.postMessage(message, transfer), initMesh());
  scope.onmessage = ({ data }) => void all.hear(data);
  setInterval(() => all.hand(), HANDS);
}
