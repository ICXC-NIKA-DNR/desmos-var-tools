// Live verification of regression decoupling on a REAL solved regression,
// through both panels (PANEL-SYNC rule).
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

async function drive(label, page) {
  await page.evaluate(() => {
    window.confirm = () => true;
    window.Calc.setBlank();
    window.Calc.setExpressions([
      { id: 'tbl', type: 'table', columns: [
        { latex: 'x_{1}', values: ['1', '2', '3', '4'] },
        { latex: 'y_{1}', values: ['2.1', '4.2', '5.9', '8.4'] } ] },
      { id: 'reg', latex: 'y_{1}\\sim mx_{1}+b' },
      { id: 'use', latex: 'f\\left(x\\right)=mx+b' },
    ]);
  });
  await page.waitForFunction(() => {
    const it = window.Calc.getState().expressions.list.find(e => e.id === 'reg');
    return it && it.regressionParameters && Object.keys(it.regressionParameters).length > 0;
  }, null, { timeout: 20000 });
  const origParams = await page.evaluate(() =>
    window.Calc.getState().expressions.list.find(e => e.id === 'reg').regressionParameters);

  await page.click('#dvt-open');
  await page.click('#dvt-tab-analyze');
  await page.click('#dvt-an-btn');
  const anText = await page.$eval('#dvt-an-out', n => n.textContent);
  check(label, 'regressions section lists the solved regression',
    /Regressions:/.test(anText) && /reg: y_\{1\}\\sim mx_\{1\}\+b/.test(anText),
    anText.slice(-100));
  await page.click('.dvt-reg-btn');
  const prevText = await page.$eval('#dvt-an-out', n => n.textContent);
  check(label, 'decouple preview: assignments + note + recovery caveat',
    /Will create:/.test(prevText) && /m=/.test(prevText) && /b=/.test(prevText) &&
    /Original becomes a note/.test(prevText) && /styling lost/.test(prevText),
    prevText.slice(0, 120));
  await page.click('#dvt-reg-apply');
  await page.waitForTimeout(800);
  const after = await page.evaluate(() => {
    const list = window.Calc.getState().expressions.list;
    const reg = list.find(e => e.id === 'reg');
    const assigns = list.filter(e => e.id && e.id.indexOf('dvt-regress') === 0)
      .map(e => e.latex);
    const an = window.Calc.expressionAnalysis;
    return {
      regType: reg.type, regText: reg.text || null, assigns,
      useError: an && an.use ? an.use.isError : 'n/a',
      assignErrors: Object.keys(an || {})
        .filter(k => k.indexOf('dvt-regress') === 0 && an[k].isError).length,
    };
  });
  check(label, 'regression converted to disabled note in place',
    after.regType === 'text' && /\[disabled regression\] y_\{1\}\\sim mx_\{1\}\+b/.test(after.regText),
    after.regText);
  check(label, 'assignments created with fitted values',
    after.assigns.length === 2 &&
    after.assigns[0] === 'm=' + String(origParams.m) &&
    after.assigns[1] === 'b=' + String(origParams.b),
    JSON.stringify(after.assigns));
  check(label, 'no errors: f(x)=mx+b uses the assignments cleanly',
    after.useError === false && after.assignErrors === 0,
    'useError=' + after.useError);
  await page.click('#dvt-tab-rename'); // shared Undo button lives here
  await page.click('#dvt-undo');
  await page.waitForTimeout(1500);
  const restored = await page.evaluate(() => {
    const list = window.Calc.getState().expressions.list;
    const reg = list.find(e => e.id === 'reg');
    return {
      type: reg.type || 'expression', latex: reg.latex,
      hasParams: !!(reg.regressionParameters && Object.keys(reg.regressionParameters).length),
      count: list.length,
    };
  });
  check(label, 'undo restores the live regression exactly',
    restored.type === 'expression' && restored.latex === 'y_{1}\\sim mx_{1}+b' &&
    restored.hasParams && restored.count === 3,
    JSON.stringify(restored));
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('https://www.desmos.com/calculator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.Calc, null, { timeout: 60000 });
  for (const f of ['rename-engine.js', 'analyze.js', 'macros.js'])
    await page.evaluate(fs.readFileSync(path.join(REPO, 'core', f), 'utf8'));
  await page.evaluate(fs.readFileSync(path.join(REPO, 'userscript', 'desmos-var-tools.user.js'), 'utf8')
    .replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/, ''));
  await page.waitForSelector('#dvt-open', { timeout: 15000 });
  await drive('userscript', page);
  await browser.close();

  const context = await chromium.launchPersistentContext(
    path.join(__dirname, 'ext-profile-dec'), {
      executablePath: CHROME, headless: true,
      viewport: { width: 1280, height: 800 },
      args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST],
    });
  const p2 = context.pages()[0] || await context.newPage();
  await p2.goto('https://www.desmos.com/calculator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p2.waitForSelector('#dvt-open', { timeout: 60000 });
  await drive('extension', p2);
  await p2.screenshot({ path: path.join(__dirname, 'dec-shot-extension.png') });
  await context.close();

  const fails = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - fails) + '/' + results.length + ' decouple live checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
