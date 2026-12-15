// The engine's sources import each other without an extension (`from '../core/System'`), as the page's
// bundler resolves them. Node resolves no such import by itself, so a test imports this file first: from
// then on a relative import that names no file is tried again with `.ts` added, and then with `.js`, which
// is what the generated modules of ../wasm are. The hook reaches only what is imported after it was
// registered, so a test imports the sources with `await import(...)`, below its import of this file.

import { registerHooks } from 'node:module';

/** The extensions tried, in turn, for a relative import that names no file. */
const EXTENSIONS = ['.ts', '.js'];

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND' || !/^\.{1,2}\//.test(specifier)) throw error;
      for (const extension of EXTENSIONS) {
        try {
          return nextResolve(specifier + extension, context);
        } catch (again) {
          if (again?.code !== 'ERR_MODULE_NOT_FOUND') throw again;
        }
      }
      throw error;
    }
  },
});
