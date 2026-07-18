# desmos-var-tools

MIT-licensed toolkit for editing variables in the Desmos Graphing Calculator.
Desmos has no built-in rename or find-and-replace for variables; these tools
add a safe, preview-first rename on top of `Calc.getState()` / `Calc.setState()`.

## Status

Phase 1 (in progress): shared rename engine + bookmarklet + userscript.
Phase 2 (planned): Chromium extension reusing the same engine.

Currently in design review — see [docs/dev-notes.md](docs/dev-notes.md).
No implementation has landed yet.

## Layout

- `core/` — pure-JS rename engine (no DOM/browser APIs, no build step), tested with `node:test`
- `bookmarklet/` — build script producing a single `javascript:` URI bookmarklet
- `userscript/` — Tampermonkey/Violentmonkey userscript with a small persistent panel
- `docs/dev-notes.md` — append-only design decision log

## License

MIT — see [LICENSE](LICENSE).
