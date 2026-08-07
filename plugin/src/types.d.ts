declare module 'gifenc' {
  export function quantize(
    rgba: Uint8Array | Uint8ClampedArray,
    maxColors: number,
    options?: { format?: string; oneBitAlpha?: boolean | number; clearAlpha?: boolean },
  ): number[][];
  export function applyPalette(
    rgba: Uint8Array | Uint8ClampedArray,
    palette: number[][],
    format?: string,
  ): Uint8Array;
  export function GIFEncoder(opts?: { auto?: boolean; initialCapacity?: number }): {
    writeFrame(
      index: Uint8Array,
      width: number,
      height: number,
      opts?: {
        palette?: number[][];
        delay?: number;
        repeat?: number;
        transparent?: boolean;
        transparentIndex?: number;
        dispose?: number;
        first?: boolean;
      },
    ): void;
    finish(): void;
    bytes(): Uint8Array;
  };
}

declare module 'd3-force' {
  export function forceSimulation(nodes: unknown[]): any;
  export function forceManyBody(): any;
  export function forceCenter(x?: number, y?: number): any;
  export function forceLink(links: unknown[]): any;
  export function forceCollide(radius?: unknown): any;
  export function forceX(x?: number): any;
  export function forceY(y?: number): any;
}
