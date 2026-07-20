// ==UserScript==
// @name         desmos-var-tools
// @namespace    https://github.com/ICXC-NIKA-DNR/desmos-var-tools
// @version      0.4.2
// @description  Rename variables in the Desmos graphing calculator, with dry-run preview and one-level undo.
// @author       James Hernandez
// @match        https://www.desmos.com/calculator*
// @match        https://www.desmos.com/3d*
// @require      https://raw.githubusercontent.com/ICXC-NIKA-DNR/desmos-var-tools/v0.4.2/core/rename-engine.js
// @require      https://raw.githubusercontent.com/ICXC-NIKA-DNR/desmos-var-tools/v0.4.2/core/analyze.js
// @require      https://raw.githubusercontent.com/ICXC-NIKA-DNR/desmos-var-tools/v0.4.2/core/macros.js
// @grant        none
// @license      MIT
// ==/UserScript==

// The engine, analysis, and macros modules are pulled in via @require,
// PINNED to this release's tag (no duplicated logic, no build step — see
// docs/dev-notes.md). Releasing a new version means bumping the @require
// tag alongside @version. With @grant none the script runs in the page
// context, so the modules' UMD wrappers attach window.DesmosVarTools,
// window.DesmosVarToolsAnalyze, window.DesmosVarToolsMacros, and
// window.Calc is reachable.

