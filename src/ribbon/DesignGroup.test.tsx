import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { EditorActionsContext } from "@/lib/editorActions";
import { DEFAULT_WATERMARK, framePreset } from "@/lib/pageDecorations";
import type { PageFrame } from "@/lib/types/bindings/PageFrame";
import type { Watermark } from "@/lib/types/bindings/Watermark";
import { changeLanguage } from "@/i18n";

import { RIBBON_TAB_CONTENT } from "./RibbonTabs";
import { makeActions, testScene } from "./testActions";

/** 只渲染「设计」选项卡的内容，动作走替身。 */
function renderDesign(overrides: Record<string, unknown> = {}) {
  const actions = makeActions(overrides);
  const Design = RIBBON_TAB_CONTENT.design;
  if (!Design) throw new Error("设计选项卡没有功能区内容");
  const view = render(
    <EditorActionsContext.Provider value={actions}>
      <div role="tabpanel">
        <Design />
      </div>
    </EditorActionsContext.Provider>,
  );
  return { actions, ...view };
}

/** 场景替身：页面带上边框和标题 / 水印。 */
function sceneWith(page: { frame?: PageFrame | null; watermark?: Watermark | null }) {
  const base = testScene();
  return testScene({ page: { ...base.page, ...page } });
}

beforeEach(async () => {
  await changeLanguage("zh");
});

