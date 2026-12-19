import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { listSourceFiles } from "../../scripts/lib/i18n-logic.mjs";

/**
 * 设计契约回归锁（DESIGN.md 第九节）：把契约文档、设计令牌、组件用法三方钉在一起。
 * 契约要变的顺序是：先改 DESIGN.md，再改令牌 / 组件，最后改这里的期望。
 */

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const designDoc = read("DESIGN.md");
const tailwind = read("tailwind.config.cjs");
const tokens = read("src/styles/index.css");

/** 参与扫描的界面源码（不含测试与 ts-rs 生成物）：[相对路径, 源码]。 */
function uiSources(): Array<[string, string]> {
  return listSourceFiles("src", { ext: /\.tsx?$/, skip: ["bindings"] })
    .filter((file) => !/\.test\.tsx?$/.test(file))
    .map((file) => [file, read(file)]);
}

const violations = (files: Array<[string, string]>, pattern: RegExp): string[] =>
  files.flatMap(([file, source]) => [...source.matchAll(pattern)].map((m) => `${file}: ${m[0]}`));

/** 从 `<Tag` 起截到开标签结束。JSX 表达式里的 `>`（如箭头函数）在花括号内，要跳过。 */
function openTag(source: string, start: number): string {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
}

describe("设计基线 · 圆角刻度", () => {
  it("borderRadius 只有契约里的四档", () => {
    const block = tailwind.match(/borderRadius:\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    expect(block).toMatch(/sm:\s*"0\.25rem"/);
    expect(block).toMatch(/md:\s*"0\.375rem"/);
    expect(block).toMatch(/lg:\s*"0\.5rem"/);
    expect(block).toMatch(/xl:\s*"0\.75rem"/);
    expect([...block.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]).sort()).toEqual([
      "lg",
      "md",
      "sm",
      "xl",
    ]);
  });

  it("界面不出现任意值圆角", () => {
    expect(violations(uiSources(), /rounded-[a-z]{1,2}?-\[[^\]]+\]|rounded-\[[^\]]+\]/g)).toEqual(
      [],
    );
  });
});

describe("设计基线 · 按钮尺寸", () => {
  const button = read("src/components/ui/button.tsx");
  const sizeBlock = button.match(/size:\s*\{([\s\S]*?)\n\s*\},/)?.[1] ?? "";

  it("size 集合恰好是 default / sm / lg / icon 四档，规格与契约一致", () => {
    const sizes = Object.fromEntries(
      [...sizeBlock.matchAll(/(\w+):\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]),
    );
    expect(Object.keys(sizes).sort()).toEqual(["default", "icon", "lg", "sm"]);
    expect(sizes.default).toMatch(/^h-8 px-4 py-0$/);
    expect(sizes.sm).toBe("h-7 rounded-md px-3 text-xs");
    expect(sizes.lg).toBe("h-9 rounded-md px-6");
    expect(sizes.icon).toBe("h-8 w-8");
  });

  it("Button 的调用处不用行内高度 / 内边距覆盖档位", () => {
    const offenders = uiSources().flatMap(([file, source]) =>
      [...source.matchAll(/<Button\b/g)]
        .map((m) => openTag(source, m.index).match(/className="([^"]*)"/)?.[1] ?? "")
        .filter((className) => /(?:^|\s)(?:h|py|p)-\d/.test(className))
        .map((className) => `${file}: ${className}`),
    );
    expect(offenders).toEqual([]);
  });
});

