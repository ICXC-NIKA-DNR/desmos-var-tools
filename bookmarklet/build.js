#!/usr/bin/env node
// Builds bookmarklet/bookmarklet.min.js: wraps core/rename-engine.js plus a
// prompt()-based UI into a single `javascript:` URI.
//
// Minification is deliberately conservative (strip whole-line comments,
// leading indentation, and blank lines; keep newlines for ASI safety) —
// correctness over bytes. See docs/dev-notes.md.
//
// Run: node bookmarklet/build.js
'use strict';

const fs = require('fs');
const path = require('path');

const core = fs.readFileSync(
  path.join(__dirname, '..', 'core', 'rename-engine.js'), 'utf8');

// UI flow: prompt old name → prompt new name → preview via confirm() →
// apply only on confirm. Typing "undo" as the old name reverts the last
// rename via undoRename. There is no code path that calls setState
// without the preview/confirm step.
const ui = `
(function () {
  var Calc = window.Calc;
  if (!Calc || typeof Calc.getState !== 'function' || typeof Calc.setState !== 'function') {
    alert('desmos-var-tools: window.Calc not found. Open a graph at https://www.desmos.com/calculator or https://www.desmos.com/3d and run the bookmarklet there.');
    return;
  }
  var T = window.DesmosVarTools;
  var undoSlot = window.__desmosVarToolsUndo;
  var oldName = prompt('desmos-var-tools \\u2014 variable to rename (e.g. l, l_h, \\\\theta)' + (undoSlot ? ', or type undo to revert the last rename' : ''));
  if (oldName === null || oldName.trim() === '') return;
  if (undoSlot && oldName.trim().toLowerCase() === 'undo') {
    if (confirm('Revert the last rename (' + undoSlot.label + ')?')) {
      Calc.setState(T.undoRename(undoSlot.previousState), { allowUndo: true });
      window.__desmosVarToolsUndo = null;
      alert('Reverted.');
    }
    return;
  }
  var newName = prompt('New name for "' + oldName + '":');
  if (newName === null || newName.trim() === '') return;
  var state = Calc.getState();
  var res = T.renamePreview(state, oldName, newName);
  var warn = res.warnings.length ? 'WARNINGS:\\n- ' + res.warnings.join('\\n- ') + '\\n\\n' : '';
  if (res.changes.length === 0) {
    alert('desmos-var-tools: nothing to change.\\n\\n' + warn);
    return;
  }
  var lines = res.changes.slice(0, 12).map(function (c) {
    return c.before + '\\n   \\u2192 ' + c.after;
  });
  if (res.changes.length > 12) {
    lines.push('\\u2026 and ' + (res.changes.length - 12) + ' more');
  }
  var msg = warn + 'Preview \\u2014 ' + res.changes.length + ' change(s):\\n\\n' + lines.join('\\n') + '\\n\\nApply these changes?';
  if (!confirm(msg)) return;
  var applied;
  try {
    applied = T.applyRename(state, res.changes);
  } catch (e) {
    alert('desmos-var-tools: ' + e.message);
    return;
  }
  Calc.setState(applied.newState, { allowUndo: true });
  window.__desmosVarToolsUndo = {
    previousState: applied.previousState,
    label: oldName.trim() + ' \\u2192 ' + newName.trim()
  };
  alert('Renamed "' + oldName.trim() + '" \\u2192 "' + newName.trim() + '" in ' + res.changes.length + ' place(s).\\nRun the bookmarklet again and type undo to revert.');
})();
`;

function conservativeMinify(src) {
  return src
    .split('\n')
    .map((line) => line.replace(/^\s+/, ''))
    .filter((line) => line !== '' && !line.startsWith('//'))
    .join('\n');
}

const combined = '(function(){\n' + conservativeMinify(core) + '\n' +
  conservativeMinify(ui) + '\n})();';

// Syntax-check the payload before emitting it.
new Function(combined); // throws on syntax error

const uri = 'javascript:' + encodeURIComponent(combined);
const outPath = path.join(__dirname, 'bookmarklet.min.js');
fs.writeFileSync(outPath, uri + '\n');
console.log('Wrote ' + outPath + ' (' + uri.length + ' chars)');
