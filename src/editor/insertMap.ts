import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { SymbolKind } from "@/library/symbolGlyphs";

import { PAGE } from "./layout";

/** 符号库条目 → 插入参数。引擎目前只有四种基础图形；其余符号先落成最近的形状，
 *  等阶段 4 的符号集接进来后按符号声明的形状与默认尺寸插入。 */
const SHAPE_OF: Record<SymbolKind, { shape: ShapeKind; width: number; height: number }> = {
  rect: { shape: "rectangle", width: 120, height: 80 },
  roundRect: { shape: "rounded_rectangle", width: 160, height: 100 },
  ellipse: { shape: "ellipse", width: 120, height: 80 },
  diamond: { shape: "diamond", width: 140, height: 90 },
  parallelogram: { shape: "rectangle", width: 140, height: 70 },
  hexagon: { shape: "rectangle", width: 140, height: 70 },
  triangle: { shape: "rectangle", width: 120, height: 90 },
  trapezoid: { shape: "rectangle", width: 140, height: 70 },
  cylinder: { shape: "rectangle", width: 100, height: 120 },
  cross: { shape: "rectangle", width: 100, height: 100 },
  process: { shape: "rectangle", width: 120, height: 60 },
  decision: { shape: "diamond", width: 140, height: 80 },
  data: { shape: "rectangle", width: 140, height: 70 },
  document: { shape: "rectangle", width: 130, height: 80 },
  predefined: { shape: "rectangle", width: 130, height: 70 },
  terminator: { shape: "rounded_rectangle", width: 140, height: 50 },
  connector: { shape: "rectangle", width: 60, height: 120 },
  manualInput: { shape: "rectangle", width: 130, height: 70 },
  delay: { shape: "rounded_rectangle", width: 130, height: 60 },
  storedData: { shape: "rounded_rectangle", width: 130, height: 70 },
  or: { shape: "ellipse", width: 100, height: 100 },
  merge: { shape: "rectangle", width: 120, height: 60 },
};

/** 点击符号库条目 → 插到页面中心的参数。 */
export function insertParamsFor(kind: SymbolKind, zoom: number) {
  const { shape, width, height } = SHAPE_OF[kind];
  return {
    shape,
    zoom,
    width,
    height,
    x: Math.round((PAGE.width - width) / 2),
    y: Math.round((PAGE.height - height) / 2),
  };
}
