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
const TICKS_PER_FRAME = 1; // one sim step per frame — slow, smooth Obsidian-like settle
const MAX_NODES  = 2400;  // effectively no cap — include all nodes
const INCLUDE_ORPHANS = false; // drop notes with no links (they form a hard ring)

// Force layout — mirrors Obsidian's Graph View "Kräfte" sliders (each 0..1).
// Obsidian's graph engine is closed-source, so these are approximated with
// d3-force; adjust the values to match your own Graph View settings.
const FORCES = {
  center:       0.42, // Zentrierkraft   — pull toward the centre
  repel:        0.55, // Abstoßungskraft — node-to-node repulsion
  link:         0.90, // Linkkraft       — attraction strength along links
  linkDistance: 0.09, // Linkabstand     — desired link length (low = tight clusters)
};

// ── 1. Collect all .md files ─────────────────────────────────────────────────
function collectNotes(dir) {
  const results = [];
  function walk(d) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'Obsidian-Graph') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) results.push(p);
    }
  }
  walk(dir);
  return results;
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

  let tags = [];
  let createdDate = null;
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const fm = fmMatch[1];
    const blockMatch = fm.match(/^tags:\s*\r?\n((?:[ \t]+-[ \t]+[^\r\n]+\r?\n?)*)/m);
    if (blockMatch) {
      tags = (blockMatch[1].match(/[ \t]+-[ \t]+([^\r\n]+)/g) || [])
        .map(t => t.replace(/^[ \t]+-[ \t]+/, '').trim());
    } else {
      const inline = fm.match(/^tags:\s*\[([^\]]+)\]/m);
      if (inline) tags = inline[1].split(',').map(t => t.trim().replace(/['"]/g, ''));
    }
    const dateMatch = fm.match(/created_date:\s*(\S+)/);
    if (dateMatch) createdDate = dateMatch[1];
  }

  return { name, links: [...links], tags, createdDate };
}

// ── 3. Build graph ────────────────────────────────────────────────────────────
function buildGraph(parsed) {
  const nodeMap = new Map();
  const nodes   = [];

  for (const note of parsed) {
    if (!nodeMap.has(note.name)) {
      nodeMap.set(note.name, nodes.length);
      nodes.push({ ...note, id: nodes.length, degree: 0 });
    }
  }

  const seen  = new Set();
  const edges = [];

  for (let i = 0; i < nodes.length; i++) {
    for (const l of nodes[i].links) {
      const j = nodeMap.get(l);
      if (j === undefined || j === i) continue;
      const key = Math.min(i, j) + '_' + Math.max(i, j);
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([i, j]);
      nodes[i].degree++;
      nodes[j].degree++;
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
async function runSimulation(nodes, edges) {
  const d3 = await import('d3-force');

  const links = edges.map(([i, j]) => ({ source: i, target: j }));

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
    .force('collide', d3.forceCollide(d => nodeRadius(d) + 4).iterations(3))
    .force('x',       d3.forceX(0).strength(centerStrength))
    .force('y',       d3.forceY(0).strength(centerStrength))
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
  return 2 + Math.sqrt(node.degree || 0);
}

// ── 6. Node color by tags / name ──────────────────────────────────────────────
function nodeColor(node) {
  for (const tag of (node.tags || [])) {
    if (tag.startsWith('GFN'))          return '#50fa7b'; // green
    if (tag.startsWith('täglicheNotiz'))return '#f1fa8c'; // yellow
    if (tag.startsWith('informatik'))   return '#8be9fd'; // cyan
    if (tag.startsWith('sprache'))      return '#ffb86c'; // orange
    if (tag.startsWith('kindle') || tag.startsWith('person')) return '#ff79c6'; // pink
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(node.name)) return '#f1fa8c'; // daily
  if (node.name.startsWith('LF'))              return '#50fa7b'; // LF note
  return '#c0c0c0';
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
  const scale  = Math.min((RW - pad * 2) / rangeX, (RH - pad * 2) / rangeY);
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
  ctx.fillStyle = '#0d0d0d';
  ctx.fillRect(0, 0, RW, RH);

  const { scale, offX, offY } = transform;
  const px = i => snapshot[i][0] * scale + offX;
  const py = i => snapshot[i][1] * scale + offY;

  // Edges — draw first (behind nodes)
  ctx.strokeStyle = '#3a3a3a';
  ctx.lineWidth   = 0.8 * DRAW_SCALE;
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
  const files  = collectNotes(VAULT);
  const parsed = files.map(parseNote).filter(Boolean);
  console.log(`  Found ${parsed.length} notes`);

  console.log('Step 2/5  Building graph...');
  let { nodes, edges } = buildGraph(parsed);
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
