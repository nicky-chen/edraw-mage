import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import i18n, { changeLanguage } from "@/i18n";
import { EditorActionsContext } from "@/lib/editorActions";
import type { HistoryKind } from "@/lib/types/bindings/HistoryKind";
import type { HistorySummary } from "@/lib/types/bindings/HistorySummary";

import { HISTORY_LIST_MAX, HistoryList, historyRowText, historyRows } from "./HistoryMenu";
import { Ribbon, type RibbonProps } from "./Ribbon";
import { makeActions } from "./testActions";

/** 一步：[种类, 数量]。 */
type Step = [kind: HistoryKind, count: number];

const summary = (undo: Step[], redo: Step[] = []): HistorySummary => {
  const row = ([kind, count]: Step) => ({ kind, count });
  return { undo: undo.map(row), redo: redo.map(row), limit: 60 };
};

/** 撤销栈：最近的在前（编辑文字、移动三个、设置填充、插入两个、新建页面）。 */
const UNDO: Step[] = [
  ["text.edit", 1],
  ["move", 3],
  ["style.fill", 1],
  ["insert", 2],
  ["page.add", 0],
];
/** 重做栈：下一步在前（删除两个、旋转）。 */
const REDO: Step[] = [
  ["delete", 2],
  ["rotate", 1],
];

function renderRibbon(props: Partial<RibbonProps> = {}) {
  const callbacks = {
    onTabChange: vi.fn(),
    onBack: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onUndoTo: vi.fn(),
    onRedoTo: vi.fn(),
  };
  render(
    <EditorActionsContext.Provider value={makeActions()}>
      <Ribbon
        activeTab="home"
        canUndo
        canRedo
        history={summary(UNDO, REDO)}
        {...callbacks}
        {...props}
      />
    </EditorActionsContext.Provider>,
  );
  return callbacks;
}

const undoButton = () => screen.getByRole("button", { name: "撤销" });
const redoButton = () => screen.getByRole("button", { name: "重做" });
const undoArrow = () => screen.getByRole("button", { name: "撤销历史" });
const redoArrow = () => screen.getByRole("button", { name: "重做历史" });

/** 点箭头打开下拉，返回浮层。 */
async function openMenu(arrow: HTMLElement, name: string) {
  fireEvent.click(arrow);
  return screen.findByRole("menu", { name });
}

const rowsOf = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((row) => row.textContent);

beforeEach(async () => {
  await changeLanguage("zh");
});

