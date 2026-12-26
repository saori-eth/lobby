// Holds the contract (../program.d.ts) to the code. The contract is the one place where an author
// reads what a block's program is given and what it is held to, and nothing but this test says that
// its numbers and names are the ones the code uses. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
//
// What is held:
//
// - every row of the contract's LIMITS tables: against `LIMITS` of ../sandbox/wire.ts, the folder's
//   rules (../extras/host/HostFolder.ts), the rule of meshes (`limits()` of ../wasm/mv_mesh_web) and the mesh
//   writer's own caps (../sandbox/inside/writer.js). A row the test does not know, and a limit of the
//   code that has no row, both fail;
// - the numbers the contract repeats in its sentences, those of the host half among them
//   (../extras/host/HostProgramRules.ts, ../sandbox/hostside/HostProgram.ts and gate-thread.ts);
// - `LimitName`, `FailureKind`, `RefusalCode` and `ReportKind`: against the names the code can say;
// - what 'mv' gives when a program runs: against the object ../sandbox/inside/mv.js builds with
//   ../sandbox/inside/app.js and ../sandbox/inside/things.js, which is what a sandbox and the host's
//   check make the module from;
// - the names of 'three/tsl' and the other names of three's classes: against ../sandbox/kit/tsl.js
//   and the table in ../sandbox/inside/boot.js.
//
// The runtime's texts are classic scripts that leave one name behind on `self`. They are evaluated
// here in a context of their own, with nothing of a browser in it.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

import { Quaternion, Vector3 } from 'three';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const CONTRACT = read('../program.d.ts');
const wire = await import('../sandbox/wire.ts');
const block = await import('../extras/host/HostFolder.ts');
const check = await import('../sandbox/hostside/OutsideCheck.ts');
const half = await import('../sandbox/hostside/HostProgram.ts');
const hosting = await import('../extras/host/HostProgramRules.ts');
const { INSIDE, JUMP_HEIGHT, PLAYER } = await import('../extras/world/PlayerBody.ts');
const mesh = await import('../wasm/mv_mesh_web.js');
mesh.initSync({ module: readFileSync(new URL('../wasm/mv_mesh_web_bg.wasm', import.meta.url)) });
const RULE = mesh.limits();
const { SHEETS, WALL_BYTES } = await import('../extras/block/WallSheets.ts');
const { LIMITS: STROKES } = await import('../extras/paint/Strokes.ts');
const WALLS = { sheets: SHEETS, strokes: STROKES.paint, bytes: WALL_BYTES };

const TEXTS = {
  wire: read('../sandbox/wire.ts'),
  program: read('../sandbox/program.ts'),
  boot: read('../sandbox/inside/boot.js'),
  modules: read('../sandbox/inside/modules.js'),
  outside: read('../sandbox/inside/outside.js'),
  writer: read('../sandbox/inside/writer.js'),
  app: read('../sandbox/inside/app.js'),
  things: read('../sandbox/inside/things.js'),
  mv: read('../sandbox/inside/mv.js'),
  css: read('../sandbox/inside/css.js'),
  panels: read('../sandbox/inside/panels.js'),
  kit: read('../sandbox/kit/tsl.js'),
  child: read('../sandbox/hostside/child.mjs'),
  thread: read('../sandbox/hostside/gate-thread.ts'),
  place: read('../../mesh/src/place.rs'),
};

/** The contract with every comment's line breaks taken out, so that a sentence is found wherever its lines break. */
const FLAT = CONTRACT.replace(/\n\s*\*\s+/g, ' ');

/** A number as the contract writes it: with commas between the thousands. */
const number = (text) => Number(text.replaceAll(',', ''));

/** The names of a union of strings that a text declares as `export type <name> = 'a' | 'b' ...;`. */
function union(text, name) {
  const found = new RegExp(`export type ${name} =([^;]+);`).exec(text);
  assert.ok(found, `no type ${name} is declared`);
  return [...found[1].matchAll(/'([^']+)'/g)].map((match) => match[1]).sort();
}

/** The lines of the contract's opening comment from the heading `from` up to the heading `to`, without the ` * ` they begin with. */
function section(from, to) {
  const lines = CONTRACT.split('\n').map((line) => line.replace(/^ \* ?/, ''));
  const start = lines.indexOf(from);
  const end = lines.indexOf(to);
  assert.ok(start >= 0 && end > start, `the contract has no part from "${from}" to "${to}"`);
  return lines.slice(start + 1, end);
}

