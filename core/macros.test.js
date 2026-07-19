// node:test suite for the macros module. Run: node --test
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { undoRename } = require('./rename-engine.js');
const {
  planFolderNamespace,
  applyFolderNamespace,
  planExtract,
  applyExtract
} = require('./macros.js');

function mkState(items) {
  return {
    version: 11,
    graph: {},
    expressions: {
      list: items.map((it, i) =>
        typeof it === 'string'
          ? { type: 'expression', id: 'e' + i, latex: it }
          : Object.assign({ id: 'e' + i }, it))
    }
  };
}
const snap = (o) => JSON.parse(JSON.stringify(o));

function folderState() {
  return mkState([
    { type: 'folder', title: 'art' },                       // e0
    { type: 'expression', folderId: 'e0', latex: 'a=1' },   // e1
    { type: 'expression', folderId: 'e0', latex: 'l_{h}=2' }, // e2
    { type: 'expression', folderId: 'e0', latex: '\\theta_{1}=3' }, // e3
    'y=a+l_{h}\\cdot\\theta_{1}',                           // e4 outside refs
    'b=5'                                                   // e5 unrelated
  ]);
}

// --- Item 5: folder namespacing ---

test('folder plan: suffix rule for bare, subscripted, greek', () => {
  const { renames, warnings } = planFolderNamespace(folderState(), 'e0', 'S');
  assert.equal(warnings.length, 0);
  assert.deepEqual(renames.sort((x, y) => x.oldName.localeCompare(y.oldName)), [
    { oldName: '\\theta_1', newName: '\\theta_{1S}' },
    { oldName: 'a', newName: 'a_{S}' },
    { oldName: 'l_h', newName: 'l_{hS}' }
  ]);
});

test('folder plan: missing folder / bad suffix / empty folder warn', () => {
  assert.match(planFolderNamespace(folderState(), 'nope', 'S').warnings[0],
    /not found/);
  assert.match(planFolderNamespace(folderState(), 'e0', 'S!').warnings[0],
    /letters\/digits/);
  const empty = mkState([{ type: 'folder', title: 'void' }]);
  assert.match(planFolderNamespace(empty, 'e0', 'S').warnings[0],
    /No variable definitions/);
});

test('folder plan: chain ordering — a_{S} vacates before a moves in', () => {
  const state = mkState([
    { type: 'folder' },                                      // e0
    { type: 'expression', folderId: 'e0', latex: 'a=1' },    // e1
    { type: 'expression', folderId: 'e0', latex: 'a_{S}=2' } // e2
  ]);
  const { renames } = planFolderNamespace(state, 'e0', 'S');
  assert.deepEqual(renames, [
    { oldName: 'a_S', newName: 'a_{SS}' }, // must run first
    { oldName: 'a', newName: 'a_{S}' }
  ]);
});

test('folder plan: collision with an outside variable warns', () => {
  const state = mkState([
    { type: 'folder' },
    { type: 'expression', folderId: 'e0', latex: 'a=1' },
    'a_{S}=9' // outside the folder, already owns the target name
  ]);
  const { warnings } = planFolderNamespace(state, 'e0', 'S');
  assert.match(warnings[0], /"a_\{S\}" is already in use/);
});

test('folder apply: renames defs and all references, undo restores', () => {
  const state = folderState();
  const before = snap(state);
  const { renames } = planFolderNamespace(state, 'e0', 'S');
  const res = applyFolderNamespace(state, renames);
  assert.deepEqual(state, before); // input untouched
  const latex = (id) => res.newState.expressions.list.find(e => e.id === id).latex;
  assert.equal(latex('e1'), 'a_{S}=1');
  assert.equal(latex('e2'), 'l_{hS}=2');
  assert.equal(latex('e3'), '\\theta_{1S}=3');
  assert.equal(latex('e4'), 'y=a_{S}+l_{hS}\\cdot\\theta_{1S}'); // outside refs follow
  assert.equal(latex('e5'), 'b=5'); // unrelated untouched
  assert.equal(res.applied.length, 3);
  assert.deepEqual(undoRename(res.previousState), before); // one-level undo
});

