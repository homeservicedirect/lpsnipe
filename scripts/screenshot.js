#!/usr/bin/env node
/**
 * lpsnipe screenshot — re-screenshot one or more sections from the live URL
 * (or from localhost) at desktop AND mobile.
 *
 * Use this when:
 *   - The live page has changed and you need fresh references
 *   - The auto-detection in init.js missed a section split
 *   - You want to refresh just one section without re-running full crawl
 *
 * Usage:
 *   node screenshot.js --out /path/to/project [--section N] [--target live|local]
 *
 *   --section N    Only screenshot section N (otherwise all)
 *   --target       'live' = the URL from manifest.json (default), 'local' = http://localhost:8000/
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const getArg = (name, fallback = null) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};

const out = getArg('out', process.cwd());
const sectionFilter = getArg('section') ? parseInt(getArg('section'), 10) : null;
const target = getArg('target', 'live');
const port = getArg('port', '8000');

const manifestPath = path.join(out, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error('❌ manifest.json not found in', out);
  console.error('   Run init.js first to scaffold the project.');
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

(async () => {
  const url = target === 'local' ? `http://localhost:${port}/` : manifest.url;
  console.log(`\n📷 Screenshotting ${target} → ${url}`);

  const browser = await chromium.launch();

  // ---------- DESKTOP ----------
  const desktopCtx = await browser.newContext({
    viewport: { width: 1500, height: 1000 },
    deviceScaleFactor: 1,
  });
  const desktopPage = await desktopCtx.newPage();
  await desktopPage.goto(url, { waitUntil: 'networkidle', timeout: 90000 });
  await desktopPage.waitForTimeout(3000);

  for (let i = 0; i < manifest.sections.length; i++) {
    const sNum = i + 1;
    if (sectionFilter && sNum !== sectionFilter) continue;
    const sec = manifest.sections[i];

    let box;
    if (target === 'local') {
      // Use the local class convention .lps-sN
      box = await desktopPage.locator(`.lps-s${sNum}`).first().boundingBox().catch(() => null);
    } else {
      // Use the section's source ID/coordinates
      box = sec.id
        ? await desktopPage.locator('#' + sec.id).boundingBox().catch(() => null)
        : { y: sec.y, height: sec.h };
    }

    if (!box || !box.height) {
      console.log(`  ! section ${sNum}: not found`);
      continue;
    }

    const filename = `desktop-section-${String(sNum).padStart(2, '0')}.png`;
    const targetPath = path.join(out, target === 'local' ? 'work' : 'reference', filename);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    try {
      await desktopPage.screenshot({
        path: targetPath,
        clip: { x: 0, y: box.y, width: 1500, height: Math.min(box.height + 4, 7900) },
        fullPage: true,
      });
      console.log(`  ✓ section ${sNum} desktop → ${path.relative(out, targetPath)}`);
    } catch (e) {
      console.log(`  ! section ${sNum} desktop: ${e.message.split('\n')[0]}`);
    }
  }

  // ---------- MOBILE ----------
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  });
  const mobilePage = await mobileCtx.newPage();
  await mobilePage.goto(url, { waitUntil: 'networkidle', timeout: 90000 });
  await mobilePage.waitForTimeout(3000);

  for (let i = 0; i < manifest.sections.length; i++) {
    const sNum = i + 1;
    if (sectionFilter && sNum !== sectionFilter) continue;
    const sec = manifest.sections[i];

    let box;
    if (target === 'local') {
      box = await mobilePage.locator(`.lps-s${sNum}`).first().boundingBox().catch(() => null);
    } else if (sec.mobileHidden) {
      console.log(`  - section ${sNum} mobile: hidden on live page`);
      continue;
    } else if (sec.mobile) {
      box = { y: sec.mobile.y, height: sec.mobile.h };
    } else if (sec.id) {
      box = await mobilePage.locator('#' + sec.id).boundingBox().catch(() => null);
    }

    if (!box || !box.height) {
      console.log(`  ! section ${sNum} mobile: not found`);
      continue;
    }

    const filename = `mobile-section-${String(sNum).padStart(2, '0')}.png`;
    const targetPath = path.join(out, target === 'local' ? 'work' : 'reference', filename);

    try {
      await mobilePage.screenshot({
        path: targetPath,
        clip: { x: 0, y: box.y, width: 390, height: Math.min(box.height + 4, 7900) },
        fullPage: true,
      });
      console.log(`  ✓ section ${sNum} mobile → ${path.relative(out, targetPath)}`);
    } catch (e) {
      console.log(`  ! section ${sNum} mobile: ${e.message.split('\n')[0]}`);
    }
  }

  await browser.close();
  console.log('\n✓ Done.\n');
})().catch((err) => {
  console.error('screenshot failed:', err);
  process.exit(1);
});
