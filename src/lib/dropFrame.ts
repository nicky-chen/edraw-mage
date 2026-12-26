import colors from "./documentColors.json";
import type { ImagePick } from "./imageAssets";

// 与普通图片使用同一资源路径，保存、复制和撤销后仍能识别空框。
const [paper, , , , border, sky, , ink] = colors.palette;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
<rect x="2" y="2" width="316" height="196" rx="8" fill="${paper}" stroke="${border}" stroke-width="3" stroke-dasharray="8 5"/>
<path d="M5 170L94 76L185 167L238 122L315 190V195H5Z" fill="${sky}"/>
<circle cx="221" cy="58" r="21" fill="${sky}"/>
<circle cx="160" cy="100" r="23" fill="${paper}" stroke="${ink}" stroke-width="2"/>
<path d="M148 100H172M160 88V112" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>
</svg>`;
export const dropFrameUrl = "data:image/svg+xml;base64," + btoa(svg);
export function emptyFrame(name: string): ImagePick {
  return {
    kind: "picked",
    picked: {
      name: name + ".svg",
      mime: "image/svg+xml",
      width: 320,
      height: 200,
      data_url: dropFrameUrl,
    },
  };
}
