import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { listSourceFiles } from "../../scripts/lib/i18n-logic.mjs";

/**
 * 设计契约回归锁（DESIGN.md 第九节）：把契约文档、设计令牌、组件用法三方钉在一起。
 * 契约要变的顺序是：先改 DESIGN.md，再改令牌 / 组件，最后改这里的期望。
 */

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const designDoc = read("DESIGN.md").replace(/ +\|/g, " |");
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
  it("borderRadius 保留通用四档和专用色块圆角", () => {
    const block = tailwind.match(/borderRadius:\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    expect(block).toMatch(/swatch:\s*"0\.125rem"/);
    expect(block).toMatch(/sm:\s*"0\.25rem"/);
    expect(block).toMatch(/md:\s*"0\.375rem"/);
    expect(block).toMatch(/lg:\s*"0\.5rem"/);
    expect(block).toMatch(/xl:\s*"0\.75rem"/);
    expect([...block.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]).sort()).toEqual([
      "lg",
      "md",
      "sm",
      "swatch",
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
    expect(sizes.lg).toBe("h-10 rounded-md px-6");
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
    const sources = uiSources().filter(([file]) => file !== "src/lib/colorBand.ts");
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
      "insert-page": 62,
      "insert-table": 57,
      "insert-illustration": 321,
      "insert-parts": 97,
      "insert-text": 329,
      "insert-other": 241,
      "view-slides": 268,
      "view-modes": 145,
      "view-display": 457,
      "view-zoom": 187,
      "view-page": 216,
      rail: 56,
      "rail-en": 88,
      "rail-item": 48,
      "rail-list": 496,
      library: 216,
      ruler: 18,
      scrollbar: 15,
      colorstrip: 18,
      "color-scope": 30,
      "color-swatch": 14,
      "right-strip": 36,
      "guide-search": 34,
      "guide-panel": 399,
      "style-strip": 58,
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
      gallery: 248,
      "ribbon-hint": 264,
      "sheet-dialog": 488,
      "sheet-height": 628,
      "grid-popup": 558,
      "attachment-width": 480,
      "attachment-list": 174,
      "attachment-heading": 26,
      "attachment-action": 72,
      "map-width": 750,
      "map-height": 652,
      "map-search": 380,
      "map-list": 402,
      "map-nav": 160,
      "map-gap": 25,
      "keys-width": 648,
      "keys-height": 820,
      "map-suggestions": 300,
      "symbol-sheet": 207,
      "sheet-input": 400,
      "sheet-label": 120,
      "sheet-cell": 160,
      "sheet-name": 140,
      "sheet-coord": 200,
      "chart-editor": 900,
      "chart-height": 600,
      "chart-controls": 284,
      "vertical-width": 880,
      "vertical-area": 420,
      "vertical-spacing": 248,
      "formula-matrix": 250,
      "ai-ratios": 376,
      "ai-search": 278,
      "ai-compact": 34,
      "ai-menu": 154,
      "vector-width": 480,
      "vector-height": 388,
      "vector-action": 72,
      "link-width": 512,
      "link-nav": 126,
      "formula-width": 928,
      "formula-height": 717,
      "note-width": 732,
      "note-height": 450,
      "timeline-width": 560,
      "timeline-height": 480,
      "timeline-card": 140,
      "grid-dialog": 616,
      "grid-number": 88,
      "preview-strip": 170,
      "preview-cell": 150,
      "preview-paper": 106,
      "sheet-value": 168,
      "sheet-scale": 212,
      "sheet-jump": 340,
      "design-action": 60,
      "theme-six": 424,
      "theme-five": 352,
      "theme-four": 280,
      "theme-three": 208,
      "theme-two": 136,
      typeset: 512,
      "typeset-font": 502,
      "typeset-paragraph": 442,
      "typeset-number": 92,
      "typeset-list": 114,
      "typeset-preview": 130,
      "quick-three": 112,
      "quick-four": 152,
      "quick-five": 192,
      "quick-six": 232,
      "quick-gallery": 272,
      "quick-thumb": 32,
      "color-indicator": 3,
      "position-popup": 132,
      "size-popup": 290,
      "position-popup-h": 165,
      "paste-list": 152,
      "selection-dialog": 360,
      "selection-action": 72,
    });
    // 同一批数字必须写在契约里：文档改了、刻度没跟上（或反过来）都会在这里露馅。
    for (const phrase of [
      "| 标题栏 | 高 36",
      "| 功能区内容 | 高 100",
      "宽 56，白底",
      "| 符号库面板 | 宽 216",
      "| 标尺 | 厚 18",
      "| 滚动条 | 15",
      "| 取色色带 | 高 18",
      "| 右侧图标条 | 宽 36",
      "| 右侧面板 | 宽 399",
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
      "位置弹层中文 132×165",
      "选择性粘贴窗口 360×308",
      "粘贴为列表 312×152",
      "可视宽 248",
      "宽 264 的悬浮提示卡",
      "中文窗口 512×502，段落页 512×442",
      "缩略块 32×32",
      "一屏最多 7 块、可视宽 272",
      "样式面板三个（填充 / 线条 / 阴影）",
    ]) {
      expect(designDoc).toContain(phrase);
    }
  });

  it("首页间距有正确的映射，背景和装饰按引擎语义绘制", () => {
    const home = read("src/start/StartPage.tsx");
    expect(tailwind).toMatch(/margin:\s*\{\s*"start-inset"/);
    for (const name of ["h-start-gap", "h-hero", "mr-start-inset", "pt-8"])
      expect(home).toContain(name);
    expect(designDoc).toContain("背景图片（下拉）");
    expect(designDoc).toContain("导出图片");
    const menu = read("src/ribbon/designGroup.tsx");
    expect(menu).toMatch(/BACKGROUND_FITS = \["stretch", "tile", "center"\]/);
    expect(menu).toMatch(
      /backgroundImage\.pick[\s\S]+BACKGROUND_FITS\.map[\s\S]+disabled=\{!current\}[\s\S]+backgroundImage\.remove[\s\S]+disabled=\{!current\}/,
    );
    const background = read("src/rendering/PageBackground.tsx");
    expect(background).toContain("<pattern");
    expect(background).toContain("<image");
    for (const name of ["rendering/SvgScene", "editor/MermaidDialog", "rendering/Decorations"])
      expect(read("src/" + name + ".tsx")).toContain('textAnchor="start"');
  });

  it("shellSizes 同时登记为宽度与高度刻度", () => {
    const tail = tailwind.split("module.exports")[1] ?? "";
    expect(tail).toMatch(/width:\s*shellSizes,/);
    expect(tail).toMatch(/height:\s*shellSizes,/);
  });
});

