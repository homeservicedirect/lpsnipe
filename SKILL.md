# LPSnipe — Landing Page Cloning Skill

Clone any landing page from a URL into a section-by-section HTML/CSS rebuild that's ready to paste into GoHighLevel (or any builder) Custom Code blocks.

**Platform-agnostic.** Tested on Unbounce (12/12 sections detected), Stripe (17 sections detected — `<section>` tags + custom CSS), and works on any site with semantic markup or full-width visual blocks. Detection is based on **visual scoring** (background, dimensions, parent context, headings) — not platform-specific selectors.

## When to use this skill

The user wants to recreate a landing page they found (their old one, a competitor's, an inspiration) as section-by-section HTML/CSS for GHL or another no-code builder. They'll give you a URL or an HTML file.

## When NOT to use this skill

- The user just wants design ideas, not a clone
- The user wants to redesign / redesign decisions (use copywriting/design-md instead)
- The user wants a new page from scratch (use stitch-skills or copywriting)

## Core philosophy

**The hard part of cloning a landing page is knowing exactly what's in it.** Every minute spent guessing fonts/sizes/colors/positions is a minute wasted. This skill replaces guessing with three things:

1. **Crawl the live page** with Playwright and save:
   - The full source HTML (`source.html`)
   - Per-section screenshots at desktop AND mobile
   - A JSON manifest with computed styles for every text/image/box element
2. **Build sections one at a time** using the manifest, never guessing
3. **Verify visually** with side-by-side screenshots after every change — Claude reads the screenshot file and confirms it matches the live page before claiming done

## File layout this skill creates

```
{project-folder}/
├── CLAUDE.md                  ← Per-project state, generated from template
├── source.html                ← Full HTML of the live page (after lazy-load scroll)
├── manifest.json              ← Per-element computed styles + section coordinates
├── build.js                   ← Concatenates sections/ → index.html
├── index.html                 ← Built preview (run `node build.js` to update)
├── reference/                 ← Live screenshots
│   ├── desktop-full.png
│   ├── mobile-full.png
│   ├── desktop-section-{n}.png
│   └── mobile-section-{n}.png
├── assets/
│   └── images/                ← All referenced images downloaded locally
├── sections/                  ← The N section HTML files (your output)
│   └── section-01-{name}.html
└── work/                      ← Throwaway screenshots from verify (delete when done)
```

## What `init.js` extracts into `manifest.json`

For every visible element in every section:
- **Position & dimensions** — x, y (relative to section + absolute), w, h
- **Typography** — font-family, font-size, font-weight, font-style, line-height, letter-spacing, color, text-align, text-transform (drilled into the deepest descendant with the largest font-size, so inline-styled span chains work)
- **Layout** — display, position, z-index, opacity, transform, flex-direction, gap, grid-template-columns
- **Background** — background-color, background-image, background-size, background-position
- **Box model** — padding, margin, border, border-radius, box-shadow
- **Semantic** — tag, id, className, full text content, src, srcset, alt, href, input type, placeholder
- **Mobile transforms** — separate capture of any element with `transform: scale()` on mobile, with the deepest text descendant's font-size, so you can compute the actual rendered size

For the section itself:
- Section-level background (color + image), padding, border

For the page:
- `<head>` metadata: title, description, viewport, favicon, Google Fonts links, external stylesheets, Open Graph tags
- `imageMap`: every remote image URL → local downloaded path in `assets/images/`

## Workflow — start to finish

### Step 1: Initialize a project from a URL

```bash
node <lpsnipe-skill>/scripts/init.js \
  --url https://example.com/lp/ \
  --out /path/to/{project-folder} \
  --name "Project Name"
```

This will (in order):
1. Create folder structure with `sections/`, `reference/`, `assets/images/`, `work/`
2. Crawl the URL at desktop viewport (1500×1000) with Playwright
3. **Auto-scroll the page** to trigger lazy-loaded content
4. Save `source.html` (post-scroll, so dynamic content is included)
5. Save `reference/desktop-full.png`
6. Detect sections via the visual scoring algorithm (see "How section detection works" below)
7. Screenshot each section at desktop
8. Extract every visible element's computed styles into `manifest.json`
9. Crawl again at mobile viewport (390×844) with iPhone user agent
10. Save `reference/mobile-full.png` + per-section mobile screenshots
11. Capture any mobile-specific `transform: scale()` values + the descendant font-size they're scaling
12. Download every referenced image to `assets/images/` and write `imageMap`
13. Extract `<head>` metadata
14. Copy `templates/build.js.template` → `build.js`
15. Generate `CLAUDE.md` from template

After init, start a Python server in the project folder and tell Claude to read CLAUDE.md.

## How section detection works

The init script uses a **visual scoring algorithm** to find sections — no platform-specific selectors. It walks every element in `<body>` and scores each one:

| Signal | Score |
|---|---|
| `<section>` tag | +100 |
| `<header>`, `<footer>`, `<nav>`, `<main>` | +60 |
| `<article>` | +40 |
| Element has its own background color or image | +50 |
| Element width matches viewport width (full-bleed) | +30 |
| Element is direct child of `<body>` or `<main>` | +40 |
| Element contains `<h1>`/`<h2>`/`<h3>` | +25 |
| `id` matches `lp-pom-block-` (Unbounce) | +60 |
| `id` matches `section-` or `block-` | +40-50 |
| `class` contains `section`/`block`/`hero`/`banner`/`footer`/`header` | +25 |
| Same dimensions as parent (= wrapper) | -30 |
| Inside another element with its own background (= inner content) | -20 |
| Text-only with height < 200px (= label, not section) | -30 |
| Height > 3000px (= probably a wrapper) | -25 |

After scoring, candidates within 50 points of an outer ancestor get **promoted** to the outer one (so we pick the hero, not the form card inside it). Then we greedy-select non-overlapping winners sorted by score, fill any Y gaps, and sort by Y position.

**Result:** 12/12 sections on a test Unbounce landing page, 17 sections on Stripe's `/payments` page (including their custom-class `<section>` blocks), all without any platform-specific code.

### Step 2: Read the manifest + decide section boundaries

```bash
cat manifest.json
```

The manifest groups elements by detected section. If the auto-detection misses a section split (rare but happens with sites that use 1 big container), you can manually edit `manifest.json` and re-run `screenshot.js` to regenerate per-section reference shots.

### Step 3: Build sections one at a time

For each section in the manifest:

1. Read the section's screenshot in `reference/desktop-section-{n}.png` AND `reference/mobile-section-{n}.png`
2. Read the section's element data from `manifest.json` (text content, positions, fonts, colors)
3. Copy `templates/section.html` to `sections/section-{NN}-{name}.html`
4. Replace placeholder values with the manifest data
5. Run the build + verify step (Step 4)
6. Iterate until verify passes

**Always build ONE section at a time. Never try to do all 10 at once.**

### Step 4: Build + verify after EVERY edit

```bash
node build.js && node <lpsnipe-skill>/scripts/verify.js \
  --section {N} \
  --viewport desktop
```

This:
- Rebuilds `index.html` from `sections/`
- Takes a screenshot of section N at `http://localhost:8000/`
- Saves it to `work/local-section-{n}-desktop.png`
- Reports the bounding box dimensions vs the live reference

You then **read both files** (`work/local-section-{n}-desktop.png` and `reference/desktop-section-{n}.png`) and compare them visually before responding to the user. If they don't match, fix and re-run.

Repeat for `--viewport mobile`.

### Step 5: Extract live computed styles when something looks off

If a font size or color is wrong and you can't tell from the manifest, run:

```bash
node <lpsnipe-skill>/scripts/extract-styles.js \
  --url https://example.com/lp/ \
  --selectors "#some-id, .some-class" \
  --viewport mobile
```

This re-fetches the live page and prints exact computed styles for the selectors you ask about. Use it as the source of truth when the manifest is missing data.

### Step 6: Clean up at the end

Once all sections are done and verified:

```bash
rm -rf work/
```

The `work/` folder is throwaway. Don't commit it. Don't let it accumulate — large screenshots will bloat the folder and may cause API request size errors.

---

## Critical rules

1. **Never guess.** Pull every value from `manifest.json` or by re-extracting from the live page. The crawler captured everything for a reason.
2. **Always verify with screenshots.** After any CSS edit, take a Playwright screenshot of localhost AND read the file. Compare visually to the reference screenshot before claiming done.
3. **Use `deviceScaleFactor: 1`** for all screenshots. High-DPI screenshots are 4-8MB each and will bloat the folder + cause 20MB API request limits to fail.
4. **One section at a time.** Don't batch. Don't claim "all sections done" without per-section verification.
5. **Mobile uses the same source data.** The crawler captures mobile separately. For each section build, do desktop FIRST, verify, THEN do mobile, verify. Never try mobile + desktop in the same edit.
6. **Mobile font sizes:** if the source uses `transform: scale()` on text elements, multiply `font-size × scale matrix value` to get the actual rendered size. The `extract-styles.js` script reports this automatically.
7. **Delete `work/` screenshots after verification.** They're throwaway. Never commit them.
8. **Each section is self-contained** with a unique class prefix (`.lps-s1` through `.lps-sN`). All CSS scoped under the prefix so sections don't bleed.
9. **Form fields are NEVER hardcoded** if the page is for GHL. Use a `<div class="lps-form-slot">` placeholder with a clearly-commented mock form that gets deleted when the GHL form is dropped in.
10. **Read `CLAUDE.md` in the project folder** at the start of every chat to know what's been done and what's next.

---

## Section template

Each section file uses this boilerplate (see `templates/section.html`):

```html
<!-- ================================================== -->
<!-- SECTION {N}: {NAME}                                 -->
<!-- Source: {block-id from manifest}                    -->
<!-- ================================================== -->

<link href="https://fonts.googleapis.com/css2?family={FONTS}&display=swap" rel="stylesheet">

<style>
  /* ---------- SCOPED RESET ---------- */
  .lps-s{N}, .lps-s{N} * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }
  .lps-s{N} img { display: block; max-width: 100%; }
  .lps-s{N} a { text-decoration: none; }

  /* ---------- DESKTOP — section block matches source ---------- */
  .lps-s{N} {
    width: 100%;
    background: {bg-color or image};
  }
  .lps-s{N}-inner {
    max-width: {container-width}px;
    margin: 0 auto;
    position: relative;
    height: {block-height}px;
  }

  /* {Add per-element absolute-positioned rules here, pulled from manifest} */

  /* ---------- MOBILE ---------- */
  @media (max-width: 900px) {
    .lps-s{N}-inner {
      height: auto;
      padding: 30px 16px;
    }
    /* {Reset all position:absolute → static, set responsive font sizes} */
  }
</style>

<div class="lps-s{N}">
  <div class="lps-s{N}-inner">
    <!-- Section markup -->
  </div>
</div>
```

---

## Script reference

| Script | Purpose | Inputs |
|---|---|---|
| `init.js` | Scaffolds a new project from a URL | `--url`, `--out` |
| `crawl.js` | Re-runs the crawler on an existing project (refresh manifest) | `--out` |
| `screenshot.js` | Takes per-section screenshots from live and/or local | `--out`, `--viewport`, `--target` |
| `verify.js` | Side-by-side screenshot comparison for a section | `--out`, `--section`, `--viewport` |
| `extract-styles.js` | Re-extracts computed styles for specific selectors from a live URL | `--url`, `--selectors`, `--viewport` |
| `build.js` | Concatenates `sections/*.html` → `index.html` | (run from project folder) |

All scripts are pure Node.js + Playwright, no build step required. They live at `lpsnipe-skill/scripts/` and you call them by absolute path from any project folder.

---

## Past mistakes (from the proof-of-concept project)

1. **Guessing fonts.** The Unbounce source had Raleway 36px/700 for the tagline; I guessed Lato 900 and it looked too thick. Always read the source's inline `style="font-family: ..."` values.
2. **Skipping verification.** Several rounds of "is it done? no, here's a screenshot" because I claimed done without screenshotting. Always run verify.js + read both files before responding.
3. **High-DPI screenshots.** I used `deviceScaleFactor: 2` and the folder bloated to 80MB+ which caused API request size errors. Use `deviceScaleFactor: 1`.
4. **Trying to do mobile and desktop together.** Mobile has different font sizes, different element ordering, sometimes different content (text-163 hidden, image-388 shown). Always do desktop first, verify, THEN mobile.
5. **Hardcoding form fields when the user said not to.** Use `lps-form-slot` placeholder.
6. **Not reading CLAUDE.md at the start of a new chat.** It has the project state. Read it first every time.
7. **Forgetting to translate `transform: scale()` to direct font sizes** when going from absolute-positioned source to responsive flex/grid output. Multiply the source's font-size by the scale matrix value and use that as the direct font-size in your responsive CSS.

---

## Example output

A successful clone has 10 sections, full desktop + mobile, every value pulled from source (no guessed fonts, sizes, or colors). After running the workflow, the generated `CLAUDE.md` in your project folder is the source of truth for that project's state. **This is the standard to match for any new project.**
