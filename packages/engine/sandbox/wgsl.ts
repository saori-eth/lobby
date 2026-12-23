// Shader text that a block writes: a few functions of WGSL that one entry of a node table calls.
//
// A block's program may write part of a surface as WGSL (`wgslFn` of 'three/tsl' in the sandbox) where
// the operations of ./ops.ts are not enough: a loop that marches a ray, a noise of its own. The text
// crosses in the entry that calls it (`w` of a NodeEntry, ./wire.ts). The gate holds it to
// `checkWgsl`, which reads it whole and refuses what this file does not know; the page writes what
// three is given with `rewriteWgsl`, from the same reading. This file imports nothing, so the gate's
// worker and the page read one text.
//
// WHAT A TEXT MAY BE. Functions (`fn`) and constants (`const`) and nothing else at the top, in plain
// ASCII. The first function is the one the entry calls, as in three's `wgslFn`, with the entry's inputs in order; it returns a
// value of a type three knows (f32, i32, u32, bool, a vector of those, a square matrix of f32). The inputs may also
// be sampled textures and samplers. Inside a function: `let`, `var`, `const`, `if`, `switch`, `loop`, `for`,
// `while`, `break`, `continue`, `return`, `discard`, the arithmetic, the types and the functions of
// the language that `BUILTINS` lists. No attribute (`@`), no `var<...>` of another address space, no
// storage texture, no derivative, no pointer, no struct; a member is a swizzle; an array holds at most
// `MAX_ARRAY_ELEMENTS` numbers.
//
// NAMES. Every name of the author's is written anew with a prefix of the page's (`mv<k>_`), and every
// name that is not the author's is one of the language's own. A name the text uses must be one it
// declares somewhere (a function, a constant, a parameter, a `let`, `var` or `const`), so that one of
// three's is refused here by its name and not by the compiler. So the text reaches nothing of the
// shader three writes around it: a name of three's that the author writes is a name of theirs, which
// the text either declares or which does not exist. What a text cannot be checked for here, types and
// scopes, the shader compiler refuses, and that costs the block its own surface and nothing else.
//
// TIME. A shader that does not end stops the GPU of the visitor's whole computer, and a browser whose
// GPU was lost a few times turns off WebGPU and WebGL for every page until it is started again (seen
// in Chrome 160). So no text the page runs can run for long. WGSL has no recursion, and its only loops
// are `loop`, `for` and `while`. The page adds a counter to every call (`mv<k>c`, one for each text,
// set anew when the entry is called): at the top of each function and of each loop's body it adds that
// stretch's cost (`stretchCost`), and once more than the call budget is spent, a loop breaks and a function
// returns zeros. Between two counts there is only straight code, as long as the text at most. So one
// call does at most about its budget in units of work and then the stretch it is in, whatever the text
// says. A text that has spent its budget draws wrong and not slowly: its author sees that in a picture.
// The entry's cost in its table (./ops.ts COST) is what the text can spend: its whole work, at most the
// budget. A plain counted `for` (`var i = 0; i < 4; i++`, see `countedTurns`) costs its turns times one
// turn's work, loops in loops multiplied; any other loop costs the whole budget, since the page cannot
// tell how often it turns. The counter stays the bound either way.
//
// A unit is one operator or one call, about what one arithmetic entry of a table costs.

/** The most characters of one entry's text, and of all the distinct texts of one table together. */
export const MAX_WGSL_CHARS = 16_384;
export const MAX_WGSL_TABLE_CHARS = 32_768;
/** The units one call of a text may spend. */
export const WGSL_BUDGET = 1024;
/** The most numbers one array of a text may hold, arrays in arrays counted together. */
export const MAX_ARRAY_ELEMENTS = 256;
/** The deepest brackets may nest in a text. */
export const MAX_NESTING = 64;
/** The most parameters of the function an entry calls: the most inputs of an entry. */
export const MAX_WGSL_PARAMS = 24;
export const SAMPLED_BUDGET = 8192;
const READS = new Set(['textureLoad', 'textureSampleLevel']);
const budget = (fn: Fn): number => fn.params.some(p => p.startsWith('texture_')) ? SAMPLED_BUDGET : WGSL_BUDGET;

