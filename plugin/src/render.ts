import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import type { ColorGroup, GraphData, GraphNode } from './graphdata';
import type { Snapshot } from './simulate';
import { ThemePalette, withAlpha } from './colors';
import { buildAnimatedWebP, extractFrameChunks, FrameChunks } from './webp';

export interface RenderOptions {
  width: number;
  height: number;
  supersample: number;
  zoom: number;
  fps: number;
  webpQuality: number;
  lineOpacity: number;
  makeGif: boolean;
  gifWidth: number;
  nodeSizeMultiplier: number;
  lineSizeMultiplier: number;
  palette: ThemePalette;
  colorGroups: ColorGroup[];
  onProgress?: (frame: number, total: number) => void;
}

export interface RenderResult {
  webp: Uint8Array;
  gif: Uint8Array | null;
}

export function nodeRadius(n: GraphNode, sizeMultiplier: number): number {
  return (0.7 + 0.55 * Math.sqrt(n.degree || 0)) * sizeMultiplier;
}

function nodeColor(n: GraphNode, palette: ThemePalette, groups: ColorGroup[]): string {
  if (n.kind === 'tag') return palette.tag;
  if (n.kind === 'attachment') return palette.attachment;
  if (n.kind === 'unresolved') return withAlpha(palette.unresolved, palette.unresolvedOpacity);
  for (const g of groups) {
    for (const tag of n.tags) {
      const t = tag.toLowerCase();
      if (t === g.prefix || t.startsWith(g.prefix + '/')) return g.color;
    }
  }
  return palette.node;
}

// Fit the settled layout to the canvas; the camera stays fixed while nodes glide.
function computeTransform(finalSnap: Snapshot, rw: number, rh: number, zoom: number) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < finalSnap.length; i += 2) {
    const x = finalSnap[i], y = finalSnap[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const pad = rw * 0.04;
  const rangeX = maxX - minX || 1;
  const rangeY = maxY - minY || 1;
  const scale = Math.min((rw - pad * 2) / rangeX, (rh - pad * 2) / rangeY) * zoom;
  const offX = (rw - rangeX * scale) / 2 - minX * scale;
  const offY = (rh - rangeY * scale) / 2 - minY * scale;
  return { scale, offX, offY };
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas 2d context unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return [c, ctx];
}

const toWebpBlob = (canvas: HTMLCanvasElement, quality: number): Promise<Blob> =>
  new Promise((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('WebP encoding failed'))), 'image/webp', quality),
  );

export async function renderAnimation(
  graph: GraphData,
  snapshots: Snapshot[],
  o: RenderOptions,
): Promise<RenderResult> {
  const rw = o.width * o.supersample;
  const rh = o.height * o.supersample;
  const drawScale = (o.width / 1200) * o.supersample;
  const t = computeTransform(snapshots[snapshots.length - 1], rw, rh, o.zoom);

  const [big, bigCtx] = makeCanvas(rw, rh);
  const [out, outCtx] = makeCanvas(o.width, o.height);

  const colors = graph.nodes.map(n => nodeColor(n, o.palette, o.colorGroups));
  const radii = graph.nodes.map(n => nodeRadius(n, o.nodeSizeMultiplier) * drawScale);
  const edgeStyle = withAlpha(o.palette.line, o.lineOpacity * o.palette.lineOpacity);
  const lineWidth = 0.55 * drawScale * o.lineSizeMultiplier;
  const frameDurationMs = 1000 / o.fps;

  const drawFrame = (snap: Snapshot) => {
    bigCtx.fillStyle = o.palette.bg;
    bigCtx.fillRect(0, 0, rw, rh);

    bigCtx.strokeStyle = edgeStyle;
    bigCtx.lineWidth = lineWidth;
    bigCtx.beginPath();
    for (const [i, j] of graph.edges) {
      bigCtx.moveTo(snap[i * 2] * t.scale + t.offX, snap[i * 2 + 1] * t.scale + t.offY);
      bigCtx.lineTo(snap[j * 2] * t.scale + t.offX, snap[j * 2 + 1] * t.scale + t.offY);
    }
    bigCtx.stroke();

    for (let i = 0; i < graph.nodes.length; i++) {
      bigCtx.fillStyle = colors[i];
      bigCtx.beginPath();
      bigCtx.arc(snap[i * 2] * t.scale + t.offX, snap[i * 2 + 1] * t.scale + t.offY, radii[i], 0, Math.PI * 2);
      bigCtx.fill();
    }
  };

  // GIF setup — one global palette from the settled final frame keeps colors
  // temporally stable (every frame has the same color set, just moved around).
  let gifCanvas: HTMLCanvasElement | null = null;
  let gifCtx: CanvasRenderingContext2D | null = null;
  let gifPalette: number[][] | null = null;
  let gif: ReturnType<typeof GIFEncoder> | null = null;
  const gifW = Math.max(2, Math.round(o.gifWidth / 2) * 2);
  const gifH = Math.max(2, Math.round((o.gifWidth * o.height) / o.width / 2) * 2);
  if (o.makeGif) {
    [gifCanvas, gifCtx] = makeCanvas(gifW, gifH);
    drawFrame(snapshots[snapshots.length - 1]);
    gifCtx.drawImage(big, 0, 0, gifW, gifH);
    gifPalette = quantize(gifCtx.getImageData(0, 0, gifW, gifH).data, 256);
    gif = GIFEncoder();
  }

  const frames: FrameChunks[] = [];
  for (let f = 0; f < snapshots.length; f++) {
    drawFrame(snapshots[f]);
    outCtx.drawImage(big, 0, 0, o.width, o.height);
    const blob = await toWebpBlob(out, o.webpQuality);
    frames.push(extractFrameChunks(new Uint8Array(await blob.arrayBuffer())));

    if (gif && gifCtx && gifCanvas && gifPalette) {
      gifCtx.drawImage(big, 0, 0, gifW, gifH);
      const index = applyPalette(gifCtx.getImageData(0, 0, gifW, gifH).data, gifPalette);
      gif.writeFrame(index, gifW, gifH, {
        palette: f === 0 ? gifPalette : undefined,
        delay: frameDurationMs,
        repeat: f === 0 ? 0 : undefined,
      });
    }
    o.onProgress?.(f + 1, snapshots.length);
  }

  const webp = buildAnimatedWebP({
    width: o.width,
    height: o.height,
    frames,
    frameDurationMs,
    loop: 0,
  });

  let gifBytes: Uint8Array | null = null;
  if (gif) {
    gif.finish();
    gifBytes = gif.bytes();
  }
  return { webp, gif: gifBytes };
}
