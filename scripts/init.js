#!/usr/bin/env node
/**
 * lpsnipe init — clone any landing page from a URL.
 *
 * Platform-agnostic: works on Unbounce, ClickFunnels, Webflow, Leadpages, Wix,
 * Framer, Carrd, Squarespace, plain HTML, anything.
 *
 * Usage:
 *   node init.js --url https://example.com/lp/ --out /path/to/new-project [--name "Name"]
 *
 * Steps:
 *   1. Create project folders
 *   2. Crawl URL with Playwright (desktop + mobile)
 *   3. Scroll the full page to trigger lazy content
 *   4. Save source.html, full-page screenshots
 *   5. Detect sections via VISUAL gaps in the DOM (not platform-specific selectors)
 *   6. Screenshot each section at desktop AND mobile
 *   7. Extract every visible element's computed styles + content into manifest.json
 *   8. Download all referenced images locally to assets/images/
 *   9. Extract <head> metadata (title, fonts, favicon, meta tags)
 *  10. Copy templates: CLAUDE.md, build.js, empty sections/
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { chromium } = require('playwright');

// ---------- ARG PARSING ----------
const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : null;
};
const url = getArg('url');
const out = getArg('out');
const projectName =
  getArg('name') || (url ? new URL(url).hostname.replace(/^www\./, '') : 'untitled');

if (!url || !out) {
  console.error('Usage: node init.js --url <URL> --out <PROJECT_FOLDER> [--name "Name"]');
  process.exit(1);
}

const SKILL_DIR = path.resolve(__dirname, '..');
const TEMPLATE_DIR = path.join(SKILL_DIR, 'templates');

// ---------- HELPERS ----------
function downloadFile(fileUrl, dest) {
  return new Promise((resolve, reject) => {
    const lib = fileUrl.startsWith('https:') ? https : http;
    const req = lib.get(fileUrl, { headers: { 'User-Agent': 'Mozilla/5.0 lpsnipe' } }, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        return downloadFile(res.headers.location, dest).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
      file.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('timeout')));
  });
}

function safeFilename(url) {
  try {
    const u = new URL(url);
    const base = path.basename(u.pathname) || 'image';
    return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
  } catch {
    return 'asset_' + Math.random().toString(36).slice(2, 10);
  }
}

async function autoScroll(page) {
  // Scroll the full page in chunks to trigger lazy-loaded content
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let totalHeight = 0;
      const distance = 400;
      const timer = setInterval(() => {
        window.scrollBy(0, distance);
        totalHeight += distance;
        if (totalHeight >= document.body.scrollHeight) {
          clearInterval(timer);
          window.scrollTo(0, 0);
          resolve();
        }
      }, 100);
    });
  });
  await page.waitForTimeout(1500);
}

// ---------- MAIN ----------
(async () => {
  console.log(`\n🎯 lpsnipe — cloning ${url}`);
  console.log(`📂 Output: ${out}\n`);

  // 1. Folders
  const dirs = ['', 'sections', 'reference', 'work', 'assets', 'assets/images'];
  for (const d of dirs) fs.mkdirSync(path.join(out, d), { recursive: true });
  console.log('✓ Folder structure created');

  // 2. Browser - desktop
  const browser = await chromium.launch();
  const desktopCtx = await browser.newContext({
    viewport: { width: 1500, height: 1000 },
    deviceScaleFactor: 1,
  });
  const desktopPage = await desktopCtx.newPage();

  console.log('→ Loading desktop view (1500×1000)...');
  await desktopPage.goto(url, { waitUntil: 'networkidle', timeout: 90000 });
  await desktopPage.waitForTimeout(2000);

  // Trigger lazy content
  console.log('→ Scrolling to trigger lazy-loaded content...');
  await autoScroll(desktopPage);

  // Save source HTML (after scroll, so dynamic content is captured)
  const sourceHtml = await desktopPage.content();
  fs.writeFileSync(path.join(out, 'source.html'), sourceHtml);
  console.log('✓ source.html saved');

  // Full-page desktop screenshot
  await desktopPage.screenshot({
    path: path.join(out, 'reference', 'desktop-full.png'),
    fullPage: true,
  });
  console.log('✓ reference/desktop-full.png saved');

  // 3. Extract <head> metadata
  console.log('→ Extracting <head> metadata...');
  const headMeta = await desktopPage.evaluate(() => {
    const meta = {};
    meta.title = document.title || null;
    meta.description =
      document.querySelector('meta[name="description"]')?.content || null;
    meta.viewport = document.querySelector('meta[name="viewport"]')?.content || null;
    meta.favicon =
      document.querySelector('link[rel="icon"], link[rel="shortcut icon"]')?.href || null;

    // Google Fonts links
    meta.googleFonts = Array.from(
      document.querySelectorAll('link[href*="fonts.googleapis.com"]')
    ).map((l) => l.href);

    // External stylesheets (for context only)
    meta.externalStylesheets = Array.from(
      document.querySelectorAll('link[rel="stylesheet"]')
    ).map((l) => l.href);

    // Open Graph
    meta.og = {};
    document.querySelectorAll('meta[property^="og:"]').forEach((m) => {
      meta.og[m.getAttribute('property')] = m.content;
    });

    return meta;
  });

  // 4. Detect sections via VISUAL HEURISTICS — platform-agnostic
  console.log('→ Detecting sections via visual analysis...');
  const sections = await desktopPage.evaluate(() => {
    // Strategy: walk the DOM tree, score each element based on whether it
    // looks like a "section" (full-width, has children, has unique background
    // OR contains a heading, OR has a meaningful Y gap above it).
    //
    // Then pick a non-overlapping set of best-scored elements that together
    // cover the page top to bottom.

    function getRect(el) {
      const r = el.getBoundingClientRect();
      return {
        x: r.x,
        y: r.y + window.scrollY,
        w: r.width,
        h: r.height,
        bottom: r.y + window.scrollY + r.height,
      };
    }

    function isVisible(el) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')
        return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    function hasOwnBackground(el) {
      const cs = getComputedStyle(el);
      const bg = cs.backgroundColor;
      const bgImg = cs.backgroundImage;
      const transparent = bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
      return !transparent || (bgImg && bgImg !== 'none');
    }

    // Step 1: collect all candidate elements (any element that's full-width-ish
    // and has visible children/text/images)
    const viewportWidth = window.innerWidth;
    const minWidth = viewportWidth * 0.6;
    const minHeight = 25;

    const allElements = document.querySelectorAll('body *');
    const candidates = [];

    for (const el of allElements) {
      if (!isVisible(el)) continue;
      const tag = el.tagName.toLowerCase();
      // Skip tiny inline elements + scripts/styles
      if (['script', 'style', 'link', 'meta', 'br', 'noscript', 'head'].includes(tag))
        continue;
      const r = getRect(el);
      if (r.w < minWidth || r.h < minHeight) continue;
      // Skip if it spans 90%+ of body height (wrapper)
      if (r.h > document.body.scrollHeight * 0.9) continue;

      // Score
      let score = 0;
      if (tag === 'section') score += 100;
      if (tag === 'header' || tag === 'footer' || tag === 'nav' || tag === 'main') score += 60;
      if (tag === 'article') score += 40;
      if (tag === 'div') score += 5;
      if (tag === 'aside') score += 25;

      // Big bonus for elements with bg color/image — these are real visual sections
      if (hasOwnBackground(el)) score += 50;

      // Bonus for containing real headings (real sections have a heading)
      if (el.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > * h1, :scope > * h2, :scope > * h3'))
        score += 25;

      // Penalty for being a small text wrapper (most text elements are inside sections, not sections themselves)
      const textOnly = !el.querySelector('img, video, iframe, picture, svg, button, input, form, [class*="card"], [class*="cta"]');
      if (textOnly && r.h < 200) score -= 30;

      // Bonus for being full-bleed (width = viewport)
      if (Math.abs(r.w - viewportWidth) < 3) score += 30;

      // Direct child of body/main is highly likely to be a section
      if (
        el.parentElement &&
        ['body', 'main'].includes(el.parentElement.tagName.toLowerCase())
      )
        score += 40;

      // Common builder section conventions
      if (el.id) {
        if (el.id.match(/^lp-pom-block-/)) score += 60; // Unbounce blocks
        if (el.id.match(/^section-/i)) score += 50;
        if (el.id.match(/^block-/i)) score += 40;
      }
      if (el.className && typeof el.className === 'string') {
        const cls = el.className.toLowerCase();
        if (cls.match(/\b(section|block|hero|banner|footer|header)\b/)) score += 25;
        if (cls.match(/\bcontainer\b/)) score -= 10; // generic wrapper
      }

      // Penalty for elements with same dimensions as their parent (it's a wrapper)
      if (el.parentElement) {
        const pr = el.parentElement.getBoundingClientRect();
        if (Math.abs(pr.height - r.h) < 5 && Math.abs(pr.width - r.w) < 5) score -= 30;
      }

      // Penalty for elements that are inner content of a clearly-styled outer element
      // (e.g., the form card inside a hero)
      if (el.parentElement && hasOwnBackground(el.parentElement)) {
        const pr = el.parentElement.getBoundingClientRect();
        if (pr.width >= r.w && pr.height >= r.h && (pr.height > r.h + 50 || pr.width > r.w + 50)) {
          score -= 20;
        }
      }

      // Penalty for very tall (likely wrapper)
      if (r.h > 3000) score -= 25;

      candidates.push({ el, ...r, score, tag });
    }

    // Step 2: Greedy selection.
    // First, when one candidate contains another, prefer the OUTER one if it's
    // close in score (within 50 points). This prevents picking a hero's child
    // panel instead of the hero itself.
    function elementContainsCandidate(outerCandidate, innerCandidate) {
      return outerCandidate.el.contains(innerCandidate.el) && outerCandidate.el !== innerCandidate.el;
    }

    // Promote outer containers: if an outer candidate is within 50 points of
    // its highest-scoring inner candidate, boost it to win.
    for (const outer of candidates) {
      const innerScores = candidates
        .filter((c) => elementContainsCandidate(outer, c))
        .map((c) => c.score);
      if (innerScores.length === 0) continue;
      const maxInner = Math.max(...innerScores);
      if (outer.score >= maxInner - 50) {
        outer.score = Math.max(outer.score, maxInner + 5);
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    const picked = [];
    function overlaps(a, b) {
      const aBot = a.y + a.h;
      const bBot = b.y + b.h;
      const intersection = Math.max(0, Math.min(aBot, bBot) - Math.max(a.y, b.y));
      const minH = Math.min(a.h, b.h);
      return intersection / minH > 0.4;
    }

    for (const c of candidates) {
      let conflict = false;
      for (const p of picked) {
        // Reject if contained within an already-picked section
        if (p.el.contains(c.el)) {
          conflict = true;
          break;
        }
        // Reject if it contains an already-picked section
        if (c.el.contains(p.el)) {
          conflict = true;
          break;
        }
        // Reject if Y range overlaps significantly
        if (overlaps(c, p)) {
          conflict = true;
          break;
        }
      }
      if (!conflict) picked.push(c);
    }

    // Step 3: Sort by Y position
    picked.sort((a, b) => a.y - b.y);

    // Step 4: If there are gaps between picked sections, fill them by re-scanning
    // for elements in the gap range
    const filled = [];
    let cursor = 0;
    for (const p of picked) {
      if (p.y - cursor > 60) {
        // Gap! Look for the best candidate in [cursor, p.y]
        const gapCandidates = candidates.filter(
          (c) => c.y >= cursor - 5 && c.y + c.h <= p.y + 5 && c.h > 40
        );
        if (gapCandidates.length > 0) {
          gapCandidates.sort((a, b) => b.score - a.score);
          // Pick one that doesn't overlap with any already-filled
          for (const gc of gapCandidates) {
            if (
              !filled.some((f) => overlaps(gc, f) || f.el.contains(gc.el) || gc.el.contains(f.el))
            ) {
              filled.push(gc);
              break;
            }
          }
        }
      }
      filled.push(p);
      cursor = p.y + p.h;
    }

    // Step 5: Build final output
    return filled
      .sort((a, b) => a.y - b.y)
      .map((p, i) => {
        let selector = p.tag;
        if (p.el.id) selector += '#' + p.el.id;
        else if (p.el.className && typeof p.el.className === 'string')
          selector += '.' + p.el.className.trim().split(/\s+/).slice(0, 2).join('.');
        return {
          index: i,
          tag: p.tag,
          id: p.el.id || null,
          className:
            p.el.className && typeof p.el.className === 'string'
              ? p.el.className.trim()
              : null,
          selector,
          y: Math.round(p.y),
          h: Math.round(p.h),
          x: Math.round(p.x),
          w: Math.round(p.w),
          score: p.score,
        };
      });
  });

  console.log(`\n✓ Detected ${sections.length} sections:`);
  sections.forEach((s, i) => {
    console.log(
      `  ${i + 1}. ${s.tag}${s.id ? '#' + s.id : ''}${
        s.className ? '.' + s.className.split(' ')[0] : ''
      } — ${s.w}×${s.h} (score: ${s.score})`
    );
  });

  // 5. Per-section desktop screenshots
  console.log('\n→ Screenshotting each section (desktop)...');
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (s.h < 25) continue;
    try {
      // Use a clamped Y to avoid clipping outside the page (sticky/fixed elements report y=0)
      const clipY = Math.max(0, s.y);
      await desktopPage.screenshot({
        path: path.join(
          out,
          'reference',
          `desktop-section-${String(i + 1).padStart(2, '0')}.png`
        ),
        clip: { x: 0, y: clipY, width: 1500, height: Math.min(s.h, 4000) },
        fullPage: true,
      });
    } catch (e) {
      console.log(`  ! skipped section ${i + 1}: ${e.message.split('\n')[0]}`);
    }
  }
  console.log(`✓ ${sections.length} desktop section screenshots saved`);

  // 6. Extract every element + per-section grouping
  console.log('\n→ Extracting computed styles for all elements...');
  const sectionData = await desktopPage.evaluate((sectionList) => {
    function deepestTextStyle(el) {
      // Pick the descendant with the LARGEST font-size that has direct text content
      const candidates = [el];
      const all = el.querySelectorAll('*');
      for (const desc of all) {
        const hasDirectText = Array.from(desc.childNodes).some(
          (n) => n.nodeType === 3 && n.textContent.trim()
        );
        if (hasDirectText) candidates.push(desc);
      }
      let best = el;
      let bestSize = parseFloat(getComputedStyle(el).fontSize) || 0;
      for (const c of candidates) {
        const cs = getComputedStyle(c);
        if (cs.display === 'none') continue;
        const sz = parseFloat(cs.fontSize) || 0;
        if (sz > bestSize) {
          best = c;
          bestSize = sz;
        }
      }
      return getComputedStyle(best);
    }

    function getInnerText(el) {
      return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    }

    function elementInfo(el, sectionTop) {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const tag = el.tagName.toLowerCase();
      const innerText = getInnerText(el);
      const isImage = tag === 'img' || tag === 'picture' || tag === 'svg';
      const isButton = tag === 'button' || tag === 'a';
      const isInput = tag === 'input' || tag === 'select' || tag === 'textarea';
      const isHeading = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag);
      const isMedia = tag === 'video' || tag === 'iframe' || tag === 'audio';

      const hasBackground =
        cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
        cs.backgroundColor !== 'transparent';
      const hasBgImage = cs.backgroundImage && cs.backgroundImage !== 'none';

      const textCs = innerText ? deepestTextStyle(el) : cs;

      let selectorPath = tag;
      if (el.id) selectorPath += '#' + el.id;
      else if (el.className && typeof el.className === 'string')
        selectorPath += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');

      return {
        selector: selectorPath,
        id: el.id || null,
        tag,
        text: innerText.substring(0, 300) || null,
        x: Math.round(r.x),
        y: Math.round(r.y + window.scrollY) - sectionTop,
        absoluteY: Math.round(r.y + window.scrollY),
        w: Math.round(r.width),
        h: Math.round(r.height),
        font: textCs.fontFamily,
        size: textCs.fontSize,
        weight: textCs.fontWeight,
        style: textCs.fontStyle,
        lineHeight: textCs.lineHeight,
        letterSpacing: textCs.letterSpacing,
        color: textCs.color,
        textAlign: textCs.textAlign || cs.textAlign,
        textTransform: textCs.textTransform,
        background: hasBackground ? cs.backgroundColor : null,
        backgroundImage: hasBgImage ? cs.backgroundImage : null,
        backgroundSize: hasBgImage ? cs.backgroundSize : null,
        backgroundPosition: hasBgImage ? cs.backgroundPosition : null,
        padding: cs.padding,
        margin: cs.margin,
        border:
          cs.borderTopWidth !== '0px' && cs.borderTopStyle !== 'none'
            ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`
            : null,
        borderRadius: cs.borderRadius !== '0px' ? cs.borderRadius : null,
        boxShadow: cs.boxShadow !== 'none' ? cs.boxShadow : null,
        display: cs.display,
        position: cs.position,
        zIndex: cs.zIndex !== 'auto' ? cs.zIndex : null,
        opacity: cs.opacity !== '1' ? cs.opacity : null,
        transform: cs.transform !== 'none' ? cs.transform : null,
        flexDirection:
          cs.display.includes('flex') || cs.display.includes('grid')
            ? cs.flexDirection
            : null,
        gap: cs.gap !== 'normal' && cs.gap !== '0px' ? cs.gap : null,
        gridTemplateColumns:
          cs.display === 'grid' && cs.gridTemplateColumns !== 'none'
            ? cs.gridTemplateColumns
            : null,
        src: el.currentSrc || el.src || null,
        srcset: el.srcset || null,
        alt: el.alt || null,
        href: el.href || null,
        type: tag === 'input' ? el.type : null,
        placeholder: el.placeholder || null,
        isImage,
        isButton,
        isInput,
        isHeading,
        isMedia,
      };
    }

    return sectionList.map((sec) => {
      const sectionTop = sec.y;
      const sectionBottom = sec.y + sec.h;
      const all = document.querySelectorAll('body *');
      const elements = [];
      const seenTexts = new Set();

      for (const el of all) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const elTop = r.y + window.scrollY;
        const elCenter = elTop + r.height / 2;
        if (elCenter < sectionTop || elCenter > sectionBottom) continue;

        const tag = el.tagName.toLowerCase();
        if (['script', 'style', 'link', 'meta', 'br', 'noscript', 'head'].includes(tag))
          continue;

        const innerText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        const isImage = tag === 'img' || tag === 'picture' || tag === 'svg';
        const isButton = tag === 'button' || tag === 'a';
        const isInput = tag === 'input' || tag === 'select' || tag === 'textarea';
        const isMedia = tag === 'video' || tag === 'iframe';
        const hasOwnId = !!el.id;
        const hasBg =
          cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
          cs.backgroundColor !== 'transparent';
        const hasBgImg = cs.backgroundImage && cs.backgroundImage !== 'none';
        const isHeading = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag);

        // Capture filter:
        //  - Images, buttons, inputs, media (always)
        //  - Headings (always)
        //  - Elements with their own ID
        //  - Elements with their own background (color or image)
        //  - Text-bearing elements that DIRECTLY contain text (no children with same text)
        if (
          !isImage &&
          !isButton &&
          !isInput &&
          !isMedia &&
          !isHeading &&
          !hasOwnId &&
          !hasBg &&
          !hasBgImg
        ) {
          // Allow only if this is a leaf text node
          const directText = Array.from(el.childNodes)
            .filter((n) => n.nodeType === 3)
            .map((n) => n.textContent.trim())
            .join('')
            .trim();
          if (!directText) continue;
        }

        // Dedupe by text content if it's a text element (avoid wrapping spans)
        if (innerText && !isImage && !isButton && !isInput) {
          const sig = innerText + '|' + Math.round(r.y) + '|' + Math.round(r.x);
          if (seenTexts.has(sig)) continue;
          seenTexts.add(sig);
        }

        elements.push(elementInfo(el, sectionTop));
      }

      // Section background
      let sectionEl = sec.id ? document.getElementById(sec.id) : null;
      if (!sectionEl) {
        // Find by position
        for (const el of all) {
          const r = el.getBoundingClientRect();
          if (
            Math.abs(r.y + window.scrollY - sec.y) < 3 &&
            Math.abs(r.height - sec.h) < 3 &&
            Math.abs(r.width - sec.w) < 3
          ) {
            sectionEl = el;
            break;
          }
        }
      }
      const sectionStyles = sectionEl
        ? (() => {
            const cs = getComputedStyle(sectionEl);
            return {
              background:
                cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
                cs.backgroundColor !== 'transparent'
                  ? cs.backgroundColor
                  : null,
              backgroundImage: cs.backgroundImage !== 'none' ? cs.backgroundImage : null,
              backgroundSize: cs.backgroundSize,
              backgroundPosition: cs.backgroundPosition,
              padding: cs.padding,
              border:
                cs.borderTopWidth !== '0px' && cs.borderTopStyle !== 'none'
                  ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`
                  : null,
            };
          })()
        : null;

      return {
        index: sec.index + 1,
        tag: sec.tag,
        id: sec.id,
        className: sec.className,
        selector: sec.selector,
        y: sec.y,
        h: sec.h,
        w: sec.w,
        sectionStyles,
        elementCount: elements.length,
        elements,
      };
    });
  }, sections);
  console.log('✓ Computed styles extracted');

  // 7. Mobile crawl
  console.log('\n→ Loading mobile view (390×844)...');
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  });
  const mobilePage = await mobileCtx.newPage();
  await mobilePage.goto(url, { waitUntil: 'networkidle', timeout: 90000 });
  await mobilePage.waitForTimeout(2000);
  await autoScroll(mobilePage);

  await mobilePage.screenshot({
    path: path.join(out, 'reference', 'mobile-full.png'),
    fullPage: true,
  });
  console.log('✓ reference/mobile-full.png saved');

  // Map sections to mobile. Many sites use SEPARATE mobile DOM trees with
  // different IDs (or display:none on desktop sections + show mobile-only ones).
  // Strategy:
  //   1. Try the desktop ID first.
  //   2. If hidden, run section detection FRESH at mobile viewport.
  //   3. Match desktop sections to mobile sections by visual order.
  console.log('→ Mapping sections at mobile width...');
  const directMobileMap = await mobilePage.evaluate((desktopSections) => {
    return desktopSections.map((ds) => {
      if (ds.id) {
        const el = document.getElementById(ds.id);
        if (el) {
          const cs = getComputedStyle(el);
          if (cs.display !== 'none') {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
              return {
                y: Math.round(r.y + window.scrollY),
                h: Math.round(r.height),
                w: Math.round(r.width),
                directMatch: true,
              };
            }
          }
        }
      }
      return { hidden: true };
    });
  }, sections);

  // If most sections are hidden via direct ID lookup, this site likely uses
  // a separate mobile DOM. Re-run section detection at mobile and match by order.
  const directHiddenCount = directMobileMap.filter((m) => m.hidden).length;
  let mobileSectionMap = directMobileMap;

  if (directHiddenCount > sections.length / 2) {
    console.log(`  ⚠ ${directHiddenCount}/${sections.length} sections hidden by ID — re-detecting at mobile...`);

    // Run the same visual scoring algorithm at mobile viewport
    const mobileDetected = await mobilePage.evaluate(() => {
      function getRect(el) {
        const r = el.getBoundingClientRect();
        return {
          x: r.x, y: r.y + window.scrollY, w: r.width, h: r.height,
        };
      }
      function isVisible(el) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }
      function hasOwnBackground(el) {
        const cs = getComputedStyle(el);
        const bg = cs.backgroundColor;
        const bgImg = cs.backgroundImage;
        const transparent = bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
        return !transparent || (bgImg && bgImg !== 'none');
      }
      const viewportWidth = window.innerWidth;
      const minWidth = viewportWidth * 0.6;
      const minHeight = 25;
      const all = document.querySelectorAll('body *');
      const candidates = [];
      for (const el of all) {
        if (!isVisible(el)) continue;
        const tag = el.tagName.toLowerCase();
        if (['script','style','link','meta','br','noscript','head'].includes(tag)) continue;
        const r = getRect(el);
        if (r.w < minWidth || r.h < minHeight) continue;
        if (r.h > document.body.scrollHeight * 0.9) continue;
        let score = 0;
        if (tag === 'section') score += 100;
        if (tag === 'header' || tag === 'footer' || tag === 'nav' || tag === 'main') score += 60;
        if (tag === 'article') score += 40;
        if (tag === 'div') score += 5;
        if (hasOwnBackground(el)) score += 50;
        if (el.querySelector('h1, h2, h3')) score += 25;
        const textOnly = !el.querySelector('img,video,iframe,picture,svg,button,input,form');
        if (textOnly && r.h < 200) score -= 30;
        if (Math.abs(r.w - viewportWidth) < 3) score += 30;
        if (el.parentElement && ['body','main'].includes(el.parentElement.tagName.toLowerCase())) score += 40;
        if (el.id) {
          if (el.id.match(/^lp-pom-block-/)) score += 60;
          if (el.id.match(/^section-/i)) score += 50;
          if (el.id.match(/^block-/i)) score += 40;
        }
        if (el.className && typeof el.className === 'string') {
          const cls = el.className.toLowerCase();
          if (cls.match(/\b(section|block|hero|banner|footer|header)\b/)) score += 25;
        }
        if (el.parentElement) {
          const pr = el.parentElement.getBoundingClientRect();
          if (Math.abs(pr.height - r.h) < 5 && Math.abs(pr.width - r.w) < 5) score -= 30;
        }
        if (r.h > 3000) score -= 25;
        candidates.push({ el, ...r, score, tag });
      }
      // Promote outer containers
      for (const outer of candidates) {
        const innerScores = candidates
          .filter((c) => outer.el.contains(c.el) && c.el !== outer.el)
          .map((c) => c.score);
        if (innerScores.length === 0) continue;
        const maxInner = Math.max(...innerScores);
        if (outer.score >= maxInner - 50) outer.score = Math.max(outer.score, maxInner + 5);
      }
      candidates.sort((a, b) => b.score - a.score);
      const picked = [];
      function overlaps(a, b) {
        const intersection = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        const minH = Math.min(a.h, b.h);
        return intersection / minH > 0.4;
      }
      for (const c of candidates) {
        let conflict = false;
        for (const p of picked) {
          if (p.el.contains(c.el) || c.el.contains(p.el) || overlaps(c, p)) { conflict = true; break; }
        }
        if (!conflict) picked.push(c);
      }
      picked.sort((a, b) => a.y - b.y);
      return picked.map((p) => ({
        id: p.el.id || null,
        tag: p.tag,
        className: p.el.className && typeof p.el.className === 'string' ? p.el.className.trim() : null,
        y: Math.round(p.y),
        h: Math.round(p.h),
        w: Math.round(p.w),
      }));
    });

    console.log(`  ✓ Detected ${mobileDetected.length} mobile-specific sections`);

    // Smart matching:
    //  1. Anchor any sections with a direct ID match (mobile uses same id)
    //  2. For unmatched desktop sections, assign remaining mobile-detected
    //     sections in Y-order, skipping any already used by direct matches
    const usedMobileIds = new Set();
    directMobileMap.forEach((m, i) => {
      if (m && !m.hidden && sections[i].id) {
        usedMobileIds.add(sections[i].id);
      }
    });
    const availableMobile = mobileDetected.filter((md) => !usedMobileIds.has(md.id));
    let availIdx = 0;
    mobileSectionMap = sections.map((ds, i) => {
      const direct = directMobileMap[i];
      if (direct && !direct.hidden) return direct;
      // Pick the next unused mobile section
      if (availIdx < availableMobile.length) {
        const md = availableMobile[availIdx++];
        return { y: md.y, h: md.h, w: md.w, mobileId: md.id, mobileClass: md.className };
      }
      return { hidden: true };
    });
  }

  // Mobile section screenshots
  for (let i = 0; i < sections.length; i++) {
    const m = mobileSectionMap[i];
    if (!m || m.hidden || !m.h) {
      if (sectionData[i]) sectionData[i].mobileHidden = true;
      continue;
    }
    if (sectionData[i]) sectionData[i].mobile = m;
    try {
      await mobilePage.screenshot({
        path: path.join(out, 'reference', `mobile-section-${String(i + 1).padStart(2, '0')}.png`),
        clip: { x: 0, y: m.y, width: 390, height: Math.min(m.h, 4000) },
        fullPage: true,
      });
    } catch (e) {
      console.log(`  ! skipped mobile section ${i + 1}: ${e.message.split('\n')[0]}`);
    }
  }
  console.log(`✓ ${sections.length} mobile section screenshots saved`);

  // 8. Extract FULL mobile element data per section.
  // Sites with parallel mobile DOMs (GoHighLevel, Squarespace, etc.) have completely
  // different elements at mobile vs desktop, so we need a separate element manifest.
  console.log('→ Extracting mobile element styles...');
  for (let i = 0; i < sectionData.length; i++) {
    const sd = sectionData[i];
    if (sd.mobileHidden) continue;

    const mobileElements = await mobilePage.evaluate((sec) => {
      function deepestTextStyle(el) {
        const candidates = [el];
        const all = el.querySelectorAll('*');
        for (const desc of all) {
          const hasDirectText = Array.from(desc.childNodes).some(
            (n) => n.nodeType === 3 && n.textContent.trim()
          );
          if (hasDirectText) candidates.push(desc);
        }
        let best = el;
        let bestSize = parseFloat(getComputedStyle(el).fontSize) || 0;
        for (const c of candidates) {
          const cs = getComputedStyle(c);
          if (cs.display === 'none') continue;
          const sz = parseFloat(cs.fontSize) || 0;
          if (sz > bestSize) {
            best = c;
            bestSize = sz;
          }
        }
        return getComputedStyle(best);
      }

      const sectionTop = sec.y;
      const sectionBottom = sec.y + sec.h;
      const all = document.querySelectorAll('body *');
      const elements = [];
      const seenTexts = new Set();

      for (const el of all) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const elTop = r.y + window.scrollY;
        const elCenter = elTop + r.height / 2;
        if (elCenter < sectionTop || elCenter > sectionBottom) continue;

        const tag = el.tagName.toLowerCase();
        if (['script', 'style', 'link', 'meta', 'br', 'noscript', 'head'].includes(tag))
          continue;

        const innerText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        const isImage = tag === 'img' || tag === 'picture' || tag === 'svg';
        const isButton = tag === 'button' || tag === 'a';
        const isInput = tag === 'input' || tag === 'select' || tag === 'textarea';
        const isMedia = tag === 'video' || tag === 'iframe';
        const isHeading = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag);
        const hasOwnId = !!el.id;
        const hasBg =
          cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
          cs.backgroundColor !== 'transparent';
        const hasBgImg = cs.backgroundImage && cs.backgroundImage !== 'none';

        if (
          !isImage &&
          !isButton &&
          !isInput &&
          !isMedia &&
          !isHeading &&
          !hasOwnId &&
          !hasBg &&
          !hasBgImg
        ) {
          const directText = Array.from(el.childNodes)
            .filter((n) => n.nodeType === 3)
            .map((n) => n.textContent.trim())
            .join('')
            .trim();
          if (!directText) continue;
        }

        if (innerText && !isImage && !isButton && !isInput) {
          const sig = innerText + '|' + Math.round(r.y) + '|' + Math.round(r.x);
          if (seenTexts.has(sig)) continue;
          seenTexts.add(sig);
        }

        const textCs = innerText ? deepestTextStyle(el) : cs;
        let selectorPath = tag;
        if (el.id) selectorPath += '#' + el.id;
        else if (el.className && typeof el.className === 'string')
          selectorPath += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');

        elements.push({
          selector: selectorPath,
          id: el.id || null,
          tag,
          text: innerText.substring(0, 300) || null,
          x: Math.round(r.x),
          y: Math.round(r.y + window.scrollY) - sectionTop,
          w: Math.round(r.width),
          h: Math.round(r.height),
          font: textCs.fontFamily,
          size: textCs.fontSize,
          weight: textCs.fontWeight,
          style: textCs.fontStyle,
          lineHeight: textCs.lineHeight,
          color: textCs.color,
          textAlign: textCs.textAlign || cs.textAlign,
          background: hasBg ? cs.backgroundColor : null,
          backgroundImage: hasBgImg ? cs.backgroundImage : null,
          padding: cs.padding,
          margin: cs.margin,
          border:
            cs.borderTopWidth !== '0px' && cs.borderTopStyle !== 'none'
              ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`
              : null,
          borderRadius: cs.borderRadius !== '0px' ? cs.borderRadius : null,
          display: cs.display,
          transform: cs.transform !== 'none' ? cs.transform : null,
          src: el.currentSrc || el.src || null,
          alt: el.alt || null,
          href: el.href || null,
        });
      }
      return elements;
    }, { y: sd.mobile?.y || sd.y, h: sd.mobile?.h || sd.h });

    sd.mobileElements = mobileElements;
    sd.mobileElementCount = mobileElements.length;
  }

  // 9. Download all referenced images locally
  console.log('\n→ Collecting image URLs...');
  const allImageUrls = new Set();
  for (const sec of sectionData) {
    if (sec.sectionStyles?.backgroundImage) {
      const matches = sec.sectionStyles.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/g) || [];
      matches.forEach((m) => {
        const u = m.match(/url\(["']?([^"')]+)["']?\)/);
        if (u && u[1].startsWith('http')) allImageUrls.add(u[1]);
      });
    }
    for (const el of sec.elements || []) {
      if (el.src && el.src.startsWith('http')) allImageUrls.add(el.src);
      if (el.backgroundImage) {
        const matches = el.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/g) || [];
        matches.forEach((m) => {
          const u = m.match(/url\(["']?([^"')]+)["']?\)/);
          if (u && u[1].startsWith('http')) allImageUrls.add(u[1]);
        });
      }
    }
  }
  console.log(`  Found ${allImageUrls.size} unique image URLs`);

  console.log('→ Downloading images to assets/images/...');
  let downloaded = 0;
  let failed = 0;
  const imageMap = {}; // remote URL → local filename
  for (const imgUrl of allImageUrls) {
    const filename = safeFilename(imgUrl);
    const dest = path.join(out, 'assets', 'images', filename);
    if (fs.existsSync(dest)) {
      imageMap[imgUrl] = `assets/images/${filename}`;
      continue;
    }
    try {
      await downloadFile(imgUrl, dest);
      imageMap[imgUrl] = `assets/images/${filename}`;
      downloaded++;
    } catch (e) {
      failed++;
    }
  }
  console.log(`  ✓ ${downloaded} downloaded, ${failed} failed (kept as remote URLs)`);

  await browser.close();

  // 10. Write manifest
  const manifest = {
    url,
    projectName,
    crawledAt: new Date().toISOString(),
    desktopViewport: { width: 1500, height: 1000 },
    mobileViewport: { width: 390, height: 844 },
    headMeta,
    imageMap,
    sectionCount: sections.length,
    sections: sectionData,
  };
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log('\n✓ manifest.json saved');

  // 11. Copy templates
  const buildJsTemplate = fs.readFileSync(
    path.join(TEMPLATE_DIR, 'build.js.template'),
    'utf8'
  );
  fs.writeFileSync(path.join(out, 'build.js'), buildJsTemplate);
  console.log('✓ build.js copied');

  const claudeMdTemplate = fs.readFileSync(
    path.join(TEMPLATE_DIR, 'CLAUDE.md.template'),
    'utf8'
  );
  const claudeMd = claudeMdTemplate
    .replace(/\{\{PROJECT_NAME\}\}/g, projectName)
    .replace(/\{\{URL\}\}/g, url)
    .replace(/\{\{SECTION_COUNT\}\}/g, sections.length)
    .replace(/\{\{CRAWLED_AT\}\}/g, new Date().toISOString())
    .replace(/\{\{OUT_PATH\}\}/g, out)
    .replace(/\{\{SKILL_DIR\}\}/g, SKILL_DIR.replace(/\\/g, '/'));
  fs.writeFileSync(path.join(out, 'CLAUDE.md'), claudeMd);
  console.log('✓ CLAUDE.md generated');

  fs.writeFileSync(
    path.join(out, 'index.html'),
    `<!DOCTYPE html><html><head><title>${projectName}</title></head><body><p>Run <code>node build.js</code> after adding sections.</p></body></html>`
  );

  console.log('\n✅ Project initialized!\n');
  console.log('Next steps:');
  console.log(`  cd "${out}"`);
  console.log('  python -m http.server 8000');
  console.log('  # then tell Claude: "Read CLAUDE.md and start building section 1"');
  console.log('');
})().catch((err) => {
  console.error('\n❌ Init failed:', err);
  process.exit(1);
});
