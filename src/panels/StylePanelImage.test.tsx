import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useContext } from "react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { EditorActionsContext, type EditorActions, type StyleTab } from "@/lib/editorActions";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { changeLanguage } from "@/i18n";

import { StylePanel } from "./panels";

const { assetGetMock } = vi.hoisted(() => ({ assetGetMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({ assetGet: assetGetMock }));

/** 一个图片渲染项：没有填充、没有文字，默认也没有边框。 */
function imageItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "img1",
    kind: "image",
    x: 100,
    y: 80,
    width: 300,
    height: 225,
    rotation: 0,
    flip_h: false,
    flip_v: false,
    path: "M0 0 H300 V225 H0 Z",
    marker_path: null,
    detail_path: null,
    fill: null,
    fill_opacity: 1,
    gradient: null,
    stroke: "#191919",
    stroke_width: 0,
    stroke_opacity: 1,
    stroke_dasharray: null,
    dash: "solid",
    shadow: null,
    locked: false,
    group_id: null,
    shape: null,
    stencil: null,
    connector_kind: null,
    begin_arrow: null,
    end_arrow: null,
    text: [],
    text_style: null,
    raw_text: null,
    ends: [],
    text_box: { min_x: 0, min_y: 0, max_x: 300, max_y: 225 },
    href: "asset:panel-1",
    ...overrides,
  };
}

/** 场景替身：只选中这一张图片。 */
function sceneOf(item: ReturnType<typeof imageItem>): SceneDto {
  return { items: [item], selection: { ids: [item.id] } } as unknown as SceneDto;
}

/** 样式面板要断言的几个动作换成 spy（其余沿用占位）。 */
type PanelActions = Omit<EditorActions, "setStyle" | "setTextStyle" | "replaceImage"> & {
  setStyle: Mock<EditorActions["setStyle"]>;
  setTextStyle: Mock<EditorActions["setTextStyle"]>;
  replaceImage: Mock<EditorActions["replaceImage"]>;
};

/** 动作替身：以「没有编辑器」的占位为底，把样式面板要用的几个换成 spy、场景换成传入的。 */
function actionsFor(scene: SceneDto): PanelActions {
  const base = renderHook(() => useContext(EditorActionsContext)).result.current;
  return {
    ...base,
    scene,
    setStyle: vi.fn<EditorActions["setStyle"]>(),
    setTextStyle: vi.fn<EditorActions["setTextStyle"]>(),
    replaceImage: vi.fn<EditorActions["replaceImage"]>(),
  };
}

/** 面板是分页签的（填充 / 线条 / 阴影）：按用例要看的页签渲染。 */
function renderPanel(item: ReturnType<typeof imageItem>, tab: StyleTab = "fill") {
  const actions = actionsFor(sceneOf(item));
  const view = render(
    <EditorActionsContext.Provider value={actions}>
      <StylePanel tab={tab} onTabChange={() => {}} />
    </EditorActionsContext.Provider>,
  );
  return { actions, ...view };
}

beforeEach(async () => {
  await changeLanguage("zh");
  assetGetMock.mockReset();
  assetGetMock.mockResolvedValue({
    id: "panel-1",
    mime: "image/png",
    width: 400,
    height: 300,
    data_url: "data:image/png;base64,AAAA",
  });
});

describe("样式面板 · 图片", () => {
  it("填充页签：图片没有填充，改显图片分区的原始尺寸与「替换图片」", async () => {
    const { actions } = renderPanel(imageItem(), "fill");
    // 像素尺寸取画布已经在用的那份资源（同一个引用不再另取）
    await screen.findByText("原始尺寸：400 × 300 像素");
    expect(assetGetMock).toHaveBeenCalledWith({ id: "panel-1" });

    fireEvent.click(screen.getByRole("button", { name: "替换图片…" }));
    expect(actions.replaceImage).toHaveBeenCalledTimes(1);
    expect(actions.replaceImage).toHaveBeenCalledWith("img1");
  });

  it("线条页签：默认没有边框（「无线条」是当前值），点「线条」只给线宽、不带填充", () => {
    const { actions } = renderPanel(imageItem(), "line");
    // 「无线条」有两个入口（线条开关与色板的「无」）：线条开关那个是当前值
    expect(
      screen
        .getAllByRole("button", { name: "无线条" })
        .some((button) => button.getAttribute("aria-pressed") === "true"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "线条" }));
    expect(actions.setStyle).toHaveBeenCalledWith(
      expect.objectContaining({
        fill: null,
        stroke: expect.objectContaining({ width: 1 }),
        shadow: null,
      }),
    );
    expect(actions.setTextStyle).not.toHaveBeenCalled();
  });

  it("有边框的图片：当前线宽高亮，换成别的线宽只改线宽", () => {
    const { actions } = renderPanel(imageItem({ stroke_width: 2 }), "line");
    expect(screen.getByRole("button", { name: "2 pt" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "4 pt" }));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ fill: null, stroke: expect.objectContaining({ width: 4 }) }),
    );
  });

  it("阴影页签：选一个预置，请求里只带阴影（图片吃边框与阴影，不涉及填充）", async () => {
    const { actions } = renderPanel(imageItem(), "shadow");
    fireEvent.click(screen.getByRole("button", { name: "右下阴影" }));
    await waitFor(() => expect(actions.setStyle).toHaveBeenCalledTimes(1));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: null,
        stroke: null,
        // 预置的阴影：带偏移与模糊的完整一份
        shadow: expect.objectContaining({ kind: "set", offset_x: expect.any(Number) }),
      }),
    );
  });

  it("资源取不到：尺寸一栏提示暂不可用，「替换图片」照样能用", async () => {
    assetGetMock.mockRejectedValue(new Error("not found"));
    const { actions } = renderPanel(imageItem({ href: "asset:panel-missing" }), "fill");
    fireEvent.click(await screen.findByRole("button", { name: "替换图片…" }));
    expect(screen.getByText("图片信息暂不可用")).toBeInTheDocument();
    expect(actions.replaceImage).toHaveBeenCalledWith("img1");
  });
});