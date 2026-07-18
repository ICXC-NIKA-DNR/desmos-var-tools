// desmos-var-tools — core rename engine
//
// Pure JS, no DOM/window/browser-extension APIs, no build step, no deps.
// Runs identically under node:test, in a bookmarklet, in a userscript, and
// (Phase 2) in an extension. See docs/dev-notes.md for the design log.
//
// Public API:
//   renamePreview(state, oldName, newName) -> { changes, warnings }
//     Dry run. Never mutates `state`. Each change is
//     { expressionId, before, after } (+ columnIndex for table headers).
//   applyRename(state, changes) -> { newState, previousState }
//     Both results are fresh deep clones; the input is never mutated.
//     Throws if the state no longer matches the previewed `before` texts.
//   undoRename(previousState) -> state
//     One-level undo: returns a fresh clone of the pre-rename state,
//     ready to hand to Calc.setState. previousState comes from applyRename.
//   parseIdentifier(input) / tokenize(latex)
//     Exposed for UI validation and tests.

(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = api;
  } else {
    root.DesmosVarTools = api;
  }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  var VERSION = '0.1.0';

  // LaTeX commands that are legal Desmos variable bases. Any backslash
  // command NOT in this set is consumed atomically and skipped, so its
  // letters (e.g. the l in \log) are unreachable as variable matches.
  var GREEK_NAMES = [
    'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta',
    'eta', 'theta', 'vartheta', 'iota', 'kappa', 'lambda', 'mu', 'nu',
    'xi', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi',
    'psi', 'omega', 'pi',
    'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon',
    'Phi', 'Psi', 'Omega'
  ];
  var GREEK = {};
  GREEK_NAMES.forEach(function (n) { GREEK[n] = true; });

  function isLetter(ch) {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
  }

  // s[i] must be '\\'. Returns the letter-run command name, '' for control
  // symbols like \, \\ \{ (backslash followed by a non-letter).
  function readCommandName(s, i) {
    var j = i + 1;
    while (j < s.length && isLetter(s[j])) j++;
    return s.slice(i + 1, j);
  }

  // s[i] must be '{'. Returns { end, inner } for the balanced group, or
  // null if the braces never close.
  function readBraceGroup(s, i) {
    var depth = 0;
    for (var j = i; j < s.length; j++) {
      if (s[j] === '{') depth++;
      else if (s[j] === '}') {
        depth--;
        if (depth === 0) return { end: j + 1, inner: s.slice(i + 1, j) };
      }
    }
    return null;
  }

  // i points just past a variable base. Folds `_x`, `_{...}` (balanced) or
  // `_\cmd` into the token. Returns { end, sub } with sub === null when
  // there is no (usable) subscript.
  function readSubscript(s, i) {
    if (s[i] !== '_') return { end: i, sub: null };
    var j = i + 1;
    if (j >= s.length) return { end: i, sub: null }; // dangling _
    if (s[j] === '{') {
      var g = readBraceGroup(s, j);
      if (!g) return { end: i, sub: null }; // unbalanced: treat as no sub
      return { end: g.end, sub: g.inner };
    }
    if (s[j] === '\\') {
      var name = readCommandName(s, j);
      if (name !== '') return { end: j + 1 + name.length, sub: '\\' + name };
      return { end: i, sub: null };
    }
    return { end: j + 1, sub: s[j] };
  }

  // Single left-to-right pass producing variable tokens with exact spans.
  // Everything that is not a variable token advances the cursor without
  // emitting anything, so command interiors can never be matched.
  function tokenize(s) {
    var tokens = [];
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (ch === '\\') {
        var name = readCommandName(s, i);
        if (name === '') {
          // Control symbol (\, \\ \{ \ …): backslash + exactly one char,
          // consumed atomically. Lone trailing backslash consumes itself.
          i = Math.min(i + 2, s.length);
          continue;
        }
        var after = i + 1 + name.length;
        if (name === 'operatorname') {
          // Skip the whole braced operator name; never scan its interior.
          if (s[after] === '{') {
            var g = readBraceGroup(s, after);
            i = g ? g.end : after;
          } else {
            i = after;
          }
          continue;
        }
        if (GREEK[name] === true) {
          var gs = readSubscript(s, after);
          tokens.push({ start: i, end: gs.end, base: '\\' + name, sub: gs.sub });
          i = gs.end;
          continue;
        }
        // Any other command (\log, \lim, \sin, \left, \frac, \cdot, …):
        // consumed atomically, skipped.
        i = after;
        continue;
      }
      if (isLetter(ch)) {
        var ls = readSubscript(s, i + 1);
        tokens.push({ start: i, end: ls.end, base: ch, sub: ls.sub });
        i = ls.end;
        continue;
      }
      i++; // digits, operators, braces, ^, whitespace, …
    }
    return tokens;
  }

  // Normalized identity: l_h and l_{h} both yield "l_h".
  function tokenName(t) {
    return t.sub === null ? t.base : t.base + '_' + t.sub;
  }

  // Canonical rendering for splicing in: subscripts always braced, which
  // is the form Desmos itself emits.
  function renderName(base, sub) {
    return sub === null ? base : base + '_{' + sub + '}';
  }

  // Parses user input into an identifier. Valid iff the tokenizer yields
  // exactly one token spanning the whole (trimmed) input.
  function parseIdentifier(input) {
    if (typeof input !== 'string' || input.trim() === '') {
      return { ok: false, error: 'empty or not a string' };
    }
    var s = input.trim();
    // Convenience: accept Greek names typed without the backslash
    // ("theta", "theta_1") and normalize to \theta form.
    var bare = /^([A-Za-z]+)(_.*)?$/.exec(s);
    if (bare && GREEK[bare[1]] === true) s = '\\' + s;
    var toks = tokenize(s);
    if (toks.length === 1 && toks[0].start === 0 && toks[0].end === s.length) {
      var t = toks[0];
      return {
        ok: true,
        name: tokenName(t),
        canonical: renderName(t.base, t.sub)
      };
    }
    var error = '"' + input + '" is not a single variable identifier.';
    var multi = /^([A-Za-z])([A-Za-z0-9]+)$/.exec(s);
    if (multi) {
      error = '"' + input + '" is not a single Desmos identifier (Desmos ' +
        'reads it as implicit multiplication). Did you mean "' +
        multi[1] + '_{' + multi[2] + '}"?';
    }
    return { ok: false, error: error };
  }

  // Visits every scanned latex field in a Desmos state: expression latex
  // plus table column headers. columnIndex is null for plain expressions.
  function eachLatexField(state, fn) {
    var list = state && state.expressions && state.expressions.list;
    if (!Array.isArray(list)) return;
    list.forEach(function (item) {
      if (!item) return;
      if (typeof item.latex === 'string') fn(item.id, null, item.latex);
      if (Array.isArray(item.columns)) {
        item.columns.forEach(function (col, ci) {
          if (col && typeof col.latex === 'string') fn(item.id, ci, col.latex);
        });
      }
    });
  }

  // Dry run: computes what WOULD change. Never mutates `state`.
  function renamePreview(state, oldName, newName) {
    var changes = [];
    var warnings = [];

    var oldId = parseIdentifier(oldName);
    var newId = parseIdentifier(newName);
    if (!oldId.ok) warnings.push('Old name: ' + oldId.error);
    if (!newId.ok) warnings.push('New name: ' + newId.error);
    if (!oldId.ok || !newId.ok) return { changes: changes, warnings: warnings };
    if (oldId.name === newId.name) {
      warnings.push('Old and new names are the same identifier ("' +
        oldId.name + '") — nothing to rename.');
      return { changes: changes, warnings: warnings };
    }

    var collisionIds = [];
    eachLatexField(state, function (id, columnIndex, latex) {
      var toks = tokenize(latex);
      var hasOld = false;
      var hasNew = false;
      var out = '';
      var last = 0;
      toks.forEach(function (t) {
        var nm = tokenName(t);
        if (nm === oldId.name) {
          hasOld = true;
          out += latex.slice(last, t.start) + newId.canonical;
          last = t.end;
        } else if (nm === newId.name) {
          hasNew = true;
        }
      });
      if (hasNew && collisionIds.indexOf(id) === -1) collisionIds.push(id);
      if (hasOld) {
        var change = {
          expressionId: id,
          before: latex,
          after: out + latex.slice(last)
        };
        if (columnIndex !== null) change.columnIndex = columnIndex;
        changes.push(change);
      }
    });

    if (changes.length === 0) {
      warnings.push('"' + oldId.name + '" was not found in any expression.');
    } else if (collisionIds.length > 0) {
      warnings.push('"' + newId.name + '" is already in use (expression ' +
        collisionIds.join(', ') + '). Applying will merge two previously ' +
        'distinct variables.');
    }
    return { changes: changes, warnings: warnings };
  }

  // Safe because Calc.getState() output is JSON-serializable by construction.
  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  // Applies a previewed change list. Returns { newState, previousState },
  // both fresh clones; the input `state` is never mutated. Throws if any
  // change's `before` no longer matches — i.e. the graph drifted since
  // the preview — so a stale preview can never be silently applied.
  function applyRename(state, changes) {
    var previousState = deepClone(state);
    var newState = deepClone(state);
    var list = newState && newState.expressions && newState.expressions.list;
    if (!Array.isArray(list)) {
      throw new Error('applyRename: state has no expressions.list');
    }
    (changes || []).forEach(function (c) {
      var item = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === c.expressionId) { item = list[i]; break; }
      }
      if (!item) {
        throw new Error('applyRename: expression "' + c.expressionId +
          '" not found — graph changed since preview; re-run renamePreview.');
      }
      if (typeof c.columnIndex === 'number') {
        var col = item.columns && item.columns[c.columnIndex];
        if (!col || col.latex !== c.before) {
          throw new Error('applyRename: table column ' + c.columnIndex +
            ' of "' + c.expressionId + '" no longer matches the preview; ' +
            're-run renamePreview.');
        }
        col.latex = c.after;
      } else {
        if (item.latex !== c.before) {
          throw new Error('applyRename: expression "' + c.expressionId +
            '" no longer matches the preview; re-run renamePreview.');
        }
        item.latex = c.after;
      }
    });
    return { newState: newState, previousState: previousState };
  }

  // One-level undo: hand back a fresh clone of the pre-rename state for
  // Calc.setState. `previousState` is the value returned by applyRename.
  function undoRename(previousState) {
    if (previousState === null || typeof previousState !== 'object') {
      throw new Error('undoRename: previousState must be the object ' +
        'returned by applyRename');
    }
    return deepClone(previousState);
  }

  return {
    VERSION: VERSION,
    renamePreview: renamePreview,
    applyRename: applyRename,
    undoRename: undoRename,
    parseIdentifier: parseIdentifier,
    tokenize: tokenize
  };
});
