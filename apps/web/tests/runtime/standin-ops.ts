// A stand-in for engine/sandbox/ops.ts with the same signatures, so that the gate's tests do not move
// when the real table of operations does. Five operations: enough to refuse a table for each reason
// the wire names (an unknown operation, a dead texture or uniform, too long, too dear, the wrong use).

import type { NodeTable, TableUse } from 'mv-engine/sandbox/wire';

export const OPS: Readonly<Record<string, { r?: 'tex' | 'uni'; cost: number; only?: TableUse }>> = {
  const: { cost: 1 },
  add: { cost: 1 },
  tex: { r: 'tex', cost: 4 },
  uni: { r: 'uni', cost: 1 },
  sceneColor: { cost: 1, only: 'post' },
};

export function checkTable(table: unknown, limits: { nodes: number; nodeCost: number }, alive: (kind: 'tex' | 'uni', id: number) => boolean, use: TableUse): string | null {
  if (!Array.isArray(table)) return 'a table is a list';
  if (table.length === 0 || table.length > limits.nodes) return `a table has 1 to ${limits.nodes} entries`;
  let cost = 0;
  for (let at = 0; at < table.length; at += 1) {
    const entry: unknown = table[at];
    if (typeof entry !== 'object' || entry === null) return 'an entry is no record';
    const { o, r } = entry as { o?: unknown; r?: unknown };
    if (typeof o !== 'string' || !Object.prototype.hasOwnProperty.call(OPS, o)) return 'an operation is not in the table';
    const op = OPS[o];
    if (op.only && op.only !== use) return `${o} is for ${op.only} only`;
    if (op.r && (typeof r !== 'number' || !alive(op.r, r))) return `${o} reads a ${op.r} that is not there`;
    if ((cost += op.cost) > limits.nodeCost) return 'the table costs too much';
  }
  return null;
}

export function tableTextures(table: NodeTable): number[] {
  const found: number[] = [];
  for (const entry of table) if (OPS[entry.o].r === 'tex' && !found.includes(entry.r as number)) found.push(entry.r as number);
  return found;
}
