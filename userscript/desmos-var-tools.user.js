// ==UserScript==
// @name         desmos-var-tools
// @namespace    https://github.com/ICXC-NIKA-DNR/desmos-var-tools
// @version      0.3.1
// @description  Rename variables in the Desmos graphing calculator, with dry-run preview and one-level undo.
// @author       James Hernandez
// @match        https://www.desmos.com/calculator*
// @match        https://www.desmos.com/3d*
// @require      https://raw.githubusercontent.com/ICXC-NIKA-DNR/desmos-var-tools/main/core/rename-engine.js
// @require      https://raw.githubusercontent.com/ICXC-NIKA-DNR/desmos-var-tools/main/core/analyze.js
// @require      https://raw.githubusercontent.com/ICXC-NIKA-DNR/desmos-var-tools/main/core/macros.js
// @grant        none
// @license      MIT
// ==/UserScript==

// The engine, analysis, and macros modules are pulled in via @require from
// this repo's main branch (no duplicated logic, no build step — see
// docs/dev-notes.md). With @grant none the script runs in the page
// context, so the modules' UMD wrappers attach window.DesmosVarTools,
// window.DesmosVarToolsAnalyze, window.DesmosVarToolsMacros, and
// window.Calc is reachable.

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
      typeof window.DesmosVarTools === 'object' &&
      typeof window.DesmosVarToolsAnalyze === 'object' &&
      typeof window.DesmosVarToolsMacros === 'object';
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
    var A = window.DesmosVarToolsAnalyze;
    var M = window.DesmosVarToolsMacros;

    var style = el('style');
    style.textContent = [
      '#' + PANEL_ID + '{position:fixed;right:16px;bottom:90px;z-index:2147483000;',
      'font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#333;}',
      '#dvt-open{background:#fff;border:1px solid #ccc;border-radius:16px;padding:5px 12px;',
      'cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.25);font-size:12px;}',
      '#dvt-body{background:#fff;border:1px solid #ccc;border-radius:8px;padding:10px;',
      'width:270px;box-shadow:0 2px 10px rgba(0,0,0,.25);}',
      '#dvt-body h3{margin:0 0 8px;font-size:12px;font-weight:600;display:flex;justify-content:space-between;}',
      '#dvt-body input{width:100%;box-sizing:border-box;margin-bottom:6px;padding:4px 6px;',
      'border:1px solid #ccc;border-radius:4px;font-size:12px;}',
      '#dvt-body input[type=checkbox]{width:auto;margin:0 4px 0 0;}',
      '#dvt-body select{width:100%;box-sizing:border-box;margin-bottom:6px;padding:4px;',
      'border:1px solid #ccc;border-radius:4px;font-size:12px;background:#fff;}',
      '#dvt-body button{margin-right:6px;padding:4px 10px;border:1px solid #bbb;border-radius:4px;',
      'background:#f5f5f5;cursor:pointer;font-size:12px;}',
      '#dvt-body button:disabled{opacity:.45;cursor:default;}',
      '#dvt-close{border:none;background:none;cursor:pointer;font-size:14px;line-height:1;padding:0;}',
      '.dvt-tabs{display:flex;gap:2px;flex-wrap:wrap;margin-bottom:8px;}',
      '.dvt-tabs button{padding:3px 7px;margin-right:0;}',
      // ID-prefixed to outrank the base '#dvt-body button' rule; without
      // it the base background wins and the white text lands on light
      // grey (the invisible-active-tab bug). Distinct from the disabled
      // treatment (opacity .45 on the idle grey), which stays as-is.
      '#dvt-body .dvt-tabs button.dvt-active{background:#2f72dc;color:#fff;',
      'border-color:#2f72dc;font-weight:600;}',
      '.dvt-chk{display:block;margin:0 0 6px;font-size:11px;}',
      '.dvt-out{margin-top:8px;max-height:180px;overflow:auto;}',
      '.dvt-out .dvt-warn{color:#b45309;margin-bottom:4px;}',
      '.dvt-out .dvt-diff{border-top:1px solid #eee;padding:4px 0;font-family:monospace;',
      'font-size:11px;word-break:break-all;}',
      '.dvt-out .dvt-after{color:#15803d;}',
      '.dvt-out .dvt-ok{color:#15803d;margin-top:4px;}',
      '.dvt-out .dvt-err{color:#b91c1c;margin-top:4px;}',
      '.dvt-row{cursor:pointer;}',
      '.dvt-row:hover{background:#f0f6ff;}'
    ].join('');
    document.head.appendChild(style);

    var root = el('div', { id: PANEL_ID });
    var openBtn = el('button', { id: 'dvt-open', title: 'desmos-var-tools: variable tools' }, 'a→b rename');
    var body = el('div', { id: 'dvt-body', hidden: '' });

    var title = el('h3');
    title.appendChild(el('span', null, 'desmos-var-tools'));
    var closeBtn = el('button', { id: 'dvt-close', title: 'Collapse' }, '×');
    title.appendChild(closeBtn);
    body.appendChild(title);

    root.appendChild(openBtn); root.appendChild(body);
    document.body.appendChild(root);
    openBtn.addEventListener('click', function () { openBtn.hidden = true; body.hidden = false; });
    closeBtn.addEventListener('click', function () { body.hidden = true; openBtn.hidden = false; });

    // ---- shared helpers ----
    function clearNode(n) { while (n.firstChild) n.removeChild(n.firstChild); }
    function freshState() { return window.Calc.getState(); }

    // Best-effort jump: relies on Desmos's (undocumented) expression list
    // DOM; silently no-ops if the selector finds nothing.
    function jumpTo(exprId) {
      var node = document.querySelector('.dcg-expressionitem[expr-id="' + exprId + '"]');
      if (!node) return false;
      node.scrollIntoView({ block: 'center' });
      node.style.outline = '2px solid #fa7e19';
      setTimeout(function () { node.style.outline = ''; }, 1200);
      return true;
    }

    function renderWarnings(out, warnings) {
      warnings.forEach(function (w) {
        out.appendChild(el('div', { 'class': 'dvt-warn' }, '⚠ ' + w));
      });
    }

    function renderDiffs(out, changes) {
      out.appendChild(el('div', null, changes.length + ' change(s):'));
      changes.forEach(function (c) {
        var d = el('div', { 'class': 'dvt-diff dvt-row', title: 'Jump to expression' });
        d.appendChild(el('div', null, c.before));
        d.appendChild(el('div', { 'class': 'dvt-after' }, '→ ' + c.after));
        d.addEventListener('click', function () { jumpTo(c.expressionId); });
        out.appendChild(d);
      });
    }

    // Warn-but-allow policy: an Apply with warnings repeats them in a
    // confirm() first.
    function confirmWarnings(warnings, n) {
      if (warnings.length === 0) return true;
      return window.confirm('WARNINGS:\n- ' + warnings.join('\n- ') +
        '\n\nApply ' + n + ' change(s) anyway?');
    }

    // ---- global one-level undo (rename / folder / extract share it) ----
    var undoSlot = null;
    var undoButtons = [];
    function makeUndoButton(id) {
      var b = el('button', { id: id, disabled: '', title: 'Revert the last applied operation' }, 'Undo');
      undoButtons.push(b);
      b.addEventListener('click', doUndo);
      return b;
    }
    function setUndo(previousState, label) {
      undoSlot = { previousState: previousState, label: label };
      undoButtons.forEach(function (b) { b.disabled = false; });
    }
    function doUndo() {
      if (!undoSlot) return;
      if (!window.confirm('Revert the last operation (' + undoSlot.label + ')?')) return;
      window.Calc.setState(T.undoRename(undoSlot.previousState), { allowUndo: true });
      undoSlot = null;
      undoButtons.forEach(function (b) { b.disabled = true; });
    }

    // ---- tabs/views ----
    var MODES = [['rename', 'Rename'], ['find', 'Find'], ['analyze', 'Analyze'],
      ['folder', 'Folder'], ['extract', 'Extract']];
    var tabsRow = el('div', { 'class': 'dvt-tabs' });
    var views = {};
    var tabBtns = {};
    var onShow = {};
    MODES.forEach(function (m) {
      var btn = el('button', { id: 'dvt-tab-' + m[0] }, m[1]);
      btn.addEventListener('click', function () { showView(m[0]); });
      tabBtns[m[0]] = btn;
      tabsRow.appendChild(btn);
      views[m[0]] = el('div', { id: 'dvt-view-' + m[0], hidden: '' });
    });
    body.appendChild(tabsRow);
    MODES.forEach(function (m) { body.appendChild(views[m[0]]); });
    function showView(mode) {
      MODES.forEach(function (m) {
        views[m[0]].hidden = m[0] !== mode;
        tabBtns[m[0]].classList.toggle('dvt-active', m[0] === mode);
      });
      if (onShow[mode]) onShow[mode]();
    }

    // ---- Rename view (ids kept stable since Phase 2) ----
    (function () {
      var v = views.rename;
      var oldIn = el('input', { id: 'dvt-old', placeholder: 'old name (l, l_h, \\theta)' });
      var newIn = el('input', { id: 'dvt-new', placeholder: 'new name' });
      var previewBtn = el('button', { id: 'dvt-preview' }, 'Preview');
      var applyBtn = el('button', { id: 'dvt-apply', disabled: '' }, 'Apply');
      var undoBtn = makeUndoButton('dvt-undo');
      var out = el('div', { id: 'dvt-out', 'class': 'dvt-out' });
      var row = el('div');
      row.appendChild(previewBtn); row.appendChild(applyBtn); row.appendChild(undoBtn);
      v.appendChild(oldIn); v.appendChild(newIn); v.appendChild(row); v.appendChild(out);

      // Apply is enabled only while a fresh preview exists; editing either
      // input invalidates it. Apply re-reads the live state, so the
      // engine's drift check genuinely protects concurrent edits.
      var pending = null;
      function invalidate() { pending = null; applyBtn.disabled = true; }
      oldIn.addEventListener('input', invalidate);
      newIn.addEventListener('input', invalidate);

      previewBtn.addEventListener('click', function () {
        invalidate();
        clearNode(out);
        var res = T.renamePreview(freshState(), oldIn.value, newIn.value);
        renderWarnings(out, res.warnings);
        if (res.changes.length === 0) {
          out.appendChild(el('div', null, 'No changes.'));
          return;
        }
        renderDiffs(out, res.changes);
        pending = { changes: res.changes, warnings: res.warnings,
          label: oldIn.value.trim() + ' → ' + newIn.value.trim() };
        applyBtn.disabled = false;
      });

      applyBtn.addEventListener('click', function () {
        if (!pending) return;
        if (!confirmWarnings(pending.warnings, pending.changes.length)) return;
        var applied;
        try {
          applied = T.applyRename(freshState(), pending.changes);
        } catch (e) {
          clearNode(out);
          out.appendChild(el('div', { 'class': 'dvt-err' },
            'Graph changed since preview — run Preview again. (' + e.message + ')'));
          invalidate();
          return;
        }
        window.Calc.setState(applied.newState, { allowUndo: true });
        setUndo(applied.previousState, pending.label);
        var n = pending.changes.length;
        invalidate();
        clearNode(out);
        out.appendChild(el('div', { 'class': 'dvt-ok' },
          'Applied ' + n + ' change(s). Undo reverts this rename.'));
      });
    })();

    // ---- Find view ----
    (function () {
      var v = views.find;
      var nameIn = el('input', { id: 'dvt-find-name', placeholder: 'variable name' });
      var findBtn = el('button', { id: 'dvt-find-btn' }, 'Find usages');
      var out = el('div', { id: 'dvt-find-out', 'class': 'dvt-out' });
      var row = el('div'); row.appendChild(findBtn);
      v.appendChild(nameIn); v.appendChild(row); v.appendChild(out);
      findBtn.addEventListener('click', function () {
        clearNode(out);
        var occ = A.findOccurrences(freshState(), nameIn.value);
        if (occ.length === 0) {
          out.appendChild(el('div', null, 'No usages found.'));
          return;
        }
        out.appendChild(el('div', null, occ.length + ' expression(s):'));
        occ.forEach(function (o) {
          var d = el('div', { 'class': 'dvt-diff dvt-row', title: 'Jump to expression' },
            o.expressionId + ' — ' + o.count + ' occurrence(s)');
          d.addEventListener('click', function () { jumpTo(o.expressionId); });
          out.appendChild(d);
        });
      });
    })();

    // ---- Analyze view ----
    (function () {
      var v = views.analyze;
      var scanBtn = el('button', { id: 'dvt-an-btn' }, 'Scan graph');
      var out = el('div', { id: 'dvt-an-out', 'class': 'dvt-out' });
      var row = el('div'); row.appendChild(scanBtn);
      v.appendChild(row); v.appendChild(out);
      scanBtn.addEventListener('click', function () {
        clearNode(out);
        var state = freshState();
        var unused = A.findUnusedVariables(state);
        var conflicts = A.findConflicts(state);
        out.appendChild(el('div', null, 'Unused (advisory — labels/actions are not scanned):'));
        if (unused.length === 0) out.appendChild(el('div', null, 'none'));
        unused.forEach(function (u) {
          var d = el('div', { 'class': 'dvt-warn dvt-row', title: 'Jump to definition' },
            '⚠ ' + u.name + ' — defined in ' + u.definedIn.join(', ') + ', never referenced');
          d.addEventListener('click', function () { jumpTo(u.definedIn[0]); });
          out.appendChild(d);
        });
        out.appendChild(el('div', null, 'Conflicts (multiple definitions):'));
        if (conflicts.length === 0) out.appendChild(el('div', null, 'none'));
        conflicts.forEach(function (c) {
          var d = el('div', { 'class': 'dvt-warn dvt-row', title: 'Jump to first definition' },
            '⚠ ' + c.name + ' — defined in ' + c.expressionIds.join(', '));
          d.addEventListener('click', function () { jumpTo(c.expressionIds[0]); });
          out.appendChild(d);
        });
      });
    })();

    // ---- Folder view ----
    (function () {
      var v = views.folder;
      var sel = el('select', { id: 'dvt-fo-select' });
      var sufIn = el('input', { id: 'dvt-fo-suffix', placeholder: 'suffix (letters/digits)' });
      var previewBtn = el('button', { id: 'dvt-fo-preview' }, 'Preview');
      var applyBtn = el('button', { id: 'dvt-fo-apply', disabled: '' }, 'Apply');
      var undoBtn = makeUndoButton('dvt-fo-undo');
      var out = el('div', { id: 'dvt-fo-out', 'class': 'dvt-out' });
      var row = el('div');
      row.appendChild(previewBtn); row.appendChild(applyBtn); row.appendChild(undoBtn);
      v.appendChild(sel); v.appendChild(sufIn); v.appendChild(row); v.appendChild(out);

      onShow.folder = function () {
        var cur = sel.value;
        clearNode(sel);
        var folders = freshState().expressions.list.filter(function (it) {
          return it && it.type === 'folder';
        });
        if (folders.length === 0) {
          sel.appendChild(el('option', { value: '' }, '(no folders in graph)'));
          return;
        }
        folders.forEach(function (f) {
          sel.appendChild(el('option', { value: f.id }, f.title || '(untitled folder)'));
        });
        if (cur) sel.value = cur;
      };

      var pending = null;
      function invalidate() { pending = null; applyBtn.disabled = true; }
      sel.addEventListener('change', invalidate);
      sufIn.addEventListener('input', invalidate);

      previewBtn.addEventListener('click', function () {
        invalidate();
        clearNode(out);
        var plan = M.planFolderNamespace(freshState(), sel.value, sufIn.value.trim());
        renderWarnings(out, plan.warnings);
        if (plan.renames.length === 0) {
          out.appendChild(el('div', null, 'No renames.'));
          return;
        }
        out.appendChild(el('div', null, plan.renames.length +
          ' variable(s) — references outside the folder are renamed too:'));
        plan.renames.forEach(function (r) {
          out.appendChild(el('div', { 'class': 'dvt-diff' },
            r.oldName + ' → ' + r.newName));
        });
        pending = { renames: plan.renames, warnings: plan.warnings,
          label: 'namespace ×' + plan.renames.length + ' (+' + sufIn.value.trim() + ')' };
        applyBtn.disabled = false;
      });

      applyBtn.addEventListener('click', function () {
        if (!pending) return;
        if (!confirmWarnings(pending.warnings, pending.renames.length)) return;
        var res = M.applyFolderNamespace(freshState(), pending.renames);
        clearNode(out);
        if (res.applied.length === 0) {
          out.appendChild(el('div', { 'class': 'dvt-err' },
            'Nothing applied — graph may have changed. Run Preview again.'));
          renderWarnings(out, res.warnings);
          invalidate();
          return;
        }
        window.Calc.setState(res.newState, { allowUndo: true });
        setUndo(res.previousState, pending.label);
        out.appendChild(el('div', { 'class': 'dvt-ok' }, 'Renamed ' +
          res.applied.length + ' variable(s). Undo reverts the whole operation.'));
        renderWarnings(out, res.warnings);
        invalidate();
      });
    })();

    // ---- Extract view ----
    (function () {
      var v = views.extract;
      var litIn = el('input', { id: 'dvt-x-lit', placeholder: 'numeric literal (e.g. 9.81)' });
      var nameIn = el('input', { id: 'dvt-x-name', placeholder: 'new variable name' });
      var expChk = el('input', { type: 'checkbox', id: 'dvt-x-exp' });
      var chkLabel = el('label', { 'class': 'dvt-chk', 'for': 'dvt-x-exp' });
      chkLabel.appendChild(expChk);
      chkLabel.appendChild(document.createTextNode('include exponents (x^2)'));
      var previewBtn = el('button', { id: 'dvt-x-preview' }, 'Preview');
      var applyBtn = el('button', { id: 'dvt-x-apply', disabled: '' }, 'Apply');
      var undoBtn = makeUndoButton('dvt-x-undo');
      var out = el('div', { id: 'dvt-x-out', 'class': 'dvt-out' });
      var row = el('div');
      row.appendChild(previewBtn); row.appendChild(applyBtn); row.appendChild(undoBtn);
      v.appendChild(litIn); v.appendChild(nameIn); v.appendChild(chkLabel);
      v.appendChild(row); v.appendChild(out);

      var pending = null;
      function invalidate() { pending = null; applyBtn.disabled = true; }
      litIn.addEventListener('input', invalidate);
      nameIn.addEventListener('input', invalidate);
      expChk.addEventListener('change', invalidate);

      previewBtn.addEventListener('click', function () {
        invalidate();
        clearNode(out);
        var plan = M.planExtract(freshState(), litIn.value, nameIn.value,
          { includeExponents: expChk.checked });
        renderWarnings(out, plan.warnings);
        if (plan.changes.length === 0) {
          out.appendChild(el('div', null, 'No changes.'));
          return;
        }
        out.appendChild(el('div', { 'class': 'dvt-diff' },
          'new: ' + plan.definition.latex));
        renderDiffs(out, plan.changes);
        pending = { plan: plan,
          label: 'extract ' + litIn.value.trim() + ' → ' + nameIn.value.trim() };
        applyBtn.disabled = false;
      });

      applyBtn.addEventListener('click', function () {
        if (!pending) return;
        if (!confirmWarnings(pending.plan.warnings, pending.plan.changes.length)) return;
        var applied;
        try {
          applied = M.applyExtract(freshState(), pending.plan);
        } catch (e) {
          clearNode(out);
          out.appendChild(el('div', { 'class': 'dvt-err' },
            'Graph changed since preview — run Preview again. (' + e.message + ')'));
          invalidate();
          return;
        }
        window.Calc.setState(applied.newState, { allowUndo: true });
        setUndo(applied.previousState, pending.label);
        var n = pending.plan.changes.length;
        invalidate();
        clearNode(out);
        out.appendChild(el('div', { 'class': 'dvt-ok' },
          'Extracted into ' + pending.plan.definition.latex + ' across ' + n +
          ' expression(s). Undo reverts everything.'));
      });
    })();

    showView('rename');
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
