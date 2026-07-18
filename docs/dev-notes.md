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
