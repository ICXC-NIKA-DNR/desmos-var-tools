// Live verification on the real desmos.com/3d calculator: bookmarklet
// payload, userscript panel body, and the unpacked extension (new /3d
// match pattern) — Latin, Greek, collision, no-op, undo.
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const REPO = path.resolve(__dirname, '..', '..');
const CHROME = (process.env.DVT_CHROMIUM || require('os').homedir() + '/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const DIST = path.join(REPO, 'extension', 'dist');
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  — ' + detail : ''));
}

const SEED = [
  { id: 'ex1', latex: 'l=2' },
  { id: 'ex2', latex: 'l_{h}=0.5' },
  { id: 'ex3', latex: 'z=\\sin\\left(lx\\right)+l_{h}y' },
  { id: 'ex4', latex: '\\theta=1' },
  { id: 'ex5', latex: '\\theta_{1}=2' },
  { id: 'ex6', latex: '\\left(l,l_{h},\\theta_{1}\\right)' },
];

async function seed(page) {
  await page.evaluate((exprs) => {
    window.Calc.setExpressions(exprs);
    window.Calc.setExpression({ id: 't1', type: 'table', columns: [{ latex: 'x_{1}', values: ['1', '2'] }, { latex: 'l', values: ['3', '4'] }] });
  }, SEED);
}
const latexOf = (page, id) => page.evaluate((id) => {
  const it = window.Calc.getState().expressions.list.find(e => e.id === id);
  return it.latex !== undefined ? it.latex : it.columns.map(c => c.latex).join('|');
}, id);

