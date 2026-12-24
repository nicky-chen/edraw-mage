declare module "gifenc" {
  export function quantize(
    data: Uint8ClampedArray,
    maxColors: number,
    options: { format: "rgb444" },
  ): number[][];
  export function applyPalette(data: Uint8ClampedArray, colors: number[][]): Uint8Array;
  export function GIFEncoder(): {
    writeFrame(
      data: Uint8Array,
      width: number,
      height: number,
      options: { palette?: number[][]; repeat: number; delay: number },
    ): void;
    finish(): void;
    bytes(): Uint8Array<ArrayBuffer>;
  };
}
