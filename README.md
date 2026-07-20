# desmos-var-tools

MIT-licensed toolkit for editing variables in the Desmos Graphing Calculator
(2D `desmos.com/calculator` and 3D `desmos.com/3d`). Desmos has no built-in
rename or find-and-replace for variables; these tools add a safe,
preview-first rename on top of `Calc.getState()` / `Calc.setState()`.

Every rename is a **dry run first**: you always see the exact before/after
LaTeX for each affected expression and confirm before anything is written
back. One-level undo is built in, and `setState` is called with
`{ allowUndo: true }` so Desmos's own Ctrl+Z works too.

## Layout

- [`core/rename-engine.js`](core/rename-engine.js) — the shared rename
  engine. Pure JS: no DOM, no `window`, no browser/extension APIs, no
  build step, no dependencies. Tested with `node:test`.
- [`core/analyze.js`](core/analyze.js) — read-only analysis: dependency
  map, unused-variable / multiple-definition / circular-definition scans
  (cycles reported as exact chains), find-usages, dependency-graph
  build + deterministic force layout, variable map export. Scans a wider
  field set than rename (table cells, slider bounds, domains) so usage
  answers are accurate; unused findings are advisory.
- [`core/macros.js`](core/macros.js) — folder-suffix namespacing,
  extract-to-constant, and collision cascade (vacate the existing name
  to a suffixed one, then rename; undo reverts only the primary rename),
  all executed through the unmodified engine with one-level undo.
- [`bookmarklet/`](bookmarklet/) — build script + generated one-click
  `javascript:` bookmarklet (prompt/confirm UI).
- [`userscript/desmos-var-tools.user.js`](userscript/desmos-var-tools.user.js)
  — Tampermonkey/Violentmonkey script with a small persistent panel.
- [`extension/`](extension/) — Manifest V3 Chromium extension (same panel,
  engine bundled at build time, zero permissions beyond the
  `desmos.com/calculator` and `desmos.com/3d` content-script matches).
  `extension/dist/` is the committed, loadable build.
- [`docs/dev-notes.md`](docs/dev-notes.md) — append-only design decision log.

The userscript and extension deliberately duplicate the panel code
("copy-now" decision). The duplicated region is fenced by
`// === PANEL-SYNC:BEGIN/END ===` tags in both files: edits to one block
must land with the matching edit to the other in the same commit, and
`extension/build.js` refuses to build if the blocks differ.

## Engine API

```js
const { renamePreview, applyRename, undoRename } = require('./core/rename-engine.js');

// Dry run — never mutates `state`:
const { changes, warnings } = renamePreview(state, 'l_h', 'l_{max}');
// changes: [{ expressionId, before, after }]  (+ columnIndex for table headers)
// warnings: e.g. name collisions, old name not found, invalid identifiers

// Apply — returns fresh clones, input untouched; throws if the graph
// changed since the preview:
const { newState, previousState } = applyRename(state, changes);
Calc.setState(newState, { allowUndo: true });

// One-level undo (last rename only):
Calc.setState(undoRename(previousState), { allowUndo: true });
```

Matching rules: a variable is matched only as a complete token. `l` never
matches inside `\log`, `\lim`, other LaTeX commands, `\operatorname{…}`
blocks, or subscripted identifiers (`l_h`, `l_{h}`, `l_{h2}`); `l_h` and
`l_{h}` are the same identifier and are renamed together; Greek bases
(`\theta`, `\theta_{1}`) work the same way. Renaming a function's name
(`f` in `f(x)=…`) renames the definition and all call sites — in Desmos a
function name *is* a variable.

Name collisions (renaming `a`→`b` when `b` is already in use) are
**warned but allowed**: the preview and the confirm step both show the
warning; you decide.

Out of scope in v1: table cell values, point labels, slider bounds,
action fields, and renaming inside compound subscripts like `a_{b+1}`
(the whole subscript is part of the identifier).

## Install: bookmarklet

1. Run `node bookmarklet/build.js` (or use the committed
   [`bookmarklet/bookmarklet.min.js`](bookmarklet/bookmarklet.min.js)).
