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
};
export function artwork(sticker: boolean) {
  const swatches = [8, 11, 16, 18, 14, 9];
  return Object.entries(paths).map(([id, path], index) => {
    const color = colors.palette[swatches[index % swatches.length]];
    const bg = sticker ? '<circle cx="12" cy="12" r="15" fill="' + color + '"/>' : "";
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="-4 -4 32 32">' +
      bg +
      '<path d="' +
      path +
      '" fill="none" stroke="' +
      (sticker ? colors.palette[0] : colors.palette[1]) +
      '" stroke-linejoin="round" stroke-linecap="round" stroke-width="' +
      (sticker ? 2.2 : 1.7) +
      '"/></svg>';
    return { id, data_url: "data:image/svg+xml;base64," + btoa(svg) };
  });
}
