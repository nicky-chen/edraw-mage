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
      <Modal title="外层" onClose={outer}>外层</Modal>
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
    return <Modal title="导入提示" onClose={close}>已简化部分样式</Modal>;
  }
  render(<ImportNotice />);
  expect(close).toHaveBeenCalledOnce();
});