(function () {
  'use strict';

  // === PANEL-SYNC:BEGIN ===
  // This block must stay behaviorally identical to the matching tagged
  // block in the other consumer (userscript panel <-> extension panel).
  // Any commit touching one block must touch both in the same commit;
  // extension/build.js refuses to package on mismatch. See docs/dev-notes.md.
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
      '.dvt-row:hover{background:#f0f6ff;}',
      '.dvt-copy{margin-left:4px;cursor:pointer;color:#2f72dc;}',
      '.dvt-export-ta{width:100%;height:110px;font-family:monospace;font-size:10px;',
      'margin-top:6px;box-sizing:border-box;}',
      '#dvt-graph-svg{border:1px solid #eee;border-radius:4px;background:#fafafa;',
      'cursor:grab;display:block;margin-top:6px;width:100%;height:210px;}',
      '#dvt-graph-svg text{font-size:9px;cursor:pointer;}',
      '#dvt-g-info{margin-top:4px;color:#666;font-size:11px;}'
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

    function canonicalOf(name) {
      var id = T.parseIdentifier(name);
      if (id.ok) return id.canonical;
      // Analysis results carry NORMALIZED names (l_max), which are not
      // parseable input for multi-char subscripts — rebuild the braced
      // canonical form so the copied text pastes back into Rename/Find.
      var us = name.indexOf('_');
      if (us > 0 && name[us + 1] !== '{') {
        var rebuilt = T.parseIdentifier(
          name.slice(0, us) + '_{' + name.slice(us + 1) + '}');
        if (rebuilt.ok) return rebuilt.canonical;
      }
      return name;
    }

    // Clipboard with legacy fallback; transient feedback in feedbackNode.
    function copyText(text, feedbackNode) {
      function done() {
        if (!feedbackNode) return;
        var prev = feedbackNode.textContent;
        feedbackNode.textContent = 'Copied: ' + text;
        setTimeout(function () { feedbackNode.textContent = prev; }, 1200);
      }
      function legacy() {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (e) { /* best effort */ }
        document.body.removeChild(ta);
        done();
      }
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, legacy);
        } else { legacy(); }
      } catch (e) { legacy(); }
    }

    // Small copy affordance appended to a row; copies canonical name.
    function addCopyGlyph(row, name) {
      var cp = el('span', { 'class': 'dvt-copy', title: 'Copy name' }, '⧉');
      cp.addEventListener('click', function (ev) {
        ev.stopPropagation();
        copyText(canonicalOf(name), row);
      });
      row.appendChild(cp);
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
      ['folder', 'Folder'], ['extract', 'Extract'], ['graph', 'Graph']];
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
      // Cascade controls: only revealed when a preview hits a collision.
      var cascRow = el('div', { id: 'dvt-casc-row', hidden: '' });
      var cascSuffix = el('input', { id: 'dvt-casc-suffix',
        placeholder: 'cascade suffix', value: 'old' });
      var cascBtn = el('button', { id: 'dvt-casc-preview',
        title: 'Rename the existing variable out of the way first' }, 'Cascade…');
      var cascApply = el('button', { id: 'dvt-casc-apply', disabled: '' }, 'Apply cascade');
      var cascBtnRow = el('div');
      cascBtnRow.appendChild(cascBtn); cascBtnRow.appendChild(cascApply);
      cascRow.appendChild(cascSuffix); cascRow.appendChild(cascBtnRow);
      v.appendChild(oldIn); v.appendChild(newIn); v.appendChild(row);
      v.appendChild(cascRow); v.appendChild(out);

      // Apply is enabled only while a fresh preview exists; editing either
      // input invalidates it. Apply re-reads the live state, so the
      // engine's drift check genuinely protects concurrent edits.
      var pending = null;
      var cascPending = null;
      function invalidate() {
        pending = null; applyBtn.disabled = true;
        cascPending = null; cascApply.disabled = true; cascRow.hidden = true;
      }
      oldIn.addEventListener('input', invalidate);
      newIn.addEventListener('input', invalidate);
      cascSuffix.addEventListener('input', function () {
        cascPending = null; cascApply.disabled = true;
      });

      previewBtn.addEventListener('click', function () {
        invalidate();
        clearNode(out);
        var res = T.renamePreview(freshState(), oldIn.value, newIn.value);
        renderWarnings(out, res.warnings);
        var collided = res.warnings.some(function (w) {
          return w.indexOf('already in use') !== -1;
        });
        if (collided) cascRow.hidden = false;
        if (res.changes.length === 0) {
          out.appendChild(el('div', null, 'No changes.'));
          return;
        }
        renderDiffs(out, res.changes);
        pending = { changes: res.changes, warnings: res.warnings,
          label: oldIn.value.trim() + ' → ' + newIn.value.trim() };
        applyBtn.disabled = false;
      });

      cascBtn.addEventListener('click', function () {
        cascPending = null;
        cascApply.disabled = true;
        clearNode(out);
        var plan = M.planCascade(freshState(), oldIn.value, newIn.value,
          { suffix: cascSuffix.value.trim() });
        renderWarnings(out, plan.warnings);
        if (!plan.ok) return;
        out.appendChild(el('div', null, 'Step 1 — vacate: ' +
          plan.steps[0].oldName + ' → ' + plan.cascadeTarget));
        renderDiffs(out, plan.previews[0].changes);
        out.appendChild(el('div', null, 'Step 2 — primary: ' +
          plan.steps[1].oldName + ' → ' + plan.steps[1].newName));
        renderDiffs(out, plan.previews[1].changes);
        out.appendChild(el('div', { 'class': 'dvt-warn' },
          'Note: after applying, Undo reverts only step 2 (the primary ' +
          'rename); ' + plan.cascadeTarget + ' stays.'));
        cascPending = plan;
        cascApply.disabled = false;
      });

      cascApply.addEventListener('click', function () {
        if (!cascPending) return;
        if (!confirmWarnings(cascPending.warnings,
          cascPending.previews[0].changes.length +
          cascPending.previews[1].changes.length)) return;
        var applied;
        try {
          applied = M.applyCascade(freshState(), cascPending);
        } catch (e) {
          clearNode(out);
          out.appendChild(el('div', { 'class': 'dvt-err' },
            'Graph changed since preview — run Cascade again. (' + e.message + ')'));
          invalidate();
          return;
        }
        window.Calc.setState(applied.newState, { allowUndo: true });
        setUndo(applied.previousState,
          cascPending.steps[1].oldName + ' → ' + cascPending.steps[1].newName +
          ' (cascade primary)');
        var target = cascPending.cascadeTarget;
        invalidate();
        clearNode(out);
        out.appendChild(el('div', { 'class': 'dvt-ok' },
          'Cascaded: existing variable moved to ' + target + ', then primary ' +
          'rename applied. Undo reverts only the primary rename.'));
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
        // findOccurrences returns [] for unparseable names — surface the
        // parse error instead of a misleading "No usages found".
        var pid = T.parseIdentifier(nameIn.value);
        if (!pid.ok) {
          out.appendChild(el('div', { 'class': 'dvt-warn' }, '⚠ ' + pid.error));
          return;
        }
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
      var exportBtn = el('button', { id: 'dvt-an-export' }, 'Export map');
      var out = el('div', { id: 'dvt-an-out', 'class': 'dvt-out' });
      var ta = el('textarea', { id: 'dvt-an-ta', 'class': 'dvt-export-ta',
        readonly: '', hidden: '' });
      var copyMapBtn = el('button', { id: 'dvt-an-copy', hidden: '' }, 'Copy map');
      var undoBtn = makeUndoButton('dvt-an-undo');
      var row = el('div'); row.appendChild(scanBtn); row.appendChild(exportBtn);
      row.appendChild(undoBtn);
      v.appendChild(row); v.appendChild(ta); v.appendChild(copyMapBtn); v.appendChild(out);
      scanBtn.addEventListener('click', function () {
        clearNode(out);
        var state = freshState();
        var dvars = A.analyzeDependencies(state).variables;
        var unused = A.findUnusedVariables(state);
        var conflicts = A.findConflicts(state);
        var cycles = A.findCycles(state);
        out.appendChild(el('div', null, 'Unused (advisory — labels/actions are not scanned):'));
        if (unused.length === 0) out.appendChild(el('div', null, 'none'));
        unused.forEach(function (u) {
          var d = el('div', { 'class': 'dvt-warn dvt-row', title: 'Jump to definition' },
            '⚠ ' + u.name + ' — defined in ' + u.definedIn.join(', ') + ', never referenced');
          d.addEventListener('click', function () { jumpTo(u.definedIn[0]); });
          addCopyGlyph(d, u.name);
          out.appendChild(d);
        });
        out.appendChild(el('div', null, 'Conflicts (multiple definitions):'));
        if (conflicts.length === 0) out.appendChild(el('div', null, 'none'));
        conflicts.forEach(function (c) {
          var d = el('div', { 'class': 'dvt-warn dvt-row', title: 'Jump to first definition' },
            '⚠ ' + c.name + ' — defined in ' + c.expressionIds.join(', '));
          d.addEventListener('click', function () { jumpTo(c.expressionIds[0]); });
          addCopyGlyph(d, c.name);
          out.appendChild(d);
        });
        out.appendChild(el('div', null, 'Cycles (circular definitions):'));
        if (cycles.length === 0) out.appendChild(el('div', null, 'none'));
        cycles.forEach(function (cy) {
          var d = el('div', { 'class': 'dvt-warn dvt-row',
            title: 'Jump to first definition in the cycle' },
            '⚠ ' + cy.chain.join(' → '));
          d.addEventListener('click', function () {
            var first = dvars[cy.chain[0]];
            if (first && first.definedIn.length) jumpTo(first.definedIn[0]);
          });
          addCopyGlyph(d, cy.chain[0]);
          out.appendChild(d);
        });

        // Regressions: decouple fitted parameters into plain assignments.
        var regs = state.expressions.list.filter(function (it) {
          return it && typeof it.latex === 'string' &&
            it.latex.indexOf('\\sim') !== -1;
        });
        out.appendChild(el('div', null, 'Regressions:'));
        if (regs.length === 0) out.appendChild(el('div', null, 'none'));
        regs.forEach(function (it) {
          var solved = it.regressionParameters &&
            Object.keys(it.regressionParameters).length > 0;
          var d = el('div', { 'class': 'dvt-diff' },
            it.id + ': ' + it.latex + (solved ? '' : ' (unsolved)'));
          if (solved) {
            var btn = el('button', { 'class': 'dvt-reg-btn',
              title: 'Turn fitted parameters into plain assignments and ' +
                'disable this regression' }, 'Decouple');
            btn.addEventListener('click', function () {
              var plan = M.planRegressionDecouple(freshState(), it.id);
              clearNode(out);
              renderWarnings(out, plan.warnings);
              if (!plan.ok) return;
              out.appendChild(el('div', null, 'Will create:'));
              plan.assignments.forEach(function (a) {
                out.appendChild(el('div', { 'class': 'dvt-diff' }, a.latex));
              });
              out.appendChild(el('div', { 'class': 'dvt-diff' },
                'Original becomes a note: ' + plan.disabledText));
              out.appendChild(el('div', { 'class': 'dvt-warn' },
                'Undo restores the regression exactly; recovering later by ' +
                'hand means copying the latex out of the note (styling lost).'));
              var applyBtn = el('button', { id: 'dvt-reg-apply' }, 'Apply decouple');
              applyBtn.addEventListener('click', function () {
                if (!confirmWarnings(plan.warnings, plan.assignments.length)) return;
                var applied;
                try {
                  applied = M.applyRegressionDecouple(freshState(), plan);
                } catch (e) {
                  clearNode(out);
                  out.appendChild(el('div', { 'class': 'dvt-err' },
                    'Graph changed since preview — rescan and retry. (' +
                    e.message + ')'));
                  return;
                }
                window.Calc.setState(applied.newState, { allowUndo: true });
                setUndo(applied.previousState, 'decouple ' + it.id);
                clearNode(out);
                out.appendChild(el('div', { 'class': 'dvt-ok' },
                  'Decoupled ' + plan.assignments.length + ' parameter(s); ' +
                  'regression disabled as a note. Undo restores it exactly.'));
              });
              out.appendChild(applyBtn);
            });
            d.appendChild(document.createTextNode(' '));
            d.appendChild(btn);
          }
          out.appendChild(d);
        });
      });
      exportBtn.addEventListener('click', function () {
        ta.value = A.exportVariableMap(freshState(), 'markdown');
        ta.hidden = false;
        copyMapBtn.hidden = false;
      });
      copyMapBtn.addEventListener('click', function () { copyText(ta.value, out); });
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

    // ---- Graph view: hand-rolled force-directed dependency graph ----
    (function () {
      var v = views.graph;
      var SVGNS = 'http://www.w3.org/2000/svg';
      var layoutBtn = el('button', { id: 'dvt-g-layout',
        title: 'Re-run the layout with a new seed' }, 'Re-layout');
      var row = el('div'); row.appendChild(layoutBtn);
      var svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('id', 'dvt-graph-svg');
      var info = el('div', { id: 'dvt-g-info' });
      v.appendChild(row); v.appendChild(svg); v.appendChild(info);

      var LW = 500, LH = 420; // layout space; svg viewBox pans/zooms over it
      var vb = { x: 0, y: 0, w: LW, h: LH };
      function applyVB() {
        svg.setAttribute('viewBox', vb.x + ' ' + vb.y + ' ' + vb.w + ' ' + vb.h);
      }
      function svgEl(tag, attrs) {
        var n = document.createElementNS(SVGNS, tag);
        Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
        return n;
      }

      var seed = 42;
      function render() {
        while (svg.firstChild) svg.removeChild(svg.firstChild);
        var g = A.buildDependencyGraph(freshState());
        if (g.nodes.length === 0) {
          info.textContent = 'No variables in this graph.';
          return;
        }
        info.textContent = g.nodes.length + ' variable(s), ' + g.edges.length +
          ' dependency edge(s)' +
          (g.cycles.length ? ' — ' + g.cycles.length + ' cycle(s) in red' : '') +
          (g.nodes.length > 3000 ? ' — too many for force layout (static placement)' : '') +
          '. Drag to pan, wheel to zoom, click node to jump, label to copy.';
        var pos = A.layoutDependencyGraph(g, { width: LW, height: LH, seed: seed });
        vb = { x: 0, y: 0, w: LW, h: LH };
        applyVB();
        var defs = svgEl('defs');
        var mk = svgEl('marker', { id: 'dvt-arrow', viewBox: '0 0 10 10',
          refX: '18', refY: '5', markerWidth: '5', markerHeight: '5',
          orient: 'auto-start-reverse' });
        var mp = svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#999' });
        mk.appendChild(mp); defs.appendChild(mk); svg.appendChild(defs);
        g.edges.forEach(function (e) {
          if (e.from === e.to) return; // self-loop shown by node ring
          var a = pos[e.from], b = pos[e.to];
          var ln = svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y,
            stroke: e.cycle ? '#c0392b' : '#bbb',
            'marker-end': 'url(#dvt-arrow)' });
          if (e.cycle) {
            ln.setAttribute('stroke-dasharray', '4 2');
            ln.setAttribute('stroke-width', '2');
            ln.setAttribute('class', 'dvt-cycle-edge');
          }
          svg.appendChild(ln);
        });
        var inCycle = {};
        g.cycles.forEach(function (c) {
          c.members.forEach(function (m) { inCycle[m] = true; });
        });
        g.nodes.forEach(function (n) {
          var p = pos[n.name];
          var c = svgEl('circle', { cx: p.x, cy: p.y, r: '7',
            fill: n.defined ? '#2f72dc' : '#fff',
            stroke: inCycle[n.name] === true ? '#c0392b' : '#2f72dc',
            'stroke-width': inCycle[n.name] === true ? '2.5' : '1.5' });
          c.style.cursor = 'pointer';
          var tt = document.createElementNS(SVGNS, 'title');
          tt.textContent = n.name + (n.defined
            ? ' — defined in ' + n.definedIn.join(', ') + ' (click to jump)'
            : ' — referenced but never defined');
          c.appendChild(tt);
          c.addEventListener('click', function () {
            if (n.definedIn.length) jumpTo(n.definedIn[0]);
          });
          svg.appendChild(c);
          var tx = svgEl('text', { x: p.x + 9, y: p.y + 3, fill: '#333' });
          tx.textContent = n.name;
          var t2 = document.createElementNS(SVGNS, 'title');
          t2.textContent = 'Click to copy ' + n.name;
          tx.appendChild(t2);
          tx.addEventListener('click', function () {
            copyText(canonicalOf(n.name), info);
          });
          svg.appendChild(tx);
        });
      }
      layoutBtn.addEventListener('click', function () { seed++; render(); });
      onShow.graph = render;

      // Pan (drag) + zoom (wheel) — plain listeners over the viewBox.
      var drag = null;
      svg.addEventListener('mousedown', function (ev) {
        drag = { x: ev.clientX, y: ev.clientY, vx: vb.x, vy: vb.y };
        ev.preventDefault();
      });
      window.addEventListener('mousemove', function (ev) {
        if (!drag) return;
        var scale = vb.w / (svg.clientWidth || LW);
        vb.x = drag.vx - (ev.clientX - drag.x) * scale;
        vb.y = drag.vy - (ev.clientY - drag.y) * scale;
        applyVB();
      });
      window.addEventListener('mouseup', function () { drag = null; });
      svg.addEventListener('wheel', function (ev) {
        ev.preventDefault();
        var f = ev.deltaY > 0 ? 1.15 : 1 / 1.15;
        var nw = Math.min(4000, Math.max(60, vb.w * f));
        var nh = nw * (LH / LW);
        vb.x += (vb.w - nw) / 2;
        vb.y += (vb.h - nh) / 2;
        vb.w = nw; vb.h = nh;
        applyVB();
      }, { passive: false });
    })();

    // Alt+Shift+V toggles the panel. Visibility only — never a write path.
    document.addEventListener('keydown', function (ev) {
      if (ev.altKey && ev.shiftKey && ev.code === 'KeyV') {
        ev.preventDefault();
        if (body.hidden) { openBtn.hidden = true; body.hidden = false; }
        else { body.hidden = true; openBtn.hidden = false; }
      }
    });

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
$})();