/** What a text that passed is: the types of the called function's parameters and of its result, as three names them, and its cost. */
export interface WgslShape { params: string[]; result: string; cost: number }

/** What three is given for a text: the function the entry calls, and everything else of the text with the counter. */
export interface WgslWritten { main: string; rest: string }

const KEYWORDS = new Set(['fn', 'let', 'var', 'const', 'return', 'if', 'else', 'switch', 'case', 'default', 'loop', 'for', 'while', 'break',
  'continue', 'continuing', 'discard', 'true', 'false']);
const SCALARS = new Set(['f32', 'i32', 'u32', 'bool']);
/** The names of types, and how many numbers one value of each holds. `vec3` without its element type is taken in a constructor. */
const TYPES = new Map<string, number>([['f32', 1], ['i32', 1], ['u32', 1], ['bool', 1]]);
for (const n of [2, 3, 4]) {
  TYPES.set(`vec${n}`, n);
  for (const s of ['f', 'i', 'u']) TYPES.set(`vec${n}${s}`, n);
  for (const r of [2, 3, 4]) { TYPES.set(`mat${n}x${r}`, n * r); TYPES.set(`mat${n}x${r}f`, n * r); }
}
const BUILTINS = new Set(('abs acos acosh asin asinh atan atan2 atanh ceil clamp cos cosh cross degrees determinant distance dot exp exp2 '
  + 'faceForward floor fma fract inverseSqrt ldexp length log log2 max min mix normalize pow radians reflect refract round saturate select '
  + 'sign sin sinh smoothstep sqrt step tan tanh transpose trunc all any countLeadingZeros countOneBits countTrailingZeros extractBits '
  + 'firstLeadingBit firstTrailingBit insertBits reverseBits pack4x8snorm pack4x8unorm pack2x16snorm pack2x16unorm pack2x16float '
  + 'unpack4x8snorm unpack4x8unorm unpack2x16snorm unpack2x16unorm unpack2x16float bitcast quantizeToF16 textureDimensions textureSampleLevel textureLoad textureNumLevels sampler texture_2d texture_2d_array texture_depth_2d').split(' '));
/** Names the language has that a text may not use, with why: said rather than written anew, so the author learns it here. */
const REFUSED: Record<string, string> = {
  struct: 'a struct', alias: 'an alias', override: 'an override', enable: 'an extension', requires: 'an extension', diagnostic: 'a diagnostic',
  ptr: 'a pointer', atomic: 'an atomic', dpdx: 'a derivative', dpdy: 'a derivative', fwidth: 'a derivative', dpdxCoarse: 'a derivative',
  dpdyCoarse: 'a derivative', fwidthCoarse: 'a derivative', dpdxFine: 'a derivative', dpdyFine: 'a derivative', fwidthFine: 'a derivative',
  textureSample: 'a texture', textureStore: 'a texture', f16: 'a half float',
};
/** The types three takes for a parameter or a result of the called function, as three's WGSL parser names them. */
const THREE_TYPES = new Set(['f32', 'i32', 'u32', 'bool', 'mat2x2<f32>', 'mat2x2f', 'mat3x3<f32>', 'mat3x3f', 'mat4x4<f32>', 'mat4x4f']);
for (const n of [2, 3, 4]) for (const [s, f] of [['f32', 'f'], ['i32', 'i'], ['u32', 'u'], ['bool', 'b']]) { THREE_TYPES.add(`vec${n}<${s}>`); if (f !== 'b') THREE_TYPES.add(`vec${n}${f}`); }

const OPERATORS = ['>>=', '<<=', '->', '&&', '||', '==', '!=', '<=', '>=', '<<', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '++', '--',
  '+', '-', '*', '/', '%', '&', '|', '^', '!', '~', '<', '>', '=', '(', ')', '{', '}', '[', ']', ',', ';', ':', '.'];
/** What counts as one unit: an operator. A call counts where a name is followed by `(`. */
const WORK = new Set(['+', '-', '*', '/', '%', '&', '|', '^', '!', '~', '<', '>', '<=', '>=', '==', '!=', '&&', '||', '<<', '=', '+=', '-=', '*=',
  '/=', '%=', '&=', '|=', '^=', '>>=', '<<=', '++', '--', '[']);
