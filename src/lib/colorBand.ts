/**
 * 取色色带的调色板（内容数据，不走界面令牌）：自绘，按色相族从暖到冷排开，每族由浅到深五档，
 * 末尾是灰阶（白到黑）。色值由「色相 / 饱和度 / 明度」表算成十六进制——文档里的颜色与其他入口
 * （功能区、样式面板的色板）一样都存成 `#rrggbb`。
 */

/** 色相族（度）：红 → 橙 → 琥珀 → 黄 → 黄绿 → 绿 → 青绿 → 青 → 天蓝 → 蓝 → 靛 → 紫 → 洋红 → 粉。 */
const HUES = [0, 24, 38, 50, 76, 130, 165, 185, 200, 218, 240, 268, 305, 335] as const;

/** 每个色相族的饱和度（%）。 */
const SATURATION = 72;

/** 每族由浅到深的明度（%）。 */
const SHADES = [84, 68, 54, 40, 26] as const;

/** 灰阶的明度（%）：白 → 黑。 */
const GRAYS = [100, 94, 86, 76, 64, 50, 38, 26, 14, 5, 0] as const;

function channelToHex(value: number): string {
  return Math.round(value).toString(16).padStart(2, "0");
}

/** HSL（色相为度，饱和度 / 明度为 0–100）→ `#rrggbb`。 */
function hslToHex(hue: number, saturation: number, lightness: number): string {
  const s = saturation / 100;
  const l = lightness / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const sector = (((hue % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((sector % 2) - 1));
  const [r1, g1, b1] =
    sector < 1
      ? [chroma, x, 0]
      : sector < 2
        ? [x, chroma, 0]
        : sector < 3
          ? [0, chroma, x]
          : sector < 4
            ? [0, x, chroma]
            : sector < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const m = l - chroma / 2;
  return `#${[r1, g1, b1].map((channel) => channelToHex((channel + m) * 255)).join("")}`;
}

/** 取色色带的全部色块，从左到右。 */
export const COLOR_BAND: readonly string[] = [
  ...HUES.flatMap((hue) => SHADES.map((light) => hslToHex(hue, SATURATION, light))),
  ...GRAYS.map((light) => hslToHex(0, 0, light)),
];
