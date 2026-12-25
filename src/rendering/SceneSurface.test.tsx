import { replaceItems, sceneShapeCount } from "@/lib/sceneItems";
import { viewportItems } from "./viewportItems";
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { usePaintFrame } from "./paintFrame";
import { SceneSurface } from "./SceneSurface";

const items = Array.from(
  { length: 250 },
  (_, x) =>
    ({
      id: String(x),
      kind: "shape",
      x,
      y: 0,
      width: 1,
      height: 1,
      rotation: 0,
      text: [] as RenderItem["text"],
      paint_bounds: { min_x: x, min_y: 0, max_x: x + 1, max_y: 1 },
    }) as RenderItem,
);
const area = { min_x: 10, min_y: 0, max_x: 15, max_y: 1 };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("悬浮在视口内时保留绘制列表，出屏时仍能保留活动项和原始层序", () => {
  const { result, rerender } = renderHook(
    (hovered: string | null) =>
      usePaintFrame(items, area, [], 1, null, hovered, null, "icon", false),
    { initialProps: "12" },
  );
  const visible = result.current.visible;
  expect(visible.map((i) => i.x)).toEqual([9, 10, 11, 12, 13, 14, 15]);
  rerender("13");
  expect(result.current.visible).toBe(visible);
  rerender("2");
  expect(result.current.visible).toEqual([items[2], ...visible]);
});

it("仅保留一个在途请求和最新视口，过期帧和错误字节都不替换 SVG", async () => {
  vi.useFakeTimers();
  const pending: Array<(pixels: Uint8Array) => void> = [];
  const paint = vi.fn(() => new Promise<Uint8Array>((resolve) => pending.push(resolve)));
  const status = vi.fn();
  const surface = (x: number) => (
    <svg>
      <SceneSurface
        frame={{
          visible: items.slice(0, 1),
          selected: new Set(),
          zoom: 1,
          editing: null,
          dimmed: false,
          showNote: false,
          expandedNotes: null,
        }}
        docId="a"
        pageId="b"
        origin={{ x, y: 0 }}
        size={{ width: 2, height: 1 }}
        enabled
        interacting={false}
        paint={paint}
        onStatus={status}
      />
    </svg>
  );
  const { rerender } = render(surface(0));
  act(() => vi.advanceTimersByTime(100));
  for (const x of [1, 2]) {
    rerender(surface(x));
    act(() => vi.advanceTimersByTime(100));
  }
  expect(paint).toHaveBeenCalledTimes(1);
  const ctx = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  await act(async () => pending.shift()!(new Uint8Array(8)));
  expect(ctx).not.toHaveBeenCalled();
  expect(paint).toHaveBeenCalledTimes(2);
  expect(paint).toHaveBeenLastCalledWith(expect.objectContaining({ left: 2 }));
  await act(async () => pending.shift()!(new Uint8Array(1)));
  expect(status.mock.calls).toEqual([
    ["pending", false],
    ["fallback", false],
  ]);
  rerender(surface(2));
  act(() => vi.advanceTimersByTime(100));
  expect(paint).toHaveBeenCalledTimes(3);
  expect(status).toHaveBeenLastCalledWith("fallback", false);
  ctx.mockReturnValue({ putImageData: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("ImageData", vi.fn());
  await act(async () => pending.shift()!(new Uint8Array(8)));
  expect(status).toHaveBeenLastCalledWith("gpu", true);
});

it.each(["metal", "dcomp"] as const)("%s 成功时不申请像素缓冲，失败后恢复图元", async (backend) => {
  vi.useFakeTimers();
  const paint = vi
    .fn()
    .mockResolvedValueOnce(new Uint8Array())
    .mockRejectedValueOnce(Error("lost"));
  const ctx = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
  const view = (x: number) => (
    <div data-canvas-viewport>
      <svg>
        <SceneSurface
          frame={{
            visible: items.slice(0, 1),
            selected: new Set(),
            editing: null,
            zoom: 1,
            dimmed: false,
            expandedNotes: null,
            showNote: false,
          }}
          docId="a"
          pageId="b"
          size={{ width: 100, height: 60 }}
          origin={{ x, y: 0 }}
          direct={backend}
          enabled
          interacting
          paint={paint}
        />
      </svg>
    </div>
  );
  const { container, rerender } = render(view(0));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(paint).toHaveBeenCalledWith(
    expect.objectContaining({ surface: { x: 0, y: 0, dpr: 1, grid: null } }),
  );
  expect(container.querySelector('[data-present="' + backend + '"]')).not.toBeNull();
  expect(container.querySelector("canvas,[data-element-id]")).toBeNull();
  expect(ctx).not.toHaveBeenCalled();
  rerender(view(12));
  expect(container.querySelector("[data-present]")).toBeNull();
  expect(container.querySelector("[data-element-id]")).not.toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(48);
  });
  expect(container.querySelector("[data-present]")).toBeNull();
  expect(container.querySelector("[data-element-id]")).not.toBeNull();
  paint.mockRejectedValueOnce(Error("offline GPU unavailable"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(12);
  });
  expect(paint).toHaveBeenCalledTimes(3);
  expect(paint.mock.calls.at(-1)?.[0].surface).toBeUndefined();
  expect(container.querySelector("[data-element-id]")).not.toBeNull();
});

