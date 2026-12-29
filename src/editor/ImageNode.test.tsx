import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RenderItem } from "@/lib/types/bindings/RenderItem";

import { ImageNode } from "@/rendering/ImageNode";

const { assetGetMock } = vi.hoisted(() => ({ assetGetMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({ assetGet: assetGetMock }));

/** 一个图片渲染项（引擎给的轮廓就是整个元素框）；`href` 是资源引用，不是能直接画的地址。 */
function imageItem(overrides: Partial<RenderItem> = {}): RenderItem {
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
    stroke_opacity: 1,
    stroke_width: 0,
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
    href: "asset:a1",
    ...overrides,
  };
}

/** 画布传给 ImageNode 的两套变换（与图形同一套）：这里给带旋转、镜像的，验证原样落到节点上。 */
const SHAPE = "translate(100 80) rotate(90 150 112.5) translate(300 0) scale(-1 1)";
const LOCAL = " rotate(90 150 112.5) translate(300 0) scale(-1 1)";
const DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

function draw(item: RenderItem, shadowFilter: string | null = null) {
  return render(
    <svg>
      <ImageNode item={item} shapeTransform={SHAPE} localTransform={LOCAL} shadowFilter={shadowFilter} />
    </svg>,
  );
}

const picture = (container: HTMLElement) => container.querySelector("image");
const border = (container: HTMLElement) => container.querySelector("path");

beforeEach(() => {
  assetGetMock.mockReset();
});

describe("图片元素节点", () => {
  it("引用还没解析时：只画得出边框和透明命中区，不画位图", () => {
    assetGetMock.mockReturnValue(new Promise(() => undefined));
    const { container } = draw(imageItem());
    expect(picture(container)).toBeNull();
    expect(assetGetMock).toHaveBeenCalledWith({ id: "a1" });
    // 命中区铺满元素框、全透明：字节没到也点得中、拖得动
    const hit = container.querySelector("rect");
    expect(hit).toHaveAttribute("width", "300");
    expect(hit).toHaveAttribute("height", "225");
    expect(hit).toHaveAttribute("fill", "transparent");
    expect(hit).toHaveAttribute("transform", SHAPE);
  });

  it("资源到手后画 <image>：地址是取回的 data URL，铺满元素框、不保持原始比例，变换照画布给的", async () => {
    // 缓存是页面级的：上一条用例的 a1 还悬着，这里换一个资源
    assetGetMock.mockResolvedValue({
      id: "a2",
      mime: "image/png",
      width: 400,
      height: 300,
      data_url: DATA_URL,
    });
    const { container } = draw(imageItem({ href: "asset:a2" }));
    await waitFor(() => expect(picture(container)).not.toBeNull());
    expect(picture(container)).toHaveAttribute("href", DATA_URL);
    expect(picture(container)).toHaveAttribute("width", "300");
    expect(picture(container)).toHaveAttribute("height", "225");
    expect(picture(container)).toHaveAttribute("preserveAspectRatio", "none");
    expect(picture(container)).toHaveAttribute("transform", SHAPE);
    // 边框：引擎给的线宽是 0 就是没有边框（节点照样在，线宽为 0）
    expect(border(container)).toHaveAttribute("stroke-width", "0");
    expect(border(container)).toHaveAttribute("fill", "none");
    expect(border(container)).toHaveAttribute("transform", SHAPE);
  });

  it("有边框的图片：边框的颜色、线宽、虚线都来自渲染项", async () => {
    assetGetMock.mockResolvedValue({ id: "b2", mime: "image/png", width: 1, height: 1, data_url: DATA_URL });
    const { container } = draw(
      imageItem({
        href: "asset:b2",
        stroke: "#017fff",
        stroke_width: 2,
        stroke_dasharray: "4 3",
        dash: "dash",
      }),
    );
    await waitFor(() => expect(picture(container)).not.toBeNull());
    expect(border(container)).toHaveAttribute("stroke", "#017fff");
    expect(border(container)).toHaveAttribute("stroke-width", "2");
    expect(border(container)).toHaveAttribute("stroke-dasharray", "4 3");
  });

  it("带阴影：滤镜挂在外层组上（只平移、不旋转），位图与边框都在组里、用框内的变换", async () => {
    assetGetMock.mockResolvedValue({ id: "c3", mime: "image/png", width: 1, height: 1, data_url: DATA_URL });
    const { container } = draw(imageItem({ href: "asset:c3" }), "canvas-shadow-img1");
    await waitFor(() => expect(picture(container)).not.toBeNull());
    const group = container.querySelector("g");
    expect(group).toHaveAttribute("transform", "translate(100 80)");
    expect(group).toHaveAttribute("filter", "url(#canvas-shadow-img1)");
    expect(group?.querySelector("image")).toHaveAttribute("transform", LOCAL);
    expect(group?.querySelector("path")).toHaveAttribute("transform", LOCAL);
    // 命中区在滤镜组之外：它只管点中，不参与投影
    expect(group?.querySelector("rect")).toBeNull();
  });

  it("没有阴影时没有滤镜组：位图与边框直接用元素的变换", async () => {
    assetGetMock.mockResolvedValue({ id: "d4", mime: "image/png", width: 1, height: 1, data_url: DATA_URL });
    const { container } = draw(imageItem({ href: "asset:d4" }));
    await waitFor(() => expect(picture(container)).not.toBeNull());
    expect(container.querySelector("g")).toBeNull();
    expect(picture(container)).toHaveAttribute("transform", SHAPE);
  });

  it("渲染项没带引用（旧场景数据）：不取资源、不画位图，边框照画", () => {
    const { container } = draw(imageItem({ href: undefined, stroke_width: 1 }));
    expect(picture(container)).toBeNull();
    expect(border(container)).toHaveAttribute("stroke-width", "1");
    expect(assetGetMock).not.toHaveBeenCalled();
  });

  it("有裁剪区：嵌套的 <svg viewBox> 只露出裁剪区、拉伸铺满元素框，变换在外层组上", async () => {
    assetGetMock.mockResolvedValue({ id: "e5", mime: "image/png", width: 1, height: 1, data_url: DATA_URL });
    const { container } = draw(
      imageItem({ href: "asset:e5", crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.8 } }),
    );
    await waitFor(() => expect(picture(container)).not.toBeNull());
    const nested = container.querySelector("g > svg");
    expect(nested).not.toBeNull();
    expect(nested).toHaveAttribute("viewBox", "0.25 0.1 0.5 0.8");
    expect(nested).toHaveAttribute("x", "0");
    expect(nested).toHaveAttribute("y", "0");
    expect(nested).toHaveAttribute("width", "300");
    expect(nested).toHaveAttribute("height", "225");
    expect(nested).toHaveAttribute("preserveAspectRatio", "none");
    expect(nested?.parentElement).toHaveAttribute("transform", SHAPE);
    const image = nested?.querySelector("image");
    expect(image).toHaveAttribute("href", DATA_URL);
    expect(image).toHaveAttribute("width", "1");
    expect(image).toHaveAttribute("height", "1");
    expect(image).toHaveAttribute("preserveAspectRatio", "none");
    // 边框照旧画在元素框上
    expect(border(container)).toHaveAttribute("transform", SHAPE);
  });
});