describe("设计基线 · 颜色只走令牌", () => {
  it("tailwind 里引用的每个 CSS 变量都在 :root 里有定义", () => {
    const referenced = new Set(
      [...tailwind.matchAll(/hsl\(var\(--([\w-]+)\)\)/g)].map((m) => m[1]),
    );
    expect(referenced.size).toBeGreaterThan(10);
    const defined = new Set([...tokens.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
    const missing = [...referenced].filter((name) => !defined.has(name)).sort();
    expect(missing, "tailwind.config.cjs 引用了未定义的 CSS 变量").toEqual([]);
  });

  it("契约表里列出的令牌都真实存在", () => {
    // DESIGN.md 第一节表格每行的第一列就是令牌名。
    const table = designDoc.split("## 一、颜色")[1]?.split("## 二、")[0] ?? "";
    const names = [...table.matchAll(/^\| `--([\w-]+)(?:\/[\w-]+)*`/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(15);
    for (const name of names) {
      expect(tokens, `DESIGN.md 列了 --${name}，但 index.css 里没有`).toContain(`--${name}:`);
    }
  });

  it("界面源码里不出现十六进制 / rgb 颜色字面量", () => {
    // 取色色带是数据：色板本身就是要显示的颜色，豁免。
    const sources = uiSources().filter(([file]) => file !== "src/editor/CanvasStage.tsx");
    expect(violations(sources, /#[0-9a-fA-F]{3,8}\b|\brgba?\(/g)).toEqual([]);
  });

  it("不使用任意值颜色工具类", () => {
    expect(
      violations(uiSources(), /(?:bg|text|border|ring|fill|stroke|from|via|to)-\[(?:#|rgb|hsl)/g),
    ).toEqual([]);
  });

  it("图标色只用于 SVG 图形内容（fill / stroke），不当界面配色", () => {
    // 图标组件内部可以用 text-icon-ink 设 currentColor；其余文件只许 fill- / stroke-。
    const outside = uiSources().filter(([file]) => !file.startsWith("src/components/icons/"));
    expect(violations(outside, /(?<![\w-])(?:text|bg|border|ring)-icon-[\w-]+/g)).toEqual([]);
  });
});

describe("设计基线 · 尺寸与间距", () => {
  it("尺寸、间距、字号、偏移不用任意值（实测值登记成 shellSizes 刻度）", () => {
    const utilities =
      "(?:h|w|min-h|min-w|max-h|max-w|size|gap|gap-x|gap-y|space-x|space-y|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|basis|text|leading|tracking|translate-x|translate-y|top|left|right|bottom|inset|inset-x|inset-y)";
    expect(
      violations(uiSources(), new RegExp(`(?<![\\w-])${utilities}-\\[[^\\]]+\\]`, "g")),
    ).toEqual([]);
  });

  it("外壳实测尺寸：DESIGN.md、shellSizes 两处一致", () => {
    const shellSizes = Object.fromEntries(
      [...tailwind.matchAll(/"?([\w-]+)"?:\s*"(\d+)px"/g)].map((m) => [m[1], Number(m[2])]),
    );
    expect(shellSizes).toMatchObject({
      "chrome-title": 36,
      ribbon: 100,
      rail: 44,
      library: 226,
      ruler: 21,
      scrollbar: 15,
      colorstrip: 16,
      "right-strip": 33,
      "right-panel": 361,
      "search-box": 365,
      "start-sidebar": 207,
      "start-gap": 55,
      "start-btn": 166,
      hero: 216,
      "hero-search": 750,
      "cat-icon": 50,
      "cat-icon-active": 60,
      "cat-card": 214,
      "cat-card-h": 52,
      thumb: 216,
      "thumb-h": 136,
      "dialog-w": 720,
      "dialog-h": 520,
    });
    // 同一批数字必须写在契约里：文档改了、刻度没跟上（或反过来）都会在这里露馅。
    for (const phrase of [
      "| 标题栏 | 高 36",
      "| 功能区内容 | 高 100",
      "宽 44，白底",
      "| 符号库面板 | 宽 226",
      "| 标尺 | 厚 21",
      "| 滚动条 | 15",
      "| 取色色带 | 高 16",
      "| 右侧图标条 | 宽 33",
      "| 右侧面板 | 宽 361",
      "搜索框 365×24",
      "| 边栏 | 宽 207",
      "主按钮宽 166",
      "| 横幅 | 顶部距标题栏 55，高 216",
      "搜索框 750×40",
      "直径 50",
      "外环 60",
      "214×52",
      "216×136",
      "720×520",
    ]) {
      expect(designDoc).toContain(phrase);
    }
  });

  it("shellSizes 同时登记为宽度与高度刻度", () => {
    const tail = tailwind.split("module.exports")[1] ?? "";
    expect(tail).toMatch(/width:\s*shellSizes,/);
    expect(tail).toMatch(/height:\s*shellSizes,/);
  });
});

describe("设计基线 · 海拔", () => {
  it("阴影只出现在弹窗、下拉浮层、错误提示与画布页面", () => {
    const allowed: Record<string, RegExp> = {
      "src/components/ui/Modal.tsx": /^shadow-lg$/,
      "src/editor/ErrorBanner.tsx": /^shadow-lg$/,
      "src/ribbon/RibbonMenu.tsx": /^shadow-lg$/,
      "src/editor/CanvasStage.tsx": /^shadow-md$/,
      // 幻灯片演示里放大的那一页也是「画布上的页面」
      "src/editor/Slideshow.tsx": /^shadow-md$/,
    };
    const used = uiSources().flatMap(([file, source]) =>
      [...source.matchAll(/(?<![\w-])(shadow-[a-z0-9]+)(?![\w-])/g)]
        .filter((m) => !allowed[file]?.test(m[1]))
        .map((m) => `${file}: ${m[1]}`),
    );
    expect(used).toEqual([]);
  });
});