describe("撤销 / 重做分体按钮 · 主体与箭头", () => {
  it("主体点一下是一步：撤销 / 重做各调各的一步命令，不碰多步跳转", () => {
    const view = renderRibbon();
    expect(undoButton()).toBeEnabled();
    expect(redoButton()).toBeEnabled();
    fireEvent.click(undoButton());
    fireEvent.click(redoButton());
    expect(view.onUndo).toHaveBeenCalledTimes(1);
    expect(view.onRedo).toHaveBeenCalledTimes(1);
    expect(view.onUndoTo).not.toHaveBeenCalled();
    expect(view.onRedoTo).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("箭头带 aria-haspopup 与展开状态；主体不带", async () => {
    renderRibbon();
    expect(undoArrow()).toHaveAttribute("aria-haspopup", "menu");
    expect(undoArrow()).toHaveAttribute("aria-expanded", "false");
    expect(undoButton()).not.toHaveAttribute("aria-haspopup");
    fireEvent.click(undoArrow());
    await screen.findByRole("menu", { name: "撤销历史" });
    expect(undoArrow()).toHaveAttribute("aria-expanded", "true");
  });

  it("没有任何步骤时箭头与主体都禁用", () => {
    renderRibbon({ history: summary([], []), canUndo: false, canRedo: false });
    expect(undoButton()).toBeDisabled();
    expect(redoButton()).toBeDisabled();
    expect(undoArrow()).toBeDisabled();
    expect(redoArrow()).toBeDisabled();
    fireEvent.click(undoArrow());
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("哪一侧没有步骤，哪一侧的箭头就禁用", () => {
    renderRibbon({ history: summary(UNDO, []), canRedo: false });
    expect(undoArrow()).toBeEnabled();
    expect(redoArrow()).toBeDisabled();
  });

  it("没给历史摘要（旧后端 / 单独渲染功能区）：主体照常，箭头禁用", () => {
    const view = renderRibbon({ history: undefined });
    expect(undoButton()).toBeEnabled();
    expect(undoArrow()).toBeDisabled();
    expect(redoArrow()).toBeDisabled();
    fireEvent.click(undoButton());
    expect(view.onUndo).toHaveBeenCalledTimes(1);
  });

  it("最小化功能区临时展开时：点箭头先开浮层（面板留着），选完一行才收回", async () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    const menu = await openMenu(undoArrow(), "撤销历史");
    expect(screen.getByRole("tabpanel")).toBeInTheDocument();
    fireEvent.click(within(menu).getAllByRole("menuitem")[1]);
    expect(view.onUndoTo).toHaveBeenCalledWith(2);
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
  });
});

describe("撤销 / 重做分体按钮 · 下拉内容与顺序", () => {
  it("撤销下拉：最近的一步在最上面，每行是种类名 + 数量摘要", async () => {
    const view = renderRibbon();
    const menu = await openMenu(undoArrow(), "撤销历史");
    expect(rowsOf(menu)).toEqual([
      "编辑文字",
      "移动 3 个元素",
      "设置填充",
      "插入 2 个元素",
      "新建页面",
    ]);
    expect(view.onUndo).not.toHaveBeenCalled();
    expect(view.onUndoTo).not.toHaveBeenCalled();
  });

  it("重做下拉：下一步在最上面", async () => {
    renderRibbon();
    const menu = await openMenu(redoArrow(), "重做历史");
    expect(rowsOf(menu)).toEqual(["删除 2 个元素", "旋转"]);
  });

  it("点撤销下拉的第 N 行：一次撤销到那一步（跳 N 步），不调一步的命令", async () => {
    const view = renderRibbon();
    const menu = await openMenu(undoArrow(), "撤销历史");
    fireEvent.click(within(menu).getAllByRole("menuitem")[2]);
    expect(view.onUndoTo).toHaveBeenCalledTimes(1);
    expect(view.onUndoTo).toHaveBeenCalledWith(3);
    expect(view.onUndo).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("点重做下拉的第 N 行：一次重做到那一步", async () => {
    const view = renderRibbon();
    const menu = await openMenu(redoArrow(), "重做历史");
    fireEvent.click(within(menu).getAllByRole("menuitem")[0]);
    expect(view.onRedoTo).toHaveBeenCalledWith(1);
    expect(view.onUndoTo).not.toHaveBeenCalled();
  });

  it("没给多步跳转的回调时点一行不报错，菜单照常收起", async () => {
    renderRibbon({ onUndoTo: undefined });
    const menu = await openMenu(undoArrow(), "撤销历史");
    fireEvent.click(within(menu).getAllByRole("menuitem")[0]);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });
});

describe("撤销 / 重做分体按钮 · 行的折叠", () => {
  it("不超过 30 步：一步一行", () => {
    const entries = Array.from({ length: HISTORY_LIST_MAX }, (_, index) => ({
      kind: "move" as HistoryKind,
      count: index + 1,
    }));
    const rows = historyRows(entries);
    expect(rows).toHaveLength(HISTORY_LIST_MAX);
    expect(rows[0]).toEqual({ kind: "move", count: 1, steps: 1 });
    expect(rows[HISTORY_LIST_MAX - 1].steps).toBe(HISTORY_LIST_MAX);
    expect(rows.some((row) => row.older !== undefined)).toBe(false);
  });

  it("超过 30 步：列前 29 步，其余折成最后一行「更早的 N 步」，点它一次跳到底", async () => {
    const view = renderRibbon({
      history: summary(Array.from({ length: 32 }, () => ["move", 1] as Step)),
    });
    const menu = await openMenu(undoArrow(), "撤销历史");
    const rows = within(menu).getAllByRole("menuitem");
    expect(rows).toHaveLength(HISTORY_LIST_MAX);
    expect(rows[HISTORY_LIST_MAX - 2].textContent).toBe("移动");
    expect(rows[HISTORY_LIST_MAX - 1].textContent).toBe("更早的 3 步");
    fireEvent.click(rows[HISTORY_LIST_MAX - 1]);
    expect(view.onUndoTo).toHaveBeenCalledWith(32);
  });

  it("空的一侧没有行", () => {
    expect(historyRows([])).toEqual([]);
    expect(historyRows(undefined)).toEqual([]);
    expect(historyRows(null)).toEqual([]);
  });
});

describe("撤销 / 重做分体按钮 · 键盘", () => {
  it("打开时焦点落在第一行；↑ ↓ 在行间走（到头绕回），Home / End 跳到首尾", async () => {
    renderRibbon();
    // 键盘用户：焦点在箭头上，按下回车把它点开
    undoArrow().focus();
    fireEvent.click(undoArrow());
    const menu = await screen.findByRole("menu", { name: "撤销历史" });
    const rows = within(menu).getAllByRole("menuitem");
    expect(rows[0]).toHaveFocus();

    fireEvent.keyDown(rows[0], { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    fireEvent.keyDown(rows[1], { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement ?? rows[1], { key: "ArrowUp" });
    expect(rows[1]).toHaveFocus();
    // 第一行再往上：绕到最后一行；最后一行再往下：绕回第一行
    fireEvent.keyDown(rows[1], { key: "ArrowUp" });
    fireEvent.keyDown(rows[0], { key: "ArrowUp" });
    expect(rows[rows.length - 1]).toHaveFocus();
    fireEvent.keyDown(rows[rows.length - 1], { key: "ArrowDown" });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0], { key: "End" });
    expect(rows[rows.length - 1]).toHaveFocus();
    fireEvent.keyDown(rows[rows.length - 1], { key: "Home" });
    expect(rows[0]).toHaveFocus();
  });

  it("回车选中聚焦的那一行（跳到那一步），Esc 只收起菜单、焦点还给箭头，且不传到编辑器的快捷键", async () => {
    const view = renderRibbon();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    try {
      undoArrow().focus();
      fireEvent.click(undoArrow());
      const menu = await screen.findByRole("menu", { name: "撤销历史" });
      const rows = within(menu).getAllByRole("menuitem");
      fireEvent.keyDown(rows[0], { key: "ArrowDown" });
      fireEvent.keyDown(rows[0], { key: "ArrowDown" });
      // 回车：按钮自己触发点击（jsdom 不会替按钮做这一步，这里补上）
      fireEvent.keyDown(rows[2], { key: "Enter" });
      expect(rows[2]).toHaveFocus();
      fireEvent.click(rows[2]);
      expect(view.onUndoTo).toHaveBeenCalledWith(3);
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
      expect(undoArrow()).toHaveFocus();

      // Esc：菜单收起、焦点还给箭头，编辑器那边收不到（不会连选中一起清掉）
      fireEvent.click(undoArrow());
      await screen.findByRole("menu", { name: "撤销历史" });
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
      expect(undoArrow()).toHaveFocus();

      // 焦点在菜单里时的按键归菜单：方向键（编辑器会当微调）、回车（会进文字编辑）、删除都不外传
      fireEvent.click(undoArrow());
      const again = await screen.findByRole("menu", { name: "撤销历史" });
      const row = within(again).getAllByRole("menuitem")[0];
      onWindowKey.mockClear();
      for (const key of ["ArrowDown", "ArrowUp", "Enter", "Delete", " "]) {
        fireEvent.keyDown(row, { key });
      }
      expect(onWindowKey).not.toHaveBeenCalled();
      expect(view.onUndo).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });

  it("点了别处关掉菜单：不把焦点抢回箭头", async () => {
    renderRibbon();
    undoArrow().focus();
    fireEvent.click(undoArrow());
    await screen.findByRole("menu", { name: "撤销历史" });
    // 点面板外的另一个按钮：菜单收起，焦点归被点的那个
    const outside = screen.getByRole("button", { name: "返回首页" });
    fireEvent.pointerDown(outside);
    outside.focus();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(outside).toHaveFocus();
  });
});

describe("历史行的文案", () => {
  const text = (row: Parameters<typeof historyRowText>[0]) => historyRowText(row, i18n.t);

  it("种类名取自 history.<键>；两个以上的元素带数量，只有一个不带", () => {
    expect(text({ kind: "move", count: 3, steps: 1 })).toBe("移动 3 个元素");
    expect(text({ kind: "move", count: 1, steps: 1 })).toBe("移动");
    expect(text({ kind: "style.fill", count: 1, steps: 1 })).toBe("设置填充");
    expect(text({ kind: "arrange.group", count: 4, steps: 1 })).toBe("组合 4 个元素");
    expect(text({ kind: "text.replace", count: 2, steps: 1 })).toBe("替换文字 2 个元素");
  });

  it("页面操作、套主题与连接线不带数量", () => {
    expect(text({ kind: "layer.discard", count: 3, steps: 1 })).toBe("删除图层和图形");
    expect(text({ kind: "layer.remove", count: 3, steps: 1 })).toBe("删除图层并保留图形");
    expect(text({ kind: "layer.move", count: 3, steps: 1 })).toBe("移入图层 3 个元素");
    expect(text({ kind: "page.add", count: 0, steps: 1 })).toBe("新建页面");
    expect(text({ kind: "page.fit", count: 8, steps: 1 })).toBe("适应到绘图");
    expect(text({ kind: "theme.apply", count: 5, steps: 1 })).toBe("套用主题");
    expect(text({ kind: "connector.insert", count: 1, steps: 1 })).toBe("插入连接线");
    expect(text({ kind: "connector.waypoint", count: 1, steps: 1 })).toBe("调整拐点");
  });

  it("「更早的 N 步」带步数；引擎新添、界面还没跟进的种类按「修改」显示", () => {
    expect(text({ count: 0, older: 12, steps: 40 })).toBe("更早的 12 步");
    expect(text({ kind: "edit", count: 2, steps: 1 })).toBe("修改 2 个元素");
    expect(text({ kind: "unknown.action" as unknown as HistoryKind, count: 1, steps: 1 })).toBe(
      "修改",
    );
  });

  it("英文界面下是英文", async () => {
    await changeLanguage("en");
    expect(text({ kind: "move", count: 3, steps: 1 })).toBe("Move 3 elements");
    expect(text({ kind: "move", count: 1, steps: 1 })).toBe("Move");
    expect(text({ count: 0, older: 4, steps: 34 })).toBe("4 more steps");
  });

  it("繁体界面下是繁体译文", async () => {
    await changeLanguage("zh-TW");
    expect(text({ kind: "move", count: 3, steps: 1 })).toBe("移動 3 個元素");
    expect(text({ kind: "arrange.replace_shape", count: 1, steps: 1 })).toBe("取代圖形");
    expect(text({ kind: "page.fit", count: 8, steps: 1 })).toBe("頁面符合繪圖");
    expect(text({ count: 0, older: 4, steps: 34 })).toBe("更早的 4 步");
  });

  it("每一种历史种类在三语里都有词条：行名不是原始键、也不是待翻译占位", async () => {
    const label = (kind: HistoryKind) => historyRowText({ kind, count: 1, steps: 1 }, i18n.t);
    for (const language of ["zh", "en", "zh-TW"] as const) {
      await changeLanguage(language);
      for (const kind of Object.keys(ALL_KINDS) as HistoryKind[]) {
        const name = label(kind);
        expect(name, `${language} history.${kind}`).not.toBe(`history.${kind}`);
        expect(name, `${language} history.${kind}`).not.toMatch(/^\[待翻译\]/);
        expect(name.length, `${language} history.${kind}`).toBeGreaterThan(0);
      }
    }
  });
});

/** 全部历史种类（Rust `HistoryKind` 的每个变体各一项）：少写一项类型检查就不过。 */
const ALL_KINDS = {
  insert: true,
  delete: true,
  cut: true,
  paste: true,
  duplicate: true,
  move: true,
  resize: true,
  rotate: true,
  edit: true,
  "arrange.align": true,
  "arrange.distribute": true,
  "arrange.spread": true,
  "arrange.group": true,
  "arrange.ungroup": true,
  "arrange.flip": true,
  "arrange.reorder": true,
  "arrange.lock": true,
  "arrange.unlock": true,
  "arrange.replace_shape": true,
  "style.fill": true,
  "style.stroke": true,
  "style.shadow": true,
  "style.set": true,
  "style.copy": true,
  "text.edit": true,
  "text.style": true,
  "text.replace": true,
  "connector.insert": true,
  "connector.endpoint": true,
  "connector.waypoint": true,
  "theme.apply": true,
  "layer.add": true,
  "layer.remove": true,
  "layer.discard": true,
  "layer.rename": true,
  "layer.reorder": true,
  "layer.visibility": true,
  "layer.lock": true,
  "layer.activate": true,
  "layer.print": true,
  "layer.settings": true,
  "layer.move": true,
  "page.add": true,
  "page.delete": true,
  "page.duplicate": true,
  "page.move": true,
  "page.rename": true,
  "page.setup": true,
  "page.fields": true,
  "page.guide": true,
  "page.resize": true,
  "page.background": true,
  "page.auto_expand": true,
  "page.fit": true,
  shape_data: true,
  tooltip: true,
  crop: true,
  "section.add": true,
  "section.rename": true,
  "section.assign": true,
  "arrange.collapse": true,
  "arrange.expand": true,
  "page.steps": true,
  "table.clear": true,
} as const satisfies Record<HistoryKind, true>;

describe("撤销 / 重做分体按钮 · 设计契约", () => {
  const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

  it("DESIGN.md 写着分体按钮的规格，RibbonMenu.tsx 末尾有 HistorySplitTrigger", () => {
    const design = read("DESIGN.md");
    expect(design).toContain("`HistorySplitTrigger`");
    expect(design).toContain("最多 30 行");
    expect(design).toContain("更早的 N 步");
    const menu = read("src/ribbon/RibbonMenu.tsx");
    expect(menu).toContain("export function HistorySplitTrigger");
    expect(menu.lastIndexOf("export function HistorySplitTrigger")).toBeGreaterThan(
      menu.lastIndexOf("export function RibbonMenuSwatchGrid"),
    );
  });
});

describe("HistoryList（浮层内容单独渲染）", () => {
  it("按给定的一侧出行，点一行带回要跳的步数", () => {
    const onJump = vi.fn();
    const { getAllByRole } = render(
      <HistoryList entries={summary(UNDO, REDO).redo} onJump={onJump} />,
    );
    const rows = getAllByRole("menuitem");
    expect(rows.map((row) => row.textContent)).toEqual(["删除 2 个元素", "旋转"]);
    fireEvent.click(rows[1]);
    expect(onJump).toHaveBeenCalledWith(2);
  });
});
