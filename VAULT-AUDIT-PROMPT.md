# Vault audit prompt

Paste everything below the horizontal rule into Claude Code **on the vault machine**
(run it from the vault root or from this repo folder). It collects every fact needed
to make `generate-graph.js` reproduce the real Graph View ("Graph-Ansicht") as
faithfully as possible, at maximum image quality. Review the report it produces,
then feed that report back into the next development session of this repo.

---

# Audit: make obsidian-graph-gif match my real Graph View at maximum image quality

## Context

This vault contains the repo `Obsidian-Graph/` (GitHub: obsidian-graph-gif). Its
`generate-graph.js` re-implements Obsidian's Graph View headlessly: vault scan →
d3-force → pureimage frames → ffmpeg WebP/GIF. Read `Obsidian-Graph/generate-graph.js`
and `Obsidian-Graph/CLAUDE.md` first so you know the current constants
(`FORCES`, `COLOR_GROUPS`, `SHOW_TAGS`, `SHOW_ATTACHMENTS`, `INCLUDE_ORPHANS`,
`INCLUDE_UNRESOLVED`, `BG`, `ZOOM`, `W`/`H`/`SS`, `nodeRadius()`, `nodeColor()`).

The goal: the rendered WebP should look like my actual global Graph View — dense
colored core (purple/green/orange/cream/pink groups), translucent gray link lines
that build up density, and the loose outer halo of orphan dots — with **image
quality as the top priority**. Your job is ONLY to collect facts and produce a
report with recommendations. **Do not modify `generate-graph.js`. Do not commit or
push anything.** Answer in English.

## Part 1 — Obsidian configuration (verbatim + decoded)

