// Builds one part of a sculpt after the other, each in a thread of its own beside the others (./avatar.mjs).
import { parentPort, workerData } from 'node:worker_threads';
import './node.mjs';

const { readSculpt } = await import('./files.mjs'), { formOf } = await import('./sculpt.ts');
try {
  const { parts } = await readSculpt(workerData.folder);
  parentPort.on('message', (part) => {
    try {
      const from = performance.now(), form = formOf(parts[part]);
      parentPort.postMessage({ part, form, seconds: (performance.now() - from) / 1000 }, [form.at.buffer, form.normal.buffer, form.index.buffer]);
    } catch (error) { parentPort.postMessage({ error: `${parts[part].name}: ${error.message}` }); }
  });
  parentPort.postMessage({ ready: true });
} catch (error) { parentPort.postMessage({ error: error.message }); }
