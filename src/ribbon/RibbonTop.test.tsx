import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectContext } from "@/components/Projects";
import { EditorActionsContext, type RibbonTabId } from "@/lib/editorActions";
import * as ipc from "@/lib/ipc";
import i18n, { changeLanguage } from "@/i18n";
import { protectionSections } from "@/lib/selectionCaps";

import { readQuickAccess } from "./QuickAccess";
import { Ribbon } from "./Ribbon";
import { shortcutCommands } from "./commandSearch";
import { callCount, makeActions, testScene, type TestActions } from "./testActions";

const COLLAPSED_KEY = "editor.ribbonCollapsed";
const SEARCH_PLACEHOLDER = "搜索功能、素材和帮助…";

const spies = () => ({
  onTabChange: vi.fn(),
  onBack: vi.fn(),
  onUndo: vi.fn(),
  onRedo: vi.fn(),
  onOpenSettings: vi.fn(),
});

/**
 * 带状态的壳：像编辑器一样把「当前选项卡」存在外面并回传给功能区
 * （`onTabChange` 与外部切换都走同一个 state）。
 */
function Harness({
  actions,
  spies: callbacks,
}: {
  actions: TestActions;
  spies: ReturnType<typeof spies>;
}) {
  const [tab, setTab] = useState<RibbonTabId>("home");
  return (
    <EditorActionsContext.Provider value={actions}>
      {/* 画布上的空白处：在功能区外面 */}
      <button type="button" data-testid="outside" />
      {/* 外部把功能区带到某个选项卡（「背景视图」就是这么做的） */}
      <button type="button" data-testid="select-tab" onClick={() => setTab("design")} />
      <Ribbon
        activeTab={tab}
        onTabChange={(next) => {
          callbacks.onTabChange(next);
          setTab(next);
        }}
        onBack={callbacks.onBack}
        canUndo
        canRedo
        onUndo={callbacks.onUndo}
        onRedo={callbacks.onRedo}
        onOpenSettings={callbacks.onOpenSettings}
      />
    </EditorActionsContext.Provider>
  );
}

function renderRibbon(overrides: Record<string, unknown> = {}) {
  const actions = makeActions(overrides);
  const callbacks = spies();
  const view = render(<Harness actions={actions} spies={callbacks} />);
  return { actions, ...callbacks, ...view };
}

const search = () => screen.getByRole("searchbox", { name: SEARCH_PLACEHOLDER });
const tabpanel = () => screen.queryByRole("tabpanel");
const isCollapsed = () =>
  JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? "false") === true;

beforeEach(async () => {
  await changeLanguage("zh");
  window.localStorage.removeItem(COLLAPSED_KEY);
  window.localStorage.removeItem("editor.quickAccess");
});

