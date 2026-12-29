import { describe, expect, it } from "vitest";

import { isProjectFile, splitDroppedFiles, splitDroppedPaths } from "./droppedFiles";

describe("拖进窗口的文件怎么分流", () => {
  it(".emage / .drawio / .xml 是工程文件，不分大小写；别的扩展名不是", () => {
    for (const name of ["计划.emage", "a.EMAGE", "b.drawio", "c.xml", "/tmp/x/y.drawio"])
      expect(isProjectFile(name)).toBe(true);
    for (const name of ["a.png", "a.svg", "a.emage.bak", "emage", "a.xmlz"])
      expect(isProjectFile(name)).toBe(false);
  });

  it("桌面端的路径：工程文件与其余的各一堆，顺序不变", () => {
    expect(splitDroppedPaths(["a.png", "b.emage", "c.xml", "d.jpg"])).toEqual({
      projects: ["b.emage", "c.xml"],
      rest: ["a.png", "d.jpg"],
    });
    expect(splitDroppedPaths([])).toEqual({ projects: [], rest: [] });
  });

  it("浏览器的文件：工程、图片、其余三堆；导出的 SVG / PNG 仍按图片算", () => {
    const file = (name: string, type = "") => new File(["x"], name, { type });
    const svg = file("export.svg", "image/svg+xml");
    const png = file("export.png", "image/png");
    const note = file("notes.txt");
    const archive = file("plan.emage");
    expect(splitDroppedFiles([svg, archive, png, note])).toEqual({
      projects: [archive],
      images: [svg, png],
      rest: [note],
    });
  });
});
