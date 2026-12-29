import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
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
  // 视口的 ref 从头到尾是同一个：指针监听只在挂载时挂一次，之后换场景（rerender）不会把它重挂
  const viewportRef = createRef<HTMLDivElement>();
  const tree = (next: RenderItem[], on: boolean) => (
    <div ref={viewportRef} data-canvas-viewport>
      <svg>
        <g data-element-id="a">
          <circle data-badge="note" />
          <rect />
        </g>
      </svg>
      <HoverCard viewportRef={viewportRef} items={next} enabled={on} />
    </div>
  );
  const view = render(tree(items, enabled));
  return {
    viewport: viewportRef.current!,
    /** 场景换了一份（元素删掉 / 回来，或画布忙起来 / 空下来）。 */
    show: (next: RenderItem[], on = enabled) => view.rerender(tree(next, on)),
  };
}

/** 指针停到图形上、等够时间，卡片出来。 */
function showCard(viewport: HTMLDivElement) {
  fireEvent.pointerMove(viewport.querySelector("rect")!, {
    clientX: 10,
    clientY: 10,
    buttons: 0,
  });
  act(() => vi.advanceTimersByTime(HOVER_CARD_MS));
  return screen.getByRole("tooltip");
}

describe("悬停卡片", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("指针停住一会儿才出卡片：自定义提示优先，没有就列属性", () => {
    const { viewport } = setup([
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
    const { viewport } = setup([item({})]);
    fireEvent.pointerMove(viewport.querySelector("rect")!, {
      clientX: 10,
      clientY: 10,
      buttons: 0,
    });
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
    // 角标自带原生提示，卡片让路
    const tipped = setup([item({ tooltip: "提示" })]);
    fireEvent.pointerMove(tipped.viewport.querySelector("[data-badge]")!, {
      clientX: 10,
      clientY: 10,
      buttons: 0,
    });
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
    // 手势中 / 编辑中：enabled 为假
    const busy = setup([item({ tooltip: "提示" })], false);
    fireEvent.pointerMove(busy.viewport.querySelector("rect")!, {
      clientX: 10,
      clientY: 10,
      buttons: 0,
    });
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("卡片正显示的元素离开了场景：卡片收起；元素（撤销）回来不在旧坐标重现，要重新停住才出", () => {
    const tipped = [item({ tooltip: "提示" })];
    const view = setup(tipped);
    expect(showCard(view.viewport)).toHaveTextContent("提示");
    // 删除：场景里已经没有这个元素（指针没动）
    view.show([]);
    expect(screen.queryByRole("tooltip")).toBeNull();
    // 撤销：元素回到场景——卡片不自己冒出来
    view.show(tipped);
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
    // 指针重新停住才出
    expect(showCard(view.viewport)).toHaveTextContent("提示");
  });

  it("正在计时、卡片还没出来时元素离开了场景：计时作废，元素回来也不冒出来", () => {
    const tipped = [item({ tooltip: "提示" })];
    const view = setup(tipped);
    fireEvent.pointerMove(view.viewport.querySelector("rect")!, {
      clientX: 10,
      clientY: 10,
      buttons: 0,
    });
    view.show([]);
    view.show(tipped);
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS * 2));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("场景刷新但元素还在：显示中的卡片不收、计时中的照常出来", () => {
    const tipped = [item({ tooltip: "提示" })];
    const view = setup(tipped);
    fireEvent.pointerMove(view.viewport.querySelector("rect")!, {
      clientX: 10,
      clientY: 10,
      buttons: 0,
    });
    view.show([{ ...tipped[0], tooltip: "提示改了" }]);
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS));
    expect(screen.getByRole("tooltip")).toHaveTextContent("提示改了");
    // 显示中换了场景，卡片还在
    view.show(tipped);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
  });

  it("滚轮平移 / 缩放之后卡片收起（图形多半已不在指针底下），指针再停住才重新出", () => {
    const view = setup([item({ tooltip: "提示" })]);
    expect(showCard(view.viewport)).toBeInTheDocument();
    fireEvent.wheel(view.viewport, { deltaY: 120 });
    expect(screen.queryByRole("tooltip")).toBeNull();
    // 收起连计时一起作废：指针在同一个图形上挪动要重新停住才出，不是立刻跟着走
    fireEvent.pointerMove(view.viewport.querySelector("rect")!, {
      clientX: 12,
      clientY: 12,
      buttons: 0,
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => vi.advanceTimersByTime(HOVER_CARD_MS));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
  });
});
