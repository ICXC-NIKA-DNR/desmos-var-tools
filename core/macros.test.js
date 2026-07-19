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
  // oldName is CANONICAL (renamePreview input); braced subscripts kept.
  assert.deepEqual(renames.sort((x, y) => x.oldName.localeCompare(y.oldName)), [
    { oldName: '\\theta_{1}', newName: '\\theta_{1S}' },
    { oldName: 'a', newName: 'a_{S}' },
    { oldName: 'l_{h}', newName: 'l_{hS}' }
  ]);
});

test('folder plan+apply: multi-char subscript defs are handled (regression)', () => {
  // l_{max} normalizes to l_max, which is NOT parseable identifier input —
  // the plan must carry canonical forms or this variable is silently
  // skipped with a "Could not build a suffixed name" warning.
  const state = mkState([
    { type: 'folder', title: 'art' },                          // e0
    { type: 'expression', folderId: 'e0', latex: 'l_{max}=2' }, // e1
    'y=l_{max}+1'                                              // e2 outside ref
  ]);
  const { renames, warnings } = planFolderNamespace(state, 'e0', 'S');
  assert.equal(warnings.length, 0);
  assert.deepEqual(renames, [{ oldName: 'l_{max}', newName: 'l_{maxS}' }]);
  const res = applyFolderNamespace(state, renames);
  const latex = (id) => res.newState.expressions.list.find(e => e.id === id).latex;
  assert.equal(latex('e1'), 'l_{maxS}=2');
  assert.equal(latex('e2'), 'y=l_{maxS}+1');
  assert.equal(res.applied.length, 1);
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
    { oldName: 'a_{S}', newName: 'a_{SS}' }, // must run first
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

// --- Phase 4 item 2: collision cascade ---

const { planCascade, applyCascade } = require('./macros.js');

test('cascade plan: two steps, default suffix', () => {
  const state = mkState(['a=1', 'b=2', 'y=a+b']);
  const plan = planCascade(state, 'a', 'b');
  assert.equal(plan.ok, true);
  assert.equal(plan.cascadeTarget, 'b_{old}');
  assert.deepEqual(plan.steps, [
    { oldName: 'b', newName: 'b_{old}' },
    { oldName: 'a', newName: 'b' }
  ]);
  assert.equal(plan.previews[0].changes.length, 2); // b=2 and y ref
  assert.equal(plan.previews[1].changes.length, 2); // a=1 and y ref
  // post-cascade primary preview must NOT warn about collision
  assert.deepEqual(plan.warnings, []);
});

test('cascade plan: escalates when b_{old} is already taken', () => {
  const state = mkState(['a=1', 'b=2', 'b_{old}=3']);
  const plan = planCascade(state, 'a', 'b');
  assert.equal(plan.cascadeTarget, 'b_{old2}');
});

test('cascade plan: custom suffix and subscripted collision target', () => {
  const state = mkState(['a=1', 'l_{h}=2']);
  const plan = planCascade(state, 'a', 'l_h', { suffix: 'bak' });
  assert.equal(plan.cascadeTarget, 'l_{hbak}');
});

test('cascade plan: warns when no collision or bad suffix', () => {
  const state = mkState(['a=1']);
  assert.match(planCascade(state, 'a', 'b').warnings[0], /not in use/);
  assert.match(planCascade(mkState(['a=1', 'b=2']), 'a', 'b', { suffix: '!' })
    .warnings[0], /letters\/digits/);
});

test('cascade apply: end state correct; undo reverts ONLY the primary', () => {
  const state = mkState(['a=1', 'b=2', 'y=a+b']);
  const before = snap(state);
  const plan = planCascade(state, 'a', 'b');
  const { newState, previousState } = applyCascade(state, plan);
  assert.deepEqual(state, before); // input untouched
  const latex = (s, id) => s.expressions.list.find(e => e.id === id).latex;
  assert.equal(latex(newState, 'e0'), 'b=1');           // a -> b
  assert.equal(latex(newState, 'e1'), 'b_{old}=2');     // b -> b_old
  assert.equal(latex(newState, 'e2'), 'y=b+b_{old}');   // refs follow both
  const undone = undoRename(previousState);
  assert.equal(latex(undone, 'e0'), 'a=1');             // primary reverted
  assert.equal(latex(undone, 'e1'), 'b_{old}=2');       // cascade STAYS
  assert.equal(latex(undone, 'e2'), 'y=a+b_{old}');
});

test('cascade apply: refuses stale state (drift)', () => {
  const state = mkState(['a=1', 'b=2']);
  const plan = planCascade(state, 'a', 'b');
  const drifted = snap(state);
  drifted.expressions.list[1].latex = 'c=2'; // b vanished since preview
  assert.throws(() => applyCascade(drifted, plan), /re-run the cascade/);
});

test('regression: collision checks work for multi-char-subscript names', () => {
  // 'c_{gg}' normalizes to 'c_gg', which is NOT parseable input syntax —
  // collision checks must use the canonical form internally.
  const state = mkState(['c_{gg}=7', 'a=2']);
  assert.match(planExtract(state, '2', 'c_{gg}').warnings[0], /already in use/);
  const casc = planCascade(state, 'a', 'c_{gg}');
  assert.equal(casc.ok, true);
  assert.equal(casc.cascadeTarget, 'c_{ggold}');
});

// --- Phase 4 item 3: regression decoupling ---

const { planRegressionDecouple, applyRegressionDecouple } = require('./macros.js');

function regState() {
  // Shape matches the live-probed getState() output for regressions.
  return mkState([
    { type: 'table', columns: [
      { latex: 'x_{1}', values: ['1', '2', '3', '4'] },
      { latex: 'y_{1}', values: ['2.1', '4.2', '5.9', '8.4'] } ] },
    { type: 'expression', latex: 'y_{1}\\sim mx_{1}+b',
      color: '#000000', residualVariable: 'e_{1}',
      regressionParameters: { m: 2.06, b: 0 } },
    'f\\left(x\\right)=mx+b',
    { type: 'expression', latex: 'y_{1}\\sim a_{1}x_{1}^{2}+c',
      regressionParameters: { 'a_{1}': 0.40232558139534885, c: 2.1325581395348836 } },
  ]);
}

test('decouple plan: assignments from params, full precision, latex keys', () => {
  const plan = planRegressionDecouple(regState(), 'e3');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.assignments.map(a => a.latex), [
    'a_{1}=0.40232558139534885',
    'c=2.1325581395348836',
  ]);
  assert.equal(plan.disabledText,
    '[disabled regression] y_{1}\\sim a_{1}x_{1}^{2}+c');
  assert.equal(plan.warnings.length, 0);
});

test('decouple plan: warns when a param is defined elsewhere', () => {
  const state = regState();
  state.expressions.list.push({ type: 'expression', id: 'e4', latex: 'm=5' });
  const plan = planRegressionDecouple(state, 'e1');
  assert.equal(plan.ok, true);
  assert.match(plan.warnings[0], /"m" is also defined in e4/);
});

test('decouple plan: rejects non-regressions and unsolved regressions', () => {
  assert.match(planRegressionDecouple(regState(), 'e2').warnings[0],
    /not a regression/);
  assert.match(planRegressionDecouple(regState(), 'nope').warnings[0],
    /not found/);
  const unsolved = mkState([
    { type: 'expression', latex: 'y_{1}\\sim mx_{1}+b' }]);
  assert.match(planRegressionDecouple(unsolved, 'e0').warnings[0],
    /no solved parameters/);
});

test('decouple apply: converts to text in place, inserts assignments, undo exact', () => {
  const state = regState();
  const before = snap(state);
  const plan = planRegressionDecouple(state, 'e1');
  const { newState, previousState } = applyRegressionDecouple(state, plan);
  assert.deepEqual(state, before); // input untouched
  const ids = newState.expressions.list.map(e => e.id);
  assert.deepEqual(ids, ['e0', 'e1', 'dvt-regress-1', 'dvt-regress-2', 'e2', 'e3']);
  const conv = newState.expressions.list[1];
  assert.deepEqual(conv, { type: 'text', id: 'e1',
    text: '[disabled regression] y_{1}\\sim mx_{1}+b' });
  assert.equal(newState.expressions.list[2].latex, 'm=2.06');
  assert.equal(newState.expressions.list[3].latex, 'b=0');
  const undone = undoRename(previousState);
  assert.deepEqual(undone, before); // exact restore incl. color/residual
});

test('decouple apply: refuses drifted regression latex', () => {
  const state = regState();
  const plan = planRegressionDecouple(state, 'e1');
  const drifted = snap(state);
  drifted.expressions.list[1].latex = 'y_{1}\\sim mx_{1}';
  assert.throws(() => applyRegressionDecouple(drifted, plan), /re-run the preview/);
});

test('decouple apply: fresh ids avoid collisions with existing dvt-regress ids', () => {
  const state = regState();
  state.expressions.list.push(
    { type: 'expression', id: 'dvt-regress-1', latex: 'q_{9}=1' });
  const plan = planRegressionDecouple(state, 'e1');
  const { newState } = applyRegressionDecouple(state, plan);
  const ids = newState.expressions.list.map(e => e.id);
  assert.deepEqual(ids.filter(i => i.startsWith('dvt-regress')).sort(),
    ['dvt-regress-1', 'dvt-regress-2', 'dvt-regress-3']);
});
