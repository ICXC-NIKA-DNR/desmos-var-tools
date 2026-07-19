// node:test suite for the analysis module. Run: node --test
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  analyzeDependencies,
  findUnusedVariables,
  findConflicts,
  findOccurrences,
  definitionOf,
  BUILTINS
} = require('./analyze.js');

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

// --- definitionOf ---

test('definitionOf: simple, function, and non-definitions', () => {
  assert.deepEqual(definitionOf('a=2'), { name: 'a', params: [] });
  assert.deepEqual(definitionOf('l_{h}=0.5'), { name: 'l_h', params: [] });
  assert.deepEqual(definitionOf('f\\left(x\\right)=x+a'),
    { name: 'f', params: ['x'] });
  assert.deepEqual(definitionOf('g\\left(u,w\\right)=uw'),
    { name: 'g', params: ['u', 'w'] });
  assert.equal(definitionOf('\\sin\\left(a\\right)'), null); // no def
  assert.equal(definitionOf('a+b=3'), null); // token0 not directly followed by =
  assert.equal(definitionOf('x=3'), null);   // builtin: vertical line, not a def
  assert.equal(definitionOf('\\tau=1'), null); // builtin per design review
});

test('BUILTINS contains \\tau per review', () => {
  assert.ok(BUILTINS.includes('\\tau'));
  assert.ok(BUILTINS.includes('x'));
});

// --- analyzeDependencies ---

test('dependency map: definedIn / references / referencedBy', () => {
  const state = mkState(['a=2', 'b=a+1', '\\sin\\left(ab\\right)']);
  const { variables } = analyzeDependencies(state);
  assert.deepEqual(variables.a.definedIn, ['e0']);
  assert.deepEqual(variables.a.referencedBy, ['e1', 'e2']);
  assert.deepEqual(variables.b.definedIn, ['e1']);
  assert.deepEqual(variables.b.references, ['a']);
  assert.deepEqual(variables.b.referencedBy, ['e2']);
});

test('function params are local, non-params count', () => {
  const state = mkState(['f\\left(q\\right)=q+a', 'a=1', 'q=7']);
  const { variables } = analyzeDependencies(state);
  assert.deepEqual(variables.f.references, ['a']); // q excluded as param
  assert.deepEqual(variables.q.referencedBy, []);  // body q was the param
  assert.deepEqual(variables.a.referencedBy, ['e0']);
});

test('builtins are marked and never definitions', () => {
  const state = mkState(['x=3', 'y=x^{2}', '\\tau+1']);
  const { variables } = analyzeDependencies(state);
  assert.equal(variables.x.builtin, true);
  assert.equal(variables.x.definedIn.length, 0);
  assert.equal(variables['\\tau'].builtin, true);
});

test('wider-scope references: slider bounds and table cells count', () => {
  const state = mkState([
    { type: 'expression', latex: 'l=2',
      sliderBounds: { min: '-m', max: 'm', step: '' } },
    'm=10',
    { type: 'table', columns: [
      { latex: 'x_{1}', values: ['1', '2'] },
      { latex: 'y_{1}', values: ['k', 'k+1'] }
    ] },
    'k=3'
  ]);
  const { variables } = analyzeDependencies(state);
  assert.deepEqual(variables.m.referencedBy, ['e0']); // via sliderBounds only
  assert.deepEqual(variables.k.referencedBy, ['e2']); // via table cells only
  assert.deepEqual(variables.x_1.definedIn, ['e2']);  // column header defines
});

// --- findUnusedVariables ---

test('unused: flags only defined+unreferenced non-builtins', () => {
  const state = mkState([
    'w=5',                       // defined, never used -> flagged
    'l=2', 'y=lx',               // l used -> not flagged
    { type: 'expression', latex: 'm=1',
      sliderBounds: { min: '0', max: 'n', step: '' } },
    'n=9'                        // used only in m's bounds -> rescued
  ]);
  const unused = findUnusedVariables(state);
  assert.deepEqual(unused.map(u => u.name).sort(), ['m', 'w']);
});

test('recursive definition does not count as its own usage', () => {
  const state = mkState(['f\\left(n\\right)=f\\left(n-1\\right)']);
  const unused = findUnusedVariables(state);
  assert.deepEqual(unused.map(u => u.name), ['f']);
});

// --- findConflicts ---

test('conflicts: multiple definitions of the same name', () => {
  const state = mkState(['a=1', 'a=2', 'b=3',
    { type: 'table', columns: [{ latex: 'b', values: [] }] }]);
  const conflicts = findConflicts(state);
  assert.deepEqual(conflicts.map(c => c.name).sort(), ['a', 'b']);
  const a = conflicts.find(c => c.name === 'a');
  assert.deepEqual(a.expressionIds, ['e0', 'e1']);
});

test('no conflicts on a clean graph', () => {
  const state = mkState(['a=1', 'b=a']);
  assert.deepEqual(findConflicts(state), []);
});

// --- findOccurrences ---

test('occurrences: per-expression counts, token-safe', () => {
  const state = mkState(['l+l\\cdot l_{h}', '\\log\\left(2\\right)', 'l=1']);
  const occ = findOccurrences(state, 'l');
  assert.deepEqual(occ, [
    { expressionId: 'e0', count: 2 },
    { expressionId: 'e2', count: 1 }
  ]);
  assert.deepEqual(findOccurrences(state, 'nope_x'), []);
  assert.deepEqual(findOccurrences(state, 'ab'), []); // invalid identifier
});

// --- purity ---

test('analysis never mutates the input state', () => {
  const state = mkState(['a=2', 'b=a',
    { type: 'table', columns: [{ latex: 'c', values: ['a'] }] }]);
  const before = JSON.parse(JSON.stringify(state));
  analyzeDependencies(state);
  findUnusedVariables(state);
  findConflicts(state);
  findOccurrences(state, 'a');
  assert.deepEqual(state, before);
});
