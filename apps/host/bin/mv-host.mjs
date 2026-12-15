#!/usr/bin/env node
// The command `mv-host`. Node takes the types off `src/main.ts` as it loads it, so there is no build.

import { readyWasm } from '../../../engine/prebuilt.ts';

// Loaded only now: it imports the engine's WASM, which a fresh checkout does not have yet.
readyWasm();
const { main } = await import('../src/main.ts');

const status = await main(process.argv.slice(2));
process.exitCode = status;
// Whatever still holds the process open once the command has ended must not keep it from exiting.
setTimeout(() => process.exit(status), 2000).unref();
