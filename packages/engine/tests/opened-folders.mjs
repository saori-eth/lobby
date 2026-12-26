// A folder as a browser hands it over from `showDirectoryPicker`, for tests with no browser.

const text = (bytes) => new TextDecoder().decode(bytes);

/** It is made of this map: names, with the text of a file or a map for a folder. Whatever is written goes into the map. */
export function handle(files, name = 'garden') {
  const missing = () => { throw new DOMException('not there', 'NotFoundError'); };
  return {
    name,
    keys: () => (async function* () { yield* files.keys(); })(),
    async getDirectoryHandle(part, { create = false } = {}) {
      if (!files.has(part) && !create) missing();
      if (!files.has(part)) files.set(part, new Map());
      const inner = files.get(part);
      if (!(inner instanceof Map)) throw new DOMException('a file', 'TypeMismatchError');
      return handle(inner, part);
    },
    async getFileHandle(part, { create = false } = {}) {
      if (!files.has(part) && !create) missing();
      if (files.get(part) instanceof Map) throw new DOMException('a folder', 'TypeMismatchError');
      if (!files.has(part)) files.set(part, '');
      return {
        getFile: async () => new File([files.get(part)], part, { lastModified: 7 }),
        createWritable: async () => ({ write: async (data) => void files.set(part, typeof data === 'string' ? data : text(data)), close: async () => {} }),
      };
    },
    async removeEntry(part) {
      if (!files.delete(part)) missing();
    },
  };
}
