// Has Node take the engine's sources as they are, and `three` from where the engine has it. Whoever runs something of this folder imports it first.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

const ENGINE = new URL('../../packages/engine/World.ts', import.meta.url).href;
if (!existsSync(new URL('../../packages/engine/node_modules/three', import.meta.url))) {
  console.log('WRONG: the packages that this needs are not here yet. Run `pnpm install` once, in apps/web of the same checkout.');
  process.exit(1);
}
await import('../../packages/engine/tests/resolve-ts.mjs');
registerHooks({ resolve: (name, context, next) => next(name, /^three(\/|$)/.test(name) ? { ...context, parentURL: ENGINE } : context) });
