import { App, PluginSettingTab, Setting } from 'obsidian';
import type AnimatedGraphExportPlugin from './main';

export interface ForceSliders {
  center: number;       // 0..1 — Obsidian "Center force"
  repel: number;        // 0..1 — Obsidian "Repel force" (slider 0..20, normalized /20)
  link: number;         // 0..1 — Obsidian "Link force"
  linkDistance: number; // 0..1 — Obsidian "Link distance" (slider 30..500 px, normalized)
}

export interface AgeSettings {
  width: number;
  height: number;
  supersample: number;   // render at N×, downscale for anti-aliasing
  fps: number;
  durationSec: number;
  ticksPerFrame: number; // simulation ticks per rendered frame
  webpQuality: number;   // 0..1, canvas WebP encoder quality
  makeGif: boolean;
  gifWidth: number;
  lineOpacity: number;   // Obsidian draws links translucent; overlaps build up density
  zoom: number;          // 1.0 fits the whole graph like Obsidian's fit view
  followGraphView: boolean; // read toggles/forces/groups from .obsidian/graph.json
  forces: ForceSliders;     // used when followGraphView is off (or graph.json is missing)
  outputBaseName: string;   // vault-relative path without extension
}

export const DEFAULT_SETTINGS: AgeSettings = {
  width: 1600,
  height: 900,
  supersample: 2,
  fps: 15,
  durationSec: 11,
  ticksPerFrame: 2,
  webpQuality: 0.9,
  makeGif: false,
  gifWidth: 800,
  lineOpacity: 0.4,
  zoom: 1.0,
  followGraphView: true,
  forces: { center: 0.3, repel: 0.7, link: 1.0, linkDistance: 0.02 },
  outputBaseName: 'graph-animation',
};

export class AgeSettingTab extends PluginSettingTab {
  plugin: AnimatedGraphExportPlugin;

  constructor(app: App, plugin: AnimatedGraphExportPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;
    const save = () => this.plugin.saveSettings();

    new Setting(containerEl)
      .setName('Output file name')
      .setDesc('Vault-relative path without extension. ".webp" (and ".gif" if enabled) is appended.')
      .addText(t => t.setValue(s.outputBaseName).onChange(v => { s.outputBaseName = v.trim() || 'graph-animation'; save(); }));

    new Setting(containerEl)
      .setName('Follow Graph View settings')
      .setDesc('Use the filters, forces and color groups of the built-in Graph View (.obsidian/graph.json). Turn off to use the sliders below instead.')
      .addToggle(t => t.setValue(s.followGraphView).onChange(v => { s.followGraphView = v; save(); this.display(); }));

    if (!s.followGraphView) {
      new Setting(containerEl).setName('Center force')
        .addSlider(sl => sl.setLimits(0, 1, 0.01).setValue(s.forces.center).setDynamicTooltip()
          .onChange(v => { s.forces.center = v; save(); }));
      new Setting(containerEl).setName('Repel force')
        .addSlider(sl => sl.setLimits(0, 1, 0.01).setValue(s.forces.repel).setDynamicTooltip()
          .onChange(v => { s.forces.repel = v; save(); }));
      new Setting(containerEl).setName('Link force')
        .addSlider(sl => sl.setLimits(0, 1, 0.01).setValue(s.forces.link).setDynamicTooltip()
          .onChange(v => { s.forces.link = v; save(); }));
      new Setting(containerEl).setName('Link distance')
        .addSlider(sl => sl.setLimits(0, 1, 0.01).setValue(s.forces.linkDistance).setDynamicTooltip()
          .onChange(v => { s.forces.linkDistance = v; save(); }));
    }

    new Setting(containerEl).setName('Animation').setHeading();

    new Setting(containerEl)
      .setName('Width × height')
      .setDesc('Output size in pixels.')
      .addText(t => t.setPlaceholder('1600').setValue(String(s.width))
        .onChange(v => { const n = parseInt(v, 10); if (n > 0) { s.width = n; save(); } }))
      .addText(t => t.setPlaceholder('900').setValue(String(s.height))
        .onChange(v => { const n = parseInt(v, 10); if (n > 0) { s.height = n; save(); } }));

    new Setting(containerEl)
      .setName('Supersampling')
      .setDesc('Render at N× the output size and downscale — smoother lines, slower render.')
      .addSlider(sl => sl.setLimits(1, 4, 1).setValue(s.supersample).setDynamicTooltip()
        .onChange(v => { s.supersample = v; save(); }));

    new Setting(containerEl)
      .setName('Frame rate')
      .addSlider(sl => sl.setLimits(5, 30, 1).setValue(s.fps).setDynamicTooltip()
        .onChange(v => { s.fps = v; save(); }));

    new Setting(containerEl)
      .setName('Duration (seconds)')
      .setDesc('The animation is the graph settling — long enough to come to rest.')
      .addSlider(sl => sl.setLimits(3, 30, 1).setValue(s.durationSec).setDynamicTooltip()
        .onChange(v => { s.durationSec = v; save(); }));

    new Setting(containerEl)
      .setName('WebP quality')
      .setDesc('At exactly 1.0 frames are encoded lossless (pixel-exact, larger file).')
      .addSlider(sl => sl.setLimits(0.5, 1, 0.01).setValue(s.webpQuality).setDynamicTooltip()
        .onChange(v => { s.webpQuality = v; save(); }));

    new Setting(containerEl)
      .setName('Line opacity')
      .setDesc('Links are drawn translucent, like Obsidian — overlapping links build up density.')
      .addSlider(sl => sl.setLimits(0.1, 1, 0.05).setValue(s.lineOpacity).setDynamicTooltip()
        .onChange(v => { s.lineOpacity = v; save(); }));

    new Setting(containerEl)
      .setName('Also export GIF')
      .setDesc('Larger files, 256 colors — only as a fallback for places without WebP support.')
      .addToggle(t => t.setValue(s.makeGif).onChange(v => { s.makeGif = v; save(); this.display(); }));

    if (s.makeGif) {
      new Setting(containerEl)
        .setName('GIF width')
        .addSlider(sl => sl.setLimits(200, 1200, 50).setValue(s.gifWidth).setDynamicTooltip()
          .onChange(v => { s.gifWidth = v; save(); }));
    }
  }
}
