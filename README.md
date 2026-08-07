# obsidian-graph-gif

Generate an animated graph of your Obsidian vault — a force-directed *knowledge graph* like Obsidian's built-in Graph View — as a looping **GIF** and **WebP**, ready to embed in a GitHub README, digital garden, or portfolio.

Two ways to use it:

- **[Obsidian plugin](plugin/)** — render from inside Obsidian, no external tools at all. Uses your live theme colors and Obsidian's own link index. *(new, working toward community-plugin submission)*
- **Standalone CLI** (this page) — a single Node.js script + ffmpeg, no Obsidian required. Scans your vault, builds the link graph, runs a physics simulation, and renders the animation.

<img src="https://obsidian.uinclis.de/graph.webp?v=2026-08-07" alt="Obsidian graph animation" width="800">

## How it works

1. Recursively scans an Obsidian vault for `.md` files
2. Extracts `[[wikilinks]]` and frontmatter (`tags`, `created_date`) → builds a node/edge graph (notes = nodes, links = edges)
3. Runs a [`d3-force`](https://github.com/d3/d3-force) simulation — charge, link, collide and centering forces
4. Renders each simulation step to a PNG frame with [`pureimage`](https://github.com/joshmarinacci/node-pureimage), a pure-JS canvas (no native build dependencies)
5. Encodes the frames into a looping GIF + WebP with `ffmpeg`

Nodes are colored by tag and sized by how many connections they have. Like Obsidian's Graph View it also shows tag nodes, attachments, unresolved links (as faded ghost nodes) and orphan notes — orphans drift into the loose halo around the connected core.

## Requirements

- **Node.js** 18 or newer
- **ffmpeg** installed on your system

## Setup

This folder is meant to live **inside your Obsidian vault** — the script scans its parent directory as the vault root:

```
YourVault/
├── ...your notes...
└── obsidian-graph-gif/      ← this repo
    └── generate-graph.js
```

```bash
npm install
node generate-graph.js
```

The animation is written to `public/graph.gif` and `public/graph.webp`.

For quick tuning there is a preview mode that runs the full simulation but renders only the settled final frame to `public/preview.png` (no GIF/WebP encoding):

```bash
PREVIEW=1 node generate-graph.js
```

### ffmpeg path

The script reads ffmpeg from the `FFMPEG_PATH` environment variable, falling back to a hard-coded Windows path. Point it at your own install:

```bash
# macOS / Linux
FFMPEG_PATH=/usr/bin/ffmpeg node generate-graph.js

# Windows (PowerShell)
$env:FFMPEG_PATH="C:\path\to\ffmpeg.exe"; node generate-graph.js
```

## Configuration

Tweak the constants at the top of [`generate-graph.js`](generate-graph.js):

| Constant          | Default     | Description                                        |
|-------------------|-------------|----------------------------------------------------|
| `W` × `H`         | 1600 × 933  | Canvas size in pixels                              |
| `SS`              | 3           | Supersample factor — render at `SS`×, downscale for anti-aliasing |
| `FPS`             | 15          | Frames per second                                  |
| `FRAMES`          | 170         | Total frames (≈ duration in seconds × `FPS`)       |
| `TICKS_PER_FRAME` | 2           | Simulation steps per frame — lower = slower motion |
| `MAX_NODES`       | 10000       | Cap on node count (keeps the most-connected)       |
| `WEBP_LOSSLESS`   | `true`      | Lossless WebP (pixel-exact) — `false` for smaller lossy q90 |
| `ZOOM`            | 1.00        | Camera fit — 1.0 fits the whole graph incl. orphan ring |

The Graph View settings themselves — filter toggles (tags, attachments, orphans, unresolved), forces, color groups and node/line size multipliers — are read from your vault's `.obsidian/graph.json` at run time, and Obsidian's Excluded files (`.obsidian/app.json`) are skipped, so the render follows your actual Graph View automatically. Built-in fallbacks apply when those files are missing.

## Self-hosting the output

To embed the animation in a README it needs a public URL. This repo ships a small nginx container that serves the `public/` folder:

```bash
docker compose up -d --build
```

It listens on port `8920`. Put it behind your reverse proxy:

```nginx
server {
    listen 443 ssl;
    server_name graph.example.com;

    ssl_certificate     /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://localhost:8920;
        proxy_set_header Host $host;
    }
}
```

Then embed it:

```html
<img src="https://graph.example.com/graph.webp" alt="Obsidian graph" width="800">
```

nginx serves the images with a 30-day immutable cache, and GitHub's camo proxy caches
embeds on its own — after re-rendering, bump the embed URL (`graph.webp?v=2`) so
viewers actually receive the new file.

## Alternative: convert a screen recording

If you'd rather record Obsidian's own Graph View, [`convert.sh`](convert.sh) turns a screen recording into the same optimized GIF + WebP:

```bash
docker exec obsidian-graph convert.sh /recordings/graph.mp4 [max_width] [fps]
```

## File structure

```
obsidian-graph-gif/
├── generate-graph.js    # main: vault → animated graph
├── convert.sh           # alternative: screen recording → GIF/WebP
├── Dockerfile           # nginx + ffmpeg image
├── docker-compose.yml   # serves public/ on port 8920
├── nginx.conf           # static file serving
├── recordings/          # drop screen recordings here
└── public/              # generated output (gitignored)
```

## Contributing

Issues and pull requests are welcome. Good starting points:

- Make the `ffmpeg` path portable — default to `ffmpeg` on `PATH`
- Make the vault path configurable instead of assuming the parent directory
- Expose options as CLI flags instead of editing constants
- Add labels or a color legend to the rendered animation