1. Dump the full contents of `.obsidian/graph.json`. Then decode it:
   - Every `colorGroups` entry **in array order** (first match wins): the exact
     `query` string, the query type (`tag:` / `path:` / `file:` / free text /
     regex / boolean operators — this matters because the repo currently only
     implements tag-prefix matching), `color.a`, and `color.rgb` converted to hex
     via `'#' + rgb.toString(16).padStart(6, '0')`.
   - The four force sliders, raw: `centerStrength` (0..1), `repelStrength`
     (0..20), `linkStrength` (0..1), `linkDistance` (30..500). Also give the
     normalized 0..1 values the repo's `FORCES` config expects:
     `center = centerStrength`, `repel = repelStrength / 20`,
     `link = linkStrength`, `linkDistance = (linkDistance − 30) / 470`.
   - Obsidian's internal transforms (for recalibrating the repo's lerp ranges):
     center/link strength pass through `curve(v) = (0.01^(1−v) − 0.01) / 0.99`
     before the simulation; repel becomes a charge of `−(repelStrength³)`;
     `linkDistance` is used raw. Report the transformed values too.
   - All display/filter keys: `search` (an active filter query would exclude
     files the repo currently includes!), `showTags`, `showAttachments`,
     `showOrphans`, `hideUnresolved`, `showArrow`, `textFadeMultiplier` (−3..3),
     `nodeSizeMultiplier` (0.1..5), `lineSizeMultiplier` (0.1..5), `scale`
     (saved zoom — the repo's `ZOOM` constant never reads it).
2. Dump `.obsidian/appearance.json` (`theme`, `cssTheme`, `accentColor`,
   `baseFontSize`, `enabledCssSnippets`, font families). State whether the app
   effectively runs dark (`obsidian`), light (`moonstone`), or `system` + OS mode.
3. If `cssTheme` is set: grep `.obsidian/themes/<cssTheme>/theme.css` — and every
   enabled snippet in `.obsidian/snippets/` — for `--graph-`, `.graph-view`,
   `--color-green`, `--color-yellow`, `--color-base-35`, `--text-muted`,
   `--text-normal`, `--text-faint`, `--text-accent`, `--interactive-accent`,
   `--accent-h|s|l`, `--background-primary`. Report every hit with its selector
   block (`body` / `.theme-dark` / `.theme-light`).
4. **Best-quality option (ask me to run it, it takes 30 seconds):** in Obsidian
   press Ctrl+Shift+I and paste in the Console, then give you the output:
   ```js
   const s = getComputedStyle(document.body);
   ['--graph-line','--graph-node','--graph-node-tag','--graph-node-attachment',
    '--graph-node-unresolved','--graph-node-focused','--graph-text',
    '--background-primary','--font-interface'
   ].map(v => v + ': ' + s.getPropertyValue(v).trim()).join('\n')
    + '\ndevicePixelRatio: ' + window.devicePixelRatio;
   ```
   These computed colors are the ground truth the render must use (the repo
   currently hard-codes `BG '#000000'`, edge `'#3a3a3a'`, node `'#b8b8b8'`, tag
   `'#6bcf6e'`, attachment `'#e2e578'`, unresolved `'#4b4b52'` — all from memory,
   none from my theme). Reference defaults of the stock dark theme, to compare
   against: bg `#1e1e1e`, line `#3f3f3f`, node `#b3b3b3`, text `#dadada`, tag
   `#44cf6e`, attachment `#e0de71`, unresolved `#666666` drawn at 50 % opacity.
5. From `.obsidian/app.json`: `userIgnoreFilters` (excluded files) and whether
   "Detect all file extensions" is on. From `.obsidian/core-plugins.json`:
   confirm `graph` is enabled. Dump `.obsidian/community-plugins.json` and flag
   anything graph-related. Obsidian version (Settings → About).

## Part 2 — Vault ground truth (to catch graph-construction drift)

1. Counts: total `.md` files; attachments by extension; distinct tags
   (frontmatter + inline); notes whose **basename** collides across folders
   (the repo merges those into one node — Obsidian does not); notes using
   markdown links `[text](note.md)` instead of wikilinks (the repo ignores
   them); notes using a singular `tag:` frontmatter key (also ignored).
2. Graphify content: I generate notes with the `graphify` CLI (`/graphify`,
   exports under `graphify-out/` incl. `obsidian/` and `wiki/`). List which
   Graphify-generated folders exist inside the vault, their note counts and
   how densely they interlink — my Graph View shows a separate dense
   "dandelion" ball of hundreds of tiny gray leaf nodes around one hub, and I
   want to know which folder/hub that is.
3. Confirm the repo folder inside the vault is literally named `Obsidian-Graph`
   (the scanner's self-exclusion depends on that exact name).

## Part 3 — Run the tool and compare

1. From `Obsidian-Graph/` run `PREVIEW=1 node generate-graph.js` (set
   `FFMPEG_PATH` if needed). Record: the console counts ("Found N notes, M
   attachments" and "X nodes, Y edges"), wall-clock time of the simulate and
   render steps, and keep `public/preview.png`.
2. Compare X/Y against Part 2's ground truth and my real graph: with my filter
   settings, Obsidian shows every indexed file (notes + attachments + tags +
   unresolved + orphans). Quantify and explain any gap.
3. Ask me for one clean reference screenshot of the Graph View after clicking
   fit-to-view / reset, saved as `Obsidian-Graph/reference.png`, plus the graph
   pane's pixel size. The next session will diff it against `preview.png`.

## Part 4 — Machine + delivery facts (image-quality budget)

1. `ffmpeg -version` (the winget 8.1 build): confirm libwebp is present and
   whether `-lossless 1` and `-preset drawing` are accepted. `node -v`.
2. Hardware: CPU model + core count, total RAM, free disk on this drive.
   Rendering cost is quadratic in the supersample factor `SS` (pure-JS canvas):
   frame buffers alone are 15.8 MB at SS=2 → 63 MB at SS=4, × 170 frames on
   disk. Estimate from the preview timing how long a full run would take at
   SS=3 and SS=4, and at 30 fps (double frames).
3. Current `public/graph.webp` and `public/graph.gif` file sizes; every place
   the WebP is embedded (README `width=800`, obsidian.uinclis.de page, …) with
   the CSS width at each, the page background color there, and my monitor
   resolution / display scaling. My acceptable max file size for the embed.
4. Note: nginx serves the output with a 30-day immutable cache — state how a
   re-rendered file reaches viewers (filename versioning vs purge).

## Part 5 — Deliverable

Write everything into `Obsidian-Graph/GRAPH-FIDELITY-REPORT.md` (report only —
no code changes, no commits) with these sections:

- **A. Raw dumps** — graph.json, appearance.json, CSS hits, devtools output.
- **B. Decoded values** — colorGroups table (order, query, semantics, hex),
  forces (raw / normalized / transformed), display multipliers, effective
  theme palette.
- **C. Mismatch table** — one row per divergence between the vault truth and
  `generate-graph.js` (constant, current value, correct value, impact
  high/medium/low). Include the not-implemented features: `search` filter,
  `nodeSizeMultiplier`, `lineSizeMultiplier`, `showArrow`,
  `textFadeMultiplier`, saved `scale`, translucent line rendering,
  theme-derived colors, background color.
- **D. Machine + embed facts** — everything from Part 4, plus preview timing.
- **E. Recommendations, prioritized** — what to change for maximum image
  quality within this machine's budget: target `W`/`H`/`SS` (consider the
  real embed width × devicePixelRatio), WebP lossless vs `-quality 90+`
  (lossy WebP is YUV 4:2:0 — chroma is half-res, which visibly bleeds on
  1–3 px colored nodes over a dark background), GIF dither mode, FPS/frames,
  line alpha for density buildup, whether labels/arrows are worth adding at
  my zoom level.

Length is fine — completeness beats brevity. If a file is missing or a step
fails, say so explicitly in the report instead of guessing.
