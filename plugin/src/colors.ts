/**
 * Read the effective Graph View palette from the live theme, the same way
 * Obsidian's own renderer does: probe elements carrying the .graph-view
 * color classes and read their computed color + opacity. Works with any theme.
 */

export interface ThemePalette {
  bg: string;
  node: string;
  tag: string;
  attachment: string;
  unresolved: string;
  unresolvedOpacity: number;
  line: string;
  lineOpacity: number; // theme opacity; the render multiplies its own line opacity on top
}

// Obsidian's stock dark theme — used when a probe yields nothing parseable.
const FALLBACK: ThemePalette = {
  bg: '#1e1e1e',
  node: '#b3b3b3',
  tag: '#44cf6e',
  attachment: '#e0de71',
  unresolved: '#666666',
  unresolvedOpacity: 0.5,
  line: '#3f3f3f',
  lineOpacity: 1,
};

function parseColor(css: string): string | null {
  const m = css.match(/rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/);
  if (!m) return css.startsWith('#') ? css : null;
  const hex = (v: string) => parseInt(v, 10).toString(16).padStart(2, '0');
  return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
}

export function probeThemePalette(doc: Document): ThemePalette {
  const host = doc.createElement('div');
  host.style.position = 'absolute';
  host.style.visibility = 'hidden';
  host.style.pointerEvents = 'none';
  doc.body.appendChild(host);

  const probe = (cls: string): { color: string | null; opacity: number } => {
    const el = doc.createElement('div');
    el.className = `graph-view ${cls}`;
    host.appendChild(el);
    const cs = getComputedStyle(el);
    return { color: parseColor(cs.color), opacity: parseFloat(cs.opacity) || 1 };
  };

  const fill = probe('color-fill');
  const tag = probe('color-fill-tag');
  const attachment = probe('color-fill-attachment');
  const unresolved = probe('color-fill-unresolved');
  const line = probe('color-line');

  const bodyStyle = getComputedStyle(doc.body);
  const bg = parseColor(bodyStyle.getPropertyValue('--background-primary').trim() || '')
    ?? parseColor(bodyStyle.backgroundColor);

  host.remove();

  return {
    bg: bg ?? FALLBACK.bg,
    node: fill.color ?? FALLBACK.node,
    tag: tag.color ?? FALLBACK.tag,
    attachment: attachment.color ?? FALLBACK.attachment,
    unresolved: unresolved.color ?? FALLBACK.unresolved,
    unresolvedOpacity: unresolved.color ? unresolved.opacity : FALLBACK.unresolvedOpacity,
    line: line.color ?? FALLBACK.line,
    lineOpacity: line.color ? line.opacity : FALLBACK.lineOpacity,
  };
}

/** Compose a #rrggbb color and 0..1 alpha into an rgba() canvas fill/stroke style. */
export function withAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return alpha >= 1 ? hex : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
