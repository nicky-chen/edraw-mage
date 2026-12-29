import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { HoverCard, HOVER_CARD_MS } from "./HoverCard";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

const item = (patch: Partial<RenderItem>) =>
  ({ id: "a", tooltip: null, properties: undefined, ...patch }) as RenderItem;
const property = (name: string, value: string) => ({
  name,
  value,
  kind: "text" as never,
  prompt: "",
  choices: [],
  format: "decimal" as never,
  decimals: 0,
  grouping: false,
  unit: "",
});

beforeAll(async () => {
  await i18n.changeLanguage("zh");
});

function setup(items: RenderItem[], enabled = true) {
  const view = render(
    <div data-canvas-viewport>
      <svg>
        <g data-element-id="a">
          <circle data-badge="note" />
          <rect />
        </g>
      </svg>
      <HoverCard viewportRef={{ current: null }} items={items} enabled={enabled} />
    </div>,
  );
  const viewport = view.container.querySelector("[data-canvas-viewport]") as HTMLDivElement;
  view.rerender(
    <div data-canvas-viewport>
      <svg>
        <g data-element-id="a">
          <circle data-badge="note" />
          <rect />
        </g>
      </svg>
      <HoverCard viewportRef={{ current: viewport }} items={items} enabled={enabled} />
    </div>,
  );
  return viewport;
}

describe("悬停卡片", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("指针停住一会儿才出卡片：自定义提示优先，没有就列属性", () => {
    const viewport = setup([
      item({ tooltip: " 这是服务器 ", properties: [property("机房", "A 区")] }),
    ]);
    const shape = viewport.querySelector("rect")!;
    fireEvent.pointerMove(shape, { clientX: 10, clientY: 10, buttons: 0 });
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS));
    const card = screen.getByRole("tooltip");
    expect(card).toHaveTextContent("这是服务器");
    expect(card).toHaveTextContent("机房A 区");
    // 按下、离开或按着键拖：收起
    fireEvent.pointerDown(shape);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerMove(shape, { clientX: 10, clientY: 10, buttons: 1 });
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("没有提示也没有属性、停在角标上、或画布正忙：不出卡片", () => {
    const viewport = setup([item({})]);
    fireEvent.pointerMove(viewport.querySelector("rect")!, {
      clientX: 10,
      clientY: 10,
      buttons: 0,
    });
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
    // 角标自带原生提示，卡片让路
    const tipped = setup([item({ tooltip: "提示" })]);
    fireEvent.pointerMove(tipped.querySelector("[data-badge]")!, {
      clientX: 10,
      clientY: 10,
      buttons: 0,
    });
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
    // 手势中 / 编辑中：enabled 为假
    const busy = setup([item({ tooltip: "提示" })], false);
    fireEvent.pointerMove(busy.querySelector("rect")!, { clientX: 10, clientY: 10, buttons: 0 });
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
