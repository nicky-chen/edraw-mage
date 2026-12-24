import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { pagesRenderMock } = vi.hoisted(() => ({ pagesRenderMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({
  pagesRender: pagesRenderMock,
  assetGet: vi.fn().mockRejectedValue(new Error("missing")),
}));

import { PrintSheet } from "./PrintSheet";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";

/** 两页的渲染结果：A4 横向 + A4 纵向，第二页带一个矩形。 */
const previews = (count = 2): PagePreview[] => {
  const base = (index: number, width: number, height: number): PagePreview => ({
    index,
    id: `p${index + 1}`,
    name: `页面-${index + 1}`,
    width,
    height,
    background: null,
    decorations: [],
    items: [
      {
        id: `e${index + 1}`,
        kind: "shape",
        x: 40,
        y: 40,
        width: 120,
        height: 80,
        rotation: 0,
        flip_h: false,
        flip_v: false,
        path: "M0 0 H120 V80 H0 Z",
        marker_path: null,
        fill: "#ffffff",
        fill_opacity: 1,
        gradient: null,
        stroke: "#191919",
        stroke_width: 1,
        stroke_opacity: 1,
        stroke_dasharray: null,
        dash: "solid",
        shadow: null,
        locked: false,
        group_id: null,
        detail_path: null,
        shape: "rectangle",
        stencil: null,
        connector_kind: null,
        begin_arrow: null,
        end_arrow: null,
        text: [],
        text_style: null,
        raw_text: null,
        ends: [],
        text_box: { min_x: 0, min_y: 0, max_x: 120, max_y: 80 },
      },
    ],
  });
  // 第一页 A4 横向，其余 A4 纵向：页数多时尺寸有别，正好验「每页自己的纸张尺寸」
  return Array.from({ length: count }, (_, index) =>
    base(index, index === 0 ? 842 : 595, index === 0 ? 595 : 842),
  );
};

let printSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  pagesRenderMock.mockReset().mockResolvedValue(previews());
  printSpy = vi.fn().mockImplementation(() => undefined);
  vi.stubGlobal("print", printSpy);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("打印视图", () => {
  it("页数 = 文档页数，每页一张纸：纸张尺寸跟随页面尺寸（命名 @page）", async () => {
    const onClose = vi.fn();
    render(<PrintSheet onClose={onClose} />);
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));

    expect(document.querySelectorAll("[data-print-page]")).toHaveLength(2);

    // 两页各一个 <svg>，尺寸分别是页面尺寸
    const svgs = Array.from(document.querySelectorAll("[data-print-root] svg"));
    expect(svgs).toHaveLength(2);
    for (const svg of svgs) {
      expect(svg).toHaveAttribute("width", "100%");
      expect(svg).toHaveAttribute("height", "100%");
    }
    expect(svgs[0]).toHaveAttribute("viewBox", "0 0 842 595");
    expect(svgs[1]).toHaveAttribute("viewBox", "0 0 595 842");

    // 命名 @page：第 i 页用第 i 个纸张尺寸、零页边距；页容器挂上对应的名字
    const style = document.querySelector("[data-print-root] style")?.textContent ?? "";
    expect(style).toContain("@page printpg0 { size: 842pt 595pt; margin: 0; }");
    expect(style).toContain("@media print");
    expect(style).toContain("body > *:not([data-print-root]) { display: none !important; }");
    expect(style).toContain("-webkit-print-color-adjust: exact");
    const sections = document.querySelectorAll("[data-print-page]");
    expect(sections[0]).toHaveAttribute("data-print-index", "0");
    expect(sections[1]).toHaveAttribute("data-print-index", "1");
  });

  it("渲染项画在纸上：页面里的元素都渲染出来（复用画布的渲染节点）", async () => {
    render(<PrintSheet onClose={vi.fn()} />);
    await waitFor(() => expect(printSpy).toHaveBeenCalled());
    expect(document.querySelectorAll("[data-print-root] [data-element-id]")).toHaveLength(2);
    expect(document.querySelector("[data-print-root]")?.childElementCount).toBe(3); // style + 两页
  });

  it("打印结束后收掉：afterprint 与 print() 返回（兜底延时）取先到者", async () => {
    const onClose = vi.fn();
    render(<PrintSheet onClose={onClose} />);
    // print() 返回后 100ms 的兜底就会收（afterprint 有的引擎不发）
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 1500 });
  });

  it("afterprint 事件同样收掉，且只收一次", async () => {
    const onClose = vi.fn();
    render(<PrintSheet onClose={onClose} />);
    await waitFor(() => expect(printSpy).toHaveBeenCalled());
    fireEvent(window, new Event("afterprint"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    // 兜底延时到期后不会多收一次
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("系统打印面板异步打开，保留打印树到返回编辑器", async () => {
    printSpy.mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<PrintSheet onClose={onClose} />);
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    fireEvent(window, new Event("afterprint"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("系统拒绝打印时报告原因并允许重试", async () => {
    printSpy.mockRejectedValue(new Error("打印面板不可用"));
    const onClose = vi.fn();
    const onError = vi.fn();
    render(<PrintSheet onClose={onClose} onError={onError} />);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledWith("打印面板不可用");
  });

  it("取页面失败：消息报给界面并收起，不开打印对话框", async () => {
    pagesRenderMock.mockRejectedValue(new Error("尚未打开文档"));
    const onClose = vi.fn();
    const onError = vi.fn();
    render(<PrintSheet onClose={onClose} onError={onError} />);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledWith("尚未打开文档");
    expect(printSpy).not.toHaveBeenCalled();
  });

  it("父组件重绘不会重复打印，打印层保留装饰并按页面顺序绘制", async () => {
    const pages = previews(1);
    pages[0].decorations.push({
      kind: "frame",
      path: "M0 0H50",
      stroke: "#112233",
      stroke_width: 1,
      stroke_opacity: 1,
      stroke_dasharray: null,
    });
    pagesRenderMock.mockResolvedValue(pages);
    const first = vi.fn(),
      last = vi.fn();
    const view = render(<PrintSheet onClose={first} />);
    view.rerender(<PrintSheet onClose={last} />);
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(pagesRenderMock).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-print-page] [data-decoration="frame"]')).toHaveAttribute(
      "d",
      "M0 0H50",
    );
    fireEvent(window, new Event("afterprint"));
    expect(last).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("缺失图片时提示错误并中止，不输出空框", async () => {
    const pages = previews(1);
    pages[0].items[0].href = "asset:missing";
    pagesRenderMock.mockResolvedValue(pages);
    const onClose = vi.fn(),
      onError = vi.fn();
    render(<PrintSheet onClose={onClose} onError={onError} />);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(printSpy).not.toHaveBeenCalled();
  });

  it("取页面时离开编辑器，迟到的结果不会触发打印", async () => {
    let finish!: (pages: PagePreview[]) => void;
    pagesRenderMock.mockReturnValue(
      new Promise<PagePreview[]>((resolve) => {
        finish = resolve;
      }),
    );
    const onClose = vi.fn();
    const view = render(<PrintSheet onClose={onClose} />);
    view.unmount();
    await act(async () => finish(previews()));
    expect(printSpy).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("系统打印异常结束时收起并报告错误", async () => {
    const onClose = vi.fn(),
      onError = vi.fn();
    printSpy.mockImplementationOnce(() => {
      throw new Error("print failed");
    });
    render(<PrintSheet onClose={onClose} onError={onError} />);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledWith("print failed");
  });

  it("五页的文档就是五张纸", async () => {
    pagesRenderMock.mockResolvedValue(previews(5));
    render(<PrintSheet onClose={vi.fn()} />);
    await waitFor(() => expect(document.querySelectorAll("[data-print-page]")).toHaveLength(5));
    const style = document.querySelector("[data-print-root] style")?.textContent ?? "";
    expect(style).toContain("@page printpg4");
  });
});
