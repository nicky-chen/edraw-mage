/** 常用页面尺寸（pt，一律写成纵向的宽 × 高；横向就是两者对调）。名称是纸型代号，不翻译。 */
export const PAGE_PRESETS: readonly { id: string; width: number; height: number }[] = [
  // ISO A 系列
  { id: "A0", width: 2384, height: 3370 },
  { id: "A1", width: 1684, height: 2384 },
  { id: "A2", width: 1191, height: 1684 },
  { id: "A3", width: 842, height: 1191 },
  { id: "A4", width: 595, height: 842 },
  { id: "A5", width: 420, height: 595 },
  { id: "A6", width: 297, height: 420 },
  // B 系列：沿用既有的 B4 / B5 所在的系列（JIS），同一个代号不能对应两种尺寸
  { id: "B0", width: 2920, height: 4127 },
  { id: "B1", width: 2064, height: 2920 },
  { id: "B2", width: 1459, height: 2064 },
  { id: "B3", width: 1032, height: 1459 },
  { id: "B4", width: 729, height: 1032 },
  { id: "B5", width: 516, height: 729 },
  { id: "B6", width: 363, height: 516 },
  // 北美纸型
  { id: "Letter", width: 612, height: 792 },
  { id: "Legal", width: 612, height: 1008 },
  { id: "Tabloid", width: 792, height: 1224 },
];

/** 页面宽高允许的范围（pt），与引擎一致：自定义页面大小时用它卡上下限。 */
export const PAGE_SIZE_LIMITS = { min: 50, max: 20_000 } as const;

export type Orientation = "landscape" | "portrait";

/** 尺寸比较的容差（pt）：纸型换算有取整误差。 */
const SIZE_TOLERANCE = 2;

const close = (a: number, b: number) => Math.abs(a - b) <= SIZE_TOLERANCE;

/** 给定宽高对应的纸型与方向；对不上任何纸型返回 null（自定义尺寸）。 */
export function matchPreset(
  width: number,
  height: number,
): { id: string; orientation: Orientation } | null {
  for (const preset of PAGE_PRESETS) {
    if (close(width, preset.width) && close(height, preset.height)) {
      return { id: preset.id, orientation: "portrait" };
    }
    if (close(width, preset.height) && close(height, preset.width)) {
      return { id: preset.id, orientation: "landscape" };
    }
  }
  return null;
}

/** 纸型在某方向下的宽高。 */
export function presetSize(
  id: string,
  orientation: Orientation,
): { width: number; height: number } {
  // 不认识的代号按 A4 算（新建文档的默认纸型）
  const preset = PAGE_PRESETS.find((candidate) => candidate.id === id) ??
    PAGE_PRESETS.find((candidate) => candidate.id === "A4") ?? { width: 595, height: 842 };
  return orientation === "landscape"
    ? { width: preset.height, height: preset.width }
    : { width: preset.width, height: preset.height };
}
