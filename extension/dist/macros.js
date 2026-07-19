// desmos-var-tools — macros module (Phase 3, items 5-6).
//
// Plan generators that execute through the UNMODIFIED engine:
// folder-level namespacing runs each rename through renamePreview/
// applyRename sequentially; extract-to-constant produces span-splice
// changes in applyRename's own change shape. Pure JS, no DOM/browser
// APIs, node:test.
//
// Public API:
//   planFolderNamespace(state, folderId, suffix)
//     -> { renames: [{oldName, newName}], warnings }
//   applyFolderNamespace(state, renames)
//     -> { newState, previousState, warnings, applied }
//   planExtract(state, literal, newName, opts)
//     -> { definition, changes, warnings }   opts: { includeExponents }
//   applyExtract(state, plan) -> { newState, previousState }
//
// Undo for both macros is the standard one-level path:
// undoRename(previousState). Write scope is applyRename's write scope
// (expression latex + table column headers); analysis-only fields are
// never written.

(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./rename-engine.js'), require('./analyze.js'));
  } else {
    root.DesmosVarToolsMacros = factory(root.DesmosVarTools, root.DesmosVarToolsAnalyze);
  }
})(typeof self !== 'undefined' ? self : globalThis, function (engine, analyze) {
  'use strict';

  function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

  // ---------------- Item 5: folder-level namespacing ----------------

  // Suffix rule (signed off): a -> a_{S}; l_h -> l_{hS}; \theta_1 -> \theta_{1S}.
  function suffixName(name, suffix) {
    var id = engine.parseIdentifier(name);
    if (!id.ok) return null;
    var m = /^(.*?)_\{?(.*?)\}?$/.exec(id.canonical);
    if (id.canonical.indexOf('_') === -1) {
      return id.canonical + '_{' + suffix + '}';
    }
    return m[1] + '_{' + m[2] + suffix + '}';
  }

  function planFolderNamespace(state, folderId, suffix) {
    var warnings = [];
    var renames = [];
    var list = (state && state.expressions && state.expressions.list) || [];
    var folder = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].type === 'folder' && list[i].id === folderId) {
        folder = list[i];
        break;
      }
    }
    if (!folder) {
      warnings.push('Folder "' + folderId + '" not found.');
      return { renames: renames, warnings: warnings };
    }
    if (typeof suffix !== 'string' || !/^[A-Za-z0-9]+$/.test(suffix)) {
      warnings.push('Suffix must be letters/digits only (it is appended ' +
        'inside subscripts).');
      return { renames: renames, warnings: warnings };
    }

    // Variables defined by the folder's member expressions. Each entry
    // carries BOTH forms: canonical (a_{S}, l_{max}) is the currency for
    // suffixName/renamePreview — normalized multi-char subscripts (l_max)
    // are not parseable input — while normalized is kept for dedup and
    // the ordering map below.
    var defined = [];
    var definedNames = {};
    function addDef(name, canonical) {
      if (definedNames[name] === true) return;
      definedNames[name] = true;
      defined.push({ name: name, canonical: canonical });
    }
    list.forEach(function (item) {
      if (!item || item.folderId !== folderId) return;
      if (typeof item.latex === 'string') {
        var def = analyze.definitionOf(item.latex);
        if (def) {
          var t = engine.tokenize(item.latex)[0];
          addDef(def.name,
            t.sub === null ? t.base : t.base + '_{' + t.sub + '}');
        }
      }
      if (Array.isArray(item.columns)) {
        item.columns.forEach(function (col) {
          if (!col || typeof col.latex !== 'string') return;
          var pid = engine.parseIdentifier(col.latex);
          if (pid.ok && col.latex.trim() === col.latex &&
              definedNames[pid.name] !== true &&
              analyze.BUILTINS.indexOf(pid.name) === -1) {
            // header must be exactly one identifier to be a definition
            var occ = engine.tokenize(col.latex);
            if (occ.length === 1 && occ[0].start === 0 &&
                occ[0].end === col.latex.length) addDef(pid.name, pid.canonical);
          }
        });
      }
    });
    if (defined.length === 0) {
      warnings.push('No variable definitions found in folder "' +
        (folder.title || folderId) + '".');
      return { renames: renames, warnings: warnings };
    }

    defined.forEach(function (d) {
      var nn = suffixName(d.canonical, suffix);
      if (nn === null) {
        warnings.push('Could not build a suffixed name for "' + d.name + '".');
        return;
      }
      renames.push({ oldName: d.canonical, newName: nn });
    });

    // Ordering: if my newName equals another rename's oldName, that one
    // must run first (vacate the target). Pure suffixing chains but never
    // cycles; abort with a warning if that assumption ever breaks.
    // oldName/newName are canonical; the map is keyed by NORMALIZED name
    // so both subscript spellings resolve to the same entry.
    var byOld = {};
    renames.forEach(function (r) {
      byOld[engine.parseIdentifier(r.oldName).name] = r;
    });
    function target(r) {
      var id = engine.parseIdentifier(r.newName);
      return id.ok ? byOld[id.name] : undefined;
    }
    var ordered = [];
    var stateMark = {}; // name -> 'visiting' | 'done'
    var cyclic = false;
    function visit(r) {
      if (stateMark[r.oldName] === 'done') return;
      if (stateMark[r.oldName] === 'visiting') { cyclic = true; return; }
      stateMark[r.oldName] = 'visiting';
      var dep = target(r);
      if (dep) visit(dep);
      stateMark[r.oldName] = 'done';
      ordered.push(r);
    }
    renames.forEach(visit);
    if (cyclic) {
      warnings.push('Rename ordering conflict detected; aborting plan.');
      return { renames: [], warnings: warnings };
    }

    // Collision pre-check: target names already in use that are not
    // themselves being renamed away (warn-but-allow, per Phase 1 policy).
    ordered.forEach(function (r) {
      if (target(r)) return; // vacated by an earlier step
      var occ = analyze.findOccurrences(state, r.newName);
      if (occ.length > 0) {
        warnings.push('"' + r.newName + '" is already in use (' +
          occ.map(function (o) { return o.expressionId; }).join(', ') +
          ') — applying will merge it with the renamed "' + r.oldName + '".');
      }
    });

    return { renames: ordered, warnings: warnings };
  }

  // Runs each rename through the unmodified engine against the evolving
  // state. Input state is never mutated; one-level undo of the whole
  // macro = undoRename(previousState).
  function applyFolderNamespace(state, renames) {
    var previousState = deepClone(state);
    var cur = state;
    var warnings = [];
    var applied = [];
    (renames || []).forEach(function (r) {
      var res = engine.renamePreview(cur, r.oldName, r.newName);
      res.warnings.forEach(function (w) {
        warnings.push(r.oldName + ' → ' + r.newName + ': ' + w);
      });
      if (res.changes.length === 0) return;
      cur = engine.applyRename(cur, res.changes).newState;
      applied.push({ oldName: r.oldName, newName: r.newName,
        changeCount: res.changes.length });
    });
    var newState = cur === state ? deepClone(state) : cur;
    return { newState: newState, previousState: previousState,
      warnings: warnings, applied: applied };
  }

  // ---------------- Item 6: extract to slider/constant ----------------

  // Number tokens: maximal digit/decimal runs outside identifier tokens
  // (subscript and command interiors are unreachable via the engine
  // tokenizer's spans). Exact-string match only.
  function numberSpans(latex) {
    var idSpans = engine.tokenize(latex).map(function (t) {
      return [t.start, t.end];
    });
    function inIdentifier(a, b) {
      return idSpans.some(function (s) { return a < s[1] && b > s[0]; });
    }
    var out = [];
    var re = /\d+(\.\d+)?/g;
    var m;
    while ((m = re.exec(latex)) !== null) {
      var a = m.index, b = m.index + m[0].length;
      if (inIdentifier(a, b)) continue;
      if (a > 0 && latex[a - 1] === '.') continue; // fragment of a malformed decimal
      out.push({ start: a, end: b, text: m[0] });
    }
    return out;
  }

  // Direct exponent forms only: ^2 and ^{2}. (A literal inside a larger
  // exponent expression like ^{2+a} is treated as a normal occurrence.)
  function isExponent(latex, span) {
    var i = span.start;
    if (i > 0 && latex[i - 1] === '^') return true;
    if (i > 1 && latex[i - 1] === '{' && latex[i - 2] === '^' &&
        latex[span.end] === '}') return true;
    return false;
  }

  function planExtract(state, literal, newName, opts) {
    var includeExponents = !!(opts && opts.includeExponents);
    var warnings = [];
    var changes = [];
    if (typeof literal !== 'string' || !/^\d+(\.\d+)?$/.test(literal.trim())) {
      warnings.push('Literal must be a plain number like 2 or 9.81.');
      return { definition: null, changes: changes, warnings: warnings };
    }
    literal = literal.trim();
    var id = engine.parseIdentifier(newName);
    if (!id.ok) {
      warnings.push('New name: ' + id.error);
      return { definition: null, changes: changes, warnings: warnings };
    }
    // Canonical form — normalized multi-char-subscript names don't parse.
    var occ = analyze.findOccurrences(state, id.canonical);
    if (occ.length > 0) {
      warnings.push('"' + id.name + '" is already in use (' +
        occ.map(function (o) { return o.expressionId; }).join(', ') + ').');
    }

    // Write scope = applyRename's write scope: latex + column headers.
    var list = (state && state.expressions && state.expressions.list) || [];
    list.forEach(function (item) {
      if (!item) return;
      var fields = [];
      if (typeof item.latex === 'string') fields.push({ text: item.latex, columnIndex: null });
      if (Array.isArray(item.columns)) {
        item.columns.forEach(function (col, ci) {
          if (col && typeof col.latex === 'string') fields.push({ text: col.latex, columnIndex: ci });
        });
      }
      fields.forEach(function (f) {
        var spans = numberSpans(f.text).filter(function (s) {
          if (s.text !== literal) return false;
          if (!includeExponents && isExponent(f.text, s)) return false;
          return true;
        });
        if (spans.length === 0) return;
        var out = '';
        var last = 0;
        spans.forEach(function (s) {
          out += f.text.slice(last, s.start) + id.canonical;
          last = s.end;
        });
        var change = { expressionId: item.id, before: f.text,
          after: out + f.text.slice(last) };
        if (f.columnIndex !== null) change.columnIndex = f.columnIndex;
        changes.push(change);
      });
    });

    if (changes.length === 0) {
      warnings.push('Literal "' + literal + '" was not found as a ' +
        'standalone number in any expression.');
    }
    return {
      definition: { latex: id.canonical + '=' + literal },
      changes: changes,
      warnings: warnings
    };
  }

  function applyExtract(state, plan) {
    if (!plan || !plan.definition || !Array.isArray(plan.changes) ||
        plan.changes.length === 0) {
      throw new Error('applyExtract: plan has no changes — run planExtract ' +
        'and preview first.');
    }
    var applied = engine.applyRename(state, plan.changes); // drift-checked
    var newState = applied.newState;
    var list = newState.expressions.list;
    // Deterministic fresh id.
    var n = 1;
    while (list.some(function (it) { return it && it.id === 'dvt-extract-' + n; })) n++;
    var firstIdx = list.length;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === plan.changes[0].expressionId) { firstIdx = i; break; }
    }
    list.splice(firstIdx, 0, {
      type: 'expression',
      id: 'dvt-extract-' + n,
      latex: plan.definition.latex
    });
    return { newState: newState, previousState: applied.previousState };
  }

  // ---------------- Phase 4 item 2: safe-clean collision cascade ----------------

  // User wants oldName -> newName but newName is taken. Plan two engine
  // renames: (1) cascade newName out of the way to a suffixed target,
  // (2) the primary rename. Cascade target escalates deterministically
  // (b_{old}, b_{old2}, ...) until free across the whole state.
  function planCascade(state, oldName, newName, opts) {
    var warnings = [];
    var fail = function () {
      return { ok: false, steps: [], previews: [], cascadeTarget: null, warnings: warnings };
    };
    var oldId = engine.parseIdentifier(oldName);
    var newId = engine.parseIdentifier(newName);
    if (!oldId.ok) warnings.push('Old name: ' + oldId.error);
    if (!newId.ok) warnings.push('New name: ' + newId.error);
    var suffix = 'old';
    if (opts && opts.suffix !== undefined && opts.suffix !== '') {
      if (typeof opts.suffix === 'string' && /^[A-Za-z0-9]+$/.test(opts.suffix)) {
        suffix = opts.suffix;
      } else {
        warnings.push('Cascade suffix must be letters/digits only.');
      }
    }
    if (warnings.length) return fail();
    // NOTE: always pass CANONICAL forms to findOccurrences — normalized
    // names with multi-char subscripts (b_old) are not parseable input.
    if (analyze.findOccurrences(state, newId.canonical).length === 0) {
      warnings.push('"' + newId.name + '" is not in use — no cascade needed; ' +
        'use a plain rename.');
      return fail();
    }
    var target = null;
    for (var n = 0; n < 100; n++) {
      var cand = suffixName(newId.canonical, n === 0 ? suffix : suffix + (n + 1));
      if (cand === null) break;
      var candId = engine.parseIdentifier(cand);
      if (!candId.ok) break;
      if (candId.name === oldId.name || candId.name === newId.name) continue;
      if (analyze.findOccurrences(state, candId.canonical).length === 0) {
        target = cand;
        break;
      }
    }
    if (target === null) {
      warnings.push('Could not find a free cascade target for "' +
        newId.name + '" (tried "' + suffix + '" with escalation).');
      return fail();
    }
    var steps = [
      { oldName: newId.canonical, newName: target },     // cascade
      { oldName: oldId.canonical, newName: newId.canonical } // primary
    ];
    var p1 = engine.renamePreview(state, steps[0].oldName, steps[0].newName);
    var mid = p1.changes.length ? engine.applyRename(state, p1.changes).newState : state;
    var p2 = engine.renamePreview(mid, steps[1].oldName, steps[1].newName);
    warnings = warnings.concat(p1.warnings).concat(p2.warnings);
    return { ok: true, steps: steps, previews: [p1, p2],
      cascadeTarget: target, warnings: warnings };
  }

  // Recomputes both steps against the passed (fresh) state, so the
  // engine's drift check stays real. previousState is intentionally the
  // POST-cascade snapshot: one-level undo reverts ONLY the primary
  // rename (maintainer decision, Phase 4 note 2) — the cascade rename
  // stays and must be reverted manually if unwanted.
  function applyCascade(state, plan) {
    if (!plan || plan.ok !== true || !Array.isArray(plan.steps) || plan.steps.length !== 2) {
      throw new Error('applyCascade: invalid plan — run planCascade first.');
    }
    var p1 = engine.renamePreview(state, plan.steps[0].oldName, plan.steps[0].newName);
    if (p1.changes.length === 0) {
      throw new Error('applyCascade: cascade step found nothing to rename — ' +
        'graph changed since preview; re-run the cascade preview.');
    }
    var a1 = engine.applyRename(state, p1.changes);
    var p2 = engine.renamePreview(a1.newState, plan.steps[1].oldName, plan.steps[1].newName);
    if (p2.changes.length === 0) {
      throw new Error('applyCascade: primary step found nothing to rename — ' +
        'graph changed since preview; re-run the cascade preview.');
    }
    var a2 = engine.applyRename(a1.newState, p2.changes);
    return { newState: a2.newState, previousState: a2.previousState };
  }

  // ---------------- Phase 4 item 3: regression decoupling ----------------

  var DISABLED_PREFIX = '[disabled regression] ';

  // Turns a solved regression's fitted parameters into plain assignment
  // expressions and DISABLES the original by converting it to a text
  // item (same id, latex preserved in the text). Probe-verified
  // mechanics (see dev-notes): there is no native disabled state,
  // hidden:true does not stop a regression defining its parameters, and
  // leaving the regression active would silently turn externally
  // defined parameters into fixed inputs (Desmos stops fitting them).
  function planRegressionDecouple(state, expressionId) {
    var warnings = [];
    var fail = function () {
      return { ok: false, expressionId: expressionId, assignments: [],
        disabledText: null, originalLatex: null, warnings: warnings };
    };
    var list = (state && state.expressions && state.expressions.list) || [];
    var item = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === expressionId) { item = list[i]; break; }
    }
    if (!item || typeof item.latex !== 'string') {
      warnings.push('Expression "' + expressionId + '" not found.');
      return fail();
    }
    if (item.latex.indexOf('\\sim') === -1) {
      warnings.push('Expression "' + expressionId + '" is not a regression.');
      return fail();
    }
    var params = item.regressionParameters;
    if (!params || typeof params !== 'object' || Object.keys(params).length === 0) {
      warnings.push('Regression "' + expressionId + '" has no solved ' +
        'parameters (still solving, or errored).');
      return fail();
    }
    var deps = analyze.analyzeDependencies(state).variables;
    var assignments = [];
    Object.keys(params).forEach(function (key) {
      var id = engine.parseIdentifier(key);
      if (!id.ok || typeof params[key] !== 'number' || !isFinite(params[key])) {
        warnings.push('Skipping parameter "' + key + '" (unparseable name ' +
          'or non-numeric value).');
        return;
      }
      // Full stored precision on purpose: truncating would change the graph.
      assignments.push({ name: id.name, latex: id.canonical + '=' + String(params[key]) });
      var d = deps[id.name];
      if (d && d.definedIn.length > 0) {
        warnings.push('"' + id.name + '" is also defined in ' +
          d.definedIn.join(', ') + ' — the new assignment will conflict.');
      }
    });
    if (assignments.length === 0) {
      warnings.push('No usable parameters to extract.');
      return fail();
    }
    return {
      ok: true,
      expressionId: expressionId,
      originalLatex: item.latex,
      disabledText: DISABLED_PREFIX + item.latex,
      assignments: assignments,
      warnings: warnings
    };
  }

  // Drift criterion: the regression's latex must still match the plan.
  // Undo (one-level) restores the original item exactly, styling
  // included; manual recovery later = copy the latex out of the text
  // note (styling lost) — stated in the consumers' UI.
  function applyRegressionDecouple(state, plan) {
    if (!plan || plan.ok !== true) {
      throw new Error('applyRegressionDecouple: invalid plan — run ' +
        'planRegressionDecouple first.');
    }
    var previousState = deepClone(state);
    var newState = deepClone(state);
    var list = newState && newState.expressions && newState.expressions.list;
    if (!Array.isArray(list)) {
      throw new Error('applyRegressionDecouple: state has no expressions.list');
    }
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === plan.expressionId) { idx = i; break; }
    }
    if (idx === -1 || list[idx].latex !== plan.originalLatex) {
      throw new Error('applyRegressionDecouple: regression "' +
        plan.expressionId + '" changed since preview — re-run the preview.');
    }
    list[idx] = { type: 'text', id: plan.expressionId, text: plan.disabledText };
    var n = 1;
    var insert = plan.assignments.map(function (a) {
      while (list.some(function (it) { return it && it.id === 'dvt-regress-' + n; })) n++;
      var expr = { type: 'expression', id: 'dvt-regress-' + n, latex: a.latex };
      n++;
      return expr;
    });
    list.splice.apply(list, [idx + 1, 0].concat(insert));
    return { newState: newState, previousState: previousState };
  }

  return {
    planFolderNamespace: planFolderNamespace,
    applyFolderNamespace: applyFolderNamespace,
    planExtract: planExtract,
    applyExtract: applyExtract,
    planCascade: planCascade,
    applyCascade: applyCascade,
    planRegressionDecouple: planRegressionDecouple,
    applyRegressionDecouple: applyRegressionDecouple
  };
});
