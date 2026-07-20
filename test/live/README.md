# Live verification harnesses

These are the end-to-end checks that produce the "verified live on real
Desmos" numbers cited in [docs/dev-notes.md](../../docs/dev-notes.md). They
drive the **actual** bookmarklet payload, the **actual** userscript body, and
the **actual** loaded extension against a live `desmos.com` page — not mocks.

Unlike the unit suites (`node --test core/*.test.js`, zero dependencies),
these require a browser and network. Note that a bare `node --test` at the
repo root DOES run them too — Node's default test discovery includes every
file under a directory named `test/`, regardless of the `-verify.js`
naming — so use `node --test core/*.test.js` when you want only the
offline unit gate.

## Harnesses

| File | What it covers | Checks |
|------|----------------|--------|
| `live-verify.js` | Bookmarklet + userscript panel on `/calculator` (Latin/Greek/collision/no-op/undo, byte-identity of every `@require` URL parsed from the userscript) | 28 |
| `ext-verify.js` | Loaded extension on `/calculator` (preview gate, rename/undo, no-op) | 12 |
| `verify-3d.js` | All three consumers on `/3d` (surface/table/point tuple, Greek) | 19 |
| `phase3-verify.js` | Both panels: five-view tabs, drift refusal, find/jump, analyze, folder, extract | 36 |
| `phase4-verify.js` | Both panels: 6-tab legibility, cascade, cycles, export, copy, graph, Alt+Shift+V | 48 |
| `decouple-verify.js` | Both panels: regression decouple on a really-solved regression | 12 |
| `tabfix-verify.js` | Both panels: active-tab contrast ≥4.5:1, active≠disabled | 12 |

## Running

```sh
cd test/live
npm install                 # installs playwright-core (browser not bundled)
DVT_CHROMIUM=/path/to/chrome node phase4-verify.js
```

Each script exits non-zero if any check fails and prints a PASS/FAIL line per
check. Rebuild `extension/dist` (`node extension/build.js`) before the
extension-loading harnesses if core or the panel changed.

## Harness technique (how these work)

- **Driver:** [`playwright-core`](https://www.npmjs.com/package/playwright-core)
  — `-core` because it does **not** bundle a browser; you point it at an
  existing Chromium/Chrome via `executablePath`. Set `DVT_CHROMIUM` to your
  binary (these were developed against a Playwright-cached Chromium at
  `~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome`). The path
  defaults to that location if `DVT_CHROMIUM` is unset.
- **Chrome vs Brave:** the extension-loading harnesses work against a stock
  Chromium **and** the Brave binary (`/opt/brave.com/brave/brave`) unchanged —
  set `DVT_CHROMIUM` accordingly. Brave was used to reproduce a real
  load-unpacked issue.
- **Extension runs:** `chromium.launchPersistentContext(profileDir, { args:
  ['--disable-extensions-except=<dist>', '--load-extension=<dist>'] })`. A
  headless persistent context is required — `--load-extension` is ignored by
  the default ephemeral context. The harnesses point `<dist>` at
  `../../extension/dist`, so build it first.
- **Userscript/bookmarklet runs:** a plain `chromium.launch`, then the core
  modules and the script body are injected with `page.evaluate(fileContents)`
  (the userscript's metadata block is stripped first). This mirrors what
  `@require` / the bookmarklet loader would do in the page's MAIN world.
- **State setup/reset:** `Calc.setBlank()` clears the graph between scenarios;
  `Calc.setExpressions([...])` / `Calc.setState(...)` seed fixtures. Regression
  fixtures wait on `Calc.getState()` exposing `regressionParameters` before
  asserting (the solve is async).
- **Error assertions:** `Calc.expressionAnalysis[id].isError` is Desmos's own
  per-expression error signal — used to prove, e.g., that a decoupled
  regression leaves dependent expressions error-free.
- **Paths:** the repo root is derived from `__dirname` (`../..`), so the
  scripts run from a clone anywhere. Screenshots and throwaway browser
  profiles are written next to the scripts and are gitignored.

## Note on flakiness

These hit the live production `desmos.com`. They depend on Desmos's page
booting (`window.Calc`) and, for jump-to-usage, on Desmos's **undocumented**
expression-list DOM (`.dcg-expressionitem[expr-id]`). A Desmos redesign can
change that DOM; jump-to-usage degrades to a silent no-op rather than
throwing, but its harness assertions would start failing — that is the
intended early-warning signal, not a harness bug.
