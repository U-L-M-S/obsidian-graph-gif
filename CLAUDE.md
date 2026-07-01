# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Node.js tool that renders an animated, force-directed graph of an Obsidian vault (like Obsidian's built-in Graph View) as a looping GIF + WebP — no browser, no screen recording. `generate-graph.js` is the entire tool; everything else is packaging (Docker serving) or an alternative input path (`convert.sh`).

## Commands

```bash
npm install                  # deps: d3-force, pureimage (pure JS, no native builds)
node generate-graph.js       # full pipeline → public/graph.gif + public/graph.webp
PREVIEW=1 node generate-graph.js  # settled final frame only → public/preview.png (fast visual tuning)
```

`ffmpeg` must be available: the script uses `FFMPEG_PATH` if set, else a hard-coded Windows winget path (`generate-graph.js:15`). There are no tests and no linter — verification is running the script and looking at the output.

Serving the output (nginx + ffmpeg container, port 8920):

```bash
docker compose up -d --build
docker exec obsidian-graph convert.sh /recordings/video.mp4 [max_width] [fps]   # alt: screen recording → GIF/WebP
```

## Architecture

`generate-graph.js` is a five-step pipeline; each step feeds the next in `main()`:

1. **Scan** — walks the vault for `.md` files plus attachments (`ATTACH_EXT`). The vault root is the **parent directory** (`path.resolve(__dirname, '..')`): this repo is designed to live inside an Obsidian vault. The walk skips dot-folders and any folder literally named `Obsidian-Graph` — that name is hard-coded self-exclusion; renaming this folder would make the script scan its own `node_modules`.
2. **Parse/build graph** — extracts `[[wikilinks]]` and tags (frontmatter + inline `#tags`). Nodes are keyed by note basename (so wikilinks resolve without paths); edges are deduped undirected pairs. To match Obsidian's Graph View the graph also contains tag nodes (`SHOW_TAGS`), attachment nodes (`SHOW_ATTACHMENTS`), unresolved-link ghost nodes (`INCLUDE_UNRESOLVED`) and orphans (`INCLUDE_ORPHANS`) — orphans get per-node jittered centering strength (seeded PRNG) so they form Obsidian's loose outer halo instead of a hard ring. `degree` is computed here and reused downstream: link strength, node radius, and the `MAX_NODES` ranking.
3. **Simulate** — d3-force. The `FORCES` config exposes Obsidian Graph View's "Kräfte" sliders as 0..1 values, lerped onto d3-force parameters in `runSimulation()` — tune the animation there, not in the raw d3 forces. One position snapshot is captured per frame; the animation *is* the simulation settling.
4. **Render** — pureimage draws each snapshot to a PNG in `frames/` (wiped and recreated each run). Frames are **supersampled** at `SS`× the output size; the anti-aliasing happens later when ffmpeg downscales with lanczos. `DRAW_SCALE` keeps node/line sizes proportional if you change `W`/`H`/`SS`. The camera transform is computed from the **final** snapshot, so the view stays fixed while nodes glide into place.
5. **Encode** — ffmpeg produces the primary WebP at `W`×`H` and a smaller GIF fallback at `GIF_W`×`GIF_H` (palette-based, floyd_steinberg dither).

All tuning knobs are constants at the top of the script (canvas size, `FPS`, `FRAMES`, `FORCES`, …); there are no CLI flags.

### Vault coupling

`COLOR_GROUPS` and the `FORCES` slider values replicate this vault's actual Graph View settings from `../.obsidian/graph.json` (color groups in query order, first match wins; forces normalized from Obsidian's slider ranges). When the user changes their Graph View colors or forces, re-read that file and update both constants to keep the render faithful.

### Serving

`docker-compose.yml` mounts `./public` as the nginx web root. `nginx.conf` serves images with a 30-day immutable cache — after regenerating `graph.webp`/`graph.gif` under the same name, clients and proxies may show the old version. The output is embedded publicly at `https://obsidian.uinclis.de/graph.webp`. `convert.sh` writes to `/usr/share/nginx/html` inside the container and falls back to `./public` when run standalone.

`frames/`, `public/`, and `node_modules/` are gitignored — never commit generated output.

## Git commits

Commits must be authored by `uinclis@outlook.de` and must never mention Claude, AI assistance, or include `Co-Authored-By` trailers (vault-wide rule; this repo may also be used standalone, so it is restated here).
