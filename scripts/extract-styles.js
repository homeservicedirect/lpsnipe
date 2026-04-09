#!/usr/bin/env node
/**
 * lpsnipe extract-styles — pull computed styles for one or more CSS selectors
 * from a live URL. Use this when manifest.json doesn't have what you need.
 *
 * Usage:
 *   node extract-styles.js --url <URL> --selectors "#a, .b, h2" [--viewport desktop|mobile]
 *
 * Output: JSON to stdout with the deepest visible text node's computed styles
 * for each selector + the element's transform matrix (if any).
 *
 * If a transform: scale() is present, the script also reports the
 * "effective rendered size" = font-size × scale-x. Use this value when
 * translating absolute-positioned source CSS to responsive CSS.
 */

const { chromium } = require('playwright');

const args = process.argv.slice(2);
const getArg = (name, fallback = null) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};

const url = getArg('url');
const selectorsRaw = getArg('selectors');
const viewport = getArg('viewport', 'desktop');

if (!url || !selectorsRaw) {
  console.error('Usage: node extract-styles.js --url <URL> --selectors "#a, .b, h2" [--viewport desktop|mobile]');
  process.exit(1);
}

const selectors = selectorsRaw.split(',').map((s) => s.trim()).filter(Boolean);

(async () => {
  const isDesktop = viewport === 'desktop';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: isDesktop ? { width: 1500, height: 1000 } : { width: 390, height: 844 },
    deviceScaleFactor: 1,
    userAgent: isDesktop
      ? undefined
      : 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'networkidle', timeout: 90000 });
  await page.waitForTimeout(3000);

  const data = await page.evaluate((selectorsList) => {
    function parseScale(transform) {
      if (!transform || transform === 'none') return 1;
      const m = transform.match(/matrix\(([^)]+)\)/);
      if (!m) return 1;
      const parts = m[1].split(',').map((p) => parseFloat(p.trim()));
      return parts[0] || 1;
    }
    return selectorsList.map((sel) => {
      const els = document.querySelectorAll(sel);
      if (!els.length) return { selector: sel, missing: true };
      return {
        selector: sel,
        matches: Array.from(els).map((el, i) => {
          const elCs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          // find deepest text-bearing descendant
          let cur = el;
          while (cur.firstElementChild) cur = cur.firstElementChild;
          const txtCs = getComputedStyle(cur);
          const scale = parseScale(elCs.transform);
          const fontSizePx = parseFloat(txtCs.fontSize);
          return {
            index: i,
            id: el.id || null,
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || '').replace(/\s+/g, ' ').trim().substring(0, 100),
            box: {
              x: Math.round(r.x),
              y: Math.round(r.y),
              w: Math.round(r.width),
              h: Math.round(r.height),
            },
            font: {
              family: txtCs.fontFamily.split(',')[0].replace(/"/g, ''),
              size: txtCs.fontSize,
              weight: txtCs.fontWeight,
              style: txtCs.fontStyle,
              lineHeight: txtCs.lineHeight,
              color: txtCs.color,
              align: txtCs.textAlign,
            },
            box: {
              padding: elCs.padding,
              margin: elCs.margin,
              border: elCs.borderTopWidth !== '0px' ? `${elCs.borderTopWidth} ${elCs.borderTopStyle} ${elCs.borderTopColor}` : null,
              borderRadius: elCs.borderRadius !== '0px' ? elCs.borderRadius : null,
              background: elCs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? elCs.backgroundColor : null,
              backgroundImage: elCs.backgroundImage !== 'none' ? elCs.backgroundImage : null,
            },
            transform: elCs.transform !== 'none' ? elCs.transform : null,
            scale: scale !== 1 ? scale : null,
            effectiveFontSize: scale !== 1 ? `${(fontSizePx * scale).toFixed(1)}px` : null,
          };
        }),
      };
    });
  }, selectors);

  console.log(JSON.stringify({ url, viewport, results: data }, null, 2));

  await browser.close();
})().catch((err) => {
  console.error('extract-styles failed:', err);
  process.exit(1);
});
