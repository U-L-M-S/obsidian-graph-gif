# Animated Graph Export

An [Obsidian](https://obsidian.md) plugin that renders your vault's graph as a looping
**animated WebP** (and optionally GIF) — the force-directed graph settling into place,
just like the built-in Graph View, ready to embed in a GitHub README, digital garden,
or portfolio.

No ffmpeg, no screen recording, no external tools: the graph is simulated with
[d3-force](https://github.com/d3/d3-force), drawn on a canvas, and encoded entirely
inside Obsidian.

## What makes it faithful

- **Your Graph View settings** — filters (tags, attachments, orphans, unresolved links),
  force sliders, color groups and node/line size multipliers are read from the built-in
  Graph View's configuration (`graph.json`). Change them there, re-render here.
- **Your theme's colors** — node, tag, attachment, unresolved and line colors are probed
  from the live theme the same way Obsidian's own renderer does, so the export matches
  what *you* see, in any theme.
- **Obsidian's own link index** — nodes and edges come from the metadata cache
  (`resolvedLinks`/`unresolvedLinks`), so link resolution, duplicate names and tag
  merging behave exactly like the real graph.
- **Excluded files stay excluded** — Obsidian's "Excluded files" list is honored.

## Usage

Run the command **"Animated Graph Export: Render animated graph"** from the command
palette. A progress notice tracks the simulation and per-frame rendering; the result is
saved into your vault (default: `graph-animation.webp`).

## Settings

| Setting | Default | Notes |
|---|---|---|
| Output file name | `graph-animation` | vault-relative, extension appended |
| Follow Graph View settings | on | off → use the plugin's own force sliders |
| Width × height | 1600 × 900 | |
| Supersampling | 2 | render at N×, downscale — smoother edges |
| Frame rate / duration | 15 fps / 11 s | the animation is the layout settling |
| WebP quality | 0.9 | |
| Line opacity | 0.4 | translucent links build up density, like Obsidian |
| Also export GIF | off | 256-color fallback for places without WebP |

## Notes

- Rendering a large vault (thousands of nodes) takes a while — expect roughly a minute
  for a few thousand nodes at default settings. The UI stays responsive.
- The WebP is encoded by Chromium's canvas (lossy). For GitHub READMEs keep the file
  under ~10 MB.
- Desktop only for now.

## Development

```bash
cd plugin
npm install
npm run build   # produces main.js
```

Copy `main.js` + `manifest.json` into `<vault>/.obsidian/plugins/animated-graph-export/`
and enable the plugin in **Settings → Community plugins** (reload Obsidian first).

## Publishing status

Not yet in the community directory. The submission path (per the 2026 process):

1. Move this folder to a dedicated repository (`manifest.json` must be at the repo
   root of the default branch — a subfolder cannot be submitted).
2. Create a GitHub release whose tag exactly equals the manifest version (no `v`
   prefix) with `main.js` + `manifest.json` attached — that alone enables beta
   installs via [BRAT](https://github.com/TfTHacker/obsidian42-brat).
3. Submit the repo at community.obsidian.md (sign in, connect GitHub, "New plugin").
   The automated review (manifest/release/source/build checks) responds within
   minutes; approved plugins go live in-app within ~24 h.

## License

MIT
