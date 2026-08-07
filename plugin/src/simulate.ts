import { forceSimulation, forceManyBody, forceCenter, forceLink, forceCollide, forceX, forceY } from 'd3-force';
import type { GraphNode } from './graphdata';
import type { ForceSliders } from './settings';

export type Snapshot = Float32Array; // [x0, y0, x1, y1, ...]

// Small seeded PRNG so renders are reproducible (softens the orphan ring).
function mulberry32(seed: number): () => number {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SimulateOptions {
  forces: ForceSliders;
  frames: number;
  ticksPerFrame: number;
  nodeRadius: (n: GraphNode) => number;
  onProgress?: (frame: number, total: number) => void;
}

/**
 * Run d3-force and capture one position snapshot per animation frame.
 * The animation IS the simulation settling; the camera stays fixed.
 * Slider-to-parameter mapping mirrors Obsidian's Graph View forces.
 */
export async function simulate(
  nodes: GraphNode[],
  edges: [number, number][],
  o: SimulateOptions,
): Promise<Snapshot[]> {
  const links = edges.map(([i, j]) => ({ source: i, target: j }));

  // Identical orphans all settle at one equilibrium radius → a hard circle.
  // Jitter each orphan's centering strength into Obsidian's loose halo instead.
  const rng = mulberry32(42);
  for (const n of nodes) n.centerK = n.degree === 0 ? 1.0 + 0.35 * rng() : 1;

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const centerStrength = lerp(0.005, 0.16, o.forces.center);
  const chargeStrength = -lerp(30, 450, o.forces.repel);
  const linkStrengthK = lerp(0.3, 1.2, o.forces.link);
  const linkDistance = lerp(30, 500, o.forces.linkDistance); // Obsidian's raw px range

  // d3's default link strength is 1/min(endpoint degrees); scale it by the slider.
  const linkStrength = (l: { source: number | GraphNode; target: number | GraphNode }) => {
    const s = typeof l.source === 'object' ? l.source : nodes[l.source];
    const t = typeof l.target === 'object' ? l.target : nodes[l.target];
    return linkStrengthK / Math.min(s.degree || 1, t.degree || 1);
  };

  const sim = forceSimulation(nodes)
    .velocityDecay(0.55) // extra friction — nodes glide into place instead of snapping
    .force('charge', forceManyBody().strength(chargeStrength))
    .force('center', forceCenter(0, 0).strength(0.5))
    .force('link', forceLink(links).distance(linkDistance).strength(linkStrength))
    .force('collide', forceCollide((d: GraphNode) => o.nodeRadius(d) + 8).iterations(3))
    .force('x', forceX(0).strength((n: GraphNode) => centerStrength * (n.centerK ?? 1)))
    .force('y', forceY(0).strength((n: GraphNode) => centerStrength * (n.centerK ?? 1)))
    .stop();

  const snapshots: Snapshot[] = [];
  for (let f = 0; f < o.frames; f++) {
    const snap = new Float32Array(nodes.length * 2);
    for (let i = 0; i < nodes.length; i++) {
      snap[i * 2] = nodes[i].x ?? 0;
      snap[i * 2 + 1] = nodes[i].y ?? 0;
    }
    snapshots.push(snap);
    sim.tick(o.ticksPerFrame);
    if (f % 10 === 0) {
      o.onProgress?.(f, o.frames);
      await new Promise(r => setTimeout(r, 0)); // keep the UI responsive
    }
  }
  return snapshots;
}
