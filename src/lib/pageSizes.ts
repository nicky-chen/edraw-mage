/** 常用页面尺寸（pt，一律写成纵向的宽 × 高；横向就是两者对调）。名称是纸型代号，不翻译。 */
export const PAGE_PRESETS: readonly { id: string; width: number; height: number }[] = [
  { id: "A3", width: 842, height: 1191 },
  { id: "A4", width: 595, height: 842 },
  { id: "A5", width: 420, height: 595 },
  { id: "B4", width: 729, height: 1032 },
  { id: "B5", width: 516, height: 729 },
  { id: "Letter", width: 612, height: 792 },
  { id: "Legal", width: 612, height: 1008 },
];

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
export function presetSize(id: string, orientation: Orientation) {
  const preset = PAGE_PRESETS.find((candidate) => candidate.id === id) ?? PAGE_PRESETS[1];
  return orientation === "landscape"
    ? { width: preset.height, height: preset.width }
    : { width: preset.width, height: preset.height };
}
