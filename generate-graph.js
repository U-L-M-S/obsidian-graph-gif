#!/usr/bin/env node
/**
 * generate-graph.js
 * Reads Obsidian vault notes → extracts wikilinks → builds graph
 * → d3-force simulation → renders the settling animation → ffmpeg GIF + WebP
 *
 * Layout strategy mirrors the Obsidian Digital Garden graph (graphScript.njk):
 * real d3-force with charge / link / collide / center / radial forces.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const FFMPEG = process.env.FFMPEG_PATH ||
  'C:\\Users\\uis\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1-full_build\\bin\\ffmpeg.exe';
const pureimage = require('pureimage');

const VAULT      = path.resolve(__dirname, '..');
const FRAMES_DIR = path.join(__dirname, 'frames');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ── Vault-coupled settings — read from ../.obsidian at run time ──────────────
// graph.json supplies the Graph View toggles, forces, color groups and size
// multipliers; app.json supplies the "Excluded files" filters. The fallbacks
// below replicate this vault's audited state (Obsidian 1.12.7, 2026-08-07) so
// the script still works standalone.
function readVaultJson(name) {
  try { return JSON.parse(fs.readFileSync(path.join(VAULT, '.obsidian', name), 'utf-8')); }
  catch { return null; }
}
const GRAPH_CFG = readVaultJson('graph.json');
const APP_CFG   = readVaultJson('app.json');

const W          = 1600;  // final output width  (WebP) — 2× the 800px README embed, sharp on HiDPI
const H          = 933;   // final output height (WebP)
const SS         = 3;     // supersample factor — render large, downscale → anti-aliasing
const RW         = W * SS; // render-canvas width
const RH         = H * SS; // render-canvas height
const GIF_W      = 800;   // GIF (fallback only) downscaled further to keep file size down
const DRAW_SCALE = (W / 1200) * SS; // node/line sizes, proportional to the original 1200px design
const FPS        = 15;
const FRAMES     = 170;   // ~11 seconds
const TICKS_PER_FRAME = 2; // sim steps per frame — 2 lets the layout fully settle within FRAMES
const MAX_NODES  = 10000; // effectively no cap — include all nodes
const INCLUDE_ORPHANS    = GRAPH_CFG?.showOrphans ?? true;        // loose outer halo, like Obsidian
const INCLUDE_UNRESOLVED = !(GRAPH_CFG?.hideUnresolved ?? false); // ghost nodes for [[links]] without a note
const BG         = '#000000'; // --background-primary of the Vanilla AMOLED theme (true black)
const ZOOM       = 1.00;  // 1.0 fits the whole graph incl. orphan ring, like Obsidian's fit view
const PREVIEW    = !!process.env.PREVIEW; // render only the settled final frame → public/preview.png
const WEBP_LOSSLESS = false; // VP8L is pixel-exact but ~40 MB at 1600px — too heavy for a README
                             // embed. Lossy q78 at 1600px keeps the chroma plane at 800px, which
                             // exactly covers the README's 800px display width (no visible bleed).

// Force layout — Obsidian's Graph View "Kräfte" sliders, normalized to 0..1:
// centerStrength and linkStrength are stored 0..1 already, repelStrength is
// stored 0..20, linkDistance 30..500 px. Obsidian's engine is closed-source,
// so the values are lerped onto d3-force parameters in runSimulation().
const FORCES = GRAPH_CFG ? {
  center:       GRAPH_CFG.centerStrength,            // Zentrierkraft   — pull toward the centre
  repel:        GRAPH_CFG.repelStrength / 20,        // Abstoßungskraft — node-to-node repulsion
  link:         GRAPH_CFG.linkStrength,              // Linkkraft       — attraction along links
  linkDistance: (GRAPH_CFG.linkDistance - 30) / 470, // Linkabstand     — desired link length
} : { center: 0.30, repel: 0.70, link: 1.00, linkDistance: 0.0213 }; // audited: 0.3 / 14 / 1 / 40

// Graph View filter toggles and display multipliers from graph.json.
const SHOW_TAGS        = GRAPH_CFG?.showTags        ?? true;
const SHOW_ATTACHMENTS = GRAPH_CFG?.showAttachments ?? true;
const NODE_SIZE_MULT   = GRAPH_CFG?.nodeSizeMultiplier ?? 1; // "Knotengröße" slider
const LINE_SIZE_MULT   = GRAPH_CFG?.lineSizeMultiplier ?? 1; // "Kantenstärke" slider
if (GRAPH_CFG?.search?.trim()) {
  console.warn(`Warning: graph.json has an active search filter (${JSON.stringify(GRAPH_CFG.search.trim())}) — not implemented, rendering unfiltered.`);
}

// Obsidian's "Excluded files" (Settings → Files & links): invisible to the real
// Graph View, so the scan must skip them too.
const IGNORE_FILTERS = (APP_CFG?.userIgnoreFilters ?? [
  'graphify-out/cache/', 'assets/', 'graphify-out/chunks/',
  'archive\\GFN-Ausbildungsnachweis\\wochen', 'WhatsApp/',
]).map(f => f.replace(/\\/g, '/').trim()).filter(Boolean);
const ATTACH_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|pdf|mp[34]|m4a|flac|og[gv]|opus|wav|webm|mov|mkv|canvas|base|excalidraw)$/i;

// ── 1. Collect all .md files (+ attachments) ─────────────────────────────────
function collectNotes(dir) {
  const notes = [];
  const attachments = [];
  const skipNames = new Set(['Obsidian-Graph', 'obsidian-graph-gif', 'node_modules']);
  const ignored = rel => IGNORE_FILTERS.some(f => rel.startsWith(f) || (rel + '/').startsWith(f));
  function walk(d) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || skipNames.has(e.name)) continue;
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p).split(path.sep).join('/');
      if (ignored(rel)) continue;
      if (e.isDirectory()) {
        if (path.resolve(p) === __dirname) continue; // self-exclusion by path — survives renames
        walk(p);
      }
      else if (e.name.endsWith('.md')) notes.push(p);
      else if (ATTACH_EXT.test(e.name)) attachments.push(e.name);
    }
  }
  walk(dir);
  return { notes, attachments };
}

// ── 2. Parse a note ───────────────────────────────────────────────────────────
function parseNote(filePath) {
  let content;
  try { content = fs.readFileSync(filePath, 'utf-8'); } catch { return null; }

  const name = path.basename(filePath, '.md');
  const links = new Set();
  const linkRe = /\[\[([^\]|#\n]+)/g;
  let m;
  while ((m = linkRe.exec(content)) !== null) {
    const l = m[1].trim();
    if (l) links.add(l);
  }

  // Parse a frontmatter list property (block list or inline [a, b] array)
  const fmList = (fm, prop) => {
    const block = fm.match(new RegExp(`^${prop}:\\s*\\r?\\n((?:[ \\t]+-[ \\t]+[^\\r\\n]+\\r?\\n?)*)`, 'm'));
    if (block) {
      return (block[1].match(/[ \t]+-[ \t]+([^\r\n]+)/g) || [])
        .map(t => t.replace(/^[ \t]+-[ \t]+/, '').trim());
    }
    const inline = fm.match(new RegExp(`^${prop}:\\s*\\[([^\\]]+)\\]`, 'm'));
    if (inline) return inline[1].split(',').map(t => t.trim().replace(/['"]/g, ''));
    return [];
  };

  let tags = [];
  let aliases = [];
  let createdDate = null;
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const fm = fmMatch[1];
    tags = fmList(fm, 'tags');
    aliases = fmList(fm, 'aliases').filter(Boolean);
    const dateMatch = fm.match(/created_date:\s*(\S+)/);
    if (dateMatch) createdDate = dateMatch[1];
  }

  // Inline body tags (#foo/bar) count too, like Obsidian's graph
  const body = fmMatch ? content.slice(fmMatch[0].length) : content;
  const bodyTags = body.match(/(?:^|\s)#([A-Za-zÄÖÜäöüß][\w/äöüÄÖÜß-]*)/g) || [];
  for (const bt of bodyTags) tags.push(bt.trim().replace(/^#/, ''));

  return { name, links: [...links], tags: [...new Set(tags)], aliases, createdDate };
}

// ── 3. Build graph ────────────────────────────────────────────────────────────
function buildGraph(parsed, attachments) {
  const nodeMap  = new Map(); // lowercased name → id (Obsidian links are case-insensitive)
  const aliasMap = new Map(); // lowercased frontmatter alias → id
  const nodes    = [];
  const norm = s => s.toLowerCase();
  const addNode = (key, node) => {
    const id = nodes.length;
    nodeMap.set(norm(key), id);
    nodes.push({ ...node, id, degree: 0 });
    return id;
  };

  for (const note of parsed) {
    if (!nodeMap.has(norm(note.name))) {
      const id = addNode(note.name, note);
      for (const a of note.aliases || []) {
        if (!aliasMap.has(norm(a))) aliasMap.set(norm(a), id);
      }
    }
  }
  if (SHOW_ATTACHMENTS) {
    // Keyed by full filename (with extension) — that's how ![[img.png]] resolves
    for (const a of attachments) {
      if (!nodeMap.has(norm(a))) addNode(a, { name: a, links: [], tags: [], attachment: true });
    }
  }

  // Resolve a wikilink target like Obsidian: strip any path and #heading,
  // match case-insensitively, then fall back to frontmatter aliases.
  const resolve = l => {
    const base = norm(l.split('/').pop().trim());
    let j = nodeMap.get(base);
    if (j === undefined) j = nodeMap.get(base + '.md');
    if (j === undefined) j = aliasMap.get(base);
    return j;
  };

  const seen  = new Set();
  const edges = [];
  const addEdge = (i, j) => {
    if (i === j) return;
    const key = Math.min(i, j) + '_' + Math.max(i, j);
    if (seen.has(key)) return;
    seen.add(key);
    edges.push([i, j]);
    nodes[i].degree++;
    nodes[j].degree++;
  };

  const noteCount = parsed.length; // tag/attachment/ghost nodes have no outgoing links
  for (let i = 0; i < noteCount; i++) {
    for (const l of nodes[i].links) {
      let j = resolve(l);
      if (j === undefined && INCLUDE_UNRESOLVED) {
        j = addNode(l.split('/').pop().trim(), { name: l, links: [], tags: [], unresolved: true });
      }
      if (j === undefined) continue;
      addEdge(i, j);
    }
    if (SHOW_TAGS) {
      for (const t of nodes[i].tags || []) {
        let j = nodeMap.get(norm('#' + t)); // tags merge case-insensitively, like Obsidian
        if (j === undefined) j = addNode('#' + t, { name: '#' + t, links: [], tags: [], tagNode: true });
        addEdge(i, j);
      }
    }
  }

  return { nodes, edges };
}

// Keep only the nodes in `keepSet`, dropping dangling edges and re-indexing.
function keepNodes(nodes, edges, keepSet) {
  const remap = new Map();
  const newNodes = [];
  for (let i = 0; i < nodes.length; i++) {
    if (keepSet.has(i)) { remap.set(i, newNodes.length); newNodes.push(nodes[i]); }
  }
  const newEdges = edges
    .filter(([i, j]) => keepSet.has(i) && keepSet.has(j))
    .map(([i, j])    => [remap.get(i), remap.get(j)]);
  newNodes.forEach((n, i) => { n.id = i; });
  return { nodes: newNodes, edges: newEdges };
}

// ── 4. d3-force simulation ────────────────────────────────────────────────────
// d3-force layout driven by the FORCES config, which mirrors Obsidian's Graph
// View "Kräfte" sliders (center / repel / link / link-distance). A forceX/forceY
// pull toward the centre stands in for Obsidian's centre force, plus a collision
// force keeps nodes from overlapping.
// Small seeded PRNG so runs are reproducible (used to soften the orphan ring).
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function runSimulation(nodes, edges) {
  const d3 = await import('d3-force');

  const links = edges.map(([i, j]) => ({ source: i, target: j }));

  // Identical orphans all settle at the same equilibrium radius → a hard circle.
  // Jitter each orphan's centering strength so they spread into the loose,
  // scattered halo Obsidian shows instead.
  const rng = mulberry32(42);
  for (const n of nodes) n.centerK = n.degree === 0 ? 1.0 + 0.35 * rng() : 1;

  // Map the Obsidian-style 0..1 force sliders onto d3-force parameters.
  const lerp = (a, b, t) => a + (b - a) * t;
  const centerStrength = lerp(0.005, 0.16, FORCES.center);   // Zentrierkraft  → forceX/Y
  const chargeStrength = -lerp(30, 450, FORCES.repel);       // Abstoßungskraft → charge
  const linkStrengthK  = lerp(0.3, 1.2, FORCES.link);        // Linkkraft → link-strength factor
  const linkDistance   = lerp(30, 500, FORCES.linkDistance); // Linkabstand → Obsidian's raw px range

  // d3's default link strength is 1/min(endpoint degrees); scale it by the slider.
  const linkStrength = l => {
    const s = typeof l.source === 'object' ? l.source : nodes[l.source];
    const t = typeof l.target === 'object' ? l.target : nodes[l.target];
    return linkStrengthK / Math.min(s.degree || 1, t.degree || 1);
  };

  const sim = d3.forceSimulation(nodes)
    .velocityDecay(0.55) // extra friction — nodes glide into place instead of snapping
    .force('charge',  d3.forceManyBody().strength(chargeStrength))
    .force('center',  d3.forceCenter(0, 0).strength(0.5))
    .force('link',    d3.forceLink(links).distance(linkDistance).strength(linkStrength))
    .force('collide', d3.forceCollide(d => nodeRadius(d) + 8).iterations(3))
    .force('x',       d3.forceX(0).strength(n => centerStrength * n.centerK))
    .force('y',       d3.forceY(0).strength(n => centerStrength * n.centerK))
    .stop();

  // Capture a snapshot of every node's position per animation frame so the
  // camera (scale/offset) can stay fixed while the layout settles.
  const snapshots = [];
  for (let f = 0; f < FRAMES; f++) {
    snapshots.push(nodes.map(n => [n.x, n.y]));
    sim.tick(TICKS_PER_FRAME);
    if (f % 15 === 0) process.stdout.write(`  Simulating ${Math.round(f / FRAMES * 100)}%\r`);
  }
  console.log('  Simulating 100%   ');
  return snapshots;
}

// ── 5. Node radius — sqrt(degree), like the Digital Garden graph ─────────────
function nodeRadius(node) {
  return (0.7 + 0.55 * Math.sqrt(node.degree || 0)) * NODE_SIZE_MULT;
}

// ── 6. Node color by tags / name ──────────────────────────────────────────────
// Color groups come from graph.json (same order — first match wins, like
// Obsidian); only tag: queries are supported, other query types are skipped
// with a warning. Base palette = the vault theme's effective Graph View colors
// (Vanilla AMOLED only overrides background and line; node/tag/attachment/
// unresolved resolve to Obsidian's stock dark values).
const NODE_COLOR       = '#b3b3b3';   // --graph-node
const TAG_COLOR        = '#44cf6e';   // --graph-node-tag
const ATTACH_COLOR     = '#e0de71';   // --graph-node-attachment
const UNRESOLVED_COLOR = '#66666680'; // --graph-node-unresolved, drawn at 50 % alpha
const EDGE_COLOR       = 'rgba(54, 54, 54, 0.4)'; // --graph-line #363636 — translucent so overlapping links build up density
const DAILY_COLOR      = '#cbc5b9';

function parseColorGroups(groups) {
  const parsed = [];
  for (const g of groups) {
    const m = g.query.trim().match(/^tag:#?(\S+)$/);
    if (m) parsed.push([m[1].toLowerCase(), '#' + g.color.rgb.toString(16).padStart(6, '0')]);
    else console.warn(`Warning: color group query ${JSON.stringify(g.query)} is not a plain tag: query — skipped.`);
  }
  return parsed;
}
const COLOR_GROUPS = GRAPH_CFG?.colorGroups?.length ? parseColorGroups(GRAPH_CFG.colorGroups) : [
  ['daily',      DAILY_COLOR],
  ['informatik', '#a747ff'],
  ['wirtschaft', '#ff9e33'],
  ['excalidraw', '#49a5df'],
  ['finanzen',   '#ff2d95'],
  ['whatsapp',   '#00e676'],
];

function nodeColor(node) {
  if (node.tagNode)     return TAG_COLOR;
  if (node.attachment)  return ATTACH_COLOR;
  if (node.unresolved)  return UNRESOLVED_COLOR;
  for (const [prefix, color] of COLOR_GROUPS) {
    for (const tag of (node.tags || [])) {
      const t = tag.toLowerCase();
      if (t === prefix || t.startsWith(prefix + '/')) return color;
    }
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(node.name)) return DAILY_COLOR; // daily without tag
  return NODE_COLOR;
}

// ── 7. Camera transform — fit the settled layout to the render canvas ────────
function computeTransform(finalSnapshot) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of finalSnapshot) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const pad    = RW * 0.04;
  const rangeX = maxX - minX || 1;
  const rangeY = maxY - minY || 1;
  // ZOOM > 1 pushes the outermost orphans to (or past) the frame edge, matching
  // Obsidian's default framing where the halo is partially cropped.
  const scale  = Math.min((RW - pad * 2) / rangeX, (RH - pad * 2) / rangeY) * ZOOM;
  const offX   = (RW - rangeX * scale) / 2 - minX * scale;
  const offY   = (RH - rangeY * scale) / 2 - minY * scale;
  return { scale, offX, offY };
}

// ── 8. Render one frame ───────────────────────────────────────────────────────
async function renderFrame(snapshot, nodes, edges, transform, frameIdx) {
  // Rendered at RW×RH (supersampled); ffmpeg downscales it for anti-aliasing.
  const img = pureimage.make(RW, RH);
  const ctx = img.getContext('2d');

  // Background
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, RW, RH);

  const { scale, offX, offY } = transform;
  const px = i => snapshot[i][0] * scale + offX;
  const py = i => snapshot[i][1] * scale + offY;

  // Edges — draw first (behind nodes)
  ctx.strokeStyle = EDGE_COLOR;
  ctx.lineWidth   = 0.55 * DRAW_SCALE * LINE_SIZE_MULT;
  for (const [i, j] of edges) {
    ctx.beginPath();
    ctx.moveTo(px(i), py(i));
    ctx.lineTo(px(j), py(j));
    ctx.stroke();
  }

  // Nodes — radius by sqrt(degree); leaf nodes small, hubs large
  for (let i = 0; i < nodes.length; i++) {
    ctx.fillStyle = nodeColor(nodes[i]);
    ctx.beginPath();
    ctx.arc(px(i), py(i), nodeRadius(nodes[i]) * DRAW_SCALE, 0, Math.PI * 2);
    ctx.fill();
  }

  // Save frame
  const framePath = path.join(FRAMES_DIR, `frame_${String(frameIdx).padStart(4, '0')}.png`);
  await new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(framePath);
    stream.on('finish', resolve);
    stream.on('error', reject);
    pureimage.encodePNGToStream(img, stream).catch(reject);
  });
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log('Step 1/5  Reading notes...');
  const { notes: files, attachments } = collectNotes(VAULT);
  const parsed = files.map(parseNote).filter(Boolean);
  console.log(`  Found ${parsed.length} notes, ${attachments.length} attachments`);

  console.log('Step 2/5  Building graph...');
  let { nodes, edges } = buildGraph(parsed, attachments);
  console.log(`  ${nodes.length} nodes, ${edges.length} edges`);

  // Drop orphan notes (no links) — they otherwise settle into a hard outer ring
  if (!INCLUDE_ORPHANS) {
    const connected = new Set();
    nodes.forEach((n, i) => { if (n.degree > 0) connected.add(i); });
    ({ nodes, edges } = keepNodes(nodes, edges, connected));
    console.log(`  Dropped orphans → ${nodes.length} connected nodes`);
  }

  // Limit to top MAX_NODES by degree
  if (nodes.length > MAX_NODES) {
    const ranked = [...Array(nodes.length).keys()].sort((a, b) => nodes[b].degree - nodes[a].degree);
    const topSet = new Set(ranked.slice(0, MAX_NODES));
    ({ nodes, edges } = keepNodes(nodes, edges, topSet));
    console.log(`  Reduced to top ${nodes.length} nodes, ${edges.length} edges`);
  }

  console.log('Step 3/5  Running d3-force simulation...');
  const snapshots = await runSimulation(nodes, edges);
  const transform = computeTransform(snapshots[snapshots.length - 1]);

  console.log('Step 4/5  Rendering frames...');
  if (fs.existsSync(FRAMES_DIR)) fs.rmSync(FRAMES_DIR, { recursive: true });
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  // Preview mode: render only the settled final frame for quick visual tuning.
  if (PREVIEW) {
    await renderFrame(snapshots[FRAMES - 1], nodes, edges, transform, 0);
    const frame   = path.join(FRAMES_DIR, 'frame_0000.png').replace(/\\/g, '/');
    const preview = path.join(PUBLIC_DIR, 'preview.png').replace(/\\/g, '/');
    execSync(`"${FFMPEG}" -y -i "${frame}" -vf "scale=${W}:${H}:flags=lanczos" -update 1 -frames:v 1 "${preview}"`, { stdio: 'pipe' });
    console.log(`\nPreview → ${preview}`);
    return;
  }

  for (let f = 0; f < FRAMES; f++) {
    await renderFrame(snapshots[f], nodes, edges, transform, f);
    if (f % 10 === 0) process.stdout.write(`  Frame ${f + 1}/${FRAMES}\r`);
  }
  console.log(`  Frame ${FRAMES}/${FRAMES}   `);

  console.log('Step 5/5  Creating GIF + WebP with ffmpeg...');
  const framePattern = path.join(FRAMES_DIR, 'frame_%04d.png').replace(/\\/g, '/');
  const palette      = path.join(FRAMES_DIR, 'palette.png').replace(/\\/g, '/');
  const gifOut       = path.join(PUBLIC_DIR, 'graph.gif').replace(/\\/g, '/');
  const webpOut      = path.join(PUBLIC_DIR, 'graph.webp').replace(/\\/g, '/');

  // Supersampled frames are downscaled here with the lanczos filter — this is
  // what produces smooth, anti-aliased edges in the final GIF/WebP.
  const gifScale  = `scale=${GIF_W}:-2:flags=lanczos`; // -2 keeps the aspect exact (no squeeze)
  const webpScale = `scale=${W}:${H}:flags=lanczos`;
  const webpEnc   = WEBP_LOSSLESS
    ? '-lossless 1 -quality 100 -compression_level 6'
    : '-lossless 0 -quality 78 -preset drawing -compression_level 6';

  // bayer dither is temporally stable — floyd_steinberg re-dithers every frame,
  // which shimmers on the long settled tail of the loop.
  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -vf "${gifScale},palettegen=max_colors=256:stats_mode=diff" "${palette}"`, { stdio: 'inherit' });
  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -i "${palette}" -lavfi "${gifScale}[s];[s][1:v]paletteuse=dither=bayer:bayer_scale=5" -loop 0 "${gifOut}"`, { stdio: 'inherit' });
  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -vf "${webpScale}" -vcodec libwebp ${webpEnc} -loop 0 -an "${webpOut}"`, { stdio: 'inherit' });

  const gifSize  = (fs.statSync(gifOut).size  / 1024 / 1024).toFixed(1);
  const webpSize = (fs.statSync(webpOut).size / 1024 / 1024).toFixed(1);

  console.log('\nDone!');
  console.log(`  GIF  → ${gifOut} (${gifSize} MB)`);
  console.log(`  WebP → ${webpOut} (${webpSize} MB)`);
  console.log(`  View → http://localhost:8920/graph.gif`);
  console.log(`  View → http://localhost:8920/graph.webp`);
}

main().catch(err => { console.error(err); process.exit(1); });
