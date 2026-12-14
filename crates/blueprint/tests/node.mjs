// Runs writer.js and prelude.js under node, the way a visitor's worker runs them under a
// browser's engine: both as plain scripts in the realm the module is then imported into. The
// test `the_browsers_engine_builds_the_same_bytes_as_quickjs` compares what this prints with
// what QuickJS built.
//
//   node node.mjs <writer.js> <prelude.js> <jobs as JSON>
//
// A job is { file, params, size, assets, seed }: a module's path, then hex for params and seed
// and paths for assets. One line is printed for each: "ok <vertices> <triangles> <hex>" or
// "failed <kind>".
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runInThisContext } from 'node:vm';

const [writer, prelude, jobs] = process.argv.slice(2);
const hex = (text) => Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16));
const lines = [];
runInThisContext(readFileSync(writer, 'utf8'), { filename: 'mv:writer' });
runInThisContext(readFileSync(prelude, 'utf8'), { filename: 'mv:prelude' });
for (const job of JSON.parse(jobs)) {
  const module = await import(pathToFileURL(job.file).href);
  try {
    const built = globalThis.mvBuild(module, {
      params: hex(job.params),
      size: job.size,
      assets: job.assets.map((path) => new Uint8Array(readFileSync(path))),
      seed: hex(job.seed),
    });
    lines.push(`ok ${built.vertices} ${built.triangles} ${Buffer.from(built.buffer).toString('hex')}`);
  } catch (error) {
    lines.push(`failed ${error.kind}`);
  }
}
process.stdout.write(lines.join('\n') + '\n');
