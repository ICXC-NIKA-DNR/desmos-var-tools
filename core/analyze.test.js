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

// --- Phase 4: findCycles ---

const { findCycles, buildDependencyGraph, layoutDependencyGraph,
  exportVariableMap } = require('./analyze.js');

test('cycles: 2-cycle reported with exact chain', () => {
  const state = mkState(['a=b+1', 'b=a-1', 'c=a']);
  const cycles = findCycles(state);
  assert.equal(cycles.length, 1);
  assert.deepEqual(cycles[0].members, ['a', 'b']);
  assert.deepEqual(cycles[0].chain, ['a', 'b', 'a']);
});

test('cycles: 3-cycle chain walks the loop', () => {
  const state = mkState(['a=b', 'b=c', 'c=a']);
  const cycles = findCycles(state);
  assert.equal(cycles.length, 1);
  assert.deepEqual(cycles[0].chain, ['a', 'b', 'c', 'a']);
});

test('cycles: self-loop is a length-1 cycle', () => {
  const state = mkState(['a=a+1']);
  assert.deepEqual(findCycles(state), [{ members: ['a'], chain: ['a', 'a'] }]);
});

test('cycles: DAG has none; undefined refs cannot cycle', () => {
  const state = mkState(['a=b+q', 'b=c', 'c=2']);
  assert.deepEqual(findCycles(state), []);
});

test('cycles: two independent cycles both reported', () => {
  const state = mkState(['a=b', 'b=a', 'p=q', 'q=p', 'z=1']);
  const cycles = findCycles(state);
  assert.deepEqual(cycles.map(c => c.members).sort(), [['a', 'b'], ['p', 'q']]);
});

test('cycles: through slider bounds (wider analysis scope)', () => {
  const state = mkState([
    { type: 'expression', latex: 'a=1',
      sliderBounds: { min: '0', max: 'b', step: '' } },
    'b=a',
  ]);
  assert.equal(findCycles(state).length, 1);
});

// --- Phase 4: buildDependencyGraph ---

test('graph: nodes, hollow undefined, edges, cycle flags', () => {
  const state = mkState(['a=b+q', 'b=a']);
  const g = buildDependencyGraph(state);
  const byName = Object.fromEntries(g.nodes.map(n => [n.name, n]));
  assert.equal(byName.a.defined, true);
  assert.equal(byName.q.defined, false); // hollow: referenced, never defined
  const ab = g.edges.find(e => e.from === 'a' && e.to === 'b');
  const aq = g.edges.find(e => e.from === 'a' && e.to === 'q');
  assert.equal(ab.cycle, true);
  assert.equal(aq.cycle, false);
  assert.equal(g.cycles.length, 1);
});

test('graph: builtins excluded as clutter', () => {
  const state = mkState(['a=x^{2}+\\tau']);
  const g = buildDependencyGraph(state);
  assert.deepEqual(g.nodes.map(n => n.name), ['a']);
});

// --- Phase 4: layoutDependencyGraph ---

test('layout: deterministic for a fixed seed, in bounds', () => {
  const state = mkState(['a=b', 'b=c', 'c=2', 'd=a+c', 'e=1']);
  const g = buildDependencyGraph(state);
  const p1 = layoutDependencyGraph(g, { width: 500, height: 400, seed: 7 });
  const p2 = layoutDependencyGraph(g, { width: 500, height: 400, seed: 7 });
  assert.deepEqual(p1, p2);
  for (const n of Object.keys(p1)) {
    assert.ok(p1[n].x >= 10 && p1[n].x <= 490 && p1[n].y >= 10 && p1[n].y <= 390);
  }
  const p3 = layoutDependencyGraph(g, { width: 500, height: 400, seed: 8 });
  assert.notDeepEqual(p1, p3); // seed actually matters
});

test('layout: connected nodes end up closer than unconnected clusters', () => {
  // two 3-cliques with no cross edges (avoid r/t/u/v — builtins)
  const state = mkState(['a=b+c', 'b=c', 'c=1', 'p=q+s', 'q=s', 's=2']);
  const g = buildDependencyGraph(state);
  const pos = layoutDependencyGraph(g, { width: 600, height: 400, seed: 3 });
  const d = (u, v) => Math.hypot(pos[u].x - pos[v].x, pos[u].y - pos[v].y);
  const intra = (d('a', 'b') + d('b', 'c') + d('p', 'q') + d('q', 's')) / 4;
  const inter = (d('a', 'p') + d('b', 'q') + d('c', 's')) / 3;
  assert.ok(intra < inter, `intra ${intra} should be < inter ${inter}`);
});

// --- Phase 4: exportVariableMap ---

test('export: markdown lines with annotations, deterministic order', () => {
  const state = mkState(['w=5', 'l=2', 'y=lx', 'a=1', 'a=2']);
  const md = exportVariableMap(state, 'markdown');
  const lines = md.split('\n');
  assert.equal(lines[0], '# Variable map');
  assert.match(md, /- \*\*w\*\* \(e0\): `w=5` — 0 reference\(s\) — UNUSED/);
  assert.match(md, /- \*\*l\*\* \(e1\): `l=2` — 1 reference\(s\)/);
  assert.match(md, /- \*\*a\*\* \(e3\): `a=1` — 0 reference\(s\) — UNUSED, CONFLICT/);
  assert.ok(md.indexOf('**w**') < md.indexOf('**l**')); // state order
  const txt = exportVariableMap(state, 'text');
  assert.match(txt, /^w\te0\tw=5\t0 reference/m);
});