describe("功能区顶部 · 选项卡行", () => {
  it("选项卡行是 开始 · 插入 · 设计 · 视图 · 符号 · 高级 · AI；列表的无障碍名称是「功能区选项卡」", () => {
    renderRibbon();
    const list = screen.getByRole("tablist", { name: "功能区选项卡" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "开始",
      "插入",
      "设计",
      "视图",
      "符号",
      "高级",
      "AIHOT",
    ]);
    // 入口型选项卡不再占选项卡位
    for (const name of ["发布", "分享", "选项", "帮助"]) {
      expect(screen.queryByRole("tab", { name })).not.toBeInTheDocument();
    }
  });

  it("页签只有一个 Tab 停靠点，左右按顺序循环，首尾键直接切换", () => {
    renderRibbon();
    const tabs = within(screen.getByRole("tablist", { name: "功能区选项卡" })).getAllByRole("tab");
    tabs[0].focus();
    for (const [key, index] of [["ArrowLeft", 6], ["ArrowRight", 0], ["End", 6], ["Home", 0], ["ArrowRight", 1]] as const) {
      fireEvent.keyDown(document.activeElement!, { key });
      expect(tabs[index]).toHaveFocus();
      expect(tabs.filter(tab => tab.tabIndex === 0)).toEqual([tabs[index]]);
      expect(tabs[index]).toHaveAttribute("aria-selected", "true");
      expect(tabs[index].getAttribute("aria-controls")).toBe(tabpanel()?.id);
      expect(tabpanel()).toHaveAttribute("aria-labelledby", tabs[index].id);
    }
    fireEvent.keyDown(tabs[1], { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
    expect(tabs[1]).toHaveFocus();
  });

  it.each([true, false])("向下进入命令，Esc 返回页签且保留最小化偏好 %s", (collapsed) => {
    renderRibbon();
    if (collapsed) fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    const tab = screen.getByRole("tab", { name: "开始" });
    tab.focus();
    fireEvent.keyDown(tab, { key: "ArrowDown" });
    expect(tabpanel()).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(tab).toHaveFocus();
    expect(isCollapsed()).toBe(collapsed);
    expect(!!tabpanel()).toBe(!collapsed);
  });

  it("AI 角标不进名称，选项卡可打开本地工具", () => {
    const view = renderRibbon();
    const ai=screen.getByRole("tab",{name:"AI"});
    expect(ai).toBeEnabled();
    expect(within(ai).getByText("HOT")).toBeInTheDocument();
    fireEvent.click(ai);
    expect(view.onTabChange).toHaveBeenCalledWith("ai");
    expect(tabpanel()).toHaveTextContent("图示制作");
    expect(within(tabpanel()!).getByRole("button",{name:"智能抠图"})).toBeDisabled();
  });

  it("切换选项卡会换内容", () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
    expect(view.onTabChange).toHaveBeenCalledWith("insert");
    expect(screen.getByRole("tab", { name: "插入" })).toHaveAttribute("aria-selected", "true");
    expect(tabpanel()).toHaveTextContent("图部件");
  });
});

describe("功能区顶部 · 「文件」弹层", () => {
  it("点「文件」出现弹层：新建（子菜单）、关闭文档、打开、选项接得通", async () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const menu = await screen.findByRole("menu", { name: "文件" });

    // 新建：展开子菜单，两项都接已有行为
    const new_ = within(menu).getByRole("menuitem", { name: "新建" });
    expect(new_).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(new_);
    const submenu = await within(menu).findByRole("group", { name: "新建" });
    fireEvent.click(within(submenu).getByRole("menuitem", { name: "空白绘图" }));
    expect(view.actions.newDocument).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const second = await screen.findByRole("menu", { name: "文件" });
    fireEvent.mouseMove(within(second).getByRole("menuitem", { name: "新建" }));
    const sub2 = await within(second).findByRole("group", { name: "新建" });
    fireEvent.click(within(sub2).getByRole("menuitem", { name: "从模板…" }));
    expect(view.onBack).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const third = await screen.findByRole("menu", { name: "文件" });
    fireEvent.click(within(third).getByRole("menuitem", { name: "关闭文档" }));
    expect(view.actions.closeDocument).toHaveBeenCalledTimes(1);

    // 打开：接编辑器动作上下文的 openDocument（「打开」对话框由外壳开）
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const opened = await screen.findByRole("menu", { name: "文件" });
    expect(within(opened).getByRole("menuitem", { name: "打开" })).toBeEnabled();
    fireEvent.click(within(opened).getByRole("menuitem", { name: "打开" }));
    expect(view.actions.openDocument).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const fourth = await screen.findByRole("menu", { name: "文件" });
    fireEvent.click(within(fourth).getByRole("menuitem", { name: "选项" }));
    expect(view.onOpenSettings).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("路线图项一律禁用并带统一提示，顺序照参考软件；导出与打印接得通", async () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const menu = await screen.findByRole("menu", { name: "文件" });
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual([
      "新建",
      "打开",
      "导入",
      "Mermaid绘图",
      "保存",
      "另存为",
      "导出为图片",
      "导出为PDF",
      "导出为更多格式",
      "打印",
      "分享",
      "发布",
      "关闭文档",
      "选项",
    ]);
    // 「打开」已经接通（多文档的「打开」对话框），不在禁用清单里
    for (const name of ["导入", "保存", "另存为", "分享", "发布"]) {
      const item = within(menu).getByRole("menuitem", { name });
      expect(item, name).toBeDisabled();
      expect(item.parentElement?.getAttribute("title"), name).toBe("即将推出");
    }
    // 导出与打印：直接调动作（图片先出选项浮层，那一步在编辑器里）
    fireEvent.click(within(menu).getByRole("menuitem", { name: "导出为图片" }));
    expect(view.actions.openExport).toHaveBeenCalledWith("image");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const again = await screen.findByRole("menu", { name: "文件" });
    fireEvent.click(within(again).getByRole("menuitem", { name: "导出为PDF" }));
    expect(view.actions.openExport).toHaveBeenCalledWith("pdf");

    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const third = await screen.findByRole("menu", { name: "文件" });
    fireEvent.click(within(third).getByRole("menuitem", { name: "打印" }));
    expect(view.actions.print).toHaveBeenCalledTimes(1);

    // 「导出为更多格式」展开子菜单，与右上导出菜单使用同一格式顺序
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const fourth = await screen.findByRole("menu", { name: "文件" });
    const more = within(fourth).getByRole("menuitem", { name: "导出为更多格式" });
    expect(more).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(more);
    const formats = await within(fourth).findByRole("group", { name: "导出为更多格式" });
    expect(within(formats).getAllByRole("menuitem").map(row=>row.textContent)).toEqual(["Word","Excel","PPT","SVG/EMF","HTML","Visio","CAD (DXF)","GIF 动图"]);
    fireEvent.click(within(formats).getByRole("menuitem", { name: "SVG/EMF" }));
    expect(view.actions.openExport).toHaveBeenCalledWith("svg");
    expect(within(menu).getByRole("menuitem", { name: "打开" })).toBeEnabled();
  });

  it("键盘从末项打开时忽略静止指针下的新建，随后在原行移动可打开分支", () => {
    renderRibbon();
    const file = screen.getByRole("button", { name: "文件" });
    fireEvent.keyDown(file, { key: "ArrowUp" });
    const row = screen.getByRole("menuitem", { name: "新建" });
    const focused = document.activeElement;
    fireEvent.mouseEnter(row);
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(focused);
    fireEvent.mouseMove(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(row).toHaveFocus();
  });

  it("点击没有自动获取焦点的父行也能进入二级菜单，Esc 退回父行", async () => {
    renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const menu = within(await screen.findByRole("menu", { name: "文件" }));
    const parent = menu.getByRole("menuitem", { name: "新建" });
    menu.getByRole("menuitem", { name: "选项" }).focus();
    fireEvent.click(parent);
    const first = menu.getByRole("menuitem", { name: "空白绘图" });
    await waitFor(() => expect(first).toHaveFocus());
    fireEvent.keyDown(first, { key: "Escape" });
    expect(parent).toHaveFocus();
    expect(parent).toHaveAttribute("aria-expanded", "false");
  });

  it("文件分支互斥，悬停后点击保持展开，退一级归焦，Mermaid 打开后收起", async () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const root = await screen.findByRole("menu", { name: "文件" });
    const row = (name: string) => within(root).getByRole("menuitem", { name });
    fireEvent.mouseMove(row("新建"));
    fireEvent.click(row("新建"));
    expect(row("新建")).toHaveAttribute("aria-expanded","true");
    fireEvent.mouseMove(row("导出为更多格式"));
    expect(row("新建")).toHaveAttribute("aria-expanded","false");
    fireEvent.keyDown(row("SVG/EMF"),{key:"Escape"});
    expect(row("导出为更多格式")).toHaveFocus();
    expect(within(root).queryByRole("group")).toBeNull();
    fireEvent.click(row("Mermaid绘图"));
    expect(view.actions.openMermaid).toHaveBeenCalledOnce();
    expect(root).not.toBeInTheDocument();
  });

  it("没接「打开」对话框时那一项是禁用的，不假装能点", async () => {
    const actions = makeActions({ openDocument: null });
    render(
      <EditorActionsContext.Provider value={actions}>
        <Ribbon activeTab="home" onTabChange={vi.fn()} onBack={vi.fn()} />
      </EditorActionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const menu = await screen.findByRole("menu", { name: "文件" });
    expect(within(menu).getByRole("menuitem", { name: "打开" })).toBeDisabled();  });

  it("没给打开设置的回调时「选项」是禁用的，不假装能点", async () => {
    const actions = makeActions();
    render(
      <EditorActionsContext.Provider value={actions}>
        <Ribbon activeTab="home" onTabChange={vi.fn()} onBack={vi.fn()} />
      </EditorActionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const menu = await screen.findByRole("menu", { name: "文件" });
    expect(within(menu).getByRole("menuitem", { name: "选项" })).toBeDisabled();
  });
});

describe("功能区顶部 · 右上入口与快捷栏", () => {
  it("右上「设置」打开选项对话框", () => {
    const view = renderRibbon();
    const settings = screen.getByRole("button", { name: "设置" });
    fireEvent.click(settings);
    expect(view.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("右上「导出」是下拉：图片 / PDF / SVG / 打印都接到动作；分享 / 发送与快捷栏的保存、更多保存选项仍禁用", async () => {
    const view = renderRibbon();
    for (const name of ["分享", "发送", "保存", "更多保存选项"]) {
      const button = screen.getByRole("button", { name });
      expect(button, name).toBeDisabled();
      expect(button.parentElement?.getAttribute("title"), name).toBe("即将推出");
    }
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    const menu = await screen.findByRole("menu", { name: "导出" });
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual(["导出为图片", "导出为PDF", "PDF 导出设置", "Word","Excel","PPT","SVG/EMF","HTML","Visio","CAD (DXF)","GIF 动图", "打印"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "导出为图片" }));
    expect(view.actions.openExport).toHaveBeenCalledWith("image");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    const again = await screen.findByRole("menu", { name: "导出" });
    fireEvent.click(within(again).getByRole("menuitem", { name: "SVG/EMF" }));
    expect(view.actions.openExport).toHaveBeenCalledWith("svg");
  });

  it("帮助切换到操作指南或展示本机快捷键", async () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", {name:"帮助"}));
    fireEvent.click(await screen.findByRole("menuitem",{name:"图文教程"}));
    expect(view.actions.openPanel).toHaveBeenCalledWith("guide");
    fireEvent.click(screen.getByRole("button", {name:"帮助"}));
    fireEvent.click(await screen.findByRole("menuitem",{name:"键盘快捷键"}));
    expect(screen.getByRole("dialog",{name:"键盘快捷键"})).toBeInTheDocument();
  });

  it("快捷键初次读取失败后一次重试即可录制，冲突不丢焦点", async () => {
    const read = vi.spyOn(ipc, "appSettingsGet")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ key_bindings: [["map", "mod+alt+j"]] } as Awaited<ReturnType<typeof ipc.appSettingsGet>>);
    try {
      renderRibbon();
      fireEvent.click(screen.getByRole("button", { name: "帮助" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "键盘快捷键" }));
      fireEvent.click(screen.getByRole("button", { name: "自定义快捷键" }));
      const dialog = within(await screen.findByRole("dialog", { name: "自定义快捷键" }));
      const row = dialog.getByRole("button", { name: "地图" });
      expect(read).toHaveBeenCalledTimes(2);
      expect(row).toHaveTextContent(/j/i);
      fireEvent.click(row);
      expect(row).toHaveFocus();
      expect(row).toHaveAttribute("aria-pressed", "true");
      fireEvent.keyDown(row, { key: "s", ctrlKey: true });
      expect(dialog.getByText("快捷键已被占用")).toBeVisible();
      expect(row).toHaveFocus();
      expect(row).toHaveTextContent(/j/i);
      fireEvent.keyDown(row, { key: "m", ctrlKey: true, altKey: true });
      expect(dialog.queryByText("快捷键已被占用")).toBeNull();
      expect(row).toHaveTextContent(/m/i);
      fireEvent.keyDown(row, { key: "Backspace" });
      expect(row.querySelector("kbd")).toBeNull();
    } finally {
      read.mockRestore();
    }
  });

  it("快捷键按本机命令、格式和分组过滤，空选禁用命令不执行", async () => {
    const read = vi.spyOn(ipc, "appSettingsGet").mockResolvedValue({
      key_bindings: [["home.connector.curved", "mod+alt+j"], ["insert.attachment", "mod+alt+p"],
        ["file.export.svg", "mod+alt+m"]],
    } as Awaited<ReturnType<typeof ipc.appSettingsGet>>);
    try {
      const { actions } = renderRibbon({ scene: testScene({ selection: null }) });
      fireEvent.click(screen.getByRole("button", { name: "帮助" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "键盘快捷键" }));
      fireEvent.click(screen.getByRole("button", { name: "自定义快捷键" }));
      const dialog = within(await screen.findByRole("dialog", { name: "自定义快捷键" }));
      const rows = () => dialog.getAllByRole("button", { pressed: false });
      // 命令表里的全部入口（含「悬停提示」与「CSV 转成图」）
      expect(rows()).toHaveLength(143);
      const search = dialog.getByRole("searchbox");
      const filter = (value: string) => fireEvent.change(search, { target: { value } });
      filter("EMF");
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toHaveTextContent(/svg/i);
      filter("字体和段落");
      expect(rows()).toHaveLength(8);
      filter("xxx-empty");
      expect(dialog.getByRole("status")).toHaveTextContent("没有匹配的功能");
      fireEvent.keyDown(search, { key: "m", ctrlKey: true, altKey: true });
      expect(actions.openExport).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole("button", { name: "返回" }));
      fireEvent.keyDown(document, { key: "Escape" });
      const press = (key: string, repeat = false) => fireEvent.keyDown(window, {
        key, ctrlKey: true, altKey: true, repeat,
      });
      press("m");
      press("m", true);
      expect(actions.openExport).toHaveBeenCalledExactlyOnceWith("svg");
      press("j");
      expect(actions.setFreehandConnector).toHaveBeenCalledWith(false);
      expect(actions.setConnectorKind).toHaveBeenCalledWith("curved");
      press("p");
      expect(actions.openAttachments).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  // 这条要把每条可录制的快捷键录一遍、再在四种现场逐条分发：jsdom 里本来就要跑四秒上下，
  // 全量并行时机器稍忙就越过默认的 5 秒线，单独放宽。
  it("快捷键逐行录制后均能分发，禁用项拦住按键且不发动作", async () => {
    const read = vi.spyOn(ipc, "appSettingsGet").mockResolvedValue({} as Awaited<ReturnType<typeof ipc.appSettingsGet>>);
    const write = vi.spyOn(ipc, "appSettingsSet").mockImplementation(async (settings) => settings);
    try {
      const { rerender } = renderRibbon();
      fireEvent.click(screen.getByRole("button", { name: "帮助" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "键盘快捷键" }));
      fireEvent.click(screen.getByRole("button", { name: "自定义快捷键" }));
      const dialog = within(await screen.findByRole("dialog", { name: "自定义快捷键" }));
      const rows = dialog.getAllByRole("button", { pressed: false });
      const keys = [false, true].flatMap(ctrlKey => [false, true].flatMap(shiftKey =>
        [..."abcdefghijklmnopqrstuvwxyz0123456789"].map(key => ({ key, ctrlKey, shiftKey, altKey: true })),
      )).filter(e => !e.ctrlKey || e.shiftKey || e.key !== "v");
      rows.forEach((row, i) => fireEvent.keyDown(row, keys[i]));
      fireEvent.click(dialog.getByRole("button", { name: "保存" }));
      await screen.findByRole("button", { name: "自定义快捷键" });
      fireEvent.keyDown(document, { key: "Escape" });
      const entries = write.mock.calls[0][0].key_bindings!;
      expect(entries).toHaveLength(rows.length);
      const base = testScene();
      const shape = { ...base.items[0], text_style: base.text_defaults };
      const selected = (ids: string[], locked = false) => testScene({
        items: [
          ...["e1", "e2", "e3"].map(id => ({ ...shape, id, locked })),
          { ...shape, id: "line", kind: "connector" }, { ...shape, id: "text", kind: "text" },
        ],
        selection: { ids, all_locked: locked, can_boolean: ids.length > 1 },
        outline: [],
      });
      const executed = new Set<string>();
      for (const scene of [base, selected(["e1"]), selected(["e1", "e2", "e3"]), selected(["e1"], true)]) {
        const actions = makeActions({
          scene, canRestoreView: scene !== base,
          setAvoidObstacles: vi.fn(), setTextDefaults: vi.fn(), setTextProps: vi.fn(),
        });
        rerender(<Harness actions={actions} spies={spies()} />);
        const disabled = new Set(scene === base ? ["lines", "texts", "brush", "symbol"] : []);
        if (scene.selection?.all_locked) disabled.add("shapes");
        if (scene.selection?.ids.length !== 1) disabled.add("symbol");
        for (const cmd of shortcutCommands) {
          if (cmd.available && !cmd.available(actions)) disabled.add(cmd.id);
        }
        for (const [i, [id]] of entries.entries()) {
          if (id === "table") continue;
          const before = callCount(actions);
          expect(fireEvent.keyDown(window, keys[i]), id).toBe(false);
          const called = callCount(actions) > before;
          expect(called, id).toBe(!disabled.has(id));
          if (called) executed.add(id);
        }
      }
      expect(entries.filter(([id]) => id !== "table" && !executed.has(id))).toEqual([]);
      const table = entries.findIndex(([id]) => id === "table");
      expect(fireEvent.keyDown(window, keys[table])).toBe(false);
      expect(screen.getByRole("dialog")).toBeVisible();
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  }, 20_000);

  it("快捷键按 Esc 询问保存，取消回到录制行，写入失败保留修改再保存", async () => {
    const read = vi.spyOn(ipc, "appSettingsGet").mockResolvedValue({
      key_bindings: [["map", "mod+alt+j"], ["brush", "mod+alt+p"]],
    } as Awaited<ReturnType<typeof ipc.appSettingsGet>>);
    const write = vi.spyOn(ipc, "appSettingsSet").mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async (settings) => settings);
    try {
      renderRibbon();
      fireEvent.click(screen.getByRole("button", { name: "帮助" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "键盘快捷键" }));
      const customize = () => fireEvent.click(screen.getByRole("button", { name: "自定义快捷键" }));
      customize();
      const row = () => within(screen.getByRole("dialog", { name: "自定义快捷键" }))
        .getByRole("button", { name: "地图" });
      const record = (key: string) => {
        fireEvent.click(row());
        fireEvent.keyDown(row(), { key, ctrlKey: true, altKey: true });
        fireEvent.keyDown(row(), { key: "Escape" });
      };
      record("j");
      expect(screen.queryByRole("dialog", { name: "保存快捷键改动？" })).toBeNull();
      customize();
      record("m");
      const question = () => screen.getByRole("dialog", { name: "保存快捷键改动？" });
      fireEvent.keyDown(question(), { key: "Escape" });
      await waitFor(() => expect(row()).toHaveFocus());
      expect(row()).toHaveTextContent(/m/i);
      expect(write).not.toHaveBeenCalled();
      fireEvent.keyDown(row(), { key: "Escape" });
      fireEvent.click(within(question()).getByRole("button", { name: "保存" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("无法读写快捷键");
      expect(row()).toHaveTextContent(/m/i);
      fireEvent.click(within(screen.getByRole("dialog", { name: "自定义快捷键" }))
        .getByRole("button", { name: "保存" }));
      await screen.findByRole("button", { name: "自定义快捷键" });
      expect(write).toHaveBeenLastCalledWith(expect.objectContaining({
        key_bindings: [["brush", "mod+alt+p"], ["map", "mod+alt+m"]],
      }));
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });

  it("撤销 / 重做与返回首页照常", () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    fireEvent.click(screen.getByRole("button", { name: "重做" }));
    fireEvent.click(screen.getByRole("button", { name: "返回首页" }));
    expect(view.onUndo).toHaveBeenCalledTimes(1);
    expect(view.onRedo).toHaveBeenCalledTimes(1);
    expect(view.onBack).toHaveBeenCalledTimes(1);
  });
});

describe("功能区顶部 · 命令搜索", () => {
  it("工程扩展名提供保存和另存两条独立命令，不触发图片导出", async () => {
    const actions = makeActions();
    const files = {
      save: vi.fn(), savePage: vi.fn(), pick: vi.fn(), manage: vi.fn(),
      recover: vi.fn(), protect: vi.fn(), adopt: vi.fn(),
      openPath: vi.fn(), openFile: vi.fn(),
    };
    render(
      <ProjectContext.Provider value={files}>
        <Harness actions={actions} spies={spies()} />
      </ProjectContext.Provider>,
    );
    for (const label of ["保存", "另存为"]) {
      fireEvent.change(search(), { target: { value: "emage" } });
      const list = await screen.findByRole("listbox");
      const options = within(list).getAllByRole("option");
      expect(options).toHaveLength(2);
      fireEvent.click(within(list).getByRole("option", { name: new RegExp("^" + label) }));
    }
    expect(files.save.mock.calls).toEqual([[false], [true]]);
    expect(actions.openExport).not.toHaveBeenCalled();
  });

  it("搜索可直接执行更多视图选项、显示开关和缩放，背景视图带到设计页", async () => {
    const { actions } = renderRibbon();
    const execute = async (value: string) => {
      fireEvent.change(search(), { target: { value } });
      await screen.findByRole("listbox");
      fireEvent.keyDown(search(), { key: "Enter" });
      expect(search()).toHaveValue("");
    };
    await execute("嵌套选择");
    expect(actions.setNestedPick).toHaveBeenLastCalledWith(true);
    await execute("仅框选完全包含的对象");
    expect(actions.setView).toHaveBeenLastCalledWith({ containsOnly: true });
    await execute("突出关联路径");
    expect(actions.setView).toHaveBeenLastCalledWith({ highlightFlow: true });
    await execute("流向动效");
    expect(actions.setView).toHaveBeenLastCalledWith({ animateFlow: true, highlightFlow: true });
    await execute("页面导航");
    expect(actions.setPageNav).toHaveBeenLastCalledWith(true);
    await execute("标尺");
    expect(actions.setView).toHaveBeenLastCalledWith({ ruler: false });
    await execute("放大");
    expect(actions.zoomIn).toHaveBeenCalledOnce();
    await execute("自定义缩放");
    expect(actions.openZoomDialog).toHaveBeenCalledOnce();
    await execute("背景视图");
    expect(actions.selectRibbonTab).toHaveBeenLastCalledWith("design");
    expect(actions.page).not.toHaveBeenCalled();
  });

  it("18 项保护均可搜索，混选显示半选并统一开启，解除锁定和清除保护各自独立", async () => {
    const base = testScene().items[0];
    const scene = testScene({
      selection: { ids: ["s", "c", "locked-layer"] },
      items: [
        { ...base, id: "s", locked: true, raw_text: "A", protection: { width: true, height: true } },
        { ...base, id: "c", kind: "connector", protection: { height: true } },
        { ...base, id: "locked-layer", layer_locked: true, locked: true },
      ],
    });
    const { actions } = renderRibbon({scene});
    const choose = async (label: string, mixed = false) => {
      fireEvent.change(search(), { target: { value: label } });
      const list = await screen.findByRole("listbox");
      const row = within(list).getAllByRole("option")[0];
      expect(row).toHaveTextContent(label);
      if (label === "解除锁定") expect(row.querySelector("kbd")).toBeNull();
      if (mixed) expect(within(row).getByRole("img", {name: "多种值"})).toBeInTheDocument();
      fireEvent.click(row);
    };
    for (const [, aspects] of protectionSections) {
      for (const aspect of aspects) {
        await choose(i18n.t("ribbon.protection." + aspect), aspect === "width");
        expect(actions.arrange).toHaveBeenLastCalledWith({
          kind: "set_protection", aspect, on: aspect !== "height",
        });
      }
    }
    expect(actions.arrange).toHaveBeenCalledTimes(18);
    await choose("取消所有保护");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "clear_protection" });
    await choose("解除锁定");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "unlock" });
  });

  it("空选搜索只改文字预设，达到字号上限不提供增大命令", async () => {
    const setTextDefaults = vi.fn();
    const { actions } = renderRibbon({ setTextDefaults, textDefaults:{ style:{ font_size:400 } } });
    fireEvent.change(search(), {target:{value:"增大字号"}});
    await screen.findByRole("listbox");
    expect(document.querySelector('[id$="-home.fontIncrease"]')).toBeNull();
    for (const [value, patch] of [["减小字号", {font_size:398}], ["加粗", {bold:true}]] as const) {
      fireEvent.change(search(), {target:{value}});
      await screen.findByRole("listbox");
      fireEvent.keyDown(search(), {key:"Enter"});
      expect(setTextDefaults).toHaveBeenLastCalledWith({style:expect.objectContaining(patch)});
    }
    expect(actions.setTextStyle).not.toHaveBeenCalled();
  });

  it("选中文字的八个格式命令使用当前值，纯图形不列路径文字", async () => {
    const base = testScene();
    const { actions } = renderRibbon({scene:testScene({
      selection:{ids:["e1"]}, items:[{...base.items[0], text_style:{...base.text_defaults, bold:true}}],
    })});
    for (const [key, patch] of [
      ["bold", {bold:false}], ["italic", {italic:true}], ["underline", {underline:true}],
      ["strike", {strike:true}], ["superscript", {script:"superscript"}],
      ["subscript", {script:"subscript"}], ["fontIncrease", {font_size:12}], ["fontDecrease", {font_size:8}],
    ] as const) {
      fireEvent.change(search(), {target:{value:i18n.t("ribbon." + key)}});
      await screen.findByRole("listbox");
      fireEvent.keyDown(search(), {key:"Enter"});
      expect(actions.setTextStyle).toHaveBeenLastCalledWith(expect.objectContaining(patch));
    }
    expect(actions.setTextStyle).toHaveBeenCalledTimes(8);
    fireEvent.change(search(), {target:{value:"文本在路径上"}});
    await screen.findByRole("listbox");
    expect(document.querySelector('[id$="-home.textOnPath"]')).toBeNull();
  });

  it("锁定图层的选区不开放文字、颜色和排列搜索，也不改预设", async () => {
    const setTextDefaults = vi.fn();
    const { actions } = renderRibbon({setTextDefaults, scene:testScene({
      selection:{ids:["e1"]},items:[{...testScene().items[0],locked:true,layer_locked:true}],
    })});
    for (const key of ["fontName", "fontSize", "bold", "fontColor", "lineSpacing", "fill", "size"]) {
      fireEvent.change(search(), {target:{value:i18n.t("ribbon." + key)}});
      await screen.findByRole("listbox");
      expect(document.querySelector(`[id$="-home.${key}"]`)).toBeNull();
    }
    expect(setTextDefaults).not.toHaveBeenCalled();
    expect(actions.setTextStyle).not.toHaveBeenCalled();
  });

  it("搜索文字选项在空选时只改预设", async () => {
    const setTextDefaults = vi.fn();
    renderRibbon({setTextDefaults});
    const execute = async (value: string) => {
      fireEvent.change(search(), {target: { value }});
      await screen.findByRole("listbox");
      fireEvent.keyDown(search(), { key: "Enter" });
    };
    await execute("自动换行");
    expect(setTextDefaults).toHaveBeenLastCalledWith({wrap:false});
    await execute("根据文字调整文本框大小");
    expect(setTextDefaults).toHaveBeenLastCalledWith({auto_fit:"resize_shape"});
    await execute("不自动调整文本框大小");
    expect(setTextDefaults).toHaveBeenLastCalledWith({auto_fit:"none"});
  });

  it("混选连接线时搜索避障与下拉共用勾选和样式", async () => {
    const setAvoidObstacles = vi.fn();
    const base = testScene().items[0];
    const scene = testScene({
      selection:{ids:["a","b"]},
      items:[{...base,id:"a",kind:"connector",avoid:true},{...base,id:"b",kind:"connector",avoid:false}],
    });
    const { actions } = renderRibbon({scene, setAvoidObstacles});
    fireEvent.change(search(), {target: {value:"自动避障"}});
    await screen.findByRole("listbox");
    fireEvent.keyDown(search(), {key:"Enter"});
    expect(setAvoidObstacles).toHaveBeenCalledWith(true);
    expect(actions.setStyle).toHaveBeenCalledWith(expect.objectContaining({avoid:true}));
  });

  it("三语搜索切换绘图与线型，从自由曲线切回直角线清除自由绘制状态", async () => {
    const { actions } = renderRibbon();
    const execute = async (value: string) => {
      fireEvent.change(search(), { target: { value } });
      await screen.findByRole("listbox");
      fireEvent.keyDown(search(), { key: "Enter" });
      expect(search()).toHaveValue("");
    };
    await execute("套索選擇");
    expect(actions.setTool).toHaveBeenLastCalledWith("lasso");
    await execute("连接点工具");
    expect(actions.setTool).toHaveBeenLastCalledWith("ports");
    await execute("按类型选择");
    expect(actions.openSelectByKind).toHaveBeenCalledOnce();
    await execute("全选");
    expect(actions.selectAll).toHaveBeenCalledOnce();
    await execute("Select all shapes");
    expect(actions.selectByKind).toHaveBeenCalledWith(["shape"]);
    for (const [label, tool] of [["矩形工具", "rectangle"], ["橢圓工具", "ellipse"],
      ["Line tool", "line"], ["贝塞尔曲线工具", "bezier"]]) {
      await execute(label);
      expect(actions.setDrawTool).toHaveBeenLastCalledWith(tool);
    }
    await execute("自由曲线连接线");
    expect(actions.setFreehandConnector).toHaveBeenLastCalledWith(true);
    expect(actions.setTool).toHaveBeenLastCalledWith("connector");
    for (const [label, kind] of [["直角连接线", "orthogonal"], ["曲線連接線", "curved"],
      ["Straight connector", "straight"]]) {
      await execute(label);
      expect(actions.setFreehandConnector).toHaveBeenLastCalledWith(false);
      expect(actions.setConnectorKind).toHaveBeenLastCalledWith(kind);
    }
    await execute("重复当前工具");
    expect(actions.setRepeatTool).toHaveBeenCalledWith(true);
  });

  it("仅有锁定或禁止选择的同类图形时搜索不执行按种类选择", async () => {
    const [item] = testScene().items;
    const { actions } = renderRibbon({
      scene: testScene({ items: [
        { ...item, locked: true },
        { ...item, id: "protected", protection: { select: true } },
      ] }),
    });
    fireEvent.change(search(), { target: { value: "选择所有形状" } });
    await screen.findByRole("listbox");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(actions.selectByKind).not.toHaveBeenCalled();
  });

  it("弹层保留输入焦点，中文组词中的回车和 Esc 不执行命令", async () => {
    const view=renderRibbon();
    const input=search();
    input.focus();
    fireEvent.change(input,{target:{value:"公式"}});
    const list=await screen.findByRole("listbox");
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-controls",list.id);
    fireEvent.keyDown(input,{key:"Enter",isComposing:true});
    fireEvent.keyDown(input,{key:"Escape",keyCode:229});
    expect(view.actions.openFormula).not.toHaveBeenCalled();
    expect(input).toHaveValue("公式");
    expect(list).toBeInTheDocument();
    fireEvent.keyDown(input,{key:"Enter"});
    expect(view.actions.openFormula).toHaveBeenCalledOnce();
  });
  it("搜索打开拼写检查，智能形状支持空选区创建和选区编辑", async () => {
    const view = renderRibbon();
    const execute = async (value: string) => {
      fireEvent.change(search(), {target:{value}});
      await screen.findByRole("listbox");
      fireEvent.keyDown(search(),{key:"Enter"});
    };
    await execute("拼写检查");
    expect(view.actions.openSpelling).toHaveBeenCalledOnce();
    await execute("创建智能形状");
    expect(view.actions.openSmartShape).toHaveBeenCalledOnce();
    view.unmount();
    const scene = testScene();
    const enabled = renderRibbon({
      scene: testScene({selection: {ids: [scene.items[0].id],smart:{source:scene.items[0].id}}}),
    });
    await execute("编辑智能形状");
    expect(enabled.actions.openSmartShape).toHaveBeenCalledOnce();
  });
  it("按导出格式与扩展名进入相同的设置", async () => {
    const view=renderRibbon();
    for(const [query,kind] of [["EMF","svg"],["docx","docx"],["Visio","vsdx"],["DXF","dxf"],["GIF","gif"],["PNG","image"],["TIFF","image"],["JPG","image"],["EPS","image"]]){
      fireEvent.change(search(),{target:{value:query}});
      await screen.findByRole("listbox");
      fireEvent.keyDown(search(),{key:"Enter"});
      expect(view.actions.openExport).toHaveBeenLastCalledWith(kind);
    }
  });
  it.each(["insert.table", "insert.container", "insert.pageNumber", "design.watermark",
    "design.borderTitle", "design.pageSize", "design.orientation", "design.jumper", "design.unit"])(
    "最小化时搜索 %s 直接打开原菜单，分体按钮不触发默认操作", async id => {
      window.localStorage.setItem(COLLAPSED_KEY, "true");
      const { actions } = renderRibbon();
      fireEvent.change(search(), { target: { value: i18n.t("ribbon." + id.split(".")[1]) } });
      const list = await screen.findByRole("listbox");
      const row = within(list).getAllByRole("option").find(el => el.id.endsWith("-" + id));
      expect(row).toBeDefined();
      fireEvent.click(row!);
      const trigger = document.querySelector(`[data-search-command="${id}"] button[aria-haspopup=menu]`);
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(actions.page).not.toHaveBeenCalled();
      expect(actions.insertTable).not.toHaveBeenCalled();
      expect(actions.insertSymbol).not.toHaveBeenCalled();
      expect(isCollapsed()).toBe(true);
    },
  );

  it("统计窗口从最小化的功能区打开，只查询一次", async () => {
    window.localStorage.setItem(COLLAPSED_KEY, "true");
    const { actions } = renderRibbon();
    fireEvent.change(search(), { target: { value: "形状统计" } });
    await screen.findByRole("listbox");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(await screen.findByRole("dialog", { name: "形状数量统计" })).toBeVisible();
    expect(actions.pageStats).toHaveBeenCalledTimes(1);
  });

  it("搜索超链接、附件、注释和悬停提示：没有选区时灰显并说明原因，有选区才能执行；模板打开左栏", async () => {
    const empty = renderRibbon();
    for (const key of ["hyperlink","attachment","annotation","tooltip"]) {
      fireEvent.change(search(), {target:{value:i18n.t("ribbon." + key)}});
      await screen.findByRole("listbox");
      // 用不了的命令不藏：排在后面灰显（不是可选项）、带原因，回车也不执行
      const row = document.querySelector(`[data-search-blocked="insert.${key}"]`);
      expect(row).not.toBeNull();
      expect(row).toHaveAttribute("aria-disabled", "true");
      expect(row).toHaveTextContent(i18n.t("qat.reasons.needSelection"));
      expect(document.querySelector(`[id$="-insert.${key}"]`)).toBeNull();
    }
    expect(within(screen.getByRole("listbox")).queryByText("没有匹配的功能")).toBeNull();
    empty.unmount();
    const { actions } = renderRibbon({scene:testScene({selection:{ids:["e1"]}})});
    for (const key of ["hyperlink","attachment","annotation","tooltip","template"]) {
      fireEvent.change(search(), {target:{value:i18n.t("ribbon." + key)}});
      await screen.findByRole("listbox");
      fireEvent.click(document.querySelector(`[id$="-insert.${key}"]`)!);
    }
    expect(actions.openLinkDialog).toHaveBeenCalledOnce();
    expect(actions.openAttachments).toHaveBeenCalledOnce();
    expect(actions.openNoteDialog).toHaveBeenCalledOnce();
    expect(actions.openTooltipDialog).toHaveBeenCalledOnce();
    expect(actions.openMaterials).toHaveBeenCalledWith("template");
  });

  it("用不了的命令排在可用项之后并带原因，回车落在可用项上；两样都没有才提示没匹配", async () => {
    // 空选区、没有上一视图：注释与「上一视图」用不了，其它视图命令照常
    renderRibbon({ scene: testScene({ selection: null }) });
    fireEvent.change(search(), { target: { value: "视图" } });
    const list = await screen.findByRole("listbox");
    const options = within(list).getAllByRole("option");
    const blocked = list.querySelectorAll("[data-search-blocked]");
    expect(blocked.length).toBeGreaterThan(0);
    expect(list.querySelector('[data-search-blocked="view.previous"]')).toHaveTextContent(
      i18n.t("qat.reasons.noPreviousView"));
    expect(list.querySelector('[data-search-blocked="view.fitSelection"]')).toHaveTextContent(
      i18n.t("qat.reasons.needSelection"));
    // 灰显行排在最后一个可用项之后
    expect(Array.from(blocked).every((row) =>
      (row.compareDocumentPosition(options.at(-1)!) & Node.DOCUMENT_POSITION_PRECEDING) !== 0)).toBe(true);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(search()).toHaveValue("");
    // 只有用不了的命令：不算「没匹配」，回车不执行
    fireEvent.change(search(), { target: { value: i18n.t("ribbon.annotation") } });
    const only = await screen.findByRole("listbox");
    expect(within(only).queryAllByRole("option")).toHaveLength(0);
    expect(within(only).queryByText("没有匹配的功能")).toBeNull();
    expect(only.querySelector('[data-search-blocked="insert.annotation"]')).toHaveTextContent(
      i18n.t("qat.reasons.needSelection"));
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(search()).toHaveValue(i18n.t("ribbon.annotation"));
    // 真的什么都没有才提示
    fireEvent.change(search(), { target: { value: "根本不存在的功能" } });
    expect(within(await screen.findByRole("listbox")).getByText("没有匹配的功能")).toBeInTheDocument();
  });

  it("输入即筛：输入「主题」出结果，含 设计 / 主题；回车执行并切到它所在的选项卡", async () => {
    const view = renderRibbon();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    fireEvent.change(search(), { target: { value: "主题" } });
    const list = await screen.findByRole("listbox");
    const texts = within(list)
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(texts[0]).toBe("主题设计 · 美化");
    expect(texts.some((text) => text.startsWith("一键美化"))).toBe(true);
    // 直接展开画廊，浏览不改变主题。
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(view.onTabChange).toHaveBeenCalledWith("design");
    expect(document.querySelector('[data-search-command="design.theme"] button[aria-haspopup=menu]'))
      .toHaveAttribute("aria-expanded", "true");
    expect(view.actions.applyTheme).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(search()).toHaveValue("");
  });

  it("↑ ↓ 移动高亮；回车执行高亮的那条（动作 + 切选项卡）", async () => {
    const view = renderRibbon();
    fireEvent.change(search(), { target: { value: "标尺" } });
    const list = await screen.findByRole("listbox");
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(1);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(view.actions.setView).toHaveBeenCalledWith({ ruler: false });
    expect(view.onTabChange).toHaveBeenCalledWith("view");
    expect(view.actions.selectRibbonTab).not.toHaveBeenCalled();
  });

  it("点一条结果同样执行", async () => {
    const view = renderRibbon();
    fireEvent.change(search(), { target: { value: "查找" } });
    const list = await screen.findByRole("listbox");
    fireEvent.click(within(list).getByRole("option", { name: /查找和替换/ }));
    expect(view.actions.openFindReplace).toHaveBeenCalledTimes(1);
    expect(view.onTabChange).toHaveBeenCalledWith("advanced");
  });

  it("没有匹配时提示；Esc 清空并收起", async () => {
    renderRibbon();
    fireEvent.change(search(), { target: { value: "根本不存在的功能" } });
    const list = await screen.findByRole("listbox");
    expect(within(list).getByText("没有匹配的功能")).toBeInTheDocument();
    fireEvent.keyDown(search(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(search()).toHaveValue("");
  });

  it.each([["网格背景", true], ["纯色背景", false]] as const)(
    "搜索 %s 切换显示模式，保留页面颜色", async (name, grid) => {
      const { actions } = renderRibbon({ view: { ...makeActions().view, grid: !grid } });
      fireEvent.change(search(), { target: { value: name } });
      const list = await screen.findByRole("listbox");
      fireEvent.click(within(list).getByRole("option", { name: new RegExp(name) }));
      expect(actions.setView).toHaveBeenCalledWith({ grid });
      expect(actions.page).not.toHaveBeenCalled();
    },
  );

  it("英文界面里按英文也能搜到同一个入口", async () => {
    await changeLanguage("en");
    renderRibbon();
    fireEvent.change(screen.getByRole("searchbox", { name: /Search features/ }), {
      target: { value: "beautify" },
    });
    const list = await screen.findByRole("listbox");
    expect(
      within(list)
        .getAllByRole("option")
        .some((option) => /Beautify/.test(option.textContent ?? "")),
    ).toBe(true);
  });

  it("文件弹层里的入口也搜得到：空白绘图新建、从模板回首页", async () => {
    const view = renderRibbon();
    fireEvent.change(search(), { target: { value: "空白绘图" } });
    const list = await screen.findByRole("listbox");
    fireEvent.click(within(list).getByRole("option", { name: /空白绘图/ }));
    expect(view.actions.newDocument).toHaveBeenCalledTimes(1);

    fireEvent.change(search(), { target: { value: "模板" } });
    const again = await screen.findByRole("listbox");
    fireEvent.click(within(again).getByRole("option", { name: /从模板/ }));
    expect(view.onBack).toHaveBeenCalledTimes(1);
  });
});

describe("功能区顶部 · 最小化", () => {
  it("双击只切页一次，折叠和固定展开与右侧按钮共享状态", () => {
    const view = renderRibbon();
    const twice = (name: string) => {
      const tab = screen.getByRole("tab", { name });
      fireEvent.click(tab, { detail: 1 });
      fireEvent.click(tab, { detail: 2 });
      fireEvent.doubleClick(tab);
    };
    expect(tabpanel()?.parentElement).not.toHaveClass("shadow-md");
    twice("开始");
    expect(view.onTabChange).toHaveBeenCalledTimes(1);
    expect(isCollapsed()).toBe(true);
    expect(tabpanel()).toBeNull();
    expect(screen.getByRole("button", { name: "展开功能区" })).toHaveAttribute("aria-expanded", "false");
    twice("视图");
    expect(view.onTabChange).toHaveBeenCalledTimes(2);
    expect(isCollapsed()).toBe(false);
    fireEvent.pointerDown(screen.getByTestId("outside"));
    expect(tabpanel()).toHaveTextContent("幻灯片");
    expect(screen.getByRole("button", { name: "最小化功能区" })).toHaveAttribute("aria-expanded", "true");
  });

  it("最小化后内容不占位置；点任一选项卡临时展开那一页；状态记在本地", () => {
    const view = renderRibbon();
    expect(tabpanel()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    expect(tabpanel()).not.toBeInTheDocument();
    expect(isCollapsed()).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    expect(view.onTabChange).toHaveBeenCalledWith("view");
    expect(tabpanel()).toHaveTextContent("幻灯片");
    // 两侧翻组按钮和中间轨道一起浮在画布上，只有中间的工具组滚动。
    expect(tabpanel()?.parentElement).toHaveClass("absolute", "shadow-md");
    expect(tabpanel()).toHaveClass("overflow-x-auto");
    // 临时展开不改变最小化状态
    expect(isCollapsed()).toBe(true);
    expect(screen.getByRole("button", { name: "展开功能区" })).toBeInTheDocument();
  });

  it("临时展开后：点面板外收回", () => {
    renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    expect(tabpanel()).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByTestId("outside"));
    expect(tabpanel()).not.toBeInTheDocument();
    // 收回后最小化状态还在：再点选项卡又能临时展开
    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    expect(tabpanel()).toHaveTextContent("美化");
  });

  it("临时展开后：Esc 收回，且不再传到编辑器的快捷键", () => {
    renderRibbon();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    try {
      fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
      fireEvent.click(screen.getByRole("tab", { name: "设计" }));
      expect(tabpanel()).toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(tabpanel()).not.toBeInTheDocument();
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });

  it("临时展开后：统计窗口接管焦点，Esc 逐级返回命令和页签", async () => {
    const { actions } = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    const tab = screen.getByRole("tab", { name: "高级" });
    fireEvent.click(tab);
    const trigger = screen.getByRole("button", { name: "形状统计" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "形状数量统计" });
    expect(dialog).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "各页统计" }));
    expect(await within(dialog).findByRole("table")).toBeVisible();
    expect(actions.pageStats).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(trigger).toHaveFocus());
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(tabpanel()).toBeNull();
    expect(tab).toHaveFocus();
    expect(isCollapsed()).toBe(true);
  });

  it("临时展开后：执行普通动作就收回", async () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "从首页开始" }));
    expect(view.actions.present).toHaveBeenCalledWith("first");
    await waitFor(() => expect(tabpanel()).not.toBeInTheDocument());
  });

  it("临时展开后：点带下拉的触发器先打开浮层（面板留着），选完才收回", async () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "缩放预设" }));
    const menu = await screen.findByRole("menu", { name: "缩放预设" });
    expect(tabpanel()).toBeInTheDocument();
    const option = within(menu).getByRole("option", { name: "75%" });
    option.focus();
    fireEvent.click(option);
    expect(view.actions.setZoom).toHaveBeenCalledWith(0.75);
    await waitFor(() => expect(tabpanel()).not.toBeInTheDocument());
    expect(screen.getByRole("tab", { name: "视图" })).toHaveFocus();
  });

  it("临时展开后：顶部栏上的撤销执行完同样收回", () => {
    const view = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(view.onUndo).toHaveBeenCalledTimes(1);
    expect(tabpanel()).not.toBeInTheDocument();
  });

  it("折叠时从外面切选项卡（背景视图把功能区带到设计）：临时展开那一页", () => {
    renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    expect(tabpanel()).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("select-tab"));
    expect(screen.getByRole("tab", { name: "设计" })).toHaveAttribute("aria-selected", "true");
    expect(tabpanel()).toHaveTextContent("美化");
  });

  it("重进编辑器仍是折叠；点「展开功能区」恢复", () => {
    const first = renderRibbon();
    fireEvent.click(screen.getByRole("button", { name: "最小化功能区" }));
    first.unmount();

    renderRibbon();
    expect(tabpanel()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开功能区" }));
    expect(tabpanel()).toBeInTheDocument();
    expect(isCollapsed()).toBe(false);
  });
});

