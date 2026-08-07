/**
 * Minimal animated-WebP muxer (RIFF container assembly, no encoding).
 * Chromium's canvas already encodes single-frame WebP; this wraps those
 * frames' VP8/VP8L/ALPH bitstreams into VP8X + ANIM + ANMF chunks.
 * WebP container spec: https://developers.google.com/speed/webp/docs/riff_container
 */

export interface FrameChunks {
  chunks: Uint8Array[]; // raw chunk bytes (fourcc + size + payload + pad), ALPH before VP8/VP8L
  hasAlpha: boolean;
}

const fourcc = (bytes: Uint8Array, o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);

/** Pull the image-data chunks out of a single-frame .webp file. */
export function extractFrameChunks(webp: Uint8Array): FrameChunks {
  if (fourcc(webp, 0) !== 'RIFF' || fourcc(webp, 8) !== 'WEBP') throw new Error('not a WebP file');
  const view = new DataView(webp.buffer, webp.byteOffset, webp.byteLength);
  const chunks: Uint8Array[] = [];
  let hasAlpha = false;
  let o = 12;
  while (o + 8 <= webp.byteLength) {
    const cc = fourcc(webp, o);
    const size = view.getUint32(o + 4, true);
    const total = 8 + size + (size & 1);
    if (cc === 'VP8X') {
      hasAlpha ||= (webp[o + 8] & 0x10) !== 0;
    } else if (cc === 'VP8 ' || cc === 'VP8L' || cc === 'ALPH') {
      if (cc === 'VP8L') hasAlpha ||= true; // VP8L may carry alpha internally; flag is safe either way
      if (cc === 'ALPH') hasAlpha = true;
      chunks.push(webp.subarray(o, o + total));
    }
    o += total;
  }
  if (!chunks.length) throw new Error('no VP8/VP8L bitstream found in frame');
  return { chunks, hasAlpha };
}

const u24 = (target: Uint8Array, o: number, v: number) => {
  target[o] = v & 0xff;
  target[o + 1] = (v >> 8) & 0xff;
  target[o + 2] = (v >> 16) & 0xff;
};

function chunk(cc: string, payload: Uint8Array): Uint8Array {
  const padded = payload.byteLength + (payload.byteLength & 1);
  const out = new Uint8Array(8 + padded);
  out[0] = cc.charCodeAt(0); out[1] = cc.charCodeAt(1); out[2] = cc.charCodeAt(2); out[3] = cc.charCodeAt(3);
  new DataView(out.buffer).setUint32(4, payload.byteLength, true);
  out.set(payload, 8);
  return out;
}

export interface AnimOptions {
  width: number;
  height: number;
  frames: FrameChunks[];
  frameDurationMs: number;
  loop?: number;               // 0 = infinite
  background?: [number, number, number, number]; // RGBA
}

export function buildAnimatedWebP(o: AnimOptions): Uint8Array {
  const anyAlpha = o.frames.some(f => f.hasAlpha);

  // VP8X: feature flags + canvas size
  const vp8x = new Uint8Array(10);
  vp8x[0] = 0x02 | (anyAlpha ? 0x10 : 0); // ANIMATION | ALPHA
  u24(vp8x, 4, o.width - 1);
  u24(vp8x, 7, o.height - 1);

  // ANIM: background color (stored B,G,R,A) + loop count
  const [r, g, b, a] = o.background ?? [0, 0, 0, 255];
  const anim = new Uint8Array(6);
  anim[0] = b; anim[1] = g; anim[2] = r; anim[3] = a;
  new DataView(anim.buffer).setUint16(4, o.loop ?? 0, true);

  const parts: Uint8Array[] = [chunk('VP8X', vp8x), chunk('ANIM', anim)];

  for (const frame of o.frames) {
    const dataLen = frame.chunks.reduce((s, c) => s + c.byteLength, 0);
    const payload = new Uint8Array(16 + dataLen);
    u24(payload, 0, 0); // frame X / 2
    u24(payload, 3, 0); // frame Y / 2
    u24(payload, 6, o.width - 1);
    u24(payload, 9, o.height - 1);
    u24(payload, 12, Math.round(o.frameDurationMs));
    payload[15] = 0x02; // no blending, keep previous canvas disposal
    let off = 16;
    for (const c of frame.chunks) {
      payload.set(c, off);
      off += c.byteLength;
    }
    parts.push(chunk('ANMF', payload));
  }

  const inner = parts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(12 + inner);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  new DataView(out.buffer).setUint32(4, 4 + inner, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  let off = 12;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}