2. Open the file and copy the entire single-line `javascript:…` string.
3. In your browser, add a new bookmark (right-click the bookmarks bar →
   *Add page…* / *Add bookmark*), name it e.g. `desmos rename`, and paste
   the string as the URL. (Browsers block dragging/pasting `javascript:`
   links from a page, so paste-into-bookmark is the reliable install path.)
4. Open a graph at `https://www.desmos.com/calculator` (or
   `https://www.desmos.com/3d`) and click the bookmark: prompt for old name → prompt for new name → preview dialog →
   OK applies, Cancel aborts. Run it again and type `undo` to revert the
   last rename. On any other page it alerts "window.Calc not found" and
   exits cleanly.

## Install: userscript

1. Install Tampermonkey or Violentmonkey.
2. Open the raw file:
   `https://raw.githubusercontent.com/ICXC-NIKA-DNR/desmos-var-tools/v0.4.2/userscript/desmos-var-tools.user.js`
   — the manager will offer to install it (the engine is pulled in via
   `@require` from this repo; no duplicate tokenizer). The `@require`
   URLs are pinned to the release tag, so the installed script's
   behavior can't change when `main` moves. Maintenance consequence:
   each release must bump the pinned tag in the `@require` URLs (and
   this install URL) — unlike a `main` reference, they don't
   auto-update.
3. On any `desmos.com/calculator` or `desmos.com/3d` page an
   **`a→b rename`** pill appears at the bottom right. The panel has six
   views: **Rename** (preview-gated, as always), **Find** (usages with
   click-to-jump), **Analyze** (advisory unused-variable,
   duplicate-definition, and circular-definition scan, plus regression
   decoupling and variable-map export), **Folder** (suffix-namespace every
   variable defined in a folder, refs outside the folder included),
   **Extract** (turn a numeric literal into a named constant; exponents
   skipped unless toggled), and **Graph** (force-directed dependency
   graph: drag to pan, wheel to zoom, cycles in red, click a node to
   jump, a label to copy). A rename that collides offers a **Cascade**
   (move the existing variable to e.g. `b_{old}` first — Undo reverts
   only the primary rename). Every write path is preview-gated, repeats
   warnings in a confirm, and shares one one-level **Undo**.
   **Alt+Shift+V** toggles the panel.

## Install: Chromium extension

1. Run `node extension/build.js` (or use the committed
   [`extension/dist/`](extension/dist/)).
2. Open `chrome://extensions` (or `brave://extensions`), enable
   *Developer mode*, click *Load unpacked*, and select the
   `extension/dist` directory.
3. Open `https://www.desmos.com/calculator` or
   `https://www.desmos.com/3d` — the same `a→b rename`
   pill/panel as the userscript appears, with the engine bundled into the
   extension (no network fetch, no `@require`). Requires Chromium ≥ 111.

## Development

```
node --test core/*.test.js  # run the unit suites (no deps, no build, no network)
node bookmarklet/build.js   # rebuild the bookmarklet after core changes
node extension/build.js     # rebuild extension/dist after core/panel changes
```

(A bare `node --test` also picks up everything under `test/` — including
the [live harnesses](test/live/), which need a browser and network.)

## Manual verification checklist (not unit-testable)

- [x] Bookmarklet renames correctly on a live graph with `l`/`l_h`-style
      artwork (real-world case).
- [x] Userscript panel renders without clashing with Desmos UI
      (z-index, positioning, keypad overlap).
- [x] Both tools no-op cleanly on a graph with zero matching variables
      (warning shown, state untouched).
- [x] No path applies changes without a prior preview/confirm step.
- [x] Repo is fully standalone (no files shared with any other project).

## Icon

The extension icon ([`extension/icons/`](extension/icons/)) is
AI-generated: the maintainer produced the source artwork with ChatGPT;
the shipped sizes (128/48/16) are re-encoded from it, with the 16px
version simplified to the central *x* glyph for legibility.

## License

MIT — see [LICENSE](LICENSE).
