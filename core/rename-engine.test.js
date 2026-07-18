// node:test suite for the rename engine. Run: node --test core/
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  renamePreview,
  applyRename,
  undoRename,
  parseIdentifier,
  tokenize
} = require('./rename-engine.js');

function mkState(latexes) {
  return {
    version: 11,
    randomSeed: 'abc',
    graph: { viewport: { xmin: -10, xmax: 10, ymin: -10, ymax: 10 } },
    expressions: {
      list: latexes.map((latex, i) => ({
        type: 'expression',
        id: 'e' + i,
        latex
      }))
    }
  };
}

function snapshot(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// --- Design-note example A: bare rename avoids subscripts and \log ---

test('A: rename l→r skips l_{h}, l_h and \\log', () => {
  const state = mkState(['l+l_{h}+\\log\\left(l_h\\cdot l\\right)']);
  const { changes, warnings } = renamePreview(state, 'l', 'r');
  assert.equal(warnings.length, 0);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].expressionId, 'e0');
  assert.equal(changes[0].after, 'r+l_{h}+\\log\\left(l_h\\cdot r\\right)');
});

// --- Design-note example B: subscripted rename hits both spellings ---

test('B: rename l_h→l_{max} hits l_h and l_{h}, not l or l_{h2}', () => {
  const state = mkState(['l_h+l_{h}-l+l_{h2}']);
  const { changes, warnings } = renamePreview(state, 'l_h', 'l_{max}');
  assert.equal(warnings.length, 0);
  assert.equal(changes[0].after, 'l_{max}+l_{max}-l+l_{h2}');
});

test('B2: renaming bare l leaves every subscripted form alone', () => {
  const state = mkState(['l_h+l_{h}+l_{h2}']);
  const { changes, warnings } = renamePreview(state, 'l', 'm');
  assert.equal(changes.length, 0);
  assert.match(warnings[0], /was not found/);
});

// --- Design-note example C: collision warns but still previews ---

test('C: rename a→b warns when b already defined elsewhere', () => {
  const state = mkState(['\\sin\\left(a\\right)+a_{2}', 'b=3']);
  const { changes, warnings } = renamePreview(state, 'a', 'b');
  assert.equal(changes.length, 1);
  assert.equal(changes[0].expressionId, 'e0');
  assert.equal(changes[0].after, '\\sin\\left(b\\right)+a_{2}');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /"b" is already in use/);
  assert.match(warnings[0], /e1/);
});

// --- Design-note example D: Greek bases ---

test('D: rename \\theta→\\phi leaves \\theta_1/\\theta_{1} alone', () => {
  const state = mkState(['\\theta+\\theta_{1}\\cdot\\theta_1']);
  const { changes, warnings } = renamePreview(state, '\\theta', '\\phi');
  assert.equal(warnings.length, 0);
  assert.equal(changes[0].after, '\\phi+\\theta_{1}\\cdot\\theta_1');
});

test('D2: rename \\theta_1→\\theta_{0} hits both spellings, not bare \\theta', () => {
  const state = mkState(['\\theta+\\theta_{1}\\cdot\\theta_1']);
  const { changes } = renamePreview(state, '\\theta_1', '\\theta_{0}');
  assert.equal(changes[0].after, '\\theta+\\theta_{0}\\cdot\\theta_{0}');
});

test('D3: greek name accepted without backslash as convenience', () => {
  const state = mkState(['\\theta_{1}+1']);
  const { changes } = renamePreview(state, 'theta_1', 'theta_2');
  assert.equal(changes[0].after, '\\theta_{2}+1');
});

// --- Command interiors are unreachable ---

test('never matches inside \\log, \\lim, \\sin, \\operatorname{}', () => {
  const state = mkState([
    '\\log\\left(2\\right)+\\lim+\\sin\\left(2\\right)',
    'a\\operatorname{mod}b'
  ]);
  // Renaming any letter appearing inside those commands must leave the
  // commands and the \operatorname block byte-for-byte intact.
  for (const letter of ['l', 'o', 'g', 'i', 'm', 's', 'n', 'd']) {
    const { changes } = renamePreview(state, letter, 'z');
    for (const c of changes) {
      for (const cmd of ['\\log', '\\lim', '\\sin', '\\left', '\\right']) {
        if (c.before.includes(cmd)) {
          assert.ok(c.after.includes(cmd), `${cmd} corrupted in "${c.after}"`);
        }
      }
      if (c.before.includes('\\operatorname{mod}')) {
        assert.ok(c.after.includes('\\operatorname{mod}'));
      }
    }
  }
  // The only real tokens in e1 are a and b:
  const { changes } = renamePreview(state, 'm', 'q');
  assert.equal(changes.length, 0);
  const ra = renamePreview(state, 'a', 'c');
  assert.equal(ra.changes.length, 1);
  assert.equal(ra.changes[0].after, 'c\\operatorname{mod}b');
});

test('control symbols: piecewise \\left\\{...\\right\\} still tokenizes', () => {
  const state = mkState(['\\left\\{l>0:l_h\\right\\}']);
  const { changes } = renamePreview(state, 'l', 'm');
  assert.equal(changes[0].after, '\\left\\{m>0:l_h\\right\\}');
});

test('compound subscript is opaque: renaming b skips a_{b+c_{2}}', () => {
  const state = mkState(['a_{b+c_{2}}+b']);
  const { changes } = renamePreview(state, 'b', 'd');
  assert.equal(changes[0].after, 'a_{b+c_{2}}+d');
});

