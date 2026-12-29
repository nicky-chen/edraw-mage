// 拖进窗口的文件怎么分流：工程文件（.emage，draw.io 的 .drawio / .xml）打开成文档，图片插成图片元素，
// 别的既不开也不插（浏览器里会把头一个交过去，由引擎报「认不出这个图片」）。
// 导出的 SVG / PNG 里即使嵌着源数据，拖进来仍按图片插——要还原走「打开」。

import { isImageFile } from "./imageAssets";

const PROJECT_EXTENSIONS = ["emage", "drawio", "xml"] as const;

export function isProjectFile(name: string): boolean {
  const lower = name.toLowerCase();
  return PROJECT_EXTENSIONS.some((extension) => lower.endsWith(`.${extension}`));
}

/** 桌面端拖放只给得出路径。两类各保持原顺序。 */
export function splitDroppedPaths(paths: string[]): { projects: string[]; rest: string[] } {
  return {
    projects: paths.filter(isProjectFile),
    rest: paths.filter((path) => !isProjectFile(path)),
  };
}

/** 浏览器拖放给的是文件对象：工程文件、图片、其余三堆。 */
export function splitDroppedFiles(files: File[]): {
  projects: File[];
  images: File[];
  rest: File[];
} {
  const projects = files.filter((file) => isProjectFile(file.name));
  const images = files.filter((file) => !isProjectFile(file.name) && isImageFile(file));
  return {
    projects,
    images,
    rest: files.filter((file) => !projects.includes(file) && !images.includes(file)),
  };
}
