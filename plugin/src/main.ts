import { Notice, Plugin, normalizePath } from 'obsidian';
import { AgeSettings, AgeSettingTab, DEFAULT_SETTINGS } from './settings';
import { GraphViewConfig, buildGraph, readGraphViewConfig, readIgnoreFilters } from './graphdata';
import { simulate } from './simulate';
import { probeThemePalette } from './colors';
import { nodeRadius, renderAnimation } from './render';

const toArrayBuffer = (u8: Uint8Array): ArrayBuffer =>
  u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;

const mb = (u8: Uint8Array) => (u8.byteLength / 1024 / 1024).toFixed(1);

export default class AnimatedGraphExportPlugin extends Plugin {
  settings: AgeSettings = DEFAULT_SETTINGS;
  private running = false;

  async onload() {
    await this.loadSettings();
    this.addCommand({
      id: 'render',
      name: 'Render animated graph',
      callback: () => void this.render(),
    });
    this.addSettingTab(new AgeSettingTab(this.app, this));
  }

  async loadSettings() {
    const data = (await this.loadData()) ?? {};
    this.settings = { ...DEFAULT_SETTINGS, ...data, forces: { ...DEFAULT_SETTINGS.forces, ...data.forces } };
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async render() {
    if (this.running) {
      new Notice('Animated graph: a render is already running.');
      return;
    }
    this.running = true;
    const notice = new Notice('Animated graph: reading vault…', 0);
    try {
      const s = this.settings;

      let cfg: GraphViewConfig;
      if (s.followGraphView) {
        cfg = await readGraphViewConfig(this.app);
        cfg.forces = cfg.forces ?? { ...s.forces };
        if (cfg.search) {
          new Notice('Animated graph: the Graph View search filter is not supported — rendering unfiltered.', 8000);
        }
      } else {
        cfg = {
          showTags: true,
          showAttachments: true,
          showOrphans: true,
          hideUnresolved: false,
          colorGroups: [],
          forces: { ...s.forces },
          nodeSizeMultiplier: 1,
          lineSizeMultiplier: 1,
          search: '',
        };
      }

      const filters = s.followGraphView ? await readIgnoreFilters(this.app) : [];
      const graph = buildGraph(this.app, cfg, filters);
      if (!graph.nodes.length) throw new Error('the graph has no nodes');

      const forces = cfg.forces ?? { ...s.forces };
      const frames = Math.max(1, Math.round(s.fps * s.durationSec));
      notice.setMessage(`Animated graph: simulating ${graph.nodes.length} nodes, ${graph.edges.length} links…`);
      const snapshots = await simulate(graph.nodes, graph.edges, {
        forces,
        frames,
        ticksPerFrame: s.ticksPerFrame,
        nodeRadius: n => nodeRadius(n, cfg.nodeSizeMultiplier),
        onProgress: (f, total) => notice.setMessage(`Animated graph: simulating… ${Math.round((f / total) * 100)}%`),
      });

      // activeDocument (Obsidian global) follows pop-out windows; the theme CSS lives there
      const palette = probeThemePalette(typeof activeDocument !== 'undefined' ? activeDocument : document);
      const result = await renderAnimation(graph, snapshots, {
        width: s.width,
        height: s.height,
        supersample: s.supersample,
        zoom: s.zoom,
        fps: s.fps,
        webpQuality: s.webpQuality,
        lineOpacity: s.lineOpacity,
        makeGif: s.makeGif,
        gifWidth: s.gifWidth,
        nodeSizeMultiplier: cfg.nodeSizeMultiplier,
        lineSizeMultiplier: cfg.lineSizeMultiplier,
        palette,
        colorGroups: cfg.colorGroups,
        onProgress: (f, total) => notice.setMessage(`Animated graph: rendering frame ${f}/${total}…`),
      });

      const base = normalizePath(this.settings.outputBaseName);
      const webpPath = `${base}.webp`;
      await this.app.vault.adapter.writeBinary(webpPath, toArrayBuffer(result.webp));
      let message = `Animated graph saved: ${webpPath} (${mb(result.webp)} MB)`;
      if (result.gif) {
        const gifPath = `${base}.gif`;
        await this.app.vault.adapter.writeBinary(gifPath, toArrayBuffer(result.gif));
        message += ` and ${gifPath} (${mb(result.gif)} MB)`;
      }
      notice.hide();
      new Notice(message, 10000);
    } catch (e) {
      notice.hide();
      console.error('[animated-graph-export]', e);
      new Notice(`Animated graph failed: ${e instanceof Error ? e.message : String(e)}`, 8000);
    } finally {
      this.running = false;
    }
  }
}
