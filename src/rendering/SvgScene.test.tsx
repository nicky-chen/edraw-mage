import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { changeLanguage } from "@/i18n";
import { ItemNode } from "@/rendering/SvgScene";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

/** 折叠组的占位框渲染项：引擎只给组与成员数，文字由界面翻译。 */
const placeholder = {
  id: "p1",
  kind: "shape",
  x: 100,
  y: 80,
  width: 200,
  height: 120,
  rotation: 0,
  flip_h: false,
  flip_v: false,
  path: "M0 0H200V120H0Z",
  fill: "none",
  fill_opacity: 1,
  stroke: "#6b7280",
  stroke_width: 1,
  stroke_opacity: 1,
  stroke_dasharray: "4 4",
  text: [],
  placeholder: { group: "g", count: 2 },
} as unknown as RenderItem;

function draw(item: RenderItem, showMeta: boolean) {
  return render(
    <svg>
      <ItemNode item={item} zoom={1} hideText={false} showMeta={showMeta} />
    </svg>,
  ).container;
}

beforeAll(async () => {
  await changeLanguage("zh");
});

describe("折叠组占位框的标签", () => {
  it("编辑器画布（showMeta）按界面语言写「组（N 个元素）」；演示 / 打印 / 导出不带界面文字", async () => {
    const editor = draw(placeholder, true);
    expect(editor.querySelector("[data-placeholder-label]")?.textContent).toBe("组（2 个元素）");
    await changeLanguage("en");
    const english = draw(placeholder, true);
    expect(english.querySelector("[data-placeholder-label]")?.textContent).toBe(
      "Group (2 elements)",
    );
    await changeLanguage("zh");
    // 不带 showMeta：只有那个中性的虚线框
    const plain = draw(placeholder, false);
    expect(plain.querySelector("[data-placeholder-label]")).toBeNull();
    expect(plain.querySelector("path")).not.toBeNull();
  });

  it("普通元素不画占位标签", () => {
    const { placeholder: _ignored, ...shape } = placeholder as unknown as Record<string, unknown>;
    const container = draw(shape as unknown as RenderItem, true);
    expect(container.querySelector("[data-placeholder-label]")).toBeNull();
  });
});
