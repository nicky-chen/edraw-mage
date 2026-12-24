import assert from "node:assert/strict";

// 在真实布局中逐个滚动到可见区并命中中心。只读检查，不执行菜单命令。
export async function checkRows(popup, record, tag) {
  const result = await popup.evaluate((root) => {
    const misses = [];
    let hits = 0;
    for (const button of root.querySelectorAll("button:enabled, input:enabled, select:enabled")) {
      if (!button.getClientRects().length || button.matches("[aria-disabled=true]")) continue;
      const hit = () => {
        const r = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      };
      if (!hit()) button.scrollIntoView({ block: "center", inline: "nearest" });
      if (hit()) hits++;
      else
        misses.push(
          button.getAttribute("aria-label") || button.title || button.textContent.slice(0, 35),
        );
    }
    return { hits, misses };
  });
  record.hits = (record.hits ?? 0) + result.hits;
  if (result.misses.length)
    record.issues.push(tag + " inaccessible " + JSON.stringify(result.misses.slice(0, 4)));
}

export async function checkPointer(p, menu, branch, tag, record) {
  await branch.scrollIntoViewIfNeeded();
  const row = await branch.boundingBox();
  await p.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  const popup = branch.locator("..").locator("[data-cascade]");
  await popup.waitFor({ timeout: 4000 }).catch(() => {
    throw Error(tag + " hover");
  });
  const b = await popup.boundingBox();
  const startX = row.x + row.width / 2;
  const y = row.y + row.height / 2 < b.y + b.height / 2 ? b.y + b.height - 12 : b.y + 12;
  const x = b.x > startX ? b.x + 12 : b.x + b.width - 12;
  await p.mouse.move(x, y, { steps: 10 });
  assert(await popup.isVisible(), tag + " diagonal");
  assert(
    await popup.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), { x, y }),
    tag + " hover hit",
  );
  await p.keyboard.press("Escape");
  await popup.waitFor({ state: "hidden" });
  assert(await menu.isVisible(), tag + " parent");
  record.diagonals = (record.diagonals ?? 0) + 1;
}

export async function checkPin(p, menu, tag, record) {
  const pin = menu.locator("[data-pin-control]");
  if (!(await pin.count())) return false;
  await pin.click();
  assert.equal(await menu.getAttribute("data-pinned"), "true", tag);
  const { width, height } = p.viewportSize();
  const handle = pin.locator("..");
  for (const [x, y] of [
    [1, 1],
    [width - 1, 1],
    [width - 1, height - 1],
    [1, height - 1],
  ]) {
    await handle.scrollIntoViewIfNeeded();
    const h = await handle.boundingBox();
    await p.mouse.move(h.x + 12, h.y + h.height / 2);
    await p.mouse.down();
    await p.mouse.move(x, y, { steps: 3 });
    await p.mouse.up();
    const box = await menu.boundingBox();
    const dx = x === 1 ? box.x : width - box.x - box.width;
    const dy = y === 1 ? box.y : height - box.y - box.height;
    assert(
      dx >= 7 && dx <= 9 && dy >= 7 && dy <= 9,
      tag + " edge " + JSON.stringify({ x, y, box }),
    );
    assert(
      await pin.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }),
      tag + " pin hit",
    );
  }
  await pin.click();
  await menu.waitFor({ state: "hidden" });
  record.pins = (record.pins ?? 0) + 1;
  return true;
}
