import { expect, it } from "vitest";
import { pageEntry, revealMenuEntry } from "./menuNavigation";

function row(top: number, left = 0, height = 24) {
  const node = document.createElement("button");
  node.getBoundingClientRect = () => new DOMRect(left, top, 64, height);
  return node;
}

it("翻页依据实际行高保留上下文，跳过隐藏行并优先原列，首尾不循环", () => {
  const entries = [row(0), row(24), row(69, 0, 0), row(72), row(72, 70), row(120)];
  expect(pageEntry(entries, 0, 96, 1)).toBe(entries[3]);
  expect(pageEntry(entries, 5, 72, -1)).toBe(entries[3]);
  expect(pageEntry(entries, 0, 96, -1)).toBe(entries[0]);
  expect(pageEntry(entries, 5, 96, 1)).toBe(entries[5]);
  const columns = [row(0), row(0, 64), row(24), row(24, 64)];
  expect(pageEntry(columns, 1, 48, 1)).toBe(columns[3]);
  expect(pageEntry(columns, 3, 48, -1)).toBe(columns[1]);
});

it("缩窗只滚动当前菜单到能看完整项，留在可见区时不改变偏移", () => {
  const menu = row(8, 0, 364);
  Object.defineProperty(menu, "clientHeight", { value: 364 });
  revealMenuEntry(menu, row(500, 0, 42));
  expect(menu.scrollTop).toBe(170);
  revealMenuEntry(menu, row(120));
  expect(menu.scrollTop).toBe(170);
  revealMenuEntry(menu, row(-2));
  expect(menu.scrollTop).toBe(160);
});
