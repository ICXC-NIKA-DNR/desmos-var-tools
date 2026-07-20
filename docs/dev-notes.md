# desmos-var-tools — dev notes

Append-only design decision log. Newest entries at the bottom. Do not rewrite
past entries; supersede them with a new entry.

---

## 2026-07-18 — Project start, repo scaffold

- Created `desmos-var-tools` as a standalone repo (own folder, own git
  history). It is fully independent of any other local project: no shared
  files, imports, dependencies, or tooling.
- Phase 1 scope: shared rename engine (`core/`), bookmarklet, userscript.
  Chromium extension deferred to Phase 2; the engine must stay free of
  browser APIs so Phase 2 can import it unchanged.
- Tokenizer design note drafted and submitted for review (scanner-based
  approach, not bare regex). **Implementation is gated on approval of that
  note** — no engine code exists yet. The approved design will be appended
  here once reviewed.

## 2026-07-18 — Design note signed off; decisions locked for v1

Review outcome: sections 1–3 of the design note signed off with two
additions (recorded below). Implementation unblocked.

**Tokenizer approach (approved):** single-pass left-to-right scanner over
each `latex` string, emitting variable tokens with exact `[start, end)`
spans. Not regex-boundary matching — LaTeX commands (`\log`) break word
boundaries, subscript spellings (`l_h` vs `l_{h}`) need normalization, and
span-based splicing avoids double-replacement bugs. Token grammar, in
priority order: `\operatorname{...}` (skip whole block) → `\`+letters
command (Greek whitelist ⇒ variable base, else skip atomically) → Latin
letter ⇒ variable base → after any base, fold `_x` / `_{...}` (balanced
braces) subscript into the token → anything else skips one char.

**Addition 1 — control symbols:** a backslash followed by a non-letter
(`\,` `\\` `\{` `\ ` …) is its own scanner case (the letter-run command
reader matches zero letters), but same semantics as other non-whitelisted
commands: consume backslash + exactly one char, skip, never a variable.
Lone trailing `\` consumes itself.

**Addition 2 — Greek example:** rename `\theta`→`\phi` in
`\theta+\theta_{1}\cdot\theta_1` → `\phi+\theta_{1}\cdot\theta_1`
(both `\theta_1` spellings are one identifier, distinct from bare
`\theta`). Greek bases share the Latin code path after the whitelist check.

**Collision handling (maintainer decision):** warn-but-allow. Preview
surfaces the collision warning, the confirm step repeats it, Apply
proceeds if confirmed. No hard-block, no separate force-apply path, no
toggle.

**Undo (new requirement):** `applyRename(state, changes)` returns
`{ newState, previousState }` (both fresh deep clones; input untouched).
`undoRename(previousState)` is a separate exported, tested entry point in
`core/rename-engine.js` — returns a fresh clone to hand to
`Calc.setState`. One-level undo only in v1 (last rename), no history
stack. Same purity rules as the rest of core.

**Scope/shape details fixed during implementation:**
- Scanned fields: expression `latex` plus table **column header** latex
  (`columns[].latex`). Table change entries carry an extra `columnIndex`
  field (compatible extension of `{expressionId, before, after}`). Table
  *cell values*, point labels, slider bounds, action fields: out of scope
  v1 (per signed-off section 3).
- `applyRename` verifies each change's `before` still matches the current
  field text and throws a descriptive error if the state drifted since
  preview — consumers catch this and ask the user to re-run Preview.
- Deep clone via `JSON.parse(JSON.stringify(...))` — valid because
  `Calc.getState()` output is JSON-serializable by construction.
- User-typed identifiers are parsed with the same tokenizer (must yield
  exactly one token spanning the input). Multi-letter bare input (`ab`,
  `log`) is rejected with a warning and a `a_{b}`-style suggestion. Greek
  names typed without a backslash (`theta`) are accepted and normalized
  to `\theta` as a convenience.
- Subscripts are emitted in canonical braced form (`l_{max}`), matching
  what Desmos itself generates.
- Consumers call `Calc.setState(next, { allowUndo: true })` so Desmos's
  native ctrl+Z history also works, in addition to `undoRename`.

## 2026-07-18 — Phase 1 consumers built

- **Test gate:** engine suite is 22/22 green under `node --test` (no deps,
  no package.json needed — plain CommonJS + auto-discovery).
- **Bookmarklet bundling:** `bookmarklet/build.js` concatenates the core
  file verbatim with a prompt/confirm UI inside one IIFE, syntax-checks
  the payload with `new Function`, then emits
  `javascript:` + `encodeURIComponent(code)`. Minification is deliberately
  conservative (strip whole-line comments, leading indentation, blank
  lines; **keep newlines** for ASI safety) — correctness over bytes.
  Result ~14 KB, far under browser bookmark URL limits. Core/UI use
  line-start `//` comments only so the stripper stays trivially safe.
- **Bookmarklet undo UX:** last rename's `previousState` is stashed on
  `window.__desmosVarToolsUndo`; running the bookmarklet again and typing
  `undo` at the first prompt reverts it. Keeps the v1 prompt-flow simple.
- **Bookmarklet verified headlessly** in a `vm` sandbox with fake
  Calc/prompt/confirm/alert: no-Calc alert path, happy path (with
  `allowUndo: true`), cancel-at-confirm writes nothing, no-match no-op
  with warning, collision warning repeated in the confirm dialog.
- **Userscript bundling choice: `@require`** of the raw core file from
  this repo's `main` branch, not an inline copy and not a build step.
  Rationale: zero tokenizer duplication, repo structure stays exactly as
  specced (no userscript build.js), and with `@grant none` the script
  runs in the page context where the engine's UMD attaches
  `window.DesmosVarTools`. Trade-offs accepted for v1: install requires
  network, and `main` isn't version-pinned — switch the URL to a release
  tag once tags exist.
- **Userscript preview-gating:** Apply is enabled only while a fresh
  preview exists; editing either input, applying, or undoing re-disables
  it, and the previewed state snapshot is what gets applied, so
  `applyRename`'s drift check can refuse stale previews. Warnings are
  repeated in a confirm() before an Apply that has any.
- **Panel placement:** fixed bottom-right (above the keypad button),
  collapsed to a small pill by default, z-index 2147483000, DOM built via
  `textContent` only (no innerHTML with graph-derived strings).
- Isolation re-confirmed: all work under `~/Claude/desmos-var-tools`;
  nothing under any other project path was read, referenced, or modified.

## 2026-07-18 — Live verification on real Desmos (20/20)

Ran the manual-verification checklist against the live
`desmos.com/calculator` page (headless Chromium via playwright-core; the
actual built bookmarklet payload was evaluated with scripted
prompt/confirm/alert, and the actual userscript body was injected and
driven through its DOM). All 20 checks passed:

- Bookmarklet on an `l`/`l_h` graph (`l=2`, `l_{h}=0.5`,
  `f(x)=\sin(lx)+l_h`, `g(x)=\log(lx)`, `\theta_1=1`): renaming `l`→`r`
  changed exactly the bare-`l` sites; `l_{h}` and `\log` untouched.
- Typing `undo` on a second bookmarklet run restored the exact prior
  latex in every expression.
- No-op rename (`q`→`z`): state byte-identical afterward, not-found
  warning alerted, no error.
- Collision (`l`→`l_h`): warning repeated in the confirm dialog;
  cancelling wrote nothing.
- Preview/confirm always precedes any `setState` (no write occurred in
  any cancelled or no-op path).
- The `@require` URL on raw.githubusercontent serves bytes identical to
  the local `core/rename-engine.js`.
- Userscript panel: Apply disabled until Preview, re-disabled on input
  edit; preview diff rendered; apply hit both `l_h` spellings; Undo
  restored prior state. Screenshots confirm the collapsed pill and the
  expanded panel sit bottom-right without overlapping Desmos's zoom
  controls, keypad button, or expression list.

Remaining human check: subjective look-and-feel in a real (non-headless)
browser session — everything mechanical is verified.

## 2026-07-18 — Greek-base live check added per review (25/25)

Review of the live verification flagged that the Greek path (`\theta` —
a backslash-command base, structurally distinct from bare letters) was
unit-tested but not live-verified. Added the live check, same treatment
as the l/l_h case, via the actual bookmarklet payload on
desmos.com/calculator with `\theta=1`, `\theta_{1}=2`,
`h(x)=\sin(\theta x)+\theta_{1}`, `p=\theta_1+\theta`:

- `\theta`→`\phi` renamed only bare `\theta` sites: `\phi=1`,
  `h(x)=\sin(\phi x)+\theta_{1}`, `p=\theta_1+\phi`.
- Desmos preserved the unbraced `\theta_1` spelling in `p`, so both
  subscript spellings were genuinely exercised live and both survived
  untouched.
- `undo` restored every theta expression byte-for-byte.

Full live suite now 25/25. Phase 1 sign-off criteria met; remaining
look-and-feel judgment is the maintainer's, in a live session.

## 2026-07-18 — Phase 2: MV3 Chromium extension

Design note signed off (sections 1–5 as written). Decisions:

- **Engine delivery: MAIN-world declarative content scripts** (Chromium
  ≥ 111). `dist/rename-engine.js` (verbatim copy of core) loads first
  and attaches `window.DesmosVarTools` via the existing UMD guard, then
  `dist/panel.js` reads `window.Calc` directly — the same proven model
  as the userscript. Isolated-world + postMessage bridge was rejected:
  its tamper-resistance protects nothing (the page owns the graph state
  anyway) and costs a message protocol plus double full-state
  serialization per preview.
- **UI: in-page panel, not popup/side panel.** The preview→apply gate is
  stateful and page-anchored; a popup closes on the very click you make
  to inspect an expression, and a side panel needs extra permission and
  a worker. Reuses the verified panel state machine.
- **Permissions: none.** `permissions: []`, no host_permissions, no
  background worker, no storage, no web_accessible_resources; the only
  grant is the declarative content-script match on
  `https://www.desmos.com/calculator*`.
- **Packaging:** `extension/build.js` copies engine + panel + manifest
  into committed `extension/dist/` (install = load unpacked), stamping
  the manifest version from core's exported `VERSION`. Solves the
  userscript's `@require`-from-`main` pinning gap: shipped engine bytes
  are frozen per extension version. Build refuses to package if the
  dist engine ≠ core byte-for-byte.

**PANEL-SYNC (maintainer requirement, this entry covers both files):**
the panel logic in `userscript/desmos-var-tools.user.js` and
`extension/panel.js` is deliberately duplicated ("copy-now" decision; no
shared ui module). Exact boundaries are marked with
`// === PANEL-SYNC:BEGIN/END ===` tags in both files. Rules: any commit
touching one block must change the other in the same commit; blocks are
diffed for behavioral equivalence before such a commit and the commit
message says what changed; each change gets ONE dev-notes entry covering
both files; live checks must run the affected scenario through BOTH
panels. Enforcement is mechanized: `extension/build.js` extracts both
blocks and **fails the build unless they are byte-identical** (stricter
than behavioral equivalence — if a legitimate textual divergence ever
appears, raise it rather than weakening the check). Initial state:
`extension/panel.js` was generated by extracting the userscript's tagged
block, so the blocks start byte-identical; no panel behavior changed.

**Verification (both panels, real Desmos):** extension harness loaded
unpacked `dist/` into Chromium and drove the extension-injected panel —
12/12 (MAIN-world engine present, preview gate, `l_h`→`l_{len}` apply
with `l`/`\log` untouched, Greek `\theta`→`\phi` with `\theta_{1}`
untouched, undo round-trips, no-op keeps Apply disabled with warning).
Userscript/bookmarklet harness re-run: 25/25. Unit gate: 22/22, core
untouched. Screenshots confirm the extension panel renders identically
to the userscript's.

## 2026-07-18 — /3d support (all three consumers)

Design note signed off. Findings from probing live desmos.com/3d state:

- `window.Calc` has the same API; `setState(getState())` round-trips.
- Expression items are shape-identical to 2D (`{type,id,color,latex}` /
  table `{type,id,columns}`); a surface is an ordinary expression whose
  latex is `z=...`. Tables work on /3d. Nothing new to scope in.
- 3D-specific state lives in `graph` only (`product: "graphing-3d"`,
  `threeDMode`, `__v12ViewportLatexStash` = numeric viewport bounds) —
  the engine never touches `graph`; bounds are out of scope, same
  category as slider bounds in v1.
- Parity proof: the frozen engine, unmodified, produced exactly correct
  changes against captured real /3d state. **core/ unchanged, VERSION
  stays 0.1.0.**

Changes (consumer-level only): extension adds
`https://www.desmos.com/3d*` to the existing content_scripts matches;
userscript adds a second `@match` (metadata block — outside PANEL-SYNC,
no panel change); bookmarklet's no-Calc message now names both URLs,
rebuilt. **Versioning decision (maintainer):** extension manifest
version is decoupled from core's VERSION — manifest.json is the
extension's own source of truth, bumped manually per release (now
0.2.0, matching the userscript's @version). build.js no longer stamps
it; the engine byte-identity check is unchanged and independent.

Verification per the signed-off plan — live on real /3d, not assumed
from API parity: 19/19 (bookmarklet Latin/Greek/collision/no-op/undo on
a graph with a `z=\sin(lx)+l_{h}y` surface, sliders, point tuple, and
table; userscript panel preview-gate/apply/undo; extension injected via
the new match with the full panel flow). Screenshot confirms the
renamed surface re-renders and the panel clears the 3D-mode controls.
2D regression re-run clean: 25/25 and 12/12. Unit gate 22/22.

## 2026-07-18 — Phase 3: analysis + macros modules, panel mode tabs

Design notes A/B/C signed off with review resolutions: `\tau` added to
builtins (Desmos's documented constants are e, \pi, \tau);
`applyRename(state, changes)` confirmed to take precomputed change
lists (no re-derivation), so item 6's engine reuse holds; regression
baseline clarified as unit 22/22 + live 25/25, 12/12, 19/19.

**New modules (engine untouched, VERSION 0.1.0):**
- `core/analyze.js` — items 1-4. `analyzeDependencies` (definitions =
  `a=`, `f\left(x\right)=` with params local, single-identifier table
  headers; builtins x y z t r u v e \theta \pi \tau never defs),
  `findUnusedVariables` (advisory), `findConflicts` (multiple
  definitions), `findOccurrences` (per-expression counts — the
  columnIndex granularity from the note was dropped as unneeded for
  jump targeting). Analysis scans wider than rename by policy: + table
  cells, sliderBounds, parametric/polar domains. Out of scope,
  documented: regression-parameter definitions, labels/actions.
- `core/macros.js` — items 5-6. Folder namespacing: suffix rule
  a→a_{S}, l_h→l_{hS}, chain-safe ordering (a_S vacates before a moves
  in; cycles abort with warning), collision pre-check warn-but-allow,
  sequential renamePreview/applyRename, whole-macro one-level undo.
  Extract: exact-literal number spans outside identifier tokens,
  direct exponent forms (^2, ^{2}) skipped unless includeExponents,
  write scope = applyRename's (latex + column headers), definition
  inserted before first affected expression with a dvt-extract-N id.

**Panel (PANEL-SYNC — one entry for both files, blocks byte-identical,
regenerated by extraction):** mode-tab row Rename/Find/Analyze/Folder/
Extract; rename view ids/behavior preserved; find/analyze views with
best-effort jump-to-expression (undocumented `.dcg-expressionitem`
DOM, silent no-op on miss); folder and extract views with the standard
preview-gate + warn-repeat-confirm; **unified global one-level undo**
shared by rename/folder/extract.

**Bug found and fixed during the rewrite (disclosed):** the Phase 2
panel applied the *stored preview snapshot*, so the applyRename drift
check could never fire, and edits made between Preview and Apply were
silently clobbered by setState. The Phase 2 dev-notes claim that the
snapshot-apply enabled drift refusal was wrong. Fixed: Apply reads a
fresh `Calc.getState()`; stale previews are now genuinely refused and
concurrent edits survive. Verified live in both panels (edit-after-
preview → refusal message, edit preserved).

**Consumers:** userscript 0.3.0 (+@require analyze/macros), extension
0.3.0 (manifest ships all three core modules, all byte-checked by
build.js). Bookmarklet stays rename-only per the signed-off decision.

**Verification:** unit 46/46 (engine 22 unchanged + analyze 12 +
macros 12). Live, both panels, real Desmos: 36/36 Phase 3 checks
(including the drift-fix scenario). Full regression: 25/25, 12/12,
19/19 (harnesses updated to inject the two new modules alongside the
engine, since panel ready() now requires them).

## 2026-07-18 — Phase 3 signed off

Maintainer verified against the repo directly (builtin \tau, the
applyRename(state, changes) signature, macros ordering vs the suffix
rule) — no discrepancies. All six items approved as implemented;
verification baseline confirmed (unit 22→46; live 25/25 + 12/12 +
19/19 + 36/36). The Phase 2 drift-check correction was accepted as
disclosed. Project state at sign-off: frozen engine (0.1.0) + analyze +
macros modules, three delivery methods (bookmarklet rename-only by
design; userscript and extension at 0.3.0 with the five-view panel),
2D and 3D calculator support, all verified live.

## 2026-07-18 — Fix: invisible active-tab label (0.3.1)

Bug report: the active mode tab rendered its label white-on-light-grey
(near-invisible), resembling the disabled-button style. Root cause was
CSS specificity, not style reuse: the active rule
`.dvt-tabs button.dvt-active` (0-2-1) lost the `background` war to the
base `#dvt-body button` rule (1-0-1), while its `color:#fff` still
applied — white text on the base grey. Confirmed live via computed
styles before fixing (active tab bg 245,245,245 / color 255,255,255).

Fix (PANEL-SYNC, both files in one commit, blocks regenerated
byte-identical): active-tab selector is now ID-prefixed
(`#dvt-body .dvt-tabs button.dvt-active`) so its blue fill wins, plus
font-weight 600. Disabled treatment (opacity .45 on idle grey)
unchanged and now verifiably distinct from active (solid blue, full
opacity, bold white).

Verified live in BOTH panels: all five tabs clicked, computed-style
contrast ≥4.5:1 on each active label, active-vs-disabled distinctness
asserted, screenshots recorded. 12/12. Consumers bumped to 0.3.1.

## 2026-07-19 — Phase 4 (items 1, 2, 4, 5, 6, 7 + item 8 re-verify)

Design notes signed off with resolutions: item 8 confirmed already
shipped (0.3.1); Tarjan/one-chain-per-SCC approved; cascade undo
semantics confirmed (reverts only the primary rename); suffix 'old'
with numeric escalation approved; item 3 revised to disable/comment
(re-submitted separately after probing — see below); graph node target
set at 300-800, which per the maintainer's question was answered by
designing in grid-bucketed repulsion NOW rather than tiered iteration
scaling (at N=800 tiering meant ~47 under-converged iterations or a
~1s freeze; the grid makes 300-800 comfortable at <100ms, static
fallback guard moved to N>3000).

Shipped (engine untouched, consumers 0.4.0):
- analyze.js: findCycles (iterative Tarjan, one representative chain
  per non-trivial SCC incl. self-loops), buildDependencyGraph (hollow
  undefined nodes, cycle-flagged edges, builtins excluded),
  layoutDependencyGraph (seeded deterministic Fruchterman-Reingold,
  grid repulsion), exportVariableMap (markdown/text).
- macros.js: planCascade/applyCascade — two engine renames (vacate to
  suffixed target, then primary); escalation b_{old}→b_{old2}→…,
  100-attempt cap; previousState is the POST-cascade snapshot so
  one-level undo reverts only the primary rename.
- **Latent bug found & fixed:** collision checks passed NORMALIZED
  names (b_old) to findOccurrences; multi-char subscripts without
  braces don't parse, so the check silently passed. Canonical forms
  are now the internal currency at all call sites (cascade + extract);
  regression test added.
- Panel (PANEL-SYNC, one commit, blocks byte-identical): Graph tab
  with pan/zoom/jump/copy and red-dashed cycle edges; cascade UI
  revealed on collision; Analyze gains cycles + export + copy glyphs;
  Alt+Shift+V visibility toggle.

Verification: unit 64/64 (engine 22 + analyze 23 + macros 19 across
suites); live BOTH panels 48/48 including the item 8 re-verify (all 6
active tabs >=4.5:1 computed contrast); regression 36/36 (phase 3
harness's tab-count expectation updated to 6), 25/25, 12/12, 19/19.
Screenshots show the cycle highlighting agreeing with Desmos's own
error triangles on the cyclic expressions.

Item 3 (regression decoupling) NOT implemented in this pass: probing
the revised disable/comment decision surfaced new mechanics
(hidden:true does not stop a regression defining parameters; there is
no native disabled state; custom state fields are stripped), so the
affected note section was re-submitted for review per the gate before
any item 3 code.

## 2026-07-19 — Phase 4 item 3 shipped; batch closed at 0.4.1

Revised mechanics approved after probe re-submission and implemented:
planRegressionDecouple / applyRegressionDecouple in macros.js.
Assignments carry full stored precision with latex-form keys straight
from regressionParameters; the regression is disabled by in-place
conversion to a text item (same id, '[disabled regression] ' prefix +
original latex); drift check on the regression latex. Undo (one-level)
restores the original item exactly — live check confirmed Desmos
re-solves the restored regression. UI (PANEL-SYNC, one commit): a
Regressions section in the Analyze view; solved regressions get a
preview-gated Decouple with the styling-loss recovery caveat stated.

Probe findings locked into the record: hidden:true does NOT stop a
regression defining parameters; Desmos does not error on external
definitions of regression parameters — it silently treats them as
fixed inputs (the original duplicate approach's real failure mode);
custom item fields are stripped on setState round-trips.

Verification: unit 70/70; decouple live suite 12/12 through both
panels on a really-solved regression; full sweep 48/48 + 36/36 +
25/25 + 12/12 + 19/19. Consumers 0.4.1; engine still frozen at 0.1.0.
Phase 4 batch complete (items 1-8).

## 2026-07-19 — Live harnesses committed to test/live/

The seven end-to-end verification scripts now live in `test/live/`
(were session-scratch only). Portable: repo root from __dirname,
Chromium via DVT_CHROMIUM env (dev fallback kept), artifacts
gitignored, scoped package.json so the repo root stays
dependency-free, `-verify.js` naming keeps them out of root
`node --test`. See test/live/README.md for the harness technique.

## 2026-07-19 — Known gap: no Undo button in the Analyze view

The shared one-level Undo button lives on the Rename/Folder/Extract
views; the Analyze view (which hosts the regression Decouple flow) has
none. After a decouple, the user must switch to another view to reach
Undo — the success text says Undo works but not where. Candidate fix:
add an Undo button in the Analyze view wired to the existing shared
doUndo (~two lines, PANEL-SYNC — both panels, same commit). Not yet
scheduled.

## 2026-07-19 — Backlog / open options

- (a) OPEN OPTION, undecided: extension icons + a toolbar action
  ("Phase 2.1" polish). Would also un-grey the currently-inert toolbar
  button, which is grey by design because the extension defines no
  action. Offered, not decided.
- (b) OPEN OPTION, undecided: restructure `extension/` so a loadable
  manifest exists only under `dist/` (or a `src/`), removing the trap
  where Load-unpacked on the `extension/` parent picks up a manifest
  whose content-script files aren't present and silently fails to
  inject. Offered after the real Brave incident, not decided.
- (c) IN PROGRESS (release task): cut a release tag and pin the
  userscript `@require` URLs from `main` to that tag — Steps 4-5 of the
  release task. (No longer "someday"; actively scheduled.)
- (d) SETTLED INTENTION: periodically spot-check that Desmos's
  expression-list DOM (`.dcg-expressionitem[expr-id]`) still supports
  jump-to-usage. It degrades to a silent no-op rather than throwing if
  Desmos changes that DOM, so nothing surfaces the breakage except a
  deliberate check (the test/live jump assertions are that check).

## 2026-07-19 — Pre-release audit (Step 1 of the release task): findings & fixes, 0.4.2

Full-codebase audit before the first public release. Classification
reviewed and confirmed by the maintainer before fixing.

**Fixed (consumers bumped to 0.4.2; engine untouched at 0.1.0):**
1. `planFolderNamespace` silently skipped any folder variable with a
   multi-char subscript (`l_{max}` → "Could not build a suffixed
   name"): `definitionOf` returns NORMALIZED names (`l_max`), which are
   not parseable identifier input, so `suffixName` failed. Same
   normalized-vs-canonical class as the Phase 4 cascade bug, different
   call site. The plan now carries canonical forms end-to-end; the
   ordering map alone is keyed by normalized name. Regression test
   added (the suites previously used only single-char subscripts —
   which is exactly why this survived). Side effect: the Folder
   preview now displays canonical oldNames (`l_{h} → l_{hS}`);
   phase3-verify's assertion updated to match.
2. Analyze view now has the shared Undo button (`dvt-an-undo`) —
   closes the 2026-07-19 known-gap entry (decouple's Undo previously
   required switching tabs).
3. Panel `canonicalOf` rebuilds the braced form for normalized
   multi-char-subscript names, so Analyze/Graph copy glyphs emit
   paste-able identifiers (was: copied `l_max`, which the Rename/Find
   inputs reject). Panel-side instance of bug class in item 1.
4. Find view surfaces `parseIdentifier` errors instead of reporting
   "No usages found" for invalid input (silent-failure path;
   `findOccurrences` returns `[]` for unparseable names by contract).
Items 2–4 are PANEL-SYNC changes: one commit, both blocks regenerated
byte-identical (the userscript block is mechanically re-extracted from
the extension's, not hand-copied). The block comment was also reworded
to name "the other consumer" instead of self-referentially naming
extension/panel.js in both files.

**Docs corrected:** README said "five views" while listing six; the
extension bullet named only the /calculator match (stale since /3d).
Discovered during the fix pass: the claim that `-verify.js` naming
keeps the live harnesses out of root `node --test` is FALSE — Node's
default discovery includes every file under a `test/` directory, so a
bare `node --test` runs the browser+network harnesses too. Both
READMEs now document `node --test core/*.test.js` as the offline unit
gate (a directory argument is not accepted by Node 22's runner).

**Audited and deliberately NOT changed (maintainer-confirmed):**
collision detection via warning-text matching; bookmarklet's
pre-confirm state snapshot (modal dialogs block, no drift window);
Folder Apply re-planning against fresh state (name-level intent
preserved); the 45s panel poll giving up silently; planCascade's
defensive unreachable breaks; dist manifest formatting; the
load-unpacked-on-parent trap (backlog item b stays open).

**Verification:** unit 71/71 (70 prior + the new regression test);
full live sweep re-run green — 25/25, 12/12, 19/19, 36/36, 48/48,
12/12, 12/12 — plus 5/5 ad-hoc live checks driving the three new
panel behaviors (Find error surfacing, canonical copy round-trip,
Analyze Undo enable/revert on a real decouple).

## 2026-07-19 — Personal-data scrub (Step 2 of the release task)

Scanned the working tree, the full contents of all commits, commit
messages, and author metadata for credentials, IPs/hostnames, local
paths, emails, machine identifiers, personal graph state, committed
screenshots, and references to unrelated local projects.

**Found and fixed (tree only):** the seven live harnesses hardcoded
`/home/<user>/.cache/ms-playwright/...` as the DVT_CHROMIUM fallback,
leaking the OS username; now derived from `os.homedir()`.

**Reviewed and declined (maintainer decision): history rewrite.** The
leaked username matches the public GitHub org that owns the repo and
authors every commit, so history discloses nothing the repo front page
doesn't. Cost of rewriting all hashes pre-release judged not worth it.

**Everything else came back clean:** no secrets/tokens/IPs anywhere in
tree or history; no binaries, screenshots, or browser-profile files
ever committed (local harness profiles and screenshots are gitignored
and were verified never-tracked); commit messages clean. Author
identity (name in LICENSE/@author, proton.me address in commit
metadata) confirmed by the maintainer as intentionally public.

## 2026-07-19 — Extension icons (Step 3): source art + 3 sizes, 16px simplified

Backlog item (a) partially resolved: icons yes, toolbar action still
not defined (the grey toolbar button stays; adding an action remains
an open option). Maintainer supplied the source artwork
(ChatGPT-generated, 1254px, Desmos-green with cursive x / pencil /
a→b / slider motifs) and waived fresh concepts.

Decisions of record:
- 128/48: straight downscales (art square cropped from the white
  margin first). Both stay legible.
- 16: a naive shrink was demonstrably illegible (all motifs collapse),
  so icon16 is the source's OWN cursive-x glyph, mask-extracted and
  composited onto the source's flat green — keeps the small size
  consistent with the large ones instead of introducing a second mark.
  An a→b variant was built and rejected on evidence (three glyphs are
  unreadable in 16px).
- Provenance: the committed source keeps its C2PA "OpenAI Media
  Service API" metadata deliberately; shipped sizes are re-encoded
  (metadata stripped); README discloses the AI origin in one line.
- dist ships only the three sized PNGs, never the source art;
  permissions profile unchanged ([]), no new manifest keys beyond
  the standard `icons`.

## 2026-07-19 — v0.4.2 release: CHANGELOG, @require pinned to the tag (Steps 4-5)

Backlog item (c) resolved. CHANGELOG.md written covering Phases 1-4 in
plain language plus the 0.4.2 audit rollup; the release tag is v0.4.2
(consumer version — core's internal 0.1.0 stays an implementation
detail, per the Phase 2 versioning decision).

**@require pinning (closes the Phase 1 "switch the URL to a release
tag once tags exist" trade-off):** the userscript's three @require
URLs and the README install URL now point at the v0.4.2 tag instead of
main. The pinning commit must land BEFORE the tag is created so the
tagged commit contains its own pinned URLs; the URLs only resolve once
the tag is pushed. Maintenance consequence, stated in the README and
the userscript header: every future release must bump the pinned tag
in @require and the install URL alongside @version — they no longer
auto-update from main.

live-verify's byte-identity check upgraded to match: it now parses ALL
@require URLs out of the userscript itself (so a future tag bump
cannot desync the check) and verifies each serves bytes identical to
the corresponding core/ file — 25 checks become 28.

## 2026-07-19 — v0.4.2 released; all three delivery paths verified from the released artifacts (Step 6)

Tag v0.4.2 pushed (commit 9de8ab6); GitHub release created with the
Web Store zip attached (desmos-var-tools-0.4.2-chrome.zip, sha256
34f99d87…, built by extension/build.js from a fresh `--branch v0.4.2`
clone — not from the working tree).

Verification, each path independent, live on real Desmos:
- (b) GITHUB CLONE: fresh clone at the tag; `git status` clean after a
  rebuild (committed dist byte-identical to what build.js produces);
  full harness suite run FROM the clone: 28/28, 12/12, 19/19 (/3d),
  36/36, 48/48, 12/12, 12/12 — 167/167.
- (a) WEB STORE ZIP: asset downloaded back from the GitHub release
  (not the local copy), unzipped clean, byte-identical to the tagged
  committed dist (diff -r), then loaded unpacked and driven through
  the full panel flow: ext 12/12, phase3 36/36, phase4 48/48,
  decouple 12/12.
- (c) USERSCRIPT: fetched from the tagged raw URL over the network,
  its three pinned @require URLs parsed from the metadata and fetched
  remotely, injected in @require order (what a manager does for
  @grant none) — full six-tab flow on /calculator plus a /3d surface
  rename: 15/15. Caveat disclosed: loader semantics simulated in the
  page MAIN world; not an actual Tampermonkey install (unit of risk
  there is the manager itself, not this script).
- Unit gate re-run green in the clone (71/71).

## 2026-07-19 — Web Store submission assets prepared (Step 7; submission is the maintainer's)

docs/webstore/: listing.md (short + long description, single-purpose
statement, permission justification — trivially "none requested" —
and a no-data-collected statement) and screenshot-1280x800.png (panel
open on a real projectile-motion graph mid-preview; taken in a fresh
signed-out headless profile and reviewed for personal content — none).
The extension was NOT submitted; dashboard steps are the maintainer's.
