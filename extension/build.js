#!/usr/bin/env node
// Builds extension/dist/ — the loadable/pack-able MV3 extension.
//
// The engine is bundled at build time (no @require, no network, no
// version-pinning gap): dist/rename-engine.js is a verbatim copy of
// core/rename-engine.js. manifest.json's version field is the
// extension's own source of truth (bumped manually per release,
// decoupled from core's VERSION — consumer releases can ship without
// engine changes).
//
// Refuses to package if:
//  - the copied engine is not byte-identical to core/rename-engine.js, or
//  - the PANEL-SYNC blocks in userscript/desmos-var-tools.user.js and
//    extension/panel.js differ (the kept-in-sync requirement; see
//    docs/dev-notes.md).
//
// Run: node extension/build.js   Install: load unpacked -> extension/dist
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(__dirname, 'dist');

function panelSyncBlock(file) {
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(
    /^[ \t]*\/\/ === PANEL-SYNC:BEGIN ===\n([\s\S]*?)^[ \t]*\/\/ === PANEL-SYNC:END ===\n/m);
  if (!m) throw new Error('PANEL-SYNC tags not found in ' + file);
  return m[1];
}

const usBlock = panelSyncBlock(
  path.join(ROOT, 'userscript', 'desmos-var-tools.user.js'));
const extBlock = panelSyncBlock(path.join(__dirname, 'panel.js'));
if (usBlock !== extBlock) {
  console.error('PANEL-SYNC blocks differ between userscript and extension.');
  console.error('Both blocks must change together in the same commit; refusing to build.');
  process.exit(1);
}

// Core modules bundled verbatim; each is byte-checked after copy.
const CORE_FILES = ['rename-engine.js', 'analyze.js', 'macros.js'];

fs.mkdirSync(DIST, { recursive: true });
const coreSources = {};
CORE_FILES.forEach((f) => {
  coreSources[f] = fs.readFileSync(path.join(ROOT, 'core', f), 'utf8');
  fs.writeFileSync(path.join(DIST, f), coreSources[f]);
});
fs.copyFileSync(path.join(__dirname, 'panel.js'), path.join(DIST, 'panel.js'));

// Icons: only the sized PNGs the manifest references ship in dist/ (the
// large source artwork stays in extension/icons/ but out of the package).
const ICON_FILES = ['icon16.png', 'icon48.png', 'icon128.png'];
fs.mkdirSync(path.join(DIST, 'icons'), { recursive: true });
ICON_FILES.forEach((f) => {
  fs.copyFileSync(path.join(__dirname, 'icons', f), path.join(DIST, 'icons', f));
});

const manifest = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
  throw new Error('bad version in extension/manifest.json: ' + manifest.version);
}
fs.writeFileSync(path.join(DIST, 'manifest.json'),
  JSON.stringify(manifest, null, 2) + '\n');

// Post-copy verification: what will ship must equal core, byte for byte.
CORE_FILES.forEach((f) => {
  const shipped = fs.readFileSync(path.join(DIST, f), 'utf8');
  if (shipped !== coreSources[f]) {
    console.error('dist/' + f + ' does not match core/; refusing.');
    process.exit(1);
  }
});

console.log('Built extension/dist (version ' + manifest.version +
  ', core modules byte-identical to core/, PANEL-SYNC blocks identical)');
