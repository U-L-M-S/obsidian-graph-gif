import { App, TFile, getAllTags, normalizePath } from 'obsidian';
import type { ForceSliders } from './settings';

export type NodeKind = 'note' | 'tag' | 'attachment' | 'unresolved';

export interface GraphNode {
  id: number;
  label: string;
  kind: NodeKind;
  tags: string[];
  degree: number;
  // populated by d3-force:
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  centerK?: number;
}

export interface ColorGroup {
  prefix: string; // lowercased tag, matches the tag and its /children
  color: string;  // #rrggbb
}

export interface GraphViewConfig {
  showTags: boolean;
  showAttachments: boolean;
  showOrphans: boolean;
  hideUnresolved: boolean;
  colorGroups: ColorGroup[];
  forces: ForceSliders | null; // null → caller falls back to its own sliders
  nodeSizeMultiplier: number;
  lineSizeMultiplier: number;
  search: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: [number, number][];
}

/** Read the built-in Graph View's settings; every field falls back sanely when absent. */
export async function readGraphViewConfig(app: App): Promise<GraphViewConfig> {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(await app.vault.adapter.read(normalizePath(`${app.vault.configDir}/graph.json`)));
  } catch {
    // no graph.json (Graph View never opened, or core plugin disabled) — use defaults
  }
  const colorGroups: ColorGroup[] = [];
  if (Array.isArray(raw.colorGroups)) {
    for (const g of raw.colorGroups as { query?: string; color?: { rgb?: number } }[]) {
      const m = typeof g.query === 'string' && g.query.trim().match(/^tag:#?(\S+)$/);
      if (m && typeof g.color?.rgb === 'number') {
        colorGroups.push({ prefix: m[1].toLowerCase(), color: '#' + g.color.rgb.toString(16).padStart(6, '0') });
      } else if (g.query) {
        console.warn(`[animated-graph-export] color group query ${JSON.stringify(g.query)} is not a plain tag: query — skipped`);
      }
    }
  }
  const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : d);
  const hasForces = typeof raw.centerStrength === 'number';
  return {
    showTags: raw.showTags === true,
    showAttachments: raw.showAttachments === true,
    showOrphans: raw.showOrphans !== false,
    hideUnresolved: raw.hideUnresolved === true,
    colorGroups,
    forces: hasForces
      ? {
          center: num(raw.centerStrength, 0.3),
          repel: num(raw.repelStrength, 10) / 20,
          link: num(raw.linkStrength, 1),
          linkDistance: (num(raw.linkDistance, 250) - 30) / 470,
        }
      : null,
    nodeSizeMultiplier: num(raw.nodeSizeMultiplier, 1),
    lineSizeMultiplier: num(raw.lineSizeMultiplier, 1),
    search: typeof raw.search === 'string' ? raw.search.trim() : '',
  };
}

/** Obsidian's "Excluded files" filters — excluded files are invisible to Graph View. */
export async function readIgnoreFilters(app: App): Promise<string[]> {
  let v: unknown = (app.vault as unknown as { getConfig?: (k: string) => unknown }).getConfig?.('userIgnoreFilters');
  if (!Array.isArray(v)) {
    try {
      v = JSON.parse(await app.vault.adapter.read(normalizePath(`${app.vault.configDir}/app.json`))).userIgnoreFilters;
    } catch {
      v = [];
    }
  }
  return Array.isArray(v) ? v.map(f => String(f).replace(/\\/g, '/').trim()).filter(Boolean) : [];
}

/**
 * Build the graph exactly as the Graph View shows it, using Obsidian's own
 * metadata cache (resolvedLinks/unresolvedLinks) — so link resolution, duplicate
 * basenames and tag merging behave like the real thing.
 */
export function buildGraph(app: App, cfg: GraphViewConfig, ignoreFilters: string[]): GraphData {
  const ignored = (p: string) => ignoreFilters.some(f => p.startsWith(f) || (p + '/').startsWith(f));

  const files = app.vault.getFiles().filter(f => !ignored(f.path));
  const notes = files.filter(f => f.extension === 'md');
  const attachments = files.filter(f => f.extension !== 'md');

  const tagsOf = (f: TFile): string[] => {
    const cache = app.metadataCache.getFileCache(f);
    if (!cache) return [];
    return (getAllTags(cache) ?? []).map(t => t.replace(/^#/, ''));
  };

  const nodes: GraphNode[] = [];
  const idByKey = new Map<string, number>();
  const add = (key: string, label: string, kind: NodeKind, tags: string[] = []): number => {
    let id = idByKey.get(key);
    if (id === undefined) {
      id = nodes.length;
      idByKey.set(key, id);
      nodes.push({ id, label, kind, tags, degree: 0 });
    }
    return id;
  };

  for (const f of notes) add('f:' + f.path, f.basename, 'note', tagsOf(f));
  if (cfg.showAttachments) for (const f of attachments) add('f:' + f.path, f.name, 'attachment');

  const edges: [number, number][] = [];
  const seen = new Set<string>();
  const link = (i: number, j: number) => {
    if (i === j) return;
    const key = Math.min(i, j) + '_' + Math.max(i, j);
    if (seen.has(key)) return;
    seen.add(key);
    edges.push([i, j]);
    nodes[i].degree++;
    nodes[j].degree++;
  };

  for (const [src, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
    const i = idByKey.get('f:' + src);
    if (i === undefined) continue;
    for (const dst of Object.keys(targets)) {
      const j = idByKey.get('f:' + dst);
      if (j !== undefined) link(i, j);
    }
  }

  if (cfg.showTags) {
    for (const f of notes) {
      const i = idByKey.get('f:' + f.path);
      if (i === undefined) continue;
      for (const t of tagsOf(f)) link(i, add('t:' + t.toLowerCase(), '#' + t, 'tag'));
    }
  }

  if (!cfg.hideUnresolved) {
    for (const [src, targets] of Object.entries(app.metadataCache.unresolvedLinks)) {
      const i = idByKey.get('f:' + src);
      if (i === undefined) continue;
      for (const name of Object.keys(targets)) {
        link(i, add('u:' + name.toLowerCase(), name, 'unresolved'));
      }
    }
  }

  if (!cfg.showOrphans) {
    const keep = new Map<number, number>();
    const kept: GraphNode[] = [];
    for (const n of nodes) {
      if (n.degree > 0) {
        keep.set(n.id, kept.length);
        n.id = kept.length;
        kept.push(n);
      }
    }
    const keptEdges = edges
      .filter(([i, j]) => keep.has(i) && keep.has(j))
      .map(([i, j]) => [keep.get(i)!, keep.get(j)!] as [number, number]);
    return { nodes: kept, edges: keptEdges };
  }

  return { nodes, edges };
}
