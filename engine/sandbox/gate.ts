// The gate: a worker of the page's own between every sandbox and the page (./wire.ts has the picture).
//
// It speaks `ToGate` and `FromGate` with the main thread, which made it and believes it, and `Down`
// and `Up` with each sandbox over the port it is handed, which it believes in nothing. Every check of
// the wire is made here, on every message, before anything reaches the main thread: ./checks.ts holds
// them all and the account, ./ops.ts says what a node table may hold, and ./rule.ts is the rule the
// mesh of a block's outside is held to. This file only joins the three in a worker's scope, so that
// the tests can run the same checks with a table of their own.
//
// The rule is WASM and takes a moment to load. The worker does not wait for it at its top level,
// where the messages that come meanwhile could be lost: they are kept and handed to the gate in the
// order they came (`afterLoading` in ./rule.ts).
//
//   new Worker(new URL('./gate.ts', import.meta.url), { type: 'module' })

import { runGate } from './checks';
import type { GateScope } from './checks';
import { OPS, checkTable, tableCost, tableTextures } from './ops';
import { afterLoading, place } from './rule';

const scope = self as unknown as GateScope;
afterLoading(scope, () => runGate(scope, { OPS, checkTable, tableCost, tableTextures, place }));
