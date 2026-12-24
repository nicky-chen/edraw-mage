import { useLayoutEffect } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { Modal } from "./Modal";

it("Esc 只关闭顶层对话框，后注册的画布监听器也不会清空选区", () => {
  const outer = vi.fn();
  const inner = vi.fn();
  const canvas = vi.fn();
  render(
    <>
      <Modal title="外层" onClose={outer}>
        外层
      </Modal>
      <Modal title="内层" onClose={inner}>
        <input onKeyDown={(event) => event.preventDefault()} />
      </Modal>
    </>,
  );
  window.addEventListener("keydown", canvas);
  try {
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(inner).not.toHaveBeenCalled();
    canvas.mockClear();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(inner).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();
    expect(canvas).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", canvas);
  }
});

it("导入提示首次显示时即可关闭，不必等下一次渲染", () => {
  const close = vi.fn();
  function ImportNotice() {
    useLayoutEffect(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    }, []);
    return (
      <Modal title="导入提示" onClose={close}>
        已简化部分样式
      </Modal>
    );
  }
  render(<ImportNotice />);
  expect(close).toHaveBeenCalledOnce();
});

it("子窗口退出回到父窗口触发项，输入法 Esc 不误关，最后还给原按钮", async () => {
  const close = vi.fn();
  const view = (level: number) => (
    <>
      <button>打开</button>
      {level > 0 && (
        <Modal title="外层" onClose={close}>
          <button>配置</button>
        </Modal>
      )}
      {level > 1 && (
        <Modal title="内层" onClose={close}>
          确认
        </Modal>
      )}
    </>
  );
  const { rerender } = render(view(0));
  screen.getByText("打开").focus();
  rerender(view(1));
  screen.getByText("配置").focus();
  rerender(view(2));
  fireEvent.keyDown(window, { key: "Escape", isComposing: true });
  expect(close).not.toHaveBeenCalled();
  rerender(view(1));
  await Promise.resolve();
  expect(document.activeElement).toBe(screen.getByText("配置"));
  rerender(view(0));
  await Promise.resolve();
  expect(document.activeElement).toBe(screen.getByText("打开"));
});

it("触发菜单消失时退回工作区，切到新输入框时不抢回焦点", async () => {
  const { rerender } = render(<button>菜单项</button>);
  screen.getByText("菜单项").focus();
  const view = (show: boolean) => (
    <>
      <div tabIndex={-1} data-focus-fallback>
        工作区
      </div>
      {show && (
        <Modal title="打开" onClose={() => {}}>
          打开文档
        </Modal>
      )}
      <input />
    </>
  );
  rerender(view(true));
  rerender(view(false));
  await Promise.resolve();
  expect(document.activeElement).toBe(screen.getByText("工作区"));
  rerender(view(true));
  rerender(view(false));
  screen.getByRole("textbox").focus();
  await Promise.resolve();
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
});
