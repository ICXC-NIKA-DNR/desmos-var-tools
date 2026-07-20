// Live verification of desmos-var-tools against the real Desmos calculator,
// driven headlessly via playwright-core + cached Chromium.
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const REPO = path.resolve(__dirname, '..', '..');
const SHOTS = __dirname;
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  — ' + detail : ''));
}

(async () => {
  const browser = await chromium.launch({
    executablePath: (process.env.DVT_CHROMIUM || require('os').homedir() + '/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('https://www.desmos.com/calculator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.Calc && typeof window.Calc.getState === 'function', null, { timeout: 60000 });
  check('page: Calc available on live desmos.com/calculator', true);

  // Seed the l / l_h real-world test case, plus \log and theta.
  await page.evaluate(() => {
    window.Calc.setExpressions([
      { id: 'ex1', latex: 'l=2' },
      { id: 'ex2', latex: 'l_{h}=0.5' },
      { id: 'ex3', latex: 'f\\left(x\\right)=\\sin\\left(lx\\right)+l_{h}' },
      { id: 'ex4', latex: 'g\\left(x\\right)=\\log\\left(lx\\right)' },
      { id: 'ex5', latex: '\\theta_{1}=1' },
    ]);
  });
  const latexOf = async (id) => page.evaluate((id) =>
    window.Calc.getState().expressions.list.find(e => e.id === id).latex, id);

  // Dialog stubs: queue of prompt answers, scripted confirm, alert log.
  const installStubs = (promptAnswers, confirmAnswer) => page.evaluate(({ promptAnswers, confirmAnswer }) => {
    window.__dlg = { alerts: [], confirms: [], p: 0 };
    window.prompt = () => promptAnswers[window.__dlg.p++];
    window.confirm = (m) => { window.__dlg.confirms.push(m); return confirmAnswer; };
    window.alert = (m) => { window.__dlg.alerts.push(m); };
  }, { promptAnswers, confirmAnswer });
  const dlg = () => page.evaluate(() => window.__dlg);

  const uri = fs.readFileSync(path.join(REPO, 'bookmarklet', 'bookmarklet.min.js'), 'utf8').trim();
  const payload = decodeURIComponent(uri.slice('javascript:'.length));

  // --- 1. Bookmarklet happy path: rename l -> r on the live graph ---
  await installStubs(['l', 'r'], true);
  await page.evaluate(payload);
  let d = await dlg();
  check('bookmarklet: preview confirm shown before write',
    d.confirms.length === 1 && /Preview/.test(d.confirms[0]));
  check('bookmarklet: l=2 renamed', await latexOf('ex1') === 'r=2');
  check('bookmarklet: l_h untouched', await latexOf('ex2') === 'l_{h}=0.5');
  check('bookmarklet: sin/l_h expr correct',
    await latexOf('ex3') === 'f\\left(x\\right)=\\sin\\left(rx\\right)+l_{h}',
    await latexOf('ex3'));
  check('bookmarklet: \\log survives, arg renamed',
    await latexOf('ex4') === 'g\\left(x\\right)=\\log\\left(rx\\right)',
    await latexOf('ex4'));
  await page.screenshot({ path: path.join(SHOTS, 'shot1-after-rename.png') });

  // --- 2. Bookmarklet undo: run again, type "undo" ---
  await installStubs(['undo'], true);
  await page.evaluate(payload);
  check('bookmarklet: undo restores l', await latexOf('ex1') === 'l=2');
  check('bookmarklet: undo restores sin expr',
    await latexOf('ex3') === 'f\\left(x\\right)=\\sin\\left(lx\\right)+l_{h}');

  // --- 3. Bookmarklet no-op: zero matches, no state write, warning shown ---
  const stateBefore = await page.evaluate(() => JSON.stringify(window.Calc.getState().expressions.list.map(e => e.latex)));
  await installStubs(['q', 'z'], true);
  await page.evaluate(payload);
  d = await dlg();
  const stateAfter = await page.evaluate(() => JSON.stringify(window.Calc.getState().expressions.list.map(e => e.latex)));
  check('bookmarklet: no-op leaves state untouched', stateBefore === stateAfter);
  check('bookmarklet: no-op surfaces not-found warning',
    d.alerts.length === 1 && /was not found/.test(d.alerts[0]), d.alerts[0]);

  // --- 4. Collision warning: rename l -> l_h (l_h exists) ---
  await installStubs(['l', 'l_h'], false); // cancel at confirm
  await page.evaluate(payload);
  d = await dlg();
  check('bookmarklet: collision warning repeated in confirm',
    /WARNINGS:/.test(d.confirms[0]) && /already in use/.test(d.confirms[0]));
  check('bookmarklet: cancel writes nothing', await latexOf('ex1') === 'l=2');

  // --- 4b. Greek base: rename \theta on a live graph with \theta,
  // \theta_{1} and \theta_1 — only bare \theta may change ---
  await page.evaluate(() => {
    window.Calc.setExpressions([
      { id: 'g1', latex: '\\theta=1' },
      { id: 'g2', latex: '\\theta_{1}=2' },
      { id: 'g3', latex: 'h\\left(x\\right)=\\sin\\left(\\theta x\\right)+\\theta_{1}' },
      { id: 'g4', latex: 'p=\\theta_1+\\theta' },
    ]);
  });
  const g4Before = await latexOf('g4'); // Desmos may normalize \theta_1 itself
  await installStubs(['\\theta', '\\phi'], true);
  await page.evaluate(payload);
  check('greek: bare \\theta renamed', await latexOf('g1') === '\\phi=1');
  check('greek: \\theta_{1} untouched', await latexOf('g2') === '\\theta_{1}=2');
  check('greek: sin arg renamed, subscripted term survives',
    await latexOf('g3') === 'h\\left(x\\right)=\\sin\\left(\\phi x\\right)+\\theta_{1}',
    await latexOf('g3'));
  const g4After = await latexOf('g4');
  check('greek: unbraced \\theta_1 spelling survives, bare \\theta renamed',
    /\\theta_(1|\{1\})/.test(g4After) && g4After.includes('\\phi') &&
    !/\\theta(?!_)/.test(g4After),
    g4Before + '  =>  ' + g4After);
  await installStubs(['undo'], true);
  await page.evaluate(payload);
  check('greek: undo restores all theta expressions',
    await latexOf('g1') === '\\theta=1' && await latexOf('g4') === g4Before);
  await page.evaluate(() => window.Calc.removeExpressions(
    [{ id: 'g1' }, { id: 'g2' }, { id: 'g3' }, { id: 'g4' }]));

  // --- 5. Every @require URL (parsed from the userscript itself, so a
  // tag bump can't desync this check) serves bytes identical to the
  // matching local core file ---
  const usSrc = fs.readFileSync(path.join(REPO, 'userscript', 'desmos-var-tools.user.js'), 'utf8');
  const requireUrls = [...usSrc.matchAll(/^\/\/ @require\s+(\S+)$/gm)].map(m => m[1]);
  check('userscript: three @require URLs declared', requireUrls.length === 3,
    requireUrls.join(' '));
  let local = null; // rename-engine source, reused for injection below
  for (const url of requireUrls) {
    const fname = url.split('/').pop();
    const remote = await page.evaluate(async (u) => (await fetch(u)).text(), url);
    const localFile = fs.readFileSync(path.join(REPO, 'core', fname), 'utf8');
    if (fname === 'rename-engine.js') local = localFile;
    check('userscript: @require ' + fname + ' live and identical to local core',
      remote === localFile, url);
  }

  // --- 6. Userscript panel: inject engine + script body, drive the UI ---
  const us = fs.readFileSync(path.join(REPO, 'userscript', 'desmos-var-tools.user.js'), 'utf8')
    .replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/, '');
  await page.evaluate(local); // what @require would have loaded
  for (const cf of ['analyze.js', 'macros.js']) {
    await page.evaluate(fs.readFileSync(path.join(REPO, 'core', cf), 'utf8'));
  }
  await page.evaluate(us);
  await page.waitForSelector('#dvt-open', { timeout: 15000 });
  await page.screenshot({ path: path.join(SHOTS, 'shot2-pill-collapsed.png') });
  await page.click('#dvt-open');
  check('userscript: panel opens, Apply starts disabled',
    await page.$eval('#dvt-apply', b => b.disabled));
  await page.fill('#dvt-old', 'l_h');
  await page.fill('#dvt-new', 'l_{len}');
  check('userscript: Apply still disabled after typing (preview gate)',
    await page.$eval('#dvt-apply', b => b.disabled));
  await page.click('#dvt-preview');
  const diffText = await page.$eval('#dvt-out', n => n.textContent);
  check('userscript: preview shows diff', /l_\{len\}/.test(diffText), diffText.slice(0, 80));
  check('userscript: Apply enabled only after preview',
    !(await page.$eval('#dvt-apply', b => b.disabled)));
  await page.screenshot({ path: path.join(SHOTS, 'shot3-panel-preview.png') });
  await installStubs([], true); // confirm=true for any warning dialog
  await page.click('#dvt-apply');
  check('userscript: apply renames l_h across graph',
    await latexOf('ex2') === 'l_{len}=0.5' &&
    (await latexOf('ex3')).includes('l_{len}'), await latexOf('ex3'));
  check('userscript: Undo enabled after apply',
    !(await page.$eval('#dvt-undo', b => b.disabled)));
  await page.click('#dvt-undo');
  check('userscript: Undo restores prior state',
    await latexOf('ex2') === 'l_{h}=0.5' &&
    (await latexOf('ex3')).includes('l_{h}'));
  await page.screenshot({ path: path.join(SHOTS, 'shot4-after-undo.png') });

  await browser.close();
  const fails = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - fails) + '/' + results.length + ' live checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