it("视口增量能处理进入与离开的图元，保持层序和原来的快照", () => {
  const before = viewportItems(items, area, []);
  expect(sceneShapeCount(items)).toBe(250);
  const moved = replaceItems(items, [
    { ...items[20], paint_bounds: items[11].paint_bounds, kind: "connector" },
    { ...items[11], paint_bounds: items[20].paint_bounds },
  ])!;
  expect(viewportItems(moved, area, []).map((i) => i.id)).toEqual([
    "9",
    "10",
    "12",
    "13",
    "14",
    "15",
    "20",
  ]);
  expect(sceneShapeCount(moved)).toBe(249);
  expect(before.map((i) => i.id)).toEqual(["9", "10", "11", "12", "13", "14", "15"]);
  expect(viewportItems(moved, { ...area, min_x: 19, max_x: 20 }, []).map((i) => i.id)).toEqual([
    "11",
    "18",
    "19",
  ]);
});

it("连续拖动及时展示同视口中间帧，松手、换手势和切页后丢弃未完成帧", async () => {
  vi.useFakeTimers();
  const pending: Array<(pixels: Uint8Array) => void> = [];
  const paint = vi.fn(() => new Promise<Uint8Array>((resolve) => pending.push(resolve)));
  const putImageData = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    putImageData,
  } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("ImageData", vi.fn());
  const surface = (pageId: string, gestureToken?: string) => (
    <svg>
      <SceneSurface
        frame={{
          visible: items.slice(0, 1),
          selected: new Set(),
          zoom: 1,
          editing: null,
          dimmed: false,
          showNote: false,
          expandedNotes: null,
        }}
        docId="a"
        pageId={pageId}
        gestureToken={gestureToken}
        origin={{ x: 0, y: 0 }}
        size={{ width: 2, height: 1 }}
        enabled
        interacting={!!gestureToken}
        paint={paint}
      />
    </svg>
  );
  try {
    const { container, rerender } = render(surface("p1", "g1"));
    act(() => vi.advanceTimersByTime(20));
    const advance = async (page: string, gesture?: string) => {
      rerender(surface(page, gesture));
      act(() => vi.advanceTimersByTime(20));
      await act(async () => pending.shift()!(new Uint8Array(8)));
    };
    await advance("p1", "g1");
    expect(putImageData).toHaveBeenCalledTimes(1);
    expect(container.querySelector("canvas")?.dataset.current).toBe("false");
    await advance("p1", "g2");
    await advance("p2", "g2");
    await advance("p2");
    expect(putImageData).toHaveBeenCalledTimes(1);
    await act(async () => pending.shift()!(new Uint8Array(8)));
    expect(putImageData).toHaveBeenCalledTimes(2);
    expect(container.querySelector("canvas")?.dataset.current).toBe("true");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([54, 250])("空视口待命，大图首帧先走引擎命中，慢帧只恢复可见的 %i 项，超限直接回退", async (count) => {
  vi.useFakeTimers();
  const paint = vi.fn(() => new Promise<Uint8Array>(() => {}));
  const report = vi.fn();
  const view = (visible: RenderItem[], width: number, enabled = true) => (
    <svg>
      <SceneSurface
        frame={{
          source: items,
          visible,
          selected: new Set(),
          editing: null,
          zoom: 1,
          dimmed: false,
          expandedNotes: null,
          showNote: false,
        }}
        docId="doc"
        pageId="page"
        size={{ width, height: 50 }}
        origin={{ x: 0, y: 0 }}
        enabled={enabled}
        interacting={false}
        paint={paint}
        onStatus={report}
      />
    </svg>
  );
  const { container, rerender } = render(view([], 300));
  expect(report).toHaveBeenLastCalledWith("idle", false);
  expect(paint).not.toHaveBeenCalled();
  rerender(view(items.slice(0, count), 300));
  act(() => vi.advanceTimersByTime(499));
  expect(paint).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenLastCalledWith("pending", true);
  expect(container.querySelector("[data-element-id]")).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(report).toHaveBeenLastCalledWith("pending", false);
  expect(container.querySelectorAll("[data-element-id]")).toHaveLength(count);
  rerender(view(items, 4097));
  expect(report).toHaveBeenLastCalledWith("fallback", false);
  expect(container.querySelector("canvas")).toBeNull();
  rerender(view(items, 300, false));
  expect(report).toHaveBeenLastCalledWith("svg", false);
  expect(paint).toHaveBeenCalledTimes(1);
});

it.each([false, "metal", "dcomp"] as const)(
  "平移、缩放和折返不露出过期帧（%s）",
  async (direct) => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      putImageData: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.stubGlobal("ImageData", vi.fn());
    const pending: Array<(data: Uint8Array) => void> = [];
    const paint = vi.fn(() => new Promise<Uint8Array>((resolve) => pending.push(resolve)));
    const view = (x: number, y: number, zoom: number) => (
      <div data-canvas-viewport>
        <svg>
          <SceneSurface
            frame={{
              visible: items.slice(0, 1),
              selected: new Set(),
              zoom,
              editing: null,
              dimmed: false,
              showNote: false,
              expandedNotes: null,
            }}
            size={{ width: 2, height: 1 }}
            docId="doc"
            pageId="page"
            origin={{ x, y }}
            direct={direct}
            enabled
            interacting={false}
            paint={paint}
            overlay
            marquee={area}
          />
        </svg>
      </div>
    );
    const finish = () => act(async () => pending.shift()!(new Uint8Array(direct ? 0 : 8)));
    try {
      const { container, rerender } = render(view(0, 0, 1));
      const check = (ready: boolean) => {
        expect(!!container.querySelector("[data-native-overlay]")).toBe(ready);
        expect(!!container.querySelector("[data-element-id]")).toBe(!ready);
        if (direct) expect(!!container.querySelector("[data-present]")).toBe(ready);
        else
          expect(container.querySelector("foreignObject")?.getAttribute("visibility")).toBe(
            ready ? "visible" : "hidden",
          );
      };
      act(() => vi.advanceTimersByTime(60));
      await finish();
      check(true);
      for (const next of [view(8, 0, 1), view(0, -3, 1), view(0, 0, 1.37)]) {
        rerender(next);
        check(false);
        act(() => vi.advanceTimersByTime(60));
        rerender(view(0, 0, 1));
        check(false);
        await finish();
        check(false);
        act(() => vi.advanceTimersByTime(60));
        await finish();
        check(true);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each([false, "metal", "dcomp"] as const)(
  "纯平移按纸面移动缓存，切换内容或缩放后拒绝复用（%s）",
  async (direct) => {
    vi.useFakeTimers();
    const putImageData = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      putImageData,
    } as unknown as CanvasRenderingContext2D);
    vi.stubGlobal("ImageData", vi.fn());
    const content = [
      { ...items[0], text: [{ content: "中A", x: 0, y: 0, baseline_shift: 0, style: {} }] },
    ] as RenderItem[];
    const paint = vi.fn(
      async (req: { surface?: unknown; width: number; height: number }) =>
        new Uint8Array(req.surface ? 0 : req.width * req.height * 4),
    );
    const view = (x: number, zoom = 1, source = content, pressed = false) => (
      <div data-canvas-viewport>
        <svg>
          <SceneSurface
            frame={{
              visible: source,
              source,
              zoom,
              selected: new Set(),
              editing: null,
              dimmed: false,
              showNote: false,
              expandedNotes: null,
            }}
            docId="doc"
            pageId="page"
            size={{ width: 600, height: 480 }}
            origin={{ x, y: 0 }}
            enabled
            direct={direct}
            interacting={pressed}
            paint={paint}
          />
        </svg>
      </div>
    );
    const tick = (n: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(n);
      });
    try {
      const { container, rerender } = render(view(0));
      await tick(20);
      await tick(130);
      expect(paint).toHaveBeenCalledTimes(direct ? 2 : 1);
      expect(container.querySelector("foreignObject")?.getAttribute("transform")).toBe(
        "scale(1) translate(-80 -80)",
      );
      rerender(view(38));
      expect(container.querySelector("[data-pan-preview]")).not.toBeNull();
      expect(container.querySelector("foreignObject")?.getAttribute("transform")).toBe(
        "scale(1) translate(-80 -80)",
      );
      expect(
        container.querySelector("[data-element-id],[data-pan-edge],[data-present]"),
      ).toBeNull();
      let resolve!: (bytes: Uint8Array<ArrayBuffer>) => void;
      paint.mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      rerender(view(110));
      expect(container.querySelector("[data-pan-preview]")).not.toBeNull();
      expect(container.querySelector("clipPath rect")?.getAttribute("width")).toBe("30");
      await tick(10);
      rerender(view(0));
      await act(async () => resolve(new Uint8Array(760 * 640 * 4)));
      expect(putImageData).toHaveBeenCalledTimes(1);
      expect(container.querySelector("[data-pan-edge]")).toBeNull();
      expect(container.querySelector("foreignObject")?.getAttribute("transform")).toBe(
        "scale(1) translate(-80 -80)",
      );
      rerender(view(110));
      await tick(10);
      expect(container.querySelector("[data-pan-edge]")).toBeNull();
      expect(container.querySelector("foreignObject")?.getAttribute("transform")).toBe(
        "scale(1) translate(-190 -80)",
      );
      expect(putImageData).toHaveBeenCalledTimes(2);
      if (direct) {
        const presents = () => paint.mock.calls.filter(([req]) => req.surface).length;
        expect(presents()).toBe(1);
        expect(container.querySelector("[data-pan-preview]")).not.toBeNull();
        await tick(80);
        rerender(view(115, 1, content, true));
        await tick(250);
        expect(presents()).toBe(1);
        rerender(view(115));
        await tick(130);
        expect(presents()).toBe(2);
        // 直呈结束时隐藏的预览仍保存 x=110 的画面，不能提前改用 x=115 的偏移。
        expect(container.querySelector("foreignObject")).toHaveAttribute(
          "transform",
          "scale(1) translate(-190 -80)",
        );
        expect(container.querySelector("[data-present]")).not.toBeNull();
        expect(putImageData).toHaveBeenCalledTimes(2);
      }
      expect(container.querySelector("[data-pan-preview]")).toBeNull();
      rerender(view(118, 1, [...content]));
      expect(container.querySelector("[data-pan-preview]")).toBeNull();
      expect(container.querySelector("text")?.textContent).toBe("中A");
      rerender(view(0, 1.25));
      expect(container.querySelector("[data-pan-preview]")).toBeNull();
      rerender(view(0.375, 1.25));
      const layer = container.querySelector("foreignObject");
      expect(layer).toHaveAttribute("x", "0");
      expect(layer).toHaveAttribute("y", "0");
      expect(layer).toHaveAttribute("transform", "scale(0.8) translate(-80.375 -80)");
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each(["metal", "dcomp"] as const)(
  "%s 跨屏只改变像素比时重建呈现尺寸并重新监听下一次变化",
  async (backend) => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const queries: EventTarget[] = [];
    const matchMedia = vi.fn(() => {
      const current = new EventTarget();
      queries.push(current);
      return current;
    });
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("matchMedia", matchMedia);
    const paint = vi.fn().mockResolvedValue(new Uint8Array());
    const view = render(
      <div data-canvas-viewport>
        <svg>
          <SceneSurface
            frame={{
              visible: items.slice(0, 1),
              selected: new Set(),
              editing: null,
              zoom: 1.25,
              dimmed: false,
              expandedNotes: null,
              showNote: false,
            }}
            docId="a"
            pageId="b"
            size={{ width: 101, height: 61 }}
            origin={{ x: 3, y: 7 }}
            direct={backend}
            enabled
            interacting={false}
            paint={paint}
          />
        </svg>
      </div>,
    );
    const settle = async () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
    await settle();
    let previous = 1;
    for (const dpr of [1.5, 2, 1]) {
      expect(matchMedia).toHaveBeenLastCalledWith(`(resolution: ${previous}dppx)`);
      vi.stubGlobal("devicePixelRatio", dpr);
      act(() => {
        queries.at(-1)!.dispatchEvent(new Event("change"));
      });
      await settle();
      expect(paint).toHaveBeenLastCalledWith(
        expect.objectContaining({
          width: Math.ceil(101 * dpr),
          height: Math.ceil(61 * dpr),
          scale: 1.25 * dpr,
          left: Math.round(3 * dpr),
          top: Math.round(7 * dpr),
          surface: { x: 0, y: 0, dpr, grid: null },
        }),
      );
      expect(view.container.querySelector("[data-present]")).not.toBeNull();
      previous = dpr;
    }
    act(() => window.dispatchEvent(new Event("resize")));
    await settle();
    // 静止时允许预取透明平移缓冲，每个倍率只应提交一次直呈。
    expect(paint.mock.calls.filter(([request]) => request.surface)).toHaveLength(4);
    const last = queries.at(-1)!;
    const remove = vi.spyOn(last, "removeEventListener");
    view.unmount();
    expect(remove).toHaveBeenCalledWith("change", expect.any(Function));
  },
);

it.each([false, "metal", "dcomp"] as const)(
  "整页像素固定在纸面上，拖到空白、折返和再次起拖均不换图（%s）",
  async (direct) => {
    vi.useFakeTimers();
    const putImageData = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      putImageData,
    } as unknown as CanvasRenderingContext2D);
    vi.stubGlobal("ImageData", vi.fn());
    const paint = vi.fn(
      async (r: { surface?: unknown; width: number; height: number }) =>
        new Uint8Array(r.surface ? 0 : r.width * r.height * 4),
    );
    const source = items.slice(0, 2);
    const view = (x: number, y: number, pressed = false, content = source, pageWidth = 241) => (
      <div data-canvas-viewport>
        <svg>
          <SceneSurface
            frame={{
              visible: x < -300 ? [] : content.slice(),
              source: content,
              selected: new Set(),
              zoom: 1.25,
              editing: null,
              dimmed: false,
              showNote: false,
              expandedNotes: null,
            }}
            pageSize={{ width: pageWidth, height: 193 }}
            size={{ width: 180, height: 160 }}
            docId="doc"
            pageId="page"
            origin={{ x, y }}
            direct={direct}
            enabled
            interacting={pressed}
            paint={paint}
          />
        </svg>
      </div>
    );
    const settle = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
    };
    const { container, rerender } = render(view(-40, -60));
    await settle();
    const canvas = container.querySelector("canvas");
    expect(paint).toHaveBeenLastCalledWith(
      expect.objectContaining({ left: 0, top: 0, width: 302, height: 242, scale: 1.25 }),
    );
    for (const [x, y] of [
      [-390, 70],
      [25, -110],
      [-40, -60],
      [-95, 50],
    ]) {
      rerender(view(x, y, true));
      await settle();
      expect(container.querySelector("canvas")).toBe(canvas);
      expect(canvas?.parentElement).toHaveAttribute("transform", "scale(0.8) translate(0 0)");
      expect(canvas?.parentElement).toHaveAttribute("visibility", "visible");
      expect(
        container.querySelector("[data-pan-edge],[data-present],[data-element-id]"),
      ).toBeNull();
      expect(paint).toHaveBeenCalledTimes(direct ? 2 : 1);
    }
    rerender(view(-95, 50));
    await settle();
    if (direct) expect(container.querySelector("[data-present]")).not.toBeNull();
    rerender(view(-10, -15, true));
    await settle();
    expect(canvas?.parentElement).toHaveAttribute("visibility", "visible");
    expect(putImageData).toHaveBeenCalledTimes(1);
    expect(paint).toHaveBeenCalledTimes(direct ? 3 : 1);
    rerender(view(-10, -15, false, source, 300));
    await settle();
    expect(putImageData).toHaveBeenCalledTimes(2);
    expect(canvas).toHaveAttribute("width", "375");
    if (direct) expect(container.querySelector("[data-present]")).not.toBeNull();
    rerender(view(-10, -15, false, [...source], 300));
    await settle();
    expect(putImageData).toHaveBeenCalledTimes(3);
  },
);
