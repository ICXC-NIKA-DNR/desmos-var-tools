// Live verification of the MV3 extension (extension/dist) on real Desmos:
// loads the unpacked extension into Chromium and drives the panel that the
// extension itself injects (MAIN world, declarative content script).
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const DIST = path.join(__dirname, '..', '..', 'extension', 'dist');
const SHOTS = __dirname;
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  — ' + detail : ''));
}

(async () => {
  const context = await chromium.launchPersistentContext(
    path.join(__dirname, 'ext-profile'), {
      executablePath: (process.env.DVT_CHROMIUM || require('os').homedir() + '/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
      headless: true,
      viewport: { width: 1280, height: 800 },
      args: [
        '--disable-extensions-except=' + DIST,
        '--load-extension=' + DIST,
      ],
    });
  const page = context.pages()[0] || await context.newPage();
  await page.goto('https://www.desmos.com/calculator', { waitUntil: 'domcontentloaded', timeout: 60000 });

  // Panel injected by the EXTENSION (no script injection from this harness).
  await page.waitForSelector('#dvt-open', { timeout: 60000 });
  check('extension: content script injected, pill present', true);
  check('extension: engine attached in MAIN world (window.DesmosVarTools)',
    await page.evaluate(() => typeof window.DesmosVarTools === 'object' &&
      typeof window.DesmosVarTools.renamePreview === 'function'));

  await page.evaluate(() => {
    window.Calc.setExpressions([
      { id: 'ex1', latex: 'l=2' },
      { id: 'ex2', latex: 'l_{h}=0.5' },
      { id: 'ex3', latex: 'f\\left(x\\right)=\\sin\\left(lx\\right)+l_{h}' },
      { id: 'ex4', latex: 'g\\left(x\\right)=\\log\\left(lx\\right)' },
      { id: 'th1', latex: '\\theta=1' },
      { id: 'th2', latex: '\\theta_{1}=2' },
    ]);
  });
  const latexOf = async (id) => page.evaluate((id) =>
    window.Calc.getState().expressions.list.find(e => e.id === id).latex, id);
  await page.evaluate(() => { window.confirm = () => true; }); // for warn dialogs

  // --- Panel flow: preview gate, apply, undo (l_h case) ---
  await page.click('#dvt-open');
  check('extension: Apply starts disabled', await page.$eval('#dvt-apply', b => b.disabled));
  await page.fill('#dvt-old', 'l_h');
  await page.fill('#dvt-new', 'l_{len}');
  check('extension: Apply still disabled after typing (preview gate)',
    await page.$eval('#dvt-apply', b => b.disabled));
  await page.click('#dvt-preview');
  check('extension: preview diff rendered',
    /l_\{len\}/.test(await page.$eval('#dvt-out', n => n.textContent)));
  check('extension: Apply enabled only after preview',
    !(await page.$eval('#dvt-apply', b => b.disabled)));
  await page.screenshot({ path: path.join(SHOTS, 'ext-shot1-preview.png') });
  await page.click('#dvt-apply');
  check('extension: apply hits both l_h spellings, l and \\log untouched',
    await latexOf('ex2') === 'l_{len}=0.5' &&
    (await latexOf('ex3')).includes('l_{len}') &&
    await latexOf('ex1') === 'l=2' &&
    (await latexOf('ex4')).includes('\\log'),
    await latexOf('ex3'));
  check('extension: Undo enabled after apply', !(await page.$eval('#dvt-undo', b => b.disabled)));
  await page.click('#dvt-undo');
  check('extension: Undo restores prior state',
    await latexOf('ex2') === 'l_{h}=0.5' && (await latexOf('ex3')).includes('l_{h}'));

  // --- Greek through the extension panel ---
  await page.fill('#dvt-old', '\\theta');
  await page.fill('#dvt-new', '\\phi');
  await page.click('#dvt-preview');
  await page.click('#dvt-apply');
  check('extension: greek rename, subscripted \\theta_{1} untouched',
    await latexOf('th1') === '\\phi=1' && await latexOf('th2') === '\\theta_{1}=2');
  await page.click('#dvt-undo');
  check('extension: greek undo restores', await latexOf('th1') === '\\theta=1');

  // --- No-op: preview shows nothing, Apply stays disabled ---
  await page.fill('#dvt-old', 'q');
  await page.fill('#dvt-new', 'z');
  await page.click('#dvt-preview');
  check('extension: no-op keeps Apply disabled with warning shown',
    (await page.$eval('#dvt-apply', b => b.disabled)) &&
    /was not found/.test(await page.$eval('#dvt-out', n => n.textContent)));
  await page.screenshot({ path: path.join(SHOTS, 'ext-shot2-noop.png') });

  await context.close();
  const fails = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - fails) + '/' + results.length + ' extension live checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
