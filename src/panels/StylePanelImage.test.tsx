import { shadeColor } from "@/lib/styleOptions";
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useContext } from "react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { EditorActionsContext, type EditorActions, type StyleTab } from "@/lib/editorActions";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { changeLanguage } from "@/i18n";

import { StylePanel } from "./panels";

const { assetGetMock } = vi.hoisted(() => ({ assetGetMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({ assetGet: assetGetMock, fillTileCatalog: async () => [] }));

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
  cropImage: Mock<EditorActions["cropImage"]>;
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
    cropImage: vi.fn<EditorActions["cropImage"]>(),
  };
}

/** 面板是分页签的（填充 / 线条 / 阴影）：按用例要看的页签渲染。`readOnly` 让场景带上只读查看标志。 */
function renderPanel(
  item: ReturnType<typeof imageItem>,
  tab: StyleTab = "fill",
  readOnly = false,
) {
  const scene = sceneOf(item);
  if (readOnly) scene.read_only = true;
  const actions = actionsFor(scene);
  if (item.kind !== "image") {
    actions.theme = "business";
    actions.themeColors = ["#0b5ed7", "#c0392b"].flatMap((color) =>
      [60, 30, 0, -30, -45].map((amount) => shadeColor(color, amount)),
    );
  }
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
    // 「裁剪」进裁剪模式；锁定的图片不给点
    fireEvent.click(screen.getByRole("button", { name: "裁剪" }));
    expect(actions.cropImage).toHaveBeenCalledWith("img1");
  });

  it("锁定的图片：「裁剪」置灰", () => {
    renderPanel(imageItem({ locked: true }), "fill");
    expect(screen.getByRole("button", { name: "裁剪" })).toBeDisabled();
    // 「替换图片」不看锁定：引擎允许换掉锁定图片的内容
    expect(screen.getByRole("button", { name: "替换图片…" })).toBeEnabled();
  });

  it("只读查看：「替换图片」与「裁剪」都置灰，尺寸照常显示", async () => {
    const { actions } = renderPanel(imageItem(), "fill", true);
    await screen.findByText("原始尺寸：400 × 300 像素");
    const replace = screen.getByRole("button", { name: "替换图片…" });
    const crop = screen.getByRole("button", { name: "裁剪" });
    expect(replace).toBeDisabled();
    expect(crop).toBeDisabled();
    // 置灰的按钮点下去不发动作
    replace.click();
    crop.click();
    expect(actions.replaceImage).not.toHaveBeenCalled();
    expect(actions.cropImage).not.toHaveBeenCalled();
  });

  it("线条页签：默认没有边框（「无线条」是当前值），点「实线」只给线宽、不带填充", () => {
    const { actions } = renderPanel(imageItem(), "line");
    // 「无线条」有两个入口（线条开关与色板的「无」）：线条开关那个是当前值
    expect(
      screen
        .getAllByRole("button", { name: "无线条" })
        .some((button) => button.getAttribute("aria-pressed") === "true"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "实线" }));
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
describe("样式面板 · 填充和线条", () => {
  const button = (name: string) => screen.getByRole("button", { name });
  const shape = (overrides: Record<string, unknown>) =>
    imageItem({ kind: "shape", href: undefined, shape: "rectangle", ...overrides });
  it("滑动只在松手时提交一步，取消不改样式", () => {
    const { actions } = renderPanel(shape({ fill: "#0b5ed7" }));
    const slider = screen.getByRole("slider", { name: "亮度" });
    for (const cancel of [true, false]) {
      fireEvent.pointerDown(slider, { button: 0 });
      for (const value of ["10", "20", "30"]) fireEvent.change(slider, { target: { value } });
      expect(screen.getByRole("textbox", { name: "亮度" })).toHaveValue("30");
      expect(actions.setStyle).not.toHaveBeenCalled();
      if (cancel) fireEvent.pointerCancel(slider);
      else fireEvent.pointerUp(slider);
      expect(slider).toHaveValue("0");
    }
    expect(actions.setStyle).toHaveBeenCalledTimes(1);
    expect(actions.setStyle).toHaveBeenCalledWith(
      expect.objectContaining({
        fill: expect.objectContaining({ color: shadeColor("#0b5ed7", 30) }),
      }),
    );
  });

  it("回显亮度，再调亮度以原色为准，回零精确恢复", () => {
    const { actions } = renderPanel(
      shape({ fill: "#cccccc", fill_tone: { base: "#000000", percent: 80 } }),
    );
    const field = screen.getByRole("textbox", { name: "亮度" });
    expect(field).toHaveValue("80");
    fireEvent.change(field, { target: { value: "50" } });
    fireEvent.blur(field);
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: expect.objectContaining({ color: "#808080", tone: { base: "#000000", percent: 50 } }),
      }),
    );
    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.blur(field);
    expect(actions.setStyle.mock.calls.at(-1)?.[0].fill).toEqual({
      kind: "solid",
      opacity: 1,
      gradient: null,
      color: "#000000",
    });
  });

  it("右侧透明度、步进和亮度保留原有样式", () => {
    const { actions } = renderPanel(shape({ fill: "#0b5ed7", fill_opacity: 0.8 }));
    fireEvent.change(screen.getByRole("slider", { name: "透明度" }), { target: { value: "60" } });
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: { kind: "solid", color: "#0b5ed7", opacity: 0.4, gradient: null },
      }),
    );
    // 百分比步进
    const step = screen.getByRole("textbox", { name: "透明度" });
    fireEvent.focus(step);
    fireEvent.change(step, { target: { value: "10" } });
    fireEvent.blur(step);
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: { kind: "solid", color: "#0b5ed7", opacity: 0.9, gradient: null },
      }),
    );

    // 亮度以原色为底，保留调整量
    fireEvent.change(screen.getByRole("slider", { name: "亮度" }), { target: { value: "30" } });
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: {
          kind: "solid",
          color: "#548ee3",
          opacity: 0.8,
          gradient: null,
          tone: { base: "#0b5ed7", percent: 30 },
        },
      }),
    );
    expect(screen.getByRole("group", { name: "填充类型" })).toBeInTheDocument();
  });

  it("单色 → 渐变：自上而下、终止色是起始色加深；选择后面板保留（还要接着调）", () => {
    const { actions } = renderPanel(shape({ fill: "#c0392b" }));
    fireEvent.click(screen.getByRole("button", { name: "渐变填充" }));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: {
          kind: "gradient",
          color: "#c0392b",
          opacity: 1,
          gradient: { to: shadeColor("#c0392b", -45), angle: 90 },
        },
      }),
    );
    expect(screen.getByRole("group", { name: "填充类型" })).toBeInTheDocument();
  });

  it("渐变的回显：色板默认改起始颜色，可切到终止颜色；角度可步进", () => {
    const gradient = { from: "#c0392b", to: "#902b20", angle: 90, x1: 0, y1: 0, x2: 0, y2: 80 };
    const { actions } = renderPanel(shape({ fill: "#c0392b", gradient }));
    expect(screen.getByRole("button", { name: "渐变填充" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByRole("menu")).toBeNull();
    expect(button("颜色")).toHaveAttribute("title", "#c0392b");
    fireEvent.click(button("颜色"));
    expect(button("#c0392b")).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(button("颜色")).toHaveFocus();
    expect(actions.setStyle).not.toHaveBeenCalled();
    // 角度步进 15°（改完不收起）
    fireEvent.click(button("增加 角度"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: {
          kind: "gradient",
          color: "#c0392b",
          opacity: 1,
          gradient: { to: "#902b20", angle: 105 },
        },
      }),
    );
    expect(screen.getByRole("group", { name: "填充类型" })).toBeInTheDocument();
    // 切到终止颜色：色板改的是终止色
    fireEvent.click(button("终止颜色"));
    fireEvent.click(button("颜色"));
    expect(button("#902b20")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("#0b5ed7"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: {
          kind: "gradient",
          color: "#c0392b",
          opacity: 1,
          gradient: { to: "#0b5ed7", angle: 90 },
        },
      }),
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("单色渐变线保留线宽和角度，亮度变化同步更新渐变终点", () => {
    const line = (to: string) => imageItem({
      stroke: "#808080", stroke_width: 3,
      stroke_gradient: { from: "#808080", to, angle: 30, x1: 0, y1: 0, x2: 86.6, y2: 50 },
    });
    const first = renderPanel(line("#000000"), "line");
    fireEvent.click(screen.getByRole("button", {name: "单色渐变线"}));
    const end = shadeColor("#808080", 65);
    expect(first.actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({
      stroke: expect.objectContaining({ width: null, line_gradient: { angle: 30, to: end } }),
    }));
    first.unmount();
    const next = renderPanel(line(end), "line");
    expect(screen.getByRole("button", {name: "单色渐变线"})).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("slider", { name: "亮度" }), { target: { value: "-50" } });
    expect(next.actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({
      stroke: expect.objectContaining({color: "#404040", line_gradient_to: shadeColor("#404040", 65)}),
    }));
    fireEvent.click(within(screen.getByRole("group", {name: "线条"})).getByRole("button", {name: "实线"}));
    expect(next.actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({
      stroke: expect.objectContaining({width: null, clear_line_gradient: true}),
    }));
  });

  it("阴影的偏移滑块可以过零，取消拖动不提交", () => {
    const {actions} = renderPanel(imageItem({shadow: {
      color: "#123456", opacity: 0.5, offset_x: 2, offset_y: 4, blur: 8,
    }}), "shadow");
    const slider = screen.getByRole("slider", {name: "X 偏移"});
    fireEvent.pointerDown(slider, {button: 0});
    fireEvent.change(slider, {target: {value: "-13"}});
    fireEvent.pointerCancel(slider);
    expect(actions.setStyle).not.toHaveBeenCalled();
    fireEvent.change(slider, {target: {value: "-15"}});
    expect(actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({
      shadow_edit: {kind: "offset_x", value: -15},
    }));
  });

  it("右侧面板中连续更新线条透明度", () => {
    const { actions } = renderPanel(
      imageItem({ kind: "connector", href: undefined, stroke_width: 1 }),
      "line",
    );
    fireEvent.change(screen.getByRole("slider", { name: "透明度" }), { target: { value: "50" } });
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ stroke: { color: null, width: null, dash: null, opacity: 0.5 } }),
    );
  });
});
