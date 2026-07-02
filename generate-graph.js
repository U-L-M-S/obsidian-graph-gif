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
const W          = 1300;  // final output width  (WebP)
const H          = 758;   // final output height (WebP)
const SS         = 2;     // supersample factor — render large, downscale → anti-aliasing
const RW         = W * SS; // render-canvas width
const RH         = H * SS; // render-canvas height
const GIF_W      = 800;   // GIF (fallback only) downscaled further to keep file size down
const GIF_H      = 466;
const DRAW_SCALE = (W / 1200) * SS; // node/line sizes, proportional to the original 1200px design
const FPS        = 15;
const FRAMES     = 170;   // ~11 seconds
const TICKS_PER_FRAME = 2; // sim steps per frame — 2 lets the layout fully settle within FRAMES
const MAX_NODES  = 10000; // effectively no cap — include all nodes
const INCLUDE_ORPHANS = true;    // orphans drift into the loose outer halo, like Obsidian
const INCLUDE_UNRESOLVED = true; // ghost nodes for [[links]] without a note, like Obsidian
const BG         = '#000000';
const ZOOM       = 1.00;  // 1.0 fits the whole graph incl. orphan ring, like Obsidian's fit view
const PREVIEW    = !!process.env.PREVIEW; // render only the settled final frame → public/preview.png

// Force layout — mirrors Obsidian's Graph View "Kräfte" sliders (each 0..1).
// Obsidian's graph engine is closed-source, so these are approximated with
// d3-force; adjust the values to match your own Graph View settings.
// Normalized from the vault's real .obsidian/graph.json settings:
// centerStrength 0.448, repelStrength 12.29/20, linkStrength 1, linkDistance 30/500
const FORCES = {
  center:       0.32, // Zentrierkraft   — pull toward the centre
  repel:        0.85, // Abstoßungskraft — node-to-node repulsion
  link:         1.00, // Linkkraft       — attraction strength along links
  linkDistance: 0.28, // Linkabstand     — desired link length (low = tight clusters)
};

// Mirrors .obsidian/graph.json: tag nodes and attachment nodes are shown too.
const SHOW_TAGS        = true;
const SHOW_ATTACHMENTS = true;
const ATTACH_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|pdf|mp[34]|m4a|flac|og[gv]|opus|wav|webm|mov|mkv|canvas|base|excalidraw)$/i;

// ── 1. Collect all .md files (+ attachments) ─────────────────────────────────
function collectNotes(dir) {
  const notes = [];
  const attachments = [];
  function walk(d) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'Obsidian-Graph') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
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
        let j = nodeMap.get('#' + t);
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
  const linkDistance   = lerp(15, 200, FORCES.linkDistance); // Linkabstand → link length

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
  return 0.7 + 0.55 * Math.sqrt(node.degree || 0);
}

// ── 6. Node color by tags / name ──────────────────────────────────────────────
// Color groups replicated from .obsidian/graph.json (same order — first match
// wins, like Obsidian). Tag / attachment / unresolved use Obsidian's default
// dark-theme node colors.
const COLOR_GROUPS = [
  ['täglicheNotiz',        '#fffaf0'],
  ['netzwerk',             '#ff1493'],
  ['GFN',                  '#00d9ff'],
  ['informatik/code',      '#a747ff'],
  ['sicherheit',           '#ff9e33'],
  ['excalidraw',           '#49a5df'],
  ['informatik/netzwerk',  '#ff47bc'],
  ['informatik/datenbank', '#daff33'],
  ['sicherheit/hardware',  '#33ffa8'],
];

function nodeColor(node) {
  if (node.tagNode)     return '#6bcf6e'; // tag nodes — green
  if (node.attachment)  return '#e2e578'; // attachment files — pale yellow
  if (node.unresolved)  return '#4b4b52'; // ghost node — Obsidian fades these out
  for (const [prefix, color] of COLOR_GROUPS) {
    for (const tag of (node.tags || [])) {
      if (tag === prefix || tag.startsWith(prefix + '/')) return color;
    }
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(node.name)) return '#fffaf0'; // daily without tag
  return '#b8b8b8';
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
  ctx.strokeStyle = '#3a3a3a';
  ctx.lineWidth   = 0.55 * DRAW_SCALE;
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
  const gifScale  = `scale=${GIF_W}:${GIF_H}:flags=lanczos`;
  const webpScale = `scale=${W}:${H}:flags=lanczos`;

  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -vf "${gifScale},palettegen=max_colors=256:stats_mode=diff" "${palette}"`, { stdio: 'inherit' });
  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -i "${palette}" -lavfi "${gifScale}[s];[s][1:v]paletteuse=dither=floyd_steinberg" -loop 0 "${gifOut}"`, { stdio: 'inherit' });
  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -vf "${webpScale}" -vcodec libwebp -lossless 0 -compression_level 6 -quality 80 -loop 0 -an "${webpOut}"`, { stdio: 'inherit' });

  const gifSize  = (fs.statSync(gifOut).size  / 1024 / 1024).toFixed(1);
  const webpSize = (fs.statSync(webpOut).size / 1024 / 1024).toFixed(1);

  console.log('\nDone!');
  console.log(`  GIF  → ${gifOut} (${gifSize} MB)`);
  console.log(`  WebP → ${webpOut} (${webpSize} MB)`);
  console.log(`  View → http://localhost:8920/graph.gif`);
  console.log(`  View → http://localhost:8920/graph.webp`);
}

main().catch(err => { console.error(err); process.exit(1); });
