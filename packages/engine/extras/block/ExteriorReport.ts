// What an author is told of the size of the drawing that their host publishes (./ExteriorDetail). It imports nothing, so that a host can say it before it has an engine.

/** The most bytes of a published drawing, compressed (`Facade::EXTERIOR_BYTES`). */
export const LIMIT = 16384;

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
