// desmos-var-tools — analysis module (Phase 3, items 1-4).
//
// Read-only dependency/usage analysis over a Desmos state. Pure JS, no
// DOM/browser APIs, no mutation, node:test. Consumes only the rename
// engine's public exports (tokenize, parseIdentifier); the engine file
// itself is unchanged.
//
// SCOPE NOTE: analysis deliberately scans a WIDER field set than rename
// does (adds table cell values, slider bounds, parametric/polar domains).
// This is policy, not drift: rename rewrites only fields proven safe to
// rewrite; analysis reads more fields so usage answers are accurate.
// Point labels and clickable-object actions are still not scanned, which
// is why "unused" findings are advisory only.
//
// Public API:
//   analyzeDependencies(state) -> { variables, warnings }
//   findUnusedVariables(state) -> [{ name, definedIn }]
//   findConflicts(state)       -> [{ name, expressionIds }]   (item 4:
//     names with more than one definition)
//   findOccurrences(state, name) -> [{ expressionId, count }]
//   definitionOf(latex)        -> { name, params } | null  (shared with
//     macros.js)
//   BUILTINS                   -> array of names never treated as user
//     definitions (per design note: x y z t r u v e \theta \pi \tau)

(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./rename-engine.js'));
  } else {
    root.DesmosVarToolsAnalyze = factory(root.DesmosVarTools);
  }
})(typeof self !== 'undefined' ? self : globalThis, function (engine) {
  'use strict';

  var tokenize = engine.tokenize;
  var parseIdentifier = engine.parseIdentifier;

  var BUILTINS = ['x', 'y', 'z', 't', 'r', 'u', 'v', 'e',
    '\\theta', '\\pi', '\\tau'];
  var BUILTIN_SET = {};
  BUILTINS.forEach(function (n) { BUILTIN_SET[n] = true; });

  function tokenName(t) {
    return t.sub === null ? t.base : t.base + '_' + t.sub;
  }

  // Detects "this expression defines a variable/function" at token level:
  //   a=...            -> { name: 'a', params: [] }
  //   f\left(x\right)= -> { name: 'f', params: ['x'] }
  // Builtin names never count as definitions (x=3 is a vertical line).
  function definitionOf(latex) {
    if (typeof latex !== 'string') return null;
    var toks = tokenize(latex);
    if (toks.length === 0 || toks[0].start !== 0) return null;
    var name = tokenName(toks[0]);
    if (BUILTIN_SET[name] === true) return null;
    var rest = latex.slice(toks[0].end);
    if (/^\s*=/.test(rest)) return { name: name, params: [] };
    var fn = /^\\left\((.*?)\\right\)\s*=/.exec(rest);
    if (fn) {
      var params = tokenize(fn[1]).map(tokenName);
      return { name: name, params: params };
    }
    return null;
  }

  // Visits every analysis-scoped latex-bearing string field.
  // fn(expressionId, kind, text, columnIndex|null)
  function eachAnalyzedField(state, fn) {
    var list = state && state.expressions && state.expressions.list;
    if (!Array.isArray(list)) return;
    list.forEach(function (item) {
      if (!item) return;
      var id = item.id;
      if (typeof item.latex === 'string') fn(id, 'latex', item.latex, null);
      if (Array.isArray(item.columns)) {
        item.columns.forEach(function (col, ci) {
          if (!col) return;
          if (typeof col.latex === 'string') fn(id, 'columnHeader', col.latex, ci);
          if (Array.isArray(col.values)) {
            col.values.forEach(function (v) {
              if (typeof v === 'string' && v !== '') fn(id, 'cell', v, ci);
            });
          }
        });
      }
      ['sliderBounds', 'parametricDomain', 'polarDomain'].forEach(function (k) {
        var b = item[k];
        if (b && typeof b === 'object') {
          ['min', 'max', 'step'].forEach(function (bk) {
            if (typeof b[bk] === 'string' && b[bk] !== '') {
              fn(id, 'bound', b[bk], null);
            }
          });
        }
      });
    });
  }

  function namesIn(text) {
    return tokenize(text).map(tokenName);
  }

  // Item 1: per-variable defined/references/referencedBy map.
  function analyzeDependencies(state) {
    var vars = {};
    var warnings = [];
    function entry(name) {
      if (!vars[name]) {
        vars[name] = {
          definedIn: [],
          references: [],
          referencedBy: [],
          builtin: BUILTIN_SET[name] === true
        };
      }
      return vars[name];
    }
    function addTo(arr, v) { if (arr.indexOf(v) === -1) arr.push(v); }

    // First pass: find each item's defined name (expression defs and
    // single-identifier table column headers).
    var defs = {}; // id -> [{ name, params, columnIndex|null }]
    var list = (state && state.expressions && state.expressions.list) || [];
    list.forEach(function (item) {
      if (!item) return;
      var d = [];
      if (typeof item.latex === 'string') {
        var def = definitionOf(item.latex);
        if (def) d.push({ name: def.name, params: def.params, columnIndex: null });
      }
      if (Array.isArray(item.columns)) {
        item.columns.forEach(function (col, ci) {
          if (!col || typeof col.latex !== 'string') return;
          var toks = tokenize(col.latex);
          if (toks.length === 1 && toks[0].start === 0 &&
              toks[0].end === col.latex.length) {
            var nm = tokenName(toks[0]);
            if (BUILTIN_SET[nm] !== true) {
              d.push({ name: nm, params: [], columnIndex: ci });
            }
          }
        });
      }
      if (d.length) defs[item.id] = d;
      d.forEach(function (def) { addTo(entry(def.name).definedIn, item.id); });
    });

    // Second pass: attribute references.
    eachAnalyzedField(state, function (id, kind, text, columnIndex) {
      var itemDefs = defs[id] || [];
      // Which definition "owns" this field, if any: the expression def for
      // latex/bounds, the matching column def for header/cells.
      var owner = null;
      itemDefs.forEach(function (def) {
        if ((kind === 'latex' || kind === 'bound') && def.columnIndex === null) owner = def;
        if ((kind === 'cell' || kind === 'columnHeader') && def.columnIndex === columnIndex) owner = def;
      });
      var params = owner ? owner.params : [];
      var names = namesIn(text);
      names.forEach(function (nm, idx) {
        if (params.indexOf(nm) !== -1) return; // function params are local
        // Skip the defining occurrence itself (first token of a def latex).
        if (owner && kind === 'latex' && idx === 0 && nm === owner.name) return;
        if (owner && kind === 'columnHeader' && nm === owner.name) return;
        var en = entry(nm);
        addTo(en.referencedBy, id);
        if (owner) addTo(entry(owner.name).references, nm);
      });
    });

    // referencedBy excludes a variable's own defining expressions.
    Object.keys(vars).forEach(function (name) {
      var v = vars[name];
      v.referencedBy = v.referencedBy.filter(function (id) {
        return v.definedIn.indexOf(id) === -1;
      });
    });

    return { variables: vars, warnings: warnings };
  }

  // Item 2: defined, non-builtin, never referenced outside its definition.
  // Advisory: "not referenced in any scanned field" — labels/actions are
  // not scanned, so consumers must not auto-delete on this signal.
  function findUnusedVariables(state) {
    var deps = analyzeDependencies(state).variables;
    var out = [];
    Object.keys(deps).forEach(function (name) {
      var v = deps[name];
      if (!v.builtin && v.definedIn.length > 0 && v.referencedBy.length === 0) {
        out.push({ name: name, definedIn: v.definedIn.slice() });
      }
    });
    return out;
  }

  // Item 4: names with more than one definition.
  function findConflicts(state) {
    var deps = analyzeDependencies(state).variables;
    var out = [];
    Object.keys(deps).forEach(function (name) {
      var v = deps[name];
      if (v.definedIn.length > 1) {
        out.push({ name: name, expressionIds: v.definedIn.slice() });
      }
    });
    return out;
  }

  // Item 3 (engine side): where does `name` appear? Aggregated per
  // expression — enough for jump-to-usage targeting.
  function findOccurrences(state, name) {
    var id = parseIdentifier(name);
    if (!id.ok) return [];
    var counts = {};
    var order = [];
    eachAnalyzedField(state, function (exprId, kind, text) {
      var n = 0;
      namesIn(text).forEach(function (nm) { if (nm === id.name) n++; });
      if (n > 0) {
        if (!(exprId in counts)) { counts[exprId] = 0; order.push(exprId); }
        counts[exprId] += n;
      }
    });
    return order.map(function (exprId) {
      return { expressionId: exprId, count: counts[exprId] };
    });
  }

  // Phase 4 item 1: circular-definition detection over the existing
  // dependency adjacency. Tarjan SCC (iterative — art graphs can be
  // deep), then ONE representative concrete chain per non-trivial SCC
  // (a→b→…→a) plus the full member list. Deliberately not exhaustive
  // elementary-cycle enumeration: Desmos already errors on cycles; this
  // locates them.
  function findCycles(state) {
    var deps = analyzeDependencies(state).variables;
    var names = Object.keys(deps).filter(function (n) {
      return deps[n].definedIn.length > 0;
    });
    var isDefined = {};
    names.forEach(function (n) { isDefined[n] = true; });
    var adj = {};
    names.forEach(function (n) {
      adj[n] = deps[n].references.filter(function (r) { return isDefined[r] === true; });
    });

    var index = {}, low = {}, onStack = {}, stack = [], counter = 0, sccs = [];
    names.forEach(function (root) {
      if (index[root] !== undefined) return;
      var work = [{ node: root, childIdx: 0 }];
      index[root] = low[root] = counter++;
      stack.push(root); onStack[root] = true;
      while (work.length) {
        var f = work[work.length - 1];
        var succs = adj[f.node];
        if (f.childIdx < succs.length) {
          var w = succs[f.childIdx++];
          if (index[w] === undefined) {
            index[w] = low[w] = counter++;
            stack.push(w); onStack[w] = true;
            work.push({ node: w, childIdx: 0 });
          } else if (onStack[w] && index[w] < low[f.node]) {
            low[f.node] = index[w];
          }
        } else {
          work.pop();
          if (work.length) {
            var p = work[work.length - 1].node;
            if (low[f.node] < low[p]) low[p] = low[f.node];
          }
          if (low[f.node] === index[f.node]) {
            var comp = [], w2;
            do { w2 = stack.pop(); onStack[w2] = false; comp.push(w2); }
            while (w2 !== f.node);
            sccs.push(comp);
          }
        }
      }
    });

    var cycles = [];
    sccs.forEach(function (comp) {
      var inComp = {};
      comp.forEach(function (n) { inComp[n] = true; });
      var start = comp.slice().sort()[0]; // deterministic representative
      var selfLoop = adj[start].indexOf(start) !== -1;
      if (comp.length === 1 && !selfLoop) return;
      var chain;
      if (comp.length === 1) {
        chain = [start, start];
      } else {
        // BFS within the SCC from `start`; stop at a node with an edge
        // back to start. Guaranteed to exist (strong connectivity).
        var prev = {}; prev[start] = null;
        var q = [start], endNode = null;
        while (q.length && endNode === null) {
          var n = q.shift();
          var ss = adj[n];
          for (var i = 0; i < ss.length; i++) {
            var s = ss[i];
            if (inComp[s] !== true) continue;
            if (s === start && n !== start) { endNode = n; break; }
            if (prev[s] === undefined) { prev[s] = n; q.push(s); }
          }
        }
        var path = [], cur = endNode;
        while (cur !== null) { path.unshift(cur); cur = prev[cur]; }
        chain = path.concat([start]); // [start, ..., endNode, start]
      }
      cycles.push({ members: comp.slice().sort(), chain: chain });
    });
    return cycles;
  }

  // Phase 4 item 4 (computation half; rendering lives in the panel).
  // Nodes: non-builtin variables — defined (solid) plus referenced-but-
  // undefined (hollow). Edge A→B: A's definition references B.
  function buildDependencyGraph(state) {
    var deps = analyzeDependencies(state).variables;
    var names = Object.keys(deps).filter(function (n) { return !deps[n].builtin; });
    var nodeSet = {};
    names.forEach(function (n) { nodeSet[n] = true; });
    var nodes = names.map(function (n) {
      return { name: n, defined: deps[n].definedIn.length > 0,
        definedIn: deps[n].definedIn.slice() };
    });
    var edges = [];
    names.forEach(function (n) {
      if (deps[n].definedIn.length === 0) return;
      deps[n].references.forEach(function (r) {
        if (nodeSet[r] === true) edges.push({ from: n, to: r, cycle: false });
      });
    });
    var cycles = findCycles(state);
    var cycleEdge = {};
    cycles.forEach(function (c) {
      for (var i = 0; i + 1 < c.chain.length; i++) {
        cycleEdge[c.chain[i] + ' ' + c.chain[i + 1]] = true;
      }
    });
    edges.forEach(function (e) {
      e.cycle = cycleEdge[e.from + ' ' + e.to] === true;
    });
    return { nodes: nodes, edges: edges, cycles: cycles };
  }

  // Deterministic PRNG so layouts are unit-testable and reproducible.
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Hand-rolled Fruchterman-Reingold with grid-bucketed repulsion
  // (cutoff radius = one cell), sized per the Phase 4 note for the
  // 300-800 node range with headroom; N>3000 returns the random seed
  // placement untouched (caller shows a notice). Zero dependencies.
  function layoutDependencyGraph(graph, opts) {
    opts = opts || {};
    var W = opts.width || 600, H = opts.height || 400;
    var iters = opts.iterations || 250;
    var rand = mulberry32(opts.seed === undefined ? 42 : opts.seed);
    var nodes = graph.nodes;
    var N = nodes.length;
    var pos = {};
    if (N === 0) return pos;
    nodes.forEach(function (n) {
      pos[n.name] = { x: 10 + rand() * (W - 20), y: 10 + rand() * (H - 20) };
    });
    if (N === 1) { pos[nodes[0].name] = { x: W / 2, y: H / 2 }; return pos; }
    if (N > 3000) return pos;
    var k = 0.9 * Math.sqrt(W * H / N);
    var cutoff = 2 * k;
    var t = Math.max(W, H) / 10;
    var cool = t / (iters + 1);
    var namesArr = nodes.map(function (n) { return n.name; });
    for (var it = 0; it < iters; it++) {
      var disp = {};
      namesArr.forEach(function (n) { disp[n] = { x: 0, y: 0 }; });
      var grid = {};
      namesArr.forEach(function (n) {
        var key = Math.floor(pos[n].x / cutoff) + ',' + Math.floor(pos[n].y / cutoff);
        (grid[key] = grid[key] || []).push(n);
      });
      namesArr.forEach(function (n) {
        var cx = Math.floor(pos[n].x / cutoff), cy = Math.floor(pos[n].y / cutoff);
        for (var gx = cx - 1; gx <= cx + 1; gx++) {
          for (var gy = cy - 1; gy <= cy + 1; gy++) {
            var cell = grid[gx + ',' + gy];
            if (!cell) continue;
            for (var ci = 0; ci < cell.length; ci++) {
              var m = cell[ci];
              if (m === n) continue;
              var dx = pos[n].x - pos[m].x, dy = pos[n].y - pos[m].y;
              var d = Math.sqrt(dx * dx + dy * dy) || 0.01;
              if (d > cutoff) continue;
              var f = (k * k) / d;
              disp[n].x += (dx / d) * f;
              disp[n].y += (dy / d) * f;
            }
          }
        }
      });
      graph.edges.forEach(function (e) {
        if (e.from === e.to) return;
        var dx = pos[e.from].x - pos[e.to].x, dy = pos[e.from].y - pos[e.to].y;
        var d = Math.sqrt(dx * dx + dy * dy) || 0.01;
        var f = (d * d) / k;
        var ux = dx / d, uy = dy / d;
        disp[e.from].x -= ux * f; disp[e.from].y -= uy * f;
        disp[e.to].x += ux * f; disp[e.to].y += uy * f;
      });
      namesArr.forEach(function (n) {
        var d = Math.sqrt(disp[n].x * disp[n].x + disp[n].y * disp[n].y) || 0.01;
        var lim = Math.min(d, t);
        pos[n].x = Math.min(W - 10, Math.max(10, pos[n].x + (disp[n].x / d) * lim));
        pos[n].y = Math.min(H - 10, Math.max(10, pos[n].y + (disp[n].y / d) * lim));
      });
      t -= cool;
    }
    return pos;
  }

  // Phase 4 item 5: read-only variable map export.
  function exportVariableMap(state, format) {
    var md = format !== 'text';
    var deps = analyzeDependencies(state).variables;
    var conflicts = {};
    findConflicts(state).forEach(function (c) { conflicts[c.name] = true; });
    var byDefId = {};
    Object.keys(deps).forEach(function (n) {
      deps[n].definedIn.forEach(function (id) {
        (byDefId[id] = byDefId[id] || []).push(n);
      });
    });
    var seen = {};
    var lines = md ? ['# Variable map', ''] : [];
    var list = (state && state.expressions && state.expressions.list) || [];
    list.forEach(function (it) {
      if (!it || !byDefId[it.id]) return;
      byDefId[it.id].forEach(function (n) {
        if (seen[n] === true) return;
        seen[n] = true;
        var def = typeof it.latex === 'string' ? it.latex : '(table column)';
        var refs = deps[n].referencedBy.length;
        var notes = [];
        if (refs === 0) notes.push('UNUSED');
        if (conflicts[n] === true) notes.push('CONFLICT');
        var tail = refs + ' reference(s)' + (notes.length ? ' — ' + notes.join(', ') : '');
        lines.push(md
          ? '- **' + n + '** (' + it.id + '): `' + def + '` — ' + tail
          : n + '\t' + it.id + '\t' + def + '\t' + tail);
      });
    });
    if (lines.length === (md ? 2 : 0)) lines.push(md ? '_no variables defined_' : 'no variables defined');
    return lines.join('\n');
  }

  return {
    analyzeDependencies: analyzeDependencies,
    findUnusedVariables: findUnusedVariables,
    findConflicts: findConflicts,
    findOccurrences: findOccurrences,
    findCycles: findCycles,
    buildDependencyGraph: buildDependencyGraph,
    layoutDependencyGraph: layoutDependencyGraph,
    exportVariableMap: exportVariableMap,
    definitionOf: definitionOf,
    BUILTINS: BUILTINS.slice()
  };
});
