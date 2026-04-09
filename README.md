# LPSnipe

Clone any landing page into section-by-section HTML/CSS for GoHighLevel (or any builder).

Drop a URL → get back 10 self-contained HTML files you can paste into GHL Custom Code blocks. Both desktop and mobile, pixel-matched against the live page.

## Quick start

```bash
# 1. Clone any landing page (run from the lpsnipe-skill folder, or use an absolute path)
node ./scripts/init.js \
  --url https://example.com/landing-page/ \
  --out ../my-new-clone

# 2. cd into the new project
cd ../my-new-clone

# 3. Start the dev server
python -m http.server 8000

# 4. Tell Claude: "Read CLAUDE.md and start building section 1"
```

That's it. Claude will read the manifest, build each section, screenshot, verify against the live page, and iterate until each section matches.

## What gets generated

```
my-new-clone/
├── CLAUDE.md            ← Project state + instructions for Claude
├── source.html          ← Full HTML of the live page
├── manifest.json        ← Computed styles + section coordinates
├── build.js             ← node build.js → index.html
├── index.html           ← Built preview
├── reference/           ← Live page screenshots (desktop + mobile + per-section)
└── sections/            ← The N section HTML files
```

## How it works

1. **`init.js`** loads the URL in headless Chromium, saves the source HTML, takes desktop + mobile full-page screenshots, walks the DOM to detect top-level "sections" (full-width children of `<body>` or elements with `<section>` tags), screenshots each section at desktop AND mobile, and extracts computed styles for every text/image/button/box element into `manifest.json`.

2. **Claude reads `manifest.json`** to know exactly what's in each section — fonts, sizes, colors, positions, image URLs, text content. No guessing.

3. **Claude builds one section at a time** using `templates/section.html` as the boilerplate, fills in real values from the manifest, and runs `verify.js` after every change.

4. **`verify.js`** screenshots the local section and the live section side by side. Claude reads both PNGs and visually confirms they match before moving on.

## Key files in this skill

- **`SKILL.md`** — Full instructions for Claude (read by Claude when invoked)
- **`scripts/init.js`** — Crawls a URL and scaffolds a new project
- **`scripts/crawl.js`** — Re-crawls an existing project (refresh manifest)
- **`scripts/screenshot.js`** — Per-section screenshots from live + local
- **`scripts/verify.js`** — Side-by-side compare local vs live for one section
- **`scripts/extract-styles.js`** — Re-extract computed styles for specific selectors
- **`templates/section.html`** — Boilerplate for new sections (scoped CSS, mobile media query)
- **`templates/CLAUDE.md.template`** — Per-project documentation template

## Why "snipe"

You point at a landing page, pull the trigger, and the rebuild happens fast. No back-and-forth. No guessing. No "let me check my work."

## Built from the lessons of a proof-of-concept rebuild

An earlier proof-of-concept rebuild took ~20 hours of back-and-forth to get right because we kept guessing. This skill packages all the things that worked into a single repeatable workflow so the next clone takes about 20 minutes instead.
