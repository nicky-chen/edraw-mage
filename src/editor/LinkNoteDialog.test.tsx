import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

import { ItemNode } from "@/rendering/SvgScene";
import { LinkDialog } from "./LinkDialog";
import { NoteDialog } from "./NoteDialog";

beforeAll(async () => {
  await i18n.changeLanguage("zh");
});

/** 渲染项替身：一个 120×80 的矩形，链接 / 注释按用例给。 */
const item = (overrides: Partial<RenderItem> = {}): RenderItem =>
  ({
    id: "e1",
    kind: "shape",
    x: 100,
    y: 100,
    width: 120,
    height: 80,
    rotation: 0,
    flip_h: false,
    flip_v: false,
    path: "M0 0 H120 V80 H0 Z",
    marker_path: null,
    detail_path: null,
    fill: null,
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
    ...overrides,
  }) as RenderItem;

const svgWith = (node: RenderItem, showMeta = true) =>
  render(
    <svg>
      <ItemNode item={node} zoom={1} hideText={false} showMeta={showMeta} />
    </svg>,
  );

describe("画布角标", () => {
  it("带链接 / 注释的渲染项画两个角标，悬浮提示是地址与注释全文", () => {
    const { container } = svgWith(
      item({ link: "https://example.com/docs", note: "评审前先看这一段" }),
    );
    const link = container.querySelector('[data-badge="link"]');
    const note = container.querySelector('[data-badge="note"]');
    expect(link).not.toBeNull();
    expect(note).not.toBeNull();
    expect(link?.querySelector("title")?.textContent).toBe("https://example.com/docs");
    expect(note?.querySelector("title")?.textContent).toBe("评审前先看这一段");
    // 链接在右下角、注释在左上角：两个角标落在元素框的两头
    expect(link?.getAttribute("transform")).not.toBe(note?.getAttribute("transform"));
  });

  it("没有链接也没有注释时不画角标；幻灯片（showMeta 为假）也不画", () => {
    const bare = svgWith(item());
    expect(bare.container.querySelector("[data-meta-badges]")).toBeNull();
    bare.unmount();
    const slideshow = svgWith(item({ link: "https://example.com", note: "注释" }), false);
    expect(slideshow.container.querySelector("[data-meta-badges]")).toBeNull();
  });
});

describe("超链接对话框", () => {
  it("预填现有链接；确定后应用输入值并关闭", async () => {
    const onApply = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    render(<LinkDialog initial="https://example.com/old" onApply={onApply} onClose={onClose} />);
    const input = screen.getByLabelText("链接地址") as HTMLInputElement;
    expect(input.value).toBe("https://example.com/old");
    fireEvent.change(input, { target: { value: "https://example.com/new" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith("https://example.com/new"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("空值与非法协议行内报错，不提交", () => {
    const onApply = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    render(<LinkDialog initial={null} onApply={onApply} onClose={onClose} />);
    const input = screen.getByLabelText("链接地址");
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请输入链接地址");
    fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(screen.getByRole("alert")).toHaveTextContent("只支持 http、https、mailto 或相对链接");
    expect(onApply).not.toHaveBeenCalled();
    // 相对链接是允许的
    fireEvent.change(input, { target: { value: "page2.html" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    return waitFor(() => expect(onApply).toHaveBeenCalledWith("page2.html"));
  });

  it("「去掉链接」提交 null；取消不提交", async () => {
    const onApply = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    const view = render(
      <LinkDialog initial="https://example.com" onApply={onApply} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "去掉链接" }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(null));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    view.unmount();

    const cancelApply = vi.fn(() => Promise.resolve());
    const cancelClose = vi.fn();
    render(<LinkDialog initial={null} onApply={cancelApply} onClose={cancelClose} />);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(cancelApply).not.toHaveBeenCalled();
    expect(cancelClose).toHaveBeenCalledTimes(1);
  });

  it("后端拒绝时原因留在对话框里；Esc 关闭", async () => {
    const onApply = vi.fn(() => Promise.reject(new Error("链接缺少主机名")));
    const onClose = vi.fn();
    render(<LinkDialog initial={null} onApply={onApply} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("链接地址"), {
      target: { value: "https://example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("链接缺少主机名"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("注释对话框", () => {
  it("预填现有注释；清空后确定 = 删除注释（提交 null）", async () => {
    const onApply = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    render(<NoteDialog initial="旧注释" onApply={onApply} onClose={onClose} />);
    const editor = screen.getByLabelText("注释内容");
    expect(editor.textContent).toBe("旧注释");
    editor.textContent = "   ";
    fireEvent.input(editor);
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(null));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("多行内容原样提交；取消不提交", async () => {
    const onApply = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    const view = render(<NoteDialog initial={null} onApply={onApply} onClose={onClose} />);
    const editor = screen.getByLabelText("注释内容");
    editor.textContent = "第一行\n第二行";
    fireEvent.input(editor);
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith("第一行\n第二行"));
    view.unmount();

    const cancelApply = vi.fn(() => Promise.resolve());
    const cancelClose = vi.fn();
    render(<NoteDialog initial={null} onApply={cancelApply} onClose={cancelClose} />);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(cancelApply).not.toHaveBeenCalled();
    expect(cancelClose).toHaveBeenCalledTimes(1);
  });
});
