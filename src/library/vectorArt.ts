import colors from "@/lib/documentColors.json";

// 离线素材使用自绘的 24×24 矢量路径，同一份 SVG 用于缩略图、文档和导出。
const paths = {
  home: "M2 11L12 3L22 11M5 9V21H10V14H14V21H19V9",
  mail: "M2 5H22V19H2ZM2 6L12 14L22 6",
  search: "M17 10A7 7 0 1 1 3 10A7 7 0 1 1 17 10M15 15L22 22",
  user: "M16 7A4 4 0 1 1 8 7A4 4 0 1 1 16 7M4 21C4 11 20 11 20 21Z",
  phone: "M6 2H18V22H6ZM10 5H14M11 19H13",
  doc: "M5 2H13L19 8V22H5ZM13 2V8H19M8 12H16M8 16H14",
  folder: "M2 5H9L12 8H22V20H2ZM2 10H22",
  clock: "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M12 5V12L17 15",
  camera: "M2 7H7L9 4H15L17 7H22V20H2ZM16 13A4 4 0 1 1 8 13A4 4 0 1 1 16 13",
  cart: "M2 3H5L8 16H19L22 7H6M10 20A1 1 0 1 1 8 20A1 1 0 1 1 10 20M19 20A1 1 0 1 1 17 20A1 1 0 1 1 19 20",
  cloud: "M6 19C-1 19 0 9 6 10C6 2 18 2 18 10C24 9 25 19 18 19Z",
  calendar: "M3 5H21V21H3ZM3 10H21M8 3V7M16 3V7M7 14H9M14 14H16M7 18H9",
  check: "M4 12L10 18L21 6",
  heart: "M12 21L3 12C-2 5 7 0 12 7C17 0 26 5 21 12Z",
  star: "M12 2L15 9L22 10L17 15L18 22L12 18L6 22L7 15L2 10L9 9Z",
  sun: "M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12M12 2V4M12 20V22M2 12H4M20 12H22M5 5L6 6M18 18L19 19M5 19L6 18M18 6L19 5",
  bolt: "M14 2L4 14H11L10 22L20 10H13Z",
  smile: "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M8 9V10M16 9V10M7 14Q12 20 17 14",
  flag: "M5 22V3Q9 1 13 4T21 4V14Q17 16 13 14T5 14",
  gift: "M4 10H20V21H4ZM2 7H22V11H2ZM12 7Q5 7 6 3Q8 0 12 7Q16 0 18 3Q19 7 12 7V21",
  fire: "M12 22C3 22 2 13 7 9Q7 13 9 13Q15 8 11 2C25 11 20 22 12 22Z",
  pin: "M12 22Q4 14 4 10A8 8 0 1 1 20 10Q20 14 12 22ZM15 10A3 3 0 1 1 9 10A3 3 0 1 1 15 10",
  music: "M8 18A3 3 0 1 1 2 18A3 3 0 1 1 8 18V6L20 3V15A3 3 0 1 1 14 15A3 3 0 1 1 20 15M8 10L20 7",
  idea: "M9 17C9 13 5 14 5 9A7 7 0 1 1 19 9C19 14 15 13 15 17ZM10 21H14",
  adjust:
    "M5 3V7M5 11V21M12 3V13M12 17V21M19 3V5M19 9V21M3 7H7V11H3ZM10 13H14V17H10ZM17 5H21V9H17Z",
  graph: "M9 2H15V7H9ZM12 7V11M5 15V11H19V15M2 15H8V21H2ZM16 15H22V21H16Z",
  chart: "M3 2V21H22M7 17V10H10V17ZM14 17V5H17V17Z",
  zoom: "M18 10A8 8 0 1 1 2 10A8 8 0 1 1 18 10M16 16L22 22M6 10H14M10 6V14",
  shrink: "M18 10A8 8 0 1 1 2 10A8 8 0 1 1 18 10M16 16L22 22M6 10H14",
  thumb: "M3 10H7V21H3ZM7 11L12 3Q16 2 14 9H20Q22 9 21 13L19 20H7",
  pen: "M3 21L4 16L17 3L21 7L8 20ZM14 6L18 10",
  refresh: "M21 4V10H15M21 10A9 9 0 1 0 20 16",
  list: "M3 5H5M3 12H5M3 19H5M9 5H21M9 12H21M9 19H21",
  trash: "M3 6H21M9 6V3H15V6M5 6L6 21H18L19 6M10 10V17M14 10V17",
  copy: "M8 8H21V21H8ZM4 16H3V3H16V4",
  alert: "M12 2L23 21H1ZM12 9V13M12 17V17.5",
  message: "M2 4H22V18H10L5 22V18H2ZM6 9H18M6 13H14",
  bell: "M3 18H21L19 15V10A7 7 0 1 0 5 10V15ZM10 21H14",
  download: "M12 2V16M6 10L12 16L18 10M3 16V21H21V16",
  upload: "M12 16V2M6 8L12 2L18 8M3 16V21H21V16",
  wallet: "M3 6H21V20H3V6L17 2V6M21 11H15V15H21",
  bank: "M2 9L12 2L22 9ZM5 12V18M12 12V18M19 12V18M2 21H22",
  coin: "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M8 7L12 12L16 7M8 12H16M8 15H16M12 12V18",
  shop: "M2 10L5 3H19L22 10Q20 15 15 11Q12 15 9 11Q4 15 2 10ZM5 14V21H19V14M10 21V16H14V21",
  case: "M3 7H21V21H3ZM9 7V3H15V7M3 12H21M12 12V15",
  building: "M3 21H21M5 21V3H15V21M15 10H20V21M8 7H12M8 11H12M8 15H12",
  leaf: "M3 21L15 9M6 18C-2 5 16 7 21 2C23 16 15 24 6 18Z",
  cup: "M3 8H17V15Q17 21 10 21Q3 21 3 15ZM17 9Q26 10 17 15M7 2V4M12 2V4",
};
export const themes = {
  office: "doc folder calendar pen copy case building clock list trash",
  social: "mail user phone message bell smile heart thumb music",
  finance: "wallet coin shop bank cart chart gift",
  life: "home camera sun leaf cup pin fire idea",
  marks: "search check star bolt flag alert refresh zoom shrink",
  tech: "cloud adjust graph upload download",
};
export type ArtOptions = { size?: number; style?: "mono" | "multi"; color?: string };
const stickerBase = '<rect x="-2" y="-2" width="28" height="28" rx="5"';
const svgPrefix = "data:image/svg+xml;base64,";
const swatches = [8, 11, 16, 18, 14, 9];
const accentAt = (index: number) => colors.palette[swatches[(index + 2) % swatches.length]];
export function artwork(sticker: boolean, options: ArtOptions = {}) {
  const size = sticker ? 96 : (options.size ?? 48);
  const ink = options.color && /^#[a-f0-9]{6}$/i.test(options.color) ? options.color : undefined;
  const styles = sticker ? ["sticker"] : options.style ? [options.style] : ["mono"];
  return styles.flatMap((style) =>
    Object.entries(paths).map(([id, path], index) => {
      const color = colors.palette[swatches[index % swatches.length]];
      const multi = style === "multi";
      const bg = sticker
        ? stickerBase + ' fill="' + color + '"/>'
        : multi
          ? '<circle cx="15" cy="10" r="11" fill="' + accentAt(index) + '" opacity=".32"/>'
          : "";
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        size +
        '" height="' +
        size +
        '" viewBox="-4 -4 32 32">' +
        bg +
        '<path d="' +
        path +
        '" fill="none" stroke="' +
        (sticker ? colors.palette[0] : (ink ?? (multi ? color : colors.palette[1]))) +
        '" stroke-linejoin="round" stroke-linecap="round" stroke-width="' +
        (sticker ? 2.2 : 1.7) +
        '"/></svg>';
      return { id, multi, size, data_url: svgPrefix + btoa(svg) };
    }),
  );
}

