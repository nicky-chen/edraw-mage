import { act, fireEvent, render, waitFor, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { pagesRenderMock } = vi.hoisted(() => ({ pagesRenderMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({
  pagesRender: pagesRenderMock,
  assetGet: vi.fn().mockRejectedValue(new Error("missing")),
}));

import { PrintDialog } from "./PrintDialog";
import { changeLanguage } from "@/i18n";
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
    steps: [],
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

beforeEach(async () => {
  await changeLanguage("zh");
  pagesRenderMock.mockReset().mockResolvedValue(previews());
  printSpy = vi.fn().mockImplementation(() => undefined);
  vi.stubGlobal("print", printSpy);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const current = { index: 0, id: "p1" };
async function submit() {
  const button = screen.getByRole("button", { name: "打印" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

describe("打印视图", () => {
  it("页数 = 文档页数，每页一张纸：纸张尺寸跟随页面尺寸（命名 @page）", async () => {
    const onClose = vi.fn();
    render(<PrintDialog current={current} onClose={onClose} />);
    await submit();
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
    render(<PrintDialog current={current} onClose={vi.fn()} />);
    await submit();
    await waitFor(() => expect(printSpy).toHaveBeenCalled());
    expect(document.querySelectorAll("[data-print-root] [data-element-id]")).toHaveLength(2);
    expect(document.querySelector("[data-print-root]")?.childElementCount).toBe(3); // style + 两页
  });

  it("普通浏览器异步打开面板时不在 100 ms 后提前清理", async () => {
    const onClose = vi.fn();
    render(<PrintDialog current={current} onClose={onClose} />);
    await submit();
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 170));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("afterprint 事件同样收掉，且只收一次", async () => {
    const onClose = vi.fn();
    render(<PrintDialog current={current} onClose={onClose} />);
    await submit();
    await waitFor(() => expect(printSpy).toHaveBeenCalled());
    fireEvent(window, new Event("afterprint"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    // 重复通知不重复清理
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("系统打印面板异步打开，保留打印树到返回编辑器", async () => {
    printSpy.mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<PrintDialog current={current} onClose={onClose} />);
    await submit();
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    fireEvent(window, new Event("afterprint"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("系统拒绝打印时报告原因并允许重试", async () => {
    printSpy.mockRejectedValue(new Error("打印面板不可用"));
    render(<PrintDialog current={current} onClose={vi.fn()} />);
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("打印面板不可用");
    printSpy.mockReturnValue(undefined);
    await submit();
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(2));
  });

  it("取页面失败：显示错误，不开打印对话框", async () => {
    pagesRenderMock.mockRejectedValue(new Error("尚未打开文档"));
    render(<PrintDialog current={current} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("尚未打开文档");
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
    const view = render(<PrintDialog current={current} onClose={first} />);
    await submit();
    view.rerender(<PrintDialog current={current} onClose={last} />);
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
    const pages = previews(2);
    pages[1].items[0].href = "asset:missing";
    pagesRenderMock.mockResolvedValue(pages);
    render(<PrintDialog current={current} onClose={vi.fn()} />);
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("页面-2");
    expect(printSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "当前页" }));
    await submit();
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(document.querySelectorAll("[data-print-page]")).toHaveLength(1);
  });

  it("取页面时离开编辑器，迟到的结果不会触发打印", async () => {
    let finish!: (pages: PagePreview[]) => void;
    pagesRenderMock.mockReturnValue(
      new Promise<PagePreview[]>((resolve) => {
        finish = resolve;
      }),
    );
    const onClose = vi.fn();
    const view = render(<PrintDialog current={current} onClose={onClose} />);
    view.unmount();
    await act(async () => finish(previews()));
    expect(printSpy).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("系统打印异常结束时报告错误", async () => {
    printSpy.mockImplementationOnce(() => {
      throw new Error("print failed");
    });
    render(<PrintDialog current={current} onClose={vi.fn()} />);
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("print failed");
  });

  it("五页的文档就是五张纸", async () => {
    pagesRenderMock.mockResolvedValue(previews(5));
    render(<PrintDialog current={current} onClose={vi.fn()} />);
    await submit();
    await waitFor(() => expect(document.querySelectorAll("[data-print-page]")).toHaveLength(5));
    const style = document.querySelector("[data-print-root] style")?.textContent ?? "";
    expect(style).toContain("@page printpg4");
  });
});
