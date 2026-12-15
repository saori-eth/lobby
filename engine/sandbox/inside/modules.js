// The files of a program as modules: which file imports which, and the order to load them in.
//
// A program is ES modules as files. Whoever runs one must load them without a server to ask: each
// file's static imports are found by the small scanner below, each name is resolved against the
// program's own files, and the files are put in an order in which every file comes after the ones it
// imports, so that a failure names its file. This file does that planning and nothing else. It loads
// nothing: giving each file a place the engine can import it from (a blob: URL in a visitor's
// sandbox, a module served from memory in the process a block's host checks a folder with) is the
// caller's, and so is rewriting each import to that place, with the `from` and `to` found here.
//
// This is plain script text with no imports. The sandbox worker (./boot.js) and the host's check
// evaluate the same text, so it uses nothing but the language (no TextDecoder: the caller hands in
// how bytes become text) and asks neither which it is. It leaves one name behind, self.__mv_modules,
// which whoever evaluated it takes and removes:
//
//   normal(path) -> string | null
//       A file's path as the program's files are keyed: no './', no empty parts, '..' resolved.
//       Null if it leaves the folder.
//   plan(files, main, isBuiltin, decode)
//       -> { order: string[], sources: Map<path, string>, imports: Map<path, Import[]> }
//       `files` is a Map from each file's normal path to its bytes, `main` the normal path of the
//       file that is run (or null, if its path left the folder), `isBuiltin(name)` says whether a
//       bare name is a module the caller provides ('three', 'three/tsl', 'mv'), and `decode(bytes)`
//       gives a file's text. `order` is every file reachable from `main`, each after the files it
//       imports, `main` last. `sources` is the text of each. `imports` is, for each, its static
//       imports in the order they stand in the text:
//         Import = { from, to, name, line, target }
//       `from` and `to` are where the specifier stands in the text (between the quotes), `name` is
//       what it says, `line` the line it is on (from 1), and `target` the normal path of the file
//       of the program it names, or null for a module the caller provides.
//       Throws an Error that carries `mvKind` ('file-missing' | 'import-unknown' | 'import-cycle'),
//       `mvFile` (the file the fault is in) and, where an import is at fault, `mvLine`.
//
// What the scanner does not see is left as written: import() with a computed name and import.meta
// fail when they run, and a bare name it misread is refused by the engine itself.
self.__mv_modules = (function () {
  'use strict';

  /** A file's path as the program's files are keyed: no './', no empty parts, '..' resolved. Null if it leaves the folder. */
  function normal(path) {
    const out = [];
    for (const part of `${path}`.split('/')) {
      if (part === '' || part === '.') continue;
      if (part === '..') { if (out.length === 0) return null; out.pop(); continue; }
      out.push(part);
    }
    return out.join('/');
  }

  const failure = (kind, message, file, line) => { const error = new Error(message); error.mvKind = kind; error.mvFile = file; if (line !== undefined) error.mvLine = line; return error; };

  /**
   * The static imports of a module's text: for each, where its specifier stands (between the quotes)
   * and what it says. `import x from 'a'`, `import 'a'`, `export ... from 'a'`. Comments, strings,
   * templates and regular expressions are stepped over so that a word inside one is not taken for an
   * import. This is a scanner and no parser: text it misreads is left as it was, and the engine
   * then refuses the bare name itself, which is reported as import-unknown.
   */
  function findImports(source) {
    const found = [];
    const n = source.length;
    const IMPORT = /import\s*(?:[\w$\s{},*]+?\s*from\s*)?(['"])([^'"\n]*)\1/y;
    const EXPORT = /export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"\n]*)\1/y;
    const BEFORE_REGEX = '(,=:[!&|?{};+-*%<>~^';
    const WORDS_BEFORE_REGEX = ['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'];
    const templates = [];
    let braces = 0;
    let last = '';
    let lastWord = '';
    let i = 0;
    const template = (from) => {
      let at = from;
      while (at < n) {
        const c = source[at];
        if (c === '\\') { at += 2; continue; }
        if (c === '`') return at + 1;
        if (c === '$' && source[at + 1] === '{') { templates.push(braces); braces++; return at + 2; }
        at++;
      }
      return n;
    };
    while (i < n) {
      const c = source[i];
      if (c === '/' && source[i + 1] === '/') { const end = source.indexOf('\n', i); i = end < 0 ? n : end; continue; }
      if (c === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i + 2); i = end < 0 ? n : end + 2; continue; }
      if (c === '"' || c === "'") {
        i++;
        while (i < n && source[i] !== c && source[i] !== '\n') i += source[i] === '\\' ? 2 : 1;
        i++; last = '"'; lastWord = ''; continue;
      }
      if (c === '`') { i = template(i + 1); last = '"'; lastWord = ''; continue; }
      if (c === '{') { braces++; i++; last = c; lastWord = ''; continue; }
      if (c === '}') {
        braces--;
        if (templates.length > 0 && templates[templates.length - 1] === braces) { templates.pop(); i = template(i + 1); last = '"'; lastWord = ''; continue; }
        i++; last = c; lastWord = ''; continue;
      }
      if (c === '/') {
        const regexHere = last === '' || BEFORE_REGEX.includes(last) || (lastWord !== '' && WORDS_BEFORE_REGEX.includes(lastWord));
        if (regexHere) {
          i++;
          let inClass = false;
          while (i < n && source[i] !== '\n' && (inClass || source[i] !== '/')) { if (source[i] === '\\') i++; else if (source[i] === '[') inClass = true; else if (source[i] === ']') inClass = false; i++; }
          i++; last = '"'; lastWord = ''; continue;
        }
        i++; last = c; lastWord = ''; continue;
      }
      if (/[A-Za-z_$]/.test(c)) {
        let end = i + 1;
        while (end < n && /[\w$]/.test(source[end])) end++;
        const word = source.slice(i, end);
        if ((word === 'import' || word === 'export') && last !== '.') {
          const pattern = word === 'import' ? IMPORT : EXPORT;
          pattern.lastIndex = i;
          const hit = pattern.exec(source);
          if (hit) {
            const to = pattern.lastIndex - 1;
            found.push({ from: to - hit[2].length, to, name: hit[2], line: source.slice(0, i).split('\n').length });
            i = pattern.lastIndex; last = '"'; lastWord = ''; continue;
          }
        }
        i = end; last = 'a'; lastWord = word; continue;
      }
      if (c > ' ') { last = /[0-9]/.test(c) ? 'a' : c; lastWord = ''; }
      i++;
    }
    return found;
  }

  /** Every file reachable from `main` with its text and its imports, dependencies first (see the top of the file). */
  function plan(files, main, isBuiltin, decode) {
    if (main === null || !files.has(main)) throw failure('file-missing', `the program's main file is not among its files`, `${main}`);
    const sources = new Map();
    const imports = new Map();
    const order = [];
    const state = new Map();
    const visit = (path, trail) => {
      if (state.get(path) === 2) return;
      if (state.get(path) === 1) throw failure('import-cycle', `${[...trail.slice(trail.indexOf(path)), path].join(' imports ')}: the files of a program may not import each other in a circle`, path);
      state.set(path, 1);
      const source = `${decode(files.get(path))}`;
      const list = findImports(source);
      sources.set(path, source);
      imports.set(path, list);
      for (const item of list) {
        if (isBuiltin(item.name) === true) { item.target = null; continue; }
        if (!item.name.startsWith('./') && !item.name.startsWith('../')) throw failure('import-unknown', `'${item.name}' is no module a program can import: 'three', 'three/tsl', 'mv' and its own files by a path that starts with ./ or ../`, path, item.line);
        const base = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
        const target = normal(base + item.name);
        if (target === null || !files.has(target)) throw failure('file-missing', `'${item.name}' is not among the program's files`, path, item.line);
        item.target = target;
        visit(target, [...trail, path]);
      }
      state.set(path, 2);
      order.push(path);
    };
    visit(main, []);
    return { order, sources, imports };
  }

  return { normal, plan };
})();