test('folder apply: chain case ends with correct final names', () => {
  const state = mkState([
    { type: 'folder' },
    { type: 'expression', folderId: 'e0', latex: 'a=1' },
    { type: 'expression', folderId: 'e0', latex: 'a_{S}=a+1' }
  ]);
  const { renames } = planFolderNamespace(state, 'e0', 'S');
  const res = applyFolderNamespace(state, renames);
  const latex = (id) => res.newState.expressions.list.find(e => e.id === id).latex;
  assert.equal(latex('e1'), 'a_{S}=1');
  assert.equal(latex('e2'), 'a_{SS}=a_{S}+1');
});

// --- Item 6: extract ---

test('extract plan: exact literal only, token-safe', () => {
  const state = mkState(['m=9.81\\cdot3', 'k=9.81+x', 'p=19.81+l_{h2}', 'q=9.812']);
  const { definition, changes, warnings } = planExtract(state, '9.81', 'g');
  assert.equal(warnings.length, 0);
  assert.equal(definition.latex, 'g=9.81');
  assert.deepEqual(changes.map(c => [c.expressionId, c.after]), [
    ['e0', 'm=g\\cdot3'],
    ['e1', 'k=g+x']
  ]); // 19.81, 9.812, and l_{h2}'s interior untouched
});

test('extract plan: "2" never matches 12, 2.5, or subscript digits', () => {
  const state = mkState(['a=12+2.5+l_{h2}+2']);
  const { changes } = planExtract(state, '2', 'c');
  assert.equal(changes[0].after, 'a=12+2.5+l_{h2}+c_{}'.replace('c_{}', 'c'));
});

test('extract plan: exponents skipped by default, included via toggle', () => {
  const state = mkState(['y=x^{2}+2', 'w=x^2+1']);
  const def = planExtract(state, '2', 'c');
  assert.deepEqual(def.changes.map(c => c.after), ['y=x^{2}+c']); // ^{2} kept
  const inc = planExtract(state, '2', 'c', { includeExponents: true });
  assert.deepEqual(inc.changes.map(c => c.after), ['y=x^{c}+c', 'w=x^c+1']);
});

test('extract plan: validation and collision warnings', () => {
  const state = mkState(['a=2', 'c=7']);
  assert.match(planExtract(state, 'abc', 'c').warnings[0], /plain number/);
  assert.match(planExtract(state, '2', 'log').warnings[0], /New name/);
  assert.match(planExtract(state, '2', 'c').warnings[0], /already in use/);
  assert.match(planExtract(state, '99', 'c_{g}').warnings[0], /was not found/);
});

test('extract apply: definition inserted before first change, undo restores', () => {
  const state = mkState(['t=1', 'm=9.81x', 'k=9.81']);
  const before = snap(state);
  const plan = planExtract(state, '9.81', 'g');
  const { newState, previousState } = applyExtract(state, plan);
  assert.deepEqual(state, before); // input untouched
  const ids = newState.expressions.list.map(e => e.id);
  assert.deepEqual(ids, ['e0', 'dvt-extract-1', 'e1', 'e2']);
  assert.equal(newState.expressions.list[1].latex, 'g=9.81');
  assert.equal(newState.expressions.list[2].latex, 'm=gx');
  assert.deepEqual(undoRename(previousState), before);
});

test('extract apply: refuses empty plans and stale states', () => {
  const state = mkState(['a=2']);
  assert.throws(() => applyExtract(state, planExtract(state, '99', 'c')),
    /no changes/);
  const plan = planExtract(state, '2', 'c');
  const drifted = snap(state);
  drifted.expressions.list[0].latex = 'a=3';
  assert.throws(() => applyExtract(drifted, plan), /re-run renamePreview/);
});