describe("设计基线 · 左栏禁用态与库目录对话框", () => {
  const rail = read("src/editor/LeftRail.tsx");
  const dialog = read("src/library/LibraryDialog.tsx");

  it("八个内容分栏均已接入，短窗允许滚动", () => {
    expect(designDoc).toContain("八个内容分栏");
    expect(rail.match(/icon: "rail/g)).toHaveLength(8);
    expect(rail).toContain("overflow-y-auto");
    expect(rail).toContain('name={icon} size={id === "sticker" ? 22 : 20}');
    expect(rail).toContain('selected ? "bg-rail-active"');
    const drawings = read("src/components/icons/customIcons.tsx");
    expect(drawings.match(/^  rail\w+: /gm)).toHaveLength(8);
    expect(rail).not.toContain("available: false");
  });

  it("库目录对话框是延迟生效的：勾选记在本地，底部 取消 / 确定", () => {
    expect(designDoc).toContain("勾选先记在对话框里，点「确定」才生效");
    expect(dialog).toContain('t("common.cancel")');
    expect(dialog).toContain('t("common.confirm")');
    // 旧的「添加到符号库 / 已添加」即时生效按钮与「后续版本提供」占位项都不在了
    expect(dialog).not.toContain("已添加");
    expect(dialog).not.toContain("后续版本提供");
  });
});

describe("设计基线 · 海拔", () => {
  it("阴影只出现在弹窗、下拉浮层、提示卡、错误提示、画布页面与画布浮栏", () => {
    const allowed: Record<string, RegExp> = {
      "src/components/ui/Modal.tsx": /^shadow-lg$/,
      "src/editor/ErrorBanner.tsx": /^shadow-lg$/,
      "src/editor/RepairBanner.tsx": /^shadow-lg$/, // 宽松恢复提示：同错误提示一类的悬浮横幅
      "src/editor/UndoHintBar.tsx": /^shadow-lg$/, // 删除 / 剪切后的撤销提示条：同上
      "src/editor/EditorView.tsx": /^shadow-lg$/, // 只读查看的顶部横幅：同上
      "src/editor/HoverCard.tsx": /^shadow-lg$/, // 悬停提示卡片（与符号预览卡同一海拔）
      "src/ribbon/RibbonMenu.tsx": /^shadow-md$/,
      "src/ribbon/Ribbon.tsx": /^shadow-md$/, // 折叠后临时展开的浮层
      "src/components/PropertyFields.tsx": /^shadow-md$/,
      "src/ribbon/SheetCombo.tsx": /^shadow-md$/,
      "src/ribbon/MapDialog.tsx": /^shadow-md$/, // 地名搜索候选浮层
      "src/ribbon/RibbonBranch.tsx": /^shadow-md$/,
      "src/ribbon/RibbonHint.tsx": /^shadow-sm$/,
      // 符号库面板里的下拉 / 右键菜单（library 不能依赖 ribbon，是一份局部实现）
      "src/components/AiHome.tsx": /^shadow-md$/,
      "src/library/Menu.tsx": /^shadow-lg$/,
      "src/library/EChartForm.tsx": /^shadow-md$/, // 标签及图例下拉
      "src/components/ui/ContextMenu.tsx": /^shadow-lg$/,
      "src/editor/CanvasStage.tsx": /^shadow-md$/,
      "src/editor/CanvasQuickTools.tsx": /^shadow-md$/,
      "src/editor/ToolbarFrame.tsx": /^shadow-md$/, // 专注模式的编辑和缩放浮栏
      "src/library/SymbolPreview.tsx": /^shadow-lg$/,
      "src/library/MaterialPreview.tsx": /^shadow-lg$/,
      "src/editor/SelectionFeedback.tsx": /^shadow-md$/,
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

describe("设计基线 · 启动壳", () => {
  const html = read("index.html");
  const head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? "";
  const shell = read("src/app-shell/startupShell.ts");

  it("契约里登记了启动壳，图标下的投影是海拔规则的唯一例外", () => {
    expect(designDoc).toContain("### 启动壳");
    expect(designDoc).toMatch(/其余位置一律不用阴影；启动壳的应用图标是唯一的例外/);
  });

  it("样式内联在 index.html：不等样式表就画得出图标，揭开的开关是 body.startup-ready", () => {
    expect(head).toMatch(/<style>[\s\S]*\.startup-mark\s*\{/);
    expect(head).toMatch(/body\.startup-ready #root\s*\{\s*opacity: 1;/);
    expect(head).toMatch(/body\.startup-ready #startup\s*\{[^}]*opacity: 0;/);
    expect(head).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(html).toMatch(/<div id="startup"[^>]*role="status"[^>]*aria-busy="true"/);
  });

  it("图标带着产品名一起弹出、一起呼吸，参数与契约一致", () => {
    expect(head).toMatch(/startup-pop 0\.72s cubic-bezier\(0\.22, 1, 0\.36, 1\) forwards/);
    expect(head).toMatch(/startup-breathe 2\.8s cubic-bezier\(0\.37, 0, 0\.63, 1\) 1\.2s infinite/);
    expect(head).toMatch(
      /@keyframes startup-breathe\s*\{\s*0%,\s*100%\s*\{\s*opacity: 1;\s*\}\s*50%\s*\{\s*opacity: 0\.4;/,
    );
    // 揭开时整组定在当前帧，不在淡出的半路上忽明忽暗
    expect(head).toMatch(
      /body\.startup-ready \.startup-brand\s*\{\s*animation-play-state: paused;/,
    );
    expect(designDoc).toMatch(/图标带着产品名先弹出 0\.72 秒/);
    expect(designDoc).toMatch(/歇到 1\.2 秒起呼吸闪烁/);
    expect(designDoc).toMatch(/每 2\.8 秒一轮/);
  });

  it("弹出收尾后图标正中的宝石闪一下；揭开与减少动态效果时一起停（图标的回摆在程序坞里，窗口里不摆）", () => {
    // 窗口里的图标不转：回摆是程序坞里应用图标的动效（src-tauri/src/dock_icon.rs）
    expect(head).not.toMatch(/startup-wobble/);
    expect(head).toMatch(/\.startup-mark\s*\{[^}]*position: relative;[^}]*width: 120px;[^}]*height: 120px;\s*\}/);
    // 宝石的两层叠加：轮廓与星光都在图宽 50.8%、图高 58.2%（120 里的 61、70），1.45 秒起闪 0.6 秒
    for (const layer of ["startup-gem", "startup-spark"]) {
      expect(head).toMatch(
        new RegExp(
          `\\.${layer}\\s*\\{[^}]*left: 61px;[^}]*top: 70px;[^}]*animation: ${layer} 0\\.6s [^;]* 1\\.45s both;`,
        ),
      );
      expect(head).toMatch(new RegExp(`@keyframes ${layer}\\s*\\{`));
    }
    expect(html).toMatch(
      /<div class="startup-mark">\s*<img src="\/src\/mark\.png" alt="" \/>\s*<span class="startup-gem" aria-hidden="true"><\/span>\s*<span class="startup-spark" aria-hidden="true"><\/span>\s*<\/div>/,
    );
    // 揭开时与整组一起定住；减少动态效果时不播、叠加层不显示
    expect(head).toMatch(
      /body\.startup-ready \.startup-gem,\s*body\.startup-ready \.startup-spark\s*\{\s*animation-play-state: paused;/,
    );
    expect(head).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*\.startup-gem,\s*\.startup-spark\s*\{\s*opacity: 0;/,
    );
    expect(designDoc).toMatch(/那是程序坞里应用图标的动效（`src-tauri\/src\/dock_icon\.rs`，macOS），窗口里的图标不摆/);
    expect(designDoc).toMatch(/中心在图宽 50\.8%、图高 58\.2%/);
  });

  it("产品名在图标下方、位置一直留着，文字只由语言包填入（不写死任何一种语言）", () => {
    expect(html).toMatch(
      /<div class="startup-brand">\s*<div class="startup-mark">[\s\S]*?<\/div>\s*<div class="startup-name"><\/div>/,
    );
    expect(head).toMatch(/\.startup-name\s*\{[^}]*height: 28px;/);
    expect(shell).toContain('shell.querySelector(".startup-name")');
    expect(shell).toContain("name.textContent = text");
    expect(read("src/main.tsx")).toContain('startup.name(i18n.default.t("app.name"))');
    expect(designDoc).toMatch(/产品名跟随界面语言/);
  });

  it("最短停留正好是呼吸满一轮的时刻；揭页 0.36 秒交叉淡入；兜底时限只在 startupShell.ts 定义", () => {
    const popMs = Number(head.match(/startup-pop ([\d.]+)s/)?.[1]) * 1000;
    const breathe = head.match(
      /startup-breathe ([\d.]+)s cubic-bezier\(0\.37, 0, 0\.63, 1\) ([\d.]+)s infinite/,
    );
    const periodMs = Number(breathe?.[1]) * 1000;
    const restMs = Number(breathe?.[2]) * 1000;
    const holdMs = Number(shell.match(/STARTUP_MIN_HOLD_MS = (\d+)/)?.[1]);
    // 歇到弹出收尾之后才开始呼吸；停留到呼吸满一轮（图标回到全不透明）才揭页
    expect(restMs).toBeGreaterThanOrEqual(popMs);
    expect(holdMs).toBe(restMs + periodMs);
    expect(shell).toContain("STARTUP_READY_FALLBACK_MS = 3000");
    expect(shell).toContain("STARTUP_REMOVE_MS = 500");
    expect([...head.matchAll(/transition: opacity 0\.36s ease-(?:in|out);/g)]).toHaveLength(2);
    expect(designDoc).toMatch(/至少停留 4 秒/);
    expect(designDoc).toMatch(/`#root` 0\.36 秒淡入/);
    // 减少动态效果与自动化驾驭的浏览器不停留：前者没有动画可看，后者是冒烟脚本
    expect(shell).toMatch(/if \(reducedMotion \|\| view\?\.navigator\.webdriver\) done\("hold"\)/);
    expect(designDoc).toMatch(
      /自动化驾驭的浏览器（`navigator\.webdriver`，冒烟脚本用的）同样不停留/,
    );
  });
});

describe("设计基线 · 功能区选项卡行", () => {
  /** 选项卡行的清单：从选项卡组件的常量里读标识，再按基准语言包换成选项卡名。 */
  function tabNames(): string[] {
    const source = read("src/ribbon/RibbonTabs.tsx");
    const block =
      source.match(/RIBBON_TAB_IDS: readonly RibbonTab\[\] = \[([\s\S]*?)\];/)?.[1] ?? "";
    const ids = [...block.matchAll(/"([\w-]+)"/g)].map((m) => m[1]);
    const tabs = JSON.parse(read("src/i18n/locales/zh.json")).tabs as Record<string, string>;
    return ids.map((id) => tabs[id] ?? id);
  }

  it("选项卡行与 DESIGN.md 一致：开始 · 插入 · 设计 · 视图 · 符号 · 高级 · AI", () => {
    const agreed = designDoc.match(/选项卡行固定为：([^。\n]+)。/)?.[1]?.split(" · ") ?? [];
    expect(agreed).toEqual(["开始", "插入", "设计", "视图", "符号", "高级", "AI"]);
    expect(tabNames()).toEqual(agreed);
  });

  it("入口型选项卡（发布 / 分享 / 选项 / 帮助）不再占选项卡位", () => {
    const names = tabNames();
    for (const entry of ["发布", "分享", "选项", "帮助"]) {
      expect(names).not.toContain(entry);
    }
    expect(names).toContain("AI");
  });

  it("尚未开放的控件一律禁用并带统一提示", () => {
    for (const file of [
      "src/ribbon/PlannedButton.tsx",
      "src/ribbon/RibbonMenu.tsx",
      "src/ribbon/Ribbon.tsx",
    ]) {
      // 三处禁用包装都把提示挂在外层 span 的 title 上，文案取 ribbon.comingSoon
      expect(read(file)).toMatch(/title=\{[^}]*ribbon\.comingSoon/);
    }
    const tabs = JSON.parse(read("src/i18n/locales/zh.json")).tabs;
    expect(tabs.aiBadge).toBe("HOT");
  });
});

describe("设计基线 · 选项对话框、右侧图标条与放映层", () => {
  // 契约见 DESIGN.md 第五节（放映层）、第六节（右侧图标条）、第八节（对话框）。
  const rightRail = read("src/panels/RightRail.tsx");
  const settingsDialog = read("src/app-shell/SettingsDialog.tsx");
  const slideshow = read("src/editor/Slideshow.tsx");
  const capabilities = read("src-tauri/capabilities/default.json");

  it("契约里写着这几条", () => {
    for (const phrase of [
      "幻灯片演示层是 `fixed inset-0`",
      "静止 3 秒后连同鼠标指针一起隐藏",
      "右栏默认依次显示样式、属性、幻灯片和操作指南",
      "收起后再展开回到上次的面板",
      "左侧是分组导航（宽 160，`w-40`）",
      "底部按钮行高 56（`h-14`）",
      "按钮走 `lg` 档",
    ]) {
      expect(designDoc).toContain(phrase);
    }
  });

  it("「选项」对话框：720×520 的档位、左侧导航 w-40、底部按钮行 h-14、按钮走 lg 档", () => {
    expect(settingsDialog).toMatch(/className="h-dialog-h w-dialog-w"/);
    expect(settingsDialog).toContain('className="w-40 shrink-0 border-r');
    expect(settingsDialog).toContain('className="flex h-14 shrink-0');
    // 三个底部按钮都是 lg 档，没有在调用处用行内高度 / 内边距覆盖
    const footerButtons = settingsDialog.match(/<Button[\s\S]*?<\/Button>/g) ?? [];
    expect(footerButtons).toHaveLength(4);
    for (const tag of footerButtons) {
      expect(openTag(tag, 0)).toMatch(/size="(lg|sm)"/);
    }
    expect(settingsDialog.match(/size="lg"/g)).toHaveLength(3);
  });

  it("右侧图标条：只有一个收起 / 展开按钮 + 两个入口，没有底部的收起按钮", () => {
    // 「收起 / 展开」这两个文案只出现在顶部那一个按钮上（title 与 aria-label 各一次）：
    // 以前底部还有一个「收起面板」按钮，这里多出两次就是它回来了
    expect(rightRail.match(/t\("panel\.(collapse|expand)"\)/g)).toHaveLength(4);
    expect(rightRail).not.toContain("h-rail-item");
    expect(rightRail).toContain("resume");
  });

  it("放映层盖住整个窗口；全屏权限只给了进入、还原与查询", () => {
    expect(slideshow).toMatch(/"fixed inset-0 z-50/);
    expect(slideshow).toContain("IDLE_HIDE_MS = 3000");
    const permissions: string[] = JSON.parse(capabilities).permissions;
    expect(permissions).toContain("core:window:allow-set-fullscreen");
    expect(permissions).toContain("core:window:allow-is-fullscreen");
    // 全屏相关的不多给：退出全屏靠 setFullscreen(false)，不需要单独的 exit / destroy 之类权限
    expect(permissions.filter((name) => name.includes("fullscreen")).sort()).toEqual([
      "core:window:allow-is-fullscreen",
      "core:window:allow-set-fullscreen",
    ]);
  });
});

describe("设计基线 · 文档标签条与「打开」对话框", () => {
  // 契约见 DESIGN.md 第六节末（文档标签条）与第八节的「打开」对话框一行。
  const titleBar = read("src/app-shell/TitleBar.tsx");
  const openDialog = read("src/app-shell/OpenDialog.tsx");
  const fileMenu = read("src/ribbon/FileMenu.tsx");
  const startPage = read("src/start/StartPage.tsx");
  const editorActions = read("src/lib/editorActions.ts");
  const editorView = read("src/editor/EditorView.tsx");

  it("契约里写着这两条", () => {
    for (const phrase of [
      "**文档标签条**（`app-shell/TitleBar.tsx`，多文档）",
      "是 `tablist`（名称「文档标签」）",
      "「+」（新建文档，永远可见）",
      "标签高 32（`h-8`）、贴着标题栏底边、上圆角 8（`rounded-t-lg`）",
      "停在首页时高亮的只有首页标签",
      "关闭按钮的可读名称带上文档标题",
      "标签最宽 256，`max-w-64`",
      "不撑破标题栏",
      "标签最窄 112，`min-w-28`",
      "未关联工程文件的草稿不弹保存确认",
      "每份文档记住自己的缩放与平移",
      "| 「打开」对话框 | `app-shell/OpenDialog.tsx`，同一个对话框基座、720×520",
      "收起的排前面",
      "带「已打开」标记",
      "`Intl.DateTimeFormat`，不写死格式",
      "一句空态提示加「新建空白绘图」按钮",
      "编辑器动作上下文的 `openDocument`",
    ]) {
      expect(designDoc).toContain(phrase);
    }
  });

  it("标签条：tablist + tab，只有所在的那一个选中；高 32、上圆角 8；关闭按钮的名称带标题", () => {
    expect(titleBar).toContain('role="tablist"');
    expect(titleBar).toContain('aria-label={t("doc.tabs")}');
    expect(titleBar).toContain(
      'const TAB_SHAPE = "flex h-8 items-center gap-1.5 rounded-t-lg text-menu"',
    );
    expect(titleBar).toContain("aria-selected={homeActive}");
    // 停在首页时文档标签都不算选中
    expect(titleBar).toContain("const active = !homeActive && doc.id === currentId");
    expect(titleBar).toContain('t("doc.closeTab", { title: doc.title })');
    // 当前标签延续快捷访问栏底色；其余悬停是一层半透明白底
    expect(titleBar).toContain('"bg-secondary font-medium text-foreground"');
    expect(titleBar).toContain("hover:bg-background/60");
    // 关闭按钮：非当前标签平时透明，悬停 / 键盘聚焦到标签时才出现
    expect(titleBar).toContain("opacity-0 group-hover:opacity-100 group-focus-within:opacity-100");
  });

  it("放不下时一起收缩：「+」与首页标签不让位，文档标签的标题截断", () => {
    expect(titleBar).toMatch(/aria-label=\{t\("doc\.newTab"\)\}[\s\S]*?className="[^"]*shrink-0/);
    expect(titleBar).toMatch(
      /role="tab"\s+aria-selected=\{homeActive\}[\s\S]*?className=\{cn\(TAB_SHAPE, "shrink-0 px-3"/,
    );
    // 能缩到 112（图标 + 短标题 + 关闭）：min-w-28；最宽 256：max-w-64
    expect(titleBar).toMatch(
      /role="tab"\s+aria-selected=\{active\}[\s\S]*?"group min-w-28 max-w-64 pl-3 pr-1\.5"/,
    );
    expect(titleBar).toContain('<span className="min-w-0 truncate" aria-hidden="true">');
    // 标签条的空白处仍是窗口拖拽区
    expect(titleBar).toMatch(
      /data-tauri-drag-region=""\s+className="flex min-w-0 flex-1 items-end overflow-hidden"/,
    );
  });

  it("每份文档记住自己的视口：编辑器带 rememberedView 进来就不整页适配，视口变了经 onViewChange 回报", () => {
    expect(editorView).toContain("useState(rememberedView?.zoom)");
    expect(editorView).toContain("useState<Pan>(rememberedView?.pan ?? { x: 0, y: 0 })");
    expect(editorView).toContain("useRef(rememberedView !== undefined)");
    expect(editorView).toContain("onViewChange?.({ zoom, pan })");
  });

  it("「打开」对话框：对话框基座的 720×520、时间用 Intl 格式化、开着的有标记、空态带新建", () => {
    expect(openDialog).toContain('className="h-dialog-h w-dialog-w"');
    expect(openDialog).toContain("new Intl.DateTimeFormat(");
    expect(openDialog).toContain('t("openDialog.openBadge")');
    expect(openDialog).toContain('t("start.blankDrawing")');
    expect(openDialog).toContain('t("openDialog.empty")');
    expect(openDialog).toContain('t("openDialog.search")');
  });

  it("「打开」的三个入口都接通：首页边栏、「文件」弹层、编辑器动作上下文", () => {
    expect(startPage).toContain("onClick={onOpen}");
    expect(startPage).not.toContain("文件的打开 / 导入在后续版本提供");
    expect(fileMenu).toMatch(/label=\{m\("open"\)\}\s+disabled=\{!openDocument\}/);
    expect(editorActions).toContain("openDocument: (() => void) | null");
    expect(editorView).toContain("openDocument: onOpenDialog ?? null");
  });
});

describe("设计基线 · Mermaid 绘图对话框", () => {
  // 契约见 DESIGN.md 第八节（对话框那一组）。
  const dialog = read("src/editor/MermaidDialog.tsx");

  it("契约里登记了这一项", () => {
    expect(designDoc).toContain("| Mermaid 绘图对话框 |");
    expect(designDoc).toContain("Mermaid绘图");
  });

  it("对话框走 720×520 的档位；底部按钮行 h-14，取消、插入或插入副本、更新原图走 lg 档", () => {
    expect(dialog).toContain('className="h-dialog-h w-dialog-w"');
    expect(dialog).toContain('className="flex h-14 shrink-0');
    const [editor, footer] = dialog.split('className="flex h-14 shrink-0');
    expect(editor).toContain('t("mermaid.readSource")');
    const buttons = footer.match(/<Button[\s\S]*?<\/Button>/g) ?? [];
    expect(buttons).toHaveLength(3);
    expect(buttons[0]).toContain('t("common.cancel")');
    expect(buttons[1]).toContain('editing ? t("mermaid.copy") : t("mermaid.insert")');
    expect(buttons[2]).toContain('t("mermaid.update")');
    for (const tag of buttons) {
      expect(openTag(tag, 0)).toMatch(/size="lg"/);
    }
  });

  it("代码区是等宽字体、带行号；预览按渲染项画", () => {
    expect(dialog).toContain("font-mono");
    // 行号列由行数生成（不是写死的一串数字）
    expect(dialog).toContain("Array.from({ length: lines }");
    // 预览：渲染项的路径 / 细节线 / 箭头 / 文字行都画
    for (const field of ["item.path", "item.detail_path", "item.marker_path", "item.text"]) {
      expect(dialog).toContain(field);
    }
  });
});

it("字体、颜色和画廊的下拉标记为实心三角", () => {
  const skin = read("src/styles/index.css");
  expect(skin).toContain("--ribbon-ink: 0 0% 26%");
  expect(skin).toContain("--ribbon-arrow: 0 0% 47%");
  expect(skin).toContain("--tool-rule-gap: 5px");
  expect(skin).toContain(".tool-popup > button { @apply px-3.5 text-xs font-medium; }");
  const font = read("src/ribbon/fontGroup.tsx");
  const gallery = read("src/ribbon/styleGroup.tsx");
  expect(font).not.toContain('name="caretDown"');
  expect(font).toContain('name="menuTriangle"');
  expect(gallery).toContain('name="galleryMore"');
  expect(gallery).not.toContain("ChevronsDown");
  expect(skin).toContain(".style-tools [data-split] { @apply h-5; }");
  expect(designDoc).toContain("361（属性和图表编辑）");
  expect(designDoc).toContain("空选、禁用、混色和无颜色时不占位");
});
