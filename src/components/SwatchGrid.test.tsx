import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SwatchGrid } from "./SwatchGrid";

it("按列移动，跳过禁用色块，越界交还给菜单，焦点变化不选色", () => {
  const key = vi.fn();
  const choose = vi.fn();
  render(<div onKeyDown={key}><SwatchGrid columns={3}>
    {Array.from({ length: 8 }, (_, i) => (
      <button key={i} disabled={i === 1} onClick={choose}>{i}</button>
    ))}
  </SwatchGrid></div>);
  const cells = screen.getAllByRole("button");
  cells[0].focus();
  fireEvent.keyDown(cells[0], {key:"ArrowRight"});
  expect(cells[2]).toHaveFocus();
  fireEvent.keyDown(cells[2], {key:"ArrowRight"});
  expect(cells[2]).toHaveFocus();
  fireEvent.keyDown(cells[2], {key:"ArrowDown"});
  expect(cells[5]).toHaveFocus();
  expect(key).not.toHaveBeenCalled();
  fireEvent.keyDown(cells[5], {key:"ArrowDown"});
  expect(key).toHaveBeenCalledTimes(1);
  expect(choose).not.toHaveBeenCalled();
});
