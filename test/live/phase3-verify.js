// Phase 3 live verification on real desmos.com/calculator, driving the
// SAME scenario set through both panels: userscript-injected and
// extension-loaded (PANEL-SYNC both-panels rule).
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const REPO = path.resolve(__dirname, '..', '..');
const CHROME = (process.env.DVT_CHROMIUM || require('os').homedir() + '/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const DIST = path.join(REPO, 'extension', 'dist');
const results = [];
function check(label, name, ok, detail) {
  results.push({ ok });
  console.log((ok ? 'PASS' : 'FAIL') + '  [' + label + '] ' + name + (detail ? '  — ' + detail : ''));
}

async function drivePanel(label, page) {
  const latexOf = (id) => page.evaluate((id) => {
    const it = window.Calc.getState().expressions.list.find(e => e.id === id);
    return it ? it.latex : null;
  }, id);
  const seed = (exprs) => page.evaluate((exprs) => {
    window.Calc.setBlank();
    window.Calc.setExpressions(exprs);
  }, exprs);
  await page.evaluate(() => { window.confirm = () => true; });

  // --- tabs present ---
  await page.click('#dvt-open');
  const tabs = await page.$$eval('.dvt-tabs button', bs => bs.map(b => b.textContent));
  check(label, 'mode tabs render (6 as of Phase 4)', tabs.join(',') === 'Rename,Find,Analyze,Folder,Extract,Graph', tabs.join(','));

  // --- rename regression + drift fix ---
  await seed([
    { id: 'ex1', latex: 'l=2' },
    { id: 'ex2', latex: 'l_{h}=0.5' },
    { id: 'ex3', latex: 'f\\left(x\\right)=\\sin\\left(lx\\right)+l_{h}' },
  ]);
  await page.click('#dvt-tab-rename');
  await page.fill('#dvt-old', 'l_h');
  await page.fill('#dvt-new', 'l_{len}');
  await page.click('#dvt-preview');
  check(label, 'rename preview gate opens Apply',
    !(await page.$eval('#dvt-apply', b => b.disabled)));
  await page.click('#dvt-apply');
  check(label, 'rename applies', (await latexOf('ex3')).includes('l_{len}'));
  await page.click('#dvt-undo');
  check(label, 'global undo reverts rename', (await latexOf('ex3')).includes('l_{h}'));

  // Drift: preview, then edit the target expression, then apply.
  await page.fill('#dvt-old', 'l');
  await page.fill('#dvt-new', 'r');
  await page.click('#dvt-preview');
  await page.evaluate(() => window.Calc.setExpression({ id: 'ex1', latex: 'l=99' }));
  await page.click('#dvt-apply');
  const outText = await page.$eval('#dvt-out', n => n.textContent);
  check(label, 'drift check fires: stale preview refused',
    /Graph changed since preview/.test(outText), outText.slice(0, 60));
  check(label, 'drift: concurrent edit NOT clobbered', await latexOf('ex1') === 'l=99');

  // --- find + jump ---
  await page.click('#dvt-tab-find');
  await page.fill('#dvt-find-name', 'l');
  await page.click('#dvt-find-btn');
  const rows = await page.$$('#dvt-find-out .dvt-row');
  check(label, 'find lists usages', rows.length >= 1, rows.length + ' rows');
  await rows[0].click();
  const outlined = await page.evaluate(() =>
    !!document.querySelector('.dcg-expressionitem[expr-id]') &&
    [...document.querySelectorAll('.dcg-expressionitem')].some(n => n.style.outline !== ''));
  check(label, 'jump-to-usage highlights an expression node', outlined);

  // --- analyze: unused + conflicts ---
  await seed([
    { id: 'a1', latex: 'w=5' },            // unused
    { id: 'a2', latex: 'l=2' },
    { id: 'a3', latex: 'y=lx' },
    { id: 'a4', latex: 'a=1' },
    { id: 'a5', latex: 'a=2' },            // conflict with a4
    { id: 'a6', latex: 'b=a' },
  ]);
  await page.click('#dvt-tab-analyze');
  await page.click('#dvt-an-btn');
  const anText = await page.$eval('#dvt-an-out', n => n.textContent);
  check(label, 'unused flagged (w, b)', /⚠ w /.test(anText) && /⚠ b /.test(anText), anText.slice(0, 80));
  check(label, 'used variable not flagged', !/⚠ l /.test(anText));
  check(label, 'conflict flagged (a in a4, a5)', /⚠ a — defined in a4, a5/.test(anText));

  // --- folder namespacing ---
  await page.evaluate(() => {
    const s = window.Calc.getState();
    s.expressions.list = [
      { type: 'folder', id: 'fo1', title: 'artwork' },
      { type: 'expression', id: 'm1', folderId: 'fo1', latex: 'a=1' },
      { type: 'expression', id: 'm2', folderId: 'fo1', latex: 'l_{h}=2' },
      { type: 'expression', id: 'o1', latex: 'y=a+l_{h}x' },
    ];
    window.Calc.setState(s);
  });
  await page.click('#dvt-tab-folder'); // onShow repopulates the dropdown
  await page.selectOption('#dvt-fo-select', 'fo1');
  await page.fill('#dvt-fo-suffix', 'S');
  await page.click('#dvt-fo-preview');
  const foText = await page.$eval('#dvt-fo-out', n => n.textContent);
  check(label, 'folder preview lists mapping',
    // oldName is canonical (l_{h}) since the multi-char-subscript fix (0.4.2)
    /a → a_\{S\}/.test(foText) && /l_\{h\} → l_\{hS\}/.test(foText), foText.slice(0, 80));
  await page.click('#dvt-fo-apply');
  check(label, 'folder apply renames defs + outside refs',
    await latexOf('m1') === 'a_{S}=1' && await latexOf('o1') === 'y=a_{S}+l_{hS}x',
    await latexOf('o1'));
  await page.click('#dvt-fo-undo');
  check(label, 'folder undo reverts whole macro',
    await latexOf('m1') === 'a=1' && await latexOf('o1') === 'y=a+l_{h}x');

  // --- extract ---
  await seed([
    { id: 'x1', latex: 'm=9.81\\cdot3' },
    { id: 'x2', latex: 'k=9.81+x^{2}+19.81' },
  ]);
  await page.click('#dvt-tab-extract');
  await page.fill('#dvt-x-lit', '9.81');
  await page.fill('#dvt-x-name', 'g');
  await page.click('#dvt-x-preview');
  check(label, 'extract preview shows definition',
    /new: g=9\.81/.test(await page.$eval('#dvt-x-out', n => n.textContent)));
  await page.click('#dvt-x-apply');
  const defLatex = await page.evaluate(() => {
    const it = window.Calc.getState().expressions.list.find(e => e.id && e.id.indexOf('dvt-extract') === 0);
    return it ? it.latex : null;
  });
  check(label, 'extract inserts definition + replaces exact literals',
    defLatex === 'g=9.81' && await latexOf('x1') === 'm=g\\cdot3' &&
    await latexOf('x2') === 'k=g+x^{2}+19.81',
    await latexOf('x2'));
  await page.click('#dvt-x-undo');
  check(label, 'extract undo removes definition and restores',
    await latexOf('x1') === 'm=9.81\\cdot3' &&
    (await page.evaluate(() => window.Calc.getState().expressions.list.length)) === 2);

  // exponent default: extracting 2 must skip x^{2}
  await seed([{ id: 'x3', latex: 'y=x^{2}+2' }]);
  await page.fill('#dvt-x-lit', '2');
  await page.fill('#dvt-x-name', 'c');
  await page.click('#dvt-x-preview');
  const xt = await page.$eval('#dvt-x-out', n => n.textContent);
  check(label, 'exponent skipped by default', /y=x\^\{2\}\+c/.test(xt), xt.slice(0, 80));
}

(async () => {
  // ---- userscript panel ----
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('https://www.desmos.com/calculator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.Calc && typeof window.Calc.getState === 'function', null, { timeout: 60000 });
  for (const f of ['rename-engine.js', 'analyze.js', 'macros.js']) {
    await page.evaluate(fs.readFileSync(path.join(REPO, 'core', f), 'utf8'));
  }
  const us = fs.readFileSync(path.join(REPO, 'userscript', 'desmos-var-tools.user.js'), 'utf8')
    .replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/, '');
  await page.evaluate(us);
  await page.waitForSelector('#dvt-open', { timeout: 15000 });
  await drivePanel('userscript', page);
  await page.screenshot({ path: path.join(__dirname, 'p3-shot-userscript.png') });
  await browser.close();

  // ---- extension panel ----
  const context = await chromium.launchPersistentContext(
    path.join(__dirname, 'ext-profile-p3'), {
      executablePath: CHROME,
      headless: true,
      viewport: { width: 1280, height: 800 },
      args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST],
    });
  const p2 = context.pages()[0] || await context.newPage();
  await p2.goto('https://www.desmos.com/calculator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p2.waitForSelector('#dvt-open', { timeout: 60000 });
  await drivePanel('extension', p2);
  await p2.screenshot({ path: path.join(__dirname, 'p3-shot-extension.png') });
  await context.close();

  const fails = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - fails) + '/' + results.length + ' Phase 3 live checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