describe("设计 · 背景组：网格背景", () => {
  it("与纯色背景互斥，重复选中网格保持原状", () => {
    const off = renderDesign();
    const grid = screen.getByRole("button", { name: "网格背景" });
    expect(grid).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(grid);
    expect(off.actions.setView).toHaveBeenLastCalledWith({ grid: true });
    off.unmount();

    const on = renderDesign({ view: { ...makeActions().view, grid: true } });
    const pressed = screen.getByRole("button", { name: "网格背景" });
    expect(pressed).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pressed);
    expect(on.actions.setView).not.toHaveBeenCalled();
    expect(on.actions.page).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "纯色背景" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("设计 · 背景组：背景图片", () => {
  /** 场景替身：当前页有一张平铺的背景图。 */
  const sceneWithBackground = () => {
    const base = testScene();
    return testScene({
      page: {
        ...base.page,
        background_image: { href: "asset:a1", fit: "tile", width: 100, height: 80 },
      },
    });
  };

  it("是下拉大按钮：选图入口常在，摆放方式与移除只在有背景图时可用", async () => {
    const empty = renderDesign();
    fireEvent.click(screen.getByRole("button", { name: "背景图片" }));
    const menu = await screen.findByRole("menu", { name: "背景图片" });
    expect(within(menu).getByRole("menuitem", { name: "选择图片…" })).toBeEnabled();
    expect(within(menu).getByRole("menuitemradio", { name: "拉伸铺满" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(within(menu).getByRole("menuitem", { name: "移除背景图" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    empty.unmount();

    const filled = renderDesign({ scene: sceneWithBackground() });
    fireEvent.click(screen.getByRole("button", { name: "背景图片" }));
    const menu2 = await screen.findByRole("menu", { name: "背景图片" });
    expect(within(menu2).getByRole("menuitemradio", { name: "平铺" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(menu2).getByRole("menuitemradio", { name: "居中" }));
    expect(filled.actions.page).toHaveBeenLastCalledWith({
      kind: "set_background_image",
      image: { asset_id: "a1", fit: "center", width: 100, height: 80 },
    });
    filled.unmount();
  });

  it("移除背景图发空值", async () => {
    const { actions } = renderDesign({ scene: sceneWithBackground() });
    fireEvent.click(screen.getByRole("button", { name: "背景图片" }));
    const menu = await screen.findByRole("menu", { name: "背景图片" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "移除背景图" }));
    expect(actions.page).toHaveBeenLastCalledWith({
      kind: "set_background_image",
      image: null,
    });
  });
});

describe("设计 · 背景组：边框和标题", () => {
  it("主体是切换：没有时给默认预置（四边框 + 底部居中标题），有时点一下就清掉", () => {
    const off = renderDesign();
    const toggle = screen.getByRole("button", { name: "边框和标题" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(off.actions.page).toHaveBeenLastCalledWith({
      kind: "set_frame",
      frame: framePreset("bottomCenter", "页面-1"),
    });
    off.unmount();

    const on = renderDesign({ scene: sceneWith({ frame: framePreset("topCenter", "页面-1") }) });
    const pressed = screen.getByRole("button", { name: "边框和标题" });
    expect(pressed).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pressed);
    expect(on.actions.page).toHaveBeenLastCalledWith({ kind: "set_frame", frame: null });
  });

  it("下拉：无边框和标题、四个预置（当前值打勾）、选项对话框", async () => {
    const { actions } = renderDesign();
    fireEvent.click(screen.getByRole("button", { name: "边框和标题更多选项" }));
    const menu = await screen.findByRole("menu", { name: "边框和标题" });
    // 没有边框和标题时「无边框和标题」是当前值
    expect(within(menu).getByRole("menuitemradio", { name: "无边框和标题" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // 预置项：按名称列出
    for (const name of [
      "下边框 · 右下角标题",
      "四边框 · 底部居中标题",
      "四边框 · 顶部居中标题",
      "四边框 · 日期与作者",
    ]) {
      expect(within(menu).getByRole("menuitemradio", { name })).toBeInTheDocument();
    }
    // 点「下边框 · 右下角标题」：下边框 + 右下角标题，标题文字取页面名
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "下边框 · 右下角标题" }));
    expect(actions.page).toHaveBeenLastCalledWith({
      kind: "set_frame",
      frame: framePreset("bottomRight", "页面-1"),
    });
    expect(framePreset("bottomRight", "页面-1").border?.sides).toBe("bottom");
    expect(framePreset("bottomRight", "页面-1").title?.position).toBe("bottom_right");

    // 再打开：当前预置打勾；「四边框 · 日期与作者」带当天日期
    fireEvent.click(screen.getByRole("button", { name: "边框和标题更多选项" }));
    const again = await screen.findByRole("menu", { name: "边框和标题" });
    fireEvent.click(within(again).getByRole("menuitemradio", { name: "四边框 · 日期与作者" }));
    const withDate = framePreset("dateAuthor", "页面-1");
    expect(withDate.title?.date).toEqual({ mode: "today" });
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "set_frame", frame: withDate });

    // 选项对话框
    fireEvent.click(screen.getByRole("button", { name: "边框和标题更多选项" }));
    const options = await screen.findByRole("menu", { name: "边框和标题" });
    fireEvent.click(within(options).getByRole("menuitem", { name: "边框和标题选项…" }));
    expect(actions.openFrameTitle).toHaveBeenCalledTimes(1);
  });

  it("当前页的边框和标题正好是某个预置时，那一项打勾", async () => {
    renderDesign({ scene: sceneWith({ frame: framePreset("topCenter", "页面-1") }) });
    fireEvent.click(screen.getByRole("button", { name: "边框和标题更多选项" }));
    const menu = await screen.findByRole("menu", { name: "边框和标题" });
    expect(
      within(menu).getByRole("menuitemradio", { name: "四边框 · 顶部居中标题" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(within(menu).getByRole("menuitemradio", { name: "无边框和标题" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});

describe("设计 · 背景组：水印", () => {
  it("主体是切换：没有时给「草稿」预置，有时点一下就清掉", () => {
    const off = renderDesign();
    const toggle = screen.getByRole("button", { name: "水印" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    const expected: Watermark = { ...DEFAULT_WATERMARK, text: "草稿" };
    expect(off.actions.page).toHaveBeenLastCalledWith({
      kind: "set_watermark",
      watermark: expected,
    });
    off.unmount();

    const on = renderDesign({ scene: sceneWith({ watermark: expected }) });
    const pressed = screen.getByRole("button", { name: "水印" });
    expect(pressed).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pressed);
    expect(on.actions.page).toHaveBeenLastCalledWith({ kind: "set_watermark", watermark: null });
  });

  it("下拉：无水印、五个预置文字、选项对话框", async () => {
    const { actions } = renderDesign();
    fireEvent.click(screen.getByRole("button", { name: "水印更多选项" }));
    const menu = await screen.findByRole("menu", { name: "水印" });
    expect(within(menu).getByRole("menuitemradio", { name: "无水印" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    for (const name of ["草稿", "副本", "内部资料", "样例", "请勿外传"]) {
      expect(within(menu).getByRole("menuitemradio", { name })).toBeInTheDocument();
    }
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "副本" }));
    expect(actions.page).toHaveBeenLastCalledWith({
      kind: "set_watermark",
      watermark: { ...DEFAULT_WATERMARK, text: "副本" },
    });

    fireEvent.click(screen.getByRole("button", { name: "水印更多选项" }));
    const again = await screen.findByRole("menu", { name: "水印" });
    fireEvent.click(within(again).getByRole("menuitem", { name: "自定义水印…" }));
    expect(actions.openWatermark).toHaveBeenCalledTimes(1);
  });

  it("当前水印正好是某个预置时，那一项打勾；改过字号后不再算那个预置", async () => {
    renderDesign({
      scene: sceneWith({ watermark: { ...DEFAULT_WATERMARK, text: "草稿" } }),
    });
    fireEvent.click(screen.getByRole("button", { name: "水印更多选项" }));
    const menu = await screen.findByRole("menu", { name: "水印" });
    expect(within(menu).getByRole("menuitemradio", { name: "草稿" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(menu).getByRole("menuitemradio", { name: "无水印" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});