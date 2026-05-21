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
const W          = 1200;
const H          = 700;
const FPS        = 15;
const FRAMES     = 170;   // ~11 seconds
const TICKS_PER_FRAME = 1; // one sim step per frame — slow, smooth Obsidian-like settle
const MAX_NODES  = 2400;  // effectively no cap — include all nodes
const INCLUDE_ORPHANS = false; // drop notes with no links (they form a hard ring)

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
// Force recipe based on the Digital Garden site's full graph (graphScript.njk):
// strong charge repulsion, fixed-distance links and collision (no overlap).
// Unlike DG we use a weak forceX/forceY toward the centre instead of forceRadial
// — radial pins orphan notes into a hard ring, whereas X/Y pulls them into a
// loose halo around the connected core, like Obsidian's own graph view.
async function runSimulation(nodes, edges) {
  const d3 = await import('d3-force');

  const links = edges.map(([i, j]) => ({ source: i, target: j }));

  const sim = d3.forceSimulation(nodes)
    .velocityDecay(0.55) // extra friction — nodes glide into place instead of snapping
    .force('charge',  d3.forceManyBody().strength(-260))
    .force('center',  d3.forceCenter(0, 0).strength(0.5))
    .force('link',    d3.forceLink(links).distance(55))
    .force('collide', d3.forceCollide(d => nodeRadius(d) + 4).iterations(3))
    .force('x',       d3.forceX(0).strength(0.055))
    .force('y',       d3.forceY(0).strength(0.055))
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

// ── 7. Camera transform — fit the settled layout to the canvas ───────────────
function computeTransform(finalSnapshot) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of finalSnapshot) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const pad    = 60;
  const rangeX = maxX - minX || 1;
  const rangeY = maxY - minY || 1;
  const scale  = Math.min((W - pad * 2) / rangeX, (H - pad * 2) / rangeY);
  const offX   = (W - rangeX * scale) / 2 - minX * scale;
  const offY   = (H - rangeY * scale) / 2 - minY * scale;
  return { scale, offX, offY };
}

// ── 8. Render one frame ───────────────────────────────────────────────────────
async function renderFrame(snapshot, nodes, edges, transform, frameIdx) {
  const img = pureimage.make(W, H);
  const ctx = img.getContext('2d');

  // Background
  ctx.fillStyle = '#0d0d0d';
  ctx.fillRect(0, 0, W, H);

  const { scale, offX, offY } = transform;
  const px = i => snapshot[i][0] * scale + offX;
  const py = i => snapshot[i][1] * scale + offY;

  // Edges — draw first (behind nodes)
  ctx.strokeStyle = '#3a3a3a';
  ctx.lineWidth   = 0.8;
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
    ctx.arc(px(i), py(i), nodeRadius(nodes[i]), 0, Math.PI * 2);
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

  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -vf "palettegen=stats_mode=diff" "${palette}"`, { stdio: 'inherit' });
  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -i "${palette}" -lavfi "paletteuse=dither=floyd_steinberg" -loop 0 "${gifOut}"`, { stdio: 'inherit' });
  execSync(`"${FFMPEG}" -y -framerate ${FPS} -i "${framePattern}" -vcodec libwebp -lossless 0 -compression_level 6 -quality 80 -loop 0 -an "${webpOut}"`, { stdio: 'inherit' });

  const gifSize  = (fs.statSync(gifOut).size  / 1024 / 1024).toFixed(1);
  const webpSize = (fs.statSync(webpOut).size / 1024 / 1024).toFixed(1);

  console.log('\nDone!');
  console.log(`  GIF  → ${gifOut} (${gifSize} MB)`);
  console.log(`  WebP → ${webpOut} (${webpSize} MB)`);
  console.log(`  View → http://localhost:8920/graph.gif`);
  console.log(`  View → http://localhost:8920/graph.webp`);
}

main().catch(err => { console.error(err); process.exit(1); });
