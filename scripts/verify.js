#!/usr/bin/env node
/**
 * lpsnipe verify — side-by-side screenshot of a section (local vs live).
 *
 * Usage:
 *   node verify.js --section 1 [--viewport desktop|mobile] [--out /path/to/project]
 *
 * Reads the project's manifest.json to know:
 *   - Which CSS class wraps section N (.lps-s1, .lps-s2, etc.)
 *   - The reference screenshot path
 *
 * Then:
 *   1. Screenshots http://localhost:8000/ section N at the requested viewport
 *   2. Saves it to work/local-section-{N}-{viewport}.png
 *   3. Reports the bounding box dimensions vs the reference screenshot
 *
 * Claude should then read both PNGs and visually compare before responding.
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const getArg = (name, fallback = null) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};

const sectionNum = parseInt(getArg('section'), 10);
const viewport = getArg('viewport', 'desktop');
const out = getArg('out', process.cwd());
const port = getArg('port', '8000');

if (!sectionNum) {
  console.error('Usage: node verify.js --section <N> [--viewport desktop|mobile] [--out PATH]');
  process.exit(1);
}

(async () => {
  // Find the section's class. By convention sections are .lps-s1 ... .lps-sN.
  // The user can override by passing --selector.
  let selector = getArg('selector');
  if (!selector) selector = `.lps-s${sectionNum}`;

  const isDesktop = viewport === 'desktop';
  const vpW = isDesktop ? 1500 : 390;
  // Make viewport tall enough to fit very long landing pages.
  // (Some pages have 14+ stacked sections totalling 12,000+ px.)
  const vpH = 16000;

  fs.mkdirSync(path.join(out, 'work'), { recursive: true });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: vpW, height: vpH },
    deviceScaleFactor: 1,
    userAgent: isDesktop
      ? undefined
      : 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();

  console.log(`\n🔍 Verifying section ${sectionNum} (${viewport})`);
  console.log(`   selector: ${selector}`);

  try {
    await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle', timeout: 30000 });
  } catch (e) {
    console.error(`\n❌ Could not reach http://localhost:${port}/`);
    console.error('   Make sure your dev server is running:');
    console.error(`   cd ${out} && python -m http.server ${port}`);
    await browser.close();
    process.exit(1);
  }
  await page.waitForTimeout(2500);

  const box = await page.locator(selector).first().boundingBox().catch(() => null);
  if (!box || box.height === 0) {
    console.error(`\n❌ Section ${selector} not found or has 0 height in built page.`);
    console.error('   Possible causes:');
    console.error(`   - Section ${sectionNum} hasn't been built yet (file missing in sections/)`);
    console.error(`   - The class name is wrong (expected ${selector})`);
    console.error('   - You forgot to run `node build.js` after editing the section file');
    await browser.close();
    process.exit(1);
  }

  const localPath = path.join(out, 'work', `local-section-${String(sectionNum).padStart(2, '0')}-${viewport}.png`);
  await page.screenshot({
    path: localPath,
    fullPage: true,
    clip: {
      x: 0,
      y: Math.max(0, box.y),
      width: vpW,
      height: Math.min(box.height + 4, 15000),
    },
  });

  await browser.close();

  // Reference path
  const refPath = path.join(
    out,
    'reference',
    `${viewport}-section-${String(sectionNum).padStart(2, '0')}.png`
  );
  const refExists = fs.existsSync(refPath);

  console.log(`\n✓ Local screenshot: ${path.relative(out, localPath)}`);
  console.log(`   bounding box:    ${Math.round(box.width)} × ${Math.round(box.height)}`);

  if (refExists) {
    console.log(`✓ Reference:       ${path.relative(out, refPath)}`);
  } else {
    console.log(`! Reference NOT found at ${path.relative(out, refPath)}`);
    console.log('  Run init.js or screenshot.js to generate reference shots.');
  }

  console.log('\n📷 Next: Read both PNG files and visually compare.');
  console.log('   If they match → mark this section + viewport done.');
  console.log('   If they differ → fix the section file and re-run verify.\n');
})().catch((err) => {
  console.error('\n❌ Verify failed:', err);
  process.exit(1);
});
