import { describe, expect, it, vi } from "vitest";
import i18n, { LANGUAGES } from "@/i18n";
import { makeActions, testScene } from "@/ribbon/testActions";
import { EXPORT_FORMATS } from "@/lib/export";
import { macCommands, type MacBranch, type MacCommand } from "./macCommands";

function commands(branch: MacBranch): MacCommand[] {
  return branch.children.flatMap((child) =>
    !child ? [] : "children" in child ? commands(child) : [child],
  );
}

function fixture(overrides = {}) {
  const a = makeActions(overrides);
  const extras = {
    settings: vi.fn(),
    table: vi.fn(),
    help: vi.fn(),
    save: vi.fn(),
    importFile: vi.fn(),
    closeAll: vi.fn(),
  };
  const t = i18n.getFixedT("zh");
  const menu = macCommands(a, t, extras);
  const find = (branch: MacBranch, key: string) => {
    const entry = commands(branch).find((row) => row.label === t(key));
    if (!entry) throw Error(key);
    return entry;
  };
  return { menu, find, a, extras };
}

describe("桌面系统菜单", () => {
  it("空选、锁定和受保护的选区沿用功能区规则", () => {
    const { menu, find } = fixture();
    for (const key of ["ribbon.copy", "ribbon.cut", "ribbon.menu.group", "ribbon.lock", "qat.redo"])
      expect(find(menu.edit, key).disabled).toBe(true);
    for (const key of ["ribbon.hyperlink", "ribbon.annotation", "ribbon.attachment"])
      expect(find(menu.insert, key).disabled).toBe(true);
    const scene = testScene({ selection: { ids: ["e1"], can_remove: false, can_raise: false } });
    const next = fixture({ scene });
    expect(find(next.menu.edit, "ribbon.copy").disabled).toBe(false);
    expect(find(next.menu.edit, "ribbon.cut").disabled).toBe(true);
    expect(find(next.menu.edit, "ribbon.menu.forward").disabled).toBe(true);
    expect(find(next.menu.insert, "ribbon.attachment").disabled).toBe(false);
    const locked = fixture({ scene: { ...scene, items: [{ ...scene.items[0], locked: true }] } });
    find(locked.menu.edit, "ribbon.menu.unlock").run();
    expect(locked.a.arrange).toHaveBeenCalledWith({ kind: "unlock" });
  });

  it("文件操作走外壳，全部格式沿用功能区的导出命令", () => {
    const { menu, find, a, extras } = fixture();
    find(menu.file, "tabMenu.all").run();
    expect(extras.closeAll).toHaveBeenCalledOnce();
    expect(a.closeDocument).not.toHaveBeenCalled();
    find(menu.file, "qat.fileMenu.import").run();
    expect(extras.importFile).toHaveBeenCalledOnce();
    find(menu.file, "qat.fileMenu.saveAs").run();
    expect(extras.save).toHaveBeenCalledWith(true);
    for (const format of EXPORT_FORMATS) {
      find(menu.file, format.label).run();
      expect(a.openExport).toHaveBeenLastCalledWith(format.kind);
    }
  });

  it("日期切换保留页码，选中缩放可回显，专注模式可进入侧栏", () => {
    const fields = {
      number: "total",
      align: "right",
      date: "current",
      format: 1,
      position: "top_right",
    } as const;
    const scene = testScene({ date_labels: ["d0", "d1"] });
    scene.page.fields = fields;
    const { menu, find, a, extras } = fixture({ scene, focusMode: true, zoom: 1.25 });
    const date = commands(menu.insert).find((c) => c.label === "d1");
    expect(date?.checked).toBe(true);
    commands(menu.insert)
      .find((c) => c.label === "d0")
      ?.run();
    expect(a.page).toHaveBeenCalledWith({
      kind: "set_page_fields",
      fields: { ...fields, format: 0 },
    });
    expect(commands(menu.view).find((c) => c.label === "125%")?.checked).toBe(true);
    commands(menu.view)
      .find((c) => c.label === "50%")
      ?.run();
    expect(a.setZoom).toHaveBeenCalledWith(0.5);
    find(menu.insert, "ribbon.template").run();
    expect(a.setFocusMode).toHaveBeenCalledWith(false);
    expect(a.openMaterials).toHaveBeenCalledWith("template");
    find(menu.help, "helpMenu.keys").run();
    expect(extras.help).toHaveBeenCalledWith("keys");
  });

  it("显示与更多视图回显同一份状态，自动扩展只改页面", () => {
    const { menu, find, a } = fixture({ nestedPick: true, pageNav: true });
    for (const [key, expected] of [
      ["ribbon.showRuler", true],
      ["ribbon.autoExpand", true],
      ["ribbon.tools.nestedPick", true],
      ["ribbon.pageNav", true],
      ["interaction.play", false],
      ["ribbon.pagePreview", false],
    ] as const) {
      const item = find(menu.view, key);
      expect(item.checked).toBe(expected);
      item.run();
    }
    expect(vi.mocked(a.setView).mock.calls).toEqual([
      [{ ruler: false }],
      [{ animateFlow: true, highlightFlow: true }],
    ]);
    expect(a.page).toHaveBeenCalledWith({ kind: "set_auto_expand", enabled: false });
    expect(a.setNestedPick).toHaveBeenCalledWith(false);
    expect(a.setPageNav).toHaveBeenCalledWith(false);
    expect(a.togglePagePreview).toHaveBeenCalledOnce();
    find(menu.view, "flowSettings.title").run();
    expect(a.openFlowSettings).toHaveBeenCalledOnce();
    find(menu.view, "ribbon.backgroundView").run();
    expect(a.selectRibbonTab).toHaveBeenCalledWith("design");
  });

  it.each(LANGUAGES)("所有命令使用 %s 词条", (lang) => {
    const { a, extras } = fixture();
    const m = macCommands(a, i18n.getFixedT(lang), extras);
    for (const row of [m.file, m.edit, m.insert, m.view, m.help, m.window].flatMap(commands)) {
      expect(row.label).toBeTruthy();
      expect(row.label).not.toMatch(/^[a-zA-Z]+\.[a-zA-Z]+/);
      expect(row.run).toBeTypeOf("function");
    }
  });
});
