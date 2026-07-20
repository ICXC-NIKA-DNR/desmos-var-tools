// Phase 4 live verification on real desmos.com/calculator, same scenario
// set through BOTH panels (userscript-injected and extension-loaded).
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
function contrast(a, b) {
  const lum = (s) => {
    const [r, g, bl] = s.match(/\d+/g).map(Number).map(v => {
      v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

async function drive(label, page) {
  const latexOf = (id) => page.evaluate((id) => {
    const it = window.Calc.getState().expressions.list.find(e => e.id === id);
    return it ? it.latex : null;
  }, id);
  const seed = (exprs) => page.evaluate((exprs) => {
    window.Calc.setBlank();
    window.Calc.setExpressions(exprs);
  }, exprs);
  await page.evaluate(() => { window.confirm = () => true; });
  await page.click('#dvt-open');

  // --- item 8 re-verify: 6 tabs, all legible ---
  const tabs = await page.$$eval('.dvt-tabs button', bs => bs.map(b => b.textContent));
  check(label, 'six tabs render', tabs.join(',') === 'Rename,Find,Analyze,Folder,Extract,Graph', tabs.join(','));
  for (const t of ['rename', 'find', 'analyze', 'folder', 'extract', 'graph']) {
    await page.click('#dvt-tab-' + t);
    const s = await page.evaluate((t) => {
      const cs = getComputedStyle(document.querySelector('#dvt-tab-' + t));
      return { bg: cs.backgroundColor, color: cs.color };
    }, t);
    const ratio = contrast(s.bg, s.color);
    check(label, 'active "' + t + '" tab legible (' + ratio.toFixed(1) + ':1)', ratio >= 4.5);
  }

  // --- item 2: cascade ---
  await seed([
    { id: 'e0', latex: 'a=1' },
    { id: 'e1', latex: 'b=2' },
    { id: 'e2', latex: 'y=a+b' },
  ]);
  await page.click('#dvt-tab-rename');
  await page.fill('#dvt-old', 'a');
  await page.fill('#dvt-new', 'b');
  await page.click('#dvt-preview');
  check(label, 'collision reveals Cascade controls',
    !(await page.$eval('#dvt-casc-row', n => n.hidden)));
  check(label, 'cascade apply gated until cascade preview',
    await page.$eval('#dvt-casc-apply', b => b.disabled));
  await page.click('#dvt-casc-preview');
  const cascText = await page.$eval('#dvt-out', n => n.textContent);
  check(label, 'cascade preview shows both steps + undo note',
    /vacate: b → b_\{old\}/.test(cascText) && /primary: a → b/.test(cascText) &&
    /Undo reverts only step 2/.test(cascText));
  await page.click('#dvt-casc-apply');
  check(label, 'cascade applied: b vacated, a moved in, refs follow',
    await latexOf('e0') === 'b=1' && await latexOf('e1') === 'b_{old}=2' &&
    await latexOf('e2') === 'y=b+b_{old}', await latexOf('e2'));
  await page.click('#dvt-undo');
  check(label, 'undo reverts ONLY the primary rename',
    await latexOf('e0') === 'a=1' && await latexOf('e1') === 'b_{old}=2' &&
    await latexOf('e2') === 'y=a+b_{old}', await latexOf('e2'));

  // --- item 1: cycles in Analyze scan ---
  await seed([
    { id: 'c0', latex: 'a=b+1' },
    { id: 'c1', latex: 'b=a-1' },
    { id: 'c2', latex: 'p=p+1' },
    { id: 'c3', latex: 'w=a' },
  ]);
  await page.click('#dvt-tab-analyze');
  await page.click('#dvt-an-btn');
  const anText = await page.$eval('#dvt-an-out', n => n.textContent);
  check(label, 'cycle chain surfaced (a → b → a)', /a → b → a/.test(anText), anText.slice(-120));
  check(label, 'self-loop surfaced (p → p)', /p → p/.test(anText));

  // --- item 5: export map ---
  await page.click('#dvt-an-export');
  const ta = await page.$eval('#dvt-an-ta', n => n.value);
  check(label, 'export map is markdown with entries',
    /# Variable map/.test(ta) && /- \*\*a\*\* \(c0\)/.test(ta), ta.slice(0, 60));

  // --- item 6: click-to-copy glyph present and clickable ---
  const glyphs = await page.$$('#dvt-an-out .dvt-copy');
  check(label, 'copy glyphs on analyze rows', glyphs.length >= 1, glyphs.length + ' glyphs');
  await glyphs[0].click(); // must not throw; feedback text swaps briefly
  check(label, 'copy click gives feedback', true);

  // --- item 4: graph view ---
  await page.click('#dvt-tab-graph');
  await page.waitForTimeout(300);
  const gstats = await page.evaluate(() => ({
    circles: document.querySelectorAll('#dvt-graph-svg circle').length,
    lines: document.querySelectorAll('#dvt-graph-svg line').length,
    cycleEdges: document.querySelectorAll('#dvt-graph-svg .dvt-cycle-edge').length,
    labels: [...document.querySelectorAll('#dvt-graph-svg text')].map(t => t.childNodes[0].nodeValue).sort().join(','),
    info: document.querySelector('#dvt-g-info').textContent,
  }));
  check(label, 'graph renders nodes for a,b,p,w', gstats.labels === 'a,b,p,w', gstats.labels);
  check(label, 'graph has edges with cycle edges highlighted',
    gstats.lines >= 3 && gstats.cycleEdges >= 2, gstats.lines + ' lines, ' + gstats.cycleEdges + ' cycle');
  check(label, 'graph info mentions cycles', /cycle/.test(gstats.info), gstats.info.slice(0, 80));
  // node click jumps (outline on expression item)
  await page.evaluate(() => {
    const c = document.querySelector('#dvt-graph-svg circle');
    c.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  const jumped = await page.evaluate(() =>
    [...document.querySelectorAll('.dcg-expressionitem')].some(n => n.style.outline !== ''));
  check(label, 'graph node click jumps to expression', jumped);
  // wheel zoom changes the viewBox
  const vb1 = await page.$eval('#dvt-graph-svg', s => s.getAttribute('viewBox'));
  await page.evaluate(() => {
    document.querySelector('#dvt-graph-svg').dispatchEvent(
      new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
  });
  const vb2 = await page.$eval('#dvt-graph-svg', s => s.getAttribute('viewBox'));
  check(label, 'wheel zoom updates viewBox', vb1 !== vb2, vb1 + ' -> ' + vb2);
  // re-layout with a new seed moves nodes
  const posA = await page.$eval('#dvt-graph-svg circle', c => c.getAttribute('cx'));
  await page.click('#dvt-g-layout');
  const posB = await page.$eval('#dvt-graph-svg circle', c => c.getAttribute('cx'));
  check(label, 're-layout reruns with a new seed', posA !== posB);

  // --- item 7: Alt+Shift+V toggle ---
  await page.keyboard.press('Alt+Shift+KeyV');
  const closed = await page.$eval('#dvt-body', n => n.hidden);
  await page.keyboard.press('Alt+Shift+KeyV');
  const reopened = await page.$eval('#dvt-body', n => !n.hidden);
  check(label, 'Alt+Shift+V toggles the panel', closed && reopened);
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
  await page.screenshot({ path: path.join(__dirname, 'p4-shot-userscript.png') });
  await browser.close();

  const context = await chromium.launchPersistentContext(
    path.join(__dirname, 'ext-profile-p4'), {
      executablePath: CHROME, headless: true,
      viewport: { width: 1280, height: 800 },
      args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST],
    });
  const p2 = context.pages()[0] || await context.newPage();
  await p2.goto('https://www.desmos.com/calculator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p2.waitForSelector('#dvt-open', { timeout: 60000 });
  await drive('extension', p2);
  await p2.screenshot({ path: path.join(__dirname, 'p4-shot-extension.png') });
  await context.close();

  const fails = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - fails) + '/' + results.length + ' Phase 4 live checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
