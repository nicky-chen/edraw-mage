import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { CropOverlay } from "./CropOverlay";

const { assetGetMock } = vi.hoisted(() => ({ assetGetMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({ assetGet: assetGetMock }));

/** 一张 200×100 的图片渲染项（局部坐标从元素左上角算）。 */
function imageItem(crop?: RenderItem["crop"], extra: Partial<RenderItem> = {}): RenderItem {
  return {
    id: "img1",
    kind: "image",
    x: 50,
    y: 40,
    width: 200,
    height: 100,
    rotation: 0,
    flip_h: false,
    flip_v: false,
    path: "M0 0 H200 V100 H0 Z",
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
    text_box: { min_x: 0, min_y: 0, max_x: 200, max_y: 100 },
    href: "asset:a1",
    ...(crop ? { crop } : {}),
    ...extra,
  } as RenderItem;
}

function draw(item: RenderItem, zoom = 1) {
  return render(
    <svg>
      <CropOverlay item={item} zoom={zoom} />
    </svg>,
  );
}

const handles = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-crop-handle]")].map((node) => ({
    name: node.getAttribute("data-crop-handle"),
    transform: node.getAttribute("transform"),
  }));

beforeEach(async () => {
  await changeLanguage("zh");
  assetGetMock.mockReset();
  assetGetMock.mockResolvedValue({
    id: "a1",
    mime: "image/png",
    width: 200,
    height: 100,
    data_url: "data:image/png;base64,AAAA",
  });
});

describe("裁剪覆盖层", () => {
  it("八个手柄落在裁剪区的四角与四边中点上（跟着图片的位移与旋转）", async () => {
    const item = imageItem({ x: 0.25, y: 0.1, width: 0.5, height: 0.8 });
    const { container } = draw(item, 1);
    await Promise.resolve();
    // 局部：裁剪区 = (0.25×200, 0.1×100) 起、宽 100 高 80 → 角 (50,10)-(150,90)
    expect(handles(container)).toEqual([
      { name: "nw", transform: "translate(50 10)" },
      { name: "n", transform: "translate(100 10)" },
      { name: "ne", transform: "translate(150 10)" },
      { name: "e", transform: "translate(150 50)" },
      { name: "se", transform: "translate(150 90)" },
      { name: "s", transform: "translate(100 90)" },
      { name: "sw", transform: "translate(50 90)" },
      { name: "w", transform: "translate(50 50)" },
    ]);
    // 外层组是图片自己的变换（位移 + 旋转），手柄在局部坐标里画
    const rotated = draw(imageItem({ x: 0, y: 0, width: 1, height: 1 }, { rotation: 90 }), 1);
    expect(rotated.container.querySelector("[data-crop-overlay] g")).toHaveAttribute(
      "transform",
      "translate(50 40) rotate(90 100 50)",
    );
  });

  it("没裁剪时裁剪区就是整张图；手柄的屏幕大小恒定（按缩放反缩）", () => {
    const { container } = draw(imageItem(), 2);
    expect(handles(container)[0]).toEqual({ name: "nw", transform: "translate(0 0)" });
    expect(handles(container)[4]).toEqual({ name: "se", transform: "translate(200 100)" });
    // 手柄方块的边长 = 8 / zoom（zoom 2 → 4），描边 = 1 / zoom
    const squares = [...container.querySelectorAll("[data-crop-handle] rect")];
    const visible = squares.filter((rect) => rect.getAttribute("fill") !== "transparent");
    expect(visible[0]).toHaveAttribute("width", "4");
    expect(visible[0]).toHaveAttribute("height", "4");
    expect(visible[0]).toHaveAttribute("stroke-width", "0.5");
    expect(visible[0]).toHaveAttribute("x", "-2");
  });

  it("整张原图垫在框里、裁剪区之外压暗", async () => {
    const { container } = draw(imageItem(), 1);
    await Promise.resolve();
    const picture = container.querySelector("[data-crop-overlay] image");
    expect(picture).not.toBeNull();
    expect(picture).toHaveAttribute("href", "data:image/png;base64,AAAA");
    expect(picture).toHaveAttribute("width", "200");
    expect(picture).toHaveAttribute("height", "100");
    // 遮罩：外框减去裁剪区（evenodd）
    const mask = container.querySelector("[data-crop-overlay] path");
    expect(mask).toHaveAttribute("fill-rule", "evenodd");
    expect(mask).toHaveAttribute("d", "M0 0H200V100H0Z M0 0V100H200V0Z");
    expect(container.querySelector("[data-crop-overlay]")).toHaveAccessibleName(
      "拖动裁剪手柄调整范围 · Enter 应用 · Esc 取消",
    );
  });
});
