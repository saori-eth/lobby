// Proposes the entry of a recipe for a part of a sculpt: the shape that comes the nearest to it, in whole
// millimetres, with how far it is off, where the most, and its bytes. Go on from there by hand.
//
//   node tools/mount/reduce.mjs <sculpt.mjs>                 every part, with the shape that suits it best
//   node tools/mount/reduce.mjs <sculpt.mjs> tank            one part, as each of the shapes
//   node tools/mount/reduce.mjs <sculpt.mjs> tank loft       one shape: loft, tube, turned, plate, box or ball
//
//   --entries 6         so many entries for a loft or a tube, and not as many as it takes
//   --places 8          at most so many places for its section, a profile or an outline
//   --axis 0,0,1        the axis that a loft goes along or that something is turned about
//   --from top          the side a plate is drawn on: side, top or front
//
// What is called "tank/bolts" is a detail of tank, and is left out here: it becomes paint, or is dropped.
import { existsSync, readFileSync } from 'node:fs';
import { readSculpt, soupOf } from './node.mjs';

// Whoever pipes this into something that stops reading has seen enough.
process.stdout.on('error', () => process.exit(0));
const args = process.argv.slice(2), option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? undefined : args.splice(at, 2)[1]; };
const entries = option('entries'), places = option('places'), axis = option('axis')?.split(',').map(Number), from = option('from'), [file, part, shape, more] = args, stop = (why, code = 2) => { console.error(why); process.exit(code); };
const usage = readFileSync(import.meta.filename, 'utf8').split('\nimport ')[0].split('\n').map((line) => line.slice(3)).join('\n');
if (args.includes('--help')) { console.log(usage); process.exit(0); }
if (!file || more) stop(usage);
if (!existsSync(file)) stop(`There is no file ${file}.`);
const { KINDS, costOf, own, pieces, proposals } = await import('./reduce.ts'), { shares } = await import('./measure.ts');
if (shape && !KINDS.includes(shape)) stop(`Choose the shape from ${KINDS.join(', ')}.`);
if ([entries, places].some((n) => n !== undefined && !(Number(n) >= 2 && Number(n) <= 24))) stop('--entries and --places are numbers from 2 to 24.');
if (axis && (axis.length !== 3 || axis.some((n) => !Number.isFinite(n)) || !Math.hypot(...axis))) stop('--axis is three numbers, such as 0,0,1.');
if (from && !['side', 'top', 'front'].includes(from)) stop('--from is side, top or front.');
const wish = { entries: entries && Number(entries), places: places && Number(places), axis, from }, sculpt = await readSculpt(file).catch((error) => stop(`WRONG: ${error.message}`, 1));
const written = (entry) => JSON.stringify(entry), said = ({ kind, off, most, at, bytes, notes }) => [`${kind}: ${off.toFixed(1)} mm off on average, ${Math.round(most)} at the most near ${at.join(', ')}; ${bytes} bytes`, ...notes.map((note) => `  ${note}`)].join('\n');
/** Each of the things that a part is, which is one as a rule. More than a few are a detail. */
const MOST = 4, SOLIDS = 12, each = (name) => { const all = pieces(own(sculpt, name)); return all.length > MOST ? [all.length] : all; }, many = (count) => `It is ${count} things that do not touch: paint them, or join what belongs together, or give the large ones a name each.`;
/** The best for each solid that something is made of, if it is of a few and all of them together tell it better than one shape does. */
function solidsOf(one, name, best) {
  const all = pieces(one, true);
  if (all.length < 2 || all.length > SOLIDS) return;
  const each = all.map((solid) => proposals(solid, name, wish)[0]);
  if (each.some(({ wrong }) => wrong)) return;
  const weigh = all.map(({ form }) => form.index.reduce((sum, _, i) => (i % 3 ? sum : sum + area(form, i)), 0)), whole = weigh.reduce((a, b) => a + b, 0), off = each.reduce((sum, it, i) => sum + (it.off * weigh[i]) / whole, 0), bytes = each.reduce((sum, it) => sum + it.bytes, 0), cost = costOf(one);
  if (best.wrong || cost({ off, bytes }) < cost(best)) return { each, off, bytes };
}
const area = ({ at, index }, i) => { const [a, b, c] = [0, 1, 2].map((k) => at.slice(index[i + k] * 3, index[i + k] * 3 + 3)), [u, v] = [b.map((n, k) => n - a[k]), c.map((n, k) => n - a[k])]; return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2; };
const together = ({ each, off, bytes }) => `its ${each.length} solids, an entry for each: ${off.toFixed(1)} mm off on average, ${bytes} bytes\n${each.map(({ entry, notes }) => [...notes.map((note) => `  ${note}`), written(entry)].join('\n')).join(',\n')}\n`;
if (part) {
  try {
    const all = each(part);
    if (typeof all[0] === 'number') console.log(many(all[0]));
    else for (const [i, one] of all.entries()) {
      if (all.length > 1) console.log(`${part}, thing ${i + 1} of ${all.length} that do not touch:`);
      const found = proposals(one, part, wish, shape ? [shape] : KINDS), split = !shape && solidsOf(one, part, found[0]);
      if (split) console.log(together(split));
      for (const it of found) console.log(it.wrong ? `${it.kind}: ${it.wrong}\n` : `${said(it)}\n${written(it.entry)}\n`);
    }
  } catch (error) { stop(`WRONG: ${error.message}`, 1); }
} else {
  // A quicker look, for there are many.
  wish.spots = 1200;
  const soup = soupOf(sculpt), seen = shares(soup), order = soup.names.map((name, i) => [name, seen[i]]).sort((a, b) => b[1] - a[1]);
  let [bytes, count] = [0, 0];
  for (const [name, share] of order.filter(([name]) => !name.includes('/'))) {
    const all = each(name), title = `${name} (${(share * 100).toFixed(1)} % of what is seen)`;
    if (typeof all[0] === 'number') { console.log(`${title}: ${many(all[0])}\n`); continue; }
    for (const [i, one] of all.entries()) {
      const best = proposals(one, name, wish)[0], which = all.length > 1 ? `${title}, thing ${i + 1} of ${all.length}` : title, split = solidsOf(one, name, best);
      if (best.wrong && !split) { console.log(`${which}: ${best.wrong}\n`); continue; }
      bytes += (split ?? best).bytes;
      count += split ? split.each.length : 1;
      console.log(split ? `${which} as ${together(split)}` : `${which} as a ${said(best)}\n${written(best.entry)}\n`);
    }
  }
  const details = order.filter(([name]) => name.includes('/'));
  if (details.length) console.log(`Details, for paint: ${details.map(([name, share]) => `${name} (${(share * 100).toFixed(1)} %)`).join(', ')}.`);
  console.log(`${count} entries come to ${bytes} bytes. A recipe has room for 4096, with its paint.`);
}
process.exit(0);
