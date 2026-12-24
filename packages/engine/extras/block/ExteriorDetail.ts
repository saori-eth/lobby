// The outside of a block as its host sends it, compressed with zlib. Group matching
// bytes across shapes, so runs of identical finishes and dimensions stay cheap.
const LIMIT = 16384;
const MAX_SHAPES = 512;
const MAX_RECORD = 74;

function length(kind: number, points: number): number {
  if (kind === 4 && points >= 3 && points <= 16) return 10 + points * 4;
  if (kind === 0 || kind === 3) return 18;
  if (kind === 1 || kind === 2) return 22;
  throw Error('Invalid shape');
}

/** Report the compressed size even when the drawing is too large to publish. */
interface Compression {
  compressedBytes: number | null;
  exterior?: Uint8Array;
}

export function exteriorReport(bytes: number | null | undefined): { text: string; refused: boolean } | undefined {
  if (bytes === undefined || bytes === 0) return;
  if (bytes !== null && bytes <= LIMIT) {
    return { text: `Compressed exterior uses ${bytes} of ${LIMIT} bytes.`, refused: false };
  }
  if (bytes === null) return { text: 'Exterior compression unavailable. The host cannot check its size.', refused: true };
  return {
    text: `Compressed exterior is ${bytes} bytes, over the ${LIMIT}-byte limit. Reduce it by at least ${bytes - LIMIT} ${bytes - LIMIT === 1 ? 'byte' : 'bytes'}.`,
    refused: true,
  };
}

/** Only called on an already checked outside. A host must refuse a drawing it cannot measure. */
export async function compressExterior(raw: Uint8Array): Promise<Compression> {
  if (!raw.length) return { compressedBytes: 0 };
  try {
    const records: Uint8Array[] = [];
    for (let i = 0; i < raw.length;) {
      const end = i + length(raw[i], raw[i + 5]);
      if (end > raw.length || records.length >= MAX_SHAPES) return { compressedBytes: null };
      records.push(raw.subarray(i, end));
      i = end;
    }
    const bytes = new Uint8Array(raw.length + 2);
    new DataView(bytes.buffer).setUint16(0, records.length, true);
    let to = 2;
    for (let column = 0; column < MAX_RECORD; column++) {
      for (const record of records) if (column < record.length) bytes[to++] = record[column];
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
    const packed = new Uint8Array(await new Response(stream).arrayBuffer());
    return { compressedBytes: packed.length, exterior: packed.length <= LIMIT ? packed : undefined };
  } catch {
    return { compressedBytes: null };
  }
}

/** Bound inflation before unpacking. The caller still has to run the mesh rule. */
export async function expandExterior(packed: Uint8Array): Promise<Uint8Array> {
  if (!packed.length || packed.length > LIMIT) throw Error('Invalid exterior length');
  const reader = new Blob([packed.slice()]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const bytes = new Uint8Array(2 + MAX_SHAPES * MAX_RECORD);
  let end = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (end + value.length > bytes.length) {
      await reader.cancel();
      throw Error('Oversized exterior');
    }
    bytes.set(value, end);
    end += value.length;
  }
  const count = new DataView(bytes.buffer).getUint16(0, true);
  if (!count || count > MAX_SHAPES || end < 2 + count * 6) throw Error('Invalid shape count');
  const offsets = [0];
  for (let i = 0; i < count; i++) {
    offsets.push(offsets[i] + length(bytes[2 + i], bytes[2 + 5 * count + i]));
  }
  if (offsets[count] !== end - 2) throw Error('Invalid exterior length');
  const raw = new Uint8Array(end - 2);
  let from = 2;
  for (let column = 0; column < MAX_RECORD; column++) {
    for (let i = 0; i < count; i++) {
      if (offsets[i] + column < offsets[i + 1]) raw[offsets[i] + column] = bytes[from++];
    }
  }
  return raw;
}