/** The one number a constant of a text is set to, as in `const MAX_SIDES = 255;`. */
function constant(text, name) {
  const found = new RegExp(`const ${name} = ([\\d_]+);`).exec(text);
  assert.ok(found, `no constant ${name} is set to a number`);
  return Number(found[1].replaceAll('_', ''));
}

/** Evaluates classic scripts of the runtime in a context of their own and gives its `self`. */
function evaluated(...texts) {
  const self = {};
  self.self = self;
  createContext(self);
  for (const text of texts) runInContext(text, self);
  return self;
}

/** The 'mv' object a copy of a program is given, made as ../sandbox/inside/boot.js makes it. */
function mvOf(role) {
  const self = evaluated(TEXTS.app, TEXTS.things, TEXTS.mv, TEXTS.css, TEXTS.panels);
  const nothing = () => {};
  const deps = { role, wire: wire.APP_TABLES, size: [6, 3, 6], limits: wire.LIMITS, send: nothing, log: nothing, fail: nothing, now: () => 0, later: nothing };
  const things = self.__mv_things({ ...deps, THREE: { Vector3, Quaternion }, changed: nothing });
  const app = self.__mv_app({ ...deps, things: things.runtime });
  const panels = self.__mv_panels({ Object3D: class Object3D { add() { return this; } remove() { return this; } } }, { wire: wire.APP_TABLES, css: self.__mv_css(wire.APP_TABLES), fail: nothing });
  return self.__mv_mv({ Scene: class Scene {} }, { files: new Map(), flush: nothing, app: app.mv, things: things.mv, panel: panels.panel, role, wire: { ...wire.APP_TABLES, TICK: wire.TICK }, log: nothing }).mv;
}

/** The part of the contract that declares the module 'mv'. */
const MODULE = CONTRACT.slice(CONTRACT.indexOf("declare module 'mv' {"));