// 只和旧版内置贴纸的完整字节匹配，不能仅凭文件名或相同底板替换用户自己的图片。
const oldBase = '<path d="M-1 2Q0 -3 6 -2L22 -1Q27 0 26 7L25 22Q24 27 18 26L2 25Q-3 24 -2 18Z"';
let corrections: Map<string, ReturnType<typeof artwork>[number]> | undefined;
export function correctedSticker(src?: string) {
  if (!src || src.length > 4096 || !src.startsWith(svgPrefix)) return;
  if (!corrections) {
    corrections = new Map();
    for (const [index, item] of artwork(true).entries()) {
      const svg = atob(item.data_url.slice(svgPrefix.length));
      // 带圆点的两代底板都可原位更新。圆点只参与旧资源识别。
      const dot = `<circle cx="23" cy="1" r="3" fill="${accentAt(index)}"/>`;
      const previous = svg.replace("<path ", dot + "<path ");
      corrections.set(svgPrefix + btoa(previous), item);
      corrections.set(svgPrefix + btoa(previous.replace(stickerBase, oldBase)), item);
    }
  }
  return corrections.get(src);
}

export function artworkPick(item: ReturnType<typeof artwork>[number], label: string) {
  return {
    kind: "picked" as const,
    picked: {
      name: label + ".svg",
      mime: "image/svg+xml",
      width: item.size,
      height: item.size,
      data_url: item.data_url,
    },
  };
}
