# Changelog

Versions are the *consumer* versions (userscript `@version` /
extension manifest). The core engine keeps its own internal version
(0.1.0, frozen since Phase 1) — engine stability is the point, so
consumer releases don't imply engine changes.

## v0.4.2 — 2026-07-19 — first public release

The release rollup of Phases 1–4 (below), plus a pre-release audit
pass:

- **Fixed:** folder namespacing silently skipped variables with
  multi-character subscripts like `l_{max}` (the plan pipeline fed
  normalized names to code that needs the braced canonical form).
- **Fixed:** the Analyze view had no Undo button — after decoupling a
  regression you had to switch tabs to revert it.
- **Fixed:** the copy glyphs in Analyze/Graph could copy a name
  spelling (`l_max`) that the Rename/Find inputs then rejected;
  copied names are now always the paste-able braced form.
- **Fixed:** the Find view reported "No usages found" for names that
  were actually invalid input; it now shows the parse error.
- **Added:** extension icons (16/48/128). The 16px is a simplified
  single-glyph mark so it stays legible; the artwork is AI-generated
  (disclosed in the README).
- **Changed:** the userscript's `@require` URLs are pinned to this
  release tag instead of tracking the `main` branch, so an installed
  userscript can no longer change behavior when `main` moves.
- Docs corrected (view count, extension match list, test-runner
  invocation) and a machine-local path was scrubbed from the live
  test harnesses.

## Phase 4 — analysis depth: cycles, cascade, decoupling, dependency graph (0.4.x)

- **Circular-definition detection.** The Analyze view lists cycles as
  concrete chains (`a → b → a`), with click-to-jump to the first
  definition in the loop.
- **Collision cascade.** Renaming `a → b` when `b` already exists can
  now be resolved in one flow: the existing `b` is first moved out of
  the way to a suffixed name (`b_{old}`, escalating to `b_{old2}`, …
  if taken), then the primary rename runs. Undo deliberately reverts
  only the primary rename; the cascade rename stays.
- **Regression decoupling.** A solved regression's fitted parameters
  can be extracted into plain assignment expressions (full stored
  precision), with the original regression disabled by converting it
  to a text note. This matters because leaving the regression active
  would silently turn the new assignments into fixed inputs — Desmos
  stops fitting externally defined parameters. Undo restores the
  regression exactly.
- **Dependency graph view.** A zero-dependency force-directed graph of
  the variables: defined names solid, referenced-but-undefined names
  hollow, cycle edges red/dashed; drag to pan, wheel to zoom, click a
  node to jump to its definition, click a label to copy the name.
- **Variable map export** from the Analyze view, as Markdown or
  plain text, with UNUSED/CONFLICT annotations.
- Panel polish: Alt+Shift+V toggles the panel; the active-tab
  legibility bug (white text on light grey) was fixed.
- Bug fixed along the way: collision checks previously passed a name
  spelling that couldn't be parsed, so certain collision warnings for
  subscripted names never fired.

## Phase 3 — analysis + macros, multi-view panel (0.3.x)

- **Analysis module** (read-only): per-variable dependency map
  (defined-in / references / referenced-by), unused-variable scan
  (advisory — labels and actions aren't scanned), duplicate-definition
  scan, and find-usages with per-expression counts. Analysis
  deliberately reads a wider field set than rename writes (table
  cells, slider bounds, domains) so usage answers are accurate.
- **Macros module**, executing through the unmodified engine:
  - *Folder namespacing:* suffix every variable defined in a folder
    (`a → a_{S}`, `l_h → l_{hS}`), including references outside the
    folder, with chain-safe ordering when a target name must vacate
    first.
  - *Extract to constant:* turn a numeric literal (`9.81`) into a
    named variable everywhere it appears as a standalone number;
    exponents (`x^2`) are skipped unless opted in.
- **The panel grew mode tabs** — Rename / Find / Analyze / Folder /
  Extract — with a shared one-level Undo across all write paths.
- Bug found and fixed during this phase: the Phase 2 panel applied a
  stored preview snapshot, so its drift protection could never fire
  and edits made between Preview and Apply were silently clobbered.
  Apply now re-reads the live graph, and a stale preview is refused
  with a message instead.

## Phase 2 — Chromium extension, then /3d support (0.2.x)

- **Manifest V3 extension** with the same panel as the userscript.
  The engine is bundled at build time (no network fetch, no
  `@require`), injected as MAIN-world content scripts. Zero
  permissions: no background worker, no storage, no host permissions —
  only the declarative content-script match on Desmos pages.
- The userscript and extension panels are deliberately duplicated
  code, fenced by PANEL-SYNC markers; the build refuses to package if
  the two blocks are not byte-identical.
- **3D calculator support**: all three consumers also run on
  `desmos.com/3d` (the state shape is compatible; verified live
  against real /3d graphs, not assumed).

## Phase 1 — rename engine, bookmarklet, userscript (0.1.x)

- **The core rename engine**: a scanner-based LaTeX tokenizer (not
  regex matching) that renames a variable only where it appears as a
  complete token. `l` never matches inside `\log`, `\operatorname{…}`,
  or subscripted names (`l_h`, `l_{h2}`); `l_h` and `l_{h}` are
  recognized as the same identifier; Greek bases (`\theta`) work the
  same way. Renaming a function's name renames its call sites (in
  Desmos a function name is a variable).
- **Safety model, unchanged ever since:** every rename is a dry-run
  preview first, showing exact before/after LaTeX; applying verifies
  the graph hasn't changed since the preview and refuses stale
  previews; one-level undo is built in, and `setState` is called with
  `allowUndo` so Desmos's own Ctrl+Z works too. Name collisions warn
  but don't block.
- **Two consumers:** a prompt/confirm bookmarklet (type `undo` to
  revert) and a Tampermonkey/Violentmonkey userscript with a small
  persistent panel.
- Everything is dependency-free plain JS, unit-tested with `node:test`
  and verified live against real Desmos graphs.
