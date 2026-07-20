'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const REPO = path.resolve(__dirname, '..', '..');
const CHROME = (process.env.DVT_CHROMIUM || require('os').homedir() + '/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');
const DIST = path.join(REPO, 'extension', 'dist');
const TABS = ['rename', 'find', 'analyze', 'folder', 'extract'];
const results = [];
function check(label, name, ok, detail) {
  results.push({ ok });
  console.log((ok ? 'PASS' : 'FAIL') + '  [' + label + '] ' + name + (detail ? '  — ' + detail : ''));
}

// crude relative-luminance contrast between two rgb() strings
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

async function driveTabs(label, page) {
  await page.click('#dvt-open');
  for (const t of TABS) {
    await page.click('#dvt-tab-' + t);
    const s = await page.evaluate((t) => {
      const cs = getComputedStyle(document.querySelector('#dvt-tab-' + t));
      return { bg: cs.backgroundColor, color: cs.color, weight: cs.fontWeight };
    }, t);
    const ratio = contrast(s.bg, s.color);
    check(label, 'active "' + t + '" tab legible (contrast ' + ratio.toFixed(1) + ':1)',
      ratio >= 4.5, s.color + ' on ' + s.bg + ', weight ' + s.weight);
  }
  // active vs disabled must be visually distinct
  const cmp = await page.evaluate(() => {
    const g = (sel) => { const c = getComputedStyle(document.querySelector(sel));
      return { bg: c.backgroundColor, color: c.color, opacity: c.opacity, weight: c.fontWeight }; };
    return { active: g('#dvt-tab-extract'), disabled: g('#dvt-x-apply') };
  });
  check(label, 'active and disabled states distinct',
    cmp.active.bg !== cmp.disabled.bg && cmp.active.opacity !== cmp.disabled.opacity,
    'active ' + cmp.active.bg + '/op' + cmp.active.opacity +
    ' vs disabled ' + cmp.disabled.bg + '/op' + cmp.disabled.opacity);
  await page.click('#dvt-tab-analyze'); // the reported repro tab
  await page.screenshot({ path: path.join(__dirname, 'tabfix-' + label + '.png') });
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
  await driveTabs('userscript', page);
  await browser.close();

  const context = await chromium.launchPersistentContext(
    path.join(__dirname, 'ext-profile-tabfix'), {
      executablePath: CHROME, headless: true,
      viewport: { width: 1280, height: 800 },
      args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST],
    });
  const p2 = context.pages()[0] || await context.newPage();
  await p2.goto('https://www.desmos.com/calculator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p2.waitForSelector('#dvt-open', { timeout: 60000 });
  await driveTabs('extension', p2);
  await context.close();

  const fails = results.filter(r => !r.ok).length;
  console.log('\n' + (results.length - fails) + '/' + results.length + ' tab-style checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