/** The members the contract declares of one interface of 'mv'. */
function fields(name) {
  const found = new RegExp(`^  export interface ${name}\\b[^\\n]*\\{\\n([\\s\\S]*?)\\n  \\}`, 'm').exec(MODULE);
  assert.ok(found, `the contract declares no interface ${name}`);
  return [...found[1].matchAll(/^    (?:readonly )?(\w+)[?(:]/gm)].map((match) => match[1]).sort();
}

/** The members the contract declares of one object of 'mv', as in `export const world: { ... };`. */
function members(name) {
  const found = new RegExp(`^  export const ${name}: \\{\\n([\\s\\S]*?)\\n  \\};`, 'm').exec(MODULE);
  assert.ok(found, `the contract declares no object ${name}`);
  return [...found[1].matchAll(/^    (?:readonly )?(\w+)[?(:]/gm)].map((match) => match[1]).sort();
}

test('the first section of a builder’s AGENTS.md indexes every mv export and every contract tag', () => {
  const guides = block.guideFiles(read('../../../docs/build.md'), CONTRACT, 'test');
  const text = (name) => new TextDecoder().decode(guides.get(name));
  const index = text('AGENTS.md').split(/^## /m)[1];
  assert.match(index, /^Block API index\n/);
  const contract = text('program.d.ts');
  const tags = [...contract.matchAll(/^(?: \* |  \/\/ )(api\/[\w-]+)$/gm)];
  const rows = index.split('\n').filter(line => line.startsWith('|')).slice(2);
  const topics = [], names = [];
  for (const row of rows) {
    const match = /^\| [^|]+ \| ([^|]+) \| `(api\/[\w-]+)` \|$/.exec(row);
    assert.ok(match, `missing API tag in ${row}`);
    const [, exports, tag] = match;
    const i = tags.findIndex(t => t[1] === tag);
    assert.ok(i >= 0, `no section for ${tag}`);
    topics.push(tag);
    const body = contract.slice(tags[i].index, tags[i + 1]?.index);
    for (const [, name] of exports.matchAll(/`(\w+)`/g)) {
      assert.match(body, new RegExp(`\\b${name}\\b`), `${tag} does not mention ${name}`);
      names.push(name);
    }
  }
  assert.deepEqual(topics.sort(), tags.map(t => t[1]).sort());
  assert.deepEqual(names.sort(), Object.keys(mvOf('visitor')).sort());
});

test('every row of the LIMITS tables is the number the code holds a program to', () => {
  const lines = section('LIMITS (all of them)', 'WHAT A FAILURE LOOKS LIKE');
  const tables = { folder: [], outside: [], inside: [] };
  let table;
  for (const line of lines) {
    if (line.startsWith('Of the folder')) table = tables.folder;
    else if (line.startsWith('Of the outside')) table = tables.outside;
    else if (line.startsWith('Of the inside')) table = tables.inside;
    else if (line.startsWith('And of what a program says')) table = undefined;
    else if (table && line.startsWith('    ')) table.push(line.trim());
  }

  /** Rows of a label and a number. */
  const rows = (list) => Object.fromEntries(list.map((row) => {
    const found = /^(.*?)\s{2,}([\d,.]+)(?:\s{3,}\(.*\))?$/.exec(row);
    assert.ok(found, `this row of the contract is no label and a number: "${row}"`);
    return [found[1], number(found[2])];
  }));

  assert.deepEqual(rows(tables.folder), {
    'files of one program': block.MAX_FILES,
    'bytes of one path': block.MAX_PATH_BYTES,
    'bytes of one file': block.MAX_FILE_BYTES,
    'bytes of all the files together': block.MAX_PROGRAM_BYTES,
    'metres of the box along x and along z': block.MAX_SIDE_M,
    'metres of the box along y': block.MAX_HEIGHT_M,
  });
  assert.equal(block.MAX_PROGRAM_BYTES, wire.LIMITS.programBytes, 'the folder and the gate allow a program different lengths');

  assert.deepEqual(rows(tables.outside), {
    vertices: RULE.maxMeshVertices,
    triangles: RULE.maxMeshTriangles,
    'bytes of the finished mesh': RULE.maxMeshLen,
    shapes: RULE.maxShapes,
    sheets: WALLS.sheets,
    'strokes on them all together': WALLS.strokes,
    motions: constant(TEXTS.writer, 'MAX_MOTIONS'),
    'shapes that move': constant(TEXTS.writer, 'MAX_MOVING'),
    'flashes of a motion in a second': constant(TEXTS.writer, 'MAX_FLASHES'),
    'moving groups': constant(TEXTS.writer, 'MAX_GROUPS'),
    'keys of one motion': constant(TEXTS.writer, 'MAX_KEYS'),
    'seconds of one motion': Number(/seconds', seconds, 1, 0\.5, (\d+)\)/.exec(TEXTS.writer)[1]),
    'distinct extrusion profiles': RULE.maxProfiles,
    'milliseconds at a visitor (outsideMs)': RULE.visitorOutsideMs,
    'milliseconds at the host': RULE.hostOutsideMs,
  });
  // The same caps are written in three places, and all three are one number.
  assert.deepEqual([wire.MAX_MESH_VERTICES, wire.MAX_MESH_TRIANGLES], [RULE.maxMeshVertices, RULE.maxMeshTriangles]);
  assert.deepEqual([constant(TEXTS.writer, 'MAX_VERTICES'), constant(TEXTS.writer, 'MAX_TRIANGLES')], [RULE.maxMeshVertices, RULE.maxMeshTriangles]);
  assert.equal(wire.MAX_MESH_BYTES, RULE.maxMeshLen);
  assert.equal(wire.LIMITS.outsideMs, RULE.visitorOutsideMs, 'the gate and the rule give a visitor\'s outside different times');

  // The inside: a name of `block.limits`, its number, and what it counts.
  const inside = Object.fromEntries(tables.inside.map((row) => {
    const found = /^(\w+)\s+([\d,]+)(?:\s{3,}\S.*)?$/.exec(row);
    assert.ok(found, `this row of the contract is no name and a number: "${row}"`);
    return [found[1], number(found[2])];
  }));
  // `outsideMs` has its row in the table of the outside, by its name.
  const { outsideMs, ...held } = wire.LIMITS;
  assert.deepEqual(inside, held);
  assert.equal(outsideMs, rows(tables.outside)['milliseconds at a visitor (outsideMs)']);
});

test('the numbers the contract repeats in its sentences are the code\'s', () => {
  const said = (pattern, ...numbers) => {
    const found = pattern.exec(FLAT);
    assert.ok(found, `the contract no longer says ${pattern}`);
    assert.deepEqual(found.slice(1).map(number), numbers, `the contract says "${found[0]}"`);
  };
  said(/x and z are at most (\d+) and y at most (\d+)\. Any block may be (\d+) high; above that, y is at most (\d+) times the longer/, block.MAX_SIDE_M, block.MAX_HEIGHT_M, block.ANY_HEIGHT_M, block.MAX_SLENDER);
  said(/It is at most (\d+) bytes of UTF-8\./, block.MAX_PATH_BYTES);
  said(/is limited: ([\d,]+) ms at a visitor and ([\d,]+) ms at the host\./, RULE.visitorOutsideMs, RULE.hostOutsideMs);
  said(/one mesh of at most ([\d,]+) shapes, ([\d,]+) vertices and ([\d,]+) triangles\./, RULE.maxShapes, RULE.maxMeshVertices, RULE.maxMeshTriangles);
  said(/A mesh has at most (\d+) sheets with (\d+) strokes together, and packed they take at most ([\d,]+) of/, WALLS.sheets, WALLS.strokes, WALLS.bytes);
  const exteriorBytes = constant(read('../extras/block/ExteriorReport.ts'), 'LIMIT');
  said(/compressed exterior, with what its walls are painted with, must fit in ([\d,]+) bytes,/, exteriorBytes);
  assert.match(read('../../../shared/proto/src/skyline.rs'), new RegExp(`const EXTERIOR_BYTES: usize = ${exteriorBytes};`));
  said(/A side is at most ([\d,]+) texels\./, wire.LIMITS.textureSide);
  said(/`console\.log`, `warn` and `error` go to the author's tools, (\d+) lines a second at most and (\d+) characters a line\./, wire.MAX_LOGS_A_SECOND, wire.MAX_TEXT_CHARS);
  said(/([\d,]+) messages a second across the wall \(a program that sends more is ended\), of which (\d+) lines of the log, each cut at (\d+) characters; (\d+) seconds for `init`\./,
    wire.MAX_MESSAGES_A_SECOND, wire.MAX_LOGS_A_SECOND, wire.MAX_TEXT_CHARS, constant(TEXTS.program, 'START_SECONDS'));
  said(/An `init` that has not returned after (\d+) seconds is given up\./, constant(TEXTS.program, 'START_SECONDS'));
  said(/One material's nodes may cost at most ([\d,]+) together and one table hold ([\d,]+) entries/, wire.LIMITS.nodeCost, wire.LIMITS.nodes);
  said(/letters, digits or `_`, (\d+) at most\. A geometry has at most (\d+) attributes\./, 32, wire.MAX_ATTRIBUTES);
  assert.ok(wire.ATTRIBUTE_NAME.test(`a${'b'.repeat(31)}`) && !wire.ATTRIBUTE_NAME.test(`a${'b'.repeat(32)}`), 'an attribute\'s name is no longer 32 characters at most');
  said(/At most (\d+) play at once\./, wire.LIMITS.voices);
  said(/At most two cast shadows\./);
  assert.equal(wire.LIMITS.shadowLights, 2);
  said(/Whether the page draws the people who are inside the box \[true\]/);
  assert.deepEqual(wire.WORLD_NUMBERS.people, [0, 1, 1]);
  said(/Whether the visitor may fly inside the box \[true\]/);
  assert.deepEqual(wire.WORLD_NUMBERS.fly, [0, 1, 1]);
  said(/goes at (\d+) m\/s, or at (\d+) with Shift/, INSIDE.usual, INSIDE.fast);
  // What the part about the other end of the block says of sends, of the state and of actions.
  const A = wire.APP_TABLES;
  said(/at most ([\d,]+) bytes as JSON, or nothing\. Gives true if the message was sent or is held to be sent, and false if it was not: more than (\d+) sends or (\d+) KiB in about a second/, A.MAX_SEND_BYTES, A.MAX_SENDS_A_SECOND, A.MAX_SEND_BYTES_A_SECOND / 1024);
  said(/holds up to (\d+) messages and (\d+) KiB/, A.MAX_HELD_SENDS, A.MAX_HELD_SEND_BYTES / 1024);
  said(/at most (\d+) KiB as JSON, under top-level keys of at most (\d+) characters/, A.MAX_STATE_BYTES / 1024, A.MAX_KEY_CHARS);
  said(/within `distance` metres of `at` \(([\d.]+) to (\d+), (\d+) if none is given\)/, ...A.ACT_DISTANCE);
  said(/A label is up to (\d+) characters of one line\. At most (\d+) actions are shown at a time/, A.MAX_ACT_LABEL_CHARS, wire.LIMITS.actions);
  // What it says of the host half: how often it is called, what ends it, and when it is started again.
  const seconds = (ms) => ms / 1000;
  const mebibytes = /const MAX_RESIDENT_BYTES = (\d+) \* 1024 \* 1024;/.exec(TEXTS.thread);
  assert.ok(mebibytes, 'the gate\'s thread no longer caps a child\'s memory in whole mebibytes');
  said(/From then on `frame\(f\)` is called (\d+) times a second/, 1000 / hosting.HALF_TICK_MS);
  said(/and in the host's copy (\d+) times a second for as long as it runs/, 1000 / hosting.HALF_TICK_MS);
  said(/has not returned after (\d+) seconds, when it has not answered a `frame` within (\d+) seconds/, seconds(half.BUILT_MS), seconds(half.TICK_MS));
  said(/when its heap passes (\d+) MiB or its whole process (\d+) MiB/, constant(TEXTS.thread, 'HEAP_MEGABYTES'), Number(mebibytes[1]));
  said(/started again after (\d+) s, then after (\d+) s, then after (\d+) s, and from then on every (\d+) s; one that ran for a minute/, ...hosting.RESTART_MS.map(seconds));
  assert.equal(hosting.STEADY_MS, 60_000, 'a host half that ran for a minute no longer begins at the first wait again');
  said(/asks again every two seconds for as long as it takes/);
  assert.equal(constant(read('../extras/program/ClientProgramChannel.ts'), 'JOIN_RETRY_MS'), 2000);
  said(/whose feet are inside the box, at most (\d+), each where their last pose put them/, wire.MAX_PLAYERS);
  said(/the others inside whom the host has welcomed and the visitor's page draws, at most (\d+),/, wire.MAX_PLAYERS);
  said(/counts as inside until their feet are ([\d.]+) m beyond the wall/, hosting.BOX_HYSTERESIS_M);
  assert.equal(hosting.MAX_PLAYERS, wire.MAX_PLAYERS, 'the host and the wall tell a program of different numbers of people');
  said(/handed at most (\d+) events a second from all visitors together, the visitors taking turns; of one visitor at most (\d+) wait/, hosting.HALF_EVENTS_A_SECOND, hosting.MAX_WAITING_EVENTS);
  // The one paragraph that gathers the numbers of the talk between the copies.
  said(/one send carries at most ([\d,]+) bytes of JSON; one copy sends (\d+) times and (\d+) KiB in about a second; a copy that is not welcomed holds (\d+) sends and (\d+) KiB; the shared state is at most (\d+) KiB and goes out (\d+) times a second at the most; a frame tells of at most (\d+) people inside; the host half is called (\d+) times a second, has (\d+) seconds for its `init`, (\d+) seconds to answer a `frame`, (\d+) MiB of heap and (\d+) MiB in all, and is handed at most (\d+) events a second\./,
    A.MAX_SEND_BYTES, A.MAX_SENDS_A_SECOND, A.MAX_SEND_BYTES_A_SECOND / 1024, A.MAX_HELD_SENDS, A.MAX_HELD_SEND_BYTES / 1024, A.MAX_STATE_BYTES / 1024, 1000 / A.SHARE_GAP_MS,
    wire.MAX_PLAYERS, 1000 / hosting.HALF_TICK_MS, seconds(half.BUILT_MS), seconds(half.TICK_MS), constant(TEXTS.thread, 'HEAP_MEGABYTES'), Number(mebibytes[1]), hosting.HALF_EVENTS_A_SECOND);
  said(/are sent to the visitors' copies, at most (\d+) times a second/, 1000 / A.SHARE_GAP_MS);
  // What it says of the store, three times: where the host half is told of, in its paragraph of the limits, and at `store`.
  said(/And of what the host half keeps \(`store`\): a key of at most (\d+) characters, a value of at most (\d+) KiB as JSON, (\d+) MiB in all, each key counting (\d+) bytes beside its own and its value's; changes go to the host's disk at most (\d+) times and (\d+) KiB a second\./,
    A.MAX_STORE_KEY_CHARS, A.MAX_STORE_VALUE_BYTES / 1024, A.MAX_STORE_BYTES / 1024 / 1024, A.STORE_ENTRY_BYTES, 1000 / A.STORE_GAP_MS, A.STORE_BYTES_A_SECOND / 1024);
  said(/whatever must outlast a restart\. Up to (\d+) MiB,/, A.MAX_STORE_BYTES / 1024 / 1024);
  said(/A key is text of 1 to (\d+) characters\. A value is plain JSON data, at most (\d+) KiB as JSON\. The store holds at most (\d+) MiB, each key counting its own bytes, its value's and (\d+) more\./,
    A.MAX_STORE_KEY_CHARS, A.MAX_STORE_VALUE_BYTES / 1024, A.MAX_STORE_BYTES / 1024 / 1024, A.STORE_ENTRY_BYTES);
  said(/at most (\d+) times and (\d+) KiB a second; what had not gone yet/, 1000 / A.STORE_GAP_MS, A.STORE_BYTES_A_SECOND / 1024);
  // What it says of requests to the web: in the paragraph of the limits, and at `fetch`.
  said(/And of what the host half asks of the web \(`fetch`\): (\d+) requests waiting at once and (\d+) in a minute; a URL of at most ([\d,]+) characters, (\d+) headers of at most (\d+) KiB together, a body of at most (\d+) KiB; an answer of at most (\d+) MiB within (\d+) seconds, after at most (\d+) redirects\./,
    A.MAX_FETCHES_WAITING, A.MAX_FETCHES_A_MINUTE, A.MAX_URL_CHARS, A.MAX_FETCH_HEADERS, A.MAX_FETCH_HEADER_BYTES / 1024, A.MAX_FETCH_BODY_BYTES / 1024, A.MAX_FETCHED_BYTES / 1024 / 1024, seconds(A.FETCH_MS), wire.MAX_REDIRECTS);
  said(/an answer over (\d+) MiB or none within (\d+) seconds/, A.MAX_FETCHED_BYTES / 1024 / 1024, seconds(A.FETCH_MS));
  assert.match(FLAT, /`method` is GET \(the default\), HEAD, POST, PUT, PATCH or DELETE\./);
  assert.deepEqual(A.FETCH_METHODS, ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
  assert.match(FLAT, /a redirect to a private address or a sixth one/);
  assert.equal(wire.MAX_REDIRECTS, 5);
  assert.equal(hosting.HALF_FETCH_MS, A.FETCH_MS, 'the host gives a request another time than the wire says');
  // What it says of shared things, twice: where they are told of, and in the paragraph of their limits.
  const shared = [A.MAX_THINGS, A.MAX_THING_STATE_BYTES, A.MAX_PERSON_BYTES, 4, 1, A.MAX_VISITOR_THINGS, A.MAX_HISTORY_BYTES / 1024];
  said(/At most: (\d+) things with (\d+) bytes of state each and (\d+) bytes for `person` \(a number is (\d+), true or false (\d+)\); one visitor has (\d+) things at a time; one history of (\d+) KiB\./, ...shared);
  said(/And of what the copies share \(SHARED THINGS\): (\d+) things with (\d+) bytes of state each and (\d+) bytes for `person` \(a number is (\d+), true or false (\d+)\); one visitor has (\d+) things at a time; one history of (\d+) KiB, an entry at most (\d+) bytes of JSON\./, ...shared, A.MAX_ENTRY_BYTES);
  said(/elsewhere it throws: send the host half an event\. At most (\d+) bytes of JSON\./, A.MAX_ENTRY_BYTES);
  said(/or is silent for (\d+) seconds, loses what they had to the host half/, seconds(constant(read('../extras/host/HostProgramJudge.ts'), 'SILENT_MS')));
  said(/stands still and changes nothing is given ([\d.]+) seconds\./, seconds(constant(read('../extras/host/HostProgramJudge.ts'), 'SILENT_AT_REST_MS')));
  // What it says of holding the visitor, and of the keys.
  const silence = constant(read('../sandbox/control.ts'), 'CONTROL_SILENCE_MS');
  const interiors = read('../systems/ClientInteriors.ts');
  const step = Number(/const STEP = ([\d.]+);/.exec(interiors)[1]);
  said(/The feet reach ([\d.]+) m past a wall and from the floor to (\d+) m under the roof;/, wire.EXIT_MARGIN, wire.PLAYER_HEADROOM);
  said(/The camera's `fov` is from (\d+) to (\d+) degrees/, wire.CTL_FOV[0], wire.CTL_FOV[1]);
  // What it says of walls and doors.
  said(/The page still reads up to (\d+) legacy `doors`/, wire.MAX_DOORS);
  said(/Up to (\d+) named exits and arrivals/, wire.MAX_DOORS);
  said(/width \[([\d.]+), at least ([\d.]+)\], height \[([\d.]+), at least ([\d.]+)\]/, 1.6, wire.MIN_DOOR_WIDTH, 2.4, wire.MIN_DOOR_HEIGHT);
  said(/at least (\d+) m below the roof/, wire.PLAYER_HEADROOM);
  said(/return them to the street a metre outside the wall/);
  assert.equal(constant(read('../extras/block/Doors.ts'), 'DOOR_STEP'), 1, 'who leaves by a door no longer stands a metre in front of it');
  said(/its `fov` \[(\d+) to (\d+), (\d+)\]/, ...wire.CTL_FOV);
  said(/without an answer for (\d+) ms loses its visitor until it answers again, and the third time/, silence);
  assert.equal(constant(interiors, 'MAX_SILENCES'), 3);
  said(/While held they are outside once their feet are ([\d.]+) m past a wall/, step);
  said(/In a box less than ([\d.]+) m high they are in up to that height/, PLAYER.height + JUMP_HEIGHT);
  assert.ok(wire.EXIT_MARGIN - step >= 0.1, 'a program can no longer walk its visitor out: the page steps out where the gate holds the feet');
  said(/may begin to hold them (\d+) times a second, must answer within (\d+) ms, and may stand them at most ([\d.]+) m past a wall/, wire.MAX_TAKES_A_SECOND, silence, wire.EXIT_MARGIN);
  // What it says of panels.
  const P = wire.PANEL_LIMITS;
  said(/And of panels \(PANELS\): (\d+) panels, ([\d,]+) nodes of them all together, nested (\d+) deep, ([\d,]+) handles in one panel over its life between two of its shape's changes, (\d+) KiB of text together and ([\d,]+) characters in one `value`; the pointer is told (\d+) times a second at most\./,
    P.panels, P.nodes, P.depth, P.handles, P.text / 1024, P.value, wire.MAX_POINTERS_A_SECOND);
  said(/`value` \(at most ([\d,]+) characters\)/, P.value);
  said(/`name` is a letter and then up to (\d+) letters, digits and `_ \. : -`\./, 31);
  assert.ok(new RegExp(A.EVENT_NAME).test(`a${'b'.repeat(31)}`) && !new RegExp(A.EVENT_NAME).test(`a${'b'.repeat(32)}`), 'the name of an event is no longer 32 characters at most');
});

test('the keys a program can read are the ones the contract lists, and Escape is none of them', () => {
  const text = /\* THE KEYS are in `f\.input`([\s\S]*?)Any other name throws\./.exec(CONTRACT)[1];
  const named = new Set([...text.matchAll(/'(\w+)'/g)].map((match) => match[1]));
  for (let at = 0; at < 26; at += 1) named.add(`Key${String.fromCharCode(65 + at)}`);
  for (let at = 0; at < 10; at += 1) named.add(`Digit${at}`);
  assert.deepEqual([...named].sort(), [...wire.KEY_CODES].sort());
  assert.ok(!wire.KEY_CODES.includes('Escape') && new Set(wire.KEY_CODES).size === wire.KEY_CODES.length);
  assert.ok(wire.KEY_CODES.length <= (wire.CONTROL.LENGTH - wire.CONTROL.KEYS) * wire.KEY_BITS, 'a tick has no room for every key');
});

test('LimitName is every name of LIMITS, which is what block.limits holds', () => {
  assert.deepEqual(union(MODULE, 'LimitName'), Object.keys(wire.LIMITS).sort());
  assert.deepEqual(union(TEXTS.wire, 'LimitName'), Object.keys(wire.LIMITS).sort());
});

test('FailureKind is every kind of failure the runtime and the host\'s check can say, and no other', () => {
  const kinds = new Set();
  const take = (text, ...patterns) => {
    for (const pattern of patterns) for (const match of text.matchAll(pattern)) kinds.add(match[1]);
  };
  /** A failure made by one of the runtime's own calls, with its kind as the first argument. */
  const CALLED = /\b(?:fail|failureOf|failure|giveUp|_fail)\('([a-z][a-z-]*)'/g;
  /** A failure written out, or a kind chosen for one. */
  const WRITTEN = /\bkind(?::| =) '([a-z][a-z-]*)'/g;
  take(TEXTS.modules, CALLED);
  take(TEXTS.outside, CALLED, WRITTEN);
  take(TEXTS.boot, CALLED, WRITTEN);
  take(TEXTS.child, CALLED, WRITTEN);
  // The writer's `kind:` is the kind of a surface. Its failures are all made by one call.
  take(TEXTS.writer, CALLED);
  // The kinds a failure to load may carry, which the loader names in what it throws.
  for (const text of [TEXTS.boot, TEXTS.child]) {
    const table = /const LOAD_KINDS = Object\.freeze\(\{([^}]+)\}\)/.exec(text);
    assert.ok(table, 'the runtime no longer has a table LOAD_KINDS');
    for (const match of table[1].matchAll(/'?([a-z][a-z-]*)'?: true/g)) kinds.add(match[1]);
  }
  // What the host's check says itself of a child that it ended.
  for (const kind of Object.values(check.ENDED_KINDS)) kinds.add(kind);
  assert.deepEqual(union(MODULE, 'FailureKind'), [...kinds].sort());
  // Each has its line in the list above the type.
  for (const kind of kinds) assert.match(MODULE, new RegExp(`^   \\* - (?:[a-z-]+, )*${kind}(?:, [a-z-]+)*: `, 'm'), `the contract does not say what ${kind} is`);
});

test('RefusalCode is every code the rule of meshes can refuse with', () => {
  const body = /pub fn code\(&self\) -> &'static str \{([\s\S]*?)\n    \}/.exec(TEXTS.place);
  assert.ok(body, 'the rule no longer has a function code');
  const codes = [...body[1].matchAll(/=> (?:\{\s*)?"([a-z-]+)"/g)].map((match) => match[1]).sort();
  assert.equal(codes.length, 7);
  assert.deepEqual(union(MODULE, 'RefusalCode'), codes);
  for (const code of codes) assert.match(MODULE, new RegExp(`^   \\* - (?:[a-z-]+, )*${code}(?:, [a-z-]+)*: `, 'm'), `the contract does not say what ${code} is`);
  // The rule says them: one mesh that breaks a rule, judged by the rule itself.
  const verdict = mesh.place(1, 0, new Uint8Array(18).fill(0xff), Uint16Array.of(6, 3, 6));
  assert.ok(!verdict.ok && codes.includes(verdict.code), `the rule refused with ${verdict.code}`);
});

test('ReportKind is every kind of report the page makes', () => {
  assert.deepEqual(union(MODULE, 'ReportKind'), union(TEXTS.wire, 'ReportKind'));
  for (const kind of union(MODULE, 'ReportKind')) assert.match(MODULE, new RegExp(`^   \\* - ${kind}: `, 'm'), `the contract does not say what ${kind} is`);
});

test('what \'mv\' gives a program is what the contract declares, in a visitor\'s copy and in the host\'s', () => {
  const declared = [...new Set([...MODULE.matchAll(/^  export (?:const|function) (\w+)/gm)].map((match) => match[1]))].sort();
  for (const role of ['visitor', 'host']) {
    const mv = mvOf(role);
    assert.deepEqual(Object.keys(mv).sort(), declared, `the 'mv' of a ${role}'s copy`);
    for (const name of ['world', 'audio', 'app', 'store', 'control', 'wallet', 'evm', 'payments', 'hyperliquid']) assert.deepEqual(Object.keys(mv[name]).sort(), members(name), `mv.${name} of a ${role}'s copy`);
    for (const name of ['action', 'thing', 'person', 'history']) assert.equal(typeof mv[name], 'function');
    // What each of the three gives, in both kinds of copy.
    const one = mv.thing('one', { state: { on: false } });
    assert.deepEqual(Object.keys(one).sort(), fields('Thing'), `a thing of a ${role}'s copy`);
    assert.deepEqual(Object.keys(mv.person({ sits: false })), ['sits']);
    assert.deepEqual(Object.keys(mv.history({ add() {}, clear() {} })).sort(), ['add', 'clear']);
    assert.equal(typeof mv.flush, 'function');
    assert.equal(typeof mv.asset, 'function');
    assert.equal(typeof mv.fetch, 'function');
    assert.equal(mv.world.isHost, role === 'host');
  }
  // The sentence that tells the values from the types, and the default export.
  const sentence = /Only ((?:`\w+`(?:, | and )?)+) exist when a program runs\./.exec(FLAT);
  assert.ok(sentence, 'the contract no longer says which names of \'mv\' exist when a program runs');
  assert.deepEqual([...sentence[1].matchAll(/`(\w+)`/g)].map((match) => match[1]).sort(), declared);
  const whole = /^  const mv: \{([^}]+)\};/m.exec(MODULE);
  assert.ok(whole, 'the contract declares no default export of \'mv\'');
  assert.deepEqual([...whole[1].matchAll(/(\w+): typeof \1/g)].map((match) => match[1]).sort(), declared);
});

test('the names of \'three/tsl\' and the other names of three\'s classes are the ones the sandbox has', () => {
  const kit = evaluated(TEXTS.kit).__mv_tsl;
  const lines = section("WHAT 'three/tsl' IS", 'WHAT IS THERE AND WHAT IS NOT, in the sandbox');
  const named = lines.filter((line) => /^    \S/.test(line)).flatMap((line) => line.trim().split(/\s+/));
  assert.deepEqual(named.sort(), Object.keys(kit.exports).sort());

  for (const text of [TEXTS.boot, TEXTS.child]) {
    const table = /const ALIASES = \{([^}]+)\}/.exec(text);
    assert.ok(table, 'the runtime no longer has a table ALIASES');
    const aliases = [...table[1].matchAll(/(\w+): '\w+'/g)].map((match) => match[1]);
    assert.ok(aliases.length > 0);
    const sentence = /The names ((?:`\w+`(?:, | and )?)+) are there as other names of the core classes\./.exec(FLAT);
    assert.ok(sentence, 'the contract no longer names the other names of three\'s classes');
    assert.deepEqual([...sentence[1].matchAll(/`(\w+)`/g)].map((match) => match[1]).sort(), aliases.sort());
  }
});
