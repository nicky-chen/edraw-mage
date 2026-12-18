import type { ReactNode } from "react";

/**
 * 符号库里的占位符号：灰色线框小图，只表示「这里有一个符号」。
 * 全部是自绘的基础图形与标准流程图符号（24×16 视图框），不是任何产品的符号。
 */

export type SymbolKind =
  | "rect"
  | "roundRect"
  | "ellipse"
  | "diamond"
  | "parallelogram"
  | "hexagon"
  | "triangle"
  | "trapezoid"
  | "cylinder"
  | "cross"
  | "process"
  | "decision"
  | "data"
  | "document"
  | "predefined"
  | "terminator"
  | "connector"
  | "manualInput"
  | "delay"
  | "storedData"
  | "or"
  | "merge";

const OUTLINE = "fill-none stroke-icon-gray";

const DRAW: Record<SymbolKind, () => ReactNode> = {
  rect: () => <rect x="3" y="3" width="18" height="10" className={OUTLINE} />,
  roundRect: () => <rect x="3" y="3" width="18" height="10" rx="3" className={OUTLINE} />,
  ellipse: () => <ellipse cx="12" cy="8" rx="9" ry="5" className={OUTLINE} />,
  diamond: () => <path d="M12 3 21 8l-9 5-9-5Z" className={OUTLINE} />,
  parallelogram: () => <path d="M7 3h14l-4 10H3Z" className={OUTLINE} />,
  hexagon: () => <path d="M7 3h10l4 5-4 5H7L3 8Z" className={OUTLINE} />,
  triangle: () => <path d="M12 3 21 13H3Z" className={OUTLINE} />,
  trapezoid: () => <path d="M7 3h10l4 10H3Z" className={OUTLINE} />,
  cylinder: () => (
    <>
      <path d="M5 5v6a7 3 0 0 0 14 0V5" className={OUTLINE} />
      <ellipse cx="12" cy="5" rx="7" ry="3" className={OUTLINE} />
    </>
  ),
  cross: () => <path d="M8 3h8v3h3v8h-3v3H8v-3H5V6h3Z" className={OUTLINE} />,
  process: () => <rect x="3" y="3" width="18" height="10" className={OUTLINE} />,
  decision: () => <path d="M12 3 21 8l-9 5-9-5Z" className={OUTLINE} />,
  data: () => <path d="M7 3h14l-4 10H3Z" className={OUTLINE} />,
  document: () => (
    <path
      d="M5 3h11a3 3 0 0 1 3 3v10H8a3 3 0 0 1-3-3Z"
      className={OUTLINE}
      transform="translate(0 -3)"
    />
  ),
  predefined: () => (
    <>
      <rect x="3" y="3" width="18" height="10" className={OUTLINE} />
      <path d="M7 3v10M17 3v10" className={OUTLINE} />
    </>
  ),
  terminator: () => <rect x="3" y="3" width="18" height="10" rx="5" className={OUTLINE} />,
  connector: () => <circle cx="12" cy="8" r="5" className={OUTLINE} />,
  manualInput: () => <path d="M21 13H3V5l18-2Z" className={OUTLINE} />,
  delay: () => <path d="M3 3h9a5 5 0 0 1 0 10H3Z" className={OUTLINE} />,
  storedData: () => <path d="M3 5h18a14 6 0 0 1-18 6Z" className={OUTLINE} />,
  or: () => (
    <>
      <circle cx="12" cy="8" r="5" className={OUTLINE} />
      <path d="M12 3v10M8.5 4.5a7 5 0 0 0 0 7M15.5 4.5a7 5 0 0 1 0 7" className={OUTLINE} />
    </>
  ),
  merge: () => <path d="M3 3l9 5 9-5M12 8v5" className={OUTLINE} />,
};

export function SymbolGlyph({ kind, className }: { kind: SymbolKind; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 16"
      width={40}
      height={28}
      className={className}
      strokeWidth={1}
      aria-hidden="true"
    >
      {DRAW[kind]()}
    </svg>
  );
}

export const BASIC_SHAPES: readonly SymbolKind[] = [
  "rect",
  "roundRect",
  "ellipse",
  "diamond",
  "parallelogram",
  "hexagon",
  "triangle",
  "trapezoid",
  "cylinder",
  "cross",
];

export const FLOWCHART_SHAPES: readonly SymbolKind[] = [
  "process",
  "decision",
  "data",
  "document",
  "predefined",
  "terminator",
  "connector",
  "manualInput",
  "delay",
  "storedData",
  "or",
  "merge",
];