describe("快速访问工具栏", () => {
  it("右键和 Shift+F10 打开相同配置，勾选时不执行文件操作", () => {
    const actions = makeActions();
    const files = {
      save: vi.fn(), savePage: vi.fn(), pick: vi.fn(), manage: vi.fn(),
      recover: vi.fn(), protect: vi.fn(), adopt: vi.fn(),
      openPath: vi.fn(), openFile: vi.fn(),
    };
    render(
      <ProjectContext.Provider value={files}>
        <Harness actions={actions} spies={spies()} />
      </ProjectContext.Provider>,
    );
    const bar = within(screen.getByRole("group", { name: "快速访问工具栏" }));
    const button = (name: string) => bar.getByRole("button", {name});
    for (const name of ["新建", "另存为", "打印", "导入", "导出", "加粗"]) {
      if (name === "打印") fireEvent.keyDown(button("保存"), {key: "F10", shiftKey: true});
      else fireEvent.contextMenu(button("保存"));
      fireEvent.click(screen.getByRole("menuitemcheckbox", {name}));
      expect(button("自定义快速访问工具栏")).toHaveFocus();
    }
    expect(actions.print).not.toHaveBeenCalled();
    expect(actions.newDocument).not.toHaveBeenCalled();
    expect(files.save).not.toHaveBeenCalled();
    expect(files.pick).not.toHaveBeenCalled();
    expect(actions.openExport).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", {name:"导出"})).toHaveLength(1);
    fireEvent.click(button("导入"));
    expect(files.pick).toHaveBeenCalledWith(true);
    fireEvent.click(button("导出"));
    const menu = screen.getByRole("menu", {name:"导出"});
    fireEvent.click(within(menu).getByRole("menuitem", {name:"导出为PDF"}));
    expect(actions.openExport).toHaveBeenCalledWith("pdf");
    expect(button("加粗")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button("新建"));
    fireEvent.click(button("另存为"));
    fireEvent.click(button("打印"));
    expect(actions.newDocument).toHaveBeenCalledOnce();
    expect(files.save.mock.calls).toEqual([[true]]);
    expect(actions.print).toHaveBeenCalledOnce();
  });

  it("损坏的偏好使用默认值，只恢复有定义的布尔开关", () => {
    const defaults = readQuickAccess(null);
    expect(readQuickAccess("{")).toEqual(defaults);
    expect(readQuickAccess('{"undo":0,"extra":true,"find":true}')).toEqual({
      ...defaults,
      find: true,
    });
  });

  it("隐藏全部默认命令后仍能增添命令，移到下方再恢复", () => {
    const { actions } = renderRibbon();
    const bar = () => within(screen.getByRole("group", { name: "快速访问工具栏" }));
    const customize = () => bar().getByRole("button", { name: "自定义快速访问工具栏" });
    const toggle = (name: string) => {
      fireEvent.click(customize());
      fireEvent.click(screen.getByRole("menuitemcheckbox", { name }));
      expect(customize()).toHaveFocus();
    };
    for (const name of ["撤销", "重做", "保存"]) toggle(name);
    expect(bar().getAllByRole("button")).toEqual([customize()]);
    toggle("查找和替换");
    toggle("从当前页开始");
    toggle("在功能区下方显示");
    fireEvent.click(bar().getByRole("button", { name: "查找和替换" }));
    expect(actions.openFindReplace).toHaveBeenCalledOnce();
    fireEvent.click(bar().getByRole("button", { name: "从当前页开始" }));
    expect(actions.present).toHaveBeenCalledWith("current");
    fireEvent.click(customize());
    fireEvent.click(screen.getByRole("menuitem", { name: "恢复默认工具栏" }));
    expect(customize()).toHaveFocus();
    expect(bar().getByRole("button", { name: "撤销" })).toBeVisible();
    expect(bar().queryByRole("button", { name: "查找和替换" })).toBeNull();
    expect(window.localStorage.getItem("editor.quickAccess")).toBeNull();
  });
});
