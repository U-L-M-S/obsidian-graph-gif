#!/usr/bin/env node
/**
 * generate-graph.js
 * Reads Obsidian vault notes → extracts wikilinks → builds graph
 * → force simulation → renders animation frames → ffmpeg GIF + WebP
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
const FRAMES     = 120;   // 8 seconds
const MAX_NODES  = 1200;  // cap for performance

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
      nodes.push({ ...note, degree: 0, x: 0, y: 0, vx: 0, vy: 0 });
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

// ── 4. Force-directed simulation ──────────────────────────────────────────────
function simulate(nodes, edges, iters = 250) {
  const n = nodes.length;
  const k = Math.sqrt((W * H) / n) * 1.3;

  // Place nodes on a circle initially
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = Math.min(W, H) * 0.35;
    nodes[i].x  = Math.cos(a) * r + (Math.random() - 0.5) * 30;
    nodes[i].y  = Math.sin(a) * r + (Math.random() - 0.5) * 30;
    nodes[i].vx = 0;
    nodes[i].vy = 0;
  }

  const fxArr = new Float64Array(n);
  const fyArr = new Float64Array(n);

  for (let iter = 0; iter < iters; iter++) {
    const alpha = Math.max(0.005, 1 - iter / iters);

    fxArr.fill(0); fyArr.fill(0);

    // Grid-based repulsion
    const cellSz = k * 2.5;
    const grid   = new Map();
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(nodes[i].x / cellSz);
      const cy = Math.floor(nodes[i].y / cellSz);
      const key = `${cx},${cy}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(i);
    }

    for (let i = 0; i < n; i++) {
      const cx = Math.floor(nodes[i].x / cellSz);
      const cy = Math.floor(nodes[i].y / cellSz);
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const cell = grid.get(`${cx + dx},${cy + dy}`);
          if (!cell) continue;
          for (const j of cell) {
            if (j <= i) continue;
            const ddx  = nodes[i].x - nodes[j].x;
            const ddy  = nodes[i].y - nodes[j].y;
            const dist = Math.sqrt(ddx * ddx + ddy * ddy) + 0.1;
            const f    = (k * k) / dist;
            const fx   = (ddx / dist) * f;
            const fy   = (ddy / dist) * f;
            fxArr[i] += fx; fyArr[i] += fy;
            fxArr[j] -= fx; fyArr[j] -= fy;
          }
        }
      }
    }

    // Attraction along edges — stronger pull to create clusters
    for (const [i, j] of edges) {
      const ddx  = nodes[j].x - nodes[i].x;
      const ddy  = nodes[j].y - nodes[i].y;
      const dist = Math.sqrt(ddx * ddx + ddy * ddy) + 0.1;
      const f    = (dist / k) * alpha * 0.6;
      const fx   = (ddx / dist) * f * k;
      const fy   = (ddy / dist) * f * k;
      fxArr[i] += fx; fyArr[i] += fy;
      fxArr[j] -= fx; fyArr[j] -= fy;
    }

    // Integrate
    const step = alpha * 0.04;
    for (let i = 0; i < n; i++) {
      nodes[i].vx = (nodes[i].vx + fxArr[i] * step) * 0.7;
      nodes[i].vy = (nodes[i].vy + fyArr[i] * step) * 0.7;
      nodes[i].x += nodes[i].vx;
      nodes[i].y += nodes[i].vy;
      // Gentle centering
      nodes[i].x *= 0.999;
      nodes[i].y *= 0.999;
    }

    if (iter % 50 === 0) process.stdout.write(`  Simulation ${Math.round(iter / iters * 100)}%\r`);
  }
  console.log('  Simulation 100%   ');
}

// ── 5. Node color by tags / name ──────────────────────────────────────────────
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

// ── 6. Normalize positions to fit canvas ─────────────────────────────────────
function normalizePositions(nodes) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  const pad    = 60;
  const rangeX = maxX - minX || 1;
  const rangeY = maxY - minY || 1;
  const scale  = Math.min((W - pad * 2) / rangeX, (H - pad * 2) / rangeY);
  const offX   = (W - rangeX * scale) / 2 - minX * scale;
  const offY   = (H - rangeY * scale) / 2 - minY * scale;
  for (const n of nodes) {
    n.x = n.x * scale + offX - W / 2;
    n.y = n.y * scale + offY - H / 2;
  }
}

// ── 7. Render one frame ───────────────────────────────────────────────────────
async function renderFrame(nodes, edges, visibleSet, frameIdx) {
  const img = pureimage.make(W, H);
  const ctx = img.getContext('2d');

  // Background
  ctx.fillStyle = '#0d0d0d';
  ctx.fillRect(0, 0, W, H);

  const cx = W / 2;
  const cy = H / 2;

  // Edges — draw first (behind nodes)
  ctx.strokeStyle = '#4a4a4a';
  ctx.lineWidth   = 0.8;
  for (const [i, j] of edges) {
    if (!visibleSet.has(i) || !visibleSet.has(j)) continue;
    ctx.beginPath();
    ctx.moveTo(cx + nodes[i].x, cy + nodes[i].y);
    ctx.lineTo(cx + nodes[j].x, cy + nodes[j].y);
    ctx.stroke();
  }

  // Nodes — size by log(degree), minimum 3px so all are visible
  for (const idx of visibleSet) {
    const node = nodes[idx];
    const r    = 3 + Math.log1p(node.degree) * 1.8;
    ctx.fillStyle = nodeColor(node);
    ctx.beginPath();
    ctx.arc(cx + node.x, cy + node.y, r, 0, Math.PI * 2);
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

  // Limit to top MAX_NODES by degree
  if (nodes.length > MAX_NODES) {
    console.log(`  Keeping top ${MAX_NODES} nodes by connections...`);
    const ranked  = [...Array(nodes.length).keys()].sort((a, b) => nodes[b].degree - nodes[a].degree);
    const topSet  = new Set(ranked.slice(0, MAX_NODES));
    const remap   = new Map();
    const newNodes = [];
    for (let i = 0; i < nodes.length; i++) {
      if (topSet.has(i)) { remap.set(i, newNodes.length); newNodes.push(nodes[i]); }
    }
    nodes = newNodes;
    edges = edges.filter(([i, j]) => topSet.has(i) && topSet.has(j))
                 .map(([i, j])    => [remap.get(i), remap.get(j)]);
    console.log(`  Reduced to ${nodes.length} nodes, ${edges.length} edges`);
  }

  console.log('Step 3/5  Running force simulation...');
  simulate(nodes, edges);
  normalizePositions(nodes);

  // Sort nodes by creation date for reveal order
  const order = [...nodes.keys()].sort((a, b) => {
    const da = nodes[a].createdDate || '9999-99-99';
    const db = nodes[b].createdDate || '9999-99-99';
    return da.localeCompare(db);
  });

  console.log('Step 4/5  Rendering frames...');
  if (fs.existsSync(FRAMES_DIR)) fs.rmSync(FRAMES_DIR, { recursive: true });
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  for (let f = 0; f < FRAMES; f++) {
    const progress   = f / FRAMES;
    const count      = Math.max(1, Math.round(progress * nodes.length));
    const visibleSet = new Set(order.slice(0, count));
    await renderFrame(nodes, edges, visibleSet, f);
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