// --- Multi-expression state with mixed matches ---

test('multi-expression: only matching expressions appear in changes', () => {
  const state = mkState(['a+1', 'x^{2}', 'a_{2}+a', '\\frac{a}{2}']);
  const { changes, warnings } = renamePreview(state, 'a', 'k');
  assert.equal(warnings.length, 0);
  assert.deepEqual(changes.map(c => c.expressionId), ['e0', 'e2', 'e3']);
  assert.equal(changes[1].after, 'a_{2}+k');
  assert.equal(changes[2].after, '\\frac{k}{2}');
});

test('table column headers are scanned with columnIndex recorded', () => {
  const state = mkState(['l+1']);
  state.expressions.list.push({
    type: 'table',
    id: 't1',
    columns: [{ latex: 'x_{1}', values: ['1', '2'] }, { latex: 'l', values: ['3', '4'] }]
  });
  const { changes } = renamePreview(state, 'l', 'm');
  assert.equal(changes.length, 2);
  assert.deepEqual(changes[1], {
    expressionId: 't1', columnIndex: 1, before: 'l', after: 'm'
  });
});

// --- Warnings and validation ---

test('no-match rename returns empty changes plus a warning, never throws', () => {
  const state = mkState(['x+y']);
  const { changes, warnings } = renamePreview(state, 'q', 'z');
  assert.equal(changes.length, 0);
  assert.match(warnings[0], /"q" was not found/);
});

test('multi-letter bare names are rejected with a suggestion', () => {
  const state = mkState(['a\\cdot b']);
  const r1 = renamePreview(state, 'ab', 'c');
  assert.equal(r1.changes.length, 0);
  assert.match(r1.warnings[0], /Did you mean "a_\{b\}"/);
  const r2 = renamePreview(state, 'a', 'log');
  assert.equal(r2.changes.length, 0);
  assert.match(r2.warnings[0], /New name/);
});

test('same old and new name warns and does nothing', () => {
  const state = mkState(['l_{h}+1']);
  const { changes, warnings } = renamePreview(state, 'l_h', 'l_{h}');
  assert.equal(changes.length, 0);
  assert.match(warnings[0], /same identifier/);
});

// --- Purity ---

test('renamePreview never mutates the input state', () => {
  const state = mkState(['l+l_{h}', 'b=3']);
  const before = snapshot(state);
  renamePreview(state, 'l', 'b');
  assert.deepEqual(state, before);
});

test('applyRename returns fresh objects and leaves input untouched', () => {
  const state = mkState(['l+l_{h}+\\log\\left(l\\right)']);
  const before = snapshot(state);
  const { changes } = renamePreview(state, 'l', 'r');
  const { newState, previousState } = applyRename(state, changes);
  assert.notEqual(newState, state);
  assert.notEqual(previousState, state);
  assert.notEqual(newState, previousState);
  assert.deepEqual(state, before);          // input unmodified
  assert.deepEqual(previousState, before);  // snapshot of pre-rename state
  assert.equal(newState.expressions.list[0].latex,
    'r+l_{h}+\\log\\left(r\\right)');
});

test('applyRename throws instead of applying a stale preview', () => {
  const state = mkState(['l+1']);
  const { changes } = renamePreview(state, 'l', 'm');
  const drifted = snapshot(state);
  drifted.expressions.list[0].latex = 'l+2'; // user edited since preview
  assert.throws(() => applyRename(drifted, changes), /re-run renamePreview/);
});

// --- Undo ---

test('undo round-trip: apply then undo restores exact prior state', () => {
  const state = mkState(['\\theta_{1}+l_h', 'l_h\\cdot2']);
  const before = snapshot(state);
  const { changes } = renamePreview(state, 'l_h', 'l_{len}');
  const applied = applyRename(state, changes);
  assert.notDeepEqual(applied.newState, before);
  const undone = undoRename(applied.previousState);
  assert.deepEqual(undone, before);                  // exact restore
  assert.notEqual(undone, applied.previousState);    // fresh clone
  assert.deepEqual(state, before);                   // input still untouched
});

test('undoRename rejects garbage input', () => {
  assert.throws(() => undoRename(null), /previousState/);
  assert.throws(() => undoRename('nope'), /previousState/);
});

// --- Low-level helpers ---

test('parseIdentifier normalizes both subscript spellings to one name', () => {
  assert.equal(parseIdentifier('l_h').name, 'l_h');
  assert.equal(parseIdentifier('l_{h}').name, 'l_h');
  assert.equal(parseIdentifier(' \\theta_1 ').name, '\\theta_1');
  assert.equal(parseIdentifier('x').canonical, 'x');
  assert.equal(parseIdentifier('l_h').canonical, 'l_{h}');
  assert.equal(parseIdentifier('ab').ok, false);
  assert.equal(parseIdentifier('').ok, false);
  assert.equal(parseIdentifier('\\log').ok, false);
});

test('tokenize spans are exact and commands are atomic', () => {
  const toks = tokenize('l+\\log\\left(l_{h}\\right)');
  assert.deepEqual(
    toks.map(t => ({ name: t.sub === null ? t.base : t.base + '_' + t.sub, start: t.start, end: t.end })),
    [{ name: 'l', start: 0, end: 1 }, { name: 'l_h', start: 12, end: 17 }]
  );
});
