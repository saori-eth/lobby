// The gate: a worker of the page's own between every sandbox and the page (./wire.ts has the picture).
//
// It speaks `ToGate` and `FromGate` with the main thread, which made it and believes it, and `Down`
// and `Up` with each sandbox over the port it is handed, which it believes in nothing. Every check of
// the wire is made here, on every message, before anything reaches the main thread: ./checks.ts holds
// them all and the account, and ./ops.ts says what a node table may hold. This file only joins the
// two in a worker's scope, so that the tests can run the same checks with a table of their own.
//
//   new Worker(new URL('./gate.ts', import.meta.url), { type: 'module' })

import { runGate } from './checks';
import type { GateScope } from './checks';
import { OPS, checkTable, tableCost, tableTextures } from './ops';

runGate(self as unknown as GateScope, { OPS, checkTable, tableCost, tableTextures });