(async () => {
  // ---------- Part 1: bookmarklet + userscript body on /3d ----------
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('https://www.desmos.com/3d', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.Calc && typeof window.Calc.getState === 'function', null, { timeout: 60000 });
  await seed(page);

  const installStubs = (promptAnswers, confirmAnswer) => page.evaluate(({ promptAnswers, confirmAnswer }) => {
    window.__dlg = { alerts: [], confirms: [], p: 0 };
    window.prompt = () => promptAnswers[window.__dlg.p++];
    window.confirm = (m) => { window.__dlg.confirms.push(m); return confirmAnswer; };
    window.alert = (m) => { window.__dlg.alerts.push(m); };
  }, { promptAnswers, confirmAnswer });
  const dlg = () => page.evaluate(() => window.__dlg);
  const uri = fs.readFileSync(path.join(REPO, 'bookmarklet', 'bookmarklet.min.js'), 'utf8').trim();
  const payload = decodeURIComponent(uri.slice('javascript:'.length));

  // Latin: l -> r, surface + l_h + table
  await installStubs(['l', 'r'], true);
  await page.evaluate(payload);
  check('3d bookmarklet: slider renamed', await latexOf(page, 'ex1') === 'r=2');
  check('3d bookmarklet: surface arg renamed, l_h untouched',
    await latexOf(page, 'ex3') === 'z=\\sin\\left(rx\\right)+l_{h}y', await latexOf(page, 'ex3'));
  check('3d bookmarklet: point tuple correct',
    await latexOf(page, 'ex6') === '\\left(r,l_{h},\\theta_{1}\\right)');
  check('3d bookmarklet: table column renamed', await latexOf(page, 't1') === 'x_{1}|r');
  // Undo
  await installStubs(['undo'], true);
  await page.evaluate(payload);
  check('3d bookmarklet: undo restores all',
    await latexOf(page, 'ex1') === 'l=2' &&
    await latexOf(page, 'ex3') === 'z=\\sin\\left(lx\\right)+l_{h}y' &&
    await latexOf(page, 't1') === 'x_{1}|l');
  // Greek
  await installStubs(['\\theta', '\\phi'], true);
  await page.evaluate(payload);
  check('3d bookmarklet: greek renamed, \\theta_{1} untouched',
    await latexOf(page, 'ex4') === '\\phi=1' && await latexOf(page, 'ex5') === '\\theta_{1}=2');
  await installStubs(['undo'], true);
  await page.evaluate(payload);
  check('3d bookmarklet: greek undo', await latexOf(page, 'ex4') === '\\theta=1');
  // Collision (l -> l_h), cancel
  await installStubs(['l', 'l_h'], false);
  await page.evaluate(payload);
  let d = await dlg();
  check('3d bookmarklet: collision warning repeated in confirm',
    /WARNINGS:/.test(d.confirms[0]) && /already in use/.test(d.confirms[0]));
  check('3d bookmarklet: cancel writes nothing', await latexOf(page, 'ex1') === 'l=2');
  // No-op
  const before = await page.evaluate(() => JSON.stringify(window.Calc.getState().expressions.list));
  await installStubs(['q', 'zz'], true);
  await page.evaluate(payload);
  d = await dlg();
  const after = await page.evaluate(() => JSON.stringify(window.Calc.getState().expressions.list));
  check('3d bookmarklet: no-op untouched + warning',
    before === after && /nothing to change/.test(d.alerts[0]));

  // Userscript panel body on /3d
  const local = fs.readFileSync(path.join(REPO, 'core', 'rename-engine.js'), 'utf8');
  const us = fs.readFileSync(path.join(REPO, 'userscript', 'desmos-var-tools.user.js'), 'utf8')
    .replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/, '');
  await page.evaluate(local);
  for (const cf of ['analyze.js', 'macros.js']) {
    await page.evaluate(fs.readFileSync(path.join(REPO, 'core', cf), 'utf8'));
  }
  await page.evaluate(us);
  await page.waitForSelector('#dvt-open', { timeout: 15000 });
  await page.click('#dvt-open');
  await page.fill('#dvt-old', 'l_h');
  await page.fill('#dvt-new', 'l_{len}');
  check('3d userscript: preview gate holds', await page.$eval('#dvt-apply', b => b.disabled));
  await page.click('#dvt-preview');
  check('3d userscript: Apply enabled after preview', !(await page.$eval('#dvt-apply', b => b.disabled)));
  await installStubs([], true);
  await page.click('#dvt-apply');
  check('3d userscript: surface l_h renamed',
    (await latexOf(page, 'ex3')).includes('l_{len}'), await latexOf(page, 'ex3'));
  await page.click('#dvt-undo');
  check('3d userscript: undo restores surface',
    await latexOf(page, 'ex3') === 'z=\\sin\\left(lx\\right)+l_{h}y');
  await page.screenshot({ path: path.join(__dirname, '3d-shot1-userscript.png') });
  await browser.close();

  // ---------- Part 2: extension (new /3d match) ----------
  const context = await chromium.launchPersistentContext(
    path.join(__dirname, 'ext-profile-3d'), {
      executablePath: CHROME,
      headless: true,
      viewport: { width: 1280, height: 800 },
      args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST],
    });
  const p2 = context.pages()[0] || await context.newPage();
  await p2.goto('https://www.desmos.com/3d', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p2.waitForSelector('#dvt-open', { timeout: 60000 });
  check('3d extension: /3d match pattern injects, pill present', true);
  check('3d extension: engine in MAIN world',
    await p2.evaluate(() => typeof window.DesmosVarTools === 'object'));
  await seed(p2);
  await p2.evaluate(() => { window.confirm = () => true; });
  await p2.click('#dvt-open');
  await p2.fill('#dvt-old', 'l');
  await p2.fill('#dvt-new', 'r');
  await p2.click('#dvt-preview');
  check('3d extension: preview lists 4 changes',
    /4 change/.test(await p2.$eval('#dvt-out', n => n.textContent)),
    (await p2.$eval('#dvt-out', n => n.textContent)).slice(0, 60));
  await p2.click('#dvt-apply');
  check('3d extension: surface renamed via panel',
    await latexOf(p2, 'ex3') === 'z=\\sin\\left(rx\\right)+l_{h}y');
  await p2.screenshot({ path: path.join(__dirname, '3d-shot2-extension.png') });
  await p2.click('#dvt-undo');
  check('3d extension: undo restores', await latexOf(p2, 'ex3') === 'z=\\sin\\left(lx\\right)+l_{h}y');
  await context.close();

  const fails = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - fails) + '/' + results.length + ' 3D live checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
