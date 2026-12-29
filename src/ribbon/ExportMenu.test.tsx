import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { EditorActionsContext } from "@/lib/editorActions";
import type { ImageExportOptions } from "@/lib/export";
import { preferences } from "@/preferences";

import { ExportImageDialog, ExportMenuButton } from "./ExportMenu";
import { makeActions } from "./testActions";

type ExportHandler = (
  options: ImageExportOptions,
  onProgress: (done: number, total: number) => void,
) => Promise<number>;

beforeEach(async () => {
  await changeLanguage("zh");
  // 导出选项记在本地：每条用例从默认开始
  preferences.removeItem("editor.export.image");
});

function renderWithActions(ui: ReactElement) {
  const actions = makeActions();
  const view = render(
    <EditorActionsContext.Provider value={actions}>{ui}</EditorActionsContext.Provider>,
  );
  return { actions, ...view };
}

describe("导出下拉（右上「导出」）", () => {
  it("四项都接到动作：图片 / PDF / SVG / 打印", async () => {
    const view = renderWithActions(<ExportMenuButton />);
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    const menu = await screen.findByRole("menu", { name: "导出" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "导出为图片" }));
    expect(view.actions.openExport).toHaveBeenCalledWith("image");

    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    const again = await screen.findByRole("menu", { name: "导出" });
    fireEvent.click(within(again).getByRole("menuitem", { name: "导出为PDF" }));
    expect(view.actions.openExport).toHaveBeenCalledWith("pdf");

    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    const third = await screen.findByRole("menu", { name: "导出" });
    fireEvent.click(within(third).getByRole("menuitem", { name: "打印" }));
    expect(view.actions.print).toHaveBeenCalledTimes(1);
    // 选中一项后菜单收起
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("点外面收起，不误触动作", async () => {
    const view = renderWithActions(
      <div>
        <button type="button" data-testid="outside" />
        <ExportMenuButton />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    await screen.findByRole("menu", { name: "导出" });
    fireEvent.pointerDown(screen.getByTestId("outside"));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(view.actions.openExport).not.toHaveBeenCalled();
  });
});

describe("「导出为图片」选项浮层", () => {
  const open = (pageCount = 3, handler?: ExportHandler) => {
    const onExport = handler ?? vi.fn<ExportHandler>(() => Promise.resolve(1));
    const onClose = vi.fn();
    render(<ExportImageDialog pageCount={pageCount} onExport={onExport} onClose={onClose} />);
    return { onExport, onClose };
  };

  it("默认当前页、2×、不透明：点「导出」把这套选项交给动作，保存了就收起", async () => {
    const { onExport, onClose } = open();
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(
        { scope: "current", scale: 2, transparent: false },
        expect.any(Function),
      ),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("每个选项都改得出：全部页 + 3× + 透明背景", async () => {
    const { onExport } = open(5);
    // 「全部页」时提示页数
    fireEvent.click(screen.getByRole("radio", { name: "全部页" }));
    expect(screen.getByText("共 5 页，每页一个文件")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "3×" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "透明背景" }));
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(
        { scope: "all", scale: 3, transparent: true },
        expect.any(Function),
      ),
    );
  });

  it("选项是互斥的单选；透明背景是个开关", () => {
    open(2);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => [radio.textContent, radio.getAttribute("aria-checked")])).toEqual([
      ["PNG", "true"],
      ["JPG", "false"],
      ["TIFF", "false"],
      ["PS", "false"],
      ["EPS", "false"],
      ["当前页", "true"],
      ["全部页", "false"],
      ["指定页面", "false"],
      ["1×", "false"],
      ["2×", "true"],
      ["3×", "false"],
      ["自定义", "false"],
    ]);
    const transparent = screen.getByRole("checkbox", { name: "透明背景" });
    expect(transparent).toHaveAttribute("aria-checked", "false");
    fireEvent.click(transparent);
    expect(transparent).toHaveAttribute("aria-checked", "true");
  });

  it("自定义倍率限制无效值，切回预设保持纸面选项", async () => {
    const { onExport } = open();
    fireEvent.click(screen.getByRole("radio", { name: "自定义" }));
    const input = screen.getByRole("spinbutton");
    const submit = screen.getByRole("button", { name: "导出" });
    for (const value of ["", "0", "9"]) {
      fireEvent.change(input, { target: { value } });
      expect(submit).toBeDisabled();
    }
    fireEvent.change(input, { target: { value: "1.25" } });
    expect(submit).toBeEnabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "裁去页边空白" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "移除背景色和背景图" }));
    fireEvent.click(screen.getByRole("radio", { name: "1×" }));
    expect(screen.queryByRole("spinbutton")).toBeNull();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(
        { scope: "current", scale: 1, transparent: false, crop: true, omit_background: true },
        expect.any(Function),
      ),
    );
  });

  it("取消后续页的另存时保留已保存页数，浮层允许重试", async () => {
    let report: ((done: number, total: number) => void) | undefined;
    let finish: ((saved: number) => void) | undefined;
    const onExport = vi.fn<ExportHandler>(
      (_options, onProgress) =>
        new Promise((resolve) => {
          report = onProgress;
          finish = resolve;
        }),
    );
    const onClose = vi.fn();
    render(<ExportImageDialog pageCount={2} onExport={onExport} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(onExport).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "正在导出…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();

    await act(async () => {
      report?.(1, 2);
    });
    expect(screen.getByText("已导出 1 / 2 页")).toBeInTheDocument();

    // 用户取消了另存为：浮层留着，按钮恢复
    await act(async () => {
      finish?.(0);
    });
    expect(screen.getByText("已导出 1 / 2 页")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "导出" })).toBeEnabled();
  });

  it("失败：原因留在浮层里，浮层不关，恢复后可以再试", async () => {
    const { onExport, onClose } = open(
      1,
      vi.fn(() => Promise.reject(new Error("尚未打开文档"))),
    );
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("尚未打开文档");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "导出" })).toBeEnabled();
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it("取消按钮关浮层，不调导出", () => {
    const { onExport, onClose } = open();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onExport).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("改过的选项记在本地：关掉再开还是上次的（清晰度、分带）", () => {
    const props = {
      pageCount: 3,
      onExport: vi.fn<ExportHandler>(() => Promise.resolve(1)),
      onClose: vi.fn(),
    };
    const first = render(<ExportImageDialog {...props} />);
    const tile = screen.getByRole("checkbox", { name: "超出上限时分带导出" });
    expect(tile).not.toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "3×" }));
    fireEvent.click(tile);
    expect(tile).toBeChecked();
    first.unmount();
    render(<ExportImageDialog {...props} />);
    expect(screen.getByRole("radio", { name: "3×" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("checkbox", { name: "超出上限时分带导出" })).toBeChecked();
  });

  it("开了分带才把它交给导出流程；选区与 TIFF 没有这个开关", async () => {
    const { onExport } = open();
    expect(screen.queryByRole("checkbox", { name: "超出上限时分带导出" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "超出上限时分带导出" }));
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(
        { scope: "current", scale: 2, transparent: false, tile_oversize: true },
        expect.any(Function),
      ),
    );
    fireEvent.click(screen.getByRole("radio", { name: "TIFF" }));
    expect(screen.queryByRole("checkbox", { name: "超出上限时分带导出" })).not.toBeInTheDocument();
  });

  it("「复制 SVG」与「复制图片」并排，只有出一个文件时才有", () => {
    const view = render(
      <ExportImageDialog
        pageCount={3}
        onExport={vi.fn(() => Promise.resolve(1))}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "复制 SVG" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "复制图片" })).toBeEnabled();
    fireEvent.click(screen.getByRole("radio", { name: "JPG" }));
    expect(screen.queryByRole("button", { name: "复制图片" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制 SVG" })).toBeEnabled();
    fireEvent.click(screen.getByRole("radio", { name: "全部页" }));
    expect(screen.queryByRole("button", { name: "复制 SVG" })).not.toBeInTheDocument();
    view.unmount();
  });
});
