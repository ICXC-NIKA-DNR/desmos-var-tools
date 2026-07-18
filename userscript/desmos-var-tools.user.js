// ==UserScript==
// @name         desmos-var-tools
// @namespace    https://github.com/ICXC-NIKA-DNR/desmos-var-tools
// @version      0.2.0
// @description  Rename variables in the Desmos graphing calculator, with dry-run preview and one-level undo.
// @author       James Hernandez
// @match        https://www.desmos.com/calculator*
// @match        https://www.desmos.com/3d*
// @require      https://raw.githubusercontent.com/ICXC-NIKA-DNR/desmos-var-tools/main/core/rename-engine.js
// @grant        none
// @license      MIT
// ==/UserScript==

// The rename engine is pulled in via @require from this repo's main branch
// (no duplicated tokenizer, no build step — see docs/dev-notes.md). With
// @grant none the script runs in the page context, so the engine's UMD
// wrapper attaches window.DesmosVarTools and window.Calc is reachable.

(function () {
  'use strict';

  // === PANEL-SYNC:BEGIN ===
  // This block must stay behaviorally identical to the tagged block in
  // extension/panel.js. Any commit touching one block must touch both in
  // the same commit; extension/build.js refuses to package on mismatch.
  // See docs/dev-notes.md.
  var PANEL_ID = 'dvt-panel';

  function ready() {
    return typeof window.Calc === 'object' && window.Calc !== null &&
      typeof window.Calc.getState === 'function' &&
      typeof window.Calc.setState === 'function' &&
      typeof window.DesmosVarTools === 'object';
  }

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (text !== undefined) node.textContent = text; // textContent only — no innerHTML
    return node;
  }

  function buildPanel() {
    if (document.getElementById(PANEL_ID)) return;
    var T = window.DesmosVarTools;

    var style = el('style');
    style.textContent = [
      '#' + PANEL_ID + '{position:fixed;right:16px;bottom:90px;z-index:2147483000;',
      'font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#333;}',
      '#dvt-open{background:#fff;border:1px solid #ccc;border-radius:16px;padding:5px 12px;',
      'cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.25);font-size:12px;}',
      '#dvt-body{background:#fff;border:1px solid #ccc;border-radius:8px;padding:10px;',
      'width:250px;box-shadow:0 2px 10px rgba(0,0,0,.25);}',
      '#dvt-body h3{margin:0 0 8px;font-size:12px;font-weight:600;display:flex;justify-content:space-between;}',
      '#dvt-body input{width:100%;box-sizing:border-box;margin-bottom:6px;padding:4px 6px;',
      'border:1px solid #ccc;border-radius:4px;font-size:12px;}',
      '#dvt-body button{margin-right:6px;padding:4px 10px;border:1px solid #bbb;border-radius:4px;',
      'background:#f5f5f5;cursor:pointer;font-size:12px;}',
      '#dvt-body button:disabled{opacity:.45;cursor:default;}',
      '#dvt-close{border:none;background:none;cursor:pointer;font-size:14px;line-height:1;padding:0;}',
      '#dvt-out{margin-top:8px;max-height:180px;overflow:auto;}',
      '#dvt-out .dvt-warn{color:#b45309;margin-bottom:4px;}',
      '#dvt-out .dvt-diff{border-top:1px solid #eee;padding:4px 0;font-family:monospace;',
      'font-size:11px;word-break:break-all;}',
      '#dvt-out .dvt-after{color:#15803d;}',
      '#dvt-out .dvt-ok{color:#15803d;margin-top:4px;}',
      '#dvt-out .dvt-err{color:#b91c1c;margin-top:4px;}'
    ].join('');
    document.head.appendChild(style);

    var root = el('div', { id: PANEL_ID });
    var openBtn = el('button', { id: 'dvt-open', title: 'desmos-var-tools: rename a variable' }, 'a→b rename');
    var body = el('div', { id: 'dvt-body', hidden: '' });

    var title = el('h3');
    title.appendChild(el('span', null, 'desmos-var-tools'));
    var closeBtn = el('button', { id: 'dvt-close', title: 'Collapse' }, '×');
    title.appendChild(closeBtn);

    var oldIn = el('input', { id: 'dvt-old', placeholder: 'old name (l, l_h, \\theta)' });
    var newIn = el('input', { id: 'dvt-new', placeholder: 'new name' });
    var previewBtn = el('button', { id: 'dvt-preview' }, 'Preview');
    var applyBtn = el('button', { id: 'dvt-apply', disabled: '' }, 'Apply');
    var undoBtn = el('button', { id: 'dvt-undo', disabled: '', title: 'Revert the last rename' }, 'Undo');
    var out = el('div', { id: 'dvt-out' });

    var row = el('div');
    row.appendChild(previewBtn); row.appendChild(applyBtn); row.appendChild(undoBtn);
    body.appendChild(title); body.appendChild(oldIn); body.appendChild(newIn);
    body.appendChild(row); body.appendChild(out);
    root.appendChild(openBtn); root.appendChild(body);
    document.body.appendChild(root);

    openBtn.addEventListener('click', function () { openBtn.hidden = true; body.hidden = false; oldIn.focus(); });
    closeBtn.addEventListener('click', function () { body.hidden = true; openBtn.hidden = false; });

    // pending: { state, changes, warnings } from the last Preview.
    // Apply is only ever enabled while `pending` is fresh — editing either
    // input clears it, so there is no path to Apply without a Preview.
    var pending = null;
    var undoSlot = null; // { previousState, label } — one level, per spec

    function invalidatePending() {
      pending = null;
      applyBtn.disabled = true;
    }
    oldIn.addEventListener('input', invalidatePending);
    newIn.addEventListener('input', invalidatePending);

    function clearOut() { while (out.firstChild) out.removeChild(out.firstChild); }

    function renderPreview(res) {
      clearOut();
      res.warnings.forEach(function (w) {
        out.appendChild(el('div', { 'class': 'dvt-warn' }, '⚠ ' + w));
      });
      if (res.changes.length === 0) {
        out.appendChild(el('div', null, 'No changes.'));
        return;
      }
      out.appendChild(el('div', null, res.changes.length + ' change(s):'));
      res.changes.forEach(function (c) {
        var d = el('div', { 'class': 'dvt-diff' });
        d.appendChild(el('div', null, c.before));
        d.appendChild(el('div', { 'class': 'dvt-after' }, '→ ' + c.after));
        out.appendChild(d);
      });
    }

    previewBtn.addEventListener('click', function () {
      invalidatePending();
      // Snapshot the state at preview time and keep exactly that snapshot
      // for Apply, so applyRename can detect drift in between.
      var state = window.Calc.getState();
      var res = window.DesmosVarTools.renamePreview(state, oldIn.value, newIn.value);
      renderPreview(res);
      if (res.changes.length > 0) {
        pending = { state: state, changes: res.changes, warnings: res.warnings };
        applyBtn.disabled = false;
      }
    });

    applyBtn.addEventListener('click', function () {
      if (!pending) return;
      if (pending.warnings.length > 0) {
        // Warn-but-allow: the confirm step repeats every warning.
        var ok = window.confirm('WARNINGS:\n- ' + pending.warnings.join('\n- ') +
          '\n\nApply ' + pending.changes.length + ' change(s) anyway?');
        if (!ok) return;
      }
      var applied;
      try {
        applied = window.DesmosVarTools.applyRename(pending.state, pending.changes);
      } catch (e) {
        clearOut();
        out.appendChild(el('div', { 'class': 'dvt-err' },
          'Graph changed since preview — run Preview again. (' + e.message + ')'));
        invalidatePending();
        return;
      }
      window.Calc.setState(applied.newState, { allowUndo: true });
      undoSlot = {
        previousState: applied.previousState,
        label: oldIn.value.trim() + ' → ' + newIn.value.trim()
      };
      undoBtn.disabled = false;
      var n = pending.changes.length;
      invalidatePending();
      clearOut();
      out.appendChild(el('div', { 'class': 'dvt-ok' },
        'Applied ' + n + ' change(s). Undo reverts this rename.'));
    });

    undoBtn.addEventListener('click', function () {
      if (!undoSlot) return;
      if (!window.confirm('Revert the last rename (' + undoSlot.label + ')?')) return;
      window.Calc.setState(
        window.DesmosVarTools.undoRename(undoSlot.previousState),
        { allowUndo: true });
      undoSlot = null;
      undoBtn.disabled = true;
      invalidatePending();
      clearOut();
      out.appendChild(el('div', { 'class': 'dvt-ok' }, 'Reverted.'));
    });
  }

  // Calc is created by Desmos after page load; poll briefly for it.
  var tries = 0;
  var timer = setInterval(function () {
    if (ready()) {
      clearInterval(timer);
      buildPanel();
    } else if (++tries > 150) { // give up after ~45s
      clearInterval(timer);
    }
  }, 300);
  // === PANEL-SYNC:END ===
})();
