# Chrome Web Store listing copy — desmos-var-tools v0.4.2

Paste-ready text for the developer dashboard. The screenshot is
`screenshot-1280x800.png` in this directory (1280x800, taken on a real
graph in a fresh unsigned-in profile — checked for personal content).

---

## Short description (single line)

Rename variables in the Desmos graphing calculator — with exact
before/after preview, one-level undo, and dependency analysis.

---

## Longer description

Desmos has no built-in way to rename a variable. This extension adds a
small panel to desmos.com/calculator and desmos.com/3d that does it
safely.

Every rename is a dry run first: you see the exact before/after LaTeX
for each affected expression and confirm before anything is written to
the graph. Renames match complete identifiers only — renaming `l` never
touches `\log`, `l_h`, or the inside of other commands, and `l_h` /
`l_{h}` are correctly treated as the same variable, Greek letters
included. One-level Undo is built in, and Desmos's own Ctrl+Z keeps
working.

The panel's six views:

- Rename — preview-gated rename; if the new name is already taken you
  can "cascade" the existing variable out of the way first.
- Find — list every expression using a variable, click to jump.
- Analyze — unused variables, duplicate definitions, circular
  definitions (shown as concrete chains), a variable-map export, and
  regression decoupling: turn a solved regression's fitted parameters
  into plain assignments and disable the original.
- Folder — suffix-namespace every variable defined in a folder.
- Extract — turn a numeric literal (like 9.81) into a named constant
  everywhere it appears.
- Graph — an interactive dependency graph of your variables, cycles
  highlighted.

Everything runs locally in the page. The extension requests no
permissions, collects no data, and makes no network requests. It is
open source (MIT): https://github.com/ICXC-NIKA-DNR/desmos-var-tools

---

## Single-purpose statement

This extension has one purpose: editing and analyzing variable names
in graphs on the Desmos graphing calculator (desmos.com/calculator and
desmos.com/3d). It adds an in-page panel on those pages only, and all
functionality — rename with preview, find usages, dependency analysis,
folder namespacing, constant extraction — serves that single purpose.

---

## Permission justification

The extension requests no permissions (`"permissions": []`, no host
permissions, no storage, no background service worker). Its only
footprint is a declarative content script that runs on
`https://www.desmos.com/calculator*` and `https://www.desmos.com/3d*`,
where it reads and writes the graph state through Desmos's own public
page API (`Calc.getState` / `Calc.setState`) at the user's explicit
request.

---

## Data usage statement

This extension does not collect, store, or transmit any data. It has
no analytics, no remote code, no network requests, and no storage of
any kind; graph contents never leave the page. (Dashboard data-usage
checklist: nothing collected in any category.)
