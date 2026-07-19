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

  return {
    analyzeDependencies: analyzeDependencies,
    findUnusedVariables: findUnusedVariables,
    findConflicts: findConflicts,
    findOccurrences: findOccurrences,
    definitionOf: definitionOf,
    BUILTINS: BUILTINS.slice()
  };
});