const SWIZZLE = /^(?:[xyzw]{1,4}|[rgba]{1,4})$/;
const NUMBER = /^(?:0[xX][0-9a-fA-F]+[iu]?|(?:[0-9]+\.[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?f?|[0-9]+[eE][+-]?[0-9]+f?|[0-9]+[iuf]?)/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

interface Token { s: string; kind: 'name' | 'number' | 'op'; line: number; space: boolean }

class Refused extends Error {}
const refuse = (line: number, why: string): never => { throw new Refused(`line ${line}: ${why}`); };

function tokens(text: string): Token[] {
  const odd = /[^\t\n\r\x20-\x7e]/.exec(text);
  if (odd !== null) refuse(text.slice(0, odd.index).split('\n').length, 'a character that is not plain ASCII');
  const out: Token[] = [];
  let at = 0, line = 1, space = false, depth = 0;
  while (at < text.length) {
    const c = text.charCodeAt(at);
    if (c === 10) { line += 1; at += 1; space = true; continue; }
    if (c === 32 || c === 9 || c === 13) { at += 1; space = true; continue; }
    if (c < 32 || c > 126) refuse(line, 'a character that is not plain ASCII');
    if (text.startsWith('//', at)) { while (at < text.length && text.charCodeAt(at) !== 10) at += 1; space = true; continue; }
    if (text.startsWith('/*', at)) {
      let depth = 0;
      do {
        if (text.startsWith('/*', at)) { depth += 1; at += 2; } else if (text.startsWith('*/', at)) { depth -= 1; at += 2; } else { if (text.charCodeAt(at) === 10) line += 1; at += 1; }
        if (at >= text.length && depth > 0) refuse(line, 'a comment that is not closed');
      } while (depth > 0);
      space = true;
      continue;
    }
    const rest = text.slice(at, at + 64);
    let s: string | undefined, kind: Token['kind'];
    const number = /^[0-9]/.test(rest) || /^\.[0-9]/.test(rest) ? NUMBER.exec(rest) : null;
    if (number) { s = number[0]; kind = 'number'; if (/^[A-Za-z0-9_.]/.test(text.slice(at + s.length, at + s.length + 1))) refuse(line, `a number the page does not read: \`${rest.slice(0, 12)}\``); }
    else if (NAME.test(rest)) { s = NAME.exec(text.slice(at, at + 256))![0]; kind = 'name'; if (s.length > 64) refuse(line, 'a name of more than 64 characters'); }
    else { s = OPERATORS.find((op) => text.startsWith(op, at)); kind = 'op'; if (s === undefined) refuse(line, `\`${text[at]}\` is not part of what a text may hold`); }
    if (s === '(' || s === '[' || s === '{') { if ((depth += 1) > MAX_NESTING) refuse(line, `brackets nested more than ${MAX_NESTING} deep`); }
    else if (s === ')' || s === ']' || s === '}') depth -= 1;
    out.push({ s: s!, kind: kind!, line, space });
    space = false;
    at += s!.length;
  }
  return out;
}

/**
 * A stretch of straight code that is counted at its top: a function's body outside its loops, or one turn of a loop, with the
 * stretch it stands in and how many turns it runs there (`countedTurns`; 1 for a function's body).
 */
interface Stretch { open: number; cost: number; loop: boolean; fn: Fn; calls: string[]; parent: Stretch | null; turns: number }
interface Fn { name: string; at: number; end: number; params: string[]; result: string | null; cost: number }
interface Reading { tokens: Token[]; fns: Fn[]; stretches: Stretch[]; renamed: Set<number> }

/**
 * Reads a type at `i`: its text as written without spaces, how many numbers it holds and where it ends. `>` closes one
 * template, and `>>` two.
 */
function readType(t: Token[], i: number): { text: string; numbers: number; end: number } {
  const at = t[i];
  if (at === undefined || at.kind !== 'name') return refuse(at?.line ?? 0, 'a type was expected');
  if (at.s === 'array') {
    if (t[i + 1]?.s !== '<') refuse(at.line, 'an array type is written array<type, count>');
    const inner = readType(t, i + 2);
    if (t[inner.end]?.s !== ',' || t[inner.end + 1]?.kind !== 'number' || t[inner.end + 2]?.s !== '>') refuse(at.line, 'an array type is written array<type, count>, with a number for its count');
    const count = Number.parseInt(t[inner.end + 1].s, 10);
    const numbers = inner.numbers * count;
    if (!(count >= 1) || numbers > MAX_ARRAY_ELEMENTS) refuse(at.line, `an array may hold at most ${MAX_ARRAY_ELEMENTS} numbers`);
    return { text: `array<${inner.text},${count}>`, numbers, end: inner.end + 3 };
  }
  const size = TYPES.get(at.s);
  if (size === undefined) return refuse(at.line, `\`${at.s}\` is not a type a text may use`);
  if (t[i + 1]?.s === '<' && /^(vec|mat)[2-4](x[2-4])?$/.test(at.s)) {
    const scalar = t[i + 2];
    if (scalar === undefined || !SCALARS.has(scalar.s) || t[i + 3]?.s !== '>') refuse(at.line, `\`${at.s}<...>\` takes f32, i32, u32 or bool`);
    return { text: `${at.s}<${scalar.s}>`, numbers: size, end: i + 4 };
  }
  if (/^(vec|mat)[2-4](x[2-4])?$/.test(at.s)) refuse(at.line, `\`${at.s}\` as a type is written with its element type, as \`${at.s}<f32>\` or \`${at.s}f\``);
  return { text: at.s, numbers: size, end: i + 1 };
}

/** The place of the token that closes the bracket opened at `i`. */
function closing(t: Token[], i: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const open: string[] = [];
  for (let k = i; k < t.length; k++) {
    const s = t[k].s;
    if (t[k].kind !== 'op') continue;
    if (s in pairs) open.push(pairs[s]);
    else if (s === ')' || s === ']' || s === '}') {
      if (open.pop() !== s) refuse(t[k].line, `\`${s}\` closes nothing that is open`);
      if (open.length === 0) return k;
    }
  }
  return refuse(t[i].line, `\`${t[i].s}\` is not closed`);
}

function read(text: string): Reading {
  if (typeof text !== 'string') throw new Refused('the text is not a string');
  if (text.length > MAX_WGSL_CHARS) throw new Refused(`the text has ${text.length} characters: the most is ${MAX_WGSL_CHARS}`);
  const t = tokens(text);
  const fns: Fn[] = [];
  const stretches: Stretch[] = [];
  const renamed = new Set<number>();
  const declared = new Set<string>();
  const name = (k: number, what: string): string => {
    const at = t[k];
    if (at?.kind !== 'name' || KEYWORDS.has(at.s) || TYPES.has(at.s) || BUILTINS.has(at.s) || at.s === 'array' || at.s === '_' || Object.hasOwn(REFUSED, at.s)) refuse(at?.line ?? 0, `${what} must be a name of the text's own`);
    renamed.add(k);
    return at.s;
  };
  const tops = new Set<string>();
  const top = (s: string, line: number): void => { if (tops.has(s)) refuse(line, `\`${s}\` is declared twice`); tops.add(s); declared.add(s); };

  /** Reads names, numbers and operators from `from` to `to` (not included) and adds their cost to `into`, opening loops as stretches of their own. */
  const body = (from: number, to: number, into: Stretch | null): void => {
    const stack: { stretch: Stretch | null; close: number }[] = [];
    let here = into;
    for (let k = from; k < to; k++) {
      while (stack.length > 0 && k > stack[stack.length - 1].close) here = stack.pop()!.stretch;
      const at = t[k];
      if (at.kind === 'op') {
        if (here && WORK.has(at.s)) here.cost += 1;
        continue;
      }
      if (at.kind === 'number') continue;
      const s = at.s;
      if (t[k - 1]?.s === '.') { if (!SWIZZLE.test(s)) refuse(at.line, `\`.${s}\`: a member is a swizzle, as .xyz or .rgb`); continue; }
      if (Object.hasOwn(REFUSED, s)) refuse(at.line, `\`${s}\` is ${REFUSED[s]}, which a text may not hold`);
      if (s === 'fn') refuse(at.line, 'a function inside a function');
      if (s === 'var' && t[k + 1]?.s === '<') refuse(at.line, 'a `var` of another address space than the function\'s');
      if (s === 'array' && t[k + 1]?.s === '<') { readType(t, k); continue; }
      if (t[k + 1]?.s === '(' && here) { here.cost += READS.has(s) ? 16 : 1; if (!KEYWORDS.has(s) && !TYPES.has(s) && !BUILTINS.has(s) && s !== 'array') here.calls.push(s); }
      if ((s === 'loop' || s === 'for' || s === 'while') && here) {
        let open = k + 1;
        while (open < to && t[open].s !== '{') { if (t[open].s === '(' ) open = closing(t, open); open += 1; }
        if (open >= to) refuse(at.line, `\`${s}\` has no body`);
        const turn: Stretch = { open, cost: 1, loop: true, fn: here.fn, calls: [], parent: here, turns: s === 'for' ? countedTurns(t, k, open) : Infinity };
        stretches.push(turn);
        stack.push({ stretch: here, close: closing(t, open) });
        here = turn;
        continue;
      }
      if (KEYWORDS.has(s) || TYPES.has(s) || BUILTINS.has(s) || s === 'array' || s === '_') continue;
      if (t[k - 1]?.s === 'let' || t[k - 1]?.s === 'var' || t[k - 1]?.s === 'const') declared.add(s);
      renamed.add(k);
    }
  };

  for (let i = 0; i < t.length;) {
    const at = t[i];
    if (at.s === 'const') {
      top(name(i + 1, 'a constant'), at.line);
      let end = i + 2;
      while (end < t.length && t[end].s !== ';') { if (t[end].s === '(' || t[end].s === '[') end = closing(t, end); end += 1; }
      if (end >= t.length) refuse(at.line, 'a constant does not end with `;`');
      body(i + 2, end, null);
      i = end + 1;
      continue;
    }
    if (at.s !== 'fn') refuse(at.line, `only \`fn\` and \`const\` may stand at the top of a text, and \`${at.s}\` does`);
    const fnName = name(i + 1, 'a function');
    top(fnName, at.line);
    if (t[i + 2]?.s !== '(') refuse(at.line, `\`fn ${fnName}\` has no parameters in ( )`);
    const close = closing(t, i + 2);
    const params: string[] = [];
    for (let k = i + 3; k < close;) {
      declared.add(name(k, 'a parameter'));
      if (t[k + 1]?.s !== ':') refuse(t[k].line, 'a parameter is written name: type');
      const kind = t[k + 2]?.s;
      const type = kind === 'sampler' || kind === 'texture_depth_2d' ? { text: kind, end: k + 3 }
        : (kind === 'texture_2d' || kind === 'texture_2d_array') && t[k + 3]?.s === '<' && t[k + 4]?.s === 'f32' && t[k + 5]?.s === '>'
          ? { text: kind + '<f32>', end: k + 6 } : readType(t, k + 2);
      params.push(type.text);
      k = type.end;
      if (t[k]?.s === ',') k += 1;
      else if (k !== close) refuse(t[k]?.line ?? at.line, 'parameters are parted by `,`');
    }
    let open = close + 1, result: string | null = null;
    if (t[open]?.s === '->') { const type = readType(t, open + 1); result = type.text; open = type.end; }
    if (t[open]?.s !== '{') refuse(at.line, `\`fn ${fnName}\` has no body in { }`);
    const end = closing(t, open);
    const fn: Fn = { name: fnName, at: i, end, params, result, cost: 0 };
    const stretch: Stretch = { open, cost: 1, loop: false, fn, calls: [], parent: null, turns: 1 };
    stretches.push(stretch);
    body(open + 1, end, stretch);
    fns.push(fn);
    i = end + 1;
  }
  if (fns.length === 0) throw new Refused('a text must have a function, and the first is the one that is called');
  for (const k of renamed) if (!declared.has(t[k].s)) refuse(t[k].line, `\`${t[k].s}\` is declared nowhere in the text`);
  return { tokens: t, fns, stretches, renamed };
}

/**
 * The turns a `for` at `k` whose body opens at `open` runs, if it is a plain counted loop: `var i = 0` (or another whole
 * number, of i32 or u32), `i < 4` (or <=, >, >=, != a whole number), `i++` (or i--, i += n, i -= n), and a body that never
 * assigns `i`. Every other loop, and one that would not reach its bound, runs for all the text knows forever: Infinity.
 */
function countedTurns(t: Token[], k: number, open: number): number {
  if (t[k + 1]?.s !== '(') return Infinity;
  const close = closing(t, k + 1);
  if (close + 1 !== open) return Infinity;
  let h = k + 2;
  const whole = (): { value: number; unsigned: boolean } | null => {
    const minus = t[h]?.s === '-';
    const at = t[minus ? h + 1 : h];
    const m = at?.kind === 'number' ? /^(?:0[xX]([0-9a-fA-F]+)|([0-9]+))([iu]?)$/.exec(at.s) : null;
    if (!m) return null;
    h += minus ? 2 : 1;
    const value = m[1] !== undefined ? Number.parseInt(m[1], 16) : Number.parseInt(m[2], 10);
    return { value: minus ? -value : value, unsigned: m[3] === 'u' };
  };
  if (t[h]?.s !== 'var' || t[h + 1]?.kind !== 'name') return Infinity;
  const name = t[h + 1].s;
  let unsigned = false;
  h += 2;
  if (t[h]?.s === ':') { if (t[h + 1]?.s !== 'i32' && t[h + 1]?.s !== 'u32') return Infinity; unsigned = t[h + 1].s === 'u32'; h += 2; }
  if (t[h++]?.s !== '=') return Infinity;
  const start = whole();
  if (start === null || t[h++]?.s !== ';' || t[h++]?.s !== name) return Infinity;
  const test = t[h++]?.s;
  if (test !== '<' && test !== '<=' && test !== '>' && test !== '>=' && test !== '!=') return Infinity;
  const bound = whole();
  if (bound === null || t[h++]?.s !== ';' || t[h++]?.s !== name) return Infinity;
  const update = t[h++]?.s;
  let step: number;
  if (update === '++' || update === '--') step = update === '++' ? 1 : -1;
  else if (update === '+=' || update === '-=') { const by = whole(); if (by === null) return Infinity; step = update === '+=' ? by.value : -by.value; }
  else return Infinity;
  if (h !== close) return Infinity;
  // The body may read the variable but not assign it, nor take its address, also through parentheses, as in `(i) = 0`.
  const end = closing(t, open);
  for (let j = open + 1; j < end; j++) {
    if (t[j].s !== name || t[j].kind !== 'name' || t[j - 1].s === '.') continue;
    let [a, z] = [j - 1, j + 1];
    while (t[a]?.s === '(' && t[z]?.s === ')') [a, z] = [a - 1, z + 1];
    if (t[a]?.s === '&' || /^(?:[-+*/%&|^]|<<|>>)?=$|^(?:\+\+|--)$/.test(t[z]?.s ?? '')) return Infinity;
  }
  unsigned ||= start.unsigned || bound.unsigned;
  const [s, b] = [start.value, bound.value];
  const passes = (i: number): boolean => (test === '<' ? i < b : test === '<=' ? i <= b : test === '>' ? i > b : test === '>=' ? i >= b : i !== b);
  if (!passes(s)) return 0;
  let turns: number;
  if (test === '!=') turns = step !== 0 && (b - s) % step === 0 && (b - s) / step > 0 ? (b - s) / step : Infinity;
  else if (test === '<' || test === '<=') turns = step > 0 ? Math.floor((b - s - (test === '<' ? 1 : 0)) / step) + 1 : Infinity;
  else turns = step < 0 ? Math.floor((s - b - (test === '>' ? 1 : 0)) / -step) + 1 : Infinity;
  // The last value the variable takes must be one its type holds: else it wraps around and the loop goes on.
  const [lo, hi] = unsigned ? [0, 2 ** 32 - 1] : [-(2 ** 31), 2 ** 31 - 1];
  const last = s + turns * step;
  return s >= lo && s <= hi && b >= lo && b <= hi && last >= lo && last <= hi ? turns : Infinity;
}

/**
 * The work of each function and all it calls: its body's own cost, what it calls, and each loop's turns times the work of one
 * turn, loops in loops multiplied. Infinity if a loop is not counted. A name that is not a function of the text is the
 * compiler's to refuse.
 */
function workOf(reading: Reading): Map<string, number> {
  const work = new Map<string, number>();
  const byName = new Map(reading.fns.map((fn) => [fn.name, fn]));
  const own = new Map<Fn, Stretch>();
  const inside = new Map<Stretch, Stretch[]>();
  for (const s of reading.stretches) {
    if (!s.loop) own.set(s.fn, s);
    if (s.parent) inside.set(s.parent, [...inside.get(s.parent) ?? [], s]);
  }
  const ofStretch = (s: Stretch, seen: Set<string>): number => {
    let total = s.cost;
    for (const call of s.calls) { const callee = byName.get(call); if (callee) total += of(callee, seen); }
    for (const loop of inside.get(s) ?? []) if (loop.turns > 0) total += loop.turns * ofStretch(loop, seen);
    return total;
  };
  const of = (fn: Fn, seen: Set<string>): number => {
    const known = work.get(fn.name);
    if (known !== undefined) return known;
    if (seen.has(fn.name)) return Infinity; // recursion: the compiler refuses it
    seen.add(fn.name);
    const body = own.get(fn);
    const total = body ? ofStretch(body, seen) : 1;
    seen.delete(fn.name);
    work.set(fn.name, total);
    return total;
  };
  for (const fn of reading.fns) of(fn, new Set());
  return work;
}

/** Why a text may not be run, or what it is. Takes any value, never throws, and reads at most `MAX_WGSL_CHARS` characters. */
export function checkWgsl(text: unknown): string | WgslShape {
  try {
    const reading = read(text as string);
    const main = reading.fns[0];
    if (main.result === null || !THREE_TYPES.has(main.result)) return `the first function, \`${main.name}\`, is the one that is called, and it must return one of f32, i32, u32, bool, a vector of those or a square matrix of f32`;
    if (main.params.length > MAX_WGSL_PARAMS) return `the first function, \`${main.name}\`, takes at most ${MAX_WGSL_PARAMS} parameters`;
    for (const p of main.params) if (!THREE_TYPES.has(p) && p !== 'sampler' && !p.startsWith('texture_')) return `the first function, \`${main.name}\`, takes \`${p}\`: its parameters are f32, i32, u32, bool, vectors of those or square matrices of f32`;
    const work = workOf(reading).get(main.name) ?? Infinity;
    return { params: main.params, result: main.result, cost: Math.min(budget(main), Math.max(1, work)) };
  } catch (error) {
    return error instanceof Refused ? error.message : 'the text could not be read';
  }
}

/** Zeros of a type, which a function that has spent its budget returns. */
const zeros = (type: string): string => `${type}()`;

/**
 * What three is given for a text that `checkWgsl` passed, with `k` the page's number for it in one shader: every name of
 * the author's written `mv<k>_name`, and the counter `mv<k>c` at the top of every function and every turn of a loop.
 */
export function rewriteWgsl(text: string, k: number): WgslWritten {
  const { tokens: t, fns, stretches, renamed } = read(text);
  const counter = `mv${k}c`;
  const main = fns[0];
  const after = new Map<number, string>();
  for (const s of stretches) {
    const cost = Math.max(1, s.cost);
    if (s.loop) after.set(s.open, ` ${counter} += ${cost}u; if (${counter} > ${budget(main)}u) { break; }`);
    else if (s.fn === main) after.set(s.open, ` ${counter} = ${cost}u;`);
    else after.set(s.open, ` ${counter} += ${cost}u; if (${counter} > ${budget(main)}u) { return${s.fn.result === null ? '' : ` ${zeros(s.fn.result)}`}; }`);
  }
  const write = (from: number, to: number): string => {
    let out = '';
    for (let i = from; i <= to; i++) {
      const at = t[i];
      out += (at.space && out !== '' ? ' ' : '') + (renamed.has(i) ? `mv${k}_${at.s}` : at.s) + (after.get(i) ?? '');
    }
    return out;
  };
  let rest = `var<private> ${counter}: u32;\n`;
  let from = 0;
  for (const fn of fns) {
    if (fn.at > from) rest += write(from, fn.at - 1) + '\n';
    if (fn !== main) rest += write(fn.at, fn.end) + '\n';
    from = fn.end + 1;
  }
  if (from < t.length) rest += write(from, t.length - 1) + '\n';
  return { main: write(main.at, main.end), rest };
}
