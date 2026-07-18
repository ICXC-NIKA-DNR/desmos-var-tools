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
