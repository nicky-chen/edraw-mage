// 分散重叠：压在一起的图形沿重叠少的那条轴推开、两两留出间距，离得远的不动，一步撤销。
// 自动布局对话框里的按钮、空白处的右键菜单与命令搜索都走同一个 arrange 命令。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-spread-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const title = "分散重叠";
    const doc = await call("doc_new", { title });
    const cx = doc.page.width / 2;
    const cy = doc.page.height / 2;
    const rect = (dx, dy) =>
      call("element_insert", { shape: "rectangle", x: cx + dx, y: cy + dy, width: 80, height: 50, exact: true, zoom });
    // 甲、乙压在一起，丙离得远
    const a = (await rect(-160, -60)).selection.ids[0];
    const b = (await rect(-130, -35)).selection.ids[0];
    const c = (await rect(200, -60)).selection.ids[0];
    const scene = () => call("scene_get", { zoom });
    const boxes = (s) =>
      Object.fromEntries(
        s.items.filter((item) => item.kind === "shape").map((item) => [item.id, [item.x, item.y, item.width, item.height]]),
      );
    // 两条轴上都留出不足 gap 才算没分开
    const apart = ([ax, ay, aw, ah], [bx, by, bw, bh], gap) =>
      ax + aw + gap <= bx + 1e-6 || bx + bw + gap <= ax + 1e-6 || ay + ah + gap <= by + 1e-6 || by + bh + gap <= ay + 1e-6;
    const overlap = (p, q) => p[0] < q[0] + q[2] && q[0] < p[0] + p[2] && p[1] < q[1] + q[3] && q[1] < p[1] + p[3];

    // IPC：全选后间距 24
    await call("selection_all", { zoom });
    const before = boxes(await scene());
    assert.ok(overlap(before[a], before[b]), "甲乙压着");
    const spread = await call("arrange", { action: { kind: "spread", gap: 24 }, zoom });
    const after = boxes(spread);
    assert.ok(apart(after[a], after[b], 24), `甲乙分开 24：${JSON.stringify([after[a], after[b]])}`);
    assert.deepEqual(after[c], before[c], "丙不动");
    assert.equal(spread.history.undo[0].kind, "arrange.spread");
    assert.equal(spread.history.undo[0].count, 2);
    const undone = await call("undo", { zoom });
    assert.deepEqual(boxes(undone), before, "一步撤销回到原位");

    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name: title, exact: true }).click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    const xy = (dx, dy) =>
      page.evaluate(
        (node, [x, y]) => {
          const pt = new DOMPoint(x, y).matrixTransform(node.getScreenCTM());
          return [pt.x, pt.y];
        },
        [cx + dx, cy + dy],
      );
    const response = (cmd) =>
      p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd), { timeout: 6000 });
    const undoUi = async () => {
      const done = response("undo");
      await p.getByRole("button", { name: "撤销", exact: true }).first().click();
      await done;
      assert.deepEqual(boxes(await scene()), before);
    };

    const find = p.getByRole("searchbox", { name: "搜索功能、素材和帮助…" });
    // ① 命令搜索打开的自动布局对话框里的「分散重叠」：间距滑杆的值就是两两之间的间距
    await find.fill("自动布局");
    await find.press("Enter");
    const layout = p.getByRole("dialog", { name: "自动布局" });
    await layout.locator('input[type="range"]').evaluate((node) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(node, "32");
      node.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await layout.getByText("间距 (pt) · 32").waitFor();
    const arranged = response("arrange");
    await layout.getByRole("button", { name: "分散重叠", exact: true }).click();
    const viaDialog = boxes(await (await arranged).json());
    await layout.waitFor({ state: "detached" });
    assert.ok(apart(viaDialog[a], viaDialog[b], 32), `对话框：间距 32：${JSON.stringify([viaDialog[a], viaDialog[b]])}`);
    assert.deepEqual(viaDialog[c], before[c]);
    await undoUi();

    // ② 空白处的右键菜单：没选东西时按整页算，间距取缺省的 16
    await p.mouse.click(...(await xy(0, 180)), { button: "right" });
    const item = p.getByRole("menuitem", { name: "分散重叠", exact: true });
    await item.waitFor();
    const spreadAgain = response("arrange");
    await item.click();
    const viaMenu = boxes(await (await spreadAgain).json());
    assert.ok(apart(viaMenu[a], viaMenu[b], 16), `右键菜单：缺省间距 16：${JSON.stringify([viaMenu[a], viaMenu[b]])}`);
    await undoUi();

    // ③ 命令搜索里的「分散重叠」
    await find.fill("分散");
    const listed = response("arrange");
    await find.press("Enter");
    const viaSearch = boxes(await (await listed).json());
    assert.ok(apart(viaSearch[a], viaSearch[b], 16), "命令搜索：同样分散开");
    await p.keyboard.press("Escape");
    await undoUi();
    assert.deepEqual(errors, []);
  });
  console.log("分散重叠：IPC 间距与撤销、对话框按钮、右键菜单、命令搜索通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
